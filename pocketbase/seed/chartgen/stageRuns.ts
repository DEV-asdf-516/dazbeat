import { getDistance, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import { type Part, type Cue, transcribe, replacePhrase, track } from './stageListening.js';
import { type Strike, type Fingering } from './stagePatterns.js';

interface Passage {
  readonly events: Cue[];
  readonly start: number;
  readonly count: number;
  readonly accent: Cue;
  readonly score: number;
}

function runs(part: Part, anchor: Cue) {
  const { cues, rule } = part;
  const at = cues.indexOf(anchor);
  const near = cues.slice(Math.max(0, at - 16), at + 17);
  const pulse = new Set<number>();
  for (const q of near) {
    const dt = getDistance(q.t, anchor.t);
    if (isInRange(dt, rule.min, 0.31 * anchor.beat)) pulse.add(dt);
  }
  const phrases: Cue[][] = [];
  for (const interval of pulse) {
    const series = [anchor];
    for (const sign of [-1, 1]) {
      let current = anchor;
      for (let j = 1; j < 8; j++) {
        const goal = current.t + sign * interval;
        const next = near
          .filter((c) => {
            const span = sign * (c.t - current.t);
            const beat = sign > 0 ? current.beat : c.beat;
            return (
              isInRange(span, rule.min, 0.3 * beat) &&
              getDistance(goal, c.t) <= Math.max(18, interval * 0.18) &&
              c.sound.power >= 0.18
            );
          })
          .sort(
            (a, b) =>
              getDistance(a.t, goal) - getDistance(b.t, goal) + 2 * (b.salience - a.salience),
          )[0];
        if (!next) break;
        if (sign < 0) series.unshift(next);
        else series.push(next);
        current = next;
      }
    }
    for (let i = 0; i + 8 <= series.length; i++) {
      const events = series.slice(i, i + 8);
      if (!events.includes(anchor)) continue;
      const first = requireDefined(events[0], 'Missing phrase head');
      if (
        events.some((c, j) => {
          if (j < 2) return false;
          const prev = requireDefined(events[j - 1], 'Missing pulse');
          const mean = (prev.t - first.t) / Math.max(1, j - 1);
          return getDistance(c.t - prev.t, mean) > Math.max(23, mean * 0.21);
        })
      )
        continue;
      phrases.push(events);
    }
  }
  return phrases;
}

function inspect(rows: Strike[], part: Part, events: Cue[], accent: Cue, isPair = false) {
  const first = requireDefined(events[0], 'Missing first pulse'),
    last = requireDefined(events.at(-1), 'Missing last pulse');
  const start = rows.findIndex((r) => r.timeMs > first.t - part.rule.min);
  if (start < 0 || part.rule.holds.some((h) => h.timeMs <= last.t && h.endTimeMs > first.t)) return;
  const band = events.map((q) => q.sound.power).sort((a, b) => b - a);
  if (
    !isPair &&
    (accent.sound.power < (band[0] ?? 0) - 0.025 || accent.sound.power < 1.35 * (band[4] ?? 0))
  )
    return;
  if (isPair && events.some((q) => part.anchors.has(q.t))) return;
  const times = new Set(events.map((q) => q.t));
  let stop = start,
    penalty = 0;
  while (stop < rows.length) {
    const r = requireDefined(rows[stop], 'Missing step');
    if (r.timeMs >= last.t + part.rule.min) break;
    if (r.hasHold || r.isFixedPhrase || part.anchors.has(r.timeMs)) return;
    if (!times.has(r.timeMs)) {
      if (r.width >= 2 || part.lookup.get(r.timeMs)?.isBurst) return;
      penalty += 1.4;
    } else penalty -= 0.25;
    stop++;
  }
  const count = stop - start;
  if (!isInRange(count, 5, 10)) return;
  const ensemble = events.filter(
    (q) =>
      q.hasChord && q !== accent && !part.initial.some((r) => r.timeMs === q.t && r.width >= 3),
  );
  if (ensemble.length < 1) return;
  const score =
    accent.salience + Number(accent.sound.event.isAccent) + 0.42 * ensemble.length - penalty;
  return {
    events,
    start,
    count,
    accent,
    score,
  };
}

function chords(p: Passage, part: Part) {
  const group = p.events.filter(
    (q) =>
      q !== p.accent && q.hasChord && !part.initial.some((r) => r.timeMs === q.t && r.width >= 3),
  );
  const layer = (q: Cue) =>
    q.salience +
    Number(q.voices.has('kick') || q.voices.has('bass')) +
    Number(getDistance(q.t, p.accent.t) > 200);
  return group.sort((a, b) => layer(b) - layer(a));
}

function arrange(rows: Strike[], part: Part, p: Passage, isPair = false) {
  const { rule } = part;
  const pairs = chords(p, part);
  const route: Fingering[] = [];
  const score = (g: Fingering, q: Cue, i: number) => {
    const prev = route.at(-1);
    const left = Number(!!prev && prev.left === g.left);
    const distance = getDistance(g.center / (rule.k - 1), q.color);
    const isEcho = i > 1 && route[i - 2]?.mask === g.mask;
    const hasBass = g.left === 0 && (q.voices.has('kick') || q.voices.has('bass'));
    const next = rows[p.start + p.count];
    return (
      2.2 * distance +
      left * 0.68 +
      Number(isEcho) * 0.73 +
      Number(hasBass) * 1.36 +
      1.6 * Number(i === 7 && next && !!(g.mask & next.grip.mask))
    );
  };
  for (const pairCount of [2, 1]) {
    const duet = new Set(pairs.slice(0, pairCount));
    if (duet.size !== pairCount) continue;
    const line: Strike[] = [];
    let trials = 0;
    function place(i: number): boolean {
      if (++trials > 105) return false;
      const q = p.events[i];
      if (!q) return replacePhrase(rows, part, p.start, p.count, line);
      const width = q === p.accent ? 3 - Number(isPair) : 1 + Number(duet.has(q));
      const shapes = (rule.shapes[width] ?? [])
        .filter((g) => {
          if (width === 2 && g.left !== 1) return false;
          if (
            route.some(
              (r, j) => r.mask & g.mask && (j === i - 1 || q.t - (p.events[j]?.t ?? 0) < rule.key),
            )
          )
            return false;
          for (const other of [
            p.start - 2,
            p.start - 1,
            p.start + p.count,
            p.start + p.count + 1,
          ]) {
            const n = rows[other];
            if (n && n.grip.mask & g.mask && getDistance(q.t, n.timeMs) < rule.key) return false;
          }
          return true;
        })
        .sort((a, b) => score(a, q, i) - score(b, q, i));
      for (const g of shapes) {
        route.push(g);
        line.push(transcribe(q, g, rule));
        if (place(i + 1)) return true;
        route.pop();
        line.pop();
      }
      return false;
    }
    if (place(0)) {
      track(part, isPair ? 'paired run' : 'ensemble run', p.events, true);
      return true;
    }
  }
  return false;
}

export function playRun(rows: Strike[], part: Part, threshold: number) {
  const { rule } = part;
  const options: Passage[] = [];
  if (rule.d !== 'expert' || rule.k < 6) return;
  const orchestra = part.cues.filter((c) => c.isEnsemble);
  const special =
    orchestra.map((q) => q.sound.power).sort((a, b) => b - a)[Math.floor(orchestra.length / 10)] ??
    Infinity;
  const large = (q: Cue) =>
    q.voices.size >= 6 &&
    q.voices.has('melody') &&
    q.voices.has('vocal') &&
    q.voices.has('snare') &&
    q.voices.has('kick') &&
    q.sound.power >= Math.max(1.7, special) &&
    q.sound.alignment >= 0.9 &&
    !part.cues.some((c) => getDistance(q.t, c.t) < q.beat * 1.75 && c.sound.power > q.sound.power);
  const peaks = orchestra.filter(
    (q) =>
      large(q) ||
      (q.sound.power >= Math.max(1.5, threshold) &&
        q.sound.alignment >= 0.72 &&
        (q.sound.event.isAccent || q.sound.touch?.isPeak || q.sound.power >= 2.3) &&
        q.parts.filter((a) => a.confidence >= 0.42 && a.audibilityDb >= -18).length >= 2),
  );
  for (const q of peaks) {
    for (const passage of runs(part, q)) {
      const p = inspect(rows, part, passage, q);
      if (p) options.push(p);
    }
  }
  for (const p of options.sort((a, b) => b.score - a.score).slice(0, 10)) {
    if (arrange(rows, part, p)) return p.accent;
  }
}

export function playPairs(rows: Strike[], part: Part) {
  const { rule } = part;
  if (rule.d !== 'expert' || rule.k !== 6 || rule.duetLimit < 6) return;
  const options: Passage[] = [];
  for (const q of part.cues) {
    if (!q.hasChord || q.sound.power < 0.8 || q.sound.alignment < 0.52 || part.removed.has(q.t))
      continue;
    for (const passage of runs(part, q)) {
      const p = inspect(rows, part, passage, q, true);
      if (p) options.push(p);
    }
  }
  for (const p of options.sort((a, b) => b.score - a.score).slice(0, 8)) {
    if (arrange(rows, part, p, true)) return;
  }
}
