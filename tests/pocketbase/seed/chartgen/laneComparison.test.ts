import { describe, expect, it } from 'vitest';
import {
  compareLoad,
  peakPairShare,
  sameRhythm,
} from '../../../../pocketbase/seed/chartgen/laneComparison.js';
import type { Chart, Note } from '../../../../src/rhythm/types.js';

const BASE = {
  fastSameHandCount: 0,
  quickJackCount: 0,
  fastJackCount: 0,
  maxHandNotesPerSecond: 3,
  handBias: 0,
  motifLaneKeep: 0.8,
  peakPairShare: 0.45,
};
const CHART: Chart = {
  songId: 'one',
  difficulty: 'hard',
  laneCount: 4,
  offsetMs: 20,
  notes: [
    {
      timeMs: 100,
      lane: 0,
      type: 'hold',
      endTimeMs: 300,
    },
    {
      timeMs: 100,
      lane: 1,
      type: 'tap',
    },
    {
      timeMs: 300,
      lane: 2,
      type: 'tap',
    },
  ],
};
describe('lane trial gates', () => {
  it('keeps simultaneous hits, hold boundaries, offsets and identity when lanes change', () => {
    expect(
      sameRhythm(CHART, {
        ...CHART,
        notes: CHART.notes
          .map((n) => ({
            ...n,
            lane: 3 - n.lane,
          }))
          .toReversed(),
      }),
    ).toBe(true);
    expect(
      sameRhythm(CHART, {
        ...CHART,
        offsetMs: 0,
      }),
    ).toBe(false);
    expect(
      sameRhythm(CHART, {
        ...CHART,
        notes: CHART.notes.slice(1),
      }),
    ).toBe(false);
    expect(
      sameRhythm(CHART, {
        ...CHART,
        notes: CHART.notes.map((n) =>
          n.type === 'hold'
            ? {
                ...n,
                endTimeMs: 301,
              }
            : n,
        ),
      }),
    ).toBe(false);
    expect(
      sameRhythm(CHART, {
        ...CHART,
        notes: CHART.notes.map((n) =>
          n.type === 'tap'
            ? {
                ...n,
                timeMs: n.timeMs + 1,
              }
            : n,
        ),
      }),
    ).toBe(false);
  });
  it('merges directions, counts same-key pairs and hold starts, breaks on chords', () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    expect(peakPairShare([])).toBeNull();
    expect(peakPairShare(CHART.notes)).toBeNull();
    expect(
      peakPairShare([
        tap(0, 1),
        {
          type: 'hold',
          timeMs: 100,
          lane: 0,
          endTimeMs: 175,
        },
        tap(200, 1),
        tap(300, 1),
        tap(400, 1),
        tap(400, 2),
        tap(500, 0),
      ]),
    ).toBeCloseTo(2 / 3);
  });
  it('accepts ties and consistently absent motif data, rejects lost evidence and load increases', () => {
    expect(compareLoad(BASE, BASE)).toEqual([]);
    const free = {
      ...BASE,
      motifLaneKeep: null,
    };
    expect(compareLoad(free, free)).toEqual([]);
    expect(compareLoad(BASE, free)).toEqual(['missing:motifLaneKeep']);
    expect(
      compareLoad(BASE, {
        ...BASE,
        peakPairShare: null,
      }),
    ).toEqual(['missing:peakPairShare']);
    expect(
      compareLoad(BASE, {
        ...BASE,
        fastJackCount: Number.NaN,
      }),
    ).toEqual(['missing:fastJackCount']);
    for (const key of Object.keys(BASE)) {
      const value = key === 'motifLaneKeep' ? 0 : 4;
      expect(
        compareLoad(BASE, {
          ...BASE,
          [key]: value,
        }),
      ).toEqual(['worse:' + key]);
    }
  });
});
