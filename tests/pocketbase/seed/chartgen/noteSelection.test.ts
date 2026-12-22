import { compareLanes } from '../../../../pocketbase/seed/chartgen/laneComparison.js';
import { describe, expect, it } from 'vitest';
import { requireDefined } from '../../../../src/invariant.js';
import { isInRange } from '../../../../src/range.js';
import type {
  ChartEvent,
  ChartTimeline,
  EventAttack,
} from '../../../../pocketbase/seed/chartgen/beatGrid.js';
import type { DifficultyLimits } from '../../../../pocketbase/seed/chartgen/calibration.js';
import { measureChart, WHOLE_RANGE } from '../../../../pocketbase/seed/chartgen/chartMetrics.js';
import type { SoundLayer } from '../../../../pocketbase/seed/chartgen/chartFeatures.js';
import type {
  ArrangementStage,
  LinePart,
} from '../../../../pocketbase/seed/chartgen/chartPolicy.js';
import {
  planDifficulties,
  type RhythmSource,
  type SongRhythm,
} from '../../../../pocketbase/seed/chartgen/noteSelection.js';
import type { ModelChart } from '../../../../pocketbase/seed/chartgen/onsetScores.js';
import { planPhrases, type Phrase } from '../../../../pocketbase/seed/chartgen/phrasePlan.js';
import {
  describeRhythmLines,
  type EventRole,
  type LineHit,
} from '../../../../pocketbase/seed/chartgen/rhythmLine.js';
import type { Chart, Difficulty } from '../../../../src/rhythm/types.js';

const BAR_MS = 4000;
const LIMITS: DifficultyLimits = {
  maxNotesPerSecond: 8,
  minGapMs: 300,
  comfortLaneGapMs: 300,
  minHoldMs: 400,
  minHoldSpanBeats: 1,
  minReleaseGapMs: 100,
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

interface HitSpec {
  readonly timeMs: number;
  readonly attackMs?: number;
  readonly stage: ArrangementStage;
  readonly isAccent?: boolean;
  readonly patternScore?: number;
  readonly corroboratedBy?: EventAttack['corroboratedBy'];
  readonly voice?: SoundLayer;
  readonly part?: LinePart;
  readonly sustainMs?: number;
  readonly otherAttacks?: readonly EventAttack[];
}

function attackAt({
  timeMs,
  attackMs = timeMs,
  isAccent = false,
  corroboratedBy = 'mixAttack',
  voice = 'kick',
  sustainMs = 0,
}: HitSpec): EventAttack {
  return {
    voice,
    source: 'stemOnset',
    corroboratedBy,
    timeMs: attackMs,
    confidence: 1,
    audibilityDb: 0,
    isAccent,
    pitchMidi: null,
    sustainMs,
    sustainConfidence: sustainMs > 0 ? 1 : null,
  };
}

function phraseOfBar(bar: number): Phrase {
  return bar === 1
    ? PHRASE
    : {
        ...PHRASE,
        index: bar - 1,
        firstBar: bar,
        lastBar: bar,
        startMs: (bar - 1) * BAR_MS,
        motif: bar - 1,
      };
}

function songOf(
  specs: readonly HitSpec[],
  mixAttackTimesMs: readonly number[] = [],
  leadPart: LinePart | null = null,
): SongRhythm {
  const barCount = Math.max(1, ...specs.map((spec) => Math.floor(spec.timeMs / BAR_MS) + 1));
  const bars = Array.from({ length: barCount }, (_, index) => index + 1);
  const phrases = bars.map(phraseOfBar);
  const lines = new Map<ChartEvent, EventRole>();
  const events = specs.map((spec): ChartEvent => {
    const attack = attackAt(spec);
    const bar = Math.floor(spec.timeMs / BAR_MS) + 1;
    const event: ChartEvent = {
      timeMs: spec.timeMs,
      measuredTimeMs: attack.timeMs,
      bar,
      position: { kind: 'ungridded' },
      beatIntervalMs: null,
      layers: { [attack.voice]: 1 },
      primaryLayer: attack.voice,
      pitchMidi: null,
      sustainMs: attack.sustainMs,
      sustainConfidence: attack.sustainConfidence,
      score: spec.patternScore ?? 1,
      attacks: [attack, ...(spec.otherAttacks ?? [])],
      snap: {
        kind: 'raw',
        reason: 'free',
      },
      isAccent: spec.isAccent ?? false,
    };
    const hit: LineHit = {
      kind: 'hit',
      event,
      phrase: requireDefined(phrases[bar - 1], 'Missing phrase', bar),
      stage: spec.stage,
      part: spec.part ?? null,
      attack,
      score: event.score,
      patternScore: spec.patternScore ?? 1,
      patternShare: 0,
      isOpening: false,
    };
    lines.set(event, spec.corroboratedBy === null ? { kind: 'silent' } : hit);
    return event;
  });
  const timeline: ChartTimeline = {
    beatTimesMs: [],
    beatLabels: [],
    barStartTimesMs: [0, ...bars.map((bar) => bar * BAR_MS)],
    freeRanges: [
      {
        startMs: 0,
        endMs: barCount * BAR_MS,
        trackerBeatIntervalMs: null,
      },
    ],
    gridSegments: [],
    snapSpreadMs: 0,
    sigmaMs: null,
    frameMs: {
      stemOnset: 10,
      mixOnset: 10,
      basicPitch: 10,
      adtof: 10,
    },
    mixAttackTimesMs,
    events,
  };
  return {
    timeline,
    bounds: {
      gameStartMs: 0,
      gameEndMs: barCount * BAR_MS,
      minOffsetMs: 0,
      maxOffsetMs: 0,
    },
    phrasePlan: {
      phrases,
      phraseOfBar: new Map(phrases.map((phrase) => [phrase.firstBar, phrase])),
      leadOfBar: new Map(bars.map((bar) => [bar, leadPart])),
    },
    lines,
    limits: {
      easy: LIMITS,
      normal: LIMITS,
      hard: LIMITS,
      expert: LIMITS,
    },
  };
}

function modelChartOf(difficulty: Difficulty, timesMs: readonly number[]): ModelChart {
  return {
    songKey: 'song',
    generatorVersion: 'test',
    model: 'v32',
    revision: 'r',
    license: 'l',
    files: [],
    keyCount: 4,
    difficulty,
    seed: 0,
    wavSha256: 'wav',
    analysisSha256: 'analysis',
    calibrationSha256: 'calibration',
    audioToVideoOffsetMs: 0,
    device: null,
    precision: null,
    status: 'ok',
    reason: null,
    fallback: null,
    resources: null,
    conversion: null,
    notes: timesMs.map((timeMs) => ({
      timeMs,
      lane: 0,
      endTimeMs: null,
    })),
  };
}

function modelSource(song: SongRhythm, timesMs: readonly number[]): RhythmSource {
  return {
    kind: 'model',
    modelCharts: (['easy', 'normal', 'hard', 'expert'] as const).map((difficulty) =>
      modelChartOf(difficulty, timesMs),
    ),
    dspPlans: planDifficulties(song, { kind: 'dsp' }),
  };
}

const noteTimesMs = (plan: { readonly notes: readonly { readonly event: ChartEvent }[] }) =>
  plan.notes.map((note) => note.event.timeMs);

describe('planDifficulties', () => {
  it('places a core accent before a clearer non-core hit that would block it', () => {
    const song = songOf([
      {
        timeMs: 1500,
        stage: 'lead',
        patternScore: 5,
      },
      {
        timeMs: 1750,
        stage: 'lead',
        isAccent: true,
        patternScore: 1,
      },
    ]);

    const { easy } = planDifficulties(song, { kind: 'dsp' });

    expect(noteTimesMs(easy)).toEqual([1750]);
    expect(easy.decisions.find(({ event }) => event.timeMs === 1500)?.decision).toMatchObject({
      kind: 'excluded',
      reason: 'gap',
      blockedByMs: 1750,
      isCore: false,
    });
  });

  it('places a core accent of the next phrase before a non-core hit of the phrase before it', () => {
    const song = songOf([
      {
        timeMs: 3900,
        stage: 'lead',
        patternScore: 5,
      },
      {
        timeMs: 4100,
        stage: 'lead',
        isAccent: true,
        patternScore: 1,
      },
    ]);

    const { easy } = planDifficulties(song, { kind: 'dsp' });

    expect(noteTimesMs(easy)).toEqual([4100]);
    expect(easy.decisions.find(({ event }) => event.timeMs === 3900)?.decision).toMatchObject({
      kind: 'excluded',
      reason: 'gap',
      blockedByMs: 4100,
      isCore: false,
    });
  });

  it('keeps the selected attack and original chord evidence in both plans', () => {
    const other = attackAt({
      timeMs: 1000,
      voice: 'kick',
      stage: 'detail',
    });
    const song = songOf([
      {
        timeMs: 1000,
        voice: 'vocal',
        stage: 'lead',
        part: 'vocal',
        otherAttacks: [other],
      },
    ]);
    for (const source of [{ kind: 'dsp' } as const, modelSource(song, [1000])]) {
      const plan = planDifficulties(song, source).expert;
      const note = requireDefined(plan.notes[0], 'Expected selected hit');
      expect(note.attack).toBe(note.event.attacks[0]);
      expect(note.event.attacks[1]).toBe(other);
      expect(note.stage).toBe('lead');
      expect(note.attack.voice).toBe('vocal');
    }
  });

  it('keeps the difficulty stages for model hits', () => {
    const song = songOf([
      {
        timeMs: 1000,
        stage: 'lead',
      },
      {
        timeMs: 2250,
        stage: 'detail',
      },
    ]);

    const { easy, expert } = planDifficulties(song, modelSource(song, [1000, 2250]));

    expect(noteTimesMs(easy)).toEqual([1000]);
    expect(easy.decisions.find(({ event }) => event.timeMs === 2250)?.decision).toMatchObject({
      kind: 'excluded',
      reason: 'stage',
    });
    expect(noteTimesMs(expert)).toEqual([1000, 2250]);
  });

  it('recovers a model hit on a mix attack when only an uncorroborated attack is near', () => {
    const song = songOf(
      [
        {
          timeMs: 500,
          stage: 'lead',
        },
        {
          timeMs: 1280,
          stage: 'lead',
          corroboratedBy: null,
        },
      ],
      [1225],
    );

    const { expert } = planDifficulties(song, modelSource(song, [500, 1250]));

    expect(expert.alignment?.recovered.map((event) => event.measuredTimeMs)).toEqual([1225]);
    expect(noteTimesMs(expert)).toContain(1225);
    const recovered = requireDefined(
      expert.notes.find((n) => n.event.timeMs === 1225),
      'Missing recovered hit',
    );
    expect(recovered.event).toBe(expert.alignment?.recovered[0]);
    expect(recovered.attack).toBe(recovered.event.attacks[0]);
    expect(recovered.stage).toBe('detail');
    expect(recovered.attack.source).toBe('modelRecovered');
  });

  it('keeps a model phrase whose model hits are all fixed core hits', () => {
    const song = songOf([
      {
        timeMs: 1000,
        stage: 'lead',
        isAccent: true,
      },
      {
        timeMs: 1500,
        stage: 'detail',
      },
      {
        timeMs: 2000,
        stage: 'lead',
        isAccent: true,
      },
    ]);

    const { expert } = planDifficulties(song, modelSource(song, [1000, 2000]));

    expect(noteTimesMs(expert)).toEqual([1000, 2000]);
    expect(expert.decisions.find(({ event }) => event.timeMs === 1500)?.decision).toMatchObject({
      kind: 'excluded',
      reason: 'unmatched',
    });
  });

  it('ends a hold before the next attack of its part when that attack sits in a later bundle', () => {
    const tightLimits: DifficultyLimits = {
      ...LIMITS,
      minGapMs: 50,
      minReleaseGapMs: 50,
    };
    const song = songOf(
      [
        {
          timeMs: 1000,
          stage: 'lead',
          isAccent: true,
          voice: 'vocal',
          part: 'vocal',
          sustainMs: 1000,
        },
        {
          timeMs: 1700,
          stage: 'lead',
          isAccent: true,
          otherAttacks: [
            attackAt({
              timeMs: 1600,
              stage: 'lead',
              voice: 'vocal',
              corroboratedBy: null,
            }),
          ],
        },
      ],
      [],
      'vocal',
    );

    const { expert } = planDifficulties(
      {
        ...song,
        limits: {
          easy: tightLimits,
          normal: tightLimits,
          hard: tightLimits,
          expert: tightLimits,
        },
      },
      { kind: 'dsp' },
    );

    expect(expert.notes.find((note) => note.event.timeMs === 1000)?.length).toEqual({
      kind: 'hold',
      endTimeMs: 1550,
    });
  });

  it('ends a hold before a separate attack of its part that snapped to the same time', () => {
    const song = songOf(
      [
        {
          timeMs: 1000,
          attackMs: 970,
          stage: 'lead',
          isAccent: true,
          voice: 'vocal',
          part: 'vocal',
          sustainMs: 1100,
        },
        {
          timeMs: 1000,
          attackMs: 1030,
          stage: 'lead',
          voice: 'vocal',
          part: 'vocal',
          corroboratedBy: null,
        },
        {
          timeMs: 3000,
          stage: 'lead',
          isAccent: true,
        },
      ],
      [],
      'vocal',
    );

    const { expert } = planDifficulties(song, { kind: 'dsp' });

    expect(expert.notes.find((note) => note.event.measuredTimeMs === 970)?.length).toEqual({
      kind: 'tap',
    });
  });
});

function measureNotes(song: SongRhythm, notes: Chart['notes']): ReturnType<typeof measureChart> {
  return measureChart(
    {
      songId: 'song',
      difficulty: 'expert',
      laneCount: 4,
      offsetMs: 0,
      notes,
    },
    WHOLE_RANGE,
    {
      phraseStartsMs: [0],
      timeline: song.timeline,
      phrasePlan: song.phrasePlan,
      lines: song.lines,
      audioToVideoOffsetMs: 0,
      gameStartMs: Number.NEGATIVE_INFINITY,
      gameEndMs: Number.POSITIVE_INFINITY,
      envelope: null,
    },
  );
}

describe('measureChart separated attacks and holds', () => {
  it('counts a separated attack pair without its own notes as not kept', () => {
    const song = songOf(
      (['kick', 'snare', 'kick', 'snare'] as const).map((voice, index) => ({
        timeMs: 1000 + index * 400,
        stage: 'lead',
        voice,
      })),
    );

    const metrics = measureNotes(
      song,
      [1000, 1400].map((timeMs) => ({
        type: 'tap',
        timeMs,
        lane: 0,
      })),
    );

    expect(metrics.separatedAttackKeep).toBeCloseTo(1 / 3);
  });

  it('agrees with a bass hold that follows the bass sustain', () => {
    const song = songOf([
      {
        timeMs: 1000,
        stage: 'lead',
        voice: 'bass',
        part: 'bass',
        sustainMs: 1000,
      },
    ]);

    const metrics = measureNotes(song, [
      {
        type: 'hold',
        timeMs: 1000,
        endTimeMs: 2000,
        lane: 0,
      },
    ]);

    expect(metrics.holdAgreement).toBe(1);
  });
});

describe('measureChart rest violations', () => {
  it('counts a note on a mix attack as on sound and a note on an uncorroborated attack as a rest violation', () => {
    const song = songOf(
      [
        {
          timeMs: 500,
          stage: 'lead',
        },
        {
          timeMs: 2000,
          stage: 'lead',
          corroboratedBy: null,
        },
      ],
      [1225],
    );
    const restViolationsOf = (timeMs: number): number =>
      measureChart(
        {
          songId: 'song',
          difficulty: 'expert',
          laneCount: 4,
          offsetMs: 0,
          notes: [
            {
              type: 'tap',
              timeMs,
              lane: 0,
            },
          ],
        },
        WHOLE_RANGE,
        {
          phraseStartsMs: [0],
          timeline: song.timeline,
          phrasePlan: song.phrasePlan,
          lines: song.lines,
          audioToVideoOffsetMs: 0,
          gameStartMs: Number.NEGATIVE_INFINITY,
          gameEndMs: Number.POSITIVE_INFINITY,
          envelope: null,
        },
      ).restViolationCount;

    expect([500, 1225, 2000, 3000].map(restViolationsOf)).toEqual([0, 0, 1, 1]);
  });
});

describe('describeRhythmLines', () => {
  it('answers only where the held lead note has ended', () => {
    const song = songOf(
      [
        {
          timeMs: 1000,
          stage: 'lead',
          voice: 'vocal',
          part: 'vocal',
          sustainMs: 1400,
        },
        {
          timeMs: 1500,
          stage: 'detail',
        },
        {
          timeMs: 2600,
          stage: 'detail',
        },
      ],
      [],
      'vocal',
    );

    const lines = describeRhythmLines(song.timeline, song.phrasePlan);

    const stageAt = (timeMs: number): string | undefined => {
      const role = lines.get(
        requireDefined(
          song.timeline.events.find((event) => event.timeMs === timeMs),
          'Missing event',
          timeMs,
        ),
      );
      return role?.kind === 'hit' ? role.stage : role?.kind;
    };
    expect([1000, 1500, 2600].map(stageAt)).toEqual(['lead', 'detail', 'answer']);
  });

  it('opens a line at the lead attack itself when an earlier hit shares its bundle', () => {
    const song = songOf(
      [
        {
          timeMs: 1000,
          stage: 'lead',
          voice: 'vocal',
          part: 'vocal',
          sustainMs: 700,
        },
        {
          timeMs: 1980,
          attackMs: 2020,
          stage: 'lead',
          voice: 'vocal',
          part: 'vocal',
          otherAttacks: [
            attackAt({
              timeMs: 1980,
              stage: 'detail',
            }),
          ],
        },
      ],
      [],
      'vocal',
    );
    const lines = describeRhythmLines(song.timeline, song.phrasePlan);
    const reattack = lines.get(
      requireDefined(
        song.timeline.events.find((event) => event.timeMs === 1980),
        'Missing event',
        1980,
      ),
    );

    const metrics = measureNotes(
      {
        ...song,
        lines,
      },
      [1000, 1980].map((timeMs) => ({
        type: 'tap' as const,
        timeMs,
        lane: 0,
      })),
    );

    expect(reattack?.kind === 'hit' && reattack.isOpening).toBe(true);
    expect([metrics.lineRestCount, metrics.brokenLineRestCount]).toEqual([1, 0]);
  });

  it('times the held lead note from its own attack, not from its bundle', () => {
    const song = songOf(
      [
        {
          timeMs: 1000,
          attackMs: 1040,
          stage: 'lead',
          voice: 'vocal',
          part: 'vocal',
          sustainMs: 680,
          otherAttacks: [
            attackAt({
              timeMs: 1000,
              stage: 'detail',
            }),
          ],
        },
        {
          timeMs: 1700,
          stage: 'detail',
        },
        {
          timeMs: 2000,
          stage: 'lead',
          voice: 'vocal',
          part: 'vocal',
          sustainMs: 100,
        },
        {
          timeMs: 2600,
          stage: 'detail',
        },
      ],
      [],
      'vocal',
    );
    const lines = describeRhythmLines(song.timeline, song.phrasePlan);
    const roleAt = (timeMs: number): EventRole | undefined =>
      lines.get(
        requireDefined(
          song.timeline.events.find((event) => event.timeMs === timeMs),
          'Missing event',
          timeMs,
        ),
      );

    const metrics = measureNotes(
      {
        ...song,
        lines,
      },
      [1000, 2000].map((timeMs) => ({
        type: 'tap' as const,
        timeMs,
        lane: 0,
      })),
    );

    expect(
      [1000, 1700, 2000, 2600].map((timeMs) => {
        const role = roleAt(timeMs);
        return role?.kind === 'hit' ? role.stage : role?.kind;
      }),
    ).toEqual(['lead', 'detail', 'lead', 'answer']);
    const secondLead = roleAt(2000);
    expect(secondLead?.kind === 'hit' && secondLead.isOpening).toBe(false);
    expect(metrics.lineRestCount).toBe(0);
  });
});

describe('planPhrases', () => {
  const songWithLateMixAttack = (mixAttackTimesMs: readonly number[]): SongRhythm => {
    const song = songOf(
      [
        {
          timeMs: 1000,
          stage: 'lead',
          isAccent: true,
        },
        {
          timeMs: 3500,
          stage: 'lead',
          isAccent: true,
        },
      ],
      mixAttackTimesMs,
    );
    const bounds = {
      ...song.bounds,
      gameEndMs: 2 * BAR_MS,
    };
    const phrasePlan = planPhrases(song.timeline, bounds);
    return {
      ...song,
      bounds,
      phrasePlan,
      lines: describeRhythmLines(song.timeline, phrasePlan),
    };
  };

  it('gives a bar with only a mix attack in the game range a phrase of its own', () => {
    const plain = songWithLateMixAttack([1000, 3500]).phrasePlan;
    const covered = songWithLateMixAttack([1000, 3500, 5500]).phrasePlan;

    expect(covered.phrases.slice(0, plain.phrases.length)).toEqual(plain.phrases);
    expect(covered.phrases.slice(plain.phrases.length)).toMatchObject([
      {
        index: plain.phrases.length,
        firstBar: 2,
        lastBar: 2,
        source: null,
        lead: null,
      },
    ]);
    expect(covered.leadOfBar.get(2)).toBeNull();
  });

  it('plans a phrase over the mix attacks of a song without DSP events', () => {
    const song = songOf([], [1000, 2000]);
    const phrasePlan = planPhrases(song.timeline, song.bounds);
    const planned = {
      ...song,
      phrasePlan,
      lines: describeRhythmLines(song.timeline, phrasePlan),
    };

    const { expert } = planDifficulties(planned, modelSource(planned, [1000, 2000, 3000]));

    expect(phrasePlan.phrases).toMatchObject([
      {
        firstBar: 1,
        lastBar: 1,
        source: null,
        lead: null,
      },
    ]);
    expect(expert.alignment?.unsupportedMs).toEqual([3000]);
    expect(noteTimesMs(expert)).toEqual([1000, 2000]);
  });

  it('ranks the energy of a phrase with only mix attacks inside 0 to 1', () => {
    const barCount = 10;
    const song = songOf(
      Array.from({ length: barCount }, (_, index) => ({
        timeMs: index * BAR_MS + 1000,
        stage: 'lead' as const,
        isAccent: true,
      })),
      [barCount * BAR_MS + 1000],
    );

    const { phrases } = planPhrases(song.timeline, {
      ...song.bounds,
      gameEndMs: (barCount + 1) * BAR_MS,
    });

    expect(phrases.length).toBeGreaterThan(2);
    expect(phrases.at(-1)).toMatchObject({
      firstBar: barCount + 1,
      lastBar: barCount + 1,
      energy: 0,
    });
    expect(phrases.every(({ energy }) => isInRange(energy, 0, 1))).toBe(true);
  });

  it('keeps a model hit on a mix attack after the last DSP event in the hybrid plan', () => {
    const song = songWithLateMixAttack([1000, 3500, 5500]);

    const { expert } = planDifficulties(song, modelSource(song, [1000, 3500, 5500]));

    expect(expert.alignment?.unsupportedMs).toEqual([]);
    expect(noteTimesMs(expert)).toContain(5500);
  });
});

describe('trial selection', () => {
  const song = songOf([
    {
      timeMs: 1000,
      voice: 'kick',
      stage: 'lead',
    },
  ]);
  const plan = planDifficulties(song, { kind: 'dsp' }).expert;
  const chart = {
    songId: 'test',
    difficulty: 'expert',
    laneCount: 4,
    offsetMs: 0,
    notes: [
      {
        timeMs: 1000,
        lane: 0,
        type: 'tap',
      },
    ],
  } as const;
  const context = {
    phraseStartsMs: [0],
    timeline: song.timeline,
    phrasePlan: song.phrasePlan,
    lines: song.lines,
    audioToVideoOffsetMs: 0,
    gameStartMs: 0,
    gameEndMs: 2500,
    envelope: null,
  };
  it('keeps A with explicit reasons if all proposals are rejected or change the hit plan', () => {
    const result = compareLanes(chart, plan, context, (_, style) => {
      if (style === 'response')
        return {
          kind: 'valid',
          chart: {
            ...chart,
            offsetMs: 1,
          },
          planned: null,
        };
      return {
        kind: 'rejected',
        reason: 'heldHand',
      };
    });
    expect(result.selected).toBe('original');
    expect(result.trials[0]?.chart).toBe(chart);
    expect(result.trials.at(-1)?.reasons).toEqual(['rhythm-changed']);
    expect(result.trials.at(-2)?.reasons).toEqual(['heldHand']);
    expect(result.trace[0]?.lanes).toEqual([0]);
    expect(
      compareLanes(chart, null, context, () => {
        throw new Error('unreachable');
      }).reason,
    ).toBe('no-traceable-plan');
  });
  it('uses a deterministic choice among equally safe proposals for any song key', () => {
    for (const songId of ['one', 'two']) {
      const original = {
        ...chart,
        songId,
      };
      const result = compareLanes(original, plan, context, (_, style) => ({
        kind: 'valid',
        planned: null,
        chart: {
          ...original,
          notes: [
            {
              timeMs: 1000,
              type: 'tap',
              lane: style === 'accent' ? 2 : 1,
            },
          ],
        },
      }));
      expect(result.selected).toBe('accent');
      expect(result.trace[0]?.lanes).toEqual([2]);
    }
  });
});
