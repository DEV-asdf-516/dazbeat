import { clamp, getDistance, isInRange } from '../../../src/range.js';
import {
  type Cue,
  type Part,
  track,
  transcribe,
  replacePhrase,
  clearWindow,
  family,
} from './stageListening.js';
import { connection } from './stageDialogue.js';
import type { Strike } from './stagePatterns.js';

function reach(q: Cue) {
  const x = q.sound.touch;
  const hasDrum = q.parts.some(
    (a) =>
      ['kick', 'snare', 'tom'].includes(a.voice) && a.confidence >= 0.44 && a.audibilityDb >= -16,
  );
  const hasBass = q.parts.some(
    (a) => a.voice === 'bass' && a.confidence >= 0.45 && a.audibilityDb >= -16,
  );
  return (
    0.86 * q.salience +
    Number(hasDrum) * 1.55 +
    Number(hasBass) * 1.24 +
    Number(q.voices.size >= 2) * 0.29 +
    Number(x?.isBoundary) * 1.15 +
    Number(q.pitch !== null && q.sound.power > 1.33) * 1.12 +
    Number(
      q.sound.event.position.kind === 'grid' && q.sound.event.position.division === 'downbeat',
    ) *
      0.9
  );
}

function rest(rows: Strike[], part: Part) {
  const candidates = [];
  for (const [i, r] of rows.entries()) {
    const a = rows[i - 1],
      b = rows[i + 1];
    if (!a || !b || r.width !== 1 || a.hasHold || !clearWindow(rows, part, i)) continue;
    const q = part.lookup.get(r.timeMs),
      next = part.lookup.get(b.timeMs),
      prev = part.lookup.get(a.timeMs);
    if (
      !next ||
      q?.isBurst ||
      q?.sound.touch?.isEntrance ||
      q?.sound.event.isAccent ||
      q?.sustained.length ||
      q?.voices.has('vocal')
    )
      continue;
    if (b.timeMs - a.timeMs > clamp(3.2 * next.beat, 1250, 1720)) continue;
    if (
      q &&
      (q.sound.power > 1.04 || q.primary.isAccent || (q.sound.alignment > 0.96 && q.hasChord))
    )
      continue;
    const contrast = Math.max(reach(next), prev ? reach(prev) : 0) - (q ? reach(q) : 0);
    const isArrival =
      next.isBurst ||
      next.sound.touch?.isBoundary ||
      next.sustained.length > 0 ||
      next.sound.event.isAccent;
    if (contrast < 1.85 && !isArrival) continue;
    const weight =
      contrast + Number(isArrival) * 1.04 - Number(family(next) === q?.primary.voice) * 1.1;
    candidates.push({
      r,
      weight,
    });
  }
  const gaps: number[] = [];
  for (const { r } of candidates.sort((a, b) => b.weight - a.weight)) {
    if (gaps.some((t) => getDistance(t, r.timeMs) < 5600)) continue;
    const i = rows.indexOf(r);
    if (i < 0) continue;
    rows.splice(i, 1);
    gaps.push(r.timeMs);
    if (gaps.length >= Math.floor(part.initial.length * 0.05)) break;
  }
  return gaps;
}

function play(rows: Strike[], part: Part, q: Cue, at: number) {
  const a = rows[at - 1],
    b = rows[at];
  if (!a || !b || a.width >= 3 || b.width >= 3) return false;
  const { rule } = part;
  const min = Math.max(
    rule.min,
    {
      easy: 213,
      normal: 213,
      hard: 121,
      expert: 83,
    }[rule.d],
  );
  if (!isInRange(q.t, a.timeMs + min, b.timeMs - min)) return false;
  if (
    (part.active.has(a.timeMs) && part.active.has(b.timeMs)) ||
    (part.anchors.has(a.timeMs) && part.anchors.has(b.timeMs))
  )
    return false;
  if (!rule.simple && b.timeMs - a.timeMs <= 0.57 * q.beat && a.grip.mask & b.grip.mask)
    return false;
  if (rule.holds.some((h) => h.timeMs < q.t && q.t < h.endTimeMs + rule.release)) return false;
  const first = part.lookup.get(a.timeMs),
    last = part.lookup.get(b.timeMs);
  const shapes = (rule.shapes[1] ?? [])
    .map((g) => {
      const motion =
        connection(first, q, a.grip.center, g.center, rule.k) +
        connection(q, last, g.center, b.grip.center, rule.k);
      const cost =
        getDistance(g.center / (rule.k - 1), q.color) -
        motion * 0.32 +
        Number(!!(g.mask & (a.grip.mask | b.grip.mask))) * 1.24;
      return {
        g,
        cost,
      };
    })
    .sort((x, y) => x.cost - y.cost);
  for (const { g } of shapes) {
    if (
      !rule.simple &&
      [a, b].some(
        (r) =>
          getDistance(r.timeMs, q.t) < (rule.d === 'hard' ? 248 : 212) && !!(r.grip.mask & g.mask),
      )
    )
      continue;
    if (!replacePhrase(rows, part, at, 0, [transcribe(q, g, rule)])) continue;
    track(part, 'pickup', [q], false);
    return true;
  }
  return false;
}

export function playPickups(rows: Strike[], part: Part) {
  const { rule } = part;
  const rests = rule.d === 'easy' ? rest(rows, part) : [];
  const maximum =
    rule.d === 'easy'
      ? Math.floor(rests.length / 2.45)
      : Math.floor(rows.length * (rule.d === 'normal' ? 0.024 : 0.034));
  if (!maximum) return;
  const boundary = {
    easy: 6.2,
    normal: 5.25,
    hard: 4,
    expert: 3.15,
  }[rule.d];
  const at = new Set(rows.map((r) => r.timeMs));
  const unplayed = part.cues
    .flatMap((q) => {
      if (
        at.has(q.t) ||
        part.removed.has(q.t) ||
        q.sound.power < 0.425 ||
        (q.sound.alignment < 0.28 && !q.isBurst)
      )
        return [];
      const score = reach(q);
      if (score < boundary) return [];
      if (rule.d === 'easy' && rests.some((t) => getDistance(q.t, t) < 1200)) return [];
      return [
        {
          q,
          score,
        },
      ];
    })
    .sort((a, b) => b.score - a.score);
  const added: number[] = [];
  for (const { q } of unplayed) {
    const interval = {
      easy: 4200,
      normal: 4200,
      hard: 1760,
      expert: 1250,
    }[rule.d];
    if (added.some((t) => getDistance(t, q.t) < interval)) continue;
    const i = rows.findIndex((r) => r.timeMs > q.t);
    if (i <= 0 || !play(rows, part, q, i)) continue;
    added.push(q.t);
    if (added.length >= maximum) return;
  }
}
