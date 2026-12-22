import { describe, expect, it } from 'vitest';
import { findNoteConflicts } from '../../../../pocketbase/seed/chartgen/chartReview.js';
import type { Note } from '../../../../src/rhythm/types.js';

const LIMITS = {
  maxNotesPerSecond: 20,
  minGapMs: 50,
  comfortLaneGapMs: 100,
  minHoldMs: 200,
  minHoldSpanBeats: 1,
  minReleaseGapMs: 60,
};

describe('findNoteConflicts', () => {
  it('reports every tap inside a hold of the same lane and the repress at its end', () => {
    const notes: Note[] = [
      {
        type: 'hold',
        timeMs: 1000,
        endTimeMs: 2000,
        lane: 0,
      },
      {
        type: 'tap',
        timeMs: 1250,
        lane: 0,
      },
      {
        type: 'tap',
        timeMs: 1500,
        lane: 0,
      },
      {
        type: 'tap',
        timeMs: 2000,
        lane: 0,
      },
    ];

    expect(findNoteConflicts(notes, 'expert', LIMITS, 0)).toEqual([
      {
        kind: 'insideHold',
        timeMs: 1250,
        lane: 0,
      },
      {
        kind: 'insideHold',
        timeMs: 1500,
        lane: 0,
      },
      {
        kind: 'holdEndRepress',
        timeMs: 2000,
        lane: 0,
      },
    ]);
  });

  it('measures the gap after a repress tap from that tap', () => {
    const notes: Note[] = [
      {
        type: 'hold',
        timeMs: 1000,
        endTimeMs: 1500,
        lane: 1,
      },
      {
        type: 'tap',
        timeMs: 1800,
        lane: 1,
      },
      {
        type: 'tap',
        timeMs: 1900,
        lane: 1,
      },
    ];

    expect(findNoteConflicts(notes, 'expert', LIMITS, 0)).toEqual([
      {
        kind: 'sameLaneGap',
        timeMs: 1900,
        lane: 1,
      },
    ]);
  });
});
