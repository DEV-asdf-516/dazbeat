import { isWithin } from '../../../src/time.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import { hear } from './stageRoles.js';
import { changeKeys, type Strike, type Fingering } from './stagePatterns.js';
import { type Options, noCrowding } from './stageEdits.js';
import { penalties } from './stageChordHands.js';
import { listenForFigures } from './stageCounterpoint.js';
import type { Cue } from './stageListening.js';

function pitches(q: Cue | undefined) {
  const notes = new Map<string, number>();
  if (!q) return notes;
  for (const p of q.sound.attacks) {
    if (
      p.pitchMidi === null ||
      p.confidence < 0.5 ||
      p.audibilityDb < -18 ||
      !['vocal', 'melody', 'bass'].includes(p.voice) ||
      !q.parts.includes(p) ||
      notes.has(p.voice)
    )
      continue;
    notes.set(p.voice, p.pitchMidi);
  }
  return notes;
}

function direction(a: Map<string, number>, b: Map<string, number>) {
  for (const part of ['vocal', 'melody', 'bass']) {
    const x = a.get(part);
    const y = b.get(part);
    if (x !== undefined && y !== undefined && x !== y && getDistance(x, y) <= 12)
      return Math.sign(y - x);
  }
  return 0;
}

function listen(row: Strike, source: Map<number, Cue>) {
  const q = source.get(row.timeMs);
  const part = hear(q);
  const tones = pitches(q);
  const single = tones.size === 1 && !tones.has('bass') ? Array.from(tones.keys())[0] : undefined;
  return {
    tones,
    part,
    single,
  };
}

export function tuneIntervals(
  rows: Strike[],
  guide: readonly Strike[],
  source: Map<number, Cue>,
  options: Options,
  valid: (v: readonly Strike[]) => boolean,
  frozen: ReadonlySet<number>,
  isDraft = false,
) {
  const { rule } = options;
  if (
    rows.length < 24 ||
    !valid(rows) ||
    (!isDraft && penalties(rows, options).some((v) => v.cost))
  )
    return;
  const labels = rows.map((r) => listen(r, source));
  const hands = (l: number) => Math.sign(2 * l - rule.k + 1);
  const sounded = new Map(guide.map((r) => [r.timeMs, r]));
  const ends = rows.slice(1).map((r, i) => {
    const a = requireDefined(rows[i], 'Missing previous attack');
    if (r.width !== 1 || a.width !== 1 || !isWithin(a.timeMs, r.timeMs, 900)) return;
    const u = requireDefined(labels[i], 'Missing first voice');
    const v = requireDefined(labels[i + 1], 'Missing second voice');
    const step = direction(u.tones, v.tones);
    const hasReply = !!u.part && !!v.part && u.part !== v.part;
    const hasExchange = !!u.single && !!v.single && u.single !== v.single;
    const isClose = isWithin(a.timeMs, r.timeMs, 320);
    const isNewSolo = sounded.get(r.timeMs)?.width !== 1 || sounded.get(a.timeMs)?.width !== 1;
    return {
      step,
      hasReply,
      hasExchange,
      isClose,
      isNewSolo,
    };
  });
  const protects = new Set<number>();
  for (const span of listenForFigures(rows, source, rule)()) {
    for (let i = span.at; i < span.end; i++) protects.add(i);
  }
  const side = (r: Strike) => r.grip.lanes.reduce((s, l) => s + hands(l), 0);
  let difference = rows.reduce((s, r) => s + side(r), 0);
  function merit(i: number, x: number, y: number) {
    const edge = ends[i];
    if (!edge) return 0;
    const pair = hands(x) * hands(y);
    const action = (y - x) * edge.step;
    const follow = edge.isNewSolo ? 15 : 22;
    return (
      Number(action > 0) * follow +
      Number(edge.hasReply && pair < 0) * 27 +
      Number(edge.hasExchange && pair < 0) * 20 -
      Number(pair > 0 && edge.isClose) * 4.5 -
      Number(x === y) * 1.6
    );
  }
  const center = (i: number) => rows[i]?.grip.center ?? 0;
  const score = (i: number, l: number) =>
    merit(i - 1, center(i - 1), l) + merit(i, l, center(i + 1));
  const movable = (i: number) => {
    const r = rows[i];
    return (
      !!r &&
      r.width === 1 &&
      !protects.has(i) &&
      !r.hasHold &&
      (!r.isFixedPhrase ||
        !frozen.has(r.timeMs) ||
        (isDraft && rule.d === 'hard' && ends[i - 1]?.isClose && ends[i]?.isClose))
    );
  };
  const cost = (i: number, g: Fingering) => {
    const key = g.center;
    const where = source.get(rows[i]?.timeMs ?? -1);
    return (
      getDistance(key, (where?.color ?? 0.5) * (rule.k - 1)) * 0.48 +
      0.14 * getDistance(key, center(i)) +
      Number(sounded.get(rows[i]?.timeMs ?? -1)?.grip.mask !== g.mask) * 0.83
    );
  };
  function tryNotes(i: number, trial: readonly Fingering[]) {
    const initial = rows.slice(i, i + trial.length);
    const shift = trial.reduce((s, g, j) => s + hands(g.center) - hands(center(i + j)), 0);
    if (Math.abs(difference + shift) > Math.max(4, Math.abs(difference))) return false;
    for (const [j, g] of trial.entries()) {
      const r = requireDefined(initial[j], 'Missing note');
      rows[i + j] = changeKeys(r, g, rule.k);
    }
    const keepsDistance = (g: Fingering, j: number) => {
      const r = requireDefined(initial[j], 'Missing note');
      if (r.isFixedPhrase && frozen.has(r.timeMs)) {
        for (const edge of [i + j - 1, i + j]) {
          const t = ends[edge];
          if (!t?.isClose) continue;
          const before = (index: number) => initial[index - i]?.grip.center ?? center(index);
          if (
            hands(before(edge)) * hands(before(edge + 1)) < 0 &&
            hands(center(edge)) * hands(center(edge + 1)) >= 0
          )
            return false;
        }
      }
      for (let p = Math.max(0, i + j - 3); p <= Math.min(rows.length - 1, i + j + 3); p++) {
        const next = rows[p];
        if (!next || p === i + j || getDistance(next.timeMs, r.timeMs) > 320) continue;
        if (next.grip.mask & g.mask) return false;
      }
      return true;
    };
    const isSafe =
      trial.every((_, j) => noCrowding(rows, i + j, rule, false)) &&
      (isDraft ? trial.every(keepsDistance) : !penalties(rows, options).some((m) => m.cost)) &&
      valid(rows);
    if (isSafe) difference += shift;
    else rows.splice(i, initial.length, ...initial);
    return isSafe;
  }
  const directionLost = (i: number) => {
    const q = ends[i];
    if (!q) return false;
    const a = center(i),
      b = center(i + 1);
    return (
      (q.step !== 0 && (b - a) * q.step <= 0) ||
      ((q.hasReply || q.hasExchange) && hands(a) * hands(b) >= 0)
    );
  };
  const singles = rule.shapes[1] ?? [];
  const priorities = ends
    .map((v, i) => ({
      i,
      level:
        v && directionLost(i)
          ? 2 * Number(!v.isNewSolo) + Number(v.hasReply) + Number(!!v.step) + 1
          : 0,
    }))
    .filter((e) => e.level > 0)
    .sort((a, b) => b.level - a.level);
  for (const { i } of priorities) {
    if (!directionLost(i)) continue;
    if (isDraft && !ends[i]?.step) continue;
    const changes = [];
    for (const j of [i, i + 1]) {
      if (!movable(j)) continue;
      const prior = score(j, center(j));
      for (const g of singles) {
        if (g.center === center(j)) continue;
        const gain =
          score(j, g.center) -
          prior -
          cost(j, g) -
          (getDistance(difference + hands(g.center), hands(center(j))) - Math.abs(difference));
        if (gain > 6)
          changes.push({
            j,
            gain,
            g,
          });
      }
    }
    if (changes.sort((a, b) => b.gain - a.gain).some(({ j, g }) => tryNotes(j, [g]))) continue;
    if (!movable(i) || !movable(i + 1)) continue;
    const price = (x: number, y: number) =>
      merit(i - 1, center(i - 1), x) + merit(i, x, y) + merit(i + 1, y, center(i + 2));
    const before = price(center(i), center(i + 1));
    const pairs = [];
    for (const x of singles)
      for (const y of singles) {
        if (x.center === center(i) || y.center === center(i + 1) || x.mask === y.mask) continue;
        const gain = price(x.center, y.center) - before - cost(i, x) - cost(i + 1, y);
        if (gain > 9)
          pairs.push({
            x,
            y,
            gain,
          });
      }
    pairs
      .sort((a, b) => b.gain - a.gain)
      .slice(0, 4)
      .some(({ x, y }) => tryNotes(i, [x, y]));
  }
}

export function followPitch(rows: Strike[], source: Map<number, Cue>, k: number) {
  const locks = new Set<number>();
  const track = rows.map((r) => listen(r, source));
  for (let j = 1; j < rows.length; j++) {
    const a = requireDefined(rows[j - 1], 'Missing first pitch');
    const b = requireDefined(rows[j], 'Missing second pitch');
    if (a.width !== 1 || b.width !== 1 || !isWithin(a.timeMs, b.timeMs, 900)) continue;
    const x = requireDefined(track[j - 1], 'Missing first part');
    const y = requireDefined(track[j], 'Missing second part');
    const hasHandoff =
      (!!x.part && !!y.part && x.part !== y.part) ||
      (!!x.single && !!y.single && x.single !== y.single);
    const isSplit = (2 * a.grip.center - k + 1) * (2 * b.grip.center - k + 1) < 0;
    if (
      (hasHandoff && isSplit) ||
      direction(x.tones, y.tones) * (b.grip.center - a.grip.center) > 0
    ) {
      locks.add(j - 1);
      locks.add(j);
    }
  }
  return rows.map((r, i) =>
    locks.has(i)
      ? {
          ...r,
          isFixedPhrase: true,
        }
      : r,
  );
}
