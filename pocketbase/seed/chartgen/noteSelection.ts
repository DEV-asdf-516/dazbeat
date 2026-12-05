import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { Difficulty } from '../../../src/rhythm/types.js';
import {
  isWithinChartBounds,
  snapHoldEndMs,
  type ChartEvent,
  type ChartTimeBounds,
  type ChartTimeline,
} from './beatGrid.js';
import { SOUND_LAYERS } from './chartFeatures.js';
import {
  CHORD_LAYERS,
  CHORD_MIN_LAYER_COUNT,
  CORE_DIVISIONS,
  DENSITY_WINDOW_MS,
  DIFFICULTY_POLICY,
  HOLD_LAYERS,
  HOLD_RELEASE_GAP,
  LAYER_GROUPS,
  LAYER_WEIGHTS,
  LEAD_GROUP_ORDER,
  LEAD_WINDOW_BARS,
  type BeatScaledMs,
  type DifficultyPolicy,
  type LayerGroup,
} from './chartPolicy.js';

const ROUNDING_HALF_MS = 0.5;
const BELOW_ROUNDING_HALF_MS = 1e-6;
const EQUAL_GAP_TOLERANCE_MS = 1e-6;

export type SelectionReason = 'added' | 'lead' | 'inherited';
export type HoldReason = 'offGrid' | 'ungridded';
export type CrowdingReason = 'gap' | 'density';
export type ExclusionReason = 'position' | 'layer' | 'weak' | CrowdingReason | 'replaced';

export type EventDecision =
  | { readonly kind: 'selected'; readonly reason: SelectionReason }
  | { readonly kind: 'held'; readonly reason: HoldReason }
  | { readonly kind: 'excluded'; readonly reason: Exclude<ExclusionReason, 'replaced'> }
  | {
      readonly kind: 'excluded';
      readonly reason: 'replaced';
      readonly crowding: CrowdingReason;
      readonly winners: readonly ChartEvent[];
    };

type ExcludedDecision = Extract<EventDecision, { readonly kind: 'excluded' }>;

type Exclusion =
  | { readonly kind: 'rule'; readonly reason: 'position' | 'layer' | 'weak' }
  | {
      readonly kind: 'crowded';
      readonly reason: CrowdingReason;
      readonly blockers: readonly ChartEvent[];
    };

export type NoteLength =
  { readonly kind: 'tap' } | { readonly kind: 'hold'; readonly endTimeMs: number };

export interface PlannedNote {
  readonly event: ChartEvent;
  readonly length: NoteLength;
  readonly isChord: boolean;
}

export interface DifficultyPlan {
  readonly decisions: readonly { readonly event: ChartEvent; readonly decision: EventDecision }[];
  readonly notes: readonly PlannedNote[];
}

function countBelow(sortedEvents: readonly ChartEvent[], targetMs: number): number {
  let low = 0;
  let high = sortedEvents.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (requireDefined(sortedEvents[middle], 'Missing sorted event', middle).timeMs < targetMs) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

export function scaleByBeat(rule: BeatScaledMs, beatIntervalMs: number | null): number {
  return beatIntervalMs === null ? rule.minMs : Math.max(rule.beats * beatIntervalMs, rule.minMs);
}

function findExclusion(
  event: ChartEvent,
  policy: DifficultyPolicy,
  chosen: readonly ChartEvent[],
): Exclusion | undefined {
  const { position } = event;
  const isPositionAllowed =
    position.kind === 'grid'
      ? policy.divisions.includes(position.division)
      : position.kind === 'ungridded' || policy.isOffGridAllowed;
  if (!isPositionAllowed) {
    return {
      kind: 'rule',
      reason: 'position',
    };
  }
  if (!policy.noteLayers.includes(event.primaryLayer)) {
    return {
      kind: 'rule',
      reason: 'layer',
    };
  }
  if (event.score < policy.minScore) {
    return {
      kind: 'rule',
      reason: 'weak',
    };
  }
  const insertAt = countBelow(chosen, event.timeMs);
  const gapMs = scaleByBeat(policy.minGap, event.beatIntervalMs) - EQUAL_GAP_TOLERANCE_MS;
  const closeNeighbors = [chosen[insertAt - 1], chosen[insertAt]].filter(
    (neighbor): neighbor is ChartEvent =>
      neighbor !== undefined && getDistance(neighbor.timeMs, event.timeMs) < gapMs,
  );
  if (closeNeighbors.length > 0) {
    return {
      kind: 'crowded',
      reason: 'gap',
      blockers: closeNeighbors,
    };
  }
  const earliestStartMs = event.timeMs - DENSITY_WINDOW_MS;
  const windowStartsMs = [
    ...chosen
      .slice(countBelow(chosen, earliestStartMs), insertAt)
      .map((chosenEvent) => chosenEvent.timeMs)
      .filter((startMs) => startMs > earliestStartMs),
    event.timeMs,
  ];
  const fullStartsMs = windowStartsMs.filter(
    (startMs) =>
      countBelow(chosen, startMs + DENSITY_WINDOW_MS) - countBelow(chosen, startMs) + 1 >
      policy.maxEventsPerWindow,
  );
  const [firstFullStartMs] = fullStartsMs;
  const lastFullStartMs = fullStartsMs.at(-1);
  if (firstFullStartMs === undefined || lastFullStartMs === undefined) {
    return undefined;
  }
  return {
    kind: 'crowded',
    reason: 'density',
    blockers: chosen.slice(
      countBelow(chosen, firstFullStartMs),
      countBelow(chosen, lastFullStartMs + DENSITY_WINDOW_MS),
    ),
  };
}

function isOnCoreBeat({ position }: ChartEvent): boolean {
  return position.kind === 'grid' && CORE_DIVISIONS.includes(position.division);
}

function decideChosen(event: ChartEvent, reason: SelectionReason): EventDecision {
  const { position } = event;
  return position.kind === 'grid'
    ? {
        kind: 'selected',
        reason,
      }
    : {
        kind: 'held',
        reason: position.kind,
      };
}

export interface BarLead {
  readonly lead: LayerGroup;
  readonly windowScores: Readonly<Record<LayerGroup, number>>;
}

interface CandidateRank {
  readonly isLead: boolean;
  readonly weight: number;
  readonly isFromLower: boolean;
}

export function findLeadGroups(timeline: ChartTimeline): ReadonlyMap<number, BarLead> {
  const sumsByBar = new Map<number, Record<LayerGroup, number>>();
  for (const event of timeline.events) {
    const sums = sumsByBar.get(event.bar) ?? {
      pitched: 0,
      drums: 0,
      bass: 0,
    };
    sums[LAYER_GROUPS[event.primaryLayer]] += event.score;
    sumsByBar.set(event.bar, sums);
  }
  const leads = new Map<number, BarLead>();
  for (const bar of sumsByBar.keys()) {
    const windowScores: Record<LayerGroup, number> = {
      pitched: 0,
      drums: 0,
      bass: 0,
    };
    for (let near = bar - LEAD_WINDOW_BARS; near <= bar + LEAD_WINDOW_BARS; near += 1) {
      const sums = sumsByBar.get(near);
      LEAD_GROUP_ORDER.forEach((group) => (windowScores[group] += sums?.[group] ?? 0));
    }
    leads.set(bar, {
      lead: LEAD_GROUP_ORDER.reduce((lead, group) =>
        windowScores[group] > windowScores[lead] ? group : lead,
      ),
      windowScores,
    });
  }
  return leads;
}

function planDifficulty(
  timeline: ChartTimeline,
  bounds: ChartTimeBounds,
  policy: DifficultyPolicy,
  lower: { readonly inherited: ReadonlySet<ChartEvent>; readonly chosen: ReadonlySet<ChartEvent> },
  leadGroups: ReadonlyMap<number, BarLead>,
): DifficultyPlan {
  const { inherited } = lower;
  const isLead = (event: ChartEvent): boolean =>
    policy.order === 'leadFirst' &&
    leadGroups.get(event.bar)?.lead === LAYER_GROUPS[event.primaryLayer];
  const rankCandidate = (event: ChartEvent): CandidateRank => {
    switch (policy.order) {
      case 'score':
      case 'leadFirst':
        return {
          isLead: isLead(event),
          weight: event.score,
          isFromLower: false,
        };
      case 'phraseWeighted': {
        const isFromLower = lower.chosen.has(event);
        if (isOnCoreBeat(event) || event.score === 0) {
          return {
            isLead: false,
            weight: event.score,
            isFromLower,
          };
        }
        const { lead, windowScores } = requireDefined(
          leadGroups.get(event.bar),
          'Missing bar lead',
          event.bar,
        );
        const weightedStrengths = SOUND_LAYERS.flatMap((layer) => {
          const strength = event.layers[layer];
          return strength === undefined
            ? []
            : [
                {
                  weightedStrength: strength * LAYER_WEIGHTS[layer],
                  phraseShare: windowScores[LAYER_GROUPS[layer]] / windowScores[lead],
                },
              ];
        });
        const strongest = Math.max(...weightedStrengths.map((item) => item.weightedStrength));
        const strongestInPhrase = Math.max(
          ...weightedStrengths.map((item) => item.weightedStrength * item.phraseShare),
        );
        return {
          isLead: false,
          weight: (event.score * strongestInPhrase) / strongest,
          isFromLower,
        };
      }
    }
  };
  const chosen = [...inherited].toSorted((a, b) => a.timeMs - b.timeMs);
  const added: ChartEvent[] = [];
  const exclusions = new Map<ChartEvent, ExcludedDecision>();
  const candidates = timeline.events
    .filter((event) => !inherited.has(event))
    .map((event) => ({
      event,
      rank: rankCandidate(event),
    }))
    .toSorted(
      (a, b) =>
        Number(b.rank.isLead) - Number(a.rank.isLead) ||
        b.rank.weight - a.rank.weight ||
        Number(b.rank.isFromLower) - Number(a.rank.isFromLower) ||
        a.event.timeMs - b.event.timeMs,
    );
  for (const { event } of candidates) {
    const exclusion = findExclusion(event, policy, chosen);
    if (exclusion === undefined) {
      chosen.splice(countBelow(chosen, event.timeMs), 0, event);
      added.push(event);
      continue;
    }
    if (exclusion.kind === 'rule' || !lower.chosen.has(event)) {
      exclusions.set(event, {
        kind: 'excluded',
        reason: exclusion.reason,
      });
      continue;
    }
    const { blockers } = exclusion;
    exclusions.set(event, {
      kind: 'excluded',
      reason: 'replaced',
      crowding: exclusion.reason,
      winners:
        exclusion.reason === 'gap'
          ? blockers
          : [
              requireDefined(
                added.findLast((addedEvent) => blockers.includes(addedEvent)),
                'Full window without an added event',
                event.timeMs,
              ),
            ],
    });
  }

  const decisions: { event: ChartEvent; decision: EventDecision }[] = [];
  const chosenEvents: ChartEvent[] = [];
  for (const event of timeline.events) {
    const exclusion = exclusions.get(event);
    if (exclusion !== undefined) {
      decisions.push({
        event,
        decision: exclusion,
      });
      continue;
    }
    chosenEvents.push(event);
    const addedReason: SelectionReason = isLead(event) ? 'lead' : 'added';
    const reason: SelectionReason = lower.chosen.has(event) ? 'inherited' : addedReason;
    decisions.push({
      event,
      decision: decideChosen(event, reason),
    });
  }

  const chordEvents = new Set<ChartEvent>();
  const { chord } = policy;
  if (chord.kind === 'allowed') {
    const chordBars: number[] = [];
    for (const event of chosenEvents) {
      const strongLayerCount = CHORD_LAYERS.filter(
        (layer) => (event.layers[layer] ?? 0) >= chord.minStrength,
      ).length;
      const { position } = event;
      const positionKey = position.kind === 'grid' ? position.division : position.kind;
      const recentChordCount = chordBars.filter((bar) => bar > event.bar - chord.barWindow).length;
      if (
        strongLayerCount >= CHORD_MIN_LAYER_COUNT &&
        chord.positions.includes(positionKey) &&
        recentChordCount < chord.maxPerWindow
      ) {
        chordEvents.add(event);
        chordBars.push(event.bar);
      }
    }
  }

  const latestEndMs =
    Math.floor(bounds.gameEndMs) + ROUNDING_HALF_MS - BELOW_ROUNDING_HALF_MS - bounds.maxOffsetMs;
  const lengths: NoteLength[] = [];
  const holds: { readonly endTimeMs: number; readonly event: ChartEvent }[] = [];
  for (const [index, event] of chosenEvents.entries()) {
    const minHoldMs = scaleByBeat(policy.minHold, event.beatIntervalMs);
    if (
      chordEvents.has(event) ||
      !HOLD_LAYERS.includes(event.primaryLayer) ||
      event.pitchMidi === null ||
      event.sustainMs < minHoldMs
    ) {
      lengths.push({ kind: 'tap' });
      continue;
    }
    const following = chosenEvents.slice(index + 1);
    const limitMs =
      policy.duringHold === 'none'
        ? (following[0]?.timeMs ?? Number.POSITIVE_INFINITY) -
          scaleByBeat(HOLD_RELEASE_GAP, event.beatIntervalMs)
        : (following.find((next) => next.primaryLayer === event.primaryLayer)?.timeMs ??
            Number.POSITIVE_INFINITY) - scaleByBeat(policy.minGap, event.beatIntervalMs);
    const unboundedEndMs = Math.min(
      snapHoldEndMs(timeline, event.timeMs, event.timeMs + event.sustainMs),
      limitMs,
    );
    const endTimeMs = isWithinChartBounds(bounds, unboundedEndMs) ? unboundedEndMs : latestEndMs;
    const activeHolds = holds.filter((hold) => event.timeMs <= hold.endTimeMs);
    const [activeHold] = activeHolds;
    const isHoldAllowed =
      activeHold === undefined ||
      (policy.holdOverlap === 'otherLayer' &&
        activeHolds.length === 1 &&
        activeHold.event.primaryLayer !== event.primaryLayer &&
        (following[0]?.timeMs ?? Number.POSITIVE_INFINITY) >
          Math.min(activeHold.endTimeMs, endTimeMs));
    if (endTimeMs - event.timeMs < minHoldMs || !isHoldAllowed) {
      lengths.push({ kind: 'tap' });
      continue;
    }
    holds.push({
      endTimeMs,
      event,
    });
    lengths.push({
      kind: 'hold',
      endTimeMs,
    });
  }

  const notes = chosenEvents.map((event, index): PlannedNote => {
    const isInsideHold = (): boolean =>
      chosenEvents.some((holder, holderIndex) => {
        const holderLength = lengths[holderIndex];
        return (
          holderLength?.kind === 'hold' &&
          event.timeMs > holder.timeMs &&
          event.timeMs <= holderLength.endTimeMs
        );
      });
    return {
      event,
      length: requireDefined(lengths[index], 'Missing note length', index),
      isChord: chordEvents.has(event) && !isInsideHold(),
    };
  });

  return {
    decisions,
    notes,
  };
}

export function planDifficulties(
  timeline: ChartTimeline,
  bounds: ChartTimeBounds,
  leadGroups: ReadonlyMap<number, BarLead>,
): Readonly<Record<Difficulty, DifficultyPlan>> {
  const lowerOf = (plan: DifficultyPlan, policy: DifficultyPolicy) => {
    const chosen = new Set(plan.notes.map((note) => note.event));
    if (policy.inheritance === 'all') {
      return {
        inherited: chosen,
        chosen,
      };
    }
    const core = plan.decisions.flatMap(({ event, decision }) => {
      const isCore =
        decision.kind === 'selected' && (decision.reason === 'inherited' || isOnCoreBeat(event));
      return isCore ? [event] : [];
    });
    return {
      inherited: new Set(core),
      chosen,
    };
  };
  const plan = (difficulty: Difficulty, lowerPlan: DifficultyPlan | null): DifficultyPlan => {
    const policy = DIFFICULTY_POLICY[difficulty];
    return planDifficulty(
      timeline,
      bounds,
      policy,
      lowerPlan === null
        ? {
            inherited: new Set(),
            chosen: new Set(),
          }
        : lowerOf(lowerPlan, policy),
      leadGroups,
    );
  };
  const easy = plan('easy', null);
  const normal = plan('normal', easy);
  const hard = plan('hard', normal);
  const expert = plan('expert', hard);
  return {
    easy,
    normal,
    hard,
    expert,
  };
}
