import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import {
  type Cue,
  type Part,
  replacePhrase,
  transcribe,
  onsetsMatch,
  family,
  track,
} from './stageListening.js';
import type { Strike, Fingering } from './stagePatterns.js';
import type { Limits } from './stageEdits.js';

interface Figure {
  role: 'sustain' | 'lead-in' | 'chord pulse' | 'repetition' | 'exchange';
  events: Cue[];
  width: number[];
  score: number;
  tails: number[];
}

export function techniques(rows: readonly Strike[], part: Part) {
  const set = new Set<string>();
  const bit = (j: number) => rows[j]?.grip.mask ?? 0;
  const quick = (j: number) => {
    const a = rows[j],
      b = rows[j + 1];
    return (
      !!a &&
      !!b &&
      b.timeMs - a.timeMs <=
        0.55 * (part.lookup.get(a.timeMs)?.beat ?? a.sound.event.beatIntervalMs ?? 480)
    );
  };
  for (const [j, r] of rows.entries()) {
    if (r.width >= 3) set.add('ensemble');
    if (r.fixed.length > 1 && r.fixed.every((n) => n.type === 'hold')) set.add('sustain');
    if (
      r.hasHold &&
      rows
        .slice(j + 1, j + 8)
        .some((p) => p.hasHold && r.fixed.some((n) => n.type === 'hold' && n.endTimeMs > p.timeMs))
    )
      set.add('sustain');
    if (!quick(j - 1)) continue;
    if (r.fixed.some((n) => n.type === 'hold' && bit(j - 1) & (1 << n.lane))) set.add('lead-in');
    if (!quick(j - 2)) continue;
    if (bit(j) & bit(j - 1) & bit(j - 2)) set.add('repetition');
    if (
      bit(j) & bit(j - 1) &&
      bit(j - 1) & bit(j - 2) &&
      rows.slice(j - 2, j + 1).filter((q) => q.width >= 2).length >= 2
    )
      set.add('chord pulse');
    if (
      r.width === 2 &&
      rows[j - 1]?.width === 2 &&
      quick(j - 3) &&
      !(bit(j) & bit(j - 1)) &&
      bit(j) === bit(j - 2) &&
      bit(j - 1) === bit(j - 3)
    )
      set.add('exchange');
  }
  return set;
}

function repeated(events: Cue[], j: number, part: Part, figures: Figure[]) {
  const a = events[j];
  if (!a) return;
  const min = part.rule.d === 'hard' ? 222 : 184;
  for (let p = j + 1; p < events.length; p++) {
    const b = events[p];
    if (!b || b.t - a.t > 0.55 * a.beat) break;
    if (b.t - a.t < min) continue;
    const hasMatch = onsetsMatch(a, b),
      isReply = family(a) === family(b);
    const isPitched = a.primary.voice === 'vocal' || a.primary.voice === 'melody';
    const hasBass = a.voices.has('bass') || a.voices.has('kick');
    if (b.sustained.length && b.t - a.t >= min && (hasMatch || isReply || isPitched)) {
      const end = Math.max(...b.sustained.map((h) => h.end));
      const tail = Math.min(end, b.t + Math.max(b.minimum, Math.round(b.beat * 1.65)));
      figures.push({
        role: 'lead-in',
        events: [a, b],
        width: [1, 1],
        score:
          2.6 * Number(hasMatch) +
          Number(isReply) +
          0.55 * a.salience +
          0.8 * b.salience +
          Number(b.isBurst),
        tails: [0, tail],
      });
    }
    for (let n = p + 1; n < events.length; n++) {
      const c = events[n];
      if (!c || c.t - b.t > 0.55 * b.beat) break;
      const difference = getDistance(b.t - a.t, c.t - b.t);
      if (c.t - b.t < min || difference > Math.max(68, (b.t - a.t) * 0.28)) continue;
      const line = [a, b, c];
      const voices = Array.from(a.voices).filter(
        (v) => b.voices.has(v) && c.voices.has(v) && v !== 'cymbal' && v !== 'hat',
      );
      const returning = Number(hasMatch) + Number(onsetsMatch(b, c));
      const hasChord = line.filter((q) => q.hasChord && !part.removed.has(q.t));
      const isSame = voices.length > 0;
      if (!isSame && !returning && hasChord.length < 2) continue;
      const isRapid = Math.min(b.t - a.t, c.t - b.t) < 201;
      if (
        isRapid &&
        !voices.some((v) =>
          line.every((q) =>
            q.parts.some((a) => a.voice === v && a.confidence >= 0.46 && a.audibilityDb >= -16),
          ),
        )
      )
        continue;
      const score =
        returning * 1.35 +
        Number(isSame) * 1.4 +
        Number(hasBass) +
        0.45 * line.reduce((v, q) => v + q.salience, 0) -
        difference / 52 -
        2.1 * Number(isRapid);
      if (hasChord.length >= 2) {
        const heavy = hasChord.toSorted((u, v) => v.salience - u.salience).slice(0, 2);
        figures.push({
          role: 'chord pulse',
          events: line,
          width: line.map((q) => (heavy.includes(q) ? 2 : 1)),
          score: score + 0.9,
          tails: [],
        });
      }
      if (isSame && (returning || isReply))
        figures.push({
          role: 'repetition',
          events: line,
          width: [1, 1, 1],
          score,
          tails: [],
        });
    }
  }
}

function calls(events: Cue[], part: Part, figures: Figure[]) {
  const voices = events.filter((q) => q.hasChord && !part.removed.has(q.t));
  const line: Cue[] = [];
  function chain(i: number) {
    const q = voices[i];
    if (!q && line.length !== 4) return;
    if (line.length === 4) {
      let variety = 0,
        accuracy = 0,
        score = 0;
      for (const [j, r] of line.entries()) {
        const prev = line[j - 1],
          prior = line[j - 2];
        if (prev && family(r) !== family(prev)) variety += 1;
        if (prior && onsetsMatch(prior, r)) accuracy++;
        score += r.salience;
      }
      figures.push({
        role: 'exchange',
        events: line.slice(),
        width: [2, 2, 2, 2],
        score: 0.5 * score + 0.83 * accuracy + 0.53 * variety,
        tails: [],
      });
      return;
    }
    const last = line.at(-1);
    const at = last?.t ?? 0;
    for (let j = i; j < voices.length; j++) {
      const v = voices[j];
      if (!v || (last && v.t - at > 0.55 * last.beat)) break;
      if (last && v.t - at < (part.rule.d === 'hard' ? 155 : 126)) continue;
      if (line.length >= 2) {
        const before = line.at(-2);
        if (before && getDistance(at - before.t, v.t - at) > Math.max(52, (v.t - at) * 0.25))
          continue;
      }
      line.push(v);
      chain(j + 1);
      line.pop();
    }
  }
  chain(0);
}

function propose(part: Part) {
  const figures: Figure[] = [];
  const events = part.cues.filter(
    (q) =>
      q.sound.power >= 0.34 &&
      (q.sound.alignment > 0.08 ||
        q.sound.event.isAccent ||
        (q.pitch !== null && q.primary.confidence >= 0.45 && q.primary.audibilityDb >= -14)) &&
      q.primary.confidence >= 0.34,
  );
  const isExpert = part.rule.d === 'expert';
  for (const [i, a] of events.entries()) {
    if (isExpert && !part.removed.has(a.t)) {
      for (const first of a.sustained) {
        if (first.end - a.t > 1450) continue;
        for (let j = i + 1; j < events.length; j++) {
          const b = events[j];
          if (!b || b.t > first.end - 85) break;
          if (!isInRange(b.t - a.t, 139, 1.75 * a.beat)) continue;
          for (const second of b.sustained) {
            if (first.voice === second.voice) continue;
            if (
              first.voice !== 'vocal' &&
              second.voice !== 'vocal' &&
              first.voice !== 'melody' &&
              second.voice !== 'melody'
            )
              continue;
            const tail = Math.min(second.end, b.t + Math.max(b.minimum, Math.round(1.45 * b.beat)));
            const release = Math.min(first.end, tail - 120);
            if (release - a.t < a.minimum || release - b.t < 85) continue;
            figures.push({
              role: 'sustain',
              events: [a, b],
              width: [1, 1],
              score: 0.62 * a.salience + 0.74 * b.salience + 0.75 + (first.end - b.t) / a.beat,
              tails: [release, tail],
            });
          }
        }
      }
      const sustained = a.sustained.filter((h) => h.voice === 'vocal' || h.voice === 'melody');
      const voices = new Set(sustained.map((h) => h.voice));
      if (voices.size >= 2) {
        const end = Math.min(
          ...Array.from(voices, (v) =>
            Math.max(...sustained.filter((h) => h.voice === v).map((h) => h.end)),
          ),
        );
        const tail = Math.min(end, a.t + Math.max(a.minimum, Math.round(a.beat * 2)));
        figures.push({
          role: 'sustain',
          events: [a],
          width: [2],
          score: a.salience + 1.3 + (tail - a.t) / a.beat,
          tails: [tail],
        });
      }
    }
    repeated(events, i, part, figures);
  }
  calls(events, part, figures);
  return figures;
}

function routes(f: Figure, rule: Limits) {
  const one = rule.shapes[1] ?? [],
    both = rule.shapes[2] ?? [];
  const list: Fingering[][] = [];
  switch (f.role) {
    case 'lead-in':
    case 'repetition':
      for (const g of one)
        if (f.role !== 'lead-in' || rule.k !== 5 || g.center !== 2)
          list.push(f.events.map(() => g));
      break;
    case 'sustain':
      if (f.events.length === 2) {
        for (const x of one)
          for (const y of one) {
            if ((2 * x.center - rule.k + 1) * (2 * y.center - rule.k + 1) < 0) list.push([x, y]);
          }
        break;
      }
      for (const g of both)
        if (g.left === 1 && g.lanes.every((l) => 2 * l !== rule.k - 1)) list.push([g]);
      break;
    case 'exchange':
      for (const a of both)
        for (const b of both) {
          if (a.mask & b.mask || a.left + b.left !== 2 || (rule.d === 'hard' && a.left !== 1))
            continue;
          list.push([a, b, a, b]);
        }
      break;
    case 'chord pulse':
      for (const g of one) {
        const neighbors = both.filter((h) => h.left === 1 && !!(h.mask & g.mask));
        for (const a of neighbors)
          for (const b of neighbors) {
            if (a.mask === b.mask) continue;
            let isFirst = true;
            const line = f.width.map((w) => {
              if (w === 1) return g;
              const other = isFirst ? a : b;
              isFirst = false;
              return other;
            });
            list.push(line);
          }
      }
      break;
  }
  const target = (p: Fingering[]) =>
    p.reduce((sum, g, j) => {
      const q = f.events[j];
      return (
        sum +
        getDistance(g.center / (rule.k - 1), q?.color ?? 0.5) +
        Number(q?.voices.has('bass') && g.left === 0)
      );
    }, 0);
  return list
    .map((path) => ({
      path,
      cost: target(path),
    }))
    .sort((a, b) => a.cost - b.cost);
}

function window(rows: readonly Strike[], part: Part, f: Figure) {
  const a = requireDefined(f.events[0], 'Missing first sound'),
    b = requireDefined(f.events.at(-1), 'Missing last sound');
  const end = f.tails.at(-1) ?? 0;
  const start = rows.findIndex((q) => q.timeMs > a.t - part.rule.min);
  if (start < 0) return;
  let stop = start;
  let cost = 0;
  const until = Math.max(
    b.t + part.rule.min,
    end + (f.role === 'sustain' && f.events.length === 2 ? 0 : 120),
  );
  while (stop < rows.length) {
    const row = requireDefined(rows[stop], 'Missing passage head');
    if (row.timeMs >= until) break;
    if (row.width >= 3 || part.anchors.has(row.timeMs)) return;
    if (part.active.has(row.timeMs)) cost += 4.2;
    if (
      row.hasHold &&
      !(end && (row.timeMs === b.t || (f.role === 'sustain' && row.timeMs === a.t)))
    )
      return;
    if (!f.events.some((q) => q.t === row.timeMs)) {
      const q = part.lookup.get(row.timeMs);
      if (
        (q?.isBurst || row.isFixedPhrase) &&
        !(
          f.role === 'exchange' &&
          f.events.some((z) => getDistance(z.t, row.timeMs) <= 100 && z.voices.has('vocal'))
        )
      )
        return;
      if (
        q?.parts.some(
          (a) =>
            ['snare', 'kick', 'bass', 'tom'].includes(a.voice) &&
            a.confidence >= 0.48 &&
            a.audibilityDb >= -15,
        )
      )
        cost += 5.1;
      cost += 0.88 + 0.45 * Number(row.width === 2) + (q?.salience ?? 0) * 0.19;
    } else cost -= 0.5;
    stop++;
  }
  if (f.role === 'sustain' && f.events.length === 2 && stop - start > 4) return;
  if (stop - start > f.events.length + 3) return;
  const first = rows[start - 1];
  if (first?.fixed.some((n) => n.type === 'hold' && n.endTimeMs > a.t)) return;
  return {
    start,
    stop,
    cost,
  };
}

function play(rows: Strike[], part: Part, figure: Figure) {
  const slice = window(rows, part, figure);
  if (!slice) return false;
  const { start, stop } = slice;
  const { rule } = part;
  for (const { path } of routes(figure, rule)) {
    const phrase = figure.events.map((q, i) =>
      transcribe(q, requireDefined(path[i], 'Missing voice'), rule, figure.tails[i]),
    );
    if (!replacePhrase(rows, part, start, stop - start, phrase)) continue;
    for (let j = 0; j < phrase.length; j++) {
      const r = rows[start + j];
      if (r)
        rows[start + j] = {
          ...r,
          isFixedPhrase: figure.role !== 'exchange',
        };
    }
    track(part, figure.role, figure.events, true);
    return true;
  }
  return false;
}

export function playFigures(rows: Strike[], part: Part) {
  const found = techniques(rows, part);
  const figures = propose(part);
  const used: number[] = [];
  for (const kind of ['sustain', 'lead-in', 'chord pulse', 'repetition', 'exchange']) {
    if (found.has(kind)) continue;
    if (kind === 'exchange' && part.rule.duetLimit < Math.max(7, Math.floor(rows.length / 22)))
      continue;
    const options = figures
      .flatMap((f) => {
        const a = f.events[0];
        if (!a || f.role !== kind) return [];
        if (used.some((t) => getDistance(t, a.t) < 2100)) return [];
        const w = window(rows, part, f);
        if (!w) return [];
        return [
          {
            f,
            value: f.score - w.cost,
          },
        ];
      })
      .sort((a, b) => b.value - a.value);
    for (const { f } of options.slice(0, 38)) {
      if (!play(rows, part, f)) continue;
      used.push(f.events[0]?.t ?? 0);
      found.add(f.role);
      if (kind === 'chord pulse') found.add('repetition');
      break;
    }
  }
}
