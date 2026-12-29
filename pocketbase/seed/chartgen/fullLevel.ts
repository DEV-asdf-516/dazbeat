import { DIFFICULTIES, type ChartLevel } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { getProgress } from '../../../src/range.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty } from '../../../src/rhythm/types.js';
import { msToSec } from '../../../src/time.js';
import type { SeedLevels } from '../seedManifest.js';
import type { rateSongLevels } from './chartLevel.js';
import { LEVEL_FORMULA, LEVEL_LANE_FACTORS } from './chartPolicy.js';
import { findHand, type Hand } from './laneAssignment.js';

const ALLOWED: Record<Difficulty, readonly ChartLevel[]> = {
  easy: [1, 1.5, 2],
  normal: [2, 2.5, 3],
  hard: [3, 3.5, 4, 4.5],
  expert: [3.5, 4, 4.5, 5],
};

// Common scale calibrated on 238 songs with 12 charts each. A shared
// level has the same lower cut across difficulties, before tier bounds.
const MIN_LOAD: Record<ChartLevel, number> = {
  1: 0,
  1.5: 2.065,
  2: 2.245,
  2.5: 3.28,
  3: 3.74,
  3.5: 4.14,
  4: 4.93,
  4.5: 5.5,
  5: 6.68,
};
const STAGE_MIN_LOAD: Record<ChartLevel, number> = {
  ...MIN_LOAD,
  3.5: 5.0,
  4: 6.3,
  4.5: 7.6,
  5: 9.4,
};
const LEFT_SHARE: Record<Hand, number> = {
  left: 1,
  center: 0.5,
  right: 0,
};
const HAND_WINDOW_MS = 1000;
const BURST_MS = 2000;
const PEAK_SPACING_SEC = 4;

// Fade over ±10% of the window so a 1 ms timing change at a common
// subdivision does not add or remove one whole attack from each peak.
function weight(gapMs: number, windowMs: number): number {
  return getProgress(gapMs, 1.1 * windowMs, 0.9 * windowMs);
}

// Evaluate windows starting at attacks, independent of the recording offset.
// Each chord starts just one window, even if both fingers strike together.
export function measureFullLoad(chart: Chart): number {
  const notes = chart.notes.toSorted((a, b) => a.timeMs - b.timeMs);
  const first = notes[0];
  const last = notes.at(-1);
  if (!first || !last) return 0;
  const seconds = Math.max(1, msToSec(last.timeMs - first.timeMs));
  const peakSamples = Math.ceil(seconds / PEAK_SPACING_SEC);
  const averagePeak = (samples: number[]): number => {
    const peak = samples.toSorted((a, b) => b - a).slice(0, peakSamples);
    return peak.reduce((sum, n) => sum + n, 0) / peak.length;
  };
  const bursts: number[] = [];
  const handPeaks: number[] = [];
  let releases = 0;
  for (const [i, n] of notes.entries()) {
    if (n.type === 'hold') releases++;
    if (notes[i - 1]?.timeMs === n.timeMs) continue;
    let left = 0,
      right = 0,
      burst = 0;
    for (let j = i; j < notes.length; j++) {
      const hit = requireDefined(notes[j], 'Missing note', j);
      const gapMs = hit.timeMs - n.timeMs;
      const strength = weight(gapMs, BURST_MS);
      if (strength <= 0) break;
      burst += strength;
      const handWeight = weight(gapMs, HAND_WINDOW_MS);
      const share = LEFT_SHARE[findHand(chart.laneCount, hit.lane)];
      left += share * handWeight;
      right += (1 - share) * handWeight;
    }
    bursts.push(burst / msToSec(BURST_MS));
    handPeaks.push(Math.max(left, right));
  }
  // The shared key contributes half to each hand. Convert the worse hand
  // back to a two-hand equivalent before combining with overall press rates.
  const extraChordFingers = notes.length - bursts.length;
  const load =
    (0.5 * notes.length) / seconds +
    0.28 * averagePeak(bursts) +
    0.22 * 2 * averagePeak(handPeaks) +
    (0.32 * extraChordFingers + 0.65 * releases) / seconds;
  return load * LEVEL_LANE_FACTORS[chart.laneCount];
}

export function rateFullLevels(
  charts: Parameters<typeof rateSongLevels>[0],
  mode: 'standard' | 'performance' = 'standard',
): SeedLevels {
  const thresholds = mode === 'performance' ? STAGE_MIN_LOAD : MIN_LOAD;
  const result: SeedLevels = {};
  for (const lanes of LANE_COUNTS) {
    const levels: Partial<Record<Difficulty, ChartLevel>> = {};
    let previous: ChartLevel | undefined;
    for (const difficulty of DIFFICULTIES) {
      const entry = charts.find((c) => c.laneCount === lanes && c.difficulty === difficulty);
      if (!entry) continue;
      const load = measureFullLoad(entry.chart);
      const ladder = ALLOWED[difficulty];
      const raw =
        ladder.findLast((level) => thresholds[level] <= load) ??
        requireDefined(ladder[0], 'Missing baseline level', difficulty);
      const minimum =
        previous === undefined ? raw : Math.max(raw, previous + LEVEL_FORMULA.tierStep);
      previous = requireDefined(
        ladder.find((level) => level >= minimum),
        'Inconsistent level range',
        difficulty,
      );
      levels[difficulty] = previous;
    }
    if (previous !== undefined) result[`${lanes}`] = levels;
  }
  return result;
}
