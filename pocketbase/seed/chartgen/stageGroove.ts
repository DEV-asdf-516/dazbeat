import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { isInRange, getDistance } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import type { Note } from '../../../src/rhythm/types.js';
import type { ChartTimeline } from './beatGrid.js';
import type { Calibration } from './calibration.js';
import { findChartViolations } from './chartReview.js';
import { measureFullLoad, rateFullLevels } from './fullLevel.js';
import { leftThumb, playNotes } from './stageChords.js';
import { accents } from './stageContext.js';
import { listenForFigures } from './stageCounterpoint.js';
import { limits, type Limits } from './stageEdits.js';
import { changeKeys, measureGaps, type Strike } from './stagePatterns.js';
import { compareHands } from './stageRecovery.js';
import { preserve } from './stageRepertoire.js';
import type { performStages } from './stageScore.js';
import { nearestOriginal, type Anchor } from './stageStemWindows.js';
import { playResponses } from './stageResponses.js';
import { fitTiming } from './stageTiming.js';
import { phrases, subdivisions } from './stageTrills.js';

type Performance = ReturnType<typeof performStages>[number];
type ChartPart = Performance['charts'][number];
interface Source {
  readonly anchors: ReadonlyMap<number, Anchor>;
  readonly timeline: ChartTimeline;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
}

function strikes(part: ChartPart, rule: Limits, source: Source) {
  const groups = new Map<number, Note[]>();
  for (const n of part.chart.notes) {
    const group = groups.get(n.timeMs);
    if (group) group.push(n);
    else groups.set(n.timeMs, [n]);
  }
  const thumb = new Set(part.centerLeft);
  const result: Strike[] = [];
  for (const [timeMs, group] of groups) {
    const mask = group.reduce((bits, n) => bits | (1 << n.lane), 0);
    const left =
      group.filter((n) => n.lane < Math.floor(rule.k / 2)).length + Number(thumb.has(timeMs));
    const grip = requireDefined(
      rule.shapes[group.length]?.find((g) => g.mask === mask && g.left === left),
      'Invalid fingering',
      timeMs,
    );
    const hasHold = group.some((n) => n.type === 'hold');
    result.push(
      changeKeys(
        {
          timeMs,
          sound: requireDefined(source.anchors.get(timeMs), 'Missing original sound', timeMs).sound,
          isFixedPhrase: false,
          hasHold,
          fixed: hasHold ? group : [],
          grip,
          mirror: 0,
          hands: 0,
          reverse: 0,
          width: group.length,
          gap: 0,
        },
        grip,
        rule.k,
      ),
    );
  }
  return measureGaps(result);
}

function gestures(rows: readonly Strike[], rule: Limits, { anchors, timeline }: Source) {
  const step = subdivisions(rows, timeline);
  const shifted = new Map(
    rows.map((r) => [r.timeMs, requireDefined(anchors.get(r.sound.timeMs), 'Unknown part')]),
  );
  return [
    ...phrases(rows, step),
    ...accents(rows, step, subdivisions(rows, timeline, 0.3)),
    ...listenForFigures(rows, shifted, rule)(),
  ];
}

function laneError(rows: readonly Strike[], anchors: ReadonlyMap<number, Anchor>, k: number) {
  const scores = Array.from({ length: k }, () => ({
    stem: 0,
    fullStem: 0,
    original: 0,
    raw: 0,
    count: 0,
    close: 0,
    perfect: 0,
  }));
  for (const r of rows) {
    const a = requireDefined(anchors.get(r.sound.timeMs), 'Unknown clock');
    const fullStem = a.frontMs === null ? 50 : getDistance(r.timeMs, r.sound.timeMs + a.frontMs);
    const stem = Math.min(50, fullStem);
    const deviation = a.originalMs.length ? Math.abs(nearestOriginal(a.originalMs, r.timeMs)) : 0;
    const original = Math.min(50, deviation);
    for (const lane of r.grip.lanes) {
      const score = requireDefined(scores[lane], 'Missing lane');
      score.stem += stem;
      score.fullStem += fullStem;
      score.original += original;
      score.raw += deviation;
      score.count++;
      score.perfect += Number(deviation <= JUDGMENT_WINDOWS.perfectMs);
      score.close += Number(deviation <= JUDGMENT_WINDOWS.perfectMs / 2);
    }
  }
  return scores.map((s) => ({
    stem: s.stem / Math.max(1, s.count),
    fullStem: s.fullStem / Math.max(1, s.count),
    original: s.original / Math.max(1, s.count),
    raw: s.raw / Math.max(1, s.count),
    perfect: s.perfect,
    close: s.close,
    count: s.count,
  }));
}

function prepare(part: ChartPart, source: Source, calibration: Calibration) {
  const tuning = calibration.limits[part.difficulty];
  const rule = limits(part.chart, tuning);
  const rows = strikes(part, rule, source);
  function adjust(accept: (trial: readonly Strike[]) => boolean) {
    const { anchors, timeline } = source;
    const original = gestures(rows, rule, source);
    const keep = preserve(rows.slice(), rule.k, timeline);
    const valid = (trial: Strike[]) => {
      if (!accept(trial) || keep(trial).length) return false;
      const moves = gestures(trial, rule, source);
      return (
        moves.length === original.length &&
        moves.every((m, i) => m.signature === original[i]?.signature)
      );
    };
    const locked = new Set(
      part.phrasing
        .filter(
          (p) => p.role === 'alternating voices' || p.role === 'exchange' || p.role === 'sustain',
        )
        .flatMap((p) => p.onsets),
    );
    for (const line of part.lines ?? []) {
      for (const r of rows)
        if (isInRange(r.timeMs, line.times[0] ?? Infinity, line.times.at(-1) ?? -Infinity))
          locked.add(r.timeMs);
    }
    original.forEach((g) =>
      rows.slice(Math.max(0, g.at - 2), g.end + 2).forEach((r) => locked.add(r.timeMs)),
    );
    const draft = rows.slice();
    const before = laneError(draft, anchors, rule.k);
    const hasMaster = !!anchors.get(draft[0]?.timeMs ?? -1)?.originalMs.length;
    let protectedLanes = 0;
    const withinBudget = (trial: readonly Strike[], clock: ReadonlyMap<number, number>) => {
      const proposed = trial.map((r) => ({
        ...r,
        timeMs: clock.get(r.timeMs) ?? r.timeMs,
      }));
      return !drops(laneError(proposed, anchors, rule.k));
    };
    function drops(next: ReturnType<typeof laneError>) {
      return next.some((q, i) => {
        const p = requireDefined(before[i], 'Unknown key');
        return q.perfect * p.count < p.perfect * q.count || q.close * p.count < p.close * q.count;
      });
    }
    let { moves, fingers } = playResponses(rows, anchors, rule, new Set(locked), valid);
    let isFiltered = false;
    let start = rows;
    let final = fitTiming(rows, draft, anchors, rule, timeline, source, valid);
    for (;;) {
      const after = laneError(final, anchors, rule.k);
      if (hasMaster && !isFiltered && drops(after)) {
        const clock = new Map(final.map((r) => [r.sound.timeMs, r.timeMs]));
        start = draft.slice();
        const result = playResponses(
          start,
          anchors,
          rule,
          locked,
          (trial) => withinBudget(trial, clock) && valid(trial),
        );
        moves = result.moves;
        fingers = result.fingers;
        isFiltered = true;
        final = fitTiming(start, draft, anchors, rule, timeline, source, valid, protectedLanes);
        continue;
      }
      let loss = 0;
      let hasStemLoss = false;
      for (const [i, q] of after.entries()) {
        const p = requireDefined(before[i], 'Missing prior lane');
        if (q.stem > p.stem || q.fullStem > p.fullStem) hasStemLoss = true;
        if (hasMaster && (q.original >= p.original || q.raw >= p.raw)) loss |= 1 << i;
      }
      if (loss & ~protectedLanes) {
        protectedLanes |= loss;
        final = fitTiming(start, draft, anchors, rule, timeline, source, valid, protectedLanes);
        continue;
      }
      if (
        (hasStemLoss || loss || (hasMaster && drops(after))) &&
        (moves.length || fingers.length)
      ) {
        moves.length = 0;
        fingers.length = 0;
        start = draft;
        final = fitTiming(start, draft, anchors, rule, timeline, source, valid, protectedLanes);
        continue;
      }
      break;
    }
    if (final !== rows) rows.splice(0, rows.length, ...final);
    const timing = new Map(rows.map((r) => [r.sound.timeMs, r.timeMs]));
    const stamp = (t: number) => timing.get(t) ?? t;
    const notes = playNotes(rows);
    const chart = {
      ...part.chart,
      notes,
    };
    const faults = findChartViolations(
      notes,
      new Set(timing.values()),
      rule.d,
      rule.k,
      {
        ...tuning,
        minGapMs: rule.min,
      },
      0,
      'performance',
    );
    if (faults.length)
      throw new Error('Invalid stem arrangement ' + chart.songId + ' ' + JSON.stringify(faults));
    const details = part.arrangement && new Map(part.arrangement.map((d) => [d.timeMs, d]));
    const clock = rows.flatMap((r) =>
      r.timeMs === r.sound.timeMs
        ? []
        : [
            {
              sourceMs: r.sound.timeMs,
              timeMs: r.timeMs,
              part: anchors.get(r.sound.timeMs)?.part,
            },
          ],
    );
    return {
      ...part,
      chart,
      load: measureFullLoad(chart),
      hits: rows.length,
      centerLeft: leftThumb(rows, rule),
      phrases: part.phrases.map((p) => ({
        ...p,
        count: rows.filter((r) => r.timeMs >= p.startMs && r.timeMs < p.endMs).length,
      })),
      phrasing: part.phrasing.map((p) => ({
        ...p,
        startMs: stamp(p.startMs),
        endMs: stamp(p.endMs),
        onsets: p.onsets.map(stamp),
      })),
      figures: part.figures.map((f) => ({
        ...f,
        timeMs: stamp(f.timeMs),
      })),
      ...(details
        ? {
            lines: (part.lines ?? []).map((l) => ({
              ...l,
              times: l.times.map(stamp),
            })),
            arrangement: rows.map(({ sound, width, grip, timeMs }) => {
              const old = details.get(sound.timeMs);
              const cue = requireDefined(anchors.get(sound.timeMs), 'Missing sound');
              const attack = old ?? {
                role: 'answer',
                focus: sound.touch?.part,
                source: sound.touch?.layer,
                line: sound.touch?.shape,
                isDirected: sound.touch?.isDirected,
                base: 0,
                beat: cue.beatMs,
                accent: sound.event.isAccent,
                pulse: 0,
                instruments: [...new Set(cue.parts.map((a) => a.voice))],
                harmony: !!sound.hasHarmony,
                tones: sound.tones ?? 0,
                answer: true,
                weight: Math.round(sound.power * 100) / 100,
              };
              return {
                ...attack,
                timeMs,
                width,
                left: grip.left,
              };
            }),
          }
        : {}),
      stemReview: {
        protectedLanes,
        clock,
        moves,
        fingers,
      },
    };
  }
  return {
    rows,
    adjust,
  };
}

export function performWithStems(
  performances: readonly Performance[],
  sources: readonly Source[],
  calibration: Calibration,
) {
  type Final = ReturnType<ReturnType<typeof prepare>['adjust']>;
  const charts = performances.map((): Final[] => []);
  for (const i of performances[0]?.charts.keys() ?? []) {
    const parts = performances.map((s, j) =>
      prepare(
        requireDefined(s.charts[i], 'Missing mode'),
        requireDefined(sources[j], 'Missing stem data'),
        calibration,
      ),
    );
    if (performances.some((s) => s.charts[i]?.costs.length)) {
      for (const [j, p] of parts.entries()) {
        const original = p.rows.slice();
        const part = p.adjust(
          (trial) =>
            trial.length === original.length &&
            trial.every(
              (r, n) => original[n]?.gap === r.gap && original[n].grip.mask === r.grip.mask,
            ),
        );
        requireDefined(charts[j], 'Missing arrangement').push(part);
      }
      continue;
    }
    const compare = compareHands(
      parts.map((p) => p.rows),
      ['lanes', 'hands', 'rhythm', 'triple', 'approach'],
    );
    parts.forEach((p, j) =>
      compare(j, p.rows, (accept) => {
        requireDefined(charts[j], 'Missing arrangement').push(p.adjust(accept));
      }),
    );
  }
  return performances.map((s, j) => {
    const parts = requireDefined(charts[j], 'Missing performance');
    return {
      ...s,
      version: 'rhythm-30',
      charts: parts,
      levels: rateFullLevels(parts, 'performance'),
    };
  });
}
