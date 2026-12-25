import { describe, expect, it } from 'vitest';
import type { EventAttack } from '../../../../pocketbase/seed/chartgen/beatGrid.js';
import type { DifficultyLimits } from '../../../../pocketbase/seed/chartgen/calibration.js';
import { findChartViolations } from '../../../../pocketbase/seed/chartgen/chartReview.js';
import { findHand, mirrorLane } from '../../../../pocketbase/seed/chartgen/laneAssignment.js';
import { selectStageHits } from '../../../../pocketbase/seed/chartgen/stageRhythm.js';
import { playSustains } from '../../../../pocketbase/seed/chartgen/stageHolds.js';
import type { Scene } from '../../../../pocketbase/seed/chartgen/stageSound.js';
import { playHands } from '../../../../pocketbase/seed/chartgen/stageHands.js';
import type { StageHit, StageShape } from '../../../../pocketbase/seed/chartgen/stageTypes.js';
import { LANE_COUNTS } from '../../../../src/rhythm/lanes.js';
import { requireDefined } from '../../../../src/invariant.js';
import type { Difficulty } from '../../../../src/rhythm/types.js';

const limits: DifficultyLimits = {
  maxNotesPerSecond: 7.5,
  minGapMs: 92,
  comfortLaneGapMs: 250,
  minHoldMs: 276,
  minHoldSpanBeats: 1,
  minReleaseGapMs: 0,
};

function hit(
  timeMs: number,
  step: number,
  noteCount: number,
  shape: StageShape = 'stair',
  pitchMidi: number | null = null,
): StageHit {
  const attack: EventAttack = {
    timeMs,
    confidence: 1,
    audibilityDb: 0,
    isAccent: step === 0,
    voice: 'melody',
    pitchMidi,
    sustainMs: 0,
    sustainConfidence: null,
    source: 'stemOnset',
    corroboratedBy: 'mixAttack',
  };
  return {
    timeMs,
    attack,
    step,
    groupLength: noteCount,
    shape,
    hook: shape,
    response: 0,
    theme: 'flow',
    energy: 0.65,
    chord: null,
    phrase: {
      index: 0,
      firstBar: 1,
      lastBar: 1,
      startMs: 0,
      novelty: 0,
      motif: 0,
      source: null,
      lead: 'melody',
      energy: 0.65,
    },
    event: {
      timeMs,
      measuredTimeMs: timeMs,
      bar: 1,
      position: { kind: 'ungridded' },
      beatIntervalMs: 500,
      layers: { melody: 1 },
      primaryLayer: 'melody',
      pitchMidi,
      sustainMs: 0,
      sustainConfidence: null,
      score: 1,
      attacks: [attack],
      snap: {
        kind: 'raw',
        reason: 'free',
      },
      isAccent: attack.isAccent,
    },
  };
}

const gaps: Record<Difficulty, number> = {
  easy: 368,
  normal: 184,
  hard: 111,
  expert: 92,
};
const shapes: StageShape[] = [
  'stair',
  'cascade',
  'orbit',
  'pedal',
  'reply',
  'break',
  'trill',
  'lift',
];
const tiers: Difficulty[] = ['easy', 'normal', 'hard', 'expert'];
describe('Stage hand paths', () => {
  it('lands every attack through dense group boundaries while keeping release space for each finger', () => {
    for (const lanes of LANE_COUNTS)
      for (const level of tiers) {
        const gap = gaps[level];
        const sequence = shapes.flatMap((shape, i) =>
          Array.from({ length: 6 }, (_, step) => {
            const at = (i * 6 + step) * gap;
            const n = hit(at, step, 6, shape);
            return {
              ...n,
              chord:
                step === 0
                  ? {
                      ...n.attack,
                      voice: 'kick' as const,
                    }
                  : null,
            };
          }),
        );
        const notes = playHands(sequence, lanes, level, {
          ...limits,
          minGapMs: gap,
        });
        const times = new Set(sequence.map((s) => s.timeMs));
        expect(new Set(notes.map((n) => n.timeMs))).toEqual(times);
        expect(new Set(notes.map((n) => n.lane)).size).toEqual(lanes);
        expect(findChartViolations(notes, times, level, lanes, limits, 0)).toEqual([]);
        const last = new Map<number, number>();
        const hands = new Map<string, number>();
        for (const n of notes) {
          const hand = findHand(lanes, n.lane);
          expect(n.timeMs - (last.get(n.lane) ?? -Infinity)).toBeGreaterThanOrEqual(200);
          expect(n.timeMs - (hands.get(hand) ?? -Infinity)).toBeGreaterThanOrEqual(180);
          hands.set(hand, n.timeMs);
          last.set(n.lane, n.timeMs);
        }
        if (level === 'expert' || level === 'hard' || level === 'easy')
          expect(notes.length).toBe(sequence.length);
      }
  });

  it('keeps the closing doubles after a forced hand roll without overloading the first hand', () => {
    const sequence = [0, 183, 365, 458, 550, 735, 918].map((timeMs, i) => {
      const stroke = hit(timeMs, 0, 1);
      if (i !== 1 && i !== 5 && i !== 6) return stroke;
      return {
        ...stroke,
        chord: {
          ...stroke.attack,
          voice: 'kick' as const,
        },
      };
    });
    for (const k of [4, 6] as const) {
      const notes = playHands(sequence, k, 'expert', limits);
      expect(notes).toHaveLength(10);
      ['left', 'right'].forEach((hand) =>
        expect(notes.filter((n) => findHand(k, n.lane) === hand)).toHaveLength(5),
      );
    }
  });

  it('does not spend the shared thumb on a chord, or strand the next attack after a double', () => {
    const hits = [0, 184, 395, 579, 1400].map((t, i) => {
      const n = hit(t, i, 5, 'pedal');
      return {
        ...n,
        chord: {
          ...n.attack,
          voice: 'kick' as const,
        },
      };
    });
    for (const lanes of LANE_COUNTS) {
      const notes = playHands(hits, lanes, 'normal', {
        ...limits,
        minGapMs: 184,
      });
      for (const { timeMs } of hits) {
        const held = notes.filter((n) => n.timeMs === timeMs);
        expect(held.length).toBeGreaterThan(0);
        if (held.length === 2)
          expect(held.map((n) => findHand(lanes, n.lane))).toEqual(['left', 'right']);
      }
      expect(notes.filter((n) => n.timeMs === 1400)).toHaveLength(2);
      expect(
        findChartViolations(notes, new Set(hits.map((s) => s.timeMs)), 'normal', lanes, limits, 0),
      ).toEqual([]);
    }
  });

  it('honours rising and falling melody contours and replays an actual returning hook', () => {
    for (const lanes of LANE_COUNTS) {
      const up = Array.from({ length: lanes }, (_, i) => hit(i * 600, i, lanes, 'stair', 60 + i));
      const down = up.map((n, i) => hit(n.timeMs, i, lanes, 'stair', 70 - i));
      const asc = playHands(up, lanes, 'normal', limits).map((n) => n.lane);
      const desc = playHands(down, lanes, 'normal', limits).map((n) => n.lane);
      expect(asc).toEqual(Array.from({ length: lanes }, (_, i) => i));
      expect(desc).toEqual(asc.map((k) => mirrorLane(lanes, k)));
      const repeat = up.map((n) => ({
        ...n,
        timeMs: n.timeMs + 6000,
        response: 1,
      }));
      expect(playHands([...up, ...repeat], lanes, 'normal', limits).map((n) => n.lane)).toEqual([
        ...asc,
        ...asc,
      ]);
    }
  });

  it('keeps six different motions on the same unpitched pulse, with a deterministic result', () => {
    const variants = shapes.map((shape) => {
      const hits = Array.from({ length: 6 }, (_, i) => hit(i * 480, i, 6, shape));
      const notes = playHands(hits, 6, 'hard', limits);
      expect(playHands(hits, 6, 'hard', limits)).toEqual(notes);
      return notes.map((n) => n.lane).join('');
    });
    expect(new Set(variants).size).toBeGreaterThanOrEqual(6);
    expect(requireDefined(variants[0], 'Missing stair')).not.toBe(variants[2]);
    expect(playHands([], 5, 'expert', limits)).toEqual([]);
  });
});

describe('Stage notes and breath', () => {
  function section(energy: number, spacing = 125): Scene {
    const first = hit(1000, 0, 4);
    const sounds = Array.from({ length: 96 }, (_, i) => {
      const timeMs = 1000 + i * spacing;
      const h = hit(timeMs, i % 4, 4);
      const event = {
        ...h.event,
        bar: Math.floor(i / 16) + 1,
      };
      return {
        timeMs,
        event,
        attacks: event.attacks,
        power: i % 4 === 0 ? 1.4 : 0.75,
        hook: '',
        recurrence: 1,
      };
    });
    return {
      energy,
      sounds,
      phrase: {
        ...first.phrase,
        energy,
        lastBar: 6,
      },
      startMs: 1000,
      endMs: 1000 + 96 * spacing,
      theme: 'flow',
      shape: 'cascade',
    };
  }
  it('keeps a fuller climax under the sliding two-second input budget', () => {
    for (const count of LANE_COUNTS) {
      const draw = (energy: number) =>
        selectStageHits(
          {
            scenes: [section(energy)],
            theme: 'flow',
            density: 8,
          },
          count,
          'expert',
          limits,
        );
      const peak = draw(1);
      expect(peak.length).toBeGreaterThan(draw(0).length);
      const times = new Set(section(1).sounds.map((x) => x.timeMs));
      expect(peak.every((s) => times.has(s.timeMs) && s.chord === null)).toBe(true);
      for (const [i, s] of peak.entries()) {
        const earlier = peak[i - 15];
        if (earlier) expect(s.timeMs - earlier.timeMs).toBeGreaterThanOrEqual(2000);
      }
    }
  });
  it('follows continuous attacks across bars, breathing at a measured dip or silence on every layout', () => {
    const phrase = section(1, 150);
    const sounds = phrase.sounds;
    const dip = requireDefined(sounds[27], 'Missing dip');
    const gap = requireDefined(sounds[56], 'Missing rest');
    const broken = sounds
      .filter((s) => s !== gap)
      .map((s) =>
        s === dip
          ? {
              ...s,
              power: 0.18,
            }
          : s,
      );
    for (const count of LANE_COUNTS) {
      const play = (line: Scene['sounds']) =>
        selectStageHits(
          {
            scenes: [
              {
                ...phrase,
                sounds: line,
              },
            ],
            theme: 'flow',
            density: 1000 / 150,
          },
          count,
          'expert',
          limits,
        ).map((h) => h.timeMs);
      expect(play(sounds)).toEqual(sounds.map((s) => s.timeMs));
      expect(play(broken)).toEqual(
        sounds.filter((s) => s !== gap && s !== dip).map((s) => s.timeMs),
      );
    }
  });
  it('reserves the other hand for a playable response under a pitched lead', () => {
    const head = hit(1000, 0, 3, 'lift', 63);
    const vocal: EventAttack = {
      ...head.attack,
      source: 'basicPitch',
      voice: 'vocal',
      sustainMs: 870,
      sustainConfidence: 0.83,
    };
    const lead = {
      ...head,
      attack: vocal,
      event: {
        ...head.event,
        attacks: [vocal],
      },
    };
    const duet = [lead, hit(1240, 1, 3, 'lift', 66), hit(1490, 2, 3, 'lift', 71)];
    for (const count of LANE_COUNTS) {
      const notes = playHands(duet, count, 'expert', limits);
      const sides = notes.map((n) => findHand(count, n.lane));
      expect(sides).not.toContain('center');
      expect(sides[0]).not.toBe(sides[1]);
      expect(sides[1]).toBe(sides[2]);
      const result = playSustains(
        {
          difficulty: 'expert',
          laneCount: count,
          songId: 'duet',
          offsetMs: 0,
          notes,
        },
        duet,
        {
          events: duet.map((h) => h.event),
          beatTimesMs: [],
          beatLabels: [],
          barStartTimesMs: [],
          freeRanges: [],
          gridSegments: [],
          snapSpreadMs: 0,
          sigmaMs: null,
          frameMs: {},
          mixAttackTimesMs: [],
        },
        limits,
        3000,
      );
      expect(result.notes[0]).toMatchObject({
        type: 'hold',
        endTimeMs: 1870,
      });
    }
  });
  it('only doubles distinct voices and leaves room to switch between hands', () => {
    const phrase = section(1, 200);
    const layer = (voice: EventAttack['voice']) =>
      phrase.sounds.map((s) => {
        const attacks = [
          ...s.attacks,
          {
            ...requireDefined(s.attacks[0], 'Missing part'),
            voice,
          },
        ];
        return {
          ...s,
          attacks,
          event: {
            ...s.event,
            attacks,
          },
        };
      });
    for (const k of LANE_COUNTS) {
      const play = (voice: EventAttack['voice']) =>
        selectStageHits(
          {
            scenes: [
              {
                ...phrase,
                sounds: layer(voice),
              },
            ],
            theme: 'flow',
            density: 5,
          },
          k,
          'expert',
          limits,
        );
      expect(play('melody').some((s) => s.chord)).toBe(false);
      const doubles = play('kick').filter((s) => s.chord);
      expect(doubles.length).toBeGreaterThan(10);
      for (const [i, s] of doubles.entries()) {
        const earlier = doubles[i - 4];
        if (earlier) expect(s.timeMs - earlier.timeMs).toBeGreaterThanOrEqual(1000);
      }
    }
  });
  it('clips a tail at a new articulation, leaves a free hand and rejects unsupported sustains', () => {
    const h = hit(1000, 0, 2, 'lift', 65);
    const attack: EventAttack = {
      ...h.attack,
      source: 'basicPitch',
      sustainMs: 2100,
      sustainConfidence: 0.85,
    };
    const following = hit(2000, 1, 2, 'stair', 70);
    const leading = {
      ...h,
      attack,
      event: {
        ...h.event,
        attacks: [attack],
      },
    };
    const timeline = {
      events: [
        leading.event,
        {
          ...following.event,
          attacks: [
            {
              ...attack,
              timeMs: 2000,
            },
          ],
        },
      ],
      beatTimesMs: [],
      beatLabels: [],
      barStartTimesMs: [],
      freeRanges: [],
      gridSegments: [],
      snapSpreadMs: 0,
      sigmaMs: null,
      frameMs: {},
      mixAttackTimesMs: [],
    };
    const trial = (lane: number, confidence: number) => {
      const tone = {
        ...attack,
        sustainConfidence: confidence,
      };
      return playSustains(
        {
          songId: 'test',
          difficulty: 'hard',
          offsetMs: 0,
          laneCount: 4,
          notes: [
            {
              type: 'tap',
              timeMs: 1000,
              lane: 0,
            },
            {
              type: 'tap',
              timeMs: 2000,
              lane,
            },
          ],
        },
        [
          {
            ...leading,
            event: {
              ...leading.event,
              attacks: [tone],
            },
          },
          following,
        ],
        timeline,
        limits,
        5000,
      ).notes[0];
    };
    expect(trial(3, 0.8)).toMatchObject({
      type: 'hold',
      endTimeMs: 2000,
    });
    const clipped = trial(0, 0.8);
    expect(clipped?.type === 'hold' && clipped.endTimeMs <= 1800).toBe(true);
    expect(trial(3, 0.1)?.type).toBe('tap');
  });
});
