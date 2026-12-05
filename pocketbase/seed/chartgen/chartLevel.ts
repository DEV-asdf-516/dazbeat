import { requireDefined } from '../../../src/invariant.js';
import { CHART_LEVELS, DIFFICULTIES, type ChartLevel } from '../../../src/data/songs.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import { msToSec } from '../../../src/time.js';
import type { SeedLevels } from '../seedManifest.js';
import {
  LEVEL_BOUNDARIES,
  LEVEL_FORMULA,
  LEVEL_LANE_FACTORS,
  MAX_CHART_LEVEL,
} from './chartPolicy.js';

function calculateNotesPerSecond(noteCount: number, firstMs: number, lastMs: number): number {
  return noteCount / Math.max(1, msToSec(lastMs - firstMs));
}

export function measureNotesPerSecond(chart: Chart): number {
  const firstMs = requireDefined(chart.notes[0], 'Chart without notes').timeMs;
  const lastMs = requireDefined(chart.notes.at(-1), 'Chart without notes').timeMs;
  return calculateNotesPerSecond(chart.notes.length, firstMs, lastMs);
}

function rateChart(chart: Chart, laneCount: LaneCount): ChartLevel {
  const timesMs = chart.notes.map((note) => note.timeMs).toSorted((a, b) => a - b);
  const firstMs = requireDefined(timesMs[0], 'Chart without notes');
  const lastMs = requireDefined(timesMs.at(-1), 'Chart without notes');
  const densities: number[] = [];
  let firstInside = 0;
  let firstAfter = 0;
  for (let startMs = firstMs; startMs <= lastMs; startMs += LEVEL_FORMULA.windowStepMs) {
    while ((timesMs[firstInside] ?? Number.POSITIVE_INFINITY) < startMs) {
      firstInside += 1;
    }
    while ((timesMs[firstAfter] ?? Number.POSITIVE_INFINITY) < startMs + LEVEL_FORMULA.windowMs) {
      firstAfter += 1;
    }
    densities.push((firstAfter - firstInside) / msToSec(LEVEL_FORMULA.windowMs));
  }
  const topDensities = densities
    .toSorted((a, b) => b - a)
    .slice(0, Math.max(1, Math.floor(densities.length * LEVEL_FORMULA.topShare)));
  const top = topDensities.reduce((sum, density) => sum + density, 0) / topDensities.length;
  const score =
    (LEVEL_FORMULA.npsWeight * calculateNotesPerSecond(timesMs.length, firstMs, lastMs) +
      LEVEL_FORMULA.topWeight * top) *
    LEVEL_LANE_FACTORS[laneCount];
  return LEVEL_BOUNDARIES.find(({ belowScore }) => score < belowScore)?.level ?? MAX_CHART_LEVEL;
}

export function rateSongLevels(
  charts: readonly {
    readonly laneCount: LaneCount;
    readonly difficulty: Difficulty;
    readonly chart: Chart;
  }[],
): SeedLevels {
  const levels: SeedLevels = {};
  for (const laneCount of LANE_COUNTS) {
    const levelsByDifficulty: Partial<Record<Difficulty, ChartLevel>> = {};
    let lowerLevel: ChartLevel | undefined;
    for (const difficulty of DIFFICULTIES) {
      const entry = charts.find(
        (item) => item.laneCount === laneCount && item.difficulty === difficulty,
      );
      if (entry === undefined) {
        continue;
      }
      const rawLevel = rateChart(entry.chart, laneCount);
      const minimumLevel =
        lowerLevel === undefined
          ? rawLevel
          : Math.min(lowerLevel + LEVEL_FORMULA.tierStep, MAX_CHART_LEVEL);
      const level = requireDefined(
        CHART_LEVELS.find((candidate) => candidate === Math.max(rawLevel, minimumLevel)),
        'Level is not on the chart level scale',
        Math.max(rawLevel, minimumLevel),
      );
      levelsByDifficulty[difficulty] = level;
      lowerLevel = level;
    }
    if (lowerLevel !== undefined) {
      levels[`${laneCount}`] = levelsByDifficulty;
    }
  }
  return levels;
}
