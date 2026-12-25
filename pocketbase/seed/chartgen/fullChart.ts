import { getDistance } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Chart } from '../../../src/rhythm/types.js';
import { isEligibleAttack, type EventAttack } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { measureOnset, type MeasureContext } from './chartMetrics.js';
import { DENSITY_WINDOW_MS, DIFFICULTY_POLICY } from './chartPolicy.js';
import { findChartViolations } from './chartReview.js';
import { effort, handOf, voiceAnchors, voiceMotions } from './fullMotion.js';
import {
  assess,
  findImpacts,
  findPickups,
  hasSpace,
  indexRepeats,
  type Accent,
  type Performance,
} from './performance.js';
import { endMs, laneOf, tap, type Stroke, type Gesture } from './performanceMotion.js';
import { stageFullSustains, type SustainComparison } from './sustain.js';

export const FULL_VERSION = 'rhythm-16-preview.1';
export interface FullComparison extends Performance {
  readonly moves: SustainComparison['moves'];
}

function collect(
  chart: Chart,
  context: MeasureContext,
  prior: readonly Gesture[],
  pulse: (timeMs: number) => number,
) {
  const groups = new Map<number, Chart['notes']>();
  chart.notes.forEach((n) => groups.set(n.timeMs, [...(groups.get(n.timeMs) ?? []), n]));
  const times = [...groups.keys()];
  const protect = new Set(prior.flatMap((g) => g.timesMs));
  for (const g of prior) {
    if (g.fromMs === null) continue;
    const idx = times.indexOf(g.fromMs);
    if (idx >= 0) times.slice(idx, idx + g.timesMs.length).forEach((t) => protect.add(t));
  }
  // Several detections may snap to the same grid point. A quiet residual
  // should neither hide the confirmed attack nor discard the rest of a song.
  const events = new Map<number, (typeof context.timeline.events)[number]>();
  for (const e of context.timeline.events) {
    const tick = Math.round(e.timeMs + chart.offsetMs);
    const old = events.get(tick);
    if (!old || context.lines.get(e)?.kind === 'hit' || !old.attacks.some(isEligibleAttack))
      events.set(tick, e);
  }
  const steps: Stroke[] = [];
  let release = -Infinity;
  for (const [timeMs, notes] of groups) {
    const event = events.get(timeMs);
    if (!event) return [];
    const phrase = context.phrasePlan.phraseOfBar.get(event.bar);
    const line = context.lines.get(event);
    const attack =
      line?.kind === 'hit'
        ? line.attack
        : (event.attacks.find(isEligibleAttack) ?? event.attacks[0]);
    if (!attack || !phrase) return [];
    for (const note of notes) if (note.type === 'hold') release = Math.max(release, endMs(note));
    steps.push({
      timeMs,
      notes,
      event,
      attack,
      phrase,
      strength: pulse(timeMs),
      isFixed: !isEligibleAttack(attack) || timeMs < release + 200 || protect.has(timeMs),
      isPickup: false,
    });
  }
  return steps;
}

const peakByTier = {
  easy: 2,
  normal: 3,
  hard: 4,
  expert: 5,
};
function addAccents(
  steps: Stroke[],
  context: MeasureContext,
  chart: Chart,
  limits: DifficultyLimits,
  pulse: (timeMs: number) => number,
  shared: ReadonlySet<Stroke>,
  repeated: ReadonlySet<number>,
) {
  const { difficulty: d, laneCount: keyCount } = chart;
  const isNormal = d === 'normal',
    isExpert = d === 'expert';
  const cap = Math.floor(chart.notes.length * (isExpert ? 0.09 : 0.07));
  const accents: Accent[] = [];
  if (d === 'easy') return accents;
  const chords = steps.filter((s) => s.notes.length > 1);
  const keys = getLanes(keyCount);
  let balance = chart.notes.reduce((sum, n) => sum + handOf(keyCount, n.lane), 0);
  const add = (s: Stroke, layer: EventAttack | null): void => {
    if (accents.length >= cap) return;
    const { event, attack, timeMs: t, phrase } = s;
    const beat = event.beatIntervalMs ?? 440;
    if (accents.some((x) => getDistance(x.timeMs, t) < beat * (isExpert ? 0.86 : 1.45))) return;
    if (layer) {
      if (handOf(keyCount, laneOf(s)) === 0) return;
      if (isNormal) {
        if (
          event.position.kind !== 'grid' ||
          event.position.division !== 'downbeat' ||
          chords.some((c) => getDistance(c.event.bar, event.bar) < 4)
        )
          return;
      } else if (chords.some((c) => getDistance(c.timeMs, t) < beat * (isExpert ? 0.9 : 1.75)))
        return;
    } else if (steps.some((x) => getDistance(x.timeMs, t) < limits.minGapMs)) return;
    const near = steps
      .filter((n) => getDistance(t, n.timeMs) < DENSITY_WINDOW_MS)
      .flatMap((n) => n.notes);
    if (
      !hasSpace(near, t, DENSITY_WINDOW_MS, Math.floor(limits.maxNotesPerSecond * 2)) ||
      !hasSpace(
        near,
        t,
        1000,
        {
          normal: 4,
          hard: 7,
          expert: 9,
        }[d],
      )
    )
      return;
    let lowest = Infinity;
    let key: number | undefined;
    for (const k of keys) {
      const h = handOf(keyCount, k);
      if (layer && (h === 0 || handOf(keyCount, laneOf(s)) === h)) continue;
      const load = effort(chart, near, t, k, beat);
      if (
        load === null ||
        load >= 3 ||
        !hasSpace(
          near.filter((n) => handOf(keyCount, n.lane) === h),
          t,
          1000,
          peakByTier[d],
        )
      )
        continue;
      const isOuter = k === 0 || k === keyCount - 1;
      const isBass = attack.voice === 'bass' || attack.voice === 'kick';
      const penalty =
        load +
        getDistance(balance + h, 0) * 0.7 +
        Number(isOuter !== !!layer) * 0.42 +
        Number(h === 0 && !isBass) * 1.1;
      if (penalty < lowest) {
        key = k;
        lowest = penalty;
      }
    }
    if (key === undefined) return;
    balance += handOf(keyCount, key);
    s.notes = [...s.notes, tap(t, key)].toSorted((a, b) => a.lane - b.lane);
    if (layer) chords.push(s);
    else
      steps.splice(
        steps.findIndex((x) => x.timeMs > t),
        0,
        s,
      );
    accents.push({
      kind: layer ? 'impact' : 'pickup',
      timeMs: t,
      energy: phrase.energy,
      bar: event.bar,
      phrase: phrase.index,
      eventMs: event.timeMs,
      attack,
      layer,
    });
  };
  if (!isNormal) {
    for (const p of findPickups(steps, context, chart, limits, repeated, pulse)) {
      if (accents.length >= Math.ceil(chart.notes.length * 0.036)) break;
      add(p, null);
    }
  }
  findImpacts(steps, context, chart, shared).forEach(({ step, layer }) => add(step, layer));
  return accents;
}

export function performFullChart(
  before: Chart,
  context: MeasureContext,
  limits: DifficultyLimits,
  prior: readonly Gesture[],
): FullComparison {
  const reference = assess(before, context);
  const rejected: string[] = [];
  const fallback: FullComparison = {
    before,
    after: before,
    reference,
    metrics: reference,
    gestures: [],
    accents: [],
    moves: [],
    reason: 'unavailable',
    rejected,
  };
  const { envelope, timeline } = context;
  if (!envelope) return fallback;
  const pulse = (t: number): number =>
    measureOnset(t - before.offsetMs, envelope, context.audioToVideoOffsetMs);
  const original = collect(before, context, prior, pulse);
  if (!original.length) return fallback;
  const { difficulty: d, laneCount: keyCount } = before;
  const isBeginner = d === 'easy' || d === 'normal';
  const tolerance = (timeline.sigmaMs ?? 0) + 1;
  const times = new Set(original.map((s) => s.timeMs));
  const policy = DIFFICULTY_POLICY[d];
  const plan = (mode: 'full' | 'light' | 'fingers' | 'anchors'): Performance | undefined => {
    const steps = original.map((s) => ({ ...s }));
    const { shared, repeated } = indexRepeats(steps, context);
    const accents =
      mode === 'full' ? addAccents(steps, context, before, limits, pulse, shared, repeated) : [];
    const gestures =
      mode === 'anchors'
        ? voiceAnchors(steps, shared, before)
        : voiceMotions(steps, shared, before, mode);
    if (!gestures.length && !accents.length) return undefined;
    const after = {
      ...before,
      notes: steps.flatMap((s) => s.notes),
    };
    const allowed = new Set([...times, ...accents.map((a) => a.timeMs)]);
    const problems = findChartViolations(after.notes, allowed, d, keyCount, limits, tolerance);
    if (problems.length) {
      rejected.push('conflict');
      return undefined;
    }
    const metrics = assess(after, context);
    const reasons: string[] = [];
    const cap = Math.max(reference.maxHandNotesPerSecond, peakByTier[d]);
    if (
      metrics.maxHandNotesPerSecond > cap ||
      metrics.fastSameHandCount > reference.fastSameHandCount ||
      metrics.fastJackCount > reference.fastJackCount ||
      metrics.quickJackCount >
        reference.quickJackCount + Math.ceil(before.notes.length * (isBeginner ? 0.006 : 0.015))
    )
      reasons.push('reach');
    if (metrics.handBias > Math.max(reference.handBias, 0.06)) reasons.push('balance');
    if (
      (metrics.motifLaneKeep ?? 1) < (reference.motifLaneKeep ?? 0) ||
      (metrics.motifRhythmKeep ?? 1) < (reference.motifRhythmKeep ?? 0)
    )
      reasons.push('motif');
    if (metrics.restViolationCount > reference.restViolationCount) reasons.push('rest');
    if (
      policy.duringHold === 'none' &&
      metrics.peakNotes > Math.max(reference.peakNotes, limits.maxNotesPerSecond * 2)
    )
      reasons.push('density');
    if (reasons.length) {
      rejected.push(...reasons);
      return undefined;
    }
    return {
      before,
      after,
      metrics,
      reference,
      accents,
      gestures,
      reason: 'accepted',
      rejected,
    };
  };
  const motion = plan('full') ??
    plan('light') ??
    plan('fingers') ??
    plan('anchors') ?? {
      ...fallback,
      reason: 'unchanged',
    };
  const sustain = stageFullSustains(motion, context, limits);
  const metrics = sustain.moves.length ? assess(sustain.after, context) : motion.metrics;
  return {
    ...motion,
    after: sustain.after,
    metrics,
    moves: sustain.moves,
    reason: sustain.moves.length || motion.reason === 'accepted' ? 'accepted' : 'unchanged',
    rejected: [...rejected, ...sustain.rejected.map((s) => 'hold-' + s)],
  };
}
