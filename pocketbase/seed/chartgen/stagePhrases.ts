import { getDistance } from '../../../src/range.js';
import { word, changeKeys, SPANS, type Strike } from './stagePatterns.js';
import { type Options, noCrowding } from './stageEdits.js';
import { type Part, clearWindow } from './stageListening.js';
import { connection } from './stageDialogue.js';

export function motif(rows: Strike[], options: Options, view: 'lanes' | 'hands') {
  const source = options.library.patterns.get(options.prefix + view);
  const isFourKey = options.rule.k === 4 && options.rule.d === 'easy' && view === 'lanes';
  const width = SPANS[view];
  const keys = new Map<number, number>();
  function count(start: number, step: number) {
    const key = word(view, rows, start);
    keys.set(key, (keys.get(key) ?? 0) + step);
  }
  for (let i = 0; i + width <= rows.length; i++) count(i, 1);
  function modify(i: number, step: number) {
    for (let j = Math.max(0, i - width + 1); j <= Math.min(i, rows.length - width); j++)
      count(j, step);
  }
  function cost(i: number) {
    let sum = 0;
    for (let j = Math.max(0, i - width + 1); j <= Math.min(i, rows.length - width); j++) {
      const code = word(view, rows, j);
      const n = source?.postings.get(code)?.length ?? 0;
      const reuse = keys.get(code) ?? 0;
      sum += isFourKey
        ? 0.24 * n + Math.min(2, reuse) * 1.33
        : Math.log1p(n) + Math.min(2, reuse) * 3.2;
    }
    return sum;
  }
  return {
    modify,
    cost,
  };
}

export function sameNoteRun(rows: Strike[], i: number) {
  const bit = (i: number) => rows[i]?.grip.mask;
  let cost = 0;
  for (let j = i; j <= Math.min(rows.length - 1, i + 3); j++) {
    if (j >= 2 && bit(j) === bit(j - 1) && bit(j) === bit(j - 2)) cost += 6;
    if (j >= 3 && bit(j) === bit(j - 2) && bit(j - 1) === bit(j - 3)) cost += 4;
  }
  return cost;
}

export function varyPhrases(rows: Strike[], part: Part, options: Options) {
  const { rule, lookup } = part;
  const quartet = (i: number) => rows.slice(i, i + 4).reduce((x, y) => 64 * x + y.grip.mask, 0);
  const chords = new Map<number, number>();
  function move(i: number, step: number) {
    for (let j = Math.max(0, i - 3); j <= Math.min(rows.length - 4, i); j++) {
      const key = quartet(j);
      chords.set(key, (chords.get(key) ?? 0) + step);
    }
  }
  function repeats(i: number) {
    let cost = 0;
    for (let j = Math.max(0, i - 3); j <= Math.min(rows.length - 4, i); j++)
      cost += Math.max(0, (chords.get(quartet(j)) ?? 0) - 1);
    return cost * 1.84;
  }
  for (let j = 0; j <= rows.length - 4; j++)
    chords.set(quartet(j), (chords.get(quartet(j)) ?? 0) + 1);
  const lane = motif(rows, options, 'lanes'),
    hand = motif(rows, options, 'hands');
  const n = Array<number>(rule.k).fill(0);
  const add = (r: Strike, step: number) => r.grip.lanes.forEach((x) => (n[x] = (n[x] ?? 0) + step));
  rows.forEach((r) => add(r, 1));
  const order = rows
    .flatMap((r, i) => {
      if (r.width !== 1 || !clearWindow(rows, part, i)) return [];
      if (
        !rule.simple &&
        [rows[i - 1], rows[i + 1]].some(
          (q) =>
            !q ||
            q.hasHold ||
            q.width >= 3 ||
            getDistance(q.timeMs, r.timeMs) < 157 ||
            (getDistance(q.timeMs, r.timeMs) <= 320 && !!(q.grip.mask & r.grip.mask)),
        )
      )
        return [];
      lane.modify(i, -1);
      hand.modify(i, -1);
      const weight = lane.cost(i) + hand.cost(i);
      lane.modify(i, 1);
      hand.modify(i, 1);
      return [
        {
          i,
          r,
          weight,
        },
      ];
    })
    .sort((a, b) => b.weight - a.weight);
  for (const { i, r } of order) {
    const a = rows[i - 1],
      b = rows[i + 1],
      q = lookup.get(r.timeMs);
    const from = a?.width === 1 ? lookup.get(a.timeMs) : undefined;
    const to = b?.width === 1 ? lookup.get(b.timeMs) : undefined;
    if (!q || (n[r.grip.center] ?? 0) < 3) continue;
    lane.modify(i, -1);
    hand.modify(i, -1);
    move(i, -1);
    const continuity = (position: number) =>
      connection(from, q, a?.grip.center ?? 0, position, rule.k) +
      connection(q, to, position, b?.grip.center ?? 0, rule.k);
    const cost = (x: number) =>
      lane.cost(i) +
      0.88 * hand.cost(i) +
      sameNoteRun(rows, i) +
      repeats(i) +
      getDistance(x / (rule.k - 1), q.color) * 2.4 +
      0.15 * (n[x] ?? 0) -
      1.6 * continuity(x) +
      1.6 * (Number(a?.grip.center === x) + Number(b?.grip.center === x));
    let best = cost(r.grip.center) - 1.16;
    let winner = r;
    for (const g of rule.shapes[1] ?? []) {
      if (g.mask === r.grip.mask || (n[g.center] ?? 0) > (n[r.grip.center] ?? 0) + 5) continue;
      if (
        !rule.simple &&
        [a, b].some((p) => p && getDistance(p.timeMs, r.timeMs) < 318 && !!(p.grip.mask & g.mask))
      )
        continue;
      if (continuity(g.center) < continuity(r.grip.center) - 1.75) continue;
      const trial = changeKeys(r, g, rule.k);
      rows[i] = trial;
      if (!noCrowding(rows, i, rule, false)) continue;
      const next = cost(g.center);
      if (next < best) {
        best = next;
        winner = trial;
      }
    }
    rows[i] = winner;
    add(r, -1);
    add(winner, 1);
    move(i, 1);
    lane.modify(i, 1);
    hand.modify(i, 1);
  }
}
