import { clamp, getDistance, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import { measureGaps, shortLoops, readPatterns, changeKeys, type Strike } from './stagePatterns.js';
import { choices, editable, noCrowding, type Options } from './stageEdits.js';
import type { Cue } from './stageListening.js';
import type { LimitRelease } from './stageRoles.js';
import { duetCeiling, salience, solo } from './stageChordVoicing.js';
import { penalties } from './stageChordHands.js';

export function fitPulses(
  rows: Strike[],
  guide: readonly Strike[],
  source: Map<number, Cue>,
  options: Options,
  must: Set<number>,
  lock: Set<number>,
  release: LimitRelease,
  passNo: number,
  validate: (v: readonly Strike[]) => boolean,
) {
  const { rule, prefix, library } = options;
  const { k, d, simple } = rule;
  const raw = new Map(guide.map((r) => [r.timeMs, r]));
  const events = Array.from(source.values()).filter(
    (q) =>
      q.sound.alignment > 0.24 &&
      q.sound.power > 0.28 &&
      q.parts.some((p) => p.confidence >= 0.45 && p.audibilityDb >= -18),
  );
  const starts = new Set(guide.map((r) => r.timeMs));
  const oldPairs = guide.filter((r) => r.width === 2).length;
  const markers = (v: Strike[]) =>
    readPatterns(library, prefix, 'rhythm', v).cost + shortLoops(v, 'width').cost;
  for (let pass = 0; pass < guide.length * 0.28; pass++) {
    const trace = readPatterns(library, prefix, 'rhythm', rows),
      loops = shortLoops(rows, 'width');
    const cost = trace.cost + loops.cost;
    if (!cost) break;
    const focus = rows.map(() => 0);
    if (trace.cost) trace.focus(focus);
    if (loops.cost) loops.focus(focus);
    const order = focus
      .map((value, i) => ({
        value,
        i,
      }))
      .filter((x) => x.value > 0)
      .sort((x, y) => y.value - x.value);
    if (passNo > 2 && order.length > 2)
      order.push(...order.splice(0, (passNo * 11) % Math.min(23, order.length)));
    const hits = rows.filter((r) => r.width === 2).length;
    const ceiling = duetCeiling(oldPairs, rows.length, guide.length);
    const ratio = hits / rows.length;
    const soft =
      {
        easy: 0,
        normal: 0.03,
        hard: 0.07,
        expert: 0.105,
      }[d] +
      0.009 * (passNo % 6);
    let best = 0;
    let bestLine: Strike[] | undefined;
    let count = 0;
    for (const { i } of order) {
      const r = rows[i],
        a = rows[i - 1],
        b = rows[i + 1];
      if (!r || r.hasHold || r.width > 2) continue;
      const t = r.timeMs;
      const marked = raw.get(t);
      const q = source.get(t);
      if (!q) continue;
      const level = salience(r, q);
      const offer = (next: Strike[], merit: number) => {
        count++;
        const win = (cost - markers(next)) * merit;
        if (win > best && (passNo === 0 || validate(next))) {
          best = win;
          bestLine = next;
        }
      };
      const direct = (next: Strike, factor: number, hasMove: boolean) => {
        rows[i] = next;
        const diff = trace.delta(i, i) + loops.delta(i, i);
        if (
          diff < -1 &&
          -diff * factor > best &&
          (!hasMove || noCrowding(rows, i, rule, false)) &&
          (passNo === 0 || validate(rows))
        ) {
          best = -diff * factor;
          bestLine = rows.slice();
        }
        rows[i] = r;
      };
      if (marked?.width === 2 && !must.has(t)) {
        if (r.width === 2 && !lock.has(t)) {
          direct(solo(rows, i, r, source, rule, 0), 2 * Math.min(2, 4 / Math.max(1, level)), false);
        } else if (r.width === 1 && hits < ceiling) {
          const gap = Math.min(
            ...rows
              .slice(Math.max(0, i - 8), i + 9)
              .filter((prev) => prev.width >= 2)
              .map((other) => getDistance(other.timeMs, t)),
          );
          const space = {
            easy: 1550,
            normal: 1550,
            hard: 790,
            expert: 560,
          }[d];
          const terms = Math.min(1, level / 5);
          const mass = clamp(1 - (ratio - soft) * 11, 0.22, 1);
          const neighborPenalty = gap >= space * 0.68 ? 0.42 : 0.155;
          const weight =
            terms * mass * (gap >= space ? 1 : neighborPenalty) * (1 + 0.18 * (passNo % 6));
          direct(changeKeys(r, marked.grip, rule.k), weight, true);
        }
      }
      if (!a || !b || !editable(rows, i) || r.isFixedPhrase || lock.has(t)) continue;
      const diff = b.timeMs - a.timeMs;
      if (r.width === 1 && q.sustained.length && r.grip.center * 2 !== k - 1) {
        const tail = Math.min(
          ...[
            Math.max(...q.sustained.map((v) => release(v.voice, t, v.end))),
            b.timeMs - (simple ? rule.release : 128),
            t + Math.floor(q.beat * 2.5),
          ],
        );
        const end = Math.floor(
          Math.min(
            tail,
            ...rows
              .slice(i + 1, i + 10)
              .filter((p) => (p.grip.mask & r.grip.mask) !== 0)
              .map((p) => p.timeMs - Math.max(260, rule.key)),
          ),
        );
        if (end - t >= Math.max(q.minimum, 300)) {
          const note = {
            type: 'hold' as const,
            timeMs: t,
            lane: r.grip.center,
            endTimeMs: end,
          };
          const v = changeKeys(
            {
              ...r,
              hasHold: true,
              fixed: [note],
              isFixedPhrase: true,
            },
            r.grip,
            k,
          );
          direct(v, 1.65, false);
        }
      }
      if (count >= 11 && best > 0) continue;
      if (r.width === 1 && diff >= rule.min * 2 + 55) {
        const pool = events
          .filter(
            (e) =>
              isInRange(e.t, a.timeMs + rule.min, b.timeMs - rule.min) &&
              !starts.has(e.t) &&
              getDistance(e.t, t) >= Math.max(75, rule.min * 0.45) &&
              !rule.holds.some((h) => h.timeMs < e.t && h.endTimeMs + rule.release > e.t),
          )
          .sort((u, v) => v.salience - u.salience);
        for (const event of pool.slice(0, 3)) {
          const hit = choices(rows, i, event.sound, 1, rule, false);
          if (!hit) continue;
          const next = rows.slice();
          next[i] = hit;
          offer(measureGaps(next), clamp(0.97 + (event.salience - q.salience) * 0.16, 0.35, 1.4));
        }
      }
      if (
        r.width === 1 &&
        rows.length > guide.length * 0.928 &&
        diff < Math.max(simple ? 1560 : 680, q.beat * 1.75) &&
        hits * guide.length <= oldPairs * (rows.length - 1)
      ) {
        offer(
          measureGaps([...rows.slice(0, i), ...rows.slice(i + 1)]),
          Math.max(0.31, 1.21 - level * 0.17),
        );
      }
      if (best && count > 22 + passNo * 3) break;
    }
    if (!bestLine) break;
    rows = bestLine;
    if (bestLine.some((r) => r.hasHold)) {
      rule.holds = rows.flatMap((r) => r.fixed.filter((x) => x.type === 'hold'));
    }
  }
  return rows;
}

export function cadenceEdits(
  rows: Strike[],
  options: Options,
  source: Map<number, Cue>,
  guide: readonly Strike[],
  must: Set<number>,
  valid: (trial: readonly Strike[]) => boolean,
  high: number,
) {
  const { rule, library, prefix } = options;
  const original = new Map(guide.map((r) => [r.timeMs, r]));
  const ceiling = guide.filter((x) => x.width === 2).length;
  const minTap = Math.max(rule.min, 100);
  const openings = Array.from(source.values()).filter(
    (q) =>
      q.parts.some((a) => a.audibilityDb >= -18 && a.confidence >= 0.45) &&
      q.sound.alignment > 0.22 &&
      q.sound.power > 0.34 &&
      !original.has(q.t),
  );
  const pressure = (trial: Strike[]) => {
    const pairs = trial.filter((x) => x.width === 2);
    let start = 0;
    let price = 0;
    for (let i = 0; i < pairs.length; i++) {
      const t = requireDefined(pairs[i], 'Missing playable row').timeMs;
      while (t - (pairs[start]?.timeMs ?? t) >= 4000) start++;
      price += Math.max(0, i - start + 1 - high) ** 2;
    }
    return price;
  };
  const value = (v: Strike[]) =>
    readPatterns(library, prefix, 'rhythm', v).cost + shortLoops(v, 'width').cost;
  for (let pass = 0; pass < guide.length / 5; pass++) {
    const pulse = readPatterns(library, prefix, 'rhythm', rows),
      loop = shortLoops(rows, 'width');
    const excess = pulse.cost + loop.cost;
    const crowded = pressure(rows);
    if (!excess && !crowded) break;
    const weights = rows.map(() => 0);
    if (pulse.cost) pulse.focus(weights);
    if (loop.cost) loop.focus(weights);
    if (crowded) {
      let lo = 0,
        n = 0;
      for (const [i, r] of rows.entries()) {
        if (r.width === 2) n++;
        while (r.timeMs - (rows[lo]?.timeMs ?? r.timeMs) >= 4000) {
          if (rows[lo]?.width === 2) n--;
          lo++;
        }
        if (n > high && r.width === 2)
          for (let j = lo; j <= i; j++) weights[j] = (weights[j] ?? 0) + 1;
      }
    }
    const order = weights
      .map((v, i) => ({
        v,
        i,
      }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v);
    let best = 0;
    let chosen: Strike[] | undefined;
    const keys = rows.filter((x) => x.width === 2).length;
    let probes = 0;
    const tryChange = (v: Strike[], worth: number) => {
      probes++;
      const delta = excess - value(v);
      if (delta < 0) return;
      const load = pressure(v);
      const bonus = (crowded - load) / Math.max(crowded + 1, 2);
      if (!delta && bonus <= 0) return;
      const score = delta * worth + bonus * 2;
      if (score > best && valid(v)) {
        chosen = v;
        best = score;
      }
    };
    for (const { i } of order) {
      const r = requireDefined(rows[i], 'Missing playable row'),
        p = rows[i - 1],
        q = rows[i + 1];
      if (!p || !q || r.hasHold || r.width > 2 || must.has(r.timeMs)) continue;
      const base = original.get(r.timeMs);
      const x = source.get(r.timeMs);
      if (!x || rule.holds.some((h) => h.timeMs < r.timeMs && r.timeMs < h.endTimeMs)) continue;
      const level = salience(r, x);
      if (r.width === 2 && base) {
        for (const g of rule.shapes[1] ?? []) {
          if (!(g.mask & r.grip.mask) || g.left > r.grip.left || g.right > r.grip.right) continue;
          const v = rows.slice();
          v[i] = changeKeys(r, g, rule.k);
          tryChange(v, 2.25 - level * 0.16);
        }
      }
      if (
        excess &&
        r.width === 1 &&
        base?.width === 2 &&
        keys < ceiling - 1 &&
        (keys + 1) * guide.length <= ceiling * rows.length
      ) {
        const v = rows.slice();
        v[i] = changeKeys(r, base.grip, rule.k);
        if (noCrowding(v, i, rule, false)) tryChange(v, level * 0.09);
      }
      const span = q.timeMs - p.timeMs;
      if (
        span < Math.max(rule.simple ? 1650 : 670, x.beat * 1.9) &&
        rows.length > guide.length * 0.87 &&
        keys * guide.length <= ceiling * (rows.length - 1)
      ) {
        const v = measureGaps([...rows.slice(0, i), ...rows.slice(i + 1)]);
        tryChange(v, Math.max(0.3, 1.2 - level * 0.14));
      }
      if (span > minTap * 2 + 40) {
        for (const item of openings) {
          if (
            !isInRange(item.t, p.timeMs + rule.min, q.timeMs - rule.min) ||
            getDistance(item.t, r.timeMs) < Math.max(rule.min * 0.4, 60)
          )
            continue;
          if (rule.holds.some((h) => h.timeMs < item.t && h.endTimeMs + rule.release > item.t))
            continue;
          const hit = choices(rows, i, item.sound, 1, rule, false);
          if (!hit) continue;
          const v = rows.slice();
          v[i] = hit;
          tryChange(measureGaps(v), Math.max(0.38, 1 + (item.salience - x.salience) * 0.2));
        }
      }
      if (best && probes > 28) break;
    }
    if (!chosen) break;
    rows = chosen;
  }
  return rows;
}

export function cadenceRepair(
  table: Strike[],
  guide: readonly Strike[],
  options: Options,
  source: Map<number, Cue>,
  valid: (v: readonly Strike[]) => boolean,
) {
  const { rule } = options;
  let rows = table;
  const originals = new Map(guide.map((r) => [r.timeMs, r]));
  const ceiling = guide.filter((r) => r.width === 2).length;
  const free = Array.from(source.values()).filter(
    (q) =>
      !originals.has(q.t) &&
      q.sound.alignment > 0.34 &&
      q.parts.some((v) => v.confidence >= 0.48 && v.audibilityDb >= -17),
  );
  const cost = (v: Strike[]) => penalties(v, options).reduce((s, x) => s + x.cost, 0);
  for (let round = 0; round < 9; round++) {
    const markers = penalties(rows, options);
    const old = markers.reduce((s, x) => s + x.cost, 0);
    if (!old) break;
    const weight = rows.map(() => 0);
    for (const q of markers) if (q.cost) q.focus(weight);
    const order = weight
      .map((w, i) => ({
        i,
        w,
      }))
      .filter((x) => x.w > 0)
      .sort((a, b) => b.w - a.w);
    let best = old,
      fee = Infinity,
      chosen: Strike[] | undefined;
    let tested = 0;
    const pairs = rows.filter((r) => r.width === 2).length;
    function offer(next: Strike[], penalty: number) {
      tested++;
      const v = measureGaps(next);
      const score = cost(v);
      if (score >= old || score > best || (score === best && penalty >= fee) || !valid(v)) return;
      best = score;
      fee = penalty;
      chosen = v;
    }
    for (const { i } of order) {
      const prev = rows[i - 1],
        r = rows[i],
        next = rows[i + 1];
      if (!prev || !r || !next || r.hasHold || r.width > 2) continue;
      const t = r.timeMs;
      if (rule.holds.some((h) => h.timeMs < t && h.endTimeMs > t)) continue;
      const q = source.get(t);
      const level = salience(r, q);
      if (
        r.width === 1 &&
        pairs * guide.length <= ceiling * (rows.length - 1) &&
        next.timeMs - prev.timeMs < Math.max(rule.simple ? 1800 : 900, 2.65 * (q?.beat ?? 500)) &&
        rows.length > guide.length * 0.866
      ) {
        offer([...rows.slice(0, i), ...rows.slice(i + 1)], level);
      }
      if (r.width === 1 && next.timeMs - prev.timeMs > rule.min * 2) {
        for (const candidate of free) {
          const at = candidate.t;
          if (
            at <= prev.timeMs + rule.min ||
            at >= next.timeMs - rule.min ||
            getDistance(t, at) < rule.min * 0.54
          )
            continue;
          if (rule.holds.some((h) => h.timeMs < at && h.endTimeMs + rule.release > at)) continue;
          if (candidate.salience < (q?.salience ?? 0) - 1.9) continue;
          const n = choices(rows, i, candidate.sound, 1, rule, false);
          if (!n) continue;
          const v = rows.slice();
          v[i] = n;
          offer(v, Math.max(0, 1.1 + level - salience(n, candidate)));
          if (!best) break;
        }
      }
      if (rule.simple && next.timeMs - t >= rule.min * 2 && rows.length < guide.length * 1.02) {
        for (const c of free) {
          if (
            !isInRange(c.t, t + rule.min, next.timeMs - rule.min) ||
            c.sound.power < 0.75 ||
            c.salience < 2.1
          )
            continue;
          const add = choices(rows, i + 1, c.sound, 1, rule, true);
          if (add) offer([...rows.slice(0, i + 1), add, ...rows.slice(i + 1)], 2.15);
          if (!best) break;
        }
      }
      if (!best || (tested >= 45 && best < old)) break;
    }
    if (!chosen) break;
    rows = chosen;
  }
  return rows;
}

export function restartPhrase(
  rows: Strike[],
  options: Options,
  source: Map<number, Cue>,
  pass: number,
  protectedTimes: Set<number>,
) {
  const { rule } = options;
  const spare = Array.from(source.values()).filter((q) =>
    q.parts.some((a) => a.confidence >= 0.47 && a.audibilityDb >= -17),
  );
  const list = rows
    .slice(1, -1)
    .flatMap((r, j) => {
      const i = j + 1;
      if (!editable(rows, i) || r.width > 1 || protectedTimes.has(r.timeMs)) return [];
      const p = rows[i - 1],
        q = rows[i + 1];
      const level = salience(r, source.get(r.timeMs));
      if (!p || !q || p.hasHold || q.hasHold || p.width >= 3 || q.width >= 3) return [];
      return [
        {
          i,
          t: r.timeMs,
          level,
        },
      ];
    })
    .sort((a, b) => a.level - b.level);
  const isLower = rule.simple;
  const chosen: number[] = [];
  const replies = new Set(rows.map((r) => r.timeMs));
  const amount = Math.max(
    2,
    Math.round(rows.length * (isLower ? 0.031 : 0.012) * Math.min(3, pass / 2)),
  );
  for (const { i, t } of list) {
    if (chosen.length >= amount) break;
    if (chosen.some((u) => getDistance(t, u) < (isLower ? 1440 : 820))) continue;
    const a = requireDefined(rows[i - 1], 'Missing playable row'),
      b = requireDefined(rows[i + 1], 'Missing playable row');
    const options = spare.filter(
      (q) =>
        isInRange(q.t, a.timeMs + rule.min, b.timeMs - rule.min) &&
        !replies.has(q.t) &&
        getDistance(q.t, t) >= Math.max(80, rule.min * 0.5) &&
        !rule.holds.some((h) => h.timeMs < q.t && h.endTimeMs + rule.release > q.t),
    );
    options.sort((a, b) => b.salience - a.salience);
    const other = options[(pass - 1) % Math.min(3, options.length)];
    if (!other) continue;
    const hit = choices(rows, i, other.sound, 1, rule, false);
    if (hit) {
      rows[i] = hit;
      chosen.push(t);
    }
  }
  return measureGaps(rows);
}

export function unbrokenRun(rows: readonly Strike[]) {
  let length = 1;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if (!a || !b || a.width !== 1 || b.width !== 1 || a.hasHold || b.hasHold) {
      length = 1;
      continue;
    }
    const gap = b.timeMs - a.timeMs;
    const first = requireDefined(rows[i - length], 'Missing phrase start');
    const average = (a.timeMs - first.timeMs) / Math.max(1, length - 1);
    if (length < 2 || getDistance(average, gap) <= Math.max(18, 0.13 * gap)) length++;
    else length = 2;
    if (length >= 32) return i - length + 1;
  }
  return -1;
}

export function phraseBreath(
  input: Strike[],
  guide: readonly Strike[],
  options: Options,
  source: Map<number, Cue>,
  valid: (v: readonly Strike[]) => boolean,
) {
  const { rule } = options;
  let rows = input;
  for (let start = unbrokenRun(rows); start >= 0; start = unbrokenRun(rows)) {
    const count = rows.filter((q) => q.width === 2).length;
    const allowed = guide.filter((q) => q.width === 2).length;
    const space = rows.slice(start + 2, start + 30).flatMap((r, step) => {
      const i = start + 2 + step;
      if (!editable(rows, i)) return [];
      const q = source.get(r.timeMs);
      const strength =
        salience(r, q) +
        Number(q?.sound.event.isAccent ?? false) +
        Number(q?.sound.touch?.isPeak ?? false);
      return [
        {
          i,
          r,
          strength,
        },
      ];
    });
    const audition = (trial: Strike[]) =>
      valid(trial) && !penalties(trial, options).some((m) => m.cost);
    let next: Strike[] | undefined;
    if (count * guide.length <= allowed * (rows.length - 1)) {
      for (const { i, r } of space.sort((a, b) => a.strength - b.strength)) {
        if (r.sound.event.isAccent || r.sound.touch?.isPeak) continue;
        const trial = measureGaps([...rows.slice(0, i), ...rows.slice(i + 1)]);
        if (!audition(trial)) continue;
        next = trial;
        break;
      }
    }
    if (!next && count < duetCeiling(allowed, rows.length, guide.length)) {
      for (const { i, r } of space.sort((a, b) => b.strength - a.strength)) {
        const original = guide.find((v) => v.timeMs === r.timeMs);
        if (original?.width !== 2 || original.hasHold) continue;
        const trial = rows.slice();
        trial[i] = changeKeys(r, original.grip, rule.k);
        if (!noCrowding(trial, i, rule, false) || !audition(trial)) continue;
        next = trial;
        break;
      }
    }
    if (!next) break;
    rows = next;
  }
  return rows;
}
