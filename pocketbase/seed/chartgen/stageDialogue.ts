import { isWithin } from '../../../src/time.js';
import { getDistance } from '../../../src/range.js';
import {
  type Part,
  type Cue,
  track,
  clearWindow,
  replacePhrase,
  transcribe,
} from './stageListening.js';
import { changeKeys, type Strike } from './stagePatterns.js';
import { noCrowding } from './stageEdits.js';

function voiced(q: Cue, voice: string) {
  return (
    q.parts.find(
      (a) =>
        a.voice === voice && a.pitchMidi !== null && a.confidence >= 0.5 && a.audibilityDb >= -18,
    )?.pitchMidi ?? null
  );
}

function solo(q: Cue) {
  if (voiced(q, 'bass') !== null) return null;
  const isSinger = voiced(q, 'vocal') !== null;
  const isLead = voiced(q, 'melody') !== null;
  if (isSinger !== isLead) return isSinger ? 'voice' : 'accompaniment';
  return q.sound.touch?.line;
}

export function connection(
  a: Cue | undefined,
  b: Cue | undefined,
  left: number,
  right: number,
  k: number,
) {
  if (!a || !b || b.t - a.t > Math.max(1050, a.beat * 2.5)) return 0;
  const interval = right - left;
  for (const part of ['vocal', 'melody', 'bass']) {
    const x = voiced(a, part),
      y = voiced(b, part);
    if (x === null || y === null || x === y || getDistance(y, x) > 12) continue;
    const desired = Math.min(k - 1, 1 + getDistance(x, y) / 5);
    return (
      ((y - x) * interval > 0 ? 5.5 : -5) - 0.58 * getDistance(getDistance(right, left), desired)
    );
  }
  const call = solo(a),
    reply = solo(b);
  if (call && reply && call !== reply) {
    const step = (reply === 'voice' ? 1 : -1) * interval;
    return (step > 0 ? 1 : -1) * 2.1 + Number((left * 2 - k + 1) * (right * 2 - k + 1) < 0) * 4.7;
  }
  return 0;
}

export function singLongNotes(rows: Strike[], part: Part) {
  const { rule } = part;
  const candidates = rows
    .flatMap((r, i) => {
      if (!clearWindow(rows, part, i) || r.width !== 1) return [];
      const q = part.lookup.get(r.timeMs);
      if (!q?.sustained.length) return [];
      const x = q.sound.touch;
      const options = q.sustained.filter(
        (a) =>
          a.voice === 'vocal' ||
          (a.voice === 'melody' && q.sound.power > 0.5) ||
          (a.voice === 'bass' && x?.part === 'bass'),
      );
      const voice = options.sort(
        (a, b) => Number(b.voice === 'vocal') - Number(a.voice === 'vocal') || b.end - a.end,
      )[0];
      if (!voice) return [];
      const weight =
        Number(voice.voice === 'vocal') * 1.5 +
        Number(x?.part === voice.voice) * 1.24 +
        Number(q.isBurst) * 1.8 +
        Number(x?.shape === 'legato') * 1.2 +
        Math.min(2.5, (voice.end - q.t) / q.beat) +
        0.48 * q.salience;
      if (weight < 4.25) return [];
      return [
        {
          r,
          q,
          voice,
          weight,
        },
      ];
    })
    .sort((a, b) => b.weight - a.weight);
  for (const { r, q, voice } of candidates) {
    const i = rows.indexOf(r);
    if (i < 0) continue;
    if (
      rule.holds.some(
        (n) => getDistance(n.timeMs, q.t) < Math.max(rule.d === 'easy' ? 2450 : 1600, q.beat * 3.5),
      )
    )
      continue;
    const next = rows[i + 1];
    let count = 1;
    if (next && next.timeMs - q.t < q.minimum + rule.release && rule.simple) {
      const a = part.lookup.get(next.timeMs);
      if (
        next.width !== 1 ||
        !clearWindow(rows, part, i + 1) ||
        a?.isBurst ||
        a?.sound.event.isAccent ||
        a?.sound.touch?.isEntrance ||
        (a?.salience ?? 0) > Math.min(q.salience * 0.71, 3.3) ||
        next.timeMs > voice.end
      )
        continue;
      count++;
    }
    const following = rows[i + count];
    const end = Math.min(voice.end, following ? following.timeMs - rule.release : Infinity);
    if (end - q.t < q.minimum) continue;
    const shapes = (rule.shapes[1] ?? []).toSorted(
      (a, b) =>
        Number(b.mask === r.grip.mask) - Number(a.mask === r.grip.mask) ||
        getDistance(a.center, q.color * (rule.k - 1)) -
          getDistance(b.center, q.color * (rule.k - 1)),
    );
    for (const g of shapes) {
      const length = Math.min(end - q.t, q.beat * (rule.simple ? 4 : 3));
      const tail = q.t + Math.round(Math.max(q.minimum, length));
      if (!replacePhrase(rows, part, i, count, [transcribe(q, g, rule, tail)])) continue;
      track(part, 'sung line', [q], true);
      break;
    }
  }
}

export function voiceDuets(rows: Strike[], part: Part) {
  const { rule, lookup } = part;
  let previous = -1;
  for (const [i, r] of rows.entries()) {
    if (r.width !== 2) continue;
    const a = rows[previous];
    const last = previous;
    previous = i;
    const b = rows[i - 1],
      c = rows[i + 1];
    if (!clearWindow(rows, part, i) || part.anchors.has(r.timeMs)) continue;
    if (
      !rule.simple &&
      [b, c].some(
        (p) =>
          p &&
          (p.width === 3 ||
            getDistance(p.timeMs, r.timeMs) < 168 ||
            (getDistance(p.timeMs, r.timeMs) < 310 && !!(r.grip.mask & p.grip.mask))),
      )
    )
      continue;
    const q = lookup.get(r.timeMs);
    if (!q) continue;
    const pitches = ['vocal', 'bass', 'melody'].flatMap((v) => {
      const p = voiced(q, v);
      return p === null ? [] : [p];
    });
    const semitones = Math.max(...pitches) - Math.min(...pitches);
    const span = pitches.length >= 2 ? Math.min(1, 0.3 + semitones / 22) : null;
    const earlier =
      a && i - last <= 4 && isWithin(a.timeMs, r.timeMs, 850) ? lookup.get(a.timeMs) : undefined;
    let voice = 0,
      position = 0;
    if (earlier)
      for (const v of ['vocal', 'bass', 'melody']) {
        const x = voiced(earlier, v),
          y = voiced(q, v);
        if (x === null || y === null || x === y || getDistance(x, y) > 12) continue;
        voice = y - x;
        position = Number(
          v === 'vocal' ||
            (v === 'melody' && (voiced(earlier, 'vocal') === null || voiced(q, 'vocal') === null)),
        );
        break;
      }
    if (span === null && !voice) continue;
    const cost = (g: Strike['grip']) => {
      const width = g.span / (rule.k - 1);
      const move = (g.lanes[position] ?? 0) - (a?.grip.lanes[position] ?? 0);
      const reach = span === null ? 0 : getDistance(span, width);
      return (
        3.8 * reach +
        3.65 * Number(voice !== 0 && move * voice <= 0) +
        getDistance(q.color, g.center / (rule.k - 1)) +
        0.29 * Number(g.mask === a?.grip.mask) +
        0.38 * Number(!g.left || !g.right)
      );
    };
    let best = cost(r.grip) - 0.6;
    let candidate = r;
    for (const g of rule.shapes[2] ?? []) {
      if (g.mask === r.grip.mask || (rule.simple && g.left !== 1)) continue;
      if (
        !rule.simple &&
        [b, c].some((p) => p && getDistance(p.timeMs, r.timeMs) < 307 && p.grip.mask & g.mask)
      )
        continue;
      const price = cost(g);
      if (price >= best) continue;
      const changed = changeKeys(r, g, rule.k);
      rows[i] = changed;
      if (noCrowding(rows, i, rule, false)) {
        candidate = changed;
        best = price;
      }
    }
    rows[i] = candidate;
  }
}
