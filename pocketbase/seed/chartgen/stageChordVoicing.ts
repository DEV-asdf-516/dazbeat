import { getDistance } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import {
  shortLoops,
  readPatterns,
  changeKeys,
  type Strike,
  type Fingering,
} from './stagePatterns.js';
import type { Limits, Options } from './stageEdits.js';
import type { Cue } from './stageListening.js';
import { connection } from './stageDialogue.js';
import { onBeat } from './stageSound.js';

export function duetCeiling(pairs: number, length: number, oldLength: number) {
  return Math.max(0, Math.min(pairs - 1, Math.floor((length * pairs) / oldLength)));
}

export function salience(row: Strike, cue: Cue | undefined) {
  const s = row.sound;
  const parts = cue?.parts.filter((a) => a.confidence >= 0.48 && a.audibilityDb >= -17) ?? [];
  const band = new Set(parts.map((a) => a.voice));
  const hasLead = band.has('vocal') || band.has('melody');
  const hasBody = band.has('kick') || band.has('snare') || band.has('tom') || band.has('bass');
  const x = s.touch;
  const voices =
    Number(hasLead && hasBody) +
    0.6 * Number(band.has('vocal') && band.has('melody')) +
    0.4 * Number(band.has('kick') && band.has('bass'));
  return (
    Math.min(2.5, s.power) * 1.4 +
    s.alignment * 0.65 +
    Number(!!x?.isPeak) * 0.4 +
    Number(!!x?.isEntrance) * 0.5 +
    Number(onBeat(s.event)) * 0.38 +
    Number(s.event.isAccent) * 0.36 +
    voices * 0.53 +
    Math.min(4, band.size) * 0.22 +
    (x?.rise ?? 0) * 0.68
  );
}

export function select(
  rows: readonly Strike[],
  source: Map<number, Cue>,
  rule: Limits,
  must: Set<number>,
  weight: number[],
  pass: number,
) {
  const keep = new Set(must);
  const isExpert = rule.d === 'expert';
  const scores = rows
    .flatMap((r, i) =>
      r.width === 2 && !must.has(i)
        ? [
            {
              i,
              t: r.timeMs,
              w: weight[i] ?? 0,
            },
          ]
        : [],
    )
    .sort((a, b) => b.w - a.w);
  const baseline = Array.from(source.values(), (q) => q.sound.power).sort((a, b) => a - b);
  const grade = {
    easy: 0.954,
    normal: 0.954,
    hard: 0.91,
    expert: 0.87,
  }[rule.d];
  const maximum = rows.filter((r) => r.width === 2).length - 1;
  const threshold = {
    easy: 3.95,
    normal: 3.95,
    hard: 3.55,
    expert: 3.25,
  }[rule.d];
  const gate =
    baseline[Math.floor(baseline.length * Math.max(0.45, grade - 0.063 * (pass % 6)))] ?? 0;
  for (const { i, t, w } of scores) {
    const q = source.get(t);
    if (keep.size >= maximum) break;
    if (!q || q.sound.power < gate || w < threshold) continue;
    const beat = q.beat;
    const spacing = isExpert ? Math.max(690, beat * 1.16) : Math.max(990, beat * 1.7);
    const space = (rule.simple ? Math.max(2000, beat * 4) : spacing) * (1 - (pass % 6) * 0.095);
    if (Array.from(keep).some((j) => getDistance(rows[j]?.timeMs ?? 0, t) < space)) continue;
    if (
      rows
        .slice(Math.max(0, i - 4), i + 5)
        .some((r) => r.width > 2 && getDistance(t, r.timeMs) < space)
    )
      continue;
    keep.add(i);
  }
  return keep;
}

export function solo(
  rows: Strike[],
  i: number,
  base: Strike,
  source: Map<number, Cue>,
  rule: Limits,
  required: number,
) {
  const k = rule.k;
  const q = source.get(base.timeMs);
  const a = rows[i - 1],
    b = rows[i + 1];
  const cost = (g: Fingering) => {
    const x = g.center;
    let score = -getDistance(x, (q?.color ?? 0.5) * (k - 1));
    for (const [n, dir] of [
      [a, -1],
      [b, 1],
    ] as const) {
      if (n?.width !== 1) continue;
      const c = source.get(n.timeMs);
      score +=
        0.97 *
        (dir < 0 ? connection(c, q, n.grip.center, x, k) : connection(q, c, x, n.grip.center, k));
      if (g.left === n.grip.left && getDistance(n.timeMs, base.timeMs) < 350) score -= 1.65;
      if (g.mask === n.grip.mask) score -= 2.9;
    }
    return score;
  };
  const possible = (rule.shapes[1] ?? []).filter(
    (g) =>
      (g.mask & base.grip.mask) === g.mask &&
      (g.mask & required) === required &&
      g.left <= base.grip.left &&
      g.right <= base.grip.right,
  );
  const g = requireDefined(possible.sort((u, v) => cost(v) - cost(u))[0], 'Missing single');
  return changeKeys(base, g, k);
}

export function colorAccents(
  rows: Strike[],
  original: readonly Strike[],
  source: Map<number, Cue>,
  options: Options,
  needed: Set<number>,
  valid: (v: readonly Strike[]) => boolean,
) {
  const { rule, prefix, library } = options;
  const ceiling = {
    easy: 0.024,
    normal: 0.024,
    hard: 0.076,
    expert: 0.112,
  }[rule.d];
  const top = {
    easy: 2,
    normal: 2,
    hard: 5,
    expert: 7,
  }[rule.d];
  const order = rows
    .flatMap((r, i) => {
      if (r.width !== 2 || r.hasHold || needed.has(r.timeMs)) return [];
      const cluster = rows
        .slice(Math.max(0, i - 6), i + 7)
        .filter((q) => q.width > 1 && q !== r && getDistance(q.timeMs, r.timeMs) < 560).length;
      const level = salience(r, source.get(r.timeMs));
      return [
        {
          i,
          cluster,
          level,
        },
      ];
    })
    .sort((a, b) => a.level - b.level + (b.cluster - a.cluster) * 1.32);
  const skeleton = new Map(original.map((r) => [r.timeMs, r]));
  const cost = (k: Strike[]) =>
    readPatterns(library, prefix, 'rhythm', k).cost + shortLoops(k, 'width').cost;
  if (cost(rows)) return;
  let amount = rows.filter((q) => q.width === 2).length;
  let current = readPatterns(library, prefix, 'rhythm', rows);
  let width = shortLoops(rows, 'width');
  for (const { i, cluster, level } of order) {
    const r = requireDefined(rows[i], 'Missing playable row');
    const local = rows
      .slice(Math.max(0, i - 20), i + 21)
      .filter((q) => q.width === 2 && getDistance(r.timeMs, q.timeMs) < 2000).length;
    if (amount < ceiling * rows.length && (!cluster || level > 4.1) && local <= top) continue;
    if (!cluster && local <= top && level > 4.85) continue;
    const original = skeleton.get(r.timeMs);
    if (!original) continue;
    const s = solo(rows, i, r, source, rule, 0);
    const next = [
      s,
      ...(rule.shapes[1] ?? [])
        .filter((g) =>
          g.mask & s.grip.mask
            ? false
            : (g.mask & r.grip.mask) !== 0 && g.left <= r.grip.left && g.right <= r.grip.right,
        )
        .map((g) => changeKeys(r, g, rule.k)),
    ];
    for (const a of next) {
      rows[i] = a;
      if (current.delta(i, i) > 2 || width.delta(i, i) > 2) {
        rows[i] = r;
        break;
      }
      if (valid(rows) && !cost(rows)) {
        amount--;
        current = readPatterns(library, prefix, 'rhythm', rows);
        width = shortLoops(rows, 'width');
        break;
      }
      rows[i] = r;
    }
  }
}
