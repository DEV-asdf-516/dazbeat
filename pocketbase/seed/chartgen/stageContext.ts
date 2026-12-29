import { getDistance, getFraction } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import type { Strike } from './stagePatterns.js';

export interface Passage {
  readonly at: number;
  readonly end: number;
  readonly width: number;
  readonly kind: string;
  readonly signature: string;
}

export function describe(
  rows: readonly Strike[],
  at: number,
  end: number,
  kind: string,
  width = 0,
): Passage {
  const sequence = (isFlipped: boolean) => {
    const keys = [];
    for (let pos = at - 2; pos < end + 2; pos++) {
      const q = rows[pos];
      keys.push((isFlipped ? q?.mirror : q?.grip.mask) ?? 0);
    }
    return keys.join('.');
  };
  const a = sequence(false),
    b = sequence(true);
  return {
    at,
    end,
    width,
    kind,
    signature: kind + '-' + (a < b ? a : b),
  };
}

export function accents(
  rows: readonly Strike[],
  steps: readonly boolean[],
  quarters: readonly boolean[],
) {
  const spans: Passage[] = [];
  const add = (at: number, end: number, kind: string) => spans.push(describe(rows, at, end, kind));
  const mask = (i: number) => rows[i]?.grip.mask ?? 0;
  let chord = 0,
    wide = 0;
  const jacks = new Map<number, number>();
  for (let i = 0; i <= rows.length; i++) {
    const row = rows[i];
    const bit = mask(i);
    for (const [lane, at] of jacks) {
      if (steps[i - 1] && lane & bit) continue;
      if (i - at >= 3) add(at, i, 'repeat');
      jacks.delete(lane);
    }
    if (!(steps[i - 1] && mask(i - 1) & bit)) {
      if (i - chord >= 3 && wide >= 2) add(chord, i, 'accent line');
      chord = i;
      wide = 0;
    }
    if (!row) break;
    if (row.width >= 2) wide++;
    if (row.width >= 3) add(i, i + 1, 'ensemble');
    for (const lane of row.grip.lanes) if (!jacks.has(1 << lane)) jacks.set(1 << lane, i);
    if (row.hasHold) {
      const holds = row.fixed.filter((n) => n.type === 'hold');
      if (steps[i - 1] && holds.some((h) => mask(i - 1) & (1 << h.lane))) add(i - 1, i + 1, 'lead');
      if (holds.length > 1) add(i, i + 1, 'twin');
      const tail = Math.max(...holds.map((x) => x.endTimeMs));
      for (let j = i + 1; j < rows.length; j++) {
        const q = rows[j];
        if (!q || q.timeMs >= tail) break;
        if (q.hasHold) add(i, j + 1, 'twin');
      }
    }
  }
  for (const [i, j] of fastPhrases(rows, quarters)) {
    if (j - i >= 8) {
      const line = rows.slice(i, j);
      if (line.filter((r) => r.width === 2).length >= 2) add(i, j, 'paired stream');
      if (line.filter((r) => r.width >= 2).length >= 2 && line.some((r) => r.width >= 3))
        add(i, j, 'ensemble stream');
    }
  }
  return spans;
}

export function fastPhrases(rows: readonly Strike[], quarters: readonly boolean[]) {
  const mask = (i: number) => rows[i]?.grip.mask ?? 0;
  const runs: [number, number][] = [];
  let i = 0;
  while (i < rows.length - 1) {
    if (!quarters[i] || mask(i) & mask(i + 1)) {
      i++;
      continue;
    }
    const first = requireDefined(rows[i], 'Missing stream head');
    let j = i + 2;
    while (j < rows.length && quarters[j - 1] && !(mask(j - 1) & mask(j))) {
      const a = requireDefined(rows[j - 1], 'Missing stream member');
      const b = requireDefined(rows[j], 'Missing stream member');
      const tempo = getFraction(a.timeMs - first.timeMs, 0, j - i - 1);
      if (getDistance(b.timeMs - a.timeMs, tempo) > Math.max(23, tempo * 0.21)) break;
      j++;
    }
    if (j - i >= 5) runs.push([i, j]);
    i = j - 1;
  }
  return runs;
}
