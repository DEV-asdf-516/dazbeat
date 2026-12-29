import { clamp } from '../../../src/range.js';
import type { Chart, Note } from '../../../src/rhythm/types.js';
import type { DifficultyLimits } from './calibration.js';
import { measureChart, WHOLE_RANGE, type MeasureContext } from './chartMetrics.js';
import { findChartViolations } from './chartReview.js';
import type { Performance } from './performance.js';
import { findHand, type Hand } from './laneAssignment.js';
import { scoreFigures, type Figure, type SustainMove } from './sustainScore.js';

export const SUSTAIN_VERSION = 'rhythm-15-preview.1';

function assess(chart: Chart, context: MeasureContext) {
  const m = measureChart(chart, WHOLE_RANGE, context);
  return {
    holdCount: m.holdCount,
    heldMs: m.heldMs,
    bothHandsHeldMs: m.bothHandsHeldMs,
    otherHandDuringHoldCount: m.otherHandDuringHoldCount,
    sameHandDuringHoldCount: m.sameHandDuringHoldCount,
    fastJackCount: m.fastJackCount,
    quickJackCount: m.quickJackCount,
    fastSameHandCount: m.fastSameHandCount,
    maxHandNotesPerSecond: m.maxHandNotesPerSecond,
    restViolationCount: m.restViolationCount,
    motifLaneKeep: m.motifLaneKeep,
    motifRhythmKeep: m.motifRhythmKeep,
    handBias: m.handBias,
  };
}
type Load = ReturnType<typeof assess>;
export interface SustainComparison {
  readonly before: Chart;
  readonly after: Chart;
  readonly reference: Load;
  readonly metrics: Load;
  readonly moves: readonly SustainMove[];
  readonly reason: 'accepted' | 'unavailable' | 'unchanged' | 'guard';
  readonly rejected: readonly string[];
}

interface HoldBudget {
  readonly rate: number;
  readonly limit: number;
  readonly addedShare: number;
  readonly occupiedShare: number;
  readonly spacingBeats: number;
}

const HARD: HoldBudget = {
  rate: 0.021,
  limit: 0.045,
  addedShare: 0.05,
  occupiedShare: 0.14,
  spacingBeats: 2.1,
};
const EXPERT: HoldBudget = {
  rate: 0.022,
  limit: 0.042,
  addedShare: 0.055,
  occupiedShare: 0.14,
  spacingBeats: 1.65,
};
const FULL_BUDGETS = {
  easy: {
    rate: 0.017,
    limit: 0.036,
    addedShare: 0.04,
    occupiedShare: 0.11,
    spacingBeats: 4,
  },
  normal: {
    rate: 0.02,
    limit: 0.042,
    addedShare: 0.045,
    occupiedShare: 0.12,
    spacingBeats: 3,
  },
  hard: HARD,
  expert: EXPERT,
};
const STAGED: HoldBudget = {
  rate: 0.006,
  limit: 0.037,
  addedShare: 0.017,
  occupiedShare: 0.12,
  spacingBeats: 3,
};
const HAND_WEIGHT: Record<Hand, number> = {
  left: -1,
  center: 0,
  right: 1,
};

// A pair is indivisible. Rescore after each choice so a later refrain may
// recall a gesture without repeating the same release in every other bar.
function arrange(
  chart: Chart,
  figures: readonly Figure[],
  reference: Load,
  profile: HoldBudget,
): Figure[] {
  const side = (lane: number): number => HAND_WEIGHT[findHand(chart.laneCount, lane)];
  const n = chart.notes.length;
  const span = (chart.notes.at(-1)?.timeMs ?? 0) - (chart.notes[0]?.timeMs ?? 0);
  const chosen: Figure[] = [];
  const used = new Map<SustainMove['kind'], number>();
  const recalled = new Set<string>();
  const density = new Map<number, number>();
  const locked = chart.notes.filter((note) => note.type === 'hold');
  let room = clamp(
    Math.floor(n * profile.limit) - reference.holdCount,
    0,
    Math.ceil(n * profile.rate),
  );
  let budget = Math.max(
    0,
    Math.min(span * profile.addedShare, span * profile.occupiedShare - reference.heldMs),
  );
  let balance = 0;
  let pool = figures.filter((f) => f.moves[0]?.breathReason !== 'crowding');
  while (pool.length) {
    let best: Figure | undefined;
    let highest = 2.9;
    for (const f of pool) {
      const head = f.moves[0];
      if (!head || f.additions > room || f.durationAdded > budget) continue;
      const spacing = head.beatMs * profile.spacingBeats;
      if (chosen.some((g) => g.first - f.last < spacing && f.first - g.last < spacing)) continue;
      if (
        locked.some(
          (n) =>
            !f.moves.some((m) => m.timeMs === n.timeMs || m.partnerMs === n.timeMs) &&
            n.timeMs - f.last < head.beatMs * 0.75 &&
            f.first - n.endTimeMs < head.beatMs * 0.75,
        )
      )
        continue;
      if (f.moves.some((m) => (density.get(m.bar) ?? 0) > 0)) continue;
      const times = used.get(head.kind) ?? 0;
      const isEcho = f.motif !== null && recalled.has(f.motif);
      const skew = f.moves.length === 1 ? side(head.lane) * balance : 0;
      const score =
        f.weight + Number(isEcho) * 1.7 - 0.59 * times - 0.28 * skew - 0.45 * (f.additions - 1);
      if (score > highest) {
        best = f;
        highest = score;
      }
    }
    const first = best?.moves[0];
    if (!best || !first) break;
    chosen.push(best);
    room -= best.additions;
    budget -= best.durationAdded;
    if (best.motif !== null) recalled.add(best.motif);
    used.set(first.kind, (used.get(first.kind) ?? 0) + 1);
    for (const m of best.moves) {
      balance += side(m.lane);
      density.set(m.bar, (density.get(m.bar) ?? 0) + 1);
    }
    pool = pool.filter((f) => f.last < best.first || f.first > best.last);
  }
  // In a chain of short, bare holds keep the most expressive ones and
  // free the fingers between them. Leave all duet and response notes intact.
  if (reference.holdCount > n * 0.055 || reference.heldMs > span * 0.1) {
    const kept = new Set(locked.map((h) => h.timeMs));
    const crowd = figures
      .filter((f) => f.moves[0]?.breathReason === 'crowding')
      .toSorted((a, b) => a.weight - b.weight || a.first - b.first);
    let held = reference.heldMs;
    for (const f of crowd) {
      if (kept.size <= Math.ceil(n * 0.045) && held <= span * 0.09) break;
      if (!kept.has(f.first) || chosen.some((g) => g.first <= f.last && g.last >= f.first))
        continue;
      const m = f.moves[0];
      if (
        !m ||
        !locked.some(
          (h) =>
            kept.has(h.timeMs) &&
            h.timeMs !== f.first &&
            h.timeMs - f.last <= m.beatMs * 4 &&
            f.first - h.endTimeMs <= m.beatMs * 4,
        )
      )
        continue;
      chosen.push(f);
      kept.delete(f.first);
      held -= f.last - f.first;
    }
  }
  return chosen;
}

type SustainInput = Pick<Performance, 'after' | 'reason' | 'gestures'>;

function stage(
  base: SustainInput,
  context: MeasureContext,
  limits: DifficultyLimits,
  mode: 'classic' | 'full',
): SustainComparison {
  const before = base.after;
  const isStaged =
    before.laneCount === 4 && (before.difficulty === 'hard' || before.difficulty === 'expert');
  const profile = mode === 'full' && isStaged ? STAGED : FULL_BUDGETS[before.difficulty];
  const reference = assess(before, context);
  const rejected: string[] = [];
  const fallback: SustainComparison = {
    before,
    after: before,
    reference,
    metrics: reference,
    moves: [],
    reason: 'unavailable',
    rejected,
  };
  if (
    !context.envelope ||
    context.timeline.frameMs['basicPitch'] === undefined ||
    base.reason === 'unavailable' ||
    (mode === 'classic' && !isStaged)
  )
    return fallback;
  // Original previews can re-finger an attack, except for a returning
  // hook or its source. Full-set arrangements already own every finger.
  const protectHooks = (): ReadonlySet<number> => {
    const protectedTimes = new Set(base.gestures.flatMap((g) => g.timesMs));
    const onsets = [...new Set(before.notes.map((n) => n.timeMs))];
    for (const g of base.gestures) {
      if (g.fromMs === null) continue;
      const idx = onsets.indexOf(g.fromMs);
      if (idx >= 0) onsets.slice(idx, idx + g.timesMs.length).forEach((t) => protectedTimes.add(t));
    }
    return protectedTimes;
  };
  const pool = scoreFigures(before, context, limits, mode === 'full' ? 'fixed' : protectHooks());
  let selected = arrange(before, pool, reference, profile);
  const lanes = new Map(before.notes.map((n) => [n.timeMs, n.lane]));
  const reroutes = (f: Figure): boolean => f.moves.some((m) => lanes.get(m.timeMs) !== m.lane);
  const times = new Set(before.notes.map((n) => n.timeMs));
  while (selected.length) {
    const moves = selected.flatMap((f) => f.moves).toSorted((a, b) => a.timeMs - b.timeMs);
    const edits = new Map(moves.map((m) => [m.timeMs, m]));
    const notes = before.notes.map((n): Note => {
      const m = edits.get(n.timeMs);
      if (m?.endTimeMs === n.timeMs)
        return {
          type: 'tap',
          lane: n.lane,
          timeMs: n.timeMs,
        };
      return m
        ? {
            type: 'hold',
            timeMs: n.timeMs,
            lane: m.lane,
            endTimeMs: m.endTimeMs,
          }
        : n;
    });
    const after = {
      ...before,
      notes,
    };
    const violations = findChartViolations(
      notes,
      times,
      before.difficulty,
      before.laneCount,
      limits,
      (context.timeline.sigmaMs ?? 0) + 1,
    );
    const metrics = assess(after, context);
    const reasons: string[] = [];
    if (violations.length || metrics.sameHandDuringHoldCount > reference.sameHandDuringHoldCount)
      reasons.push('playability');
    if (
      metrics.fastJackCount > reference.fastJackCount ||
      metrics.quickJackCount > reference.quickJackCount + Math.ceil(notes.length * 0.01)
    )
      reasons.push('repress');
    if (
      metrics.fastSameHandCount > reference.fastSameHandCount ||
      metrics.maxHandNotesPerSecond > reference.maxHandNotesPerSecond ||
      metrics.handBias > Math.max(reference.handBias, 0.05)
    )
      reasons.push('balance');
    if ((metrics.motifLaneKeep ?? 1) < (reference.motifLaneKeep ?? 0)) reasons.push('motif');
    if (metrics.restViolationCount > reference.restViolationCount) reasons.push('rest');
    if (!reasons.length)
      return {
        before,
        after,
        reference,
        metrics,
        moves,
        reason: 'accepted',
        rejected,
      };
    rejected.push(...reasons);
    if (selected.some(reroutes))
      selected = arrange(
        before,
        pool.filter((f) => !reroutes(f)),
        reference,
        profile,
      );
    else selected.pop();
  }
  return {
    ...fallback,
    reason: rejected.length ? 'guard' : 'unchanged',
  };
}

export function stageSustains(
  base: Performance,
  context: MeasureContext,
  limits: DifficultyLimits,
): SustainComparison {
  return stage(base, context, limits, 'classic');
}

export function stageFullSustains(
  base: SustainInput,
  context: MeasureContext,
  limits: DifficultyLimits,
): SustainComparison {
  return stage(base, context, limits, 'full');
}
