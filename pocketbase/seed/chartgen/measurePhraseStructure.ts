import { isInRange } from '../../../src/range.js';
import { mirrorLane } from './laneAssignment.js';
import {
  findMean,
  type ChartMetrics,
  type MetricInput,
  type PhraseLanes,
} from './metricContext.js';
import { describeSlot, findJaccard } from './phrasePlan.js';

export function measurePhraseStructure(
  input: MetricInput,
  hand: {
    readonly quickJackTimesMs: ReadonlySet<number>;
    readonly fastSameHandTimesMs: ReadonlySet<number>;
  },
): Pick<
  ChartMetrics,
  'phraseContrast' | 'motifRhythmKeep' | 'motifLaneKeep' | 'crossCopyShare' | 'phraseLanes'
> {
  const {
    laneCount,
    context: { phrasePlan },
    lanesByTime,
    eventByTimeMs,
  } = input;
  const { quickJackTimesMs, fastSameHandTimesMs } = hand;
  const phraseLanes: PhraseLanes[] = phrasePlan.phrases.map((phrase) => {
    const slots = new Set<string>();
    const lanesBySlot = new Map<string, string>();
    const laneSequence: string[] = [];
    let strain = 0;
    for (const [timeMs, lanes] of lanesByTime) {
      const event = eventByTimeMs.get(timeMs);
      if (event === undefined || !isInRange(event.bar, phrase.firstBar, phrase.lastBar)) {
        continue;
      }
      strain += (quickJackTimesMs.has(timeMs) ? 1 : 0) + (fastSameHandTimesMs.has(timeMs) ? 1 : 0);
      laneSequence.push(lanes.toSorted((a, b) => a - b).join('+'));
      const slot = describeSlot(event, phrase.firstBar);
      if (slot !== undefined) {
        slots.add(slot);
        lanesBySlot.set(slot, lanes.toSorted((a, b) => a - b).join('+'));
      }
    }
    return {
      phraseIndex: phrase.index,
      slots,
      lanesBySlot,
      laneSequence,
      strain,
    };
  });
  const lanesOfPhrase = (index: number): PhraseLanes | undefined => phraseLanes[index];
  const contrasts: number[] = [];
  const crossCopies: number[] = [];
  const motifRhythms: number[] = [];
  let motifLanePairs = 0;
  let motifLaneMatches = 0;
  for (const phrase of phrasePlan.phrases) {
    const current = lanesOfPhrase(phrase.index);
    const previousPhrase = phrasePlan.phrases[phrase.index - 1];
    const previous = lanesOfPhrase(phrase.index - 1);
    if (
      current !== undefined &&
      previous !== undefined &&
      previousPhrase !== undefined &&
      previousPhrase.motif !== phrase.motif
    ) {
      contrasts.push(1 - findJaccard(current.slots, previous.slots));
      const shared = [...current.slots].filter((slot) => previous.slots.has(slot));
      if (shared.length > 0) {
        crossCopies.push(
          shared.filter((slot) => current.lanesBySlot.get(slot) === previous.lanesBySlot.get(slot))
            .length / shared.length,
        );
      }
    }
    const { source } = phrase;
    if (current === undefined || source === null) {
      continue;
    }
    const length = phrase.lastBar - phrase.firstBar + 1;
    const sourceSlots = new Map<string, string>();
    for (const [timeMs, lanes] of lanesByTime) {
      const event = eventByTimeMs.get(timeMs);
      const slot =
        event === undefined || event.bar < source.firstBar || event.bar >= source.firstBar + length
          ? undefined
          : describeSlot(event, source.firstBar);
      if (slot !== undefined) {
        sourceSlots.set(slot, lanes.toSorted((a, b) => a - b).join('+'));
      }
    }
    motifRhythms.push(findJaccard(current.slots, new Set(sourceSlots.keys())));
    const pairs = [...current.lanesBySlot].flatMap(([slot, lanes]) => {
      const sourceLanes = sourceSlots.get(slot);
      return sourceLanes === undefined
        ? []
        : [
            {
              lanes,
              sourceLanes,
            },
          ];
    });
    const mirrorOf = (lanes: string): string =>
      lanes
        .split('+')
        .map((lane) => mirrorLane(laneCount, Number(lane)))
        .toSorted((a, b) => a - b)
        .join('+');
    const sameCount = pairs.filter(({ lanes, sourceLanes }) => lanes === sourceLanes).length;
    const mirrorCount = pairs.filter(
      ({ lanes, sourceLanes }) => lanes === mirrorOf(sourceLanes),
    ).length;
    motifLanePairs += pairs.length;
    motifLaneMatches += Math.max(sameCount, mirrorCount);
  }

  return {
    phraseContrast: findMean(contrasts),
    motifRhythmKeep: findMean(motifRhythms),
    motifLaneKeep: motifLanePairs === 0 ? null : motifLaneMatches / motifLanePairs,
    crossCopyShare: findMean(crossCopies),
    phraseLanes,
  };
}
