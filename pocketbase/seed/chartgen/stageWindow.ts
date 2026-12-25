import { getDistance } from '../../../src/range.js';

// Windows are half-open. The candidate may land at the start, in the
// middle, or at an occupied timestamp when adding a second finger.
export function hasRoom(times: readonly number[], t: number, cap: number, span = 2000): boolean {
  const inside = times.filter((x) => getDistance(x, t) < span);
  if (inside.length < cap) return true;
  for (const a of inside)
    if (a <= t && inside.filter((x) => x >= a && x < a + span).length >= cap) return false;
  return inside.filter((x) => x >= t).length < cap;
}
