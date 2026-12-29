import { getDistance, getFraction } from '../../../src/range.js';
import type { Part } from './stageListening.js';
import type { Strike } from './stagePatterns.js';

export function hearLines(rows: readonly Strike[], part: Part) {
  const laneCount = part.rule.k;
  const beat = (r: Strike) =>
    part.lookup.get(r.timeMs)?.beat ?? r.sound.event.beatIntervalMs ?? 480;
  const carry = (start: number, end: number) =>
    rows.slice(start, end).forEach((r) => part.active.add(r.timeMs));
  const fast = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    const first = rows[i],
      next = rows[i + 1];
    if (!first || !next) continue;
    const gap = next.timeMs - first.timeMs;
    if (gap > 0.55 * beat(first)) continue;
    if (first.width === next.width && first.width <= 2 && !(first.grip.mask & next.grip.mask)) {
      let j = i + 2;
      while (j < rows.length) {
        const point = rows[j],
          prev = rows[j - 1];
        if (
          !point ||
          !prev ||
          point.timeMs - prev.timeMs > 0.55 * beat(prev) ||
          point.grip.mask !== rows[j - 2]?.grip.mask
        )
          break;
        j++;
      }
      if (j - i >= (first.width === 1 ? 5 : 4)) carry(i, j);
    }
    if (first.width === 1 && (first.grip.center === 0 || first.grip.center === laneCount - 1)) {
      const segment = rows.slice(i, i + laneCount);
      const isScale = segment.every((r, j) => {
        const a = rows[i + j - 1];
        return (
          r.width === 1 &&
          getDistance(r.grip.center, first.grip.center) === j &&
          (!j || (a && r.timeMs - a.timeMs <= 0.55 * beat(a)))
        );
      });
      if (segment.length === laneCount && isScale) carry(i, i + laneCount);
    }
    if (gap > 0.3 * beat(first) || first.grip.mask & next.grip.mask) continue;
    let j = i + 2;
    while (j < rows.length) {
      const a = rows[j - 1],
        b = rows[j];
      if (!a || !b || a.grip.mask & b.grip.mask) break;
      const dt = b.timeMs - a.timeMs;
      const mean = getFraction(a.timeMs - first.timeMs, 0, j - 1 - i);
      if (dt > 0.3 * beat(a) || getDistance(dt, mean) > Math.max(23, 0.21 * mean)) break;
      j++;
    }
    if (j - i >= 8) {
      carry(i, j);
      rows.slice(i, j).forEach((r) => fast.add(r.timeMs));
    }
  }
  for (const [i, r] of rows.entries()) {
    const b = rows[i + 1],
      c = rows[i + 2];
    if (!b || !c || b.timeMs - r.timeMs > 0.55 * beat(r) || c.timeMs - b.timeMs > 0.55 * beat(b))
      continue;
    if (r.grip.mask & b.grip.mask && b.grip.mask & c.grip.mask) carry(i, i + 3);
  }
  return fast;
}
