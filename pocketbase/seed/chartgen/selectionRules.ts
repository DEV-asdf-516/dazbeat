import { msToSec } from '../../../src/time.js';
import { type ChartTimeBounds, type ChartTimeline } from './beatGrid.js';

export const EQUAL_TIME_TOLERANCE_MS = 1e-6;

export function isGapAllowed(gapMs: number, minGapMs: number, toleranceMs: number): boolean {
  return gapMs >= minGapMs - toleranceMs - EQUAL_TIME_TOLERANCE_MS;
}

export function findBarNoteLimit(
  timeline: ChartTimeline,
  bounds: ChartTimeBounds,
  maxNotesPerSecond: number,
  bar: number,
): number {
  const chartStartMs = bounds.gameStartMs - bounds.minOffsetMs;
  const chartEndMs = bounds.gameEndMs - bounds.maxOffsetMs;
  const startMs = Math.max(timeline.barStartTimesMs[bar - 1] ?? chartStartMs, chartStartMs);
  const endMs = Math.min(timeline.barStartTimesMs[bar] ?? chartEndMs, chartEndMs);
  return Math.max(1, Math.round(maxNotesPerSecond * msToSec(endMs - startMs)));
}
