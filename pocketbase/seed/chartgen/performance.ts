import { getDistance } from '../../../src/range.js';
import type { Chart, Note } from '../../../src/rhythm/types.js';
import { msToSec } from '../../../src/time.js';
import type { ArrangementComparison } from './arrangementComparison.js';
import {
  isEligibleAttack,
  findAttackToleranceMs,
  type ChartEvent,
  type EventAttack,
} from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { measureChart, measureOnset, WHOLE_RANGE, type MeasureContext } from './chartMetrics.js';
import { DENSITY_WINDOW_MS, LAYER_GROUPS } from './chartPolicy.js';
import { findChartViolations } from './chartReview.js';
import { peakPairShare } from './laneComparison.js';
import {
  assessReach,
  choreograph,
  recallHook,
  endMs,
  laneOf,
  side,
  tap,
  type Gesture,
  type Stroke,
} from './performanceMotion.js';
import { describeSlot } from './phrasePlan.js';

export const PERFORMANCE_VERSION = 'rhythm-14-preview.1';

export interface Accent {
  readonly kind: 'pickup' | 'impact';
  readonly timeMs: number;
  readonly energy: number;
  readonly bar: number;
  readonly phrase: number;
  readonly eventMs: number;
  readonly attack: EventAttack;
  readonly layer: EventAttack | null;
}

export function assess(chart: Chart, context: MeasureContext) {
  const m = measureChart(chart, WHOLE_RANGE, context);
  return {
    fastJackCount: m.fastJackCount,
    fastSameHandCount: m.fastSameHandCount,
    quickJackCount: m.quickJackCount,
    peakNotes: m.peakNotes,
    handBias: m.handBias,
    maxHandNotesPerSecond: m.maxHandNotesPerSecond,
    motifLaneKeep: m.motifLaneKeep,
    motifRhythmKeep: m.motifRhythmKeep,
    restViolationCount: m.restViolationCount,
    onsetProximity: m.onsetProximity,
    weakOnsetShare: m.weakOnsetShare,
    envelopeF: m.envelopeMatch?.f ?? null,
    peakPairShare: peakPairShare(chart.notes),
  };
}

type Load = ReturnType<typeof assess>;

export interface Performance {
  readonly before: Chart;
  readonly after: Chart;
  readonly reference: Load;
  readonly metrics: Load;
  readonly accents: readonly Accent[];
  readonly gestures: readonly Gesture[];
  readonly reason: string;
  readonly rejected: readonly string[];
}

export function indexRepeats(steps: readonly Stroke[], context: MeasureContext) {
  const shared = new Set<Stroke>();
  const links = new Map<Stroke, Stroke>();
  const repeated = new Set<number>();
  const bySlot = new Map<string, Stroke>();
  const keyOf = (s: Stroke, bar: number): string =>
    [bar, describeSlot(s.event, s.event.bar)].join('|');
  for (const s of steps)
    if (s.event.position.kind !== 'ungridded') bySlot.set(keyOf(s, s.event.bar), s);
  for (const p of context.phrasePlan.phrases) {
    if (!p.source) continue;
    for (let i = 0; i <= p.lastBar - p.firstBar; i++) {
      repeated.add(p.firstBar + i);
      repeated.add(p.source.firstBar + i);
    }
    for (const s of steps) {
      if (s.phrase !== p || s.event.position.kind === 'ungridded') continue;
      const original = bySlot.get(keyOf(s, p.source.firstBar + s.event.bar - p.firstBar));
      if (original) {
        links.set(s, original);
        shared.add(original);
        shared.add(s);
      }
    }
  }
  return {
    shared,
    links,
    repeated,
  };
}

// A pickup may land on a fine subdivision when the *played* neighbours
// leave room. Never invent a time between two detections.
export function findPickups(
  steps: readonly Stroke[],
  context: MeasureContext,
  before: Chart,
  limits: DifficultyLimits,
  repeated: ReadonlySet<number>,
  strength: (timeMs: number) => number,
): Stroke[] {
  const { offsetMs } = before;
  const isHard = before.difficulty === 'hard';
  const candidates: { step: Stroke; score: number }[] = [];
  const gap = Math.max(limits.minGapMs, isHard ? 130 : 96);
  let index = 0;
  for (const e of context.timeline.events) {
    const phrase = context.phrasePlan.phraseOfBar.get(e.bar);
    if (!phrase || phrase.energy < 0.47 || repeated.has(e.bar)) continue;
    const t = Math.round(e.timeMs + offsetMs);
    while (index < steps.length && (steps[index]?.timeMs ?? Infinity) < t) index++;
    const left = steps[index - 1],
      right = steps[index];
    if (!left || !right || left.isFixed || right.isFixed) continue;
    const l = t - left.timeMs,
      r = right.timeMs - t;
    if (Math.min(l, r) < gap || Math.max(l, r) > Math.min(380, (e.beatIntervalMs ?? 400) * 0.9))
      continue;
    const pulse = strength(t);
    const ratio = Math.max(l, r) / Math.min(l, r);
    if (pulse < 0.55 || ratio > 2.2 || (ratio > 1.45 && !right.event.isAccent && !e.isAccent))
      continue;
    const attack = e.attacks
      .filter(
        (a) =>
          a.voice !== 'mix' &&
          isEligibleAttack(a) &&
          getDistance(a.timeMs, t - offsetMs) <=
            findAttackToleranceMs(context.timeline, [a.source]),
      )
      .toSorted(
        (a, b) => Number(b.isAccent) - Number(a.isAccent) || b.confidence - a.confidence,
      )[0];
    if (!attack) continue;
    const score =
      phrase.energy +
      pulse +
      attack.confidence +
      Number(attack.isAccent) +
      Number(right.event.isAccent) * 0.6 -
      ratio * 0.45;
    candidates.push({
      step: {
        timeMs: t,
        attack,
        event: e,
        phrase,
        notes: [],
        isPickup: true,
        isFixed: false,
        strength: pulse,
      },
      score,
    });
  }
  return candidates
    .toSorted((a, b) => b.score - a.score || a.step.timeMs - b.step.timeMs)
    .map((x) => x.step);
}

export function findImpacts(
  steps: readonly Stroke[],
  context: MeasureContext,
  before: Chart,
  shared: ReadonlySet<Stroke>,
) {
  const proposals: { step: Stroke; layer: EventAttack; score: number }[] = [];
  for (const [i, s] of steps.entries()) {
    if (
      s.isFixed ||
      s.isPickup ||
      shared.has(s) ||
      s.notes.length !== 1 ||
      s.strength < 0.6 ||
      s.attack.voice === 'mix'
    )
      continue;
    const previous = steps[i - 1],
      next = steps[i + 1];
    const beat = s.event.beatIntervalMs ?? 420;
    const enter = s.timeMs - (previous?.timeMs ?? -Infinity);
    const leave = (next?.timeMs ?? Infinity) - s.timeMs;
    const isArrival = enter >= beat * 0.8 || previous?.phrase !== s.phrase;
    const isFinish = leave >= beat * 1.3;
    if (s.phrase.energy < 0.55 && !(s.phrase.energy >= 0.36 && isFinish && s.event.isAccent))
      continue;
    if (Math.min(enter, leave) < (before.difficulty === 'hard' ? 170 : 145)) continue;
    const aligned = (a: EventAttack): boolean =>
      isEligibleAttack(a) &&
      getDistance(s.timeMs - before.offsetMs, a.timeMs) <=
        findAttackToleranceMs(context.timeline, [a.source]);
    if (!aligned(s.attack)) continue;
    const layer = s.event.attacks
      .filter(
        (a) =>
          a.voice !== 'mix' &&
          a.voice !== 'hat' &&
          a.voice !== 'cymbal' &&
          LAYER_GROUPS[a.voice] !== LAYER_GROUPS[s.attack.voice] &&
          aligned(a),
      )
      .toSorted(
        (a, b) => Number(b.isAccent) - Number(a.isAccent) || b.confidence - a.confidence,
      )[0];
    if (!layer) continue;
    const hasDrums = [s.attack.voice, layer.voice].some(
      (v) => v === 'kick' || v === 'snare' || v === 'tom',
    );
    const isDownbeat = s.event.position.kind === 'grid' && s.event.position.division === 'downbeat';
    if (
      !s.event.isAccent &&
      !isArrival &&
      !isFinish &&
      !isDownbeat &&
      !(hasDrums && s.strength >= 1.05)
    )
      continue;
    const score =
      s.phrase.energy * 1.5 +
      s.strength +
      layer.confidence +
      Number(s.event.isAccent) +
      0.8 * Number(isArrival) +
      0.55 * Number(isFinish) +
      Number(isDownbeat) +
      0.5 * Number(hasDrums);
    proposals.push({
      step: s,
      layer,
      score,
    });
  }
  return proposals.toSorted((a, b) => b.score - a.score || a.step.timeMs - b.step.timeMs);
}

// A short burst must have room at every sliding window that contains it.
// Existing over-cap sections are left alone.
export function hasSpace(
  near: readonly Note[],
  timeMs: number,
  windowMs: number,
  cap: number,
): boolean {
  const times = near.filter((n) => getDistance(timeMs, n.timeMs) < windowMs).map((n) => n.timeMs);
  let start = 0;
  for (const [i, t] of times.entries()) {
    while (t - (times[start] ?? t) >= windowMs) start++;
    if (i - start + 1 >= cap) return false;
  }
  return true;
}

function orchestrate(
  steps: Stroke[],
  before: Chart,
  context: MeasureContext,
  limits: DifficultyLimits,
  strength: (timeMs: number) => number,
  isLight: boolean,
) {
  const { shared, repeated, links } = indexRepeats(steps, context);
  const isHard = before.difficulty === 'hard';
  const accents: Accent[] = [];
  const counts = new Map<number, number>();
  const chords = steps.filter((s) => s.notes.length === 2);
  const total = before.notes.length;
  const extraRate = isHard ? 0.085 : 0.095;
  const maxExtras = Math.floor(total * (isLight ? 0.035 : extraRate));
  const pickupRate = isHard ? 0.045 : 0.035;
  const maxPickups = Math.floor(total * (isLight ? 0.012 : pickupRate));
  let balance = before.notes.reduce((n, s) => n + side(s.lane), 0);
  const add = (s: Stroke, layer: EventAttack | null): void => {
    const { timeMs, event, phrase, attack } = s;
    const beat = event.beatIntervalMs ?? 420;
    const count = counts.get(event.bar) ?? 0;
    if (count >= (isHard ? 2 : 3) || accents.length >= maxExtras) return;
    if (layer) {
      const close = chords.filter((c) => getDistance(timeMs, c.timeMs) < beat * 1.86);
      if (
        close.length >= (isHard ? 1 : 2) ||
        close.some((c) => getDistance(timeMs, c.timeMs) < beat * (isHard ? 1.4 : 0.82))
      )
        return;
    } else if (
      accents.length >= maxPickups ||
      accents.some((x) => getDistance(timeMs, x.timeMs) < beat * (isHard ? 1.5 : 0.9))
    )
      return;
    const nearby = steps
      .filter((n) => getDistance(n.timeMs, timeMs) < DENSITY_WINDOW_MS)
      .flatMap((n) => n.notes);
    if (
      !hasSpace(
        nearby,
        timeMs,
        DENSITY_WINDOW_MS,
        Math.floor(limits.maxNotesPerSecond * msToSec(DENSITY_WINDOW_MS)),
      ) ||
      !hasSpace(nearby, timeMs, 1000, isHard ? 7 : 9)
    )
      return;
    let lane: number | undefined;
    let best = Infinity;
    for (const k of [0, 1, 2, 3]) {
      if (layer && side(k) === side(laneOf(s))) continue;
      const reach = assessReach(
        nearby,
        timeMs,
        k,
        Math.max(300, beat, limits.comfortLaneGapMs),
        layer !== null,
      );
      if (
        reach === null ||
        (isLight && reach >= 1) ||
        !hasSpace(
          nearby.filter((n) => side(n.lane) === side(k)),
          timeMs,
          1000,
          isHard ? 4 : 5,
        )
      )
        continue;
      const isOuter = k === 0 || k === 3;
      const score =
        reach + 0.55 * getDistance(balance + side(k), 0) + Number(isOuter !== !!layer) * 0.3;
      if (score < best) {
        best = score;
        lane = k;
      }
    }
    if (lane === undefined) return;
    balance += side(lane);
    counts.set(event.bar, count + 1);
    s.notes = [...s.notes, tap(timeMs, lane)].toSorted((a, b) => a.lane - b.lane);
    if (layer) chords.push(s);
    else
      steps.splice(
        steps.findIndex((n) => n.timeMs > timeMs),
        0,
        s,
      );
    accents.push({
      kind: layer ? 'impact' : 'pickup',
      timeMs,
      bar: event.bar,
      phrase: phrase.index,
      energy: phrase.energy,
      eventMs: event.timeMs,
      attack,
      layer,
    });
  };
  for (const s of findPickups(steps, context, before, limits, repeated, strength)) {
    if (steps.some((n) => getDistance(n.timeMs, s.timeMs) < limits.minGapMs)) continue;
    add(s, null);
  }
  findImpacts(steps, context, before, shared).forEach(({ step, layer }) => add(step, layer));
  const returns = isLight ? [] : recallHook(steps, links, limits.comfortLaneGapMs);
  const gestures = [...returns, ...choreograph(steps, shared, limits.comfortLaneGapMs, isLight)];
  return {
    gestures,
    accents,
  };
}

export function performChart(
  base: ArrangementComparison,
  context: MeasureContext,
  limits: DifficultyLimits,
): Performance {
  const before = base.after;
  const reference = assess(before, context);
  const rejected: string[] = [];
  const fallback: Performance = {
    before,
    after: before,
    reference,
    metrics: reference,
    accents: [],
    gestures: [],
    reason: 'unavailable',
    rejected,
  };
  const { envelope, timeline } = context;
  if (
    !envelope ||
    before.laneCount !== 4 ||
    !['hard', 'expert'].includes(before.difficulty) ||
    base.hits.length === 0
  )
    return fallback;
  const strength = (timeMs: number): number =>
    measureOnset(timeMs - before.offsetMs, envelope, context.audioToVideoOffsetMs);
  const groups = new Map<number, Note[]>();
  before.notes.forEach((n) => groups.set(n.timeMs, [...(groups.get(n.timeMs) ?? []), n]));
  const events = new Map<number, ChartEvent[]>();
  timeline.events.forEach((e) => events.set(e.timeMs, [...(events.get(e.timeMs) ?? []), e]));
  if (base.hits.length !== groups.size) return fallback;
  const original: Stroke[] = [];
  let release = -Infinity;
  for (const h of base.hits) {
    const { timeMs, attack } = h;
    const event = events
      .get(h.eventMs)
      ?.find(
        (e) =>
          e.bar === h.bar &&
          e.attacks.some(
            (a) =>
              a.voice === attack.voice && a.source === attack.source && a.timeMs === attack.timeMs,
          ),
      );
    const phrase = context.phrasePlan.phraseOfBar.get(h.bar);
    const notes = groups.get(timeMs);
    if (!event || !notes || !phrase) return fallback;
    for (const n of notes) if (n.type === 'hold') release = Math.max(release, endMs(n));
    original.push({
      event,
      phrase,
      timeMs,
      notes,
      attack,
      strength: strength(timeMs),
      isFixed: timeMs < release + Math.max(200, limits.minReleaseGapMs),
      isPickup: false,
    });
  }
  for (const isLight of [false, true]) {
    const steps = original.map((n) => ({ ...n }));
    const { accents, gestures } = orchestrate(steps, before, context, limits, strength, isLight);
    if (!accents.length && !gestures.length) break;
    const after = {
      ...before,
      notes: steps.flatMap((s) => s.notes),
    };
    const times = new Set(steps.map((s) => s.timeMs));
    const violations = findChartViolations(
      after.notes,
      times,
      before.difficulty,
      4,
      limits,
      (timeline.sigmaMs ?? 0) + 1,
    );
    if (violations.length) {
      rejected.push('conflict');
      continue;
    }
    const metrics = assess(after, context);
    const reasons: string[] = [];
    if (
      metrics.fastJackCount > reference.fastJackCount ||
      metrics.fastSameHandCount > reference.fastSameHandCount
    )
      reasons.push('speed');
    if (
      metrics.maxHandNotesPerSecond >
      Math.max(reference.maxHandNotesPerSecond, before.difficulty === 'hard' ? 5 : 6)
    )
      reasons.push('overload');
    if (metrics.handBias > Math.max(reference.handBias, 0.055)) reasons.push('balance');
    // Allow a bounded intentional anchor, never a new sub-200 ms jack.
    if (metrics.quickJackCount > reference.quickJackCount + Math.ceil(before.notes.length * 0.025))
      reasons.push('repeat-load');
    if (metrics.restViolationCount > reference.restViolationCount) reasons.push('sound');
    if (
      (metrics.motifLaneKeep ?? 1) < (reference.motifLaneKeep ?? 0) ||
      (metrics.motifRhythmKeep ?? 1) < (reference.motifRhythmKeep ?? 0)
    )
      reasons.push('repeat');
    if (reasons.length) {
      rejected.push(...reasons);
      continue;
    }
    return {
      before,
      after,
      reference,
      metrics,
      accents,
      gestures,
      rejected,
      reason: isLight ? 'lighter' : 'accepted',
    };
  }
  return {
    ...fallback,
    reason: rejected.length ? 'guard' : 'unchanged',
  };
}
