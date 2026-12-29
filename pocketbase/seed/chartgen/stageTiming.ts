import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance } from '../../../src/range.js';
import { DIFFICULTY_POLICY } from './chartPolicy.js';
import { beatLengths, subdivisions } from './stageTrills.js';
import { measureGaps, type Strike } from './stagePatterns.js';
import type { Limits } from './stageEdits.js';
import { nearestOriginal, type Anchor } from './stageStemWindows.js';
import type { ChartTimeline } from './beatGrid.js';

interface Link {
  readonly from: number;
  readonly to: number;
  readonly room: number;
}

function isTriplet(r: Strike) {
  const grid = r.sound.event.position;
  return grid.kind === 'grid' && (grid.division === 'third' || grid.division === 'sixth');
}

function shape(
  rows: readonly Strike[],
  original: readonly Strike[],
  rule: Limits,
  timeline: ChartTimeline,
  isStrict: boolean,
) {
  const links: Link[] = [];
  const beats = beatLengths(rows, timeline);
  const gaps = rows.slice(1).map((r, i) => r.timeMs - (rows[i]?.timeMs ?? 0));
  const ordered = gaps.toSorted((a, b) => a - b);
  const low = ordered[Math.floor((ordered.length - 1) / 2)] ?? 1;
  const high = ordered[Math.floor(ordered.length / 2)] ?? 1;
  const mid = (low + high) / 2;
  const key = DIFFICULTY_POLICY[rule.d].minSameLaneGapMs;
  const link = (i: number, j: number, room: number) => {
    if (room < 70)
      links.push({
        from: i,
        to: j,
        room: Math.max(0, Math.floor(room)),
      });
  };
  if (original.length !== rows.length) {
    const byTime = new Map(rows.map((r, i) => [r.timeMs, i]));
    for (let j = 1; j < original.length - 1; j++) {
      const a = original[j - 1],
        b = original[j],
        c = original[j + 1];
      if (!a || !b || !c) continue;
      const step = b.timeMs - a.timeMs;
      if (step > 320 || getDistance(step, c.timeMs - b.timeMs) > Math.max(10, 0.07 * step))
        continue;
      const i = byTime.get(a.timeMs),
        n = byTime.get(b.timeMs),
        m = byTime.get(c.timeMs);
      if (i === undefined || n === undefined || m === undefined) continue;
      link(i, n, 2);
      link(n, i, 2);
      link(n, m, 2);
      link(m, n, 2);
    }
  }
  const protectWindow = (durationMs: number, measure: (r: Strike) => number) => {
    const points = rows.flatMap((r, i) => Array<number>(measure(r)).fill(i));
    const at = (index: number) =>
      requireDefined(rows[points[index] ?? -1], 'Missing window event').timeMs;
    let first = 0,
      maximum = 0;
    for (let i = 0; i < points.length; i++) {
      while (at(i) - at(first) >= durationMs) first++;
      maximum = Math.max(maximum, i - first + 1);
    }
    for (let i = maximum; i < points.length; i++)
      link(points[i - maximum] ?? 0, points[i] ?? 0, at(i) - at(i - maximum) - durationMs);
  };
  [1000, 2000, 5000].forEach((span) => protectWindow(span, (r) => r.width));
  protectWindow(1000, (r) => r.grip.left);
  protectWindow(1000, (r) => r.grip.right);
  protectWindow(4000, (r) => Number(r.width === 2));
  for (const [i, a] of rows.entries()) {
    for (let j = i + 1; j < rows.length; j++) {
      const b = requireDefined(rows[j], 'Missing later attack');
      const gap = b.timeMs - a.timeMs;
      if (gap > 570 && j > i + 1) break;
      if (j === i + 1) {
        const beat = beats[i] ?? 480;
        const isEven = [gaps[i - 1], gaps[i + 1]].some(
          (x) => x !== undefined && getDistance(x, gap) <= Math.max(10, gap * 0.07),
        );
        let bend = Math.round(Math.min(46, gap * 0.148));
        if (isEven) bend = clamp(Math.round(gap * 0.007), 2, Math.max(2, bend));
        if (isTriplet(a) || isTriplet(b)) bend = Math.min(2, bend);
        let minimum = Math.max(
          rule.min,
          a.width === 4 ? 230 : 0,
          b.width === 4 ? 240 : 0,
          gap - bend,
        );
        let maximum = gap + bend;
        for (const threshold of [Math.floor(0.55 * beat), Math.floor(0.3 * beat)]) {
          if (gap <= threshold) maximum = Math.min(maximum, threshold);
          else minimum = Math.max(minimum, threshold + 1);
        }
        if (isStrict) {
          if (gap >= low) minimum = Math.max(minimum, low);
          if (gap <= high) maximum = Math.min(maximum, high);
          if (gap <= low) maximum = Math.min(maximum, low);
          if (gap >= high) minimum = Math.max(minimum, high);
          for (const threshold of [Math.ceil(0.75 * mid), Math.ceil((mid * 4) / 3)]) {
            if (gap >= threshold) minimum = Math.max(minimum, threshold);
            else maximum = Math.min(maximum, threshold - 1);
          }
        }
        link(i, j, gap - minimum);
        link(j, i, maximum - gap);
      }
      const shared = a.grip.mask & b.grip.mask;
      if (shared) link(i, j, gap - key);
      const hand = (a.grip.left && b.grip.left) || (a.grip.right && b.grip.right);
      if (hand || shared) {
        for (const limit of [180, 200, 260, 321]) if (gap >= limit) link(i, j, gap - limit);
      }
      if (a.width === 2 && b.width === 2 && gap > 500) link(i, j, gap - 501);
    }
  }
  return links;
}

function settle(offsets: number[], links: readonly Link[]) {
  let hasChanges = true;
  while (hasChanges) {
    hasChanges = false;
    for (const { from, to, room } of links) {
      const x = offsets[from] ?? 0,
        y = offsets[to] ?? 0;
      const violation = x - y - room;
      if (violation <= 0) continue;
      const trim = clamp(Math.round((violation * x) / (x - y)), 0, violation);
      offsets[from] = x - trim;
      offsets[to] = y + violation - trim;
      hasChanges = true;
    }
  }
}

interface Target {
  readonly offsetMs: number;
  readonly lower: number;
  readonly upper: number;
  readonly stiffness: number;
}

function balance(targets: readonly Target[], links: readonly Link[]) {
  const x = targets.map((t) => t.offsetMs);
  const residual = Array<number>(links.length).fill(0);
  const clamped = Array<number>(targets.length).fill(0);
  for (let pass = 0; pass < 48; pass++) {
    let correction = 0;
    for (const [i, { from, to, room }] of links.entries()) {
      const a = targets[from]?.stiffness ?? 1,
        b = targets[to]?.stiffness ?? 1;
      const cost = (x[from] ?? 0) - (x[to] ?? 0) - room;
      const move = Math.max(-(residual[i] ?? 0), cost / (1 / a + 1 / b));
      if (!move) continue;
      x[from] = (x[from] ?? 0) - move / a;
      x[to] = (x[to] ?? 0) + move / b;
      residual[i] = (residual[i] ?? 0) + move;
      correction = Math.max(correction, Math.abs(move));
    }
    for (const [i, t] of targets.entries()) {
      const demand = (x[i] ?? 0) + (clamped[i] ?? 0);
      const fixed = clamp(demand, t.lower, t.upper);
      clamped[i] = demand - fixed;
      correction = Math.max(correction, getDistance(fixed, x[i] ?? 0));
      x[i] = fixed;
    }
    if (correction < 0.04) break;
  }
  return x.map((v) => Math.round(v));
}

function targets(
  rows: readonly Strike[],
  anchors: ReadonlyMap<number, Anchor>,
  rule: Limits,
  bounds: { gameStartMs: number; gameEndMs: number },
  protect: number,
) {
  const key = DIFFICULTY_POLICY[rule.d].minSameLaneGapMs;
  const source = rows.map((r) => requireDefined(anchors.get(r.timeMs), 'Missing stem window'));
  const fixed = {
    offsetMs: 0,
    lower: 0,
    upper: 0,
    stiffness: 1,
  };
  return rows.map((r, i): Target => {
    const a = requireDefined(source[i], 'Missing anchor');
    if (r.hasHold || !a.parts.length) return fixed;
    const t = r.timeMs;
    let lower = Math.max(a.earlyMs, bounds.gameStartMs - t);
    let upper = Math.min(a.lateMs, bounds.gameEndMs - t);
    for (const h of rule.holds) {
      if (h.timeMs >= t) continue;
      const distance = t - h.endTimeMs;
      if (!distance) return fixed;
      if (distance < 0) upper = Math.min(upper, -distance - 1);
      else if (r.grip.mask & (1 << h.lane))
        lower = Math.max(lower, Math.min(0, Math.max(key, 260) - distance));
      else lower = Math.max(lower, Math.min(0, (rule.simple ? rule.release : 1) - distance));
    }
    const reliability = Math.max(a.strength, a.attack);
    const margin = Math.round(11 + (1 - reliability) * 5);
    lower = clamp(a.deltaMs - margin, lower, 0);
    upper = clamp(a.deltaMs + margin, 0, upper);
    if (a.frontMs !== null && getDistance(a.frontMs, 0) <= 45) {
      const dt = a.frontMs;
      const tolerance = Math.min(15, Math.abs(dt) + 5);
      lower = clamp(Math.ceil(dt - tolerance), lower, 0);
      upper = clamp(Math.floor(dt + tolerance), 0, upper);
    }
    if (a.originalMs.length) {
      const dt = nearestOriginal(a.originalMs, t);
      if (r.grip.mask & protect) {
        lower = clamp(Math.ceil(dt), lower, 0);
        upper = clamp(Math.floor(dt), 0, upper);
      } else {
        const radius = JUDGMENT_WINDOWS.perfectMs;
        for (const extent of [radius / 2, radius]) {
          if (Math.abs(dt) > extent) continue;
          const slack = extent * 0.86;
          lower = clamp(Math.ceil(dt - slack), lower, 0);
          upper = clamp(Math.floor(dt + slack), 0, upper);
          break;
        }
      }
    }
    const weight = 0.6 + 1.1 * reliability + Number(a.isEntry) * 0.24;
    return {
      offsetMs: clamp(a.deltaMs, lower, upper),
      lower,
      upper,
      stiffness: weight,
    };
  });
}

function apply(rows: readonly Strike[], offsets: number[]) {
  return measureGaps(
    rows.map((r, i) =>
      offsets[i]
        ? {
            ...r,
            timeMs: r.timeMs + (offsets[i] ?? 0),
          }
        : r,
    ),
  );
}

export function fitTiming(
  rows: Strike[],
  original: readonly Strike[],
  anchors: ReadonlyMap<number, Anchor>,
  rule: Limits,
  timeline: ChartTimeline,
  bounds: { gameStartMs: number; gameEndMs: number },
  check: (trial: Strike[]) => boolean,
  protect = 0,
) {
  const target = targets(rows, anchors, rule, bounds, protect);
  const half = subdivisions(rows, timeline),
    quarter = subdivisions(rows, timeline, 0.3);
  function resolve(links: readonly Link[], proposal: number[]) {
    const offsets = proposal.slice();
    for (;;) {
      settle(offsets, links);
      const trial = apply(rows, offsets);
      const steps = subdivisions(trial, timeline),
        fast = subdivisions(trial, timeline, 0.3);
      let hasConflict = false;
      for (let i = 0; i < rows.length - 1; i++) {
        if (steps[i] === half[i] && fast[i] === quarter[i]) continue;
        offsets[i] = 0;
        offsets[i + 1] = 0;
        hasConflict = true;
      }
      if (!hasConflict) return trial;
    }
  }
  const links = shape(rows, original, rule, timeline, false);
  const trial = resolve(links, balance(target, links));
  if (check(trial)) return trial;
  const stable = shape(rows, original, rule, timeline, true);
  const projected = balance(target, stable);
  const conservative = resolve(stable, projected);
  if (check(conservative)) return conservative;
  let current = rows;
  function phrase(start: number, end: number) {
    const proposal = current.map((r, i) =>
      i >= start && i < end ? (projected[i] ?? 0) : r.timeMs - r.sound.timeMs,
    );
    const next = resolve(stable, proposal);
    if (next.every((r, i) => r.timeMs === current[i]?.timeMs)) return;
    if (check(next)) {
      current = next;
      return;
    }
    if (end - start <= 5) return;
    const middle = Math.floor((start + end) / 2);
    phrase(start, middle);
    phrase(middle, end);
  }
  const split = Math.floor(rows.length / 2);
  phrase(0, split);
  phrase(split, rows.length);
  return current;
}
