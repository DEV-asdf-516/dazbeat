import { requireDefined } from '../../../src/invariant.js';
import { isInRange } from '../../../src/range.js';
import { placeOnTimeline } from './beatGrid.js';
import { CORE_DIVISIONS } from './chartPolicy.js';
import {
  findMean,
  findMedian,
  findWindow,
  isInVideoRange,
  type ChartMetrics,
  type MetricInput,
  type SegmentMetrics,
} from './metricContext.js';
import { matchOnsets } from './metricOnsets.js';
import { findJaccard } from './phrasePlan.js';

import type { SoundAlignmentEvidence } from './measureSoundAlignment.js';
const BEAT_SEARCH_FRACTION = 1 / 4;
const NGRAM_LENGTH = 4;
const NGRAM_STEPS_PER_BEAT = 24;
export function measureTiming(
  input: MetricInput,
  sound: SoundAlignmentEvidence,
): Pick<ChartMetrics, 'segments' | 'referenceMatch' | 'ngramKeep' | 'phraseKeep'> {
  const { range, context, lanesByTime } = input;
  const { envelope, timeline, phrasePlan } = context;
  const noteTimesMs = [...lanesByTime.keys()];
  const { envelopePeaks, envelopePeakTimesMs, residualByTimeMs } = sound;
  const referenceTimesMs =
    context.reference === undefined
      ? null
      : [
          ...new Set(
            context.reference.notes
              .map((note) => note.timeMs - (context.reference?.offsetMs ?? 0))
              .filter((timeMs) => isInVideoRange(range, timeMs)),
          ),
        ].toSorted((a, b) => a - b);

  const onBeatResiduals = [...residualByTimeMs].filter(([timeMs]) => {
    const { position } = placeOnTimeline(timeline, timeMs);
    return position.kind === 'grid' && CORE_DIVISIONS.includes(position.division);
  });
  const segments = timeline.gridSegments.flatMap(
    ({ beatsMs, firstBeatIndex }): SegmentMetrics[] => {
      const startMs = beatsMs[0];
      const endMs = beatsMs.at(-1);
      if (startMs === undefined || endMs === undefined) {
        return [];
      }
      const beats = beatsMs.flatMap((beatMs, index) => {
        const nextMs = beatsMs[index + 1];
        const previousMs = beatsMs[index - 1];
        const intervalMs = (nextMs ?? beatMs) - beatMs || beatMs - (previousMs ?? beatMs);
        const isDownbeat = requireDefined(
          timeline.beatLabels[firstBeatIndex + index],
          'Missing beat label',
          firstBeatIndex + index,
        ).isDownbeat;
        return intervalMs > 0 && isInVideoRange(range, beatMs)
          ? [
              {
                beatMs,
                searchMs: BEAT_SEARCH_FRACTION * intervalMs,
                isDownbeat,
              },
            ]
          : [];
      });
      const measureBeats = (
        offsetAt: (beatMs: number, searchMs: number) => number | undefined,
        levelAt: (beatMs: number, searchMs: number) => number,
      ): {
        offsetMs: number | null;
        hitRate: number | null;
        contrast: number | null;
      } => {
        const offsetsMs = beats.flatMap(({ beatMs, searchMs }) => {
          const beatOffsetMs = offsetAt(beatMs, searchMs);
          return beatOffsetMs === undefined ? [] : [beatOffsetMs];
        });
        const meanLevel = (isDownbeat: boolean): number | null =>
          findMean(
            beats
              .filter((beat) => beat.isDownbeat === isDownbeat)
              .map(({ beatMs, searchMs }) => levelAt(beatMs, searchMs)),
          );
        const downbeatMean = meanLevel(true);
        const otherMean = meanLevel(false);
        return {
          offsetMs: findMedian(offsetsMs),
          hitRate: beats.length === 0 ? null : offsetsMs.length / beats.length,
          contrast:
            downbeatMean === null || otherMean === null || otherMean === 0
              ? null
              : downbeatMean / otherMean,
        };
      };
      const envelopeOffsetAt = (beatMs: number, searchMs: number): number | undefined => {
        const largest = envelopePeaks
          .slice(...findWindow(envelopePeakTimesMs, beatMs, searchMs))
          .toSorted((a, b) => b.value - a.value)[0];
        return largest === undefined ? undefined : largest.timeMs - beatMs;
      };
      const envelopeLevelAt = (beatMs: number): number =>
        envelope === null
          ? 0
          : (envelope.values[
              Math.round(
                (beatMs - context.audioToVideoOffsetMs - envelope.startMs) / envelope.hopMs,
              )
            ] ?? 0);
      const envelopeBeats =
        envelope === null ? null : measureBeats(envelopeOffsetAt, envelopeLevelAt);
      const referenceOffsetAt = (beatMs: number, searchMs: number): number | undefined => {
        if (referenceTimesMs === null) {
          return undefined;
        }
        return referenceTimesMs
          .slice(...findWindow(referenceTimesMs, beatMs, searchMs))
          .map((timeMs) => timeMs - beatMs)
          .toSorted((a, b) => Math.abs(a) - Math.abs(b))[0];
      };
      const referenceLevelAt = (beatMs: number, searchMs: number): number =>
        referenceOffsetAt(beatMs, searchMs) === undefined ? 0 : 1;
      const referenceBeats =
        referenceTimesMs === null ? null : measureBeats(referenceOffsetAt, referenceLevelAt);
      return [
        {
          startMs,
          driftMs: findMedian(
            onBeatResiduals
              .filter(([timeMs]) => isInRange(timeMs, startMs, endMs))
              .map(([, residualMs]) => residualMs),
          ),
          beatOffsetMs: envelopeBeats?.offsetMs ?? null,
          beatHitRate: envelopeBeats?.hitRate ?? null,
          downbeatContrast: envelopeBeats?.contrast ?? null,
          referenceBeatOffsetMs: referenceBeats?.offsetMs ?? null,
          referenceBeatHitRate: referenceBeats?.hitRate ?? null,
          referenceDownbeatContrast: referenceBeats?.contrast ?? null,
        },
      ];
    },
  );

  let referenceMatch: ChartMetrics['referenceMatch'] = null;
  let ngramKeep: number | null = null;
  let phraseKeep: number | null = null;
  if (referenceTimesMs !== null) {
    referenceMatch = matchOnsets(noteTimesMs, referenceTimesMs);

    const countNgrams = (timesMs: readonly number[]): Map<string, number> => {
      const counts = new Map<string, number>();
      for (let first = 0; first + NGRAM_LENGTH <= timesMs.length; first += 1) {
        const window = timesMs.slice(first, first + NGRAM_LENGTH);
        const { beatIntervalMs } = placeOnTimeline(timeline, requireDefined(window[0], 'No onset'));
        if (beatIntervalMs === null) {
          continue;
        }
        const key = window
          .slice(1)
          .map((timeMs, index) =>
            Math.round(
              ((timeMs - (window[index] ?? timeMs)) / beatIntervalMs) * NGRAM_STEPS_PER_BEAT,
            ),
          )
          .join(' ');
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return counts;
    };
    const chartNgrams = countNgrams(noteTimesMs);
    const referenceNgrams = countNgrams(referenceTimesMs);
    const referenceNgramCount = [...referenceNgrams.values()].reduce((sum, n) => sum + n, 0);
    ngramKeep =
      referenceNgramCount === 0
        ? null
        : [...referenceNgrams].reduce(
            (sum, [key, count]) => sum + Math.min(count, chartNgrams.get(key) ?? 0),
            0,
          ) / referenceNgramCount;

    const slotsByPhrase = (timesMs: readonly number[]): Map<number, Set<string>> => {
      const slots = new Map<number, Set<string>>();
      for (const timeMs of timesMs) {
        const placement = placeOnTimeline(timeline, timeMs);
        const phrase = phrasePlan.phraseOfBar.get(placement.bar);
        if (phrase !== undefined) {
          slots.set(
            phrase.index,
            (slots.get(phrase.index) ?? new Set()).add(String(placement.timeMs)),
          );
        }
      }
      return slots;
    };
    const chartSlots = slotsByPhrase(noteTimesMs);
    const referenceSlots = slotsByPhrase(referenceTimesMs);
    phraseKeep = findMean(
      [...new Set([...chartSlots.keys(), ...referenceSlots.keys()])].map((phraseIndex) =>
        findJaccard(
          chartSlots.get(phraseIndex) ?? new Set(),
          referenceSlots.get(phraseIndex) ?? new Set(),
        ),
      ),
    );
  }
  return {
    segments,
    referenceMatch,
    ngramKeep,
    phraseKeep,
  };
}
