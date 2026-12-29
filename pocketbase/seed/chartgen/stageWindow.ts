import { getDistance } from '../../../src/range.js';
import type { Difficulty } from '../../../src/rhythm/types.js';

export const HAND_PEAK: Readonly<Record<Difficulty, number>> = {
  easy: 2,
  normal: 3,
  hard: 4,
  expert: 5,
};

export function hasRoomForPress(
  times: readonly number[],
  timeMs: number,
  difficulty: Difficulty,
  cap: number,
): boolean {
  return hasRoom(times, timeMs, cap) && hasRoom(times, timeMs, 2 * HAND_PEAK[difficulty], 1000);
}

// Windows are half-open. The candidate may land at the start, in the
// middle, or at an occupied timestamp when adding a second finger.
export function hasRoom(times: readonly number[], t: number, cap: number, span = 2000): boolean {
  const inside = times.filter((x) => getDistance(x, t) < span);
  if (inside.length < cap) return true;
  for (const a of inside)
    if (a <= t && inside.filter((x) => x >= a && x < a + span).length >= cap) return false;
  return inside.filter((x) => x >= t).length < cap;
}

export type Upper = 'hard' | 'expert';

export const PERFORMANCE_LIMITS = {
  hard: {
    minimumMs: 96,
    second: 11,
    fiveSeconds: 41,
    twoSeconds: 18,
    perHand: 6,
    minKeyMs: 200,
    repeatedMs: 238,
  },
  expert: {
    minimumMs: 82,
    second: 16,
    fiveSeconds: 61,
    twoSeconds: 28,
    perHand: 8,
    minKeyMs: 180,
    repeatedMs: 185,
  },
};

export function canExpand(times: readonly number[], t: number, d: Upper): boolean {
  const budget = PERFORMANCE_LIMITS[d];
  return (
    hasRoom(times, t, budget.second, 1000) &&
    hasRoom(times, t, budget.twoSeconds) &&
    hasRoom(times, t, budget.fiveSeconds, 5000)
  );
}
