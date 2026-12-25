import { describe, expect, it } from 'vitest';
import { measureFullLoad, rateFullLevels } from '../../../../pocketbase/seed/chartgen/fullLevel.js';
import { DIFFICULTIES } from '../../../../src/data/songs.js';
import { getDistance } from '../../../../src/range.js';
import { LANE_COUNTS } from '../../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount, Note } from '../../../../src/rhythm/types.js';

function entry(laneCount: LaneCount, difficulty: Difficulty, stepMs: number) {
  const chart: Chart = {
    songId: 'fixture',
    laneCount,
    difficulty,
    offsetMs: 0,
    notes: Array.from({ length: 72 }, (_, i) => ({
      type: 'tap',
      lane: i % 2 === 0 ? 0 : laneCount - 1,
      timeMs: stepMs * i,
    })),
  };
  return {
    laneCount,
    difficulty,
    chart,
  };
}

describe('full-set difficulty', () => {
  it.each(LANE_COUNTS)(
    'represents every half-level and keeps the tier order in %i keys',
    (laneCount) => {
      const observed = new Map(DIFFICULTIES.map((d) => [d, new Set<number>()]));
      for (let gapMs = 120; gapMs <= 950; gapMs += 5) {
        const charts = DIFFICULTIES.map((d) => entry(laneCount, d, gapMs));
        const levels = rateFullLevels(charts.toReversed())[`${laneCount}`];
        let previous = 0;
        for (const d of DIFFICULTIES) {
          const level = levels?.[d] ?? 0;
          expect(level - previous).toBeGreaterThanOrEqual(0.5);
          observed.get(d)?.add(level);
          previous = level;
        }
      }
      expect(observed.get('easy')).toEqual(new Set([1, 1.5, 2]));
      expect(observed.get('normal')).toEqual(new Set([2, 2.5, 3]));
      expect(observed.get('hard')).toEqual(new Set([3, 3.5, 4, 4.5]));
      expect(observed.get('expert')).toEqual(new Set([3.5, 4, 4.5, 5]));
    },
  );

  it('keeps partial levels independent across keyboard sizes even on an inverted input', () => {
    const charts = [
      entry(5, 'easy', 160),
      entry(5, 'normal', 900),
      entry(6, 'hard', 135),
      entry(6, 'expert', 900),
      entry(4, 'expert', 900),
    ];
    expect(rateFullLevels(charts)).toEqual({
      '4': { expert: 3.5 },
      '5': {
        easy: 2,
        normal: 2.5,
      },
      '6': {
        hard: 4.5,
        expert: 5,
      },
    });
    expect(rateFullLevels([])).toEqual({});
  });

  it('uses a common raw load before tier bounds and ignores title, lead-in and mirror direction', () => {
    const original = entry(5, 'easy', 400).chart;
    const notes = original.notes.map((n, i) => ({
      ...n,
      lane: i % 5,
    }));
    const load = measureFullLoad({
      ...original,
      notes,
    });
    DIFFICULTIES.forEach((difficulty) =>
      expect(
        measureFullLoad({
          ...original,
          difficulty,
          songId: 'other',
          offsetMs: 80,
          notes: notes
            .map((n) => ({
              ...n,
              timeMs: n.timeMs + 137,
              lane: 4 - n.lane,
            }))
            .toReversed(),
        }),
      ).toBeCloseTo(load, 9),
    );
  });

  it('avoids jumps when an attack crosses a window edge by one millisecond', () => {
    const at = (ms: number) => measureFullLoad(entry(4, 'easy', ms).chart);
    expect(getDistance(at(499), at(500))).toBeLessThan(0.03);
  });

  it('measures bursts, one-hand demand, chords and releases in addition to sustained speed', () => {
    const regular = entry(6, 'hard', 450).chart;
    const load = measureFullLoad(regular);
    const withNotes = (notes: readonly Note[]) =>
      measureFullLoad({
        ...regular,
        notes,
      });
    expect(measureFullLoad(entry(6, 'hard', 320).chart)).toBeGreaterThan(load);
    expect(
      withNotes(
        regular.notes.map((n, i) => ({
          ...n,
          lane: i % 3,
        })),
      ),
    ).toBeGreaterThan(load);
    expect(
      withNotes(
        regular.notes.map((n, i) =>
          i > 0 && i < 12
            ? {
                ...n,
                timeMs: 160 * i,
              }
            : n,
        ),
      ),
    ).toBeGreaterThan(load);
    expect(
      withNotes(
        regular.notes.map((n, i) =>
          i % 6 === 0
            ? {
                ...n,
                type: 'hold',
                endTimeMs: n.timeMs + 325,
              }
            : n,
        ),
      ),
    ).toBeGreaterThan(load);
    expect(
      withNotes(
        regular.notes.map((n, i) =>
          i % 6 === 1
            ? {
                ...n,
                timeMs: n.timeMs - 450,
              }
            : n,
        ),
      ),
    ).toBeGreaterThan(load);
  });
});
