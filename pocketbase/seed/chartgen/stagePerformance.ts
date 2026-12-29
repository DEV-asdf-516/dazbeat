import { hasElapsed } from '../../../src/time.js';
import { playPairs } from './stageRuns.js';
import { subdivisions, phrases } from './stageTrills.js';
import { accents } from './stageContext.js';
import { playPickups } from './stageBreaths.js';
import { ornament } from './stageOrnaments.js';
import { varyPhrases } from './stagePhrases.js';
import { singLongNotes, connection, voiceDuets } from './stageDialogue.js';
import { playFigures } from './stagePassages.js';
import { getDistance } from '../../../src/range.js';
import type { ChartTimeline } from './beatGrid.js';
import type { StageMusic } from './stageSound.js';
import { finishPerformance, breakClosure, fingering, retrySimple } from './stageRevision.js';
import {
  readPatterns,
  shortLoops,
  measureGaps,
  familiarRuns,
  tripleReturns,
  changeKeys,
  type Library,
  type Strike,
} from './stagePatterns.js';
import { noCrowding, type Options } from './stageEdits.js';
import {
  listenToSong,
  clearWindow,
  type Sketch,
  type Part,
  type SongCues,
  family,
} from './stageListening.js';
import {
  phraseAccents,
  voiceClimax,
  balanceDuets,
  refineDuets,
  listenForReplies,
} from './stageOrchestra.js';
import { rhythm, reworkBar } from './stageCadence.js';

function playLine(rows: Strike[], part: Part) {
  const { rule: kinds, lookup } = part;
  const k = kinds.k;
  const counts = Array<number>(k).fill(0);
  rows.forEach((q) => q.grip.lanes.forEach((lane) => (counts[lane] = (counts[lane] ?? 0) + 1)));
  for (const [i, r] of rows.entries()) {
    if (!clearWindow(rows, part, i) || r.width !== 1) continue;
    const q = lookup.get(r.timeMs);
    if (!q) continue;
    const a = rows[i - 1],
      b = rows[i + 1];
    if (!kinds.simple) {
      if (!a || !b || a.hasHold || b.hasHold || a.width > 2 || b.width > 2) continue;
      if (Math.min(r.timeMs - a.timeMs, b.timeMs - r.timeMs) < 145) continue;
      if (r.grip.mask & (a.grip.mask | b.grip.mask) && !hasElapsed(a.timeMs, b.timeMs, 645))
        continue;
      const run = rows.slice(Math.max(0, i - 4), i + 5);
      if (
        run.some(
          (e, j) =>
            j >= 3 &&
            e.grip.mask === run[j - 2]?.grip.mask &&
            run[j - 1]?.grip.mask === run[j - 3]?.grip.mask,
        )
      )
        continue;
    }
    const earlier = a?.width === 1 ? lookup.get(a.timeMs) : undefined;
    const later = b?.width === 1 ? lookup.get(b.timeMs) : undefined;
    const aim = (family(q) === 'bass' && k === 5 ? 0.5 : q.color) * (k - 1);
    const value = (lane: number) => {
      const reg = family(q) === 'drums' ? 0.68 : 0.93;
      const trend =
        connection(earlier, q, a?.grip.center ?? 0, lane, k) +
        connection(q, later, lane, b?.grip.center ?? 0, k);
      const repeat = Number(a?.grip.center === lane) + Number(b?.grip.center === lane);
      return trend - reg * getDistance(lane, aim) - repeat * 0.84 - 0.12 * (counts[lane] ?? 0);
    };
    let best = value(r.grip.center) + (kinds.simple ? 0.65 : 1.48);
    let winner = r;
    for (const g of kinds.shapes[1] ?? []) {
      if (
        g.mask === r.grip.mask ||
        (counts[r.grip.center] ?? 0) < 3 ||
        (counts[g.center] ?? 0) > (counts[r.grip.center] ?? 0) + 5
      )
        continue;
      if (
        !kinds.simple &&
        [a, b].some((e) => e && !!(e.grip.mask & g.mask) && getDistance(e.timeMs, q.t) < 320)
      )
        continue;
      const strength = value(g.center);
      if (strength <= best) continue;
      rows[i] = changeKeys(r, g, k);
      if (noCrowding(rows, i, kinds, false)) {
        best = strength;
        winner = rows[i] ?? winner;
      }
    }
    rows[i] = winner;
    counts[r.grip.center] = (counts[r.grip.center] ?? 0) - 1;
    counts[winner.grip.center] = (counts[winner.grip.center] ?? 0) + 1;
  }
}

export function perform(
  sketch: Sketch,
  music: StageMusic,
  timeline: ChartTimeline,
  end: number,
  library: Library,
  pool: SongCues,
) {
  const part = listenToSong(sketch, music, timeline, end, pool);
  const { rule, cues } = part;
  const prefix = 'live' + String(rule.k) + rule.d;
  const options: Options = {
    rule,
    prefix,
    library,
    sounds: cues.map((q) => q.sound),
  };
  let rows = sketch.rows.slice();
  voiceClimax(rows, part);
  if (rows.length >= 24) {
    refineDuets(rows, part);
    listenForReplies(rows, part);
    playPickups(rows, part);
    playLine(rows, part);
    voiceDuets(rows, part);
    if (rule.simple) singLongNotes(rows, part);
    if (!rule.simple) {
      if (
        rule.d === 'expert' &&
        rule.k === 6 &&
        !accents(rows, subdivisions(rows, timeline), subdivisions(rows, timeline, 0.3)).some(
          (p) => p.kind === 'paired stream',
        )
      )
        playPairs(rows, part);
      playFigures(rows, part);
      ornament(rows, part);
      phraseAccents(rows, part);
    }
    balanceDuets(rows, part);
    if (!rule.simple) {
      const steps = subdivisions(rows, timeline);
      const spans = [
        ...phrases(rows, steps),
        ...accents(rows, steps, subdivisions(rows, timeline, 0.3)),
      ];
      const locked = new Set<string>();
      for (const span of spans) {
        const id = span.kind + String(span.width);
        if (locked.has(id) || span.end - span.at > 7) continue;
        locked.add(id);
        for (let i = span.at; i < span.end; i++) {
          const r = rows[i];
          if (r)
            rows[i] = {
              ...r,
              isFixedPhrase: true,
            };
        }
      }
    }
    rows = measureGaps(rows);
    const start = rows.slice();
    rows = rhythm(rows, options, 0);
    if (readPatterns(library, prefix, 'rhythm', rows).cost) rows = reworkBar(rows, options);
    if (rule.simple) {
      const cost = (line: Strike[]) => readPatterns(library, prefix, 'rhythm', line).cost;
      if (cost(rows)) {
        for (const mode of [1, 2, 3, 4]) {
          const alternative = rhythm(start, options, mode);
          if (cost(alternative) < cost(rows)) rows = alternative;
          if (!cost(rows)) break;
        }
      }
    }
    if (!rule.simple) phraseAccents(rows, part);
    varyPhrases(rows, part, options);
    rows = fingering(rows, options);
    if (rule.d === 'easy') rows = retrySimple(rows, start, options);
    else rows = breakClosure(rows, options);
    if (familiarRuns(rows, rule.simple).cost) {
      rows = fingering(rows, options, true);
      if (rule.d === 'easy') rows = retrySimple(rows, start, options, true);
      else rows = breakClosure(rows, options, true);
    }
    if (tripleReturns(rows, rule.isFinal).cost) {
      const i = rows.findIndex((r) => r.width >= 3);
      const p = rows[i];
      if (p) {
        const g = rule.shapes[1]?.find(
          (g) => !!(p.grip.mask & g.mask) && g.left <= p.grip.left && g.right <= p.grip.right,
        );
        if (g && !p.hasHold) {
          rows[i] = changeKeys(p, g, rule.k);
          rule.solos.add(p.timeMs);
          rows = breakClosure(fingering(rows, options, true), options, true);
        }
      }
    }
    if (!rule.simple && (shortLoops(rows, 'fingers').cost || shortLoops(rows, 'sides').cost)) {
      const swing = new Set(sketch.rows.filter((r) => r.isFixedPhrase).map((r) => r.timeMs));
      rows = rows.map((r) => ({
        ...r,
        isFixedPhrase: swing.has(r.timeMs),
      }));
      rows = breakClosure(fingering(rows, options, true), options, true);
    }
    for (let retry = 0; retry < 4; retry++) {
      const isTrimmed = balanceDuets(rows, part);
      if (!isTrimmed && !readPatterns(library, prefix, 'rhythm', rows).cost) break;
      rows = rhythm(rows, options, 0);
      if (readPatterns(library, prefix, 'rhythm', rows).cost) rows = reworkBar(rows, options);
      rows = breakClosure(fingering(rows, options, true), options, true);
    }
  }
  const result = finishPerformance(sketch.chart, rows, options, timeline);
  const wide = rows.filter((r) => r.width >= 3);
  const duets = rows.filter((r) => r.width === 2);
  const limit = Math.min(1, sketch.rows.filter((r) => r.width >= 3).length);
  if (wide.length > limit) result.costs.push(['wide', wide.length - limit]);
  const allowance = Math.floor(
    rule.duetLimit * Math.min(1, rows.length / Math.max(1, rule.originalHeads)),
  );
  if (duets.length > allowance) result.costs.push(['duets', duets.length - allowance]);
  const substitutions = duets.filter((r) => rule.solos.has(r.timeMs)).length;
  if (substitutions) result.costs.push(['replaced accents', substitutions]);
  const indexed = new Map(rows.map((r) => [r.timeMs, r]));
  const plan = part.plans
    .filter((p) => {
      if (!p.onsets.every((t) => indexed.has(t))) return false;
      const first = indexed.get(p.startMs);
      if (!first) return false;
      if (p.role === 'climax') return first.width >= 3;
      if (p.role === 'sung line' || p.role === 'sustain' || p.role === 'lead-in')
        return indexed.get(p.endMs)?.hasHold;
      if (p.role === 'alternating voices' || p.role === 'exchange') {
        const second = indexed.get(p.onsets[1] ?? -1);
        return (
          second &&
          p.onsets.every((t, i) => indexed.get(t)?.grip.mask === (i % 2 ? second : first).grip.mask)
        );
      }
      return true;
    })
    .sort((a, b) => a.startMs - b.startMs);
  return {
    ...result,
    plan,
    source: part.lookup,
  };
}
