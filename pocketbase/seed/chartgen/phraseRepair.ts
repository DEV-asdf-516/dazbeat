import { hasElapsed } from '../../../src/time.js';
import { getDistance } from '../../../src/range.js';
import { type ChartEvent } from './beatGrid.js';
import { isGapAllowed, type DifficultyPlan, type PlannedNote } from './noteSelection.js';
import { type Phrase, type PhrasePlan } from './phrasePlan.js';
import {
  type PhraseReplacement,
  type PlannedOutcome,
  type SpliceRules,
  type VariantOutcome,
} from './songChartTypes.js';

interface PlannedEvent {
  readonly event: ChartEvent;
}

export function findLostCoreEvents(
  planned: Pick<PlannedOutcome, 'plan' | 'dropped'>,
): ReadonlySet<ChartEvent> {
  const eventAt = new Map(planned.plan.notes.map((note) => [note.event.timeMs, note.event]));
  return new Set([
    ...planned.dropped.flatMap((note) => {
      const event = note.isCore ? eventAt.get(note.timeMs) : undefined;
      return event === undefined ? [] : [event];
    }),
    ...planned.plan.decisions.flatMap(({ event, decision }) =>
      decision.kind === 'excluded' && decision.isCore ? [event] : [],
    ),
  ]);
}

export function replaceLostPhrases(
  plan: DifficultyPlan,
  dspPlan: DifficultyPlan,
  phrasePlan: PhrasePlan,
  rules: SpliceRules,
  buildPlanned: (plan: DifficultyPlan) => VariantOutcome,
): VariantOutcome {
  const phraseOf = (event: ChartEvent): Phrase | undefined => phrasePlan.phraseOfBar.get(event.bar);
  const byTime = (a: PlannedEvent, b: PlannedEvent): number =>
    a.event.timeMs - b.event.timeMs || a.event.measuredTimeMs - b.event.measuredTimeMs;
  const dspBars = new Map(dspPlan.bars.map((bar) => [bar.bar, bar]));
  const dspEvents = new Set(dspPlan.notes.map((note) => note.event));
  const splice = (
    phrases: ReadonlySet<Phrase>,
  ): {
    readonly plan: DifficultyPlan;
    readonly boundaryExclusions: PhraseReplacement['boundaryExclusions'];
    readonly shortenedHolds: PhraseReplacement['shortenedHolds'];
  } => {
    const isReplaced = (event: ChartEvent): boolean => {
      const phrase = phraseOf(event);
      return phrase !== undefined && phrases.has(phrase);
    };
    const merged = [
      ...plan.notes.filter(({ event }) => !isReplaced(event)),
      ...dspPlan.notes.filter(({ event }) => isReplaced(event)),
    ].toSorted(byTime);
    const blockerOf = new Map<ChartEvent, number>();
    const kept: PlannedNote[] = [];
    for (const note of merged) {
      const last = kept.at(-1);
      if (
        last === undefined ||
        isReplaced(last.event) === isReplaced(note.event) ||
        isGapAllowed(
          getDistance(Math.round(last.event.timeMs), Math.round(note.event.timeMs)),
          rules.minGapMs,
          rules.toleranceMs,
        )
      ) {
        kept.push(note);
        continue;
      }
      const [weaker] = [last, note]
        .filter((candidate) => !candidate.isCore)
        .toSorted((a, b) => a.event.score - b.event.score);
      if (weaker === undefined) {
        kept.push(note);
        continue;
      }
      blockerOf.set(weaker.event, (weaker === last ? note : last).event.timeMs);
      if (weaker === last) {
        kept.splice(-1, 1, note);
      }
    }
    const notes = kept.map((note, index): PlannedNote => {
      if (note.length.kind !== 'hold') {
        return note;
      }
      const crossing = kept
        .slice(index + 1)
        .find((later) => isReplaced(later.event) !== isReplaced(note.event));
      if (
        crossing === undefined ||
        hasElapsed(note.length.endTimeMs, crossing.event.timeMs, rules.releaseGapMs)
      ) {
        return note;
      }
      const endTimeMs = crossing.event.timeMs - rules.releaseGapMs;
      return {
        ...note,
        length: hasElapsed(note.event.timeMs, endTimeMs, rules.minHoldMs)
          ? {
              kind: 'hold',
              endTimeMs,
            }
          : { kind: 'tap' },
      };
    });
    const decisions = [
      ...plan.decisions.filter(({ event }) => !isReplaced(event)),
      ...dspPlan.decisions.filter(({ event }) => isReplaced(event)),
    ]
      .map(({ event, decision }) => {
        const blockedByMs = blockerOf.get(event);
        return blockedByMs === undefined
          ? {
              event,
              decision,
            }
          : {
              event,
              decision: {
                kind: 'excluded' as const,
                reason: 'gap' as const,
                blockedByMs,
                isCore: false,
              },
            };
      })
      .toSorted(byTime);
    return {
      plan: {
        decisions,
        notes,
        bars: plan.bars.map((bar) =>
          phrases.has(bar.phrase) ? (dspBars.get(bar.bar) ?? bar) : bar,
        ),
        alignment: plan.alignment,
      },
      boundaryExclusions: [...blockerOf]
        .map(([event, blockedByMs]) => ({
          timeMs: event.timeMs,
          blockedByMs,
        }))
        .toSorted((a, b) => a.timeMs - b.timeMs),
      shortenedHolds: notes.flatMap((note, index) =>
        note === kept[index]
          ? []
          : [
              {
                timeMs: note.event.timeMs,
                endTimeMs: note.length.kind === 'hold' ? note.length.endTimeMs : null,
              },
            ],
      ),
    };
  };

  const replaced = new Set<Phrase>();
  const tried = new Set<Phrase>();
  let spliced: ReturnType<typeof splice> | null = null;
  const first = buildPlanned(plan);
  let outcome = first;
  while (outcome.kind === 'valid' && outcome.planned !== null) {
    const { planned } = outcome;
    const plannedEvents = new Set(planned.plan.notes.map((note) => note.event));
    const lostPhrases = [
      ...new Set(
        [...findLostCoreEvents(planned)]
          .filter((event) => plannedEvents.has(event) || dspEvents.has(event))
          .flatMap((event) => phraseOf(event) ?? []),
      ),
    ].filter((phrase) => !tried.has(phrase));
    if (lostPhrases.length === 0) {
      break;
    }
    lostPhrases.forEach((phrase) => tried.add(phrase));
    const together = splice(new Set([...replaced, ...lostPhrases]));
    let next = buildPlanned(together.plan);
    if (next.kind === 'valid') {
      lostPhrases.forEach((phrase) => replaced.add(phrase));
      spliced = together;
    } else {
      next = outcome;
      for (const phrase of lostPhrases.length > 1 ? lostPhrases : []) {
        const single = splice(new Set([...replaced, phrase]));
        const built = buildPlanned(single.plan);
        if (built.kind === 'valid') {
          replaced.add(phrase);
          spliced = single;
          next = built;
        }
      }
    }
    if (next === outcome) {
      break;
    }
    outcome = next;
  }
  if (outcome.kind !== 'valid' || outcome.planned === null) {
    return outcome;
  }
  const firstPlanned = first.kind === 'valid' ? first.planned : null;
  const reasonOf = new Map(
    (firstPlanned?.plan.decisions ?? []).flatMap(({ event, decision }) =>
      decision.kind === 'excluded' ? [[event, decision.reason] as const] : [],
    ),
  );
  const firstBarsOf = (isIncluded: (phrase: Phrase) => boolean): number[] =>
    phrasePlan.phrases.filter(isIncluded).map((phrase) => phrase.firstBar);
  return {
    ...outcome,
    planned: {
      ...outcome.planned,
      replacement: {
        lostCores: [...(firstPlanned === null ? [] : findLostCoreEvents(firstPlanned))]
          .map((event) => ({
            timeMs: event.timeMs,
            lostIn: reasonOf.get(event) ?? ('laneSearch' as const),
          }))
          .toSorted((a, b) => a.timeMs - b.timeMs),
        replacedPhraseBars: firstBarsOf((phrase) => replaced.has(phrase)),
        skippedPhraseBars: firstBarsOf((phrase) => tried.has(phrase) && !replaced.has(phrase)),
        boundaryExclusions: spliced?.boundaryExclusions ?? [],
        shortenedHolds: spliced?.shortenedHolds ?? [],
      },
    },
  };
}
