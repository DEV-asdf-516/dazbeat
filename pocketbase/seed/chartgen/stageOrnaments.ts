import { clamp, getDistance, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import {
  type Cue,
  type Part,
  family,
  track,
  onsetsMatch,
  replacePhrase,
} from './stageListening.js';
import { type Strike, changeKeys } from './stagePatterns.js';

function contrast(q: Cue) {
  const note = q.parts.find((a) => a.voice === 'vocal' || a.voice === 'melody');
  if (note?.pitchMidi !== null && note?.pitchMidi !== undefined) return note.pitchMidi / 36;
  if (q.voices.has('kick') || q.voices.has('bass')) return 0.42;
  if (q.voices.has('hat') || q.voices.has('snare')) return 0.93;
  return q.color;
}

function echo(notes: Cue[]) {
  let alternate = 0,
    returns = 0,
    accents = 0,
    consistent = 0,
    range = 0;
  for (const [j, q] of notes.entries()) {
    const a = notes[j - 1],
      b = notes[j - 2];
    if (!a) continue;
    alternate += Number(family(a) !== family(q));
    if (!b) continue;
    const first = contrast(a) - contrast(b),
      last = contrast(q) - contrast(a);
    const isTurning = first * last < 0 && Math.min(Math.abs(first), Math.abs(last)) > 0.018;
    const hasReturn = onsetsMatch(b, q) || (family(b) === family(q) && family(a) !== family(b));
    const hasAccent =
      (b.salience - a.salience) * (q.salience - a.salience) > 0 &&
      getDistance(b.salience, q.salience) < 1.8;
    returns += Number(hasReturn);
    consistent += Number(isTurning);
    accents += Number(hasAccent);
    range += Math.min(0.36, getDistance(contrast(a), contrast(q)));
  }
  const parts = notes.length - 2;
  if (returns + consistent < parts || Math.max(consistent, accents, alternate - 1) < parts - 1)
    return 0;
  return 1.6 * returns + 1.9 * consistent + accents * 0.85 + 0.7 * alternate + range;
}

function options(rows: Strike[], part: Part) {
  const choices = [];
  for (const [i, r] of rows.entries()) {
    if (r.width !== 1) continue;
    const notes: Cue[] = [];
    let jumps = 0;
    for (let j = i; j < i + 7; j++) {
      const row = rows[j];
      if (
        !row ||
        row.width >= 3 ||
        row.hasHold ||
        part.anchors.has(row.timeMs) ||
        part.active.has(row.timeMs) ||
        row.isFixedPhrase
      )
        break;
      const q = part.lookup.get(row.timeMs);
      if (!q) break;
      if (row.width === 2 && (q.isBurst || q.sound.power >= 1.3 || ++jumps > 1)) break;
      const last = notes.at(-1),
        first = notes[0];
      if (last && first) {
        const gap = q.t - last.t;
        if (!isInRange(gap, part.rule.d === 'hard' ? 139 : 109, 0.55 * last.beat)) break;
        const mean = (last.t - first.t) / Math.max(1, notes.length - 1);
        if (mean && getDistance(gap, mean) > Math.max(50, mean * 0.26)) break;
      }
      notes.push(q);
      if (notes.length >= 5) {
        const score = echo(notes);
        if (score >= 6)
          choices.push({
            i,
            notes: notes.slice(),
            score: score - 2 * jumps - Number(row.width > 1),
          });
      }
    }
  }
  return choices.sort((a, b) => b.score - a.score);
}

export function ornament(rows: Strike[], part: Part) {
  const { rule } = part;
  const placed: number[] = [];
  const voices = new Set<string>();
  const shapes = rule.shapes[1] ?? [];
  const held = rule.holds;
  for (const { i, notes } of options(rows, part)) {
    const head = requireDefined(notes[0], 'Missing trill head');
    if (
      placed.some((t) => getDistance(head.t, t) < 11500) ||
      held.some((h) => h.timeMs < head.t && h.endTimeMs > head.t)
    )
      continue;
    const roles = notes.map((q) => q.primary.voice).join('-');
    if (voices.has(roles)) continue;
    const line = rows.slice(i, i + notes.length);
    if (line.some((r) => part.anchors.has(r.timeMs))) continue;
    const sides = [0, 1].map((side) => notes.filter((_, j) => j % 2 === side).map(contrast));
    const pitch = (side: number) =>
      (sides[side] ?? []).reduce((x, y) => x + y, 0) / (sides[side]?.length ?? 1);
    const choices = [];
    for (const a of shapes)
      for (const b of shapes) {
        if (a.mask === b.mask || a.left === b.left) continue;
        const path = line.map((r, j) => changeKeys(r, j % 2 ? b : a, rule.k));
        const entry = rows[i - 1],
          end = rows[i + notes.length];
        const last = path.at(-1);
        const motion =
          Number(!!(a.mask & (entry?.grip.mask ?? 0))) +
          Number(!!((last?.grip.mask ?? 0) & (end?.grip.mask ?? 0)));
        const gap = getDistance(a.center, b.center) / (rule.k - 1);
        const distance = getDistance(gap, Math.min(1, 0.35 + getDistance(pitch(0), pitch(1))));
        const inversion = Number((a.center - b.center) * (pitch(0) - pitch(1)) < 0);
        const cost =
          motion * 1.47 +
          inversion * 2.9 +
          distance * 1.85 +
          path.reduce(
            (n, r, j) => n + getDistance(r.grip.center / (rule.k - 1), notes[j]?.color ?? 0.5),
            0,
          ) /
            path.length;
        choices.push({
          path,
          cost,
        });
      }
    for (const { path } of choices.sort((a, b) => a.cost - b.cost)) {
      if (!replacePhrase(rows, part, i, line.length, path)) continue;
      placed.push(head.t);
      voices.add(roles);
      track(part, 'alternating voices', notes, true);
      break;
    }
    if (placed.length >= clamp(Math.floor(rows.length / 190), 1, 3)) break;
  }
}
