import type { Chart, Lane, Note } from '../../../src/rhythm/types.js';
import { msToSec } from '../../../src/time.js';
import { CROWDED_GAP, DENSITY_WINDOW_MS, REVIEW } from './chartPolicy.js';
import { findHand, type Hand } from './laneAssignment.js';

const PATTERN_LENGTH = 4;

export interface VideoRange {
  readonly startMs: number;
  readonly endMs: number;
}

export interface ChartMetrics {
  readonly noteCount: number;
  readonly notesPerSecond: number;
  readonly peakNotes: number;
  readonly phraseNoteCounts: readonly number[];
  readonly chordCount: number;
  readonly chordShapes: ReadonlyMap<string, number>;
  readonly handNoteCounts: Readonly<Record<Hand, number>>;
  readonly fastSameHandCount: number;
  readonly fastJackCount: number;
  readonly patternCount: number;
  readonly topPatternCount: number;
  readonly trillPatternCount: number;
  readonly staircasePatternCount: number;
  readonly holdCount: number;
  readonly otherHandDuringHoldCount: number;
  readonly sameHandDuringHoldCount: number;
  readonly doubleHoldCount: number;
  readonly startTimesMs: ReadonlySet<number>;
}

function endOf(note: Note): number {
  return note.type === 'hold' ? note.endTimeMs : note.timeMs;
}

export function measureChart(
  chart: Chart,
  range: VideoRange,
  phraseStartsMs: readonly number[],
): ChartMetrics {
  const { laneCount, offsetMs } = chart;
  const notes = chart.notes
    .map((note): Note =>
      note.type === 'hold'
        ? {
            ...note,
            timeMs: note.timeMs - offsetMs,
            endTimeMs: note.endTimeMs - offsetMs,
          }
        : {
            ...note,
            timeMs: note.timeMs - offsetMs,
          },
    )
    .filter((note) => note.timeMs >= range.startMs && note.timeMs < range.endMs);

  const firstMs = notes[0]?.timeMs ?? 0;
  const lastMs = notes.at(-1)?.timeMs ?? 0;
  let peakNotes = 0;
  let firstAfter = 0;
  for (const [index, note] of notes.entries()) {
    while (
      (notes[firstAfter]?.timeMs ?? Number.POSITIVE_INFINITY) <
      note.timeMs + DENSITY_WINDOW_MS
    ) {
      firstAfter += 1;
    }
    peakNotes = Math.max(peakNotes, firstAfter - index);
  }

  const phraseBoundsMs = [
    ...phraseStartsMs.filter((startMs) => startMs > range.startMs && startMs < range.endMs),
    range.endMs,
  ];
  const phraseNoteCounts = phraseBoundsMs.map(
    (endMs, index) =>
      notes.filter(
        (note) =>
          note.timeMs >= (phraseBoundsMs[index - 1] ?? range.startMs) && note.timeMs < endMs,
      ).length,
  );

  const lanesByTime = new Map<number, Lane[]>();
  notes.forEach((note) =>
    lanesByTime.set(note.timeMs, [...(lanesByTime.get(note.timeMs) ?? []), note.lane]),
  );
  const chordShapes = new Map<string, number>();
  for (const lanes of lanesByTime.values()) {
    if (lanes.length > 1) {
      const shape = lanes
        .toSorted((a, b) => a - b)
        .map((lane) => lane + 1)
        .join('+');
      chordShapes.set(shape, (chordShapes.get(shape) ?? 0) + 1);
    }
  }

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
  const fastSameHandCount = singleRuns.flatMap((run) =>
    run.slice(1).filter((note, index) => {
      const previous = run[index];
      const hand = findHand(laneCount, note.lane);
      return (
        previous !== undefined &&
        hand !== 'center' &&
        previous.lane !== note.lane &&
        findHand(laneCount, previous.lane) === hand &&
        note.timeMs - previous.timeMs < CROWDED_GAP.minMs
      );
    }),
  ).length;

  const previousEndByLane = new Map<Lane, number>();
  let fastJackCount = 0;
  for (const note of notes) {
    const previousEndMs = previousEndByLane.get(note.lane);
    if (previousEndMs !== undefined && note.timeMs - previousEndMs < REVIEW.fastJackMs) {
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
  let otherHandDuringHoldCount = 0;
  let sameHandDuringHoldCount = 0;
  let doubleHoldCount = 0;
  for (const hold of holds) {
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

  return {
    noteCount: notes.length,
    notesPerSecond: notes.length / Math.max(1, msToSec(lastMs - firstMs)),
    peakNotes,
    phraseNoteCounts,
    chordCount: [...chordShapes.values()].reduce((sum, count) => sum + count, 0),
    chordShapes,
    handNoteCounts,
    fastSameHandCount,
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
    startTimesMs: new Set(notes.map((note) => note.timeMs)),
  };
}
