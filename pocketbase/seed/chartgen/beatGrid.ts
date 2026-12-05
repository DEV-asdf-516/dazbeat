import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance, isInRange } from '../../../src/range.js';
import type { ChartFeatures, FeatureOnset, SoundLayer } from './chartFeatures.js';
import {
  BEAT_SMOOTHING,
  DIVISION_SIMPLICITY,
  EVENT_MERGE_MS,
  GRID_DIVISORS,
  HOLD_END_SNAP_MS,
  LAYER_WEIGHTS,
  MULTI_LAYER_BONUS,
  PHASE_CORRECTION,
  PHASE_LAYERS,
  POSITION_WEIGHTS,
  PRIMARY_LAYER_ORDER,
  SNAP,
  STABLE_INTERVAL,
} from './chartPolicy.js';

export interface ChartTimeBounds {
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly minOffsetMs: number;
  readonly maxOffsetMs: number;
}

export type GridDivision = 'downbeat' | 'beat' | 'half' | 'quarter' | 'third' | 'sixth';

export type EventPosition =
  | {
      readonly kind: 'grid';
      readonly division: GridDivision;
      readonly beatInBar: number;
      readonly numerator: number;
      readonly denominator: number;
    }
  | { readonly kind: 'offGrid'; readonly beatInBar: number }
  | { readonly kind: 'ungridded' };

export interface ChartEvent {
  readonly timeMs: number;
  readonly measuredTimeMs: number;
  readonly bar: number;
  readonly position: EventPosition;
  readonly beatIntervalMs: number | null;
  readonly layers: Readonly<Partial<Record<SoundLayer, number>>>;
  readonly primaryLayer: SoundLayer;
  readonly pitchMidi: number | null;
  readonly sustainMs: number;
  readonly score: number;
}

export interface ChartTimeline {
  readonly gridOffsetMs: number;
  readonly beatTimesMs: readonly number[];
  readonly unstableRanges: readonly { readonly startMs: number; readonly endMs: number }[];
  readonly barStartTimesMs: readonly number[];
  readonly events: readonly ChartEvent[];
}

interface BeatLabel {
  readonly bar: number;
  readonly beatInBar: number;
  readonly isDownbeat: boolean;
}

interface GridPoint {
  readonly timeMs: number;
  readonly division: GridDivision;
  readonly beatIndex: number;
  readonly numerator: number;
  readonly denominator: number;
}

interface EventDraft {
  readonly timeMs: number;
  readonly position: EventPosition;
  readonly bar: number;
  readonly beatIntervalMs: number | null;
  readonly onsets: FeatureOnset[];
}

const DIVISIONS_BY_DENOMINATOR: ReadonlyMap<number, GridDivision> = new Map([
  [2, 'half'],
  [3, 'third'],
  [4, 'quarter'],
  [6, 'sixth'],
]);

function countAtOrBefore(sortedMs: readonly number[], targetMs: number): number {
  let low = 0;
  let high = sortedMs.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (requireDefined(sortedMs[middle], 'Missing sorted value', middle) <= targetMs) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = requireDefined(sorted[middle], 'Cannot take the median of no values');
  return sorted.length % 2 === 1
    ? upper
    : (requireDefined(sorted[middle - 1], 'Missing median value') + upper) / 2;
}

function isStableInterval(
  beatTimesMs: readonly number[],
  unstableRanges: ChartTimeline['unstableRanges'],
  index: number,
): boolean {
  const startMs = requireDefined(beatTimesMs[index], 'Missing interval start beat', index);
  const endMs = requireDefined(beatTimesMs[index + 1], 'Missing interval end beat', index);
  return !unstableRanges.some((range) => range.startMs <= startMs && endMs <= range.endMs);
}

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}

function placeOnGrid(
  onset: FeatureOnset,
  beatTimesMs: readonly number[],
  beatLabels: readonly BeatLabel[],
  index: number,
): EventDraft {
  const startMs = requireDefined(beatTimesMs[index], 'Missing interval start beat', index);
  const endMs = requireDefined(beatTimesMs[index + 1], 'Missing interval end beat', index);
  const lengthMs = endMs - startMs;
  const startLabel = requireDefined(beatLabels[index], 'Missing beat label', index);
  const fractions = new Set<string>();
  const points: GridPoint[] = [];
  for (const divisor of GRID_DIVISORS) {
    for (let step = 0; step <= divisor; step += 1) {
      const commonDivisor = greatestCommonDivisor(step, divisor);
      const numerator = step / commonDivisor;
      const denominator = divisor / commonDivisor;
      const fraction = `${numerator}/${denominator}`;
      if (fractions.has(fraction)) {
        continue;
      }
      fractions.add(fraction);
      if (numerator === 0 || numerator === denominator) {
        const beatIndex = numerator === 0 ? index : index + 1;
        const label = requireDefined(beatLabels[beatIndex], 'Missing beat label', beatIndex);
        points.push({
          timeMs: requireDefined(beatTimesMs[beatIndex], 'Missing beat', beatIndex),
          division: label.isDownbeat ? 'downbeat' : 'beat',
          beatIndex,
          numerator: 0,
          denominator: 1,
        });
        continue;
      }
      points.push({
        timeMs: startMs + (lengthMs * numerator) / denominator,
        division: requireDefined(
          DIVISIONS_BY_DENOMINATOR.get(denominator),
          'No grid division for denominator',
          denominator,
        ),
        beatIndex: index,
        numerator,
        denominator,
      });
    }
  }

  const distanceOf = (point: GridPoint): number => getDistance(point.timeMs, onset.timeMs);
  const rankOf = (point: GridPoint): number => DIVISION_SIMPLICITY[point.division];
  const byDistance = points.toSorted(
    (a, b) => distanceOf(a) - distanceOf(b) || rankOf(a) - rankOf(b),
  );
  const nearest = requireDefined(byDistance[0], 'No grid points');
  const simpler = byDistance
    .filter(
      (point) =>
        rankOf(point) < rankOf(nearest) &&
        distanceOf(point) <= distanceOf(nearest) + SNAP.simplerPreferenceMs,
    )
    .toSorted((a, b) => rankOf(a) - rankOf(b) || distanceOf(a) - distanceOf(b))[0];
  let chosen = simpler ?? nearest;
  if (rankOf(chosen) > DIVISION_SIMPLICITY.quarter) {
    const basic = requireDefined(
      byDistance.find((point) => rankOf(point) <= DIVISION_SIMPLICITY.quarter),
      'No beat grid point',
    );
    if (distanceOf(basic) - distanceOf(chosen) < SNAP.tupletAdvantageMs) {
      chosen = basic;
    }
  }

  if (distanceOf(chosen) > SNAP.maxDistanceMs) {
    return {
      timeMs: onset.timeMs,
      position: {
        kind: 'offGrid',
        beatInBar: startLabel.beatInBar,
      },
      bar: startLabel.bar,
      beatIntervalMs: lengthMs,
      onsets: [onset],
    };
  }
  const label = requireDefined(
    beatLabels[chosen.beatIndex],
    'Missing beat label',
    chosen.beatIndex,
  );
  return {
    timeMs: chosen.timeMs,
    position: {
      kind: 'grid',
      division: chosen.division,
      beatInBar: label.beatInBar,
      numerator: chosen.numerator,
      denominator: chosen.denominator,
    },
    bar: label.bar,
    beatIntervalMs: lengthMs,
    onsets: [onset],
  };
}

function summarizeEvent(draft: EventDraft): ChartEvent {
  const layers: Partial<Record<SoundLayer, number>> = {};
  draft.onsets.forEach(
    (onset) => (layers[onset.layer] = Math.max(layers[onset.layer] ?? 0, onset.strength)),
  );
  const strongestOf = (onsets: readonly FeatureOnset[]): FeatureOnset | undefined =>
    onsets.reduce<FeatureOnset | undefined>(
      (strongest, onset) =>
        strongest === undefined || onset.strength > strongest.strength ? onset : strongest,
      undefined,
    );
  const strongest = requireDefined(strongestOf(draft.onsets), 'Event without onsets');
  const pitched =
    strongestOf(draft.onsets.filter((onset) => onset.layer === 'vocal')) ??
    strongestOf(draft.onsets.filter((onset) => onset.layer === 'melody'));
  let primaryLayer = strongest.layer;
  let primaryWeightedStrength = Number.NEGATIVE_INFINITY;
  for (const layer of PRIMARY_LAYER_ORDER) {
    const strength = layers[layer];
    if (strength !== undefined && strength * LAYER_WEIGHTS[layer] > primaryWeightedStrength) {
      primaryLayer = layer;
      primaryWeightedStrength = strength * LAYER_WEIGHTS[layer];
    }
  }
  const strongLayerCount = Object.values(layers).filter(
    (strength) => strength >= MULTI_LAYER_BONUS.minStrength,
  ).length;
  const positionKey =
    draft.position.kind === 'grid' ? draft.position.division : draft.position.kind;
  return {
    timeMs: draft.timeMs,
    measuredTimeMs: strongest.timeMs,
    bar: draft.bar,
    position: draft.position,
    beatIntervalMs: draft.beatIntervalMs,
    layers,
    primaryLayer,
    pitchMidi: pitched?.pitchMidi ?? null,
    sustainMs: pitched?.sustainMs ?? 0,
    score:
      primaryWeightedStrength *
      POSITION_WEIGHTS[positionKey] *
      (1 + MULTI_LAYER_BONUS.perLayer * (Math.max(1, strongLayerCount) - 1)),
  };
}

export function isWithinChartBounds(bounds: ChartTimeBounds, videoMs: number): boolean {
  return (
    Math.round(videoMs + bounds.minOffsetMs) >= bounds.gameStartMs &&
    Math.round(videoMs + bounds.maxOffsetMs) <= bounds.gameEndMs
  );
}

export function buildChartTimeline(
  features: ChartFeatures,
  bounds: ChartTimeBounds,
): ChartTimeline {
  const measuredBeatTimesMs = features.beats.map(
    (beat) => beat.timeMs + features.audioToVideoOffsetMs,
  );
  const onsets = features.onsets.map((onset) => ({
    ...onset,
    timeMs: onset.timeMs + features.audioToVideoOffsetMs,
  }));

  const beatLabels: BeatLabel[] = [];
  let bar = 0;
  let beatInBar = 0;
  for (const beat of features.beats) {
    bar += beat.isDownbeat ? 1 : 0;
    beatInBar = beat.isDownbeat ? 1 : beatInBar + 1;
    beatLabels.push({
      bar,
      beatInBar,
      isDownbeat: beat.isDownbeat,
    });
  }

  const measuredIntervalsMs = measuredBeatTimesMs
    .slice(1)
    .map(
      (endMs, index) => endMs - requireDefined(measuredBeatTimesMs[index], 'Missing beat', index),
    );
  const unstableIndexRanges: { startIndex: number; endIndex: number }[] = [];
  const beatRunIds: number[] = [0];
  for (const [index, lengthMs] of measuredIntervalsMs.entries()) {
    const neighborsMs = measuredIntervalsMs.slice(
      Math.max(0, index - STABLE_INTERVAL.neighborCount),
      index + STABLE_INTERVAL.neighborCount + 1,
    );
    const isStable =
      isInRange(lengthMs, STABLE_INTERVAL.minMs, STABLE_INTERVAL.maxMs) &&
      getDistance(lengthMs / median(neighborsMs), 1) <= STABLE_INTERVAL.tolerance;
    const previousRunId = requireDefined(beatRunIds[index], 'Missing beat run', index);
    beatRunIds.push(isStable ? previousRunId : previousRunId + 1);
    if (isStable) {
      continue;
    }
    const last = unstableIndexRanges.at(-1);
    if (last?.endIndex === index) {
      last.endIndex = index + 1;
    } else {
      unstableIndexRanges.push({
        startIndex: index,
        endIndex: index + 1,
      });
    }
  }
  const rawBeatTimesMs = measuredBeatTimesMs.map((timeMs, index) => {
    const runId = beatRunIds[index];
    const windowIndexes = measuredBeatTimesMs
      .map((_, candidate) => candidate)
      .slice(
        Math.max(0, index - BEAT_SMOOTHING.radiusBeats),
        index + BEAT_SMOOTHING.radiusBeats + 1,
      )
      .filter((candidate) => beatRunIds[candidate] === runId);
    if (windowIndexes.length < BEAT_SMOOTHING.minBeats) {
      return timeMs;
    }
    const windowIntervalsMs = windowIndexes
      .slice(1)
      .map((candidate) =>
        requireDefined(measuredIntervalsMs[candidate - 1], 'Missing interval', candidate),
      );
    const typicalIntervalMs = median(windowIntervalsMs);
    if (
      windowIntervalsMs.some(
        (lengthMs) =>
          getDistance(lengthMs, typicalIntervalMs) > BEAT_SMOOTHING.maxIntervalDeviationMs,
      )
    ) {
      return timeMs;
    }
    const meanIndex =
      windowIndexes.reduce((sum, candidate) => sum + candidate, 0) / windowIndexes.length;
    const windowTimesMs = windowIndexes.map((candidate) =>
      requireDefined(measuredBeatTimesMs[candidate], 'Missing beat', candidate),
    );
    const meanTimeMs = windowTimesMs.reduce((sum, value) => sum + value, 0) / windowTimesMs.length;
    let covariance = 0;
    let variance = 0;
    for (const [position, candidate] of windowIndexes.entries()) {
      covariance +=
        (candidate - meanIndex) *
        (requireDefined(windowTimesMs[position], 'Missing beat', position) - meanTimeMs);
      variance += (candidate - meanIndex) ** 2;
    }
    return meanTimeMs + (covariance / variance) * (index - meanIndex);
  });
  const intervalsMs = rawBeatTimesMs
    .slice(1)
    .map((endMs, index) => endMs - requireDefined(rawBeatTimesMs[index], 'Missing beat', index));
  const rawUnstableRanges = unstableIndexRanges.map(({ startIndex, endIndex }) => ({
    startMs: requireDefined(rawBeatTimesMs[startIndex], 'Missing beat', startIndex),
    endMs: requireDefined(rawBeatTimesMs[endIndex], 'Missing beat', endIndex),
  }));

  const deviationsMs: number[] = [];
  for (const onset of onsets) {
    if (!PHASE_LAYERS.includes(onset.layer) || onset.strength < PHASE_CORRECTION.minStrength) {
      continue;
    }
    const index = countAtOrBefore(rawBeatTimesMs, onset.timeMs) - 1;
    const startMs = rawBeatTimesMs[index];
    const lengthMs = intervalsMs[index];
    if (
      startMs === undefined ||
      lengthMs === undefined ||
      !isStableInterval(rawBeatTimesMs, rawUnstableRanges, index)
    ) {
      continue;
    }
    const stepMs = lengthMs / PHASE_CORRECTION.divisor;
    const deviationMs =
      onset.timeMs - (startMs + stepMs * Math.round((onset.timeMs - startMs) / stepMs));
    if (getDistance(deviationMs, 0) <= PHASE_CORRECTION.maxDeviationMs) {
      deviationsMs.push(deviationMs);
    }
  }
  const gridOffsetMs =
    deviationsMs.length >= PHASE_CORRECTION.minSampleCount
      ? Number(
          clamp(
            median(deviationsMs),
            -PHASE_CORRECTION.maxOffsetMs,
            PHASE_CORRECTION.maxOffsetMs,
          ).toFixed(1),
        )
      : 0;

  const beatTimesMs = rawBeatTimesMs.map((timeMs) => timeMs + gridOffsetMs);
  const barStartTimesMs = beatTimesMs.filter((_, index) => beatLabels[index]?.isDownbeat === true);
  const unstableRanges = rawUnstableRanges.map(({ startMs, endMs }) => ({
    startMs: startMs + gridOffsetMs,
    endMs: endMs + gridOffsetMs,
  }));

  const hasStableInterval = beatTimesMs
    .slice(1)
    .some((_, index) => isStableInterval(beatTimesMs, unstableRanges, index));
  const snappedDrafts = new Map<number, EventDraft>();
  const looseDrafts: EventDraft[] = [];
  for (const onset of onsets) {
    const index = countAtOrBefore(beatTimesMs, onset.timeMs) - 1;
    if (
      index < 0 ||
      index >= beatTimesMs.length - 1 ||
      !isStableInterval(beatTimesMs, unstableRanges, index)
    ) {
      looseDrafts.push({
        timeMs: onset.timeMs,
        position: { kind: 'ungridded' },
        bar: hasStableInterval ? countAtOrBefore(barStartTimesMs, onset.timeMs) : 0,
        beatIntervalMs: null,
        onsets: [onset],
      });
      continue;
    }
    const draft = placeOnGrid(onset, beatTimesMs, beatLabels, index);
    if (draft.position.kind !== 'grid') {
      looseDrafts.push(draft);
      continue;
    }
    const existing = snappedDrafts.get(draft.timeMs);
    if (existing === undefined) {
      snappedDrafts.set(draft.timeMs, draft);
    } else {
      existing.onsets.push(onset);
    }
  }

  const drafts = [...snappedDrafts.values()].toSorted((a, b) => a.timeMs - b.timeMs);
  const draftTimesMs = drafts.map((draft) => draft.timeMs);
  const looseByStrength = looseDrafts
    .map((draft) => ({
      draft,
      onset: requireDefined(draft.onsets[0], 'Missing onset'),
    }))
    .toSorted(
      (a, b) =>
        b.onset.strength - a.onset.strength ||
        a.onset.timeMs - b.onset.timeMs ||
        a.onset.layer.localeCompare(b.onset.layer),
    );
  for (const { draft: loose } of looseByStrength) {
    const insertAt = countAtOrBefore(draftTimesMs, loose.timeMs);
    const nearby = [drafts[insertAt - 1], drafts[insertAt]]
      .filter((draft) => draft !== undefined)
      .filter((draft) => getDistance(draft.timeMs, loose.timeMs) <= EVENT_MERGE_MS)
      .toSorted(
        (a, b) => getDistance(a.timeMs, loose.timeMs) - getDistance(b.timeMs, loose.timeMs),
      )[0];
    if (nearby === undefined) {
      drafts.splice(insertAt, 0, loose);
      draftTimesMs.splice(insertAt, 0, loose.timeMs);
    } else {
      nearby.onsets.push(...loose.onsets);
    }
  }

  return {
    gridOffsetMs,
    beatTimesMs,
    unstableRanges,
    barStartTimesMs,
    events: drafts
      .filter((draft) => isWithinChartBounds(bounds, draft.timeMs))
      .map((draft) => summarizeEvent(draft)),
  };
}

export function snapHoldEndMs(timeline: ChartTimeline, startMs: number, rawEndMs: number): number {
  const latestMs = rawEndMs + HOLD_END_SNAP_MS;
  const { beatTimesMs, unstableRanges } = timeline;
  const firstIndex = countAtOrBefore(beatTimesMs, startMs) - 1;
  const latestBeatIndex = countAtOrBefore(beatTimesMs, latestMs) - 1;
  const isOnBeat = beatTimesMs[latestBeatIndex] === latestMs;
  const lastIndex = isOnBeat ? latestBeatIndex - 1 : latestBeatIndex;
  if (firstIndex < 0 || lastIndex >= beatTimesMs.length - 1) {
    return rawEndMs;
  }
  for (let index = firstIndex; index <= lastIndex; index += 1) {
    if (!isStableInterval(beatTimesMs, unstableRanges, index)) {
      return rawEndMs;
    }
  }
  if (isOnBeat) {
    return latestMs;
  }
  const beatMs = requireDefined(beatTimesMs[lastIndex], 'Missing beat', lastIndex);
  const nextBeatMs = requireDefined(beatTimesMs[lastIndex + 1], 'Missing beat', lastIndex + 1);
  const halfMs = beatMs + (nextBeatMs - beatMs) / 2;
  return halfMs <= latestMs ? halfMs : beatMs;
}
