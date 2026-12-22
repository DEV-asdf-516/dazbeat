import { planMotion, projectAttack } from '../../../../pocketbase/seed/chartgen/laneMotion.js';
import { describe, expect, it } from 'vitest';
import type { ChartEvent } from '../../../../pocketbase/seed/chartgen/beatGrid.js';
import { searchLanes } from '../../../../pocketbase/seed/chartgen/laneSearch.js';
import type {
  DifficultyPlan,
  PlannedNote,
} from '../../../../pocketbase/seed/chartgen/noteSelection.js';
import type { Phrase, PhrasePlan } from '../../../../pocketbase/seed/chartgen/phrasePlan.js';

const LIMITS = {
  maxNotesPerSecond: 20,
  minGapMs: 50,
  comfortLaneGapMs: 100,
  minHoldMs: 200,
  minHoldSpanBeats: 1,
  minReleaseGapMs: 60,
};

const PHRASE: Phrase = {
  index: 0,
  firstBar: 1,
  lastBar: 1,
  startMs: 0,
  novelty: 0,
  motif: 0,
  source: null,
  lead: null,
  energy: 1,
};

const PHRASE_PLAN: PhrasePlan = {
  phrases: [PHRASE],
  phraseOfBar: new Map([[1, PHRASE]]),
  leadOfBar: new Map([[1, null]]),
};

function plannedTap(
  timeMs: number,
  { score = 1, ...flags }: { isChord: boolean; isCore: boolean; score?: number },
): PlannedNote {
  const attack = {
    voice: 'kick',
    source: 'adtof',
    corroboratedBy: null,
    timeMs,
    confidence: 1,
    audibilityDb: 0,
    isAccent: true,
    pitchMidi: null,
    sustainMs: 0,
    sustainConfidence: null,
  } as const;
  const event: ChartEvent = {
    timeMs,
    measuredTimeMs: timeMs,
    bar: 1,
    position: { kind: 'ungridded' },
    beatIntervalMs: null,
    layers: { kick: 1 },
    primaryLayer: 'kick',
    pitchMidi: null,
    sustainMs: 0,
    sustainConfidence: null,
    score,
    attacks: [attack],
    snap: {
      kind: 'raw',
      reason: 'free',
    },
    isAccent: true,
  };
  return {
    event,
    length: { kind: 'tap' },
    part: null,
    attack,
    stage: 'detail',
    ...flags,
  };
}

describe('searchLanes', () => {
  it('narrows an earlier chord when the full chord would leave no lane for the next core hit', () => {
    const plan: DifficultyPlan = {
      decisions: [],
      notes: [
        plannedTap(1000, {
          isChord: true,
          isCore: true,
        }),
        plannedTap(1083, {
          isChord: true,
          isCore: false,
        }),
        plannedTap(1167, {
          isChord: false,
          isCore: true,
        }),
      ],
      bars: [],
      alignment: null,
    };

    const result = searchLanes(
      plan,
      {
        difficulty: 'expert',
        laneCount: 4,
        offsetMs: 0,
        fastSameHandCap: null,
        limits: LIMITS,
      },
      PHRASE_PLAN,
    );

    expect(result.dropped).toEqual([]);
    expect([...new Set(result.notes.map((note) => note.timeMs))]).toEqual([1000, 1083, 1167]);
    expect(result.replanned.reducedChord).toBe(1);
  });

  it('keeps a narrowed chord through a beam full of full chords until the core hit it saves', () => {
    const plan: DifficultyPlan = {
      decisions: [],
      notes: [
        plannedTap(1000, {
          isChord: false,
          isCore: false,
        }),
        plannedTap(1500, {
          isChord: true,
          isCore: false,
        }),
        plannedTap(1583, {
          isChord: true,
          isCore: false,
        }),
        plannedTap(1667, {
          isChord: false,
          isCore: true,
        }),
      ],
      bars: [],
      alignment: null,
    };

    const result = searchLanes(
      plan,
      {
        difficulty: 'expert',
        laneCount: 4,
        offsetMs: 0,
        fastSameHandCap: null,
        limits: LIMITS,
      },
      PHRASE_PLAN,
    );

    expect(result.dropped).toEqual([]);
    expect([...new Set(result.notes.map((note) => note.timeMs))]).toEqual([1000, 1500, 1583, 1667]);
    expect(result.replanned.reducedChord).toBe(1);
  });

  it('leaves out a placeable side note when it would take the lane of a later core hit', () => {
    const plan: DifficultyPlan = {
      decisions: [],
      notes: [
        plannedTap(4505, {
          isChord: false,
          isCore: false,
        }),
        ...[4550, 4590, 4630, 4670].map((timeMs) =>
          plannedTap(timeMs, {
            isChord: false,
            isCore: true,
          }),
        ),
      ],
      bars: [],
      alignment: null,
    };

    const result = searchLanes(
      plan,
      {
        difficulty: 'expert',
        laneCount: 4,
        offsetMs: 0,
        fastSameHandCap: null,
        limits: LIMITS,
      },
      PHRASE_PLAN,
    );

    expect([...new Set(result.notes.map((note) => note.timeMs))]).toEqual([4550, 4590, 4630, 4670]);
    expect(result.dropped).toEqual([
      {
        timeMs: 4505,
        isCore: false,
        blockedLanes: [0, 1, 2, 3].map((lane) => ({
          lane,
          block: 'yielded',
        })),
      },
    ]);
  });

  it('leaves out the side note with the weaker evidence when either one would free the lane', () => {
    for (const [firstScore, secondScore] of [
      [0.032, 0.32],
      [0.32, 0.032],
    ] as const) {
      const plan: DifficultyPlan = {
        decisions: [],
        notes: [
          plannedTap(4505, {
            isChord: false,
            isCore: false,
            score: firstScore,
          }),
          plannedTap(4550, {
            isChord: false,
            isCore: false,
            score: secondScore,
          }),
          ...[4590, 4630, 4670].map((timeMs) =>
            plannedTap(timeMs, {
              isChord: false,
              isCore: true,
            }),
          ),
        ],
        bars: [],
        alignment: null,
      };

      const result = searchLanes(
        plan,
        {
          difficulty: 'expert',
          laneCount: 4,
          offsetMs: 0,
          fastSameHandCap: null,
          limits: LIMITS,
        },
        PHRASE_PLAN,
      );

      const weakerMs = firstScore < secondScore ? 4505 : 4550;
      expect(result.dropped.map(({ timeMs }) => timeMs)).toEqual([weakerMs]);
      expect([...new Set(result.notes.map((note) => note.timeMs))]).toEqual(
        [4505, 4550, 4590, 4630, 4670].filter((timeMs) => timeMs !== weakerMs),
      );
    }
  });

  it('keeps a narrowed chord across singles inside the same-lane gap until the core hit', () => {
    const plan: DifficultyPlan = {
      decisions: [],
      notes: [
        plannedTap(500, {
          isChord: false,
          isCore: false,
        }),
        plannedTap(1000, {
          isChord: true,
          isCore: false,
        }),
        plannedTap(1060, {
          isChord: false,
          isCore: false,
        }),
        plannedTap(1120, {
          isChord: false,
          isCore: false,
        }),
        plannedTap(1170, {
          isChord: false,
          isCore: true,
        }),
      ],
      bars: [],
      alignment: null,
    };

    const result = searchLanes(
      plan,
      {
        difficulty: 'expert',
        laneCount: 4,
        offsetMs: 0,
        fastSameHandCap: null,
        limits: LIMITS,
      },
      PHRASE_PLAN,
    );

    expect(result.dropped).toEqual([]);
    expect([...new Set(result.notes.map((note) => note.timeMs))]).toEqual([
      500, 1000, 1060, 1120, 1170,
    ]);
    expect(result.replanned.reducedChord).toBe(1);
  });
});

describe('4K motion preview', () => {
  function line(pitches: readonly (number | null)[], hasDrums = false): PlannedNote[] {
    return pitches.map((pitchMidi, i) => {
      const note = plannedTap(1000 + i * 350, {
        isCore: true,
        isChord: false,
      });
      const voice = i % 2 === 0 ? 'kick' : 'snare';
      const drum = {
        ...note.attack,
        voice,
      } as const;
      const vocal = {
        ...note.attack,
        voice: 'vocal',
        pitchMidi,
      } as const;
      return {
        ...note,
        attack: hasDrums ? drum : vocal,
        stage: 'lead',
        part: hasDrums ? 'drums' : 'vocal',
        event: {
          ...note.event,
          position: {
            kind: 'grid',
            division: 'beat',
            numerator: 0,
            denominator: 1,
            beatInBar: (i % 4) + 1,
          },
          layers: {
            kick: 1,
            vocal: 1,
          },
          pitchMidi: 72,
          attacks: [drum, vocal],
        },
      };
    });
  }
  function play(notes: readonly PlannedNote[], phrases = PHRASE_PLAN) {
    return searchLanes(
      {
        decisions: [],
        notes,
        bars: [],
        alignment: null,
      },
      {
        difficulty: 'hard',
        laneCount: 4,
        offsetMs: 0,
        fastSameHandCap: null,
        limits: LIMITS,
      },
      phrases,
      'accent',
    ).notes.map((n) => n.lane);
  }
  it('uses only the selected attack for contour, without changing the original group', () => {
    const vocal = line([53, 55, 58, 60, 62, 65, 68, 70]);
    const drums = line([53, 55, 58, 60, 62, 65, 68, 70], true);
    expect(play(vocal)).not.toEqual(play(drums));
    expect(play(vocal)).toEqual(
      play(
        vocal.map((n) => ({
          ...n,
          event: {
            ...n.event,
            primaryLayer: 'mix',
            pitchMidi: null,
          },
        })),
      ),
    );
    expect(drums.map((n) => projectAttack(n).event.pitchMidi)).toEqual(Array(8).fill(null));
    expect(vocal.map((n) => projectAttack(n).event.pitchMidi)).toEqual([
      53, 55, 58, 60, 62, 65, 68, 70,
    ]);
    expect(vocal.every((n) => n.event.pitchMidi === 72 && n.event.attacks.includes(n.attack))).toBe(
      true,
    );
    const unknown = line([60, null, 64]);
    expect(
      planMotion(
        unknown,
        unknown.map(() => PHRASE),
        'accent',
      ).every((m) => m.pitchStep === null),
    ).toBe(true);
  });
  it('recognizes a real trill, unrelated notes, slow re-entry and an empty section', () => {
    const cycle = (notes: readonly PlannedNote[]) =>
      planMotion(
        notes,
        notes.map(() => PHRASE),
        'accent',
      ).at(-1)?.cycle;
    expect(cycle(line([60, 64, 60, 64]))).toBe('intentional');
    expect(cycle(line([60, 64, 62, 64]))).toBe('incidental');
    expect(cycle(line([null, null, null, null], true))).toBe('intentional');
    expect(
      cycle(
        line([60, 64, 62, 64]).map((n, i) => ({
          ...n,
          event: {
            ...n.event,
            timeMs: i * 1000,
          },
        })),
      ),
    ).toBe('break');
    expect(planMotion([], [], 'accent')).toEqual([]);
  });
  it('reuses the phrase as a whole or mirrors it', () => {
    const source = line([60, 62, 65, 63]);
    const repeat = {
      ...PHRASE,
      index: 1,
      firstBar: 2,
      lastBar: 2,
      startMs: 2400,
      source: {
        firstBar: 1,
        similarity: 1,
      },
    };
    const notes = line([60, 62, 65, 63, 60, 62, 65, 63]).map((n, i) => ({
      ...n,
      event: {
        ...n.event,
        bar: i < 4 ? 1 : 2,
      },
    }));
    const lanes = play(notes, {
      phrases: [PHRASE, repeat],
      phraseOfBar: new Map([
        [1, PHRASE],
        [2, repeat],
      ]),
      leadOfBar: new Map([
        [1, 'vocal'],
        [2, 'vocal'],
      ]),
    });
    expect(lanes).toHaveLength(8);
    const first = lanes.slice(0, source.length);
    expect([first, first.map((l) => 3 - l)]).toContainEqual(lanes.slice(4));
  });
});
