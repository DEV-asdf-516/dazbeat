import { motif, sameNoteRun } from './stagePhrases.js';
import { getDistance, isInRange } from '../../../src/range.js';
import type { DifficultyLimits } from './calibration.js';
import type { ChartTimeline } from './beatGrid.js';
import { accents } from './stageContext.js';
import { subdivisions, phrases } from './stageTrills.js';
import type { perform } from './stagePerformance.js';
import { connection } from './stageDialogue.js';
import type { Cue } from './stageListening.js';
import {
  type Library,
  type Strike,
  changeKeys,
  shortLoops,
  tripleReturns,
  readPatterns,
  familiarRuns,
} from './stagePatterns.js';
import { noCrowding, editable, limits, type Options, type Limits } from './stageEdits.js';
import { finishPerformance, fingering } from './stageRevision.js';

export interface VoiceLine {
  readonly times: readonly number[];
  readonly lane: number;
}

export function keepsLine(rows: readonly Strike[], line: VoiceLine) {
  const start = line.times[0] ?? 0;
  const end = line.times.at(-1) ?? 0;
  const moving = new Set<number>();
  let count = 0;
  for (const r of rows) {
    if (!isInRange(r.timeMs, start, end)) continue;
    if (r.grip.lanes.includes(line.lane)) {
      if (r.timeMs !== line.times[count]) return false;
      count++;
    } else r.grip.lanes.forEach((l) => moving.add(l));
  }
  return count === line.times.length && moving.size > 1;
}

export type LimitRelease = (part: string, onset: number, end: number) => number;
function sustainedEnd(q: Cue, limit: LimitRelease) {
  return Math.min(
    Math.max(...q.sustained.map((h) => limit(h.voice, q.t, h.end))),
    q.t + Math.floor(3.5 * q.beat),
  );
}

type Draft = ReturnType<typeof perform>;
type Role = 'lead' | 'vocal' | 'rhythm' | null;

export function hear(q: Cue | undefined): Role {
  if (!q) return null;
  const audible = q.parts.filter((a) => a.confidence >= 0.5 && a.audibilityDb >= -18);
  const hasVocal = audible.some((a) => a.voice === 'vocal' && a.pitchMidi !== null);
  const hasMelody = audible.some((a) => a.voice === 'melody' && a.pitchMidi !== null);
  const hasPulse = audible.some(
    (a) => a.voice === 'kick' || a.voice === 'snare' || a.voice === 'bass' || a.voice === 'tom',
  );
  if (hasPulse) return hasMelody || hasVocal ? null : 'rhythm';
  if (hasVocal === hasMelody) return null;
  return hasVocal ? 'vocal' : 'lead';
}

export function separate(
  rows: Strike[],
  options: Options,
  source: Map<number, Cue>,
  limit: LimitRelease,
  isProjection = false,
) {
  const { rule } = options;
  const { k } = rule;
  const voices = rows.map((r) => (r.width === 1 ? hear(source.get(r.timeMs)) : null));
  const laneCosts = motif(rows, options, 'lanes'),
    handCosts = motif(rows, options, 'hands');
  const counts = Array<number>(k).fill(0);
  rows.forEach((r) => r.grip.lanes.forEach((i) => (counts[i] = (counts[i] ?? 0) + 1)));
  const side = (lane: number) => Math.sign(lane * 2 - k + 1);
  const featured = new Set<number>();
  const response = new Map<number, number>();
  if (!rule.simple) {
    for (const [i, r] of rows.entries()) {
      const n = r.fixed[0];
      if (r.width !== 1 || n?.type !== 'hold' || !side(n.lane)) continue;
      const q = source.get(r.timeMs);
      if (!q) continue;
      const end = sustainedEnd(q, limit);
      for (let j = i + 1; j < rows.length; j++) {
        const a = rows[j];
        if (!a || a.timeMs > end - 70 || a.width > 1 || a.hasHold) break;
        if (a.timeMs >= n.endTimeMs) response.set(j, -side(n.lane));
      }
    }
  }
  let balance = counts.reduce((v, n, i) => v + n * side(i), 0);
  const features = rows.map((r) => source.get(r.timeMs));
  for (const isReversed of [false, true]) {
    for (let num = 0; num < rows.length; num++) {
      const i = isReversed ? rows.length - 1 - num : num;
      const r = rows[i],
        q = features[i];
      if (!r || !q || r.width !== 1 || !editable(rows, i)) continue;
      const a = rows[i - 1],
        b = rows[i + 1];
      const mark = voices[i];
      const old = r.grip.center;
      if ((counts[old] ?? 0) < 4) continue;
      laneCosts.modify(i, -1);
      handCosts.modify(i, -1);
      const label = (x: number) => {
        const h = side(x);
        let sum = 0;
        if (mark) {
          if (isProjection) {
            for (let voiceIndex = -3; voiceIndex <= 0; voiceIndex++) {
              const at = i + voiceIndex;
              if (at < 0 || at + 3 >= rows.length) continue;
              const group = voices.slice(at, at + 4);
              if (
                group.some((v) => !v) ||
                new Set(group).size !== 2 ||
                group.filter((v) => v === mark).length !== 2
              )
                continue;
              const placed = rows.slice(at, at + 4);
              if (placed.some((p, j) => j > 0 && p.timeMs - (placed[j - 1]?.timeMs ?? 0) > 900))
                continue;
              const paired = placed.map((p, j) => (at + j === i ? h : side(p.grip.center)));
              if (
                !paired.includes(0) &&
                paired.every((hand, j) => (group[j] === mark ? hand === h : hand === -h))
              )
                sum += 9;
            }
          }
          for (const direction of [-1, 1]) {
            for (let n = 1; n < 4; n++) {
              const j = i + n * direction;
              const p = rows[j],
                other = voices[j];
              if (!p || !other || getDistance(p.timeMs, r.timeMs) > Math.min(n * 900, 1850)) break;
              const hand = side(p.grip.center);
              const isSwitch = mark !== other;
              if (isSwitch) sum += ((hand * h < 0 ? 8.25 : -3.75) * (isProjection ? 1.6 : 1)) / n;
              if (!isSwitch && n > 1 && voices[i + direction] !== mark)
                sum += ((hand * h > 0 ? 5 : -3) * (isProjection ? 1.75 : 1)) / n;
              if (!isSwitch && n === 1 && voices[i - direction] && voices[i - direction] !== mark)
                sum += Number(hand * h > 0) * (isProjection ? 7.8 : 2.4);
            }
          }
          const target = mark === 'rhythm' ? -1 : 1;
          sum += Number(h === target) * 0.78;
        }
        const projectionWeight = k === 4 && !rule.simple ? 7.6 : 3.2;
        const contour = isProjection ? projectionWeight : 1.75;
        if (a?.width === 1) sum += contour * connection(features[i - 1], q, a.grip.center, x, k);
        if (b?.width === 1) sum += contour * connection(q, features[i + 1], x, b.grip.center, k);
        if (response.has(i)) sum += 6.5 * Number(h === response.get(i));
        const shift = side(x) - side(old);
        sum -=
          (isProjection && Math.abs(balance) > 1 ? 1.85 : 0.45) *
          (Math.abs(balance + shift) - Math.abs(balance));
        const release = (e: Strike | undefined) =>
          Number(
            !!e &&
              e.width === 1 &&
              side(e.grip.center) === h &&
              getDistance(e.timeMs, r.timeMs) < 320,
          );
        sum -= (isProjection ? 4.6 : 1.7) * (release(a) + release(b));
        if (old !== x && isReversed) sum += Number(!featured.has(x)) + Number(!featured.has(old));
        const adjacent = Number(a?.grip.center === x) + Number(b?.grip.center === x);
        sum -= 1.03 * getDistance(x, q.color * (k - 1)) + adjacent * 1.5 + 0.17 * (counts[x] ?? 0);
        return (
          sum +
          Number(isProjection && old === x) * 2.4 -
          0.92 * laneCosts.cost(i) -
          0.82 * handCosts.cost(i) -
          1.22 * sameNoteRun(rows, i)
        );
      };
      let best = label(old) + (isReversed ? 1.1 : 0.75);
      let winner = r;
      for (const g of rule.shapes[1] ?? []) {
        if (
          g.mask === r.grip.mask ||
          (counts[g.center] ?? 0) > (counts[old] ?? 0) + (isProjection ? 11 : 5)
        )
          continue;
        if (
          [a, b].some(
            (e) =>
              e &&
              !!(e.grip.mask & g.mask) &&
              getDistance(r.timeMs, e.timeMs) <
                Math.max(isProjection && !(k === 4 && rule.d === 'hard') ? 292 : 332, rule.key),
          )
        )
          continue;
        const trial = changeKeys(r, g, k);
        rows[i] = trial;
        const score = label(g.center);
        if (score <= best) continue;
        if (noCrowding(rows, i, rule, false)) {
          best = score;
          winner = trial;
        }
      }
      rows[i] = winner;
      balance += side(winner.grip.center) - side(old);
      if (old !== winner.grip.center) {
        featured.add(old);
        featured.add(winner.grip.center);
      }
      laneCosts.modify(i, 1);
      handCosts.modify(i, 1);
      counts[old] = (counts[old] ?? 0) - 1;
      counts[winner.grip.center] = (counts[winner.grip.center] ?? 0) + 1;
    }
  }
}

function sustain(rows: Strike[], rule: Limits, source: Map<number, Cue>, limit: LimitRelease) {
  const { k } = rule;
  for (const [i, r] of rows.entries()) {
    if (!r.hasHold || r.width !== 1) continue;
    const n = r.fixed[0],
      q = source.get(r.timeMs);
    if (!q || n?.type !== 'hold' || n.lane * 2 === k - 1) continue;
    const audible = sustainedEnd(q, limit);
    let end = rule.simple ? sustainedEnd(q, (_voice, _start, until) => until) : audible;
    if (end <= n.endTimeMs + 79) continue;
    const opposite = (l: number) => (2 * n.lane - k + 1) * (2 * l - k + 1) < 0;
    const target = [];
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[j];
      if (!a || a.timeMs >= end + Math.max(260, rule.key)) break;
      if (a.grip.lanes.includes(n.lane)) end = Math.min(end, a.timeMs - Math.max(260, rule.key));
      if (a.timeMs < n.endTimeMs) continue;
      if (rule.simple) {
        end = Math.min(end, a.timeMs - rule.release);
        continue;
      }
      if (a.width > 1 || a.hasHold || !opposite(a.grip.center)) end = Math.min(end, a.timeMs);
      if (a.timeMs > n.endTimeMs + 70 && a.timeMs <= end) target.push(a.timeMs);
    }
    const release = target.at(-1);
    if (release && release <= end && end - release < 130) end = release;
    if (end - n.endTimeMs < 80) continue;
    const at = rule.holds.indexOf(n);
    if (at >= 0)
      rule.holds[at] = {
        ...n,
        endTimeMs: end,
      };
    end = Math.min(end, audible);
    if (end - n.endTimeMs >= 80)
      rows[i] = {
        ...r,
        fixed: [
          {
            ...n,
            endTimeMs: end,
          },
        ],
      };
  }
}
function scales(rows: readonly Strike[], k: number, steps: boolean[], protect: Set<number>) {
  for (let i = 0; i + k <= rows.length; i++) {
    if (!steps[i] || rows[i]?.width !== 1) continue;
    const a = rows[i]?.grip.center;
    if (a !== 0 && a !== k - 1) continue;
    const run = rows.slice(i, i + k);
    if (run.some((r, j) => r.width !== 1 || (j > 0 && !steps[i + j - 1]))) continue;
    const path = run.map((r) => getDistance(a, r.grip.center));
    if (path.every((x, j) => x === j) || (k === 4 && path.join('') === '0213')) {
      for (let j = i; j < i + k; j++) protect.add(j);
    }
  }
}

export function coverRange(
  rows: Strike[],
  draft: Pick<Draft, 'rows' | 'source'>,
  options: Options,
) {
  const { rule } = options;
  const { k } = rule;
  const hasChanged = (lane: number) =>
    rows.some((r, i) => {
      const old = draft.rows[i];
      if (!old) return false;
      const bit = 1 << lane;
      return (
        !!((old.grip.mask ^ r.grip.mask) & bit) ||
        (!!(r.grip.mask & bit) &&
          r.fixed.some(
            (h, j) =>
              h.type === 'hold' &&
              old.fixed[j]?.type === 'hold' &&
              old.fixed[j].endTimeMs !== h.endTimeMs,
          ))
      );
    });
  const owner = (x: number) => Math.sign(2 * x - k + 1);
  for (let lane = 0; lane < k; lane++) {
    if (hasChanged(lane)) continue;
    const candidates = [];
    for (const [i, r] of rows.entries()) {
      if (r.width !== 1 || !editable(rows, i) || draft.rows[i]?.grip.mask !== r.grip.mask) continue;
      const a = rows[i - 1],
        b = rows[i + 1];
      const q = draft.source.get(r.timeMs);
      if (!q || !a || !b) continue;
      for (const g of rule.shapes[1] ?? []) {
        if (g.mask === r.grip.mask || (g.center !== lane && r.grip.center !== lane)) continue;
        const movement = (x: number) =>
          connection(
            a.width === 1 ? draft.source.get(a.timeMs) : undefined,
            q,
            a.grip.center,
            x,
            k,
          ) +
          connection(
            q,
            b.width === 1 ? draft.source.get(b.timeMs) : undefined,
            x,
            b.grip.center,
            k,
          );
        const affinity = (x: number) => movement(x) - getDistance(q.color * (k - 1), x);
        const gain = affinity(g.center) - affinity(r.grip.center);
        if (gain < -3) continue;
        if ([a, b].some((p) => p.grip.mask & g.mask)) continue;
        const trial = changeKeys(r, g, k);
        const cost =
          getDistance(g.center, r.grip.center) * 0.28 -
          gain +
          2 * Number(owner(g.center) !== owner(r.grip.center)) +
          1.2 * Number(!q.sound.touch?.isPeak && !q.isBurst);
        candidates.push({
          i,
          trial,
          r,
          cost,
        });
      }
    }
    for (const { i, trial, r } of candidates.sort((a, b) => a.cost - b.cost)) {
      rows[i] = trial;
      if (noCrowding(rows, i, rule, false) && !repetitionCost(rows, options)) break;
      rows[i] = r;
    }
  }
}

function repetitionCost(rows: Strike[], options: Options) {
  const { library, prefix, rule } = options;
  return (
    shortLoops(rows, 'fingers').cost +
    shortLoops(rows, 'sides').cost +
    tripleReturns(rows, true).cost +
    familiarRuns(rows, rule.simple).cost +
    (['lanes', 'hands', 'triple', 'approach'] as const).reduce(
      (v, n) => v + readPatterns(library, prefix, n, rows).cost,
      0,
    )
  );
}

export function shapeHands(
  draft: Draft,
  calibration: DifficultyLimits,
  timeline: ChartTimeline,
  library: Library,
  pulse: readonly VoiceLine[] | undefined,
  limit: LimitRelease,
) {
  const rule = limits(draft.chart, calibration);
  rule.isFinal = true;
  rule.originalHeads = draft.rows.length;
  rule.duetLimit = draft.rows.filter((r) => r.width === 2).length;
  const prefix = 'ensemble' + String(rule.k) + rule.d;
  const lines = (pulse ?? []).filter((line) => keepsLine(draft.rows, line));
  const options: Options = {
    rule,
    prefix,
    library,
    sounds: [],
    isFixedRhythm: true,
    respectsPulse: (trial) => lines.every((line) => keepsLine(trial, line)),
  };
  const steps = subdivisions(draft.rows, timeline);
  const spans = [
    ...phrases(draft.rows, steps),
    ...accents(draft.rows, steps, subdivisions(draft.rows, timeline, 0.3)),
  ];
  const protect = new Set<number>();
  for (const line of lines) {
    const first = line.times[0] ?? 0;
    const last = line.times.at(-1) ?? 0;
    for (const [i, r] of draft.rows.entries()) if (isInRange(r.timeMs, first, last)) protect.add(i);
  }
  for (let i = 1; i < draft.rows.length; i++) {
    const r = draft.rows[i],
      prev = draft.rows[i - 1];
    if (r && prev && steps[i - 1] && r.grip.mask & prev.grip.mask) {
      protect.add(i);
      protect.add(i - 1);
      if (steps[i] && r.width === 1 && prev.width === 1) protect.add(i + 1);
    }
  }
  scales(draft.rows, rule.k, steps, protect);
  for (const span of spans) {
    const border = span.at < 3 || draft.rows.length - span.end < 3 ? 2 : 0;
    for (let n = span.at - border; n < span.end + border; n++) protect.add(n);
  }
  let rows = draft.rows.map((r, i) =>
    protect.has(i)
      ? {
          ...r,
          isFixedPhrase: true,
        }
      : r,
  );
  if (rows.length >= 24) {
    separate(rows, options, draft.source, limit);
    sustain(rows, rule, draft.source, limit);
    if (rule.simple) rows = fingering(rows, options);
    rows = fingering(rows, options, true);
    if (rule.simple && repetitionCost(rows, options)) {
      rows = rows.map((r, i) => ({
        ...r,
        isFixedPhrase: protect.has(i),
      }));
      rows = fingering(rows, options, true);
    }
  }
  if (repetitionCost(rows, options) && rule.simple) {
    for (let trial = 0; trial < 20; trial++) {
      const alt = rows.slice();
      for (let j = 0; j < alt.length; j++) {
        const r = alt[j];
        if (!r || r.hasHold || r.width !== 1 || r.isFixedPhrase || (j + trial) % 7 !== 0) continue;
        const g = rule.shapes[1]?.[(j + trial + Number(r.sound.event.isAccent)) % rule.k];
        if (!g) continue;
        alt[j] = changeKeys(r, g, rule.k);
        if (!noCrowding(alt, j, rule, false)) alt[j] = r;
      }
      const fixed = fingering(alt, options, true);
      if (repetitionCost(fixed, options) < repetitionCost(rows, options)) rows = fixed;
      if (!repetitionCost(rows, options)) break;
    }
  }
  if (rule.simple && rows.length >= 24) coverRange(rows, draft, options);
  const result = finishPerformance(draft.chart, rows, options, timeline);
  const hasTimingChange = rows.some((r, i) => {
    const old = draft.rows[i];
    return r.timeMs !== old?.timeMs || r.width !== old.width || r.hasHold !== old.hasHold;
  });
  if (hasTimingChange || draft.rows.length !== rows.length)
    result.costs.push(['different heads', 1]);
  const lost = lines.filter((line) => !keepsLine(rows, line)).length;
  if (lost) result.costs.push(['pulse', lost]);
  const centerLeft =
    rule.k === 5
      ? rows
          .filter(
            (r) =>
              r.grip.lanes.includes(2) && r.grip.left > r.grip.lanes.filter((l) => l < 2).length,
          )
          .map((r) => r.timeMs)
      : [];
  return {
    ...result,
    plan: draft.plan,
    source: draft.source,
    centerLeft,
  };
}
