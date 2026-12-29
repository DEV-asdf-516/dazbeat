import { isWithin } from '../../../src/time.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { DifficultyLimits } from './calibration.js';
import type { Chart } from '../../../src/rhythm/types.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { DIFFICULTY_POLICY } from './chartPolicy.js';
import { grips } from './stageFingers.js';
import { onBeat, type Sound } from './stageSound.js';
import { changeKeys, type Library, type Strike, type Fingering } from './stagePatterns.js';
import { HAND_PEAK, PERFORMANCE_LIMITS } from './stageWindow.js';

export function limits(chart: Chart, calibration: DifficultyLimits) {
  const d = chart.difficulty;
  const upper = d === 'hard' || d === 'expert' ? PERFORMANCE_LIMITS[d] : null;
  return {
    k: chart.laneCount,
    d,
    hand: upper?.perHand ?? HAND_PEAK[d],
    key: Math.max(200, DIFFICULTY_POLICY[d].minSameLaneGapMs),
    min: upper?.minimumMs ?? calibration.minGapMs,
    release: Math.max(170, calibration.minReleaseGapMs),
    second: upper?.second ?? 2 * HAND_PEAK[d],
    two: upper?.twoSeconds ?? Math.floor(calibration.maxNotesPerSecond * 2),
    five: upper?.fiveSeconds ?? Infinity,
    shapes: grips(chart.laneCount),
    holds: chart.notes.filter((n) => n.type === 'hold'),
    simple: !upper,
    solos: new Set<number>(),
    isFinal: false,
    duetLimit: Infinity,
    originalHeads: chart.notes.length,
  };
}
export type Limits = ReturnType<typeof limits>;

export function noCrowding(rows: readonly Strike[], at: number, rule: Limits, isMoved: boolean) {
  const r = requireDefined(rows[at], 'Missing new strike');
  const t = r.timeMs;
  const span = isMoved ? 5000 : 1000;
  if (
    rule.holds.some(
      (n) =>
        n.timeMs < t &&
        (t < n.endTimeMs + (rule.simple && isMoved ? rule.release : 0) ||
          ((1 << n.lane) & r.grip.mask && t < n.endTimeMs + Math.max(260, rule.key))),
    )
  )
    return false;
  for (let j = at - 1; j >= 0; j--) {
    const p = requireDefined(rows[j], 'Missing earlier strike');
    if (t - p.timeMs >= rule.key) break;
    if (p.grip.mask & r.grip.mask) return false;
  }
  for (let j = at + 1; j < rows.length; j++) {
    const p = requireDefined(rows[j], 'Missing later strike');
    if (p.timeMs - t >= rule.key) break;
    if (p.grip.mask & r.grip.mask) return false;
  }
  let left = 0,
    right = 0,
    one = 0,
    two = 0,
    five = 0;
  let start = at;
  while (start > 0 && t - (rows[start - 1]?.timeMs ?? 0) < span) start--;
  let p1 = start,
    p2 = start,
    p5 = start;
  for (let i = start; i < rows.length; i++) {
    const q = requireDefined(rows[i], 'Missing nearby strike');
    const end = q.timeMs;
    if (end - t >= span) break;
    left += q.grip.left;
    right += q.grip.right;
    one += q.width;
    two += q.width;
    five += q.width;
    while (end - (rows[p1]?.timeMs ?? end) >= 1000) {
      const old = requireDefined(rows[p1++], 'Missing hand');
      left -= old.grip.left;
      right -= old.grip.right;
      one -= old.width;
    }
    while (end - (rows[p2]?.timeMs ?? end) >= 2000) two -= rows[p2++]?.width ?? 0;
    while (end - (rows[p5]?.timeMs ?? end) >= 5000) five -= rows[p5++]?.width ?? 0;
    if (
      left > rule.hand ||
      right > rule.hand ||
      one > rule.second ||
      two > rule.two ||
      five > rule.five
    )
      return false;
  }
  return true;
}

export function quality(sound: Sound) {
  const x = sound.touch;
  return (
    Math.min(1.6, sound.power) * 0.72 +
    sound.alignment * 0.5 +
    Number(sound.event.isAccent) * 0.42 +
    Number(onBeat(sound.event)) * 0.46 +
    Number(x?.isPeak) * 0.4 +
    Number(x?.isEntrance) * 0.96 +
    Number(
      sound.attacks.some((a) => a.isEntrance || (a.corroboratedBy === 'vocalEnergy' && a.isAccent)),
    ) *
      2.4
  );
}

export function voices(s: Sound) {
  return new Set(
    s.attacks
      .filter(
        (a) =>
          a.voice !== 'mix' &&
          a.confidence >= 0.38 &&
          a.audibilityDb >= -19 &&
          getDistance(a.timeMs, s.timeMs) <= JUDGMENT_WINDOWS.perfectMs,
      )
      .map((a) => a.voice),
  );
}

export function editable(rows: readonly Strike[], i: number) {
  const r = rows[i];
  if (!r || r.hasHold || r.isFixedPhrase) return false;
  for (let j = i - 1; j >= 0; j--) {
    const last = requireDefined(rows[j], 'Missing hold');
    if (last.fixed.some((n) => n.type === 'hold' && n.endTimeMs > r.timeMs)) return false;
    if (!isWithin(last.timeMs, r.timeMs, 3000)) break;
  }
  return true;
}

export function appropriate(g: Fingering, rule: Limits) {
  return !rule.simple || Math.max(g.left, g.right) <= 1;
}

export function roomForDuet(rows: readonly Strike[], rule: Limits) {
  if (rule.duetLimit === Infinity) return true;
  return (
    rows.filter((r) => r.width === 2).length <
    Math.floor(rule.duetLimit * Math.min(1, rows.length / Math.max(1, rule.originalHeads)))
  );
}
export function choices(
  rows: Strike[],
  i: number,
  sound: Sound,
  width: number,
  rule: Limits,
  isInsert: boolean,
) {
  const old = requireDefined(rows[i], 'Missing target');
  const t = sound.timeMs;
  if (width > 1 && (rule.solos.has(t) || (old.width === 1 && !roomForDuet(rows, rule)))) return;
  const before = rows[i - 1];
  const after = rows[isInsert ? i : i + 1];
  if (before && t - before.timeMs < (before.width === 4 ? 230 : rule.min)) return;
  if (after && after.timeMs - t < (after.width === 4 ? 240 : rule.min)) return;
  let best = Infinity;
  let result: Strike | undefined;
  const head = {
    ...old,
    timeMs: t,
    sound,
    hasHold: !isInsert && old.hasHold,
    fixed: isInsert ? [] : old.fixed,
  };
  if (isInsert) rows.splice(i, 0, head);
  for (const g of rule.shapes[width] ?? []) {
    if (!appropriate(g, rule)) continue;
    const aim = sound.touch?.point ?? 0.5;
    const cost =
      getDistance(aim, g.center / (rule.k - 1)) +
      (isInsert ? 0 : Number(!(g.mask & old.grip.mask)) * 0.39) +
      Number(!!before && !!(before.grip.mask & g.mask)) * 0.45 +
      Number(!!after && !!(after.grip.mask & g.mask)) * 0.45;
    if (cost >= best) continue;
    rows[i] = changeKeys(head, g, rule.k);
    if (noCrowding(rows, i, rule, true)) {
      best = cost;
      result = rows[i];
    }
  }
  if (isInsert) rows.splice(i, 1);
  else rows[i] = old;
  return result;
}

export interface Options {
  parts?: ReadonlyMap<number, string | null>;
  isFixedRhythm?: boolean;
  anchoredHolds?: ReadonlySet<number>;
  respectsPulse?: (trial: readonly Strike[]) => boolean;
  rule: Limits;
  prefix: string;
  library: Library;
  sounds: readonly Sound[];
}
