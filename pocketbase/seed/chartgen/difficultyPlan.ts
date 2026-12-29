import { hasElapsed } from '../../../src/time.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import {
  countAtOrBefore,
  findPositionKey,
  isEligibleAttack,
  isWithinChartBounds,
  snapHoldEndMs,
  type ChartEvent,
} from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import {
  CHORD_LAYERS,
  CHORD_MIN_LAYER_COUNT,
  CORE_PATTERN_SHARE,
  HOLD_MIN_SUSTAIN_CONFIDENCE,
  PART_OF_LAYER,
  SLOT_DENOMINATORS,
  type ArrangementStage,
  type DifficultyPolicy,
  type LinePart,
} from './chartPolicy.js';
import { describeSlot, type Phrase } from './phrasePlan.js';
import { scaleByBeat, type LineHit } from './rhythmLine.js';
import { findBarNoteLimit, isGapAllowed } from './selectionRules.js';
import {
  type BarSummary,
  type DifficultyPlan,
  type EventDecision,
  type ExclusionReason,
  type ModelAlignment,
  type NoteLength,
  type PhraseRhythm,
  type PlannedNote,
  type SelectionReason,
  type SongRhythm,
} from './selectionTypes.js';

const ROUNDING_HALF_MS = 0.5;

const BELOW_ROUNDING_HALF_MS = 1e-6;

interface Arrangement {
  readonly chosen: ReadonlyMap<ChartEvent, SelectionReason>;
  readonly exclusions: ReadonlyMap<ChartEvent, Extract<EventDecision, { kind: 'excluded' }>>;
  readonly rhythmOf: ReadonlyMap<Phrase, PhraseRhythm>;
}

function arrangeRhythm(
  { timeline, bounds, phrasePlan, lines }: SongRhythm,
  policy: DifficultyPolicy,
  limits: DifficultyLimits,
  fixed: ReadonlySet<ChartEvent>,
  rhythm: PhraseRhythm,
  matches: ReadonlySet<ChartEvent>,
): Arrangement {
  const toleranceMs = timeline.sigmaMs ?? 0;
  const chosen = new Map<ChartEvent, SelectionReason>();
  const exclusions = new Map<ChartEvent, Extract<EventDecision, { kind: 'excluded' }>>();
  const rhythmOf = new Map<Phrase, PhraseRhythm>();
  const chosenTimesMs: number[] = [];
  const countByBar = new Map<number, number>();
  const choose = (event: ChartEvent, reason: SelectionReason): void => {
    chosen.set(event, reason);
    chosenTimesMs.splice(countAtOrBefore(chosenTimesMs, event.timeMs), 0, event.timeMs);
    countByBar.set(event.bar, (countByBar.get(event.bar) ?? 0) + 1);
  };
  const exclude = (
    event: ChartEvent,
    reason: ExclusionReason,
    isCore: boolean,
    blockedByMs: number | null = null,
  ): void => {
    exclusions.set(event, {
      kind: 'excluded',
      reason,
      blockedByMs,
      isCore,
    });
  };
  const findBlockerMs = (event: ChartEvent): number | undefined => {
    const after = countAtOrBefore(chosenTimesMs, event.timeMs);
    return [chosenTimesMs[after - 1], chosenTimesMs[after]].find(
      (timeMs) =>
        timeMs !== undefined &&
        !isGapAllowed(
          getDistance(Math.round(timeMs), Math.round(event.timeMs)),
          limits.minGapMs,
          toleranceMs,
        ),
    );
  };
  fixed.forEach((event) => choose(event, 'core'));

  const phraseHits = phrasePlan.phrases.map((phrase) => {
    const phraseLineHits: LineHit[] = [];
    for (const role of lines.values()) {
      if (role.kind === 'hit' && role.phrase === phrase) {
        phraseLineHits.push(role);
      }
    }
    const phraseRhythm: PhraseRhythm =
      rhythm === 'model' && !phraseLineHits.some(({ event }) => matches.has(event))
        ? 'dsp'
        : rhythm;
    rhythmOf.set(phrase, phraseRhythm);
    return {
      phrase,
      hits: phraseLineHits.filter(({ event }) => !chosen.has(event)),
      phraseRhythm,
    };
  });
  for (const isCorePass of [true, false]) {
    for (const { phrase, hits, phraseRhythm } of phraseHits) {
      const { source } = phrase;
      const slotInPhrase = (event: ChartEvent): string | undefined =>
        describeSlot(event, phrase.firstBar);
      const sourceReasons = new Map<string, SelectionReason>();
      if (source !== null) {
        for (const [event, reason] of chosen) {
          const slot = describeSlot(event, source.firstBar);
          if (event.bar < phrase.firstBar && slot !== undefined) {
            sourceReasons.set(slot, reason);
          }
        }
      }
      const isInSource = ({ event }: LineHit): boolean => {
        const slot = slotInPhrase(event);
        return slot !== undefined && sourceReasons.has(slot);
      };
      const isCore = (hit: LineHit): boolean =>
        hit.stage === 'lead' &&
        (hit.isOpening ||
          hit.attack.isAccent ||
          hit.patternShare > CORE_PATTERN_SHARE ||
          sourceReasons.get(slotInPhrase(hit.event) ?? '') === 'core');
      const isSteppable = ({ event, patternShare, isOpening }: LineHit): boolean =>
        event.position.kind === 'ungridded' ||
        event.beatIntervalMs === null ||
        patternShare > CORE_PATTERN_SHARE ||
        isOpening ||
        isGapAllowed(
          event.beatIntervalMs / SLOT_DENOMINATORS[event.position.division],
          limits.minGapMs,
          toleranceMs,
        );
      const candidatesByStage = new Map<ArrangementStage, LineHit[]>();
      for (const hit of hits.filter((candidate) => isCore(candidate) === isCorePass)) {
        if (!policy.stages.includes(hit.stage)) {
          exclude(hit.event, 'stage', isCore(hit));
        } else if (!isSteppable(hit)) {
          exclude(hit.event, 'position', isCore(hit));
        } else if (phraseRhythm === 'model' && !matches.has(hit.event)) {
          exclude(hit.event, 'unmatched', isCore(hit));
        } else {
          candidatesByStage.set(hit.stage, [...(candidatesByStage.get(hit.stage) ?? []), hit]);
        }
      }
      for (const stage of policy.stages) {
        const ordered = (candidatesByStage.get(stage) ?? []).toSorted(
          (a, b) =>
            Number(isCore(b)) - Number(isCore(a)) ||
            Number(isInSource(b)) - Number(isInSource(a)) ||
            Number(b.isOpening) - Number(a.isOpening) ||
            Number(matches.has(b.event)) - Number(matches.has(a.event)) ||
            b.patternScore - a.patternScore ||
            b.score - a.score ||
            a.event.timeMs - b.event.timeMs,
        );
        for (const hit of ordered) {
          const { event } = hit;
          const blockerMs = findBlockerMs(event);
          if (blockerMs !== undefined) {
            exclude(event, 'gap', isCore(hit), blockerMs);
          } else if (
            (countByBar.get(event.bar) ?? 0) >=
            findBarNoteLimit(timeline, bounds, limits.maxNotesPerSecond, event.bar)
          ) {
            exclude(event, 'density', isCore(hit));
          } else {
            choose(event, isCore(hit) ? 'core' : hit.stage);
          }
        }
      }
    }
  }
  return {
    chosen,
    exclusions,
    rhythmOf,
  };
}

export function planDifficulty(
  song: SongRhythm,
  policy: DifficultyPolicy,
  limits: DifficultyLimits,
  fixed: ReadonlySet<ChartEvent>,
  rhythm: PhraseRhythm,
  alignment: ModelAlignment | null,
): DifficultyPlan {
  const { timeline, bounds, phrasePlan, lines } = song;
  const { chosen, exclusions, rhythmOf } = arrangeRhythm(
    song,
    policy,
    limits,
    fixed,
    rhythm,
    alignment?.matches ?? new Set(),
  );
  const decisions: { event: ChartEvent; decision: EventDecision }[] = [];
  const chosenEvents: ChartEvent[] = [];
  for (const event of timeline.events) {
    const reason = chosen.get(event);
    if (reason !== undefined) {
      chosenEvents.push(event);
      decisions.push({
        event,
        decision: {
          kind: 'selected',
          reason,
        },
      });
      continue;
    }
    const role = requireDefined(lines.get(event), 'Event without a rhythm role', event.timeMs);
    decisions.push({
      event,
      decision:
        role.kind === 'silent'
          ? {
              kind: 'excluded',
              reason: 'uncorroborated',
              blockedByMs: null,
              isCore: false,
            }
          : requireDefined(
              exclusions.get(event),
              'Event neither chosen nor excluded',
              event.timeMs,
            ),
    });
  }
  const bars = phrasePlan.phrases.flatMap((phrase) =>
    Array.from({ length: phrase.lastBar - phrase.firstBar + 1 }, (_, barOffset): BarSummary => {
      const bar = phrase.firstBar + barOffset;
      const barEvents = chosenEvents.filter((event) => event.bar === bar);
      return {
        bar,
        phrase,
        lead: phrasePlan.leadOfBar.get(bar) ?? null,
        rhythm: requireDefined(rhythmOf.get(phrase), 'Phrase without a rhythm', phrase.index),
        noteCount: barEvents.length,
        coreCount: barEvents.filter((event) => chosen.get(event) === 'core').length,
      };
    }),
  );

  const { chord } = policy;
  const chordCandidates = chosenEvents.flatMap((event, index) => {
    if (chord.kind === 'none' || !event.isAccent) {
      return [];
    }
    const strengths = event.attacks
      .filter((attack) => CHORD_LAYERS.includes(attack.voice) && isEligibleAttack(attack))
      .map((attack) => attack.confidence)
      .toSorted((a, b) => b - a);
    const overlapStrength = strengths[CHORD_MIN_LAYER_COUNT - 1];
    if (
      overlapStrength === undefined ||
      !chord.positions.includes(findPositionKey(event.position))
    ) {
      return [];
    }
    return [
      {
        event,
        index,
        overlapStrength,
        peakStrength: Math.max(...strengths),
      },
    ];
  });
  const orderedCandidates =
    chord.kind === 'strongestPerBeats'
      ? chordCandidates.toSorted(
          (a, b) =>
            b.overlapStrength - a.overlapStrength ||
            b.peakStrength - a.peakStrength ||
            a.event.timeMs - b.event.timeMs,
        )
      : chordCandidates;
  const hasRoom = (event: ChartEvent, chordEvents: ReadonlySet<ChartEvent>): boolean => {
    switch (chord.kind) {
      case 'none':
        return false;
      case 'firstPerBars':
        return (
          [...chordEvents].filter(
            (chordEvent) => getDistance(chordEvent.bar, event.bar) < chord.barWindow,
          ).length < chord.maxPerWindow
        );
      case 'strongestPerBeats': {
        const windowIndexOf = ({ timeMs }: ChartEvent): number =>
          Math.floor((countAtOrBefore(timeline.beatTimesMs, timeMs) - 1) / chord.beatWindow);
        const windowIndex = windowIndexOf(event);
        return (
          [...chordEvents].filter((chordEvent) => windowIndexOf(chordEvent) === windowIndex)
            .length < chord.maxPerWindow
        );
      }
    }
  };

  const partOnsets = new Map<
    LinePart,
    { indexOfEvent: Map<ChartEvent, number>; onsetsMs: number[] }
  >();
  for (const event of timeline.events) {
    const onsetByPart = new Map<LinePart, number>();
    for (const attack of event.attacks) {
      const part = PART_OF_LAYER[attack.voice];
      if (part !== null) {
        onsetByPart.set(part, Math.min(onsetByPart.get(part) ?? event.timeMs, attack.timeMs));
      }
    }
    for (const [part, onsetMs] of onsetByPart) {
      const onsets = partOnsets.get(part) ?? {
        indexOfEvent: new Map<ChartEvent, number>(),
        onsetsMs: [],
      };
      onsets.indexOfEvent.set(event, onsets.onsetsMs.length);
      onsets.onsetsMs.push(onsetMs);
      partOnsets.set(part, onsets);
    }
  }
  const hitOf = (event: ChartEvent): LineHit => {
    const role = lines.get(event);
    if (role?.kind !== 'hit') {
      throw new Error(`Chosen event is not a rhythm hit: ${event.timeMs}`);
    }
    return role;
  };
  const latestEndMs =
    Math.floor(bounds.gameEndMs) + ROUNDING_HALF_MS - BELOW_ROUNDING_HALF_MS - bounds.maxOffsetMs;
  const planLengths = (chordEvents: ReadonlySet<ChartEvent>): NoteLength[] => {
    const lengths: NoteLength[] = [];
    const holds: { readonly endTimeMs: number; readonly part: LinePart }[] = [];
    for (const [index, event] of chosenEvents.entries()) {
      const { part, attack } = hitOf(event);
      if (
        chordEvents.has(event) ||
        part === null ||
        part !== phrasePlan.leadOfBar.get(event.bar) ||
        attack.sustainMs < limits.minHoldMs ||
        (attack.sustainConfidence ?? 0) < HOLD_MIN_SUSTAIN_CONFIDENCE
      ) {
        lengths.push({ kind: 'tap' });
        continue;
      }
      const onsets = requireDefined(partOnsets.get(part), 'No attacks of part', part);
      const ownIndex = requireDefined(
        onsets.indexOfEvent.get(event),
        'Held event is not an attack of its part',
        event.timeMs,
      );
      const nextOwnMs = onsets.onsetsMs[ownIndex + 1] ?? Number.POSITIVE_INFINITY;
      const nextChosenMs = chosenEvents[index + 1]?.timeMs ?? Number.POSITIVE_INFINITY;
      const [nextHitMs, releaseGapMs] =
        policy.duringHold === 'none'
          ? [Math.min(nextOwnMs, nextChosenMs), limits.minReleaseGapMs]
          : [nextOwnMs, limits.minGapMs];
      const soundEndMs = snapHoldEndMs(timeline, attack.timeMs + attack.sustainMs);
      const minSpanMs = scaleByBeat(
        {
          beats: limits.minHoldSpanBeats,
          minMs: limits.minHoldMs,
        },
        event.beatIntervalMs,
      );
      if (Math.min(soundEndMs, nextHitMs) - event.timeMs < minSpanMs) {
        lengths.push({ kind: 'tap' });
        continue;
      }
      const unboundedEndMs = Math.min(soundEndMs, nextHitMs - releaseGapMs);
      const endTimeMs = isWithinChartBounds(bounds, unboundedEndMs) ? unboundedEndMs : latestEndMs;
      const activeHolds = holds.filter((hold) => event.timeMs <= hold.endTimeMs);
      const [activeHold] = activeHolds;
      const isHoldAllowed =
        activeHold === undefined ||
        (policy.holdOverlap === 'otherPart' &&
          activeHolds.length === 1 &&
          activeHold.part !== part &&
          nextChosenMs > Math.min(activeHold.endTimeMs, endTimeMs));
      if (!hasElapsed(event.timeMs, endTimeMs, limits.minHoldMs) || !isHoldAllowed) {
        lengths.push({ kind: 'tap' });
        continue;
      }
      holds.push({
        endTimeMs,
        part,
      });
      lengths.push({
        kind: 'hold',
        endTimeMs,
      });
    }
    return lengths;
  };

  const isUnderHold = (event: ChartEvent, lengths: readonly NoteLength[]): boolean =>
    chosenEvents.some((holder, holderIndex) => {
      const holderLength = lengths[holderIndex];
      return (
        holderLength?.kind === 'hold' &&
        event.timeMs > holder.timeMs &&
        event.timeMs <= holderLength.endTimeMs
      );
    });
  const holdStartChords = new Set<ChartEvent>();
  for (;;) {
    const lengths = planLengths(holdStartChords);
    const chordEvents = new Set(holdStartChords);
    let nextHoldStartChord: ChartEvent | undefined;
    for (const { event, index } of orderedCandidates) {
      if (chordEvents.has(event) || !hasRoom(event, chordEvents) || isUnderHold(event, lengths)) {
        continue;
      }
      if (lengths[index]?.kind !== 'hold') {
        chordEvents.add(event);
        continue;
      }
      const tappedLengths = planLengths(new Set([...holdStartChords, event]));
      if (![...chordEvents].some((chordEvent) => isUnderHold(chordEvent, tappedLengths))) {
        nextHoldStartChord = event;
        break;
      }
    }
    if (nextHoldStartChord === undefined) {
      return {
        decisions,
        bars,
        alignment,
        notes: chosenEvents.map((event, index): PlannedNote => ({
          event,
          length: requireDefined(lengths[index], 'Missing note length', index),
          isChord: chordEvents.has(event),
          isCore: chosen.get(event) === 'core',
          part: hitOf(event).part,
          attack: hitOf(event).attack,
          stage: hitOf(event).stage,
        })),
      };
    }
    holdStartChords.add(nextHoldStartChord);
  }
}
