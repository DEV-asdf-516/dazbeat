import type { ChartTimeline } from './beatGrid.js';
import type { Strike } from './stagePatterns.js';
import { accents, fastPhrases } from './stageContext.js';
import { phrases, subdivisions, beatLengths } from './stageTrills.js';
import { getDistance } from '../../../src/range.js';

function features(
  rows: readonly Strike[],
  k: number,
  step: readonly boolean[],
  fast: readonly boolean[],
  beats: readonly number[],
) {
  const counts = new Map<string, number>();
  const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  [...phrases(rows, step), ...accents(rows, step, fast)].forEach(({ kind, width }) =>
    count(kind + String(width)),
  );
  const gap = (i: number) => (rows[i + 1]?.timeMs ?? Infinity) - (rows[i]?.timeMs ?? 0);
  const mask = (i: number) => rows[i]?.grip.mask ?? 0;
  for (const [i, r] of rows.entries()) {
    if (step[i]) {
      const shared =
        mask(i) & mask(i + 1) & ~(step[i - 1] ? mask(i - 1) : 0) & ~(step[i + 1] ? mask(i + 2) : 0);
      if (shared) for (let l = 0; l < k; l++) if (shared & (1 << l)) count('mini');
    }
    if (r.hasHold) {
      for (const h of r.fixed) {
        if (h.type !== 'hold') continue;
        let n = 0;
        for (let j = i + 1; (rows[j]?.timeMs ?? Infinity) < h.endTimeMs; j++)
          n += rows[j]?.width ?? 0;
        if (n >= 2) count('sounding');
      }
    }
    if (
      r.width === 1 &&
      (mask(i) === 1 || mask(i) === 1 << (k - 1)) &&
      step[i] &&
      i + k <= rows.length
    ) {
      const a = r.grip.center;
      const path = rows.slice(i, i + k);
      if (path.every((q, j) => q.width === 1 && (j === 0 || step[i + j - 1]))) {
        const positions = path.map((q) => getDistance(q.grip.center, a));
        if (positions.every((x, j) => j === x)) count('scale');
        if (k === 4 && positions.join('') === '0213') count('split');
      }
    }
    if (!fast[i] || (i > 0 && gap(i - 1) < 1.8 * gap(i))) continue;
    let j = i + 2;
    const beat = 2 * (beats[i] ?? 500);
    while (
      j < rows.length &&
      (rows[j]?.timeMs ?? Infinity) - r.timeMs <= beat &&
      fast[j - 1] &&
      gap(j - 1) < 1.8 * gap(i)
    )
      j++;
    if (j - i >= 3) {
      const gaps = rows
        .slice(i + 1, j)
        .map((_, h) => gap(i + h))
        .sort((a, b) => a - b);
      const middle = Math.floor(gaps.length / 2);
      const typical = ((gaps[middle] ?? 0) + (gaps[Math.floor((gaps.length - 1) / 2)] ?? 0)) / 2;
      if (
        (i === 0 || gap(i - 1) >= 1.8 * typical) &&
        (j === rows.length || gap(j - 1) >= 1.8 * typical)
      )
        count('burst');
    }
  }
  const runs = fastPhrases(rows, fast);
  if (runs.length) counts.set('fast', runs.length);
  return counts;
}

export function preserve(guide: readonly Strike[], k: number, timeline: ChartTimeline) {
  const half = subdivisions(guide, timeline);
  const quarter = subdivisions(guide, timeline, 0.3);
  const beats = beatLengths(guide, timeline);
  const original = features(guide, k, half, quarter, beats);
  return (trial: readonly Strike[]) => {
    const isOriginalClock =
      guide.length === trial.length && guide.every((r, i) => trial[i]?.timeMs === r.timeMs);
    const stats = features(
      trial,
      k,
      isOriginalClock ? half : subdivisions(trial, timeline),
      isOriginalClock ? quarter : subdivisions(trial, timeline, 0.3),
      isOriginalClock ? beats : beatLengths(trial, timeline),
    );
    const issues: string[] = [];
    for (const [key, x] of original) {
      const left = stats.get(key) ?? 0;
      if (left < x) issues.push(key);
    }
    return issues;
  };
}
