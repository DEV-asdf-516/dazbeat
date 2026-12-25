import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import {
  findSlotWeight,
  isEligibleAttack,
  type ChartEvent,
  type ChartTimeline,
  type EventAttack,
} from './beatGrid.js';
import {
  LEAD_REST,
  LINE_BORROW_REACH,
  LINE_OPENING_REST,
  MULTI_LAYER_BONUS,
  PART_OF_LAYER,
  type ArrangementStage,
  type BeatScaledMs,
  type LinePart,
} from './chartPolicy.js';
import { describeSlot, findPhrase, type Phrase, type PhrasePlan } from './phrasePlan.js';

export interface LineHit {
  readonly kind: 'hit';
  readonly event: ChartEvent;
  readonly phrase: Phrase;
  readonly stage: ArrangementStage;
  readonly part: LinePart | null;
  readonly attack: EventAttack;
  readonly score: number;
  readonly patternScore: number;
  readonly patternShare: number;
  readonly isOpening: boolean;
}

export type EventRole = LineHit | { readonly kind: 'silent' };

export type RhythmLines = ReadonlyMap<ChartEvent, EventRole>;

type CastHit = Pick<LineHit, 'event' | 'stage' | 'part' | 'attack'>;

interface SlotTally {
  readonly bars: Set<number>;
  total: number;
}

export function scaleByBeat(rule: BeatScaledMs, beatIntervalMs: number | null): number {
  return beatIntervalMs === null ? rule.minMs : Math.max(rule.beats * beatIntervalMs, rule.minMs);
}

function findStrongest(attacks: readonly EventAttack[]): EventAttack | undefined {
  return attacks.reduce<EventAttack | undefined>(
    (best, attack) => (best === undefined || attack.confidence > best.confidence ? attack : best),
    undefined,
  );
}

function scoreAttack(event: ChartEvent, attack: EventAttack): number {
  const strongLayers = new Set(
    event.attacks
      .filter((item) => isEligibleAttack(item) && item.confidence >= MULTI_LAYER_BONUS.minStrength)
      .map((item) => item.voice),
  );
  return (
    attack.confidence *
    findSlotWeight(event.position) *
    (1 + MULTI_LAYER_BONUS.perLayer * (Math.max(1, strongLayers.size) - 1))
  );
}

function findLeadAttacks(
  timeline: ChartTimeline,
  phrasePlan: PhrasePlan,
): Map<ChartEvent, EventAttack> {
  const leadAttacks = new Map<ChartEvent, EventAttack>();
  const clearEvents = timeline.events.filter((event) =>
    event.attacks.some((attack) => isEligibleAttack(attack)),
  );
  const followAccompaniment = (event: ChartEvent): void => {
    leadAttacks.set(
      event,
      requireDefined(
        findStrongest(event.attacks.filter((attack) => isEligibleAttack(attack))),
        'Clear event without an attack',
        event.timeMs,
      ),
    );
  };
  const untimedEvents: ChartEvent[] = [];
  for (const event of timeline.events) {
    const lead = phrasePlan.leadOfBar.get(event.bar) ?? null;
    const ownAttacks = event.attacks.filter(
      (attack) => lead !== null && PART_OF_LAYER[attack.voice] === lead,
    );
    const attack = findStrongest(ownAttacks.filter((item) => isEligibleAttack(item)));
    if (attack !== undefined) {
      leadAttacks.set(event, attack);
    } else if (ownAttacks.length > 0) {
      untimedEvents.push(event);
    }
  }
  for (const event of untimedEvents) {
    const phrase = phrasePlan.phraseOfBar.get(event.bar);
    const nearest = clearEvents
      .filter((other) => phrasePlan.phraseOfBar.get(other.bar) === phrase)
      .reduce<ChartEvent | undefined>(
        (best, other) =>
          best === undefined ||
          getDistance(other.timeMs, event.timeMs) < getDistance(best.timeMs, event.timeMs)
            ? other
            : best,
        undefined,
      );
    if (
      nearest !== undefined &&
      !leadAttacks.has(nearest) &&
      getDistance(nearest.timeMs, event.timeMs) <=
        scaleByBeat(LINE_BORROW_REACH, event.beatIntervalMs)
    ) {
      followAccompaniment(nearest);
    }
  }
  for (const { source, firstBar, lastBar } of phrasePlan.phrases) {
    if (source === null) {
      continue;
    }
    const length = lastBar - firstBar;
    const clearBySlot = (from: number): Map<string, ChartEvent> =>
      new Map(
        clearEvents.flatMap((event) => {
          const slot = describeSlot(event, from);
          return slot !== undefined && isInRange(event.bar, from, from + length)
            ? [[slot, event] as const]
            : [];
        }),
      );
    const before = clearBySlot(source.firstBar);
    const now = clearBySlot(firstBar);
    for (const [slot, event] of now) {
      const earlier = before.get(slot);
      if (earlier !== undefined && leadAttacks.has(event) !== leadAttacks.has(earlier)) {
        followAccompaniment(leadAttacks.has(event) ? earlier : event);
      }
    }
  }
  return leadAttacks;
}

export function describeRhythmLines(timeline: ChartTimeline, phrasePlan: PhrasePlan): RhythmLines {
  const roles = new Map<ChartEvent, EventRole>();
  const leadAttacks = findLeadAttacks(timeline, phrasePlan);
  const leadSounds = timeline.events.flatMap((event) => {
    const leadAttack = leadAttacks.get(event);
    return leadAttack === undefined
      ? []
      : [
          {
            startMs: leadAttack.timeMs,
            endMs: leadAttack.timeMs + leadAttack.sustainMs,
          },
        ];
  });
  for (const phrase of phrasePlan.phrases) {
    const events = timeline.events.filter(
      (event) => phrasePlan.phraseOfBar.get(event.bar) === phrase,
    );
    const isInLeadRest = (event: ChartEvent): boolean => {
      const restMs = scaleByBeat(LEAD_REST, event.beatIntervalMs);
      return leadSounds.every(
        ({ startMs, endMs }) =>
          getDistance(startMs, event.timeMs) >= restMs &&
          !(event.timeMs > startMs && event.timeMs < endMs),
      );
    };
    const cast = events.flatMap((event): CastHit[] => {
      const eligible = event.attacks.filter((attack) => isEligibleAttack(attack));
      const strongest = findStrongest(eligible);
      if (strongest === undefined) {
        roles.set(event, { kind: 'silent' });
        return [];
      }
      const leadAttack = leadAttacks.get(event);
      if (leadAttack !== undefined) {
        return [
          {
            event,
            stage: 'lead',
            part: PART_OF_LAYER[leadAttack.voice],
            attack: leadAttack,
          },
        ];
      }
      const answerAttack = findStrongest(
        eligible.filter((attack) => PART_OF_LAYER[attack.voice] !== null),
      );
      return answerAttack !== undefined && isInLeadRest(event)
        ? [
            {
              event,
              stage: 'answer',
              part: PART_OF_LAYER[answerAttack.voice],
              attack: answerAttack,
            },
          ]
        : [
            {
              event,
              stage: 'detail',
              part: PART_OF_LAYER[strongest.voice],
              attack: strongest,
            },
          ];
    });
    const barsByPart = new Map<LinePart | null, Set<number>>();
    const tallies = new Map<string, SlotTally>();
    const tallyKey = (part: LinePart | null, event: ChartEvent): string =>
      `${part ?? 'other'}|${describeSlot(event, event.bar) ?? event.timeMs}`;
    const scored = cast.map((member) => ({
      ...member,
      score: scoreAttack(member.event, member.attack),
    }));
    for (const { event, part, score } of scored) {
      barsByPart.set(part, (barsByPart.get(part) ?? new Set()).add(event.bar));
      const tally = tallies.get(tallyKey(part, event)) ?? {
        bars: new Set(),
        total: 0,
      };
      tally.bars.add(event.bar);
      tally.total += score;
      tallies.set(tallyKey(part, event), tally);
    }
    let lastLeadMs = Number.NEGATIVE_INFINITY;
    for (const { event, stage, part, attack, score } of scored) {
      const tally = requireDefined(tallies.get(tallyKey(part, event)), 'Missing slot tally');
      const barCount = requireDefined(barsByPart.get(part), 'Missing part bars').size;
      const isOpening =
        stage === 'lead' &&
        attack.timeMs - lastLeadMs >= scaleByBeat(LINE_OPENING_REST, event.beatIntervalMs);
      if (stage === 'lead') {
        lastLeadMs = attack.timeMs + attack.sustainMs;
      }
      roles.set(event, {
        kind: 'hit',
        event,
        phrase: findPhrase(phrasePlan, event.bar),
        stage,
        part,
        attack,
        score,
        patternScore: tally.total / barCount,
        patternShare: tally.bars.size / barCount,
        isOpening,
      });
    }
  }
  return roles;
}

export interface PhrasePart {
  readonly phrase: Phrase;
  readonly focus: LinePart | null;
  readonly shape: 'space' | 'answer' | 'drive';
  readonly responses: readonly LineHit[];
}

// Count support across bars, so a single dense fill cannot win the whole phrase.
export function describePhraseParts(
  lines: RhythmLines,
  phrasePlan: PhrasePlan,
): readonly PhrasePart[] {
  const partsByBar = new Map<number, LinePart | null>();
  const byPhrase = new Map<Phrase, LineHit[]>();
  for (const hit of lines.values()) {
    if (hit.kind !== 'hit') continue;
    const members = byPhrase.get(hit.phrase) ?? [];
    members.push(hit);
    byPhrase.set(hit.phrase, members);
  }
  return phrasePlan.phrases.map((phrase): PhrasePart => {
    const hits = byPhrase.get(phrase) ?? [];
    const support = new Map<LinePart, Map<number, number>>();
    const slots = new Map<string, Set<number>>();
    const slotOf = (event: ChartEvent, attack: EventAttack): string =>
      [attack.voice, describeSlot(event, event.bar) ?? event.timeMs].join('|');
    for (const { event } of hits) {
      for (const attack of event.attacks) {
        const part = PART_OF_LAYER[attack.voice];
        if (part === null || !isEligibleAttack(attack)) continue;
        const votes = support.get(part) ?? new Map<number, number>();
        const weight = attack.confidence * (attack.isAccent ? 1.5 : 1);
        votes.set(event.bar, Math.max(weight, votes.get(event.bar) ?? 0));
        support.set(part, votes);
        const key = slotOf(event, attack);
        slots.set(key, (slots.get(key) ?? new Set<number>()).add(event.bar));
      }
    }
    const sourcePart = phrase.source === null ? null : partsByBar.get(phrase.source.firstBar);
    const strength = (part: LinePart): number =>
      [...(support.get(part)?.values() ?? [])].reduce((a, b) => a + b, 0);
    const alternatives = [...support.keys()]
      .filter((part) => part !== phrase.lead)
      .toSorted((a, b) => strength(b) - strength(a));
    let focus = alternatives[0] ?? phrase.lead;
    if (sourcePart && strength(sourcePart) > 0) focus = sourcePart;
    for (let bar = phrase.firstBar; bar <= phrase.lastBar; bar++) partsByBar.set(bar, focus);
    let shape: PhrasePart['shape'] = 'answer';
    if (phrase.energy <= 0.33) shape = 'space';
    if (phrase.energy >= 0.67) shape = 'drive';
    const responses = hits.flatMap((hit): LineHit[] => {
      const { event } = hit;
      if (focus === null) return [];
      const attack = findStrongest(
        event.attacks.filter((a) => isEligibleAttack(a) && PART_OF_LAYER[a.voice] === focus),
      );
      if (attack === undefined) return [];
      const count = slots.get(slotOf(event, attack))?.size ?? 0;
      const bars = Math.max(1, support.get(focus)?.size ?? 0);
      const score = scoreAttack(event, attack);
      const isRecurring = count >= 2 && count * 2 >= bars;
      const hasPitch = attack.pitchMidi !== null && (focus === 'vocal' || focus === 'melody');
      if (!attack.isAccent && !isRecurring && !hasPitch && attack.confidence < 0.7) return [];
      return [
        {
          ...hit,
          stage: 'answer',
          part: focus,
          attack,
          score,
          patternShare: count / bars,
          patternScore: score + (isRecurring ? 0.5 : 0) + (attack.isAccent ? 0.5 : 0),
          isOpening: false,
        },
      ];
    });
    return {
      phrase,
      focus,
      shape,
      responses,
    };
  });
}
