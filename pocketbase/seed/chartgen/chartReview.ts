import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import type { Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { ChartTimeline } from './beatGrid.js';
import { DIFFICULTY_POLICY, REVIEW } from './chartPolicy.js';
import { findHand } from './laneAssignment.js';
import type { DifficultyPlan } from './noteSelection.js';

export type ChartWarning =
  | {
      readonly kind: 'densityJump';
      readonly fromMs: number;
      readonly toMs: number;
      readonly fromCount: number;
      readonly toCount: number;
    }
  | { readonly kind: 'staircase'; readonly startMs: number; readonly noteCount: number }
  | { readonly kind: 'fastJack'; readonly lane: number; readonly timeMs: number }
  | { readonly kind: 'holdSameHand'; readonly timeMs: number }
  | { readonly kind: 'cluster'; readonly startMs: number; readonly noteCount: number }
  | { readonly kind: 'offGrid'; readonly noteCount: number }
  | {
      readonly kind: 'unstableGrid';
      readonly ranges: readonly { readonly startMs: number; readonly endMs: number }[];
    }
  | { readonly kind: 'tierGap'; readonly noteCount: number; readonly lowerNoteCount: number }
  | { readonly kind: 'sparse'; readonly noteCount: number };

export interface ChartReviewInput {
  readonly notes: readonly Note[];
  readonly plan: DifficultyPlan;
  readonly timeline: ChartTimeline;
  readonly difficulty: Difficulty;
  readonly laneCount: LaneCount;
  readonly lowerNoteCount: number | null;
}

function findDensityJumps(
  notes: readonly Note[],
  barStartTimesMs: readonly number[],
): ChartWarning[] {
  const lastNoteMs = notes.at(-1)?.timeMs ?? Number.NEGATIVE_INFINITY;
  const groups: { startMs: number; count: number }[] = [];
  for (let barIndex = 0; barIndex < barStartTimesMs.length; barIndex += REVIEW.densityGroupBars) {
    const startMs = requireDefined(barStartTimesMs[barIndex], 'Missing bar start', barIndex);
    const nextStartMs = barStartTimesMs[barIndex + REVIEW.densityGroupBars];
    const count = notes.filter((note) =>
      nextStartMs === undefined
        ? isInRange(note.timeMs, startMs, lastNoteMs)
        : note.timeMs >= startMs && note.timeMs < nextStartMs,
    ).length;
    groups.push({
      startMs,
      count,
    });
  }
  return groups.slice(1).flatMap((group, index): ChartWarning[] => {
    const previous = requireDefined(groups[index], 'Missing density group', index);
    const larger = Math.max(previous.count, group.count);
    const smaller = Math.min(previous.count, group.count);
    return larger / Math.max(smaller, 1) >= REVIEW.densityJumpRatio &&
      larger - smaller >= REVIEW.densityJumpMinNotes
      ? [
          {
            kind: 'densityJump',
            fromMs: previous.startMs,
            toMs: group.startMs,
            fromCount: previous.count,
            toCount: group.count,
          },
        ]
      : [];
  });
}

function findStaircases(notes: readonly Note[], laneCount: LaneCount): ChartWarning[] {
  const countsByTime = new Map<number, number>();
  notes.forEach((note) => countsByTime.set(note.timeMs, (countsByTime.get(note.timeMs) ?? 0) + 1));
  const singles = notes.filter((note) => countsByTime.get(note.timeMs) === 1);
  const lanes = singles.map((note) => note.lane);
  const steps = lanes
    .slice(1)
    .map((lane, index) => lane - requireDefined(lanes[index], 'Missing lane', index));
  const isStep = (step: number | undefined): boolean =>
    step !== undefined && getDistance(step, 0) === 1;
  const spans: { first: number; last: number }[] = [];

  let runStep = 0;
  let runFirst = 0;
  for (let index = 0; index <= steps.length; index += 1) {
    const step = steps[index];
    if (step !== undefined && isStep(step) && step === runStep) {
      continue;
    }
    if (runStep !== 0 && index - runFirst + 1 >= REVIEW.staircaseMinNotes) {
      spans.push({
        first: runFirst,
        last: index,
      });
    }
    runStep = step !== undefined && isStep(step) ? step : 0;
    runFirst = index;
  }

  for (let first = 0; first < lanes.length; first += 1) {
    for (let length = REVIEW.repeatedStaircaseMinNotes; length <= laneCount; length += 1) {
      const stair = lanes.slice(first, first + length);
      const repeat = lanes.slice(first + length, first + 2 * length);
      const stairSteps = steps.slice(first, first + length - 1);
      const isStair = isStep(stairSteps[0]) && stairSteps.every((step) => step === stairSteps[0]);
      if (
        isStair &&
        repeat.length === length &&
        repeat.every((lane, index) => lane === stair[index])
      ) {
        spans.push({
          first,
          last: first + 2 * length - 1,
        });
      }
    }
  }

  const merged: { first: number; last: number }[] = [];
  for (const span of spans.toSorted((a, b) => a.first - b.first || a.last - b.last)) {
    const previous = merged.at(-1);
    if (previous !== undefined && span.first <= previous.last) {
      previous.last = Math.max(previous.last, span.last);
    } else {
      merged.push({ ...span });
    }
  }
  return merged.map(({ first, last }) => ({
    kind: 'staircase',
    startMs: requireDefined(singles[first], 'Missing note', first).timeMs,
    noteCount: last - first + 1,
  }));
}

export function reviewChart(input: ChartReviewInput): readonly ChartWarning[] {
  const { notes, plan, timeline, difficulty, laneCount, lowerNoteCount } = input;
  const warnings: ChartWarning[] = [
    ...findDensityJumps(notes, timeline.barStartTimesMs),
    ...findStaircases(notes, laneCount),
  ];

  const previousEndByLane = new Map<number, number>();
  for (const note of notes) {
    const previousEndMs = previousEndByLane.get(note.lane);
    if (previousEndMs !== undefined && note.timeMs - previousEndMs < REVIEW.fastJackMs) {
      warnings.push({
        kind: 'fastJack',
        lane: note.lane,
        timeMs: note.timeMs,
      });
    }
    previousEndByLane.set(note.lane, note.type === 'hold' ? note.endTimeMs : note.timeMs);
  }

  for (const hold of notes) {
    if (hold.type !== 'hold' || findHand(laneCount, hold.lane) === 'center') {
      continue;
    }
    const holdHand = findHand(laneCount, hold.lane);
    for (const note of notes) {
      if (
        note.timeMs > hold.timeMs &&
        note.timeMs < hold.endTimeMs &&
        findHand(laneCount, note.lane) === holdHand
      ) {
        warnings.push({
          kind: 'holdSameHand',
          timeMs: note.timeMs,
        });
      }
    }
  }

  const clusterLimit = Math.ceil(
    REVIEW.clusterRatio * DIFFICULTY_POLICY[difficulty].maxEventsPerWindow,
  );
  let quietUntilMs = Number.NEGATIVE_INFINITY;
  let firstAfter = 0;
  for (const [index, note] of notes.entries()) {
    const windowEndMs = note.timeMs + REVIEW.clusterWindowMs;
    while ((notes[firstAfter]?.timeMs ?? Number.POSITIVE_INFINITY) < windowEndMs) {
      firstAfter += 1;
    }
    const noteCount = firstAfter - index;
    if (note.timeMs >= quietUntilMs && noteCount >= clusterLimit) {
      warnings.push({
        kind: 'cluster',
        startMs: note.timeMs,
        noteCount,
      });
      quietUntilMs = windowEndMs;
    }
  }

  const heldCount = plan.decisions.filter(({ decision }) => decision.kind === 'held').length;
  if (heldCount > 0) {
    warnings.push({
      kind: 'offGrid',
      noteCount: heldCount,
    });
  }
  if (timeline.unstableRanges.length > 0) {
    warnings.push({
      kind: 'unstableGrid',
      ranges: timeline.unstableRanges,
    });
  }
  if (lowerNoteCount !== null && notes.length < REVIEW.tierGapRatio * lowerNoteCount) {
    warnings.push({
      kind: 'tierGap',
      noteCount: notes.length,
      lowerNoteCount,
    });
  }
  if (notes.length < REVIEW.sparseNotes) {
    warnings.push({
      kind: 'sparse',
      noteCount: notes.length,
    });
  }
  return warnings;
}
