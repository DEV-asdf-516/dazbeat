import { isInRange } from '../../../src/range.js';
import type { Chart, Lane, LaneCount, Note } from '../../../src/rhythm/types.js';
import { countAtOrBefore, type ChartEvent, type ChartTimeline } from './beatGrid.js';
import { type Hand } from './laneAssignment.js';
import { RESIDUAL_QUANTILES } from './metricOnsets.js';
import { type PhrasePlan } from './phrasePlan.js';
import { type RhythmLines } from './rhythmLine.js';

export interface OnsetEnvelope {
  readonly startMs: number;
  readonly hopMs: number;
  readonly values: readonly number[];
}

export interface MeasureContext {
  readonly phraseStartsMs: readonly number[];
  readonly timeline: ChartTimeline;
  readonly phrasePlan: PhrasePlan;
  readonly lines: RhythmLines;
  readonly audioToVideoOffsetMs: number;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly envelope: OnsetEnvelope | null;
  readonly reference?: Chart;
  readonly attackTruthMs?: readonly number[];
}

export interface PhraseLanes {
  readonly phraseIndex: number;
  readonly slots: ReadonlySet<string>;
  readonly lanesBySlot: ReadonlyMap<string, string>;
  readonly laneSequence: readonly string[];
  readonly strain: number;
}

export interface VideoRange {
  readonly startMs: number;
  readonly endMs: number;
  readonly isEndIncluded?: boolean;
}

export const WHOLE_RANGE: VideoRange = {
  startMs: Number.NEGATIVE_INFINITY,
  endMs: Number.POSITIVE_INFINITY,
};

export function isInVideoRange(range: VideoRange, timeMs: number): boolean {
  return range.isEndIncluded === true
    ? isInRange(timeMs, range.startMs, range.endMs)
    : timeMs >= range.startMs && timeMs < range.endMs;
}

export interface SegmentMetrics {
  readonly startMs: number;
  readonly driftMs: number | null;
  readonly beatOffsetMs: number | null;
  readonly beatHitRate: number | null;
  readonly downbeatContrast: number | null;
  readonly referenceBeatOffsetMs: number | null;
  readonly referenceBeatHitRate: number | null;
  readonly referenceDownbeatContrast: number | null;
}

export interface ChartMetrics {
  readonly noteCount: number;
  readonly notesPerSecond: number;
  readonly peakNotes: number;
  readonly phraseNoteCounts: readonly number[];
  readonly chordCount: number;
  readonly chordShapes: ReadonlyMap<string, number>;
  readonly handNoteCounts: Readonly<Record<Hand, number>>;
  readonly fastSameHandCount: number;
  readonly fastJackCount: number;
  readonly patternCount: number;
  readonly topPatternCount: number;
  readonly trillPatternCount: number;
  readonly staircasePatternCount: number;
  readonly holdCount: number;
  readonly otherHandDuringHoldCount: number;
  readonly sameHandDuringHoldCount: number;
  readonly doubleHoldCount: number;
  readonly heldMs: number;
  readonly doubleHeldMs: number;
  readonly bothHandsHeldMs: number;
  readonly lineKeep: number | null;
  readonly lineRestCount: number;
  readonly brokenLineRestCount: number;
  readonly quickJackCount: number;
  readonly handBias: number;
  readonly maxHandNotesPerSecond: number;
  readonly phraseContrast: number | null;
  readonly motifRhythmKeep: number | null;
  readonly motifLaneKeep: number | null;
  readonly crossCopyShare: number | null;
  readonly unmatchedNoteCount: number;
  readonly onsetProximity: number | null;
  readonly weakOnsetShare: number | null;
  readonly envelopeMatch: {
    readonly precision: number;
    readonly recall: number;
    readonly f: number;
  } | null;
  readonly residual: {
    readonly medianMs: number;
    readonly p10Ms: number;
    readonly p90Ms: number;
  } | null;
  readonly segments: readonly SegmentMetrics[];
  readonly separatedAttackKeep: number | null;
  readonly restViolationCount: number;
  readonly holdAgreement: number | null;
  readonly rhythmGroupCompleteness: number | null;
  readonly voiceContinuity: number | null;
  readonly audibilityByTimeMs: ReadonlyMap<number, number>;
  readonly referenceMatch: {
    readonly precision: number;
    readonly recall: number;
    readonly f: number;
  } | null;
  readonly attackTruthMatch: ChartMetrics['referenceMatch'];
  readonly ngramKeep: number | null;
  readonly phraseKeep: number | null;
  readonly phraseLanes: readonly PhraseLanes[];
  readonly startTimesMs: ReadonlySet<number>;
}

export function findMean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

export function findQuantile(sortedValues: readonly number[], quantile: number): number | null {
  return sortedValues[Math.floor(quantile * (sortedValues.length - 1))] ?? null;
}

export function findMedian(values: readonly number[]): number | null {
  return findQuantile(
    values.toSorted((a, b) => a - b),
    RESIDUAL_QUANTILES.median,
  );
}

export interface MetricInput {
  readonly notes: readonly Note[];
  readonly videoNotes: readonly Note[];
  readonly laneCount: LaneCount;
  readonly offsetMs: number;
  readonly range: VideoRange;
  readonly context: MeasureContext;
  readonly lanesByTime: ReadonlyMap<number, readonly Lane[]>;
  readonly eventByTimeMs: ReadonlyMap<number, ChartEvent>;
}

export function findWindow(
  sortedMs: readonly number[],
  timeMs: number,
  halfWidthMs: number,
): [number, number] {
  let first = countAtOrBefore(sortedMs, timeMs - halfWidthMs);
  while ((sortedMs[first - 1] ?? Number.NEGATIVE_INFINITY) >= timeMs - halfWidthMs) {
    first -= 1;
  }
  return [first, countAtOrBefore(sortedMs, timeMs + halfWidthMs)];
}
