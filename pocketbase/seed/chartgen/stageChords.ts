import { tuneIntervals, followPitch } from './stageContour.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import type { Chart, Note } from '../../../src/rhythm/types.js';
import type { DifficultyLimits } from './calibration.js';
import type { ChartTimeline } from './beatGrid.js';
import {
  measureGaps,
  shortLoops,
  tripleReturns,
  readPatterns,
  familiarRuns,
  changeKeys,
  type Strike,
  type Library,
} from './stagePatterns.js';
import { editable, limits, type Limits, noCrowding } from './stageEdits.js';
import type { Cue } from './stageListening.js';
import { preserve } from './stageRepertoire.js';
import { fingering, finishPerformance } from './stageRevision.js';
import { playCounterpoint, listenForFigures } from './stageCounterpoint.js';
import {
  keepsLine,
  hear,
  separate,
  coverRange,
  type LimitRelease,
  type VoiceLine,
} from './stageRoles.js';
import { phrases, subdivisions, varyTrills } from './stageTrills.js';
import { accents, fastPhrases } from './stageContext.js';
import { salience, select, solo, colorAccents } from './stageChordVoicing.js';
import {
  penalties,
  settle,
  evenHands,
  assignThumbs,
  distribute,
  reconnect,
} from './stageChordHands.js';
import {
  fitPulses,
  cadenceEdits,
  cadenceRepair,
  restartPhrase,
  unbrokenRun,
  phraseBreath,
} from './stageChordRhythm.js';

export function releaseHandoffs(rows: readonly Strike[]) {
  const onsets = new Set(rows.map((r) => r.timeMs));
  return new Set(
    rows
      .filter((r) => r.fixed.some((n) => n.type === 'hold' && onsets.has(n.endTimeMs)))
      .map((r) => r.timeMs),
  );
}

function protect(
  rows: readonly Strike[],
  timeline: ChartTimeline,
  lines: readonly VoiceLine[],
  rule: Limits,
) {
  const steps = subdivisions(rows, timeline);
  const fast = subdivisions(rows, timeline, 0.3);
  const zones = [...phrases(rows, steps), ...accents(rows, steps, fast)];
  const lock = new Set<number>();
  const clock = new Set<number>();
  const must = new Set<number>();
  const finger = Array<number>(rows.length).fill(0);
  for (const span of zones) {
    if (span.kind === 'paired stream' || span.kind === 'ensemble stream') {
      const picked = rows
        .slice(span.at, span.end)
        .flatMap((r, j) => (r.width === 2 ? [span.at + j] : []));
      picked.sort(
        (a, b) =>
          requireDefined(rows[b], 'Missing playable row').sound.power -
          requireDefined(rows[a], 'Missing playable row').sound.power,
      );
      const count = span.kind === 'paired stream' ? 2 : 1;
      for (let j = 0; j < count && j < picked.length; j++) {
        const index = picked.find((x) => !must.has(x));
        if (picked.filter((x) => must.has(x)).length >= count || index === undefined) break;
        must.add(index);
      }
    }
    for (let j = span.at; j < span.end; j++) {
      lock.add(j);
      clock.add(j);
      if (rows[j]?.width === 2 && !span.kind.endsWith('stream')) must.add(j);
    }
  }
  for (const [i, r] of rows.entries()) {
    if (r.hasHold || r.width >= 3) {
      lock.add(i);
      clock.add(i);
      if (r.width === 2) must.add(i);
    }
    if (r.hasHold) {
      for (const n of r.fixed) {
        if (n.type !== 'hold') continue;
        let j = i + 1;
        while ((rows[j]?.timeMs ?? Infinity) < n.endTimeMs) {
          clock.add(j);
          lock.add(j);
          j++;
        }
        if (j === i + 2 && rows[i + 1]?.width === 2) must.add(i + 1);
      }
    }
    for (const line of lines) {
      if (!isInRange(r.timeMs, line.times[0] ?? 0, line.times.at(-1) ?? 0)) continue;
      lock.add(i);
      clock.add(i);
      if (line.times.includes(r.timeMs)) finger[i] = (finger[i] ?? 0) | (1 << line.lane);
      else if (r.width === 2) must.add(i);
    }
    if (steps[i - 1]) {
      const b = rows[i - 1];
      const overlap = r.grip.mask & (b?.grip.mask ?? 0);
      if (overlap) {
        finger[i] = (finger[i] ?? 0) | overlap;
        finger[i - 1] = (finger[i - 1] ?? 0) | overlap;
        lock.add(i);
        lock.add(i - 1);
        clock.add(i);
        clock.add(i - 1);
      }
    }
    if (fast[i] && (fast[i - 1] || fast[i + 1])) {
      clock.add(i);
      clock.add(i + 1);
      if (!fast[i - 1]) clock.add(i - 1);
      if (!fast[i + 1]) clock.add(i + 2);
    }
    if (r.width === 1 && !r.hasHold && i + 5 <= rows.length) {
      const swing = rows.slice(i, i + 5);
      const a = requireDefined(swing[1], 'Missing upbeat').timeMs - r.timeMs;
      const b = requireDefined(swing[2], 'Missing response').timeMs - r.timeMs - a;
      if (
        isInRange(Math.max(a, b) / Math.min(a, b), 1.42, 2.52) &&
        Math.min(a, b) >= 92 &&
        Math.max(a, b) <= 500 &&
        swing.every((v, j) => {
          if (v.hasHold || v.width !== 1) return false;
          if (!j) return true;
          const prev = requireDefined(swing[j - 1], 'Missing pickup');
          const gap = j % 2 ? a : b;
          return (
            v.grip.left !== prev.grip.left &&
            getDistance(v.timeMs - prev.timeMs, gap) <= Math.max(24, gap * 0.18)
          );
        })
      ) {
        for (let n = i; n < i + 5; n++) {
          lock.add(n);
          clock.add(n);
        }
      }
    }
    const k = rule.k;
    const start = r.grip.center;
    if (r.width === 1 && (start === 0 || start === k - 1) && steps[i] && i + k <= rows.length) {
      const line = rows.slice(i, i + k);
      if (line.every((n, j) => n.width === 1 && (j === 0 || steps[i + j - 1]))) {
        const shape = line.map((q) => getDistance(q.grip.center, start));
        if (shape.every((v, n) => v === n) || (k === 4 && shape.join('') === '0213')) {
          for (let j = i; j < i + k; j++) {
            clock.add(j);
            lock.add(j);
          }
        }
      }
    }
  }
  for (const [start, end] of fastPhrases(rows, fast)) {
    for (let j = start; j < end; j++) {
      clock.add(j);
      lock.add(j);
    }
  }
  for (const [i, v] of finger.entries()) {
    if (v & (v - 1)) must.add(i);
    if (!v || rows[i]?.width !== 2) continue;
    for (const sign of [-1, 1])
      if ((rows[i + sign]?.width ?? 0) >= 3 && (finger[i + 2 * sign] ?? 0) & v) must.add(i);
  }
  return {
    lock,
    must,
    finger,
    clock,
  };
}

export function leftThumb(rows: readonly Strike[], rule: Limits): number[] {
  return rule.k === 5
    ? rows
        .filter(
          (r) => r.grip.lanes.includes(2) && r.grip.left > r.grip.lanes.filter((l) => l < 2).length,
        )
        .map((r) => r.timeMs)
    : [];
}

function attempt(
  guide: readonly Strike[],
  chart: Chart,
  source: Map<number, Cue>,
  lines: readonly VoiceLine[],
  calibration: DifficultyLimits,
  timeline: ChartTimeline,
  library: Library,
  release: LimitRelease,
  pass: number,
) {
  const rule = limits(chart, calibration);
  rule.isFinal = true;
  const prefix = layoutKey(chart);
  const guards = protect(guide, timeline, lines, rule);
  const weight = guide.map((r) => {
    const q = source.get(r.timeMs);
    const score = salience(r, q);
    if (!pass || !q) return score;
    const hasLift = [
      q.sound.touch?.isPeak,
      q.voices.has('vocal'),
      q.voices.has('kick'),
      q.voices.has('bass'),
      q.sound.hasHarmony,
      q.sound.event.isAccent,
    ][pass % 6];
    return score + Number(!!hasLift) * 0.88 + 0.36 * (pass % 5);
  });
  const keep = select(guide, source, rule, guards.must, weight, pass);
  let rows = guide.slice();
  for (const [i, r] of rows.entries()) {
    if (r.width === 2 && !guards.must.has(i))
      rows[i] = solo(rows, i, r, source, rule, guards.finger[i] ?? 0);
  }

  for (const i of keep) {
    const selected = guide[i];
    if (selected?.width === 2) rows[i] = selected;
  }

  const options = {
    rule,
    prefix,
    library,
    sounds: Array.from(source.values(), (q) => q.sound),
    isFixedRhythm: true,
    parts: new Map(Array.from(source, ([t, q]) => [t, hear(q)] as const)),
  };
  rule.originalHeads = rows.length;
  rule.duetLimit = 0;
  const frozen = new Set(guide.filter((_, i) => guards.lock.has(i)).map((r) => r.timeMs));
  rows = rows.map((r, i) => ({
    ...r,
    isFixedPhrase: guards.clock.has(i),
  }));
  const needed = new Set(
    Array.from(guards.must, (i) => requireDefined(guide[i], 'Missing playable row').timeMs),
  );
  if (pass >= 2) rows = restartPhrase(rows, options, source, pass, frozen);
  const protects = preserve(guide, rule.k, timeline);
  const holdNotes = new Map(
    guide.flatMap((r) =>
      r.fixed.filter((h) => h.type === 'hold').map((h) => [h.timeMs, h.endTimeMs] as const),
    ),
  );
  const valid = (v: readonly Strike[]) =>
    lines.every((l) => keepsLine(v, l)) &&
    protects(v).length === 0 &&
    v.filter(
      (r) =>
        r.hasHold &&
        r.fixed.some((h) => h.type === 'hold' && holdNotes.get(h.timeMs) === h.endTimeMs),
    ).length === holdNotes.size;
  rows = fitPulses(rows, guide, source, options, needed, frozen, release, pass, valid);
  if (rule.d !== 'easy')
    rows = cadenceEdits(
      rows,
      options,
      source,
      guide,
      needed,
      valid,
      {
        easy: 3,
        normal: 3,
        hard: 7,
        expert: 9,
      }[rule.d],
    );
  rows = measureGaps(rows);
  if (pass < 2) colorAccents(rows, guide, source, options, needed, valid);
  const reflow = rows.slice();
  rows = rows.map((r) => ({
    ...r,
    isFixedPhrase: frozen.has(r.timeMs),
  }));
  if (pass > 0 && pass % 3 === 1) playCounterpoint(rows, source, rule);
  separate(rows, options, source, release, true);
  playCounterpoint(rows, source, rule);

  if (pass > 0 && valid(reflow) && !valid(rows))
    rows = reflow.map((r) => ({
      ...r,
      isFixedPhrase: frozen.has(r.timeMs),
    }));
  if (pass > 1) {
    const singles = rule.shapes[1] ?? [];
    for (let i = 0; i < rows.length; i++) {
      const r = requireDefined(rows[i], 'Missing playable row');
      if (r.width !== 1 || r.isFixedPhrase || !editable(rows, i)) continue;
      if ((i + pass) % (3 + (pass % 4))) continue;
      const x = Math.round((r.sound.touch?.register ?? r.sound.touch?.point ?? 0.5) * (rule.k - 1));
      const g = singles[(x + pass + i) % singles.length];
      if (!g) continue;
      rows[i] = changeKeys(r, g, rule.k);
      if (!noCrowding(rows, i, rule, false)) rows[i] = r;
    }
  }
  if (pass < 2) {
    if (rule.k === 4 && !rule.simple)
      tuneIntervals(rows, guide, source, options, valid, frozen, true);
    rows = followPitch(rows, source, rule.k);
  }
  if (rule.d === 'easy')
    coverRange(
      rows,
      {
        rows: guide.slice(),
        source,
      },
      options,
    );
  if (rule.simple && (rule.d === 'easy' || pass % 2 === 1)) rows = fingering(rows, options);
  rows = fingering(rows, options, true);
  if (penalties(rows, options).some((v) => v.cost)) {
    rows = rows.map((r) => ({
      ...r,
      isFixedPhrase: frozen.has(r.timeMs),
    }));
    rows = settle(rows, guide, options, source, needed, valid);
    if (penalties(rows, options).some((v) => v.cost)) {
      const relaxed = rows.map((r) => ({
        ...r,
        isFixedPhrase: r.hasHold || r.width >= 3,
      }));
      rows = settle(relaxed, guide, options, source, needed, valid);
    }
  }
  if (penalties(rows, options).some((x) => x.cost))
    rows = cadenceRepair(rows, guide, options, source, valid);
  rows = measureGaps(rows);
  if (!penalties(rows, options).some((q) => q.cost) && valid(rows))
    evenHands(rows, guide, source, options, valid);
  reconnect(rows, source, options, valid);
  tuneIntervals(rows, guide, source, options, valid, frozen);
  distribute(rows, guide, source, options, valid);
  rows = phraseBreath(rows, guide, options, source, valid);
  assignThumbs(rows, rule);
  const trialBook = new Map(library.trills);
  trialBook.set(prefix, new Set(library.trills.get(prefix) ?? []));
  const conflicts = varyTrills(
    rows,
    timeline,
    {
      ...options,
      library: {
        ...library,
        trills: trialBook,
      },
      respectsPulse: valid,
      anchoredHolds: releaseHandoffs(rows),
    },
    (trial) => fingering(trial, options, true),
    listenForFigures(rows, source, rule),
  );
  const costs: [string, number][] = [];
  const check = (name: string, cost: number) => {
    if (cost) costs.push([name, cost]);
  };
  check('context', conflicts);
  check('unbroken', Number(unbrokenRun(rows) >= 0));
  protects(rows).forEach((issue) => check('lost-' + issue, 1));
  for (const type of ['lanes', 'hands', 'rhythm', 'triple', 'approach'] as const) {
    const v = readPatterns(library, prefix, type, rows);
    check(type, v.cost);
  }
  (['fingers', 'sides', 'width'] as const).forEach((type) =>
    check(type, shortLoops(rows, type).cost),
  );
  check('familiar', familiarRuns(rows, rule.simple).cost);
  check('return', tripleReturns(rows, true).cost);
  check('lines', lines.filter((l) => !keepsLine(rows, l)).length);
  const n0 = guide.filter((r) => r.width === 2).length;
  const n1 = rows.filter((r) => r.width === 2).length;
  check('over', Number((n0 > 0 && n1 >= n0) || n1 * guide.length > n0 * rows.length));
  check('hold', Number(!valid(rows) && !costs.length));
  return {
    chart: {
      ...chart,
      notes: playNotes(rows),
    },
    rows,
    centerLeft: leftThumb(rows, rule),
    costs,
    signatures: requireDefined(trialBook.get(prefix), 'Missing phrase set'),
  };
}

export function arrangeChords(
  guide: readonly Strike[],
  chart: Chart,
  source: Map<number, Cue>,
  lines: readonly VoiceLine[],
  calibration: DifficultyLimits,
  timeline: ChartTimeline,
  library: Library,
  release: LimitRelease,
) {
  const prefix = layoutKey(chart);
  const isTooShort =
    (chart.difficulty === 'hard' || chart.difficulty === 'expert') &&
    Math.floor((guide.length - 3) * 0.95) < 50;
  if (guide.length < 24 || (isTooShort && guide.every((r) => r.width !== 2))) {
    const rule = limits(chart, calibration);
    rule.isFinal = true;
    const rows = guide.slice();
    const result = finishPerformance(
      chart,
      rows,
      {
        rule,
        prefix,
        library,
        sounds: [],
        isFixedRhythm: true,
      },
      timeline,
    );
    return {
      ...result,
      centerLeft: leftThumb(rows, rule),
    };
  }
  const take = (pass: number) =>
    attempt(guide, chart, source, lines, calibration, timeline, library, release, pass);
  let result = take(0);
  const score = (r: ReturnType<typeof take>) =>
    r.costs.reduce((s, [k, z]) => s + z + (k.startsWith('lost') ? 100 : 0), 0);
  for (let i = 1; !isTooShort && result.costs.length && i < 10; i++) {
    const trial = take(i);
    if (score(trial) < score(result)) result = trial;
  }
  (['lanes', 'hands', 'rhythm', 'triple', 'approach'] as const).forEach((type) =>
    readPatterns(library, prefix, type, result.rows).commit(),
  );
  library.trills.set(prefix, result.signatures);
  return result;
}

export function layoutKey(chart: Chart) {
  return 'reduced' + String(chart.laneCount) + chart.difficulty;
}

export function playNotes(rows: readonly Strike[]) {
  return rows.flatMap((r): readonly Note[] =>
    r.hasHold
      ? r.fixed
      : r.grip.lanes.map((lane) => ({
          lane,
          timeMs: r.timeMs,
          type: 'tap',
        })),
  );
}
