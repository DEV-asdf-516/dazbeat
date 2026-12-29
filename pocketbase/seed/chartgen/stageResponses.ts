import { playIntervals } from './stageIntervals.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import { countAtOrBefore } from './beatGrid.js';
import { noCrowding, type Limits } from './stageEdits.js';
import type { Anchor } from './stageStemWindows.js';
import { changeKeys, familiarRuns, measureGaps, shortLoops, type Strike } from './stagePatterns.js';

type AnchorMap = ReadonlyMap<number, Anchor>;
interface Move {
  readonly kind: 'harmony' | 'duet' | 'line' | 'reply' | 'split' | 'pickup';
  readonly sourceMs: number;
  readonly targetMs: number;
  readonly lane: number;
}

function burden(rows: readonly Strike[], k: number) {
  const lanes = Array<number>(k).fill(-Infinity);
  const hands = [-Infinity, -Infinity];
  const dyads: number[] = [];
  let repeats = 0,
    quick = 0,
    pairs = 0,
    peak = 0,
    start = 0,
    hasPreviousPair = false;
  for (const r of rows) {
    const t = r.timeMs;
    for (const l of r.grip.lanes) {
      if (t - (lanes[l] ?? 0) <= 320) repeats++;
      lanes[l] = t;
    }
    for (const [side, n] of [r.grip.left, r.grip.right].entries()) {
      if (!n) continue;
      if (t - (hands[side] ?? 0) <= 320) quick++;
      hands[side] = t;
    }
    if (r.width !== 2) continue;
    const isClose = t - (dyads.at(-1) ?? -Infinity) <= 500;
    if (isClose) pairs += hasPreviousPair ? 1 : 2;
    hasPreviousPair = isClose;
    dyads.push(t);
    while (t - (dyads[start] ?? t) >= 4000) start++;
    peak = Math.max(peak, dyads.length - start);
  }
  return {
    repeats,
    quick,
    pairs,
    peak,
  };
}

function clearSlot(timeMs: number, locked: Set<number>, rule: Limits) {
  if (locked.has(timeMs)) return false;
  return !rule.holds.some((h) => isInRange(timeMs, h.timeMs, h.endTimeMs + 80));
}

function harmony(
  rows: Strike[],
  anchors: AnchorMap,
  rule: Limits,
  locked: Set<number>,
  moves: Move[],
  check: (trial: Strike[]) => boolean,
) {
  const targets: { i: number; anchor: Anchor }[] = [];
  const donors: { i: number; anchor: Anchor }[] = [];
  for (const [i, r] of rows.entries()) {
    if (r.width > 2 || r.hasHold || !clearSlot(r.timeMs, locked, rule)) continue;
    const anchor = requireDefined(anchors.get(r.timeMs), 'Unknown attack');
    if (r.width === 1) {
      if (!(anchor.isHarmony || anchor.isDuet) || anchor.strength < 0.55 || anchor.attack < 0.47)
        continue;
      if (new Set(anchor.parts.map((a) => a.voice)).size < 2 && !anchor.sound.hasHarmony) continue;
      targets.push({
        i,
        anchor,
      });
    } else if (
      !anchor.isHarmony &&
      !anchor.isDuet &&
      !anchor.sound.hasHarmony &&
      !anchor.sound.tones &&
      anchor.chord <= 1.58 &&
      (!anchor.isEntry || anchor.attack < 0.73)
    )
      donors.push({
        i,
        anchor,
      });
  }
  const ranked = targets
    .flatMap((t) =>
      donors.flatMap((d) => {
        const distance = getDistance(t.anchor.sound.timeMs, d.anchor.sound.timeMs);
        if (distance > Math.min(t.anchor.beatMs * 7.5, 3350)) return [];
        const gain =
          t.anchor.chord -
          d.anchor.chord +
          0.54 * (t.anchor.attack - d.anchor.attack) +
          0.37 * (Math.min(1.7, t.anchor.sound.power) - Math.min(1.7, d.anchor.sound.power));
        if (
          gain < 0.74 ||
          t.anchor.attack + 0.15 < d.anchor.attack ||
          t.anchor.strength + 0.2 < d.anchor.strength
        )
          return [];
        return [
          {
            t,
            d,
            value: gain - (0.24 * distance) / t.anchor.beatMs,
          },
        ];
      }),
    )
    .sort((a, b) => b.value - a.value);
  for (const { t, d } of ranked) {
    const chord = rows[d.i],
      solo = rows[t.i];
    if (
      chord?.width !== 2 ||
      solo?.width !== 1 ||
      locked.has(chord.timeMs) ||
      locked.has(solo.timeMs)
    )
      continue;
    for (const lane of chord.grip.lanes) {
      if (solo.grip.mask & (1 << lane)) continue;
      const side = Number(
        lane * 2 < rule.k - 1 ||
          (lane * 2 === rule.k - 1 &&
            chord.grip.left > chord.grip.lanes.filter((l) => l < 2).length),
      );
      const rest = rule.shapes[1]?.find(
        (g) => g.mask === (chord.grip.mask ^ (1 << lane)) && g.left === chord.grip.left - side,
      );
      const joined = rule.shapes[2]?.find(
        (g) =>
          g.mask === (solo.grip.mask | (1 << lane)) &&
          g.left === 1 &&
          g.left === solo.grip.left + side,
      );
      if (!rest || !joined) continue;
      const trial = rows.slice();
      trial[d.i] = changeKeys(chord, rest, rule.k);
      trial[t.i] = changeKeys(solo, joined, rule.k);
      if (!noCrowding(trial, t.i, rule, true) || !check(trial)) continue;
      rows.splice(0, rows.length, ...trial);
      locked.add(chord.timeMs);
      locked.add(solo.timeMs);
      moves.push({
        kind: t.anchor.isHarmony ? 'harmony' : 'duet',
        sourceMs: chord.timeMs,
        targetMs: solo.timeMs,
        lane,
      });
      break;
    }
  }
}

function separate(
  rows: Strike[],
  anchors: AnchorMap,
  rule: Limits,
  locked: Set<number>,
  moves: Move[],
  check: (trial: Strike[]) => boolean,
) {
  const ordered = [...anchors.keys()].sort((a, b) => a - b);
  const opportunities = [];
  for (const [i, chord] of rows.entries()) {
    if (
      chord.width !== 2 ||
      chord.hasHold ||
      chord.grip.left !== 1 ||
      !clearSlot(chord.timeMs, locked, rule)
    )
      continue;
    const a = requireDefined(anchors.get(chord.timeMs), 'Missing dyad');
    if (a.isHarmony || a.isDuet || a.sound.hasHarmony || a.sound.tones || a.chord > 1.33) continue;
    const span = Math.min(335, a.beatMs * 0.69);
    const start = countAtOrBefore(ordered, chord.timeMs - span);
    for (let j = start; j < ordered.length; j++) {
      const t = ordered[j];
      if (t === undefined || t > chord.timeMs + span) break;
      const dt = t - chord.timeMs;
      if (Math.abs(dt) < rule.min || !clearSlot(t, locked, rule)) continue;
      const other = rows[i + Math.sign(dt)];
      if (
        !other ||
        other.hasHold ||
        other.width > 2 ||
        (other.timeMs - t) * Math.sign(dt) < rule.min
      )
        continue;
      const b = requireDefined(anchors.get(t), 'Missing reply');
      if (b.strength < 0.47 || b.attack < 0.5 || !b.parts.length) continue;
      const isAnswer =
        (a.backing > 0.42 && b.voice > 0.47 && b.voice > a.voice + 0.16) ||
        (a.voice > 0.42 && b.backing > 0.47 && b.backing > a.backing + 0.16);
      const isLine = ['vocal', 'melody'].some((v) =>
        [a, b].every((x) =>
          x.parts.some(
            (q) =>
              q.voice === v && q.pitchMidi !== null && q.confidence > 0.46 && q.audibilityDb > -17,
          ),
        ),
      );
      if (!isAnswer && !isLine) continue;
      const gap = Math.abs(dt);
      const error = Math.min(
        ...[2, 3, 4, 6].map((n) => getDistance(gap, a.beatMs / n)),
        getDistance(gap, getDistance(other.timeMs, t)),
      );
      if (error > Math.max(18, gap * 0.115)) continue;
      const value = b.strength + b.attack + 0.35 * Number(isAnswer) - 0.33 * a.chord - error / 80;
      opportunities.push({
        chord,
        other,
        t,
        b,
        value,
      });
    }
  }
  for (const { chord, other, t, b } of opportunities.sort((a, b) => b.value - a.value)) {
    const from = rows.indexOf(chord);
    const step = Math.sign(t - chord.timeMs);
    if (from < 0 || rows[from + step] !== other || locked.has(chord.timeMs)) continue;
    const target = step > 0 ? from + 1 : from;
    const choices = (rule.shapes[1] ?? []).filter((g) => g.mask & chord.grip.mask);
    choices.sort((x, y) => Number(x.left === other.grip.left) - Number(y.left === other.grip.left));
    for (const hand of choices) {
      const original = choices.find((g) => g.mask !== hand.mask && g.left !== hand.left);
      if (!original) continue;
      const trial = rows.slice();
      trial[from] = changeKeys(chord, original, rule.k);
      trial.splice(
        target,
        0,
        changeKeys(
          {
            ...chord,
            timeMs: t,
            sound: b.sound,
          },
          hand,
          rule.k,
        ),
      );
      if (!noCrowding(trial, target, rule, true)) continue;
      const spaced = measureGaps(trial);
      if (!check(spaced)) continue;
      rows.splice(0, rows.length, ...spaced);
      moves.push({
        kind: 'split',
        sourceMs: chord.timeMs,
        targetMs: t,
        lane: hand.center,
      });
      locked.add(chord.timeMs);
      locked.add(t);
      break;
    }
  }
}

function middle(a: Anchor, b: Anchor, c: Anchor) {
  const levels = (x: Anchor, voice: string) =>
    x.parts.find((p) => p.voice === voice && p.confidence >= 0.45 && p.audibilityDb >= -18)
      ?.pitchMidi;
  for (const part of ['vocal', 'melody', 'bass']) {
    const x = levels(a, part),
      y = levels(b, part),
      z = levels(c, part);
    if (
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof z !== 'number' ||
      Math.max(getDistance(y, x), getDistance(y, z)) > 12
    )
      continue;
    if (part === 'vocal' ? b.voice < 0.38 : b.backing < 0.38) continue;
    return {
      from: Math.sign(y - x),
      to: Math.sign(z - y),
      vocal: part === 'vocal',
    };
  }
  return null;
}

function articulate(
  rows: Strike[],
  anchors: AnchorMap,
  rule: Limits,
  locked: Set<number>,
  moves: Move[],
  check: (trial: Strike[]) => boolean,
) {
  const times = rows.map((r) => r.timeMs);
  const byTime = (t: number) => requireDefined(anchors.get(t), 'Unknown articulation');
  const opportunities = [];
  for (const middleNote of anchors.values()) {
    const t = middleNote.sound.timeMs;
    const i = countAtOrBefore(times, t);
    const a = rows[i - 1],
      b = rows[i];
    if (
      !a ||
      !b ||
      a.width !== 1 ||
      b.width !== 1 ||
      a.hasHold ||
      b.hasHold ||
      !clearSlot(t, locked, rule)
    )
      continue;
    const before = t - a.timeMs,
      after = b.timeMs - t;
    const beat = middleNote.beatMs;
    if (
      Math.min(before, after) < rule.min ||
      !middleNote.parts.length ||
      middleNote.attack < 0.45 ||
      middleNote.strength < 0.42
    )
      continue;
    const incoming = middleNote.entrance;
    const isLead = incoming === 'vocal';
    const isResponse = incoming === 'bass' || incoming === 'melody';
    const isPickup =
      (isLead || isResponse || (incoming === 'drums' && middleNote.strength >= 0.8)) &&
      (isLead ? middleNote.voice : middleNote.backing) >= 0.5 &&
      Math.abs(middleNote.frontMs ?? Infinity) < 22 &&
      middleNote.parts.some(
        (p) =>
          p.confidence >= 0.5 &&
          p.audibilityDb >= -17 &&
          (p.voice === incoming ||
            (incoming === 'drums' && (p.voice === 'kick' || p.voice === 'snare'))),
      ) &&
      Math.min(before, after) <= beat * 1.48 &&
      (Math.max(before, after) <= beat * 3.5 || isLead);
    const isEven =
      getDistance(before, after) <= Math.max(22, 0.15 * Math.min(before, after)) &&
      Math.max(before, after) <=
        Math.min(beat * (rule.simple ? 1.1 : 0.65), rule.simple ? 780 : 350);
    if (!isPickup && !isEven) continue;
    const x = byTime(a.timeMs),
      z = byTime(b.timeMs);
    const line = isEven ? middle(x, middleNote, z) : null;
    const isReply =
      isEven &&
      ((middleNote.voice >= 0.53 && x.backing >= 0.52 && z.backing >= 0.52) ||
        (middleNote.backing >= 0.53 && x.voice >= 0.52 && z.voice >= 0.52));
    if (!line && !isReply && !isPickup) continue;
    const priority =
      middleNote.strength +
      middleNote.attack +
      0.24 * Number(!!line) +
      0.21 * Number(line?.vocal) +
      0.38 * Number(isLead);
    opportunities.push({
      a,
      b,
      middleNote,
      line,
      pickup: isPickup && !line && !isReply,
      priority,
    });
  }
  const ceiling = Math.ceil(rows.length * 0.022);
  const added: number[] = [];
  for (const { a, b, middleNote, line, pickup } of opportunities.sort(
    (a, b) => b.priority - a.priority,
  )) {
    if (added.length >= ceiling) break;
    const t = middleNote.sound.timeMs;
    const i = rows.indexOf(b);
    if (i < 1 || rows[i - 1] !== a || added.some((v) => getDistance(t, v) < middleNote.beatMs * 3))
      continue;
    const choices = (rule.shapes[1] ?? []).filter((g) => {
      if (g.mask & (a.grip.mask | b.grip.mask)) return false;
      if (line) {
        if (line.from && Math.sign(g.center - a.grip.center) !== line.from) return false;
        if (line.to && Math.sign(b.grip.center - g.center) !== line.to) return false;
        if (!line.from && !line.to && a.grip.mask !== b.grip.mask) return false;
      } else if (pickup) {
        const near = t - a.timeMs < b.timeMs - t ? a : b;
        if (near.grip.left === g.left) return false;
      } else if (a.grip.left !== b.grip.left || g.left === a.grip.left) return false;
      return true;
    });
    const center = (a.grip.center + b.grip.center) / 2;
    choices.sort((x, y) => getDistance(x.center, center) - getDistance(y.center, center));
    for (const grip of choices) {
      const stroke = changeKeys(
        {
          ...a,
          timeMs: t,
          sound: middleNote.sound,
        },
        grip,
        rule.k,
      );
      const trial = rows.slice();
      trial.splice(i, 0, stroke);
      if (!noCrowding(trial, i, rule, true)) continue;
      const spaced = measureGaps(trial);
      if (!check(spaced)) continue;
      rows.splice(0, rows.length, ...spaced);
      const kind = line ? 'line' : 'reply';
      moves.push({
        kind: pickup ? 'pickup' : kind,
        sourceMs: a.timeMs,
        targetMs: t,
        lane: grip.center,
      });
      added.push(t);
      break;
    }
  }
}

export function playResponses(
  rows: Strike[],
  anchors: AnchorMap,
  rule: Limits,
  locked: Set<number>,
  valid: (trial: Strike[]) => boolean,
) {
  const moves: Move[] = [];
  const before = burden(rows, rule.k);
  const length = rows.length;
  const check = (trial: Strike[]) => {
    const after = burden(trial, rule.k);
    if (
      after.repeats > before.repeats ||
      after.quick > before.quick + Math.max(0, trial.length - length) ||
      after.peak > before.peak ||
      after.pairs > before.pairs
    )
      return false;
    if (
      shortLoops(trial, 'width').cost ||
      shortLoops(trial, 'fingers').cost ||
      shortLoops(trial, 'sides').cost ||
      familiarRuns(trial, rule.simple).cost
    )
      return false;
    return valid(trial);
  };
  if (rule.d !== 'easy') harmony(rows, anchors, rule, locked, moves, check);
  if (!rule.simple) separate(rows, anchors, rule, locked, moves, check);
  articulate(rows, anchors, rule, locked, moves, check);
  for (const m of moves) {
    locked.add(m.targetMs);
    locked.add(m.sourceMs);
    if (m.kind === 'reply' || m.kind === 'line') {
      const i = rows.findIndex((r) => r.timeMs === m.targetMs);
      locked.add(requireDefined(rows[i + 1], 'Missing end of added phrase').timeMs);
    }
  }
  const fingers = playIntervals(rows, anchors, rule, locked, check);
  return {
    moves,
    fingers,
  };
}
