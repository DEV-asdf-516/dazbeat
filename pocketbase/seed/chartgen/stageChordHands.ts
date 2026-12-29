import { isWithin } from '../../../src/time.js';
import { getDistance } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import {
  shortLoops,
  tripleReturns,
  readPatterns,
  familiarRuns,
  changeKeys,
  type Strike,
  type Fingering,
} from './stagePatterns.js';
import { editable, type Limits, noCrowding, type Options } from './stageEdits.js';
import type { Cue } from './stageListening.js';
import { hear } from './stageRoles.js';
import { connection } from './stageDialogue.js';
import { duetCeiling } from './stageChordVoicing.js';

export function penalties(v: Strike[], options: Options) {
  const { library, prefix, rule } = options;
  return [
    ...(['lanes', 'hands', 'triple', 'approach', 'rhythm'] as const).map((t) =>
      readPatterns(library, prefix, t, v),
    ),
    tripleReturns(v, true),
    shortLoops(v, 'fingers'),
    shortLoops(v, 'sides'),
    shortLoops(v, 'width'),
    familiarRuns(v, rule.simple),
  ];
}

export function settle(
  input: Strike[],
  guide: readonly Strike[],
  options: Options,
  source: Map<number, Cue>,
  pinned: Set<number>,
  valid: (v: readonly Strike[]) => boolean,
) {
  const { rule } = options;
  const lookup = new Map(guide.map((r) => [r.timeMs, r]));
  const rows = input.slice();
  const base = guide.filter((r) => r.width === 2).length;
  const max = duetCeiling(base, input.length, guide.length);
  const cost = (q: Strike[]) => penalties(q, options).reduce((s, v) => s + v.cost, 0);
  let min = cost(rows);
  if (!min) return rows;
  let saved = rows.slice();
  const recent = new Map<number, number>();
  for (let iter = 0; iter < 65; iter++) {
    const metrics = penalties(rows, options);
    const focus = rows.map(() => 0);
    for (const m of metrics) if (m.cost) m.focus(focus);
    const order = focus
      .map((x, i) => ({
        x,
        i,
      }))
      .filter((q) => q.x > 0)
      .sort((a, b) => b.x - a.x);
    const count = rows.filter((r) => r.width === 2).length;
    const actions = [];
    for (const { i } of order) {
      const r = requireDefined(rows[i], 'Missing playable row');
      if (r.hasHold || r.width > 2 || !editable(rows, i)) continue;
      const prior = lookup.get(r.timeMs);
      const pool = rule.shapes[r.width] ?? [];
      const opts = pool.filter(
        (g) => g.mask !== r.grip.mask && (!rule.simple || (g.left <= 1 && g.right <= 1)),
      );
      if (prior?.width === 2) {
        if (count < max && r.width === 1) opts.push(prior.grip);
        if (r.width === 2 && !pinned.has(r.timeMs)) opts.push(...(rule.shapes[1] ?? []));
      }
      for (const g of opts) {
        const next = changeKeys(r, g, rule.k);
        rows[i] = next;
        if (!noCrowding(rows, i, rule, false)) continue;
        const delta = metrics.reduce((sum, m) => sum + m.delta(i, i), 0);
        const chord = g.lanes.length - r.width;
        const touch = r.sound.touch?.point ?? 0.5;
        const distance = getDistance(g.center, touch * (rule.k - 1));
        const isNear =
          chord > 0 &&
          rows
            .slice(Math.max(0, i - 4), i + 5)
            .some(
              (q) =>
                q !== next &&
                q.width >= 2 &&
                getDistance(q.timeMs, r.timeMs) < (rule.simple ? 1200 : 475),
            );
        const keyScore = (grip: Fingering) => {
          if (grip.lanes.length !== 1) return 0;
          const pre = rows[i - 1];
          const later = rows[i + 1];
          const q = source.get(r.timeMs);
          const from =
            pre?.width === 1
              ? connection(source.get(pre.timeMs), q, pre.grip.center, grip.center, rule.k)
              : 0;
          const to =
            later?.width === 1
              ? connection(q, source.get(later.timeMs), grip.center, later.grip.center, rule.k)
              : 0;
          const voice = hear(q);
          const hand = 2 * grip.center - rule.k + 1;
          const matched = [pre, later].filter((a) => {
            if (!voice || a?.width !== 1 || getDistance(a.timeMs, r.timeMs) > 900) return false;
            const part = options.parts?.get(a.timeMs);
            return part && part !== voice && hand * (2 * a.grip.center - rule.k + 1) < 0;
          });
          return from + to + matched.length * 9;
        };
        const voiceCost = keyScore(r.grip) - keyScore(g);
        const hasMelodyRisk = rule.k === 4 && !rule.simple && voiceCost > 5;
        const price =
          (hasMelodyRisk && delta < 0 ? Math.max(-1.6, delta / 20) : delta) +
          0.36 * voiceCost +
          Number(prior?.grip.mask !== g.mask) * 0.61 +
          0.08 * getDistance(g.center, (source.get(r.timeMs)?.color ?? 0.5) * (rule.k - 1)) +
          chord * 1.35 +
          Number(isNear) * 1.8 +
          distance * 0.16 +
          Number((recent.get(i) ?? -1) > iter) * 2.98;
        actions.push({
          i,
          next,
          price,
        });
      }
      rows[i] = r;
      if (actions.length > 118) break;
    }
    let isChosen = false;
    for (const { i, next } of actions.sort((a, b) => a.price - b.price).slice(0, 9)) {
      const r = requireDefined(rows[i], 'Missing playable row');
      rows[i] = next;
      if (valid(rows)) {
        isChosen = true;
        recent.set(i, iter + 7);
        break;
      }
      rows[i] = r;
    }
    if (!isChosen) break;
    const sum = cost(rows);
    if (sum < min) {
      saved = rows.slice();
      min = sum;
    }
    if (!sum) break;
  }
  return saved;
}

export function evenHands(
  rows: Strike[],
  guide: readonly Strike[],
  source: Map<number, Cue>,
  options: Options,
  valid: (v: readonly Strike[]) => boolean,
) {
  const { rule } = options;
  const k = rule.k;
  const voice = rows.map((r) => (r.width === 1 ? hear(source.get(r.timeMs)) : null));
  const side = (g: Fingering) => Math.sign(g.center * 2 - k + 1);
  const balance = () =>
    rows.reduce(
      (total, r) => total + r.grip.lanes.reduce((n, x) => n + Math.sign(2 * x - k + 1), 0),
      0,
    );
  const proposals = [];
  const base = balance();
  const ranks = new Map(guide.map((q) => [q.timeMs, q.grip]));
  const mark = (j: number) => voice[j] ?? null;
  const owner = (j: number) => (rows[j]?.width === 1 ? side(rows[j].grip) : 0);
  function value(i: number, g: Fingering) {
    const row = requireDefined(rows[i], 'Missing playable row');
    const hand = side(g);
    const part = mark(i);
    let advantage = 0;
    for (const direction of [-1, 1]) {
      const j = i + direction,
        n = rows[j];
      if (n?.width !== 1) continue;
      const durationMs = getDistance(n.timeMs, row.timeMs);
      const other = owner(j);
      if (durationMs <= 320 && hand !== 0 && hand === other) advantage -= 4.35;
      if (g.mask === n.grip.mask) advantage -= 1.4;
      if (part && voice[j] && part !== voice[j] && durationMs <= 900) {
        advantage += hand * other < 0 ? 23 : -7;
        const next = j + direction;
        if (
          mark(next) === part &&
          getDistance(requireDefined(rows[next], 'Missing playable row').timeMs, n.timeMs) <= 900 &&
          hand * other < 0 &&
          owner(next) === hand
        )
          advantage += 11;
      }
    }
    if (part) {
      for (let a = Math.max(0, i - 3); a <= i; a++) {
        const set = voice.slice(a, a + 4);
        if (
          set.length !== 4 ||
          set.includes(null) ||
          new Set(set).size !== 2 ||
          set.filter((x) => x === part).length !== 2
        )
          continue;
        if (
          set.some(
            (_, j) =>
              j &&
              !isWithin(
                requireDefined(rows[a + j - 1], 'Missing playable row').timeMs,
                requireDefined(rows[a + j], 'Missing playable row').timeMs,
                900,
              ),
          )
        )
          continue;
        if (
          hand &&
          set.every((label, j) => a + j === i || owner(a + j) === (part === label ? hand : -hand))
        )
          advantage += 8;
      }
    }
    const q = source.get(row.timeMs);
    const prev = rows[i - 1],
      next = rows[i + 1];
    if (prev?.width === 1)
      advantage += 1.12 * connection(source.get(prev.timeMs), q, prev.grip.center, g.center, k);
    if (next?.width === 1)
      advantage += 1.12 * connection(q, source.get(next.timeMs), g.center, next.grip.center, k);
    if (ranks.get(row.timeMs)?.mask === g.mask) advantage += 0.44;
    return advantage - 0.42 * getDistance(g.center, (q?.color ?? 0.5) * (k - 1));
  }
  for (const [i, r] of rows.entries()) {
    if (r.width !== 1 || r.hasHold || !editable(rows, i)) continue;
    const price = value(i, r.grip);
    for (const g of rule.shapes[1] ?? []) {
      if (g.mask === r.grip.mask || side(g) === side(r.grip)) continue;
      const gain = value(i, g) - price;
      if (rule.k === 4 && !rule.simple && gain < 0) continue;
      const shift = side(g) - side(r.grip);
      const target =
        gain + Math.min(2.5, Math.abs(base) * 0.7) * (Math.abs(base) - Math.abs(base + shift));
      if (target > 0.95)
        proposals.push({
          gain,
          target,
          shift,
          i,
          g,
        });
    }
  }
  const locked = new Set<number>();
  let count = 0;
  let total = base;
  for (const { gain, i, g, shift } of proposals.sort((a, b) => b.target - a.target)) {
    if (locked.has(i)) continue;
    if (gain + 1.58 * (Math.abs(total) - Math.abs(total + shift)) <= 0.77) continue;
    const r = requireDefined(rows[i], 'Missing playable row');
    const other = rows[i - 1],
      after = rows[i + 1];
    if (
      [other, after].some((q) => q && g.mask & q.grip.mask && getDistance(q.timeMs, r.timeMs) < 380)
    )
      continue;
    rows[i] = changeKeys(r, g, k);
    if (
      noCrowding(rows, i, rule, false) &&
      !penalties(rows, options).some((x) => x.cost) &&
      valid(rows)
    ) {
      total += shift;
      for (let j = i - 1; j <= i + 1; j++) locked.add(j);
      count++;
    } else rows[i] = r;
    if (count >= Math.ceil(rows.length / 21)) break;
  }
}

export function assignThumbs(rows: Strike[], rule: Limits) {
  if (rule.k !== 5) return;
  let delta = rows.reduce((v, r) => v + r.grip.left - r.grip.right, 0);
  const choices = rows.flatMap((r, i) => {
    if (!(r.grip.mask & 4) || r.hasHold) return [];
    const isLeft = r.grip.left > r.grip.lanes.filter((l) => l < 2).length;
    const load = rows
      .slice(Math.max(0, i - 4), i + 5)
      .reduce(
        (x, b) =>
          x + (b.grip.left - b.grip.right) * Math.max(0, 1 - getDistance(r.timeMs, b.timeMs) / 500),
        0,
      );
    return [
      {
        i,
        isLeft,
        relief: load * (isLeft ? 1 : -1),
      },
    ];
  });
  for (const { i, isLeft, relief } of choices.sort((a, b) => b.relief - a.relief)) {
    const change = isLeft ? -2 : 2;
    if (Math.abs(delta + change) >= Math.abs(delta) && relief < 2.25) continue;
    if (Math.abs(delta + change) > Math.max(Math.abs(delta), 2)) continue;
    const r = requireDefined(rows[i], 'Missing playable row');
    const grip = rule.shapes[r.width]?.find(
      (g) =>
        g.mask === r.grip.mask &&
        g.left !== r.grip.left &&
        (!rule.simple || (g.left <= 1 && g.right <= 1)),
    );
    if (!grip) continue;
    rows[i] = changeKeys(r, grip, 5);
    if (!noCrowding(rows, i, rule, false)) rows[i] = r;
    else delta += change;
  }
}

export function distribute(
  rows: Strike[],
  guide: readonly Strike[],
  source: Map<number, Cue>,
  options: Options,
  valid: (v: readonly Strike[]) => boolean,
) {
  const { rule } = options;
  const touched = new Set<number>();
  const before = new Map(guide.map((v) => [v.timeMs, v]));
  const after = new Map(rows.map((v) => [v.timeMs, v]));
  for (const r of [...guide, ...rows]) {
    const changed = (before.get(r.timeMs)?.grip.mask ?? 0) ^ (after.get(r.timeMs)?.grip.mask ?? 0);
    for (const l of r.grip.lanes) if (changed & (1 << l)) touched.add(l);
  }
  for (let l = 0; l < rule.k; l++) {
    if (touched.has(l)) continue;
    const ideas = [];
    for (const [i, r] of rows.entries()) {
      const q = source.get(r.timeMs);
      if (
        !q ||
        r.width !== 1 ||
        !editable(rows, i) ||
        before.get(r.timeMs)?.grip.mask !== r.grip.mask
      )
        continue;
      const a = rows[i - 1],
        b = rows[i + 1];
      if (!a || !b) continue;
      const score = (g: Fingering) =>
        connection(
          a.width === 1 ? source.get(a.timeMs) : undefined,
          q,
          a.grip.center,
          g.center,
          rule.k,
        ) +
        connection(
          q,
          b.width === 1 ? source.get(b.timeMs) : undefined,
          g.center,
          b.grip.center,
          rule.k,
        ) -
        getDistance(g.center, q.color * (rule.k - 1)) -
        0.6 * Number(g.left !== r.grip.left);
      for (const g of rule.shapes[1] ?? []) {
        if (
          g.mask === r.grip.mask ||
          (g.center !== l && r.grip.center !== l) ||
          g.mask & (a.grip.mask | b.grip.mask)
        )
          continue;
        ideas.push({
          i,
          r,
          g,
          value: score(g) - score(r.grip),
        });
      }
    }
    for (const { i, r, g } of ideas.sort((a, b) => b.value - a.value)) {
      rows[i] = changeKeys(r, g, rule.k);
      if (
        noCrowding(rows, i, rule, false) &&
        !penalties(rows, options).some((v) => v.cost) &&
        valid(rows)
      ) {
        touched.add(g.center);
        touched.add(r.grip.center);
        break;
      }
      rows[i] = r;
    }
  }
}

export function reconnect(
  rows: Strike[],
  source: Map<number, Cue>,
  options: Options,
  valid: (v: readonly Strike[]) => boolean,
) {
  const { rule } = options;
  const marks = rows.map((r) => (r.width === 1 ? hear(source.get(r.timeMs)) : null));
  const hand = (lane: number) => Math.sign(2 * lane - rule.k + 1);
  const side = (r: Strike | undefined) => (r?.width === 1 ? hand(r.grip.center) : 0);
  let balance = rows.reduce((sum, r) => sum + r.grip.lanes.reduce((n, l) => n + hand(l), 0), 0);
  let count = 0;
  for (const [i, r] of rows.entries()) {
    if (!marks[i] || !editable(rows, i)) continue;
    const near = [i - 1, i + 1].filter((j) => {
      const a = rows[j];
      return a && marks[j] && marks[j] !== marks[i] && getDistance(a.timeMs, r.timeMs) <= 900;
    });
    const current = side(r);
    if (!near.some((j) => current * side(rows[j]) >= 0)) continue;
    const prev = rows[i - 1],
      next = rows[i + 1];
    const others = [prev, next].filter(
      (a) => a?.width === 1 && getDistance(a.timeMs, r.timeMs) <= 320,
    );
    const same = (which: number) => others.filter((a) => side(a) * which > 0).length;
    const q = source.get(r.timeMs);
    const pitch = (n: number) =>
      (prev?.width === 1
        ? connection(source.get(prev.timeMs), q, prev.grip.center, n, rule.k)
        : 0) +
      (next?.width === 1 ? connection(q, source.get(next.timeMs), n, next.grip.center, rule.k) : 0);
    const guide = pitch(r.grip.center);
    const trials = (rule.shapes[1] ?? []).filter((g) => {
      const x = hand(g.center);
      if (!x || x === current || near.some((j) => x * side(rows[j]) >= 0)) return false;
      if (getDistance(balance + x, current) > Math.max(Math.abs(balance), 3)) return false;
      if (same(x) > same(current) || pitch(g.center) < guide - 4) return false;
      return ![prev, next].some(
        (a) => a && a.grip.mask & g.mask && getDistance(a.timeMs, r.timeMs) < 380,
      );
    });
    const score = (g: Fingering) =>
      pitch(g.center) - getDistance(g.center, (q?.color ?? 0.5) * (rule.k - 1));
    for (const g of trials.sort((a, b) => score(b) - score(a))) {
      rows[i] = changeKeys(r, g, rule.k);
      if (
        noCrowding(rows, i, rule, false) &&
        !penalties(rows, options).some((m) => m.cost) &&
        valid(rows)
      ) {
        count++;
        balance += hand(g.center) - current;
        break;
      }
      rows[i] = r;
    }
    if (count >= Math.ceil(rows.length / 74)) break;
  }
}
