import { isWithin } from '../../../src/time.js';
import { accentLines } from './stageArticulation.js';
import type { ChartTimeline } from './beatGrid.js';
import { varyTrills, subdivisions } from './stageTrills.js';
import { phraseFigures } from './stageFigures.js';
import { thinEnsembles } from './stageClimax.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { Chart, Note } from '../../../src/rhythm/types.js';
import type { StageMusic } from './stageSound.js';
import type { DifficultyLimits } from './calibration.js';
import {
  choices,
  editable,
  quality,
  voices,
  appropriate,
  limits,
  noCrowding,
  type Options,
  type Limits,
} from './stageEdits.js';
import { rhythm, separateAccents, reworkBar } from './stageCadence.js';
import {
  changeKeys,
  familiarRuns,
  tripleReturns,
  shortLoops,
  measureGaps,
  readPatterns,
  type Library,
  type Strike,
  type View,
} from './stagePatterns.js';

function quickReturns(rows: readonly Strike[], at: number, r: Strike, rule: Limits) {
  if (!rule.isFinal || rule.k !== 4 || rule.d !== 'hard') return 0;
  let contacts = 0;
  for (let j = Math.max(0, at - 3); j <= Math.min(rows.length - 1, at + 3); j++) {
    const a = rows[j];
    if (!a || j === at || getDistance(a.timeMs, r.timeMs) > 320) continue;
    contacts += a.grip.lanes.filter((l) => r.grip.lanes.includes(l)).length;
  }
  return contacts;
}

function twoKeys(
  rows: Strike[],
  rule: Limits,
  order: readonly { i: number }[],
  markers: readonly { delta: (a: number, b: number) => number }[],
) {
  for (const { i } of order) {
    const first = requireDefined(rows[i], 'Missing first strike');
    if (!editable(rows, i)) continue;
    for (let j = Math.max(0, i - 5); j <= Math.min(rows.length - 1, i + 5); j++) {
      if (i === j || !editable(rows, j)) continue;
      const last = requireDefined(rows[j], 'Missing second strike');
      for (const a of rule.shapes[first.width] ?? []) {
        if (a.mask === first.grip.mask || !appropriate(a, rule)) continue;
        const x = changeKeys(first, a, rule.k);
        rows[i] = x;
        for (const b of rule.shapes[last.width] ?? []) {
          if (b.mask === last.grip.mask || !appropriate(b, rule)) continue;
          const y = changeKeys(last, b, rule.k);
          rows[j] = y;
          if (!noCrowding(rows, i, rule, false) || !noCrowding(rows, j, rule, false)) continue;
          const price = markers.reduce(
            (sum, m) => sum + m.delta(Math.min(i, j), Math.max(i, j)),
            0,
          );
          if (price < -2) {
            if (
              quickReturns(rows, i, x, rule) > quickReturns(rows, i, first, rule) ||
              quickReturns(rows, j, y, rule) > quickReturns(rows, j, last, rule)
            )
              continue;
            rows[i] = first;
            rows[j] = last;
            return [
              {
                at: i,
                row: x,
              },
              {
                at: j,
                row: y,
              },
            ];
          }
        }
        rows[j] = last;
        rows[i] = first;
      }
    }
  }
  return undefined;
}

const views: View[] = ['lanes', 'hands', 'triple', 'approach'];
function costOfMotion(
  a: Strike | undefined,
  b: Strike | undefined,
  k: number,
  parts: ReadonlyMap<number, string | null>,
) {
  if (!a || !b || a.width !== 1 || b.width !== 1 || !isWithin(a.timeMs, b.timeMs, 900)) return 0;
  const x = parts.get(a.timeMs);
  const y = parts.get(b.timeMs);
  const side = (r: Strike) => Math.sign(2 * r.grip.center - k + 1);
  const route = side(a) * side(b);
  const answer = Number(!!x && !!y && x !== y && route >= 0);
  const quick = Number(route > 0 && isWithin(a.timeMs, b.timeMs, 320));
  return contourError(a, b) * 9 + answer * 12 + quick * 0.55;
}

export function fingering(rows: Strike[], options: Options, isRefining = false) {
  const { prefix, rule, library } = options;
  const counts = Array<number>(rule.k).fill(0);
  const original = rows.slice();
  const countKeys = (r: Strike, step: number) => {
    for (const lane of r.grip.lanes) {
      const old = counts[lane] ?? 0;
      counts[lane] = old + step;
    }
  };
  rows.forEach((r) => countKeys(r, 1));
  let isPreferred = rule.simple && !isRefining;
  for (let pass = 0; pass < rows.length; pass++) {
    const markers = [
      ...views.map((v) => readPatterns(library, prefix, v, rows)),
      ...(isRefining ? [familiarRuns(rows, rule.simple)] : []),
      tripleReturns(rows, rule.isFinal),
      shortLoops(rows, 'sides'),
      shortLoops(rows, 'fingers', isPreferred),
    ];
    const bad = markers.filter((m) => m.cost);
    if (!bad.length) break;
    const weights = rows.map(() => 0);
    bad.forEach((v) => v.focus(weights));
    const order = weights
      .map((v, i) => ({
        v,
        i,
      }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v);
    let best = 0;
    let candidate: { at: number; row: Strike } | undefined;
    let tried = 0;
    for (const { i } of order) {
      const prev = requireDefined(rows[i], 'Missing note');
      if (!editable(rows, i)) continue;
      const source = original[i] ?? prev;
      for (const g of rule.shapes[prev.width] ?? []) {
        if (g.mask === prev.grip.mask || !appropriate(g, rule)) continue;
        if (prev.grip.lanes.some((lane) => (counts[lane] ?? 0) <= 1 && !g.lanes.includes(lane)))
          continue;
        const next = changeKeys(prev, g, rule.k);
        rows[i] = next;
        if (!noCrowding(rows, i, rule, false)) continue;
        let cost = markers.reduce((sum, v) => sum + v.delta(i, i), 0);
        tried++;
        const center = prev.sound.touch?.point ?? 0.5;
        const before = rows[i - 1],
          after = rows[i + 1];
        const strain = (p: Strike | undefined) =>
          p && p.grip.mask & g.mask && getDistance(p.timeMs, prev.timeMs) < 320 ? 1 : 0;
        const imbalance =
          g.lanes.reduce((v, l) => v + (counts[l] ?? 0), 0) -
          prev.grip.lanes.reduce((v, l) => v + (counts[l] ?? 0), 0);
        cost +=
          1.1 * (contourError(before, next) + contourError(next, after)) +
          0.2 * getDistance(g.center / (rule.k - 1), center) +
          0.21 * Number(source.grip.mask !== g.mask) +
          0.34 * (strain(before) + strain(after)) +
          0.52 * (Number(before?.grip.mask === g.mask) + Number(after?.grip.mask === g.mask)) +
          Math.min(0.68, Math.max(0, imbalance) * 0.04);
        const parts = options.parts;
        if (parts) {
          const price = (r: Strike) =>
            costOfMotion(before, r, rule.k, parts) + costOfMotion(r, after, rule.k, parts);
          const extra = quickReturns(rows, i, next, rule) - quickReturns(rows, i, prev, rule);
          const loss = price(next) - price(prev) + 12 * extra;
          if (extra > 0) cost += 1.85 * extra;
          if (loss > 0 && cost < -1.01) cost = -1.01 + (cost + 1.01) / (1 + loss * 1.8);
          else if (loss < 0 && cost < -2) cost *= 1.5;
        }
        if (cost < best - 0.001) {
          candidate = {
            at: i,
            row: next,
          };
          best = cost;
        }
      }
      rows[i] = prev;
      if (best < -2 && tried >= 45) break;
    }
    if (!candidate || best > -1) {
      const pair = twoKeys(rows, rule, order, markers);
      if (!pair) {
        if (!isPreferred) break;
        isPreferred = false;
        continue;
      }
      for (const { at, row } of pair) {
        countKeys(requireDefined(rows[at], 'Missing second strike'), -1);
        countKeys(row, 1);
        rows[at] = row;
      }
      continue;
    }
    const previous = requireDefined(rows[candidate.at], 'Missing strike');
    countKeys(previous, -1);
    countKeys(candidate.row, 1);
    rows[candidate.at] = candidate.row;
  }
  return rows;
}

export function breakClosure(rows: Strike[], options: Options, isRefining = false) {
  const { prefix, library, rule } = options;
  const examine = (candidate: Strike[]) => [
    ...views.map((v) => readPatterns(library, prefix, v, candidate)),
    tripleReturns(candidate, rule.isFinal),
    ...(isRefining ? [familiarRuns(candidate, rule.simple)] : []),
    shortLoops(candidate, 'sides'),
    shortLoops(candidate, 'fingers'),
    shortLoops(candidate, 'width'),
    readPatterns(library, prefix, 'rhythm', candidate),
  ];
  for (let n = 0; n < 24; n++) {
    const metrics = examine(rows);
    let best = metrics.reduce((sum, m) => sum + m.cost, 0);
    if (!best) break;
    const weights = rows.map(() => 0);
    metrics.filter((m) => m.cost).forEach((m) => m.focus(weights));
    let result: Strike[] | undefined;
    const triples = rows.filter((r) => r.width === 3).length;
    for (const [i, r] of rows.entries()) {
      if (!weights[i] || !editable(rows, i) || r.width > 3) continue;
      if (r.width === 3 && triples <= 1) continue;
      if (r.width === 1 && (voices(r.sound).size < 2 || quality(r.sound) < 1.2)) continue;
      const width = r.width === 1 ? 2 : r.width - 1;
      const alt = choices(rows, i, r.sound, width, rule, false);
      if (!alt) continue;
      const next = rows.slice();
      next[i] = alt;
      const cost =
        examine(next).reduce((sum, m) => sum + m.cost, 0) +
        (r.width === 1 ? 0.6 : Math.min(2.7, 0.31 * quality(r.sound) + Number(r.width === 3)));
      if (cost < best) {
        best = cost;
        result = next;
      }
    }
    if (!result) {
      for (const [i, r] of rows.entries()) {
        if (!weights[i] || !editable(rows, i) || r.width !== 1 || quality(r.sound) > 4.2) continue;
        const before = rows[i - 1],
          after = rows[i + 1];
        if (!before || !after || !isWithin(before.timeMs, after.timeMs, 950)) continue;
        const next = fingering(measureGaps(rows.filter((_, j) => i !== j)), options);
        const cost = examine(next).reduce((sum, m) => sum + m.cost, 0);
        if (cost < best) {
          result = next;
          best = cost;
          if (!cost) break;
        }
      }
    }
    if (!result) break;
    rows = fingering(result, options);
  }
  return rows;
}

function contourError(first: Strike | undefined, last: Strike | undefined) {
  if (
    !first ||
    !last ||
    first.width !== 1 ||
    last.width !== 1 ||
    !isWithin(first.timeMs, last.timeMs, 1000)
  )
    return 0;
  for (const voice of ['vocal', 'melody', 'bass']) {
    const pitch = (row: Strike) =>
      row.sound.attacks.find(
        (a) =>
          a.voice === voice &&
          a.pitchMidi !== null &&
          a.confidence >= 0.46 &&
          a.audibilityDb >= -19,
      )?.pitchMidi;
    const a = pitch(first),
      b = pitch(last);
    if (
      a === undefined ||
      b === undefined ||
      a === null ||
      b === null ||
      a === b ||
      getDistance(a, b) > 12
    )
      continue;
    return Number((b - a) * (last.grip.center - first.grip.center) <= 0);
  }
  const x = first.sound.touch,
    y = last.sound.touch;
  if (x?.line && y?.line && x.line !== y.line) {
    const direction = x.line === 'voice' ? -1 : 1;
    const isSwap = first.grip.left !== last.grip.left;
    return (
      Number(!isSwap) * 0.53 +
      Number((last.grip.center - first.grip.center) * direction <= 0) * 0.38
    );
  }
  return 0;
}

function phraseFinish(rows: Strike[], options: Options) {
  const { library, prefix, rule } = options;
  const constraints = () => [
    readPatterns(library, prefix, 'lanes', rows),
    readPatterns(library, prefix, 'hands', rows),
    shortLoops(rows, 'fingers'),
    shortLoops(rows, 'sides'),
  ];
  let checks = constraints();
  if (checks.some((x) => x.cost)) return;
  const balance = Array<number>(rule.k).fill(0);
  for (const r of rows)
    for (const x of r.grip.lanes) {
      const n = balance[x] ?? 0;
      balance[x] = n + 1;
    }
  const monotony = (i: number) => {
    if (!rule.simple) return 0;
    let cost = 0;
    for (let j = Math.max(i, 2); j <= Math.min(i + 3, rows.length - 1); j++) {
      const a = rows[j]?.grip.mask,
        b = rows[j - 1]?.grip.mask;
      if (a === rows[j - 2]?.grip.mask) {
        if (a === b) cost += 3;
        else if (b === rows[j - 3]?.grip.mask) cost += 1.8;
      }
    }
    return cost;
  };
  for (const [i, r] of rows.entries()) {
    if (r.width !== 1 || r.hasHold || (balance[r.grip.center] ?? 0) < 3) continue;
    const first = rows[i - 1],
      last = rows[i + 1];
    if (!rule.simple) {
      if (!editable(rows, i) || !first || !last) continue;
      if (rows.slice(Math.max(0, i - 3), i + 4).some((q) => q.width >= 3 || q.hasHold)) continue;
      if (Math.min(r.timeMs - first.timeMs, last.timeMs - r.timeMs) < 155) continue;
      if (
        (first.grip.mask | last.grip.mask) & r.grip.mask &&
        getDistance(first.timeMs, last.timeMs) < 670
      )
        continue;
      const section = rows.slice(Math.max(0, i - 4), i + 5);
      if (
        section.some(
          (q, j) =>
            j >= 3 &&
            [1, -1].some((step) =>
              [1, 2, 3].every(
                (z) =>
                  q.width === 1 &&
                  section[j - z]?.width === 1 &&
                  q.grip.center - (section[j - z]?.grip.center ?? 0) === z * step,
              ),
            ),
        )
      )
        continue;
      if (
        section.some(
          (x, j) =>
            j >= 3 &&
            x.grip.mask === section[j - 2]?.grip.mask &&
            section[j - 1]?.grip.mask === section[j - 3]?.grip.mask,
        )
      )
        continue;
      if (section.filter((x) => x.width > 1).length >= 4) continue;
    }
    const miss = (q: Strike) => contourError(first, q) + contourError(q, last);
    let best = miss(r) * 2.4 + monotony(i);
    if (!best) continue;
    let choice = r;
    for (const g of rule.shapes[1] ?? []) {
      if (g.mask === r.grip.mask || (balance[g.center] ?? 0) > (balance[r.grip.center] ?? 0) + 3)
        continue;
      if (
        !rule.simple &&
        [first, last].some(
          (q) => q && q.grip.mask & g.mask && getDistance(q.timeMs, r.timeMs) < 310,
        )
      )
        continue;
      const changed = changeKeys(r, g, rule.k);
      rows[i] = changed;
      const effort =
        miss(changed) * 2.4 +
        monotony(i) +
        0.18 * getDistance(g.center / (rule.k - 1), r.sound.touch?.point ?? 0.5);
      if (effort >= best || !noCrowding(rows, i, rule, false)) continue;
      if (checks.some((check) => check.delta(i, i) > 1.05)) continue;
      best = effort;
      choice = changed;
    }
    rows[i] = choice;
    if (choice === r) continue;
    const fresh = constraints();
    if (fresh.some((x) => x.cost)) {
      rows[i] = r;
      continue;
    }
    balance[r.grip.center] = (balance[r.grip.center] ?? 0) - 1;
    balance[choice.grip.center] = (balance[choice.grip.center] ?? 0) + 1;
    checks = fresh;
  }
}

function openCycles(rows: Strike[], options: Options) {
  const { rule, library, prefix } = options;
  const trace = () => [
    ...views.map((v) => readPatterns(library, prefix, v, rows)),
    tripleReturns(rows, rule.isFinal),
  ];
  let limits = trace();
  if (limits.some((m) => m.cost)) return;
  const counts = Array<number>(rule.k).fill(0);
  for (const r of rows)
    for (const x of r.grip.lanes) {
      const n = counts[x] ?? 0;
      counts[x] = n + 1;
    }
  for (let pass = 0; pass < Math.ceil(rows.length / 20); pass++) {
    const fingers = shortLoops(rows, 'fingers');
    const sides = shortLoops(rows, 'sides');
    const weights = rows.map(() => 0);
    if (fingers.hits > 0) fingers.focus(weights);
    if (sides.hits > rows.length * 0.015) sides.focus(weights);
    if (!weights.some(Boolean)) break;
    let best = 0;
    let winner: Strike | undefined;
    let index = -1;
    for (const [i, r] of rows.entries()) {
      if (!weights[i] || r.width > 2 || !editable(rows, i)) continue;
      const left = rows[i - 1],
        right = rows[i + 1];
      const misses = (n: Strike) => contourError(left, n) + contourError(n, right);
      const errors = misses(r);
      const pressure = (n: Strike) => n.grip.lanes.reduce((sum, l) => sum + (counts[l] ?? 0), 0);
      for (const g of rule.shapes[r.width] ?? []) {
        if (g.mask === r.grip.mask || !appropriate(g, rule)) continue;
        if (r.grip.lanes.some((x) => (counts[x] ?? 0) < 3 && !g.lanes.includes(x))) continue;
        const next = changeKeys(r, g, rule.k);
        rows[i] = next;
        const gain = -fingers.delta(i, i) * 2 - sides.delta(i, i);
        if (gain <= 0 || !noCrowding(rows, i, rule, false)) continue;
        const tooClose = (q: Strike | undefined) =>
          q && getDistance(q.timeMs, r.timeMs) < 245 && !!(q.grip.mask & g.mask);
        if (tooClose(left) || tooClose(right)) continue;
        const cost =
          0.042 * Math.max(0, pressure(next) - pressure(r)) +
          0.68 * (misses(next) - errors) +
          0.2 * getDistance(g.center / (rule.k - 1), r.sound.touch?.point ?? 0.5);
        if (gain - cost <= best || limits.some((m) => m.delta(i, i) > 1.13)) continue;
        best = gain - cost;
        winner = next;
        index = i;
      }
      rows[i] = r;
    }
    if (!winner) break;
    const old = requireDefined(rows[index], 'Missing loop');
    rows[index] = winner;
    const updated = trace();
    if (
      updated.some((m) => m.cost) ||
      shortLoops(rows, 'fingers').cost ||
      shortLoops(rows, 'sides').cost
    ) {
      rows[index] = old;
      break;
    }
    const adjust = (lane: number, step: number) => {
      const n = counts[lane] ?? 0;
      counts[lane] = n + step;
    };
    old.grip.lanes.forEach((l) => adjust(l, -1));
    winner.grip.lanes.forEach((l) => adjust(l, 1));
    limits = updated;
  }
}

export function retrySimple(rows: Strike[], start: Strike[], options: Options, isRefining = false) {
  const { library, prefix } = options;
  const cost = (trial: Strike[]) =>
    (isRefining ? familiarRuns(trial, true).cost : 0) +
    (['rhythm', 'lanes', 'hands'] as const).reduce(
      (v, view) => v + readPatterns(library, prefix, view, trial).cost,
      0,
    ) +
    shortLoops(trial, 'fingers').cost +
    shortLoops(trial, 'sides').cost;
  let best = cost(rows);
  if (!best) return rows;
  for (let pass = 1; pass <= 24; pass++) {
    let alternate = rhythm(start.slice(), options, pass);
    if (readPatterns(library, prefix, 'rhythm', alternate).cost) {
      if (pass <= 6) alternate = reworkBar(alternate, options);
      else continue;
    }
    if (pass >= 4) {
      const rule = options.rule;
      for (let i = 1; i < alternate.length; i++) {
        const r = alternate[i];
        if (!r || r.hasHold || (i + pass) % (3 + Math.floor(pass / 6)) !== 0) continue;
        const shapes = rule.shapes[1] ?? [];
        const place = Math.round(
          (r.sound.touch?.register ?? r.sound.touch?.point ?? 0.5) * (rule.k - 1),
        );
        const g = shapes[(pass + place + Number(r.sound.event.isAccent)) % shapes.length];
        if (!g) continue;
        alternate[i] = changeKeys(r, g, rule.k);
        if (!noCrowding(alternate, i, rule, false)) alternate[i] = r;
      }
    }
    const revised = fingering(alternate.slice(), options, isRefining);
    const effort = cost(revised);
    if (effort < best) {
      best = effort;
      rows = revised;
    }
    if (!effort) break;
  }
  return rows;
}

export function reviseStage(
  chart: Chart,
  music: StageMusic,
  library: Library,
  assigned: ReadonlyMap<number, number>,
  swing: ReadonlySet<number>,
  calibration: DifficultyLimits,
  timeline: ChartTimeline,
) {
  const rule = limits(chart, calibration);
  const sounds = music.scenes.flatMap((s) => s.sounds);
  const byTime = new Map(sounds.map((s) => [s.timeMs, s]));
  const grouped = new Map<number, Note[]>();
  for (const n of chart.notes) {
    const list = grouped.get(n.timeMs) ?? [];
    list.push(n);
    grouped.set(n.timeMs, list);
  }
  const initial: Strike[] = [];
  for (const [timeMs, notes] of grouped) {
    const sound = requireDefined(byTime.get(timeMs), 'Missing attack', timeMs);
    const width = notes.length;
    const mask = notes.reduce((bits, n) => bits | (1 << n.lane), 0);
    const hasHold = notes.some((n) => n.type === 'hold');
    const possible = (rule.shapes[width] ?? []).filter(
      (g) => g.mask === mask && appropriate(g, rule),
    );
    const left = assigned.get(timeMs);
    const grip = requireDefined(
      possible.find((g) => g.left === left) ?? possible[0],
      'Missing hand assignment',
      timeMs,
    );
    initial.push(
      changeKeys(
        {
          timeMs,
          sound,
          isFixedPhrase: swing.has(timeMs),
          width,
          hasHold,
          grip,
          fixed: hasHold ? notes : [],
          mirror: 0,
          hands: 0,
          reverse: 0,
          gap: 0,
        },
        grip,
        rule.k,
      ),
    );
  }
  const prefix = String(rule.k) + rule.d;
  const options = {
    rule,
    prefix,
    library,
    sounds,
  };
  if (!rule.simple) thinEnsembles(initial, rule);
  if (!rule.simple && initial.length >= 24) phraseFigures(initial, rule);
  let rows = measureGaps(initial);
  if (rows.length >= 24) {
    const start = rows.slice();
    const price = (rs: Strike[]) => readPatterns(library, prefix, 'rhythm', rs).cost;
    rows = rhythm(start, options, 0);
    if (rule.simple && price(rows))
      for (const mode of [1, 2]) {
        const alt = rhythm(start, options, mode);
        if (price(alt) < price(rows)) rows = alt;
        if (!price(rows)) break;
      }
    if (price(rows)) rows = reworkBar(rows, options);
    separateAccents(rows, options);
    if (!rule.simple) accentLines(rows, rule, subdivisions(rows, timeline));
    rows = fingering(rows, options);
    if (rule.d !== 'easy') rows = breakClosure(rows, options);
    else rows = retrySimple(rows, start, options);
    phraseFinish(rows, options);
    if (rule.simple) openCycles(rows, options);
    if (familiarRuns(rows, rule.simple).cost) {
      const trial = fingering(rows.slice(), options, true);
      const isClear =
        views.every((v) => !readPatterns(library, prefix, v, trial).cost) &&
        !shortLoops(trial, 'fingers').cost &&
        !shortLoops(trial, 'sides').cost &&
        !tripleReturns(trial, rule.isFinal).cost;
      if (isClear) rows = trial;
      if (!rule.simple && familiarRuns(rows, false).cost) rows = breakClosure(rows, options, true);
      if (rule.d === 'easy' && familiarRuns(rows, true).cost) {
        const alt = retrySimple(rows, start, options, true);
        if (
          !familiarRuns(alt, true).cost &&
          !(['hands', 'rhythm', 'lanes'] as const).some(
            (v) => readPatterns(library, prefix, v, alt).cost,
          ) &&
          !shortLoops(alt, 'sides').cost &&
          !shortLoops(alt, 'fingers').cost
        )
          rows = alt;
      }
    }
  }
  return finishPerformance(chart, rows, options, timeline);
}
export function finishPerformance(
  chart: Chart,
  rows: Strike[],
  options: Options,
  timeline: ChartTimeline,
) {
  const { library, prefix, rule } = options;
  const costs = [];
  if (!rule.simple || rule.isFinal) {
    const repeated = varyTrills(
      rows,
      timeline,
      options,
      rule.isFinal ? (trial) => fingering(trial, options, true) : undefined,
    );
    if (repeated) costs.push(['repeatedGesture', repeated]);
  }
  const familiar = familiarRuns(rows, rule.simple);
  if (familiar.cost) costs.push(['quartet', familiar.cost]);
  const returns = tripleReturns(rows, rule.isFinal);
  for (const loop of ['sides', 'fingers', 'width'] as const) {
    const metric = shortLoops(rows, loop);
    if (metric.cost) costs.push([loop, metric.cost]);
  }
  if (returns.cost) costs.push(['returns', returns.cost]);
  for (const v of [...views, 'rhythm'] as const) {
    const metric = readPatterns(library, prefix, v, rows);
    metric.commit();
    if (metric.cost) costs.push([v, metric.cost]);
  }
  const revised: Chart = {
    ...chart,
    notes: rows.flatMap((r): readonly Note[] =>
      r.hasHold
        ? r.fixed
        : r.grip.lanes.map((lane) => ({
            timeMs: r.timeMs,
            type: 'tap',
            lane,
          })),
    ),
  };
  return {
    chart: revised,
    rows,
    costs,
  };
}
