import { clamp, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import type { LaneCount, Note } from '../../../src/rhythm/types.js';
import type { Sound } from './stageSound.js';
import type { grips } from './stageFingers.js';

export type Fingering = ReturnType<typeof grips>[number][number];
export interface Strike {
  readonly sound: Sound;
  readonly isFixedPhrase: boolean;
  readonly timeMs: number;
  readonly hasHold: boolean;
  readonly fixed: readonly Note[];
  readonly grip: Fingering;
  readonly mirror: number;
  readonly hands: number;
  readonly reverse: number;
  readonly width: number;
  readonly gap: number;
}

export function changeKeys(row: Strike, grip: Fingering, k: LaneCount): Strike {
  let mirror = 0,
    left = 0,
    right = 0;
  for (const lane of grip.lanes) {
    mirror |= 1 << (k - 1 - lane);
    if (lane * 2 < k - 1) left++;
    else if (lane * 2 > k - 1) right++;
  }
  const width = grip.lanes.length;
  const extra = (width - left - right) * 9 + Number(row.hasHold) * 18;
  return {
    ...row,
    grip,
    width,
    mirror,
    hands: extra + left * 3 + right,
    reverse: extra + right * 3 + left,
  };
}

export function measureGaps(rows: readonly Strike[]) {
  const gaps = rows
    .slice(1)
    .map((r, i) => r.timeMs - (rows[i]?.timeMs ?? 0))
    .sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  const m = ((gaps[mid] ?? 1) + (gaps[Math.floor((gaps.length - 1) / 2)] ?? 1)) / 2;
  const rhythm = rows.map((r, i) => {
    const gapMs = r.timeMs - (rows[i - 1]?.timeMs ?? r.timeMs);
    const gap = Number(4 * gapMs >= 3 * m) + Number(3 * gapMs >= 4 * m);
    return gap === r.gap
      ? r
      : {
          ...r,
          gap,
        };
  });
  return rhythm;
}

export const SPANS = {
  lanes: 6,
  hands: 6,
  rhythm: 8,
  triple: 5,
  approach: 7,
};
export type View = keyof typeof SPANS;

export function word(view: View, rows: readonly Strike[], start: number) {
  const end = start + SPANS[view];
  let a = 0,
    b = 0;
  for (let i = start; i < end; i++) {
    const r = rows[i];
    const gap = i === start ? 0 : (r?.gap ?? 3);
    if (view === 'rhythm') {
      a = a * 32 + gap + 3 * ((r?.width ?? 0) + Number(r?.hasHold) * 5);
    } else if (view === 'hands') {
      const hasShared = i > start && ((r?.grip.mask ?? 0) & (rows[i - 1]?.grip.mask ?? 0)) !== 0;
      const timing = gap + 3 * Number(hasShared);
      a = a * 256 + (r?.hands ?? 0) * 6 + timing;
      b = b * 256 + (r?.reverse ?? 0) * 6 + timing;
    } else {
      a = a * 64 + (r?.grip.mask ?? 0);
      b = b * 64 + (r?.mirror ?? 0);
      if (view === 'triple') {
        const step = i > start && i > 0 ? gap : 3;
        a = a * 4 + step;
        b = b * 4 + step;
      }
    }
  }
  return view === 'rhythm' ? a : Math.min(a, b);
}

interface Use {
  index: number;
  count: number;
}
export interface Book {
  readonly lengths: number[];
  readonly postings: Map<number, Use[]>;
}

export interface Library {
  readonly patterns: Map<string, Book>;
  readonly trills: Map<string, Set<string>>;
}
export function newLibrary(): Library {
  return {
    patterns: new Map(),
    trills: new Map(),
  };
}

export function openings(view: View, rows: readonly Strike[], first: number, last: number) {
  const positions: number[] = [];
  const span = SPANS[view];
  if (view === 'triple' || view === 'approach') {
    const radius = Math.floor(span / 2);
    for (let i = Math.max(0, first - radius); i <= Math.min(rows.length - 1, last + radius); i++) {
      if (rows[i]?.width === 3) positions.push(i - radius);
    }
  } else {
    for (let i = Math.max(0, first - span + 1); i <= Math.min(rows.length - span, last); i++)
      positions.push(i);
  }
  return positions;
}

function excess(matches: number, den: number) {
  const over = matches - Math.floor(den / 10);
  return over > 0 ? over * (over + 3) : 0;
}

export function readPatterns(
  library: Library,
  prefix: string,
  view: View,
  rows: readonly Strike[],
) {
  const name = prefix + view;
  const book = library.patterns.get(name) ?? {
    lengths: [],
    postings: new Map<number, Use[]>(),
  };
  const starts = openings(view, rows, 0, rows.length - 1);
  const sampleCount = starts.length;
  const codes = starts.map((i) => word(view, rows, i));
  const bag = new Map<number, number>();
  const lengths = book.lengths;
  const total = new Int32Array(lengths.length);
  codes.forEach((code) => bag.set(code, (bag.get(code) ?? 0) + 1));
  for (const [code, n] of bag) {
    const hits = book.postings.get(code);
    if (!hits) continue;
    for (const { index, count } of hits) {
      const shared = Math.min(n, count);
      total[index] = (total[index] ?? 0) + shared;
    }
  }
  const repeat = sampleCount - bag.size;
  let cost = excess(repeat, sampleCount);
  const targets = new Set<number>();
  for (const [i, value] of total.entries()) {
    const extra = excess(value, Math.min(lengths[i] ?? 0, sampleCount));
    if (extra) targets.add(i);
    cost += extra;
  }
  const focus = (weights: number[]) => {
    const hasCopies = excess(repeat, sampleCount) > 0;
    const span = SPANS[view];
    for (const [i, code] of codes.entries()) {
      const shared = book.postings.get(code) ?? [];
      const n = bag.get(code) ?? 0;
      let weight = hasCopies && n > 1 ? 3 : 0;
      for (const hit of shared) {
        if (!targets.has(hit.index)) continue;
        const over =
          (total[hit.index] ?? 0) - Math.floor(Math.min(sampleCount, lengths[hit.index] ?? 0) / 10);
        weight += (1 + over) / n;
      }
      if (!weight) continue;
      const at = starts[i] ?? 0;
      for (let j = Math.max(0, at); j < Math.min(rows.length, at + span); j++) {
        weights[j] = (weights[j] ?? 0) + weight;
      }
    }
  };
  const commit = () => {
    const index = lengths.length;
    lengths.push(sampleCount);
    for (const [code, count] of bag) {
      const hits = book.postings.get(code) ?? [];
      hits.push({
        index,
        count,
      });
      book.postings.set(code, hits);
    }
    library.patterns.set(name, book);
  };
  const counts = new Int32Array(total.length);
  const touched = new Set<number>();
  const delta = (first: number, last: number) => {
    const indices = openings(view, rows, first, last);
    if (!indices.length) return 0;
    const changes = new Map<number, number>();
    const isCentered = view === 'triple' || view === 'approach';
    for (const pos of indices) {
      const old = requireDefined(codes[isCentered ? starts.indexOf(pos) : pos], 'Pattern missing');
      const next = word(view, rows, pos);
      if (old === next) continue;
      changes.set(old, (changes.get(old) ?? 0) - 1);
      changes.set(next, (changes.get(next) ?? 0) + 1);
    }
    let copies = repeat;
    let price = 0;
    touched.clear();
    for (const [code, change] of changes) {
      if (!change) continue;
      const n = bag.get(code) ?? 0;
      const now = n + change;
      copies += Number(!now) - Number(!n);
      const matches = book.postings.get(code) ?? [];
      for (const { index, count } of matches) {
        const diff = Math.min(count, now) - Math.min(count, n);
        if (!diff) continue;
        touched.add(index);
        counts[index] = (counts[index] ?? 0) + diff;
      }
      price += change * matches.length * 0.0007;
    }
    for (const i of touched) {
      const n = total[i] ?? 0;
      const limit = Math.min(sampleCount, lengths[i] ?? 0);
      const v = n + (counts[i] ?? 0);
      price += excess(v, limit) - excess(n, limit);
      price += 0.004 * (Math.max(0, v - limit * 0.07) - Math.max(0, n - limit * 0.07));
      counts[i] = 0;
    }
    return (
      price + excess(copies, sampleCount) - excess(repeat, sampleCount) + (copies - repeat) * 0.045
    );
  };
  return {
    view,
    cost,
    focus,
    commit,
    delta,
  };
}

export function tripleReturns(rows: readonly Strike[], hasQuads = false) {
  const centers = rows.flatMap((r, i) => (r.width === 3 || (hasQuads && r.width === 4) ? [i] : []));
  const returns = (i: number) =>
    rows[i - 1]?.width === 1 && rows[i - 1]?.grip.mask === rows[i + 1]?.grip.mask;
  const bad = centers.filter(returns);
  const cost = excess(bad.length, centers.length);
  const focus = (weights: number[]) => {
    for (const i of bad) {
      weights[i - 1] = (weights[i - 1] ?? 0) + 8;
      weights[i + 1] = (weights[i + 1] ?? 0) + 8;
      weights[i] = (weights[i] ?? 0) + 4;
    }
  };
  const delta = (first: number, last: number) => {
    let count = bad.length;
    for (const i of centers) {
      if (!isInRange(i, first - 1, last + 1)) continue;
      count += Number(returns(i)) - Number(bad.includes(i));
    }
    return excess(count, centers.length) - cost + (count - bad.length) * 0.77;
  };
  return {
    cost,
    focus,
    delta,
  };
}

type Motion = 'fingers' | 'sides' | 'width';
function loopsAt(rows: readonly Strike[], end: number, motion: Motion) {
  for (let cycle = 1; cycle <= 4; cycle++) {
    const length = motion === 'fingers' ? Math.max(3, 2 * cycle) : Math.max(6, 3 * cycle);
    if (length > end + 1) continue;
    let hasChord = false;
    let isLoop = true;
    for (let i = end; i > end - length + cycle; i--) {
      const r = rows[i],
        p = rows[i - cycle];
      if (!r || !p) break;
      hasChord ||= r.width > 1;
      if (
        (motion === 'fingers' && r.grip.mask !== p.grip.mask) ||
        (motion === 'sides' && r.hands % 18 !== p.hands % 18) ||
        (motion === 'width' && r.width !== p.width)
      ) {
        isLoop = false;
        break;
      }
    }
    if (isLoop && (motion !== 'width' || hasChord)) return length;
  }
  return 0;
}

export function shortLoops(rows: readonly Strike[], motion: Motion, isPreferred = false) {
  const spans = rows.map((_, i) => loopsAt(rows, i, motion));
  const hits = spans.filter(Boolean).length;
  const consecutive = (i: number) =>
    motion === 'fingers' &&
    i >= 3 &&
    rows[i]?.grip.mask === rows[i - 1]?.grip.mask &&
    rows[i]?.grip.mask === rows[i - 2]?.grip.mask &&
    rows[i]?.grip.mask === rows[i - 3]?.grip.mask;
  const cycleLength = (end: number) => {
    if (motion !== 'fingers' || end < 13) return 0;
    for (let p = 5; p <= 8; p++) {
      const needed = Math.max(14, p * 2);
      if (end < needed - 1) continue;
      let i = end;
      while (i > end - needed + p && rows[i]?.grip.mask === rows[i - p]?.grip.mask) i--;
      if (i === end - needed + p) return needed;
    }
    return 0;
  };
  const blocked = new Set(rows.flatMap((_, i) => (consecutive(i) || cycleLength(i) ? [i] : [])));
  const budget = isPreferred ? rows.length * 0.5 : rows.length;
  const cost = excess(hits, budget) + blocked.size * 18;
  const focus = (weights: number[]) => {
    for (const i of blocked) {
      const start = i - (cycleLength(i) || 4) + 1;
      for (let j = start; j <= i; j++) weights[j] = (weights[j] ?? 0) + 12;
    }
    for (const [end, length] of spans.entries()) {
      for (let j = end + 1 - length; j <= end; j++) weights[j] = (weights[j] ?? 0) + 2;
    }
  };
  const delta = (first: number, last: number) => {
    let change = 0;
    let long = blocked.size;
    for (let i = first; i < Math.min(rows.length, last + 16); i++) {
      long += Number(consecutive(i) || !!cycleLength(i)) - Number(blocked.has(i));
      change += Number(!!loopsAt(rows, i, motion)) - Number(!!spans[i]);
    }
    return excess(hits + change, budget) + long * 18 - cost + clamp(change * 0.44, -1, 1);
  };
  return {
    hits,
    cost,
    focus,
    delta,
  };
}

export function familiarRuns(rows: readonly Strike[], isSimple: boolean) {
  const encode = (i: number) => rows.slice(i, i + 4).reduce((v, r) => 64 * v + r.grip.mask, 0);
  const source = rows.slice(3).map((_, i) => encode(i));
  const count = new Map<number, number>();
  source.forEach((code) => count.set(code, (count.get(code) ?? 0) + 1));
  const ranked = Array.from(count.keys()).sort((a, b) => (count.get(b) ?? 0) - (count.get(a) ?? 0));
  const price = (top: number) => {
    const available = isSimple ? source.length : Math.floor(source.length * 0.95);
    return excess(top - (isSimple ? 5 : 0), available);
  };
  const total = ranked.slice(0, 5).reduce((v, key) => v + (count.get(key) ?? 0), 0);
  const cost = price(total);
  const focus = (weights: number[]) => {
    const floor = Math.max(2, count.get(ranked[4] ?? 0) ?? 0);
    for (const [i, code] of source.entries()) {
      const weight = count.get(code) ?? 0;
      if (weight < floor) continue;
      for (let j = i; j < i + 4; j++) weights[j] = (weights[j] ?? 0) + weight;
    }
  };
  const delta = (first: number, last: number) => {
    const change = new Map<number, number>();
    for (let i = Math.max(0, first - 3); i <= Math.min(last, source.length - 1); i++) {
      const before = requireDefined(source[i], 'Missing four-key sequence');
      const after = encode(i);
      if (before === after) continue;
      change.set(before, (change.get(before) ?? 0) - 1);
      change.set(after, (change.get(after) ?? 0) + 1);
    }
    const pool = new Set([...ranked.slice(0, 5 + change.size), ...change.keys()]);
    const top = Array.from(pool, (k) => (count.get(k) ?? 0) + (change.get(k) ?? 0))
      .sort((a, b) => b - a)
      .slice(0, 5)
      .reduce((a, b) => a + b, 0);
    let ties = 0;
    if (cost && !isSimple && source.length < 106) {
      for (const [key, n] of change) {
        const old = count.get(key) ?? 0;
        ties += Number(old + n === 0) - Number(old === 0);
      }
    }
    return price(top) - cost + (top - total) * 0.1 + ties * 3.2;
  };
  return {
    cost,
    focus,
    delta,
  };
}
