import { getDistance } from '../../../src/range.js';
import type { Lane, LaneCount, Note } from '../../../src/rhythm/types.js';
import { hasElapsed, msToSec } from '../../../src/time.js';
import { type ChartEvent } from './beatGrid.js';
import { CROWDED_GAP, QUICK_REPEAT, REVIEW } from './chartPolicy.js';
import { findHand, type Hand } from './laneAssignment.js';
import { type ChartMetrics, type MetricInput } from './metricContext.js';
import { scaleByBeat } from './rhythmLine.js';
function endOf(note: Note): number {
  return note.type === 'hold' ? note.endTimeMs : note.timeMs;
}

export function isFastSameHandStep(
  laneCount: LaneCount,
  previous: Pick<Note, 'lane' | 'timeMs'>,
  note: Pick<Note, 'lane' | 'timeMs'>,
): boolean {
  const hand = findHand(laneCount, note.lane);
  return (
    hand !== 'center' &&
    previous.lane !== note.lane &&
    findHand(laneCount, previous.lane) === hand &&
    !hasElapsed(previous.timeMs, note.timeMs, CROWDED_GAP.minMs)
  );
}

const PATTERN_LENGTH = 4;
const HAND_WINDOW_MS = 1000;
export function measureHandUsage(input: MetricInput): Pick<
  ChartMetrics,
  | 'handNoteCounts'
  | 'fastSameHandCount'
  | 'fastJackCount'
  | 'patternCount'
  | 'topPatternCount'
  | 'trillPatternCount'
  | 'staircasePatternCount'
  | 'holdCount'
  | 'otherHandDuringHoldCount'
  | 'sameHandDuringHoldCount'
  | 'doubleHoldCount'
  | 'heldMs'
  | 'doubleHeldMs'
  | 'bothHandsHeldMs'
  | 'quickJackCount'
  | 'handBias'
  | 'maxHandNotesPerSecond'
> & {
  readonly quickJackTimesMs: ReadonlySet<number>;
  readonly fastSameHandTimesMs: ReadonlySet<number>;
} {
  const { notes, videoNotes, laneCount, range, lanesByTime, eventByTimeMs } = input;
  const eventOf = (note: Note): ChartEvent | undefined => eventByTimeMs.get(note.timeMs);
  const handNoteCounts: Record<Hand, number> = {
    left: 0,
    right: 0,
    center: 0,
  };
  notes.forEach((note) => (handNoteCounts[findHand(laneCount, note.lane)] += 1));

  const singleRuns: Note[][] = [[]];
  for (const note of notes) {
    if (lanesByTime.get(note.timeMs)?.length === 1) {
      singleRuns.at(-1)?.push(note);
    } else if (singleRuns.at(-1)?.length !== 0) {
      singleRuns.push([]);
    }
  }
  const previousEndByLane = new Map<Lane, number>();
  let fastJackCount = 0;
  for (const note of notes) {
    const previousEndMs = previousEndByLane.get(note.lane);
    if (previousEndMs !== undefined && !hasElapsed(previousEndMs, note.timeMs, REVIEW.fastJackMs)) {
      fastJackCount += 1;
    }
    previousEndByLane.set(note.lane, endOf(note));
  }

  const patternCounts = new Map<string, number>();
  let trillPatternCount = 0;
  let staircasePatternCount = 0;
  for (const run of singleRuns) {
    for (let first = 0; first + PATTERN_LENGTH <= run.length; first += 1) {
      const lanes = run.slice(first, first + PATTERN_LENGTH).map((note) => note.lane);
      const [a, b, c, d] = lanes;
      const steps = lanes.slice(1).map((lane, index) => lane - (lanes[index] ?? lane));
      if (a !== b && a === c && b === d) {
        trillPatternCount += 1;
      }
      if (steps.every((step) => step === steps[0] && (step === 1 || step === -1))) {
        staircasePatternCount += 1;
      }
      const key = lanes.join('');
      patternCounts.set(key, (patternCounts.get(key) ?? 0) + 1);
    }
  }

  const holds = notes.filter((note) => note.type === 'hold');
  const occupyingHolds = videoNotes.flatMap((note) =>
    note.type === 'hold' && note.timeMs < range.endMs && note.endTimeMs > range.startMs
      ? [note]
      : [],
  );
  let otherHandDuringHoldCount = 0;
  let sameHandDuringHoldCount = 0;
  let doubleHoldCount = 0;
  for (const hold of occupyingHolds) {
    const holdHand = findHand(laneCount, hold.lane);
    for (const note of notes) {
      if (note.timeMs <= hold.timeMs || note.timeMs >= hold.endTimeMs) {
        continue;
      }
      if (note.type === 'hold') {
        doubleHoldCount += 1;
      }
      if (holdHand !== 'center' && findHand(laneCount, note.lane) === holdHand) {
        sameHandDuringHoldCount += 1;
      } else {
        otherHandDuringHoldCount += 1;
      }
    }
  }

  let heldMs = 0;
  let doubleHeldMs = 0;
  let bothHandsHeldMs = 0;
  const heldSpans = occupyingHolds.map((hold) => ({
    lane: hold.lane,
    startMs: Math.max(hold.timeMs, range.startMs),
    endMs: Math.min(hold.endTimeMs, range.endMs),
  }));
  const holdEdgesMs = [
    ...new Set(heldSpans.flatMap((span) => [span.startMs, span.endMs])),
  ].toSorted((a, b) => a - b);
  for (const [index, startMs] of holdEdgesMs.entries()) {
    const endMs = holdEdgesMs[index + 1];
    if (endMs === undefined) {
      break;
    }
    const active = heldSpans.filter((span) => span.startMs <= startMs && span.endMs >= endMs);
    const hands = new Set(active.map((span) => findHand(laneCount, span.lane)));
    heldMs += active.length > 0 ? endMs - startMs : 0;
    doubleHeldMs += active.length > 1 ? endMs - startMs : 0;
    bothHandsHeldMs += hands.has('left') && hands.has('right') ? endMs - startMs : 0;
  }

  const lastEndByLane = new Map<Lane, number>();
  let quickJackCount = 0;
  const quickJackTimesMs = new Set<number>();
  for (const note of notes) {
    const previousEndMs = lastEndByLane.get(note.lane);
    const quickRepeatMs = scaleByBeat(QUICK_REPEAT, eventOf(note)?.beatIntervalMs ?? null);
    if (previousEndMs !== undefined && !hasElapsed(previousEndMs, note.timeMs, quickRepeatMs)) {
      quickJackCount += 1;
      quickJackTimesMs.add(note.timeMs);
    }
    lastEndByLane.set(note.lane, endOf(note));
  }

  let maxHandNotes = 0;
  for (const hand of ['left', 'right'] as const) {
    const handTimesMs = notes
      .filter((note) => findHand(laneCount, note.lane) === hand)
      .map((note) => note.timeMs);
    let windowStart = 0;
    for (const [index, timeMs] of handTimesMs.entries()) {
      while ((handTimesMs[windowStart] ?? timeMs) <= timeMs - HAND_WINDOW_MS) {
        windowStart += 1;
      }
      maxHandNotes = Math.max(maxHandNotes, index - windowStart + 1);
    }
  }
  const sidedNotes = handNoteCounts.left + handNoteCounts.right;

  const fastSameHandTimesMs = new Set<number>(
    singleRuns.flatMap((run) =>
      run.slice(1).flatMap((note, index) => {
        const previous = run[index];
        return previous !== undefined && isFastSameHandStep(laneCount, previous, note)
          ? [note.timeMs]
          : [];
      }),
    ),
  );

  return {
    handNoteCounts,
    fastSameHandCount: fastSameHandTimesMs.size,
    fastJackCount,
    patternCount: singleRuns.reduce(
      (sum, run) => sum + Math.max(0, run.length - PATTERN_LENGTH + 1),
      0,
    ),
    topPatternCount: Math.max(0, ...patternCounts.values()),
    trillPatternCount,
    staircasePatternCount,
    holdCount: holds.length,
    otherHandDuringHoldCount,
    sameHandDuringHoldCount,
    doubleHoldCount,
    heldMs,
    doubleHeldMs,
    bothHandsHeldMs,
    quickJackCount,
    handBias:
      sidedNotes === 0 ? 0 : getDistance(handNoteCounts.left, handNoteCounts.right) / sidedNotes,
    maxHandNotesPerSecond: maxHandNotes / msToSec(HAND_WINDOW_MS),
    quickJackTimesMs,
    fastSameHandTimesMs,
  };
}
