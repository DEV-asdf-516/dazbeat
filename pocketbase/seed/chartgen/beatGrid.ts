import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance, isInRange } from '../../../src/range.js';
import type {
  AttackWitness,
  ChartFeatures,
  EventSource,
  FeatureEvent,
  SoundLayer,
} from './chartFeatures.js';
import {
  DIVISION_SIMPLICITY,
  GRID_DIVISORS,
  LAYER_WEIGHTS,
  MULTI_LAYER_BONUS,
  POSITION_WEIGHTS,
  PRIMARY_LAYER_ORDER,
  SNAP_FALLBACK_SPREAD_MS,
  SNAP_SIGMA_SPREAD,
  type PositionKey,
} from './chartPolicy.js';

export interface ChartTimeBounds {
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly minOffsetMs: number;
  readonly maxOffsetMs: number;
}

export type GridDivision = 'downbeat' | 'beat' | 'half' | 'quarter' | 'third' | 'sixth' | 'eighth';

export type EventPosition =
  | {
      readonly kind: 'grid';
      readonly division: GridDivision;
      readonly beatInBar: number;
      readonly numerator: number;
      readonly denominator: number;
    }
  | {
      readonly kind: 'offGrid';
      readonly division: GridDivision;
      readonly beatInBar: number;
      readonly numerator: number;
      readonly denominator: number;
    }
  | { readonly kind: 'ungridded' };

export type SnapResult =
  | { readonly kind: 'snapped'; readonly division: GridDivision; readonly residualMs: number }
  | { readonly kind: 'raw'; readonly reason: 'ambiguous' | 'spread' | 'free' };

export interface EventAttack {
  readonly isEntrance?: boolean;
  readonly voice: SoundLayer;
  readonly source: EventSource;
  readonly corroboratedBy: AttackWitness | 'vocalEnergy' | 'instrument' | null;
  readonly timeMs: number;
  readonly confidence: number;
  readonly audibilityDb: number;
  readonly isAccent: boolean;
  readonly pitchMidi: number | null;
  readonly sustainMs: number;
  readonly sustainConfidence: number | null;
}

export function isEligibleAttack(attack: EventAttack): boolean {
  return attack.source === 'adtof' || attack.corroboratedBy !== null;
}

export interface ChartEvent {
  readonly intensity?: number;
  readonly timeMs: number;
  readonly measuredTimeMs: number;
  readonly bar: number;
  readonly position: EventPosition;
  readonly beatIntervalMs: number | null;
  readonly layers: Readonly<Partial<Record<SoundLayer, number>>>;
  readonly primaryLayer: SoundLayer;
  readonly pitchMidi: number | null;
  readonly sustainMs: number;
  readonly sustainConfidence: number | null;
  readonly score: number;
  readonly attacks: readonly EventAttack[];
  readonly snap: SnapResult;
  readonly isAccent: boolean;
}

export interface TimeRange {
  readonly startMs: number;
  readonly endMs: number;
}

export interface FreeRange extends TimeRange {
  readonly trackerBeatIntervalMs: number | null;
}

export interface GridPoint {
  readonly timeMs: number;
  readonly division: GridDivision;
  readonly beatIndex: number;
  readonly numerator: number;
  readonly denominator: number;
}

export interface GridSegment {
  readonly firstBeatIndex: number;
  readonly beatsMs: readonly number[];
  readonly points: readonly GridPoint[];
  readonly pointTimesMs: readonly number[];
}

export interface ChartTimeline {
  readonly beatTimesMs: readonly number[];
  readonly beatLabels: readonly BeatLabel[];
  readonly barStartTimesMs: readonly number[];
  readonly freeRanges: readonly FreeRange[];
  readonly gridSegments: readonly GridSegment[];
  readonly snapSpreadMs: number;
  readonly sigmaMs: number | null;
  readonly frameMs: Readonly<Record<string, number>>;
  readonly mixAttackTimesMs: readonly number[];
  readonly events: readonly ChartEvent[];
}

export interface TimePlacement {
  readonly timeMs: number;
  readonly bar: number;
  readonly position: EventPosition;
  readonly beatIntervalMs: number | null;
  readonly snap: SnapResult;
}

export interface BeatLabel {
  readonly bar: number;
  readonly beatInBar: number;
  readonly isDownbeat: boolean;
}

type GridPlacement =
  | { readonly kind: 'snapped'; readonly point: GridPoint; readonly intervalMs: number }
  | {
      readonly kind: 'raw';
      readonly reason: 'ambiguous' | 'spread';
      readonly nearest: GridPoint;
      readonly intervalMs: number;
    }
  | { readonly kind: 'free' };

const COARSEST_SLOT_DENOMINATOR = 4;

const DIVISIONS_BY_DENOMINATOR: ReadonlyMap<number, GridDivision> = new Map([
  [2, 'half'],
  [3, 'third'],
  [4, 'quarter'],
  [6, 'sixth'],
  [8, 'eighth'],
]);

function greatestCommonDivisor(a: number, b: number): number {
  return b === 0 ? a : greatestCommonDivisor(b, a % b);
}

const SUBDIVISIONS: readonly { readonly numerator: number; readonly denominator: number }[] = [
  ...new Map(
    GRID_DIVISORS.flatMap((divisor) =>
      Array.from({ length: divisor - 1 }, (_, index) => {
        const step = index + 1;
        const commonDivisor = greatestCommonDivisor(step, divisor);
        return {
          numerator: step / commonDivisor,
          denominator: divisor / commonDivisor,
        };
      }),
    ).map((fraction) => [`${fraction.numerator}/${fraction.denominator}`, fraction]),
  ).values(),
];

export function countAtOrBefore(sortedMs: readonly number[], targetMs: number): number {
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

function buildGridSegment(
  beatsMs: readonly number[],
  labels: readonly BeatLabel[],
  firstBeatIndex: number,
): GridSegment {
  const points: GridPoint[] = [];
  for (const [index, beatMs] of beatsMs.entries()) {
    const label = requireDefined(labels[index], 'Missing beat label', index);
    points.push({
      timeMs: beatMs,
      division: label.isDownbeat ? 'downbeat' : 'beat',
      beatIndex: firstBeatIndex + index,
      numerator: 0,
      denominator: 1,
    });
    const nextMs = beatsMs[index + 1];
    if (nextMs === undefined) {
      continue;
    }
    SUBDIVISIONS.forEach(({ numerator, denominator }) =>
      points.push({
        timeMs: beatMs + ((nextMs - beatMs) * numerator) / denominator,
        division: requireDefined(
          DIVISIONS_BY_DENOMINATOR.get(denominator),
          'No grid division for denominator',
          denominator,
        ),
        beatIndex: firstBeatIndex + index,
        numerator,
        denominator,
      }),
    );
  }
  const sorted = points.toSorted((a, b) => a.timeMs - b.timeMs);
  return {
    firstBeatIndex,
    beatsMs,
    points: sorted,
    pointTimesMs: sorted.map((point) => point.timeMs),
  };
}

function placeOnGrid(
  gridSegments: readonly GridSegment[],
  spreadMs: number,
  timeMs: number,
): GridPlacement {
  const segment = gridSegments.find(
    ({ beatsMs }) =>
      beatsMs.length > 1 &&
      isInRange(
        timeMs,
        requireDefined(beatsMs[0], 'Missing first beat'),
        requireDefined(beatsMs.at(-1), 'Missing last beat'),
      ),
  );
  if (segment === undefined) {
    return { kind: 'free' };
  }
  const { beatsMs, points, pointTimesMs } = segment;
  const interval = Math.min(countAtOrBefore(beatsMs, timeMs), beatsMs.length - 1) - 1;
  const startMs = requireDefined(beatsMs[interval], 'Missing interval start beat', interval);
  const intervalMs =
    requireDefined(beatsMs[interval + 1], 'Missing interval end beat', interval) - startMs;
  const first = Math.max(0, countAtOrBefore(pointTimesMs, timeMs - intervalMs) - 1);
  const last = Math.min(points.length, countAtOrBefore(pointTimesMs, timeMs + intervalMs) + 1);
  const nearestByLevel = new Map<number, GridPoint & { readonly index: number }>();
  let nearestMs = Number.POSITIVE_INFINITY;
  for (let index = first; index < last; index += 1) {
    const point = requireDefined(points[index], 'Missing grid point', index);
    const level = DIVISION_SIMPLICITY[point.division];
    const distanceMs = getDistance(point.timeMs, timeMs);
    nearestMs = Math.min(nearestMs, distanceMs);
    const current = nearestByLevel.get(level);
    if (current === undefined || distanceMs < getDistance(current.timeMs, timeMs)) {
      nearestByLevel.set(level, {
        ...point,
        index,
      });
    }
  }
  for (const [, nearest] of [...nearestByLevel].toSorted(([a], [b]) => a - b)) {
    const neighborMs = Math.min(
      nearest.timeMs - (pointTimesMs[nearest.index - 1] ?? Number.NEGATIVE_INFINITY),
      (pointTimesMs[nearest.index + 1] ?? Number.POSITIVE_INFINITY) - nearest.timeMs,
    );
    const residualMs = getDistance(nearest.timeMs, timeMs);
    if (residualMs <= neighborMs / 2 && residualMs <= spreadMs) {
      return {
        kind: 'snapped',
        point: requireDefined(points[nearest.index], 'Missing grid point', nearest.index),
        intervalMs,
      };
    }
  }
  const simplePoints = [...nearestByLevel.values()].filter(
    (point) => point.denominator <= COARSEST_SLOT_DENOMINATOR,
  );
  return {
    kind: 'raw',
    reason: nearestMs > spreadMs ? 'spread' : 'ambiguous',
    nearest: simplePoints.reduce((best, point) =>
      getDistance(point.timeMs, timeMs) < getDistance(best.timeMs, timeMs) ? point : best,
    ),
    intervalMs,
  };
}

export function findPositionKey(position: EventPosition): PositionKey {
  return position.kind === 'grid' ? position.division : position.kind;
}

export function findSlotWeight(position: EventPosition): number {
  return POSITION_WEIGHTS[position.kind === 'ungridded' ? 'ungridded' : position.division];
}

const SIMULTANEITY_FALLBACK_SPREAD_MS = 30;
const FRAME_KEYS: Readonly<Record<EventSource, string>> = {
  stemOnset: 'stemOnset',
  basicPitch: 'basicPitch',
  adtof: 'adtof',
  ddcRecovered: 'mixOnset',
  modelRecovered: 'mixOnset',
};

export function findAttackToleranceMs(
  timeline: Pick<ChartTimeline, 'sigmaMs' | 'frameMs'>,
  sources: readonly EventSource[],
): number {
  const spreadMs =
    timeline.sigmaMs === null
      ? SIMULTANEITY_FALLBACK_SPREAD_MS
      : SNAP_SIGMA_SPREAD * timeline.sigmaMs;
  const framesMs = sources.map((source) =>
    requireDefined(timeline.frameMs[FRAME_KEYS[source]], 'Missing frame size', source),
  );
  return Math.max(0, ...framesMs) + spreadMs;
}

export function placeOnTimeline(
  timeline: Pick<ChartTimeline, 'gridSegments' | 'snapSpreadMs' | 'beatLabels' | 'barStartTimesMs'>,
  measuredTimeMs: number,
): TimePlacement {
  const placement = placeOnGrid(timeline.gridSegments, timeline.snapSpreadMs, measuredTimeMs);
  const labelOf = (beatIndex: number): BeatLabel =>
    requireDefined(timeline.beatLabels[beatIndex], 'Missing beat label', beatIndex);
  switch (placement.kind) {
    case 'snapped': {
      const { point } = placement;
      const label = labelOf(point.beatIndex);
      return {
        timeMs: point.timeMs,
        bar: label.bar,
        position: {
          kind: 'grid',
          division: point.division,
          beatInBar: label.beatInBar,
          numerator: point.numerator,
          denominator: point.denominator,
        },
        beatIntervalMs: placement.intervalMs,
        snap: {
          kind: 'snapped',
          division: point.division,
          residualMs: measuredTimeMs - point.timeMs,
        },
      };
    }
    case 'raw': {
      const { nearest } = placement;
      const label = labelOf(nearest.beatIndex);
      return {
        timeMs: measuredTimeMs,
        bar: label.bar,
        position: {
          kind: 'offGrid',
          division: nearest.division,
          beatInBar: label.beatInBar,
          numerator: nearest.numerator,
          denominator: nearest.denominator,
        },
        beatIntervalMs: placement.intervalMs,
        snap: {
          kind: 'raw',
          reason: placement.reason,
        },
      };
    }
    case 'free':
      return {
        timeMs: measuredTimeMs,
        bar: countAtOrBefore(timeline.barStartTimesMs, measuredTimeMs),
        position: { kind: 'ungridded' },
        beatIntervalMs: null,
        snap: {
          kind: 'raw',
          reason: 'free',
        },
      };
  }
}

export function isWithinChartBounds(bounds: ChartTimeBounds, videoMs: number): boolean {
  return (
    Math.round(videoMs + bounds.minOffsetMs) >= bounds.gameStartMs &&
    Math.round(videoMs + bounds.maxOffsetMs) <= bounds.gameEndMs
  );
}

function stageOnset(
  first: EventAttack,
  attacks: readonly EventAttack[],
  peaks: readonly number[],
  frameMs: number,
): number {
  const t = first.timeMs;
  const index = countAtOrBefore(peaks, t);
  const earlier = peaks[index - 1] ?? -Infinity;
  const later = peaks[index] ?? Infinity;
  const peak = t - earlier < later - t ? earlier : later;
  const window = JUDGMENT_WINDOWS.perfectMs;
  if (frameMs <= 0 || getDistance(peak, t) > window) return t;
  const span = Math.min(2 * frameMs, window);
  const last = attacks.findLast(isEligibleAttack) ?? first;
  const target = peak < t - frameMs ? peak : Math.max(t, peak - frameMs);
  const lower = Math.max(t - span, Math.min(t, last.timeMs - span));
  return clamp(target, lower, t + span);
}

export function buildChartTimeline(
  features: ChartFeatures,
  bounds: ChartTimeBounds,
  timing: 'attack' | 'stage' = 'attack',
): ChartTimeline {
  const toVideoMs = (audioMs: number): number => audioMs + features.audioToVideoOffsetMs;
  const beatTimesMs: number[] = [];
  const beatLabels: BeatLabel[] = [];
  const barStartTimesMs: number[] = [];
  const freeRanges: FreeRange[] = [];
  const gridSegments: GridSegment[] = [];
  let bar = 0;
  for (const segment of features.tempoSegments) {
    if (segment.kind === 'free') {
      freeRanges.push({
        startMs: toVideoMs(segment.startMs),
        endMs: toVideoMs(segment.endMs),
        trackerBeatIntervalMs: segment.trackerBeatIntervalMs,
      });
      continue;
    }
    const downbeatsMs = new Set(segment.downbeatsMs);
    const firstBeatIndex = beatTimesMs.length;
    let beatInBar = 0;
    for (const beatMs of segment.beatsMs) {
      const isDownbeat = downbeatsMs.has(beatMs);
      bar += isDownbeat ? 1 : 0;
      beatInBar = isDownbeat ? 1 : beatInBar + 1;
      beatTimesMs.push(toVideoMs(beatMs));
      beatLabels.push({
        bar,
        beatInBar,
        isDownbeat,
      });
      if (isDownbeat) {
        barStartTimesMs.push(toVideoMs(beatMs));
      }
    }
    gridSegments.push(
      buildGridSegment(
        beatTimesMs.slice(firstBeatIndex),
        beatLabels.slice(firstBeatIndex),
        firstBeatIndex,
      ),
    );
  }
  const snapSpreadMs =
    features.sigmaMs === null ? SNAP_FALLBACK_SPREAD_MS : SNAP_SIGMA_SPREAD * features.sigmaMs;
  const grid = {
    gridSegments,
    snapSpreadMs,
    beatLabels,
    barStartTimesMs,
  };

  const peaks =
    timing === 'stage'
      ? features.mixAttacks.filter((x) => x.strength > 0).map((x) => toVideoMs(x.timeMs))
      : [];
  const groups = new Map<number, FeatureEvent[]>();
  features.events.forEach((event) =>
    groups.set(event.groupId, [...(groups.get(event.groupId) ?? []), event]),
  );
  const events = [...groups.values()]
    .map((group): ChartEvent => {
      const attacks = group
        .map((event) => ({
          voice: event.voice,
          source: event.source,
          corroboratedBy: event.corroboratedBy,
          timeMs: toVideoMs(event.attackMs),
          confidence: event.confidence,
          audibilityDb: event.audibilityDb,
          isAccent: event.isAccent,
          pitchMidi: event.pitchMidi,
          sustainMs: event.sustainEndMs === null ? 0 : event.sustainEndMs - event.attackMs,
          sustainConfidence: event.sustainConfidence,
        }))
        .toSorted((a, b) => a.timeMs - b.timeMs || a.voice.localeCompare(b.voice));
      const first = requireDefined(
        attacks.find((attack) => isEligibleAttack(attack)) ?? attacks[0],
        'Event without attacks',
      );
      const measuredTimeMs =
        first.corroboratedBy === 'mixAttack' && peaks.length
          ? stageOnset(first, attacks, peaks, features.frameMs['mixOnset'] ?? 0)
          : first.timeMs;
      const layers: Partial<Record<SoundLayer, number>> = {};
      attacks.forEach(
        (attack) => (layers[attack.voice] = Math.max(layers[attack.voice] ?? 0, attack.confidence)),
      );
      const strongestOf = (items: readonly FeatureEvent[]): FeatureEvent | undefined =>
        items.reduce<FeatureEvent | undefined>(
          (strongest, item) =>
            strongest === undefined || item.confidence > strongest.confidence ? item : strongest,
          undefined,
        );
      const strongest = requireDefined(strongestOf(group), 'Event without attacks');
      const pitched =
        strongestOf(group.filter((item) => item.voice === 'vocal')) ??
        strongestOf(group.filter((item) => item.voice === 'melody'));
      let primaryLayer = strongest.voice;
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
      const {
        timeMs,
        bar: eventBar,
        position,
        beatIntervalMs,
        snap,
      } = placeOnTimeline(grid, measuredTimeMs);
      const positionKey = findPositionKey(position);
      const sustainEndMs = pitched?.sustainEndMs ?? null;
      return {
        timeMs,
        measuredTimeMs,
        bar: eventBar,
        position,
        beatIntervalMs,
        layers,
        primaryLayer,
        pitchMidi: pitched?.pitchMidi ?? null,
        sustainMs:
          pitched === undefined || sustainEndMs === null ? 0 : sustainEndMs - pitched.attackMs,
        sustainConfidence: pitched?.sustainConfidence ?? null,
        score:
          primaryWeightedStrength *
          POSITION_WEIGHTS[positionKey] *
          (1 + MULTI_LAYER_BONUS.perLayer * (Math.max(1, strongLayerCount) - 1)),
        attacks,
        snap,
        isAccent: group.some((item) => item.isAccent),
      };
    })
    .filter((event) => isWithinChartBounds(bounds, event.timeMs))
    .toSorted((a, b) => a.timeMs - b.timeMs || a.measuredTimeMs - b.measuredTimeMs);
  return {
    beatTimesMs,
    beatLabels,
    barStartTimesMs,
    freeRanges,
    gridSegments,
    snapSpreadMs,
    sigmaMs: features.sigmaMs,
    frameMs: features.frameMs,
    mixAttackTimesMs: features.mixAttacks.map((attack) => toVideoMs(attack.timeMs)),
    events,
  };
}

export function snapHoldEndMs(timeline: ChartTimeline, rawEndMs: number): number {
  const placement = placeOnGrid(timeline.gridSegments, timeline.snapSpreadMs, rawEndMs);
  return placement.kind === 'snapped' ? placement.point.timeMs : rawEndMs;
}
