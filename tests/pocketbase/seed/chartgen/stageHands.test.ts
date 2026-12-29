import { compareHands, restFingers } from '../../../../pocketbase/seed/chartgen/stageRecovery.js';
import { grips } from '../../../../pocketbase/seed/chartgen/stageFingers.js';
import { changeKeys, measureGaps } from '../../../../pocketbase/seed/chartgen/stagePatterns.js';
import { playNotes, releaseHandoffs } from '../../../../pocketbase/seed/chartgen/stageChords.js';
import { describe, expect, it } from 'vitest';
import type { EventAttack } from '../../../../pocketbase/seed/chartgen/beatGrid.js';
import type { DifficultyLimits } from '../../../../pocketbase/seed/chartgen/calibration.js';
import { findChartViolations } from '../../../../pocketbase/seed/chartgen/chartReview.js';
import { findHand, mirrorLane } from '../../../../pocketbase/seed/chartgen/laneAssignment.js';
import { selectStageHits } from '../../../../pocketbase/seed/chartgen/stageRhythm.js';
import { playSustains } from '../../../../pocketbase/seed/chartgen/stageHolds.js';
import { analyzeStage, type Scene } from '../../../../pocketbase/seed/chartgen/stageSound.js';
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
    motifSlot: null,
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

  it('uses a real hand for the space bar across short runs and gesture boundaries', () => {
    const hits = Array.from({ length: 72 }, (_, i) => hit(125 * i, i % 6, 6, 'pedal'));
    const notes = playHands(hits, 5, 'expert', limits);
    expect(notes).toHaveLength(hits.length);
    expect(notes.some((n) => n.lane === 2)).toBe(true);
    const even = new Set<string>();
    const odd = new Set<string>();
    for (const [index, n] of notes.entries()) {
      if (n.lane === 2) continue;
      const sides = index % 2 === 0 ? even : odd;
      sides.add(findHand(5, n.lane));
    }
    expect(even.size).toBe(1);
    expect(odd.size).toBe(1);
    expect(even).not.toEqual(odd);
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
        alignment: 1,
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
  function strikes(keys: readonly number[]) {
    const { sounds } = section(0.82, 500);
    const single = grips(4)[1];
    return measureGaps(
      keys.map((key, i) => {
        const sound = requireDefined(sounds[i], 'Missing test attack');
        const grip = requireDefined(
          single?.find((g) => g.center === key),
          'Missing grip',
        );
        return changeKeys(
          {
            grip,
            sound,
            timeMs: sound.timeMs + (i === 0 ? 200 : 0),
            fixed: [],
            hasHold: false,
            isFixedPhrase: false,
            width: 1,
            mirror: 0,
            reverse: 0,
            hands: 0,
            gap: 0,
          },
          grip,
          4,
        );
      }),
    );
  }
  it('keeps the hold key when its release hands the next attack to another finger', () => {
    const rows = strikes([1, 3, 2, 0, 3, 1]);
    const head = requireDefined(rows[0], 'Missing start');
    const end = requireDefined(rows[2], 'Missing next attack').timeMs;
    const anchors = (endTimeMs: number) =>
      releaseHandoffs([
        {
          ...head,
          hasHold: true,
          fixed: [
            {
              type: 'hold',
              timeMs: head.timeMs,
              lane: head.grip.center,
              endTimeMs,
            },
          ],
        },
        ...rows.slice(1),
      ]);
    expect(anchors(end)).toEqual(new Set([head.timeMs]));
    expect(anchors(end - 1).size).toBe(0);
    expect(anchors(end + 1).size).toBe(0);
    expect(releaseHandoffs(rows).size).toBe(0);
  });
  it('compares a revised hand path with both pending and completed songs, including mirrors', () => {
    const original = [0, 1, 3, 2, 1, 0];
    const answer = [0, 2, 1, 3, 2, 1];
    const edited = [3, 2, 1, 3, 0, 1];
    const a = strikes(original);
    const b = strikes(answer);
    const compare = compareHands([a, b]);
    compare(0, a, (admissible) => {
      expect(admissible()).toBe(true);
      a.splice(0, 6, ...strikes(answer.map((k) => 3 - k)));
      expect(admissible()).toBe(false);
      a.splice(0, 6, ...strikes(edited));
      expect(admissible()).toBe(true);
    });
    compare(1, b, (admissible) => {
      expect(admissible()).toBe(true);
      b.splice(0, 6, ...strikes(edited.map((k) => 3 - k)));
      expect(admissible()).toBe(false);
      b.splice(0, 6, ...strikes(original));
      expect(admissible()).toBe(true);
    });
  });
  it('rejects an unchecked mirror collision before accepting the final notes', () => {
    const a = strikes([0, 1, 3, 2, 1, 0]);
    const b = strikes([0, 2, 1, 3, 2, 1]);
    const compare = compareHands([a, b]);
    expect(() =>
      compare(0, a, () => {
        a.splice(0, a.length, ...strikes([3, 1, 2, 0, 1, 2]));
      }),
    ).toThrow('Hand reassignment exceeds pattern budget');
  });
  it('relieves a close solo pair on the same clock and honors a protected gesture and a rejected edit', () => {
    const guide = strikes([0, 1, 2, 0, 3, 1, 0, 2, 1, 3, 2, 3]);
    const rows = guide.slice();
    const chart = {
      songId: 'exercise',
      difficulty: 'normal' as const,
      laneCount: 4 as const,
      offsetMs: 0,
      notes: playNotes(guide),
    };
    const timeline = {
      beatTimesMs: [],
      beatLabels: [],
      barStartTimesMs: [],
      freeRanges: [],
      gridSegments: [],
      snapSpreadMs: 0,
      sigmaMs: null,
      frameMs: {},
      mixAttackTimesMs: [],
      events: [],
    };
    const recover = (protectedTimes: number[], canAccept: boolean) =>
      restFingers(
        rows,
        chart,
        guide,
        new Map(),
        limits,
        timeline,
        [],
        new Set(protectedTimes),
        () => canAccept,
        new Set(),
      );
    expect(recover([], false)).toBe(0);
    expect(
      recover(
        rows.slice(0, 2).map((r) => r.timeMs),
        true,
      ),
    ).toBe(0);
    expect(rows).toEqual(guide);
    expect(recover([], true)).toBe(1);
    expect(rows[0]?.grip.left).not.toBe(rows[1]?.grip.left);
    expect(playNotes(rows).map((n) => n.timeMs)).toEqual(chart.notes.map((n) => n.timeMs));
    expect(rows.slice(2)).toEqual(guide.slice(2));
  });
  it('links a returning rhythm to a bar inside a previous phrase and follows chained repeats', () => {
    const template = hit(1000, 0, 1);
    const phrases = [1, 4, 6].map((firstBar, index) => ({
      ...template.phrase,
      index,
      firstBar,
      lastBar: index === 0 ? 3 : firstBar + 1,
      source:
        index === 0
          ? null
          : {
              firstBar: firstBar - 2,
              similarity: 1,
            },
      startMs: firstBar * 2000,
    }));
    const events = Array.from({ length: 7 }, (_, i) => ({
      ...hit((i + 1) * 2000, 0, 1).event,
      bar: i + 1,
      position: {
        kind: 'grid' as const,
        division: 'downbeat' as const,
        beatInBar: 1,
        numerator: 0,
        denominator: 1,
      },
    }));
    const stage = analyzeStage({
      gameStartMs: 0,
      gameEndMs: 16000,
      audioToVideoOffsetMs: 0,
      envelope: {
        startMs: 0,
        hopMs: 10,
        values: Array<number>(1600).fill(1),
      },
      phrasePlan: {
        phrases,
        phraseOfBar: new Map(
          events.map(({ bar }) => [
            bar,
            requireDefined(
              phrases.find((p) => p.lastBar >= bar),
              'Missing phrase',
            ),
          ]),
        ),
        leadOfBar: new Map(),
      },
      timeline: {
        events,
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
    });
    const selected = selectStageHits(stage, 4, 'hard', limits);
    const slots = selected.map((s) => s.motifSlot);
    expect(slots).toHaveLength(7);
    expect(slots[0]).toBeNull();
    expect(slots[1]).not.toBeNull();
    expect(slots[1]).not.toBe(slots[2]);
    expect(slots.slice(3)).toEqual([slots[1], slots[2], slots[1], slots[2]]);
  });

  it('keeps the one-second budget even when a late Expert fill would fit the two-second window', () => {
    for (const [difficulty, spacing, cap] of [
      ['hard', 111, 8],
      ['expert', 92, 10],
    ] as const) {
      const scene = section(1, spacing);
      const chosen = selectStageHits(
        {
          scenes: [scene],
          theme: 'flow',
          density: 10,
        },
        6,
        difficulty,
        {
          ...limits,
          minGapMs: spacing,
        },
      );
      expect(chosen.length).toBeGreaterThan(cap);
      for (const [index, s] of chosen.entries()) {
        const prior = chosen[index - cap];
        if (prior) expect(s.timeMs - prior.timeMs).toBeGreaterThanOrEqual(1000);
      }
    }
  });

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
  it('allows simultaneous Expert holds only on two sustained voices and stops at the shared end', () => {
    const base = hit(1000, 0, 1, 'lift', 62);
    const line: EventAttack = {
      ...base.attack,
      source: 'basicPitch',
      sustainMs: 820,
      sustainConfidence: 0.9,
    };
    const draw = (difficulty: Difficulty, second: EventAttack) => {
      const both = {
        ...base,
        attack: line,
        chord: second,
        event: {
          ...base.event,
          attacks: [line, second],
        },
      };
      return playSustains(
        {
          songId: 'harmony',
          difficulty,
          laneCount: 4,
          offsetMs: 0,
          notes: [
            {
              type: 'tap',
              lane: 0,
              timeMs: 1000,
            },
            {
              type: 'tap',
              lane: 3,
              timeMs: 1000,
            },
          ],
        },
        [both, ...Array.from({ length: 16 }, (_, j) => hit(3500 + j * 600, 0, 1))],
        {
          events: [both.event],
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
        15000,
      )
        .notes.filter((n) => n.type === 'hold')
        .map((n) => n.endTimeMs);
    };
    const voice: EventAttack = {
      ...line,
      voice: 'vocal',
      sustainMs: 730,
    };
    expect(draw('expert', voice)).toEqual([1730, 1730]);
    expect(draw('hard', voice)).toHaveLength(1);
    expect(draw('expert', line)).toHaveLength(1);
    expect(
      draw('expert', {
        ...voice,
        timeMs: 1041,
      }),
    ).toHaveLength(1);
    expect(
      draw('expert', {
        ...voice,
        sustainMs: 150,
      }),
    ).toHaveLength(1);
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
    const trial = (lane: number, confidence: number, landingMs = 2000) => {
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
              timeMs: landingMs,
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
          {
            ...following,
            timeMs: landingMs,
          },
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
    expect(trial(3, 0.8, 1960)).toMatchObject({
      type: 'hold',
      endTimeMs: 1960,
    });
    expect(trial(3, 0.8, 1959)).toMatchObject({
      type: 'hold',
      endTimeMs: 2000,
    });
    expect(trial(3, 0.8, 2010)).toMatchObject({
      type: 'hold',
      endTimeMs: 2000,
    });
    const clipped = trial(0, 0.8);
    expect(clipped?.type === 'hold' && clipped.endTimeMs <= 1800).toBe(true);
    expect(trial(3, 0.1)?.type).toBe('tap');
  });
});
