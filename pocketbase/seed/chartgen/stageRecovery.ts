import { getDistance, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import { isWithin } from '../../../src/time.js';
import type { DifficultyLimits } from './calibration.js';
import type { ChartTimeline } from './beatGrid.js';
import type { Chart } from '../../../src/rhythm/types.js';
import {
  changeKeys,
  familiarRuns,
  newLibrary,
  readPatterns,
  shortLoops,
  word,
  openings,
  type View,
  type Strike,
} from './stagePatterns.js';
import { limits, noCrowding } from './stageEdits.js';
import { listenForFigures } from './stageCounterpoint.js';
import { accents } from './stageContext.js';
import { phrases, subdivisions } from './stageTrills.js';
import { preserve } from './stageRepertoire.js';
import { connection } from './stageDialogue.js';
import { hear, type VoiceLine } from './stageRoles.js';
import type { Cue } from './stageListening.js';

export function compareHands(all: readonly Strike[][], axes: readonly View[] = ['lanes', 'hands']) {
  const catalog = newLibrary();
  const prefix = 'fingering';
  const register = (rows: Strike[]) =>
    axes.forEach((axis) => readPatterns(catalog, prefix, axis, rows).commit());
  all.forEach(register);
  return (
    index: number,
    rows: Strike[],
    revise: (accept: (trial?: readonly Strike[]) => boolean) => void,
  ) => {
    for (const axis of axes) {
      const book = requireDefined(catalog.patterns.get(prefix + axis), 'Missing pattern history');
      for (const i of openings(axis, rows, 0, rows.length - 1)) {
        const id = word(axis, rows, i);
        const uses = book.postings.get(id);
        if (!uses) continue;
        book.postings.set(
          id,
          uses.filter((x) => x.index !== index),
        );
      }
    }
    const isValid = (trial: readonly Strike[] = rows) =>
      axes.every((axis) => !readPatterns(catalog, prefix, axis, trial).cost);
    revise(isValid);
    if (!isValid()) throw new Error('Hand reassignment exceeds pattern budget');
    register(rows);
  };
}

export function restFingers(
  rows: Strike[],
  chart: Chart,
  guide: readonly Strike[],
  source: Map<number, Cue>,
  calibration: DifficultyLimits,
  timeline: ChartTimeline,
  lines: readonly VoiceLine[],
  swing: ReadonlySet<number>,
  validPatterns: () => boolean,
  known: Set<string>,
) {
  const rule = limits(chart, calibration);
  const k = rule.k;
  const losses = preserve(guide, k, timeline);
  const steps = subdivisions(rows, timeline);
  const fast = subdivisions(rows, timeline, 0.3);
  const readFigures = listenForFigures(rows, source, rule);
  const descriptions = () => [
    ...phrases(rows, steps),
    ...accents(rows, steps, fast),
    ...readFigures(),
  ];
  const fixed = new Set<number>();
  let moments = descriptions();
  for (const p of moments) {
    const margin = p.kind === 'ensemble' ? 3 : 0;
    for (let j = p.at - margin; j < p.end + margin; j++) fixed.add(j);
  }
  const canKeep = () => {
    const next = descriptions();
    if (
      next.length !== moments.length ||
      next.some((x, i) => {
        const prev = moments[i];
        return (
          x.at !== prev?.at ||
          x.end !== prev.end ||
          x.kind !== prev.kind ||
          (prev.signature !== x.signature && known.has(x.signature))
        );
      })
    )
      return false;
    if (new Set(next.map((p) => p.signature)).size !== next.length) return false;
    moments.forEach((p) => known.delete(p.signature));
    next.forEach((p) => known.add(p.signature));
    moments = next;
    return true;
  };
  const side = (x: number) => Math.sign(2 * x - k + 1);
  const original = new Map(guide.map((r) => [r.timeMs, r]));
  const differences = Array<number>(k).fill(0);
  const finalMasks = new Map(rows.map((r) => [r.timeMs, r.grip.mask]));
  const before = (t: number) => original.get(t)?.grip.mask ?? 0;
  for (const t of new Set([...original.keys(), ...finalMasks.keys()])) {
    const changed = before(t) ^ (finalMasks.get(t) ?? 0);
    for (let l = 0; l < k; l++) {
      if (changed & (1 << l)) differences[l] = (differences[l] ?? 0) + 1;
    }
  }
  const counts = Array<number>(k).fill(0);
  rows.forEach((r) => r.grip.lanes.forEach((l) => (counts[l] = (counts[l] ?? 0) + 1)));
  let balance = counts.reduce((s, n, l) => s + n * side(l), 0);
  const nearby = rows.map((r, i) => {
    const group: number[] = [];
    for (const step of [-1, 1]) {
      for (let pos = i + step; ; pos += step) {
        const v = rows[pos];
        if (!v || getDistance(v.timeMs, r.timeMs) > 320) break;
        group.push(pos);
      }
    }
    return group;
  });
  const burden = (i: number, key: number) => {
    const r = requireDefined(rows[i], 'Missing timed note');
    const edges = [i - 1, i + 1];
    const hand = side(key);
    const active = edges.filter((j) => {
      const q = rows[j];
      return (
        q?.width === 1 && side(q.grip.center) === hand && getDistance(q.timeMs, r.timeMs) <= 320
      );
    }).length;
    const repeats = nearby[i]?.filter((j) => rows[j]?.grip.lanes.includes(key)).length ?? 0;
    const same =
      nearby[i]?.filter((j) => {
        const g = rows[j]?.grip;
        return !!g && (hand < 0 ? g.left : g.right) > 0;
      }) ?? [];
    const first = same.find((j) => j < i);
    const next = same.find((j) => j > i);
    const isLinked =
      first !== undefined &&
      next !== undefined &&
      isWithin(
        requireDefined(rows[first], 'Missing previous attack').timeMs,
        requireDefined(rows[next], 'Missing later attack').timeMs,
        320,
      );
    const pressure = Number(first !== undefined) + Number(next !== undefined) - Number(isLinked);
    return {
      active,
      repeats,
      pressure,
    };
  };
  const ordered = rows
    .flatMap((r, i) => {
      if (r.width !== 1 || r.hasHold || fixed.has(i) || swing.has(r.timeMs) || !side(r.grip.center))
        return [];
      if (lines.some((line) => isInRange(r.timeMs, line.times[0] ?? 0, line.times.at(-1) ?? 0)))
        return [];
      const cost = burden(i, r.grip.center);
      const prior = original.get(r.timeMs);
      if (!cost.active && !cost.repeats) return [];
      return [
        {
          i,
          value: cost.active * 7 + cost.repeats * 2 + Number(prior?.width === 2),
        },
      ];
    })
    .sort((a, b) => b.value - a.value);
  let moved = 0;
  for (const { i } of ordered) {
    const r = requireDefined(rows[i], 'Missing voice position');
    const key = r.grip.center;
    if ((counts[key] ?? 0) < 3) continue;
    const change = before(r.timeMs) ^ r.grip.mask;
    const canChange = (lane: number) => !(change & (1 << lane)) || (differences[lane] ?? 0) > 1;
    if (!canChange(key)) continue;
    const old = burden(i, key);
    if (!old.active && !old.repeats) continue;
    const q = source.get(r.timeMs);
    const part = hear(q);
    const adjacent = [rows[i - 1], rows[i + 1]].filter((z) => z?.width === 1);
    const keepTone = (l: number) =>
      adjacent.every((z) => {
        if (!z || getDistance(z.timeMs, r.timeMs) > 900) return true;
        const partner = source.get(z.timeMs);
        const mark = hear(partner);
        const priorHand = side(z.grip.center);
        if (
          part &&
          mark &&
          priorHand &&
          side(l) !== side(key) &&
          side(key) * priorHand < 0 &&
          part !== mark
        )
          return false;
        if (part && mark && part === mark && side(l) !== side(key) && side(key) === priorHand)
          return false;
        const pitch = (n: number) =>
          z.timeMs < r.timeMs
            ? connection(partner, q, z.grip.center, n, k)
            : connection(q, partner, n, z.grip.center, k);
        return pitch(l) >= pitch(key) - 2.5;
      });
    const options = [];
    for (const g of rule.shapes[1] ?? []) {
      if (g.center === key || !side(g.center) || !canChange(g.center)) continue;
      const delta = side(g.center) - side(key);
      const after = Math.abs(balance + delta);
      if (after > Math.max(3, Math.abs(balance))) continue;
      const next = burden(i, g.center);
      if (next.active > old.active || next.repeats > 0 || next.pressure > old.pressure) continue;
      if (next.active === old.active && !old.repeats) continue;
      if (!keepTone(g.center)) continue;
      const price =
        12 * next.active +
        2 * next.pressure +
        1.5 * after +
        getDistance(g.center, (q?.color ?? 0.5) * (k - 1)) +
        0.25 * getDistance(g.center, key);
      options.push({
        g,
        price,
        delta,
      });
    }
    for (const { g, delta } of options.sort((a, b) => a.price - b.price)) {
      rows[i] = changeKeys(r, g, k);
      if (
        noCrowding(rows, i, rule, false) &&
        !shortLoops(rows, 'fingers').cost &&
        !shortLoops(rows, 'sides').cost &&
        !familiarRuns(rows, rule.simple).cost &&
        validPatterns() &&
        !losses(rows).length &&
        canKeep()
      ) {
        [key, g.center].forEach(
          (lane) =>
            (differences[lane] = (differences[lane] ?? 0) + (change & (1 << lane) ? -1 : 1)),
        );
        balance += delta;
        counts[key] = (counts[key] ?? 0) - 1;
        counts[g.center] = (counts[g.center] ?? 0) + 1;
        moved++;
        break;
      }
      rows[i] = r;
    }
  }
  return moved;
}
