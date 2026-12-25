import { stageFullSustains } from '../../../../pocketbase/seed/chartgen/sustain.js';
import { scoreFigures } from '../../../../pocketbase/seed/chartgen/sustainScore.js';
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
  arrangePhrases,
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
import type { Chart, Difficulty, LaneCount } from '../../../../src/rhythm/types.js';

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

describe('phrase arrangement preview', () => {
  function section(
    energy: number,
    voice: SoundLayer = 'kick',
    isConfirmed = true,
    answerMs = 3100,
  ): SongRhythm {
    const hits: HitSpec[] = Array.from({ length: 8 }, (_, i): HitSpec => ({
      timeMs: 100 + i * 380,
      stage: i === 6 ? 'answer' : 'lead',
      voice: i === 6 ? 'melody' : 'vocal',
      part: i === 6 ? 'melody' : 'vocal',
    }));
    const specs: HitSpec[] = [
      ...hits,
      {
        timeMs: 2020,
        voice,
        part: voice === 'bass' ? 'bass' : 'drums',
        stage: 'detail',
        isAccent: true,
        corroboratedBy: isConfirmed ? 'mixAttack' : null,
      },
      {
        timeMs: answerMs,
        voice,
        part: voice === 'bass' ? 'bass' : 'drums',
        stage: 'detail',
        isAccent: true,
        corroboratedBy: isConfirmed ? 'mixAttack' : null,
      },
    ];
    const song = songOf(
      specs.toSorted((a, b) => a.timeMs - b.timeMs),
      [],
      'vocal',
    );
    const phrase: Phrase = {
      ...PHRASE,
      energy,
      lead: 'vocal',
    };
    const lines = new Map<ChartEvent, EventRole>();
    song.lines.forEach((role, event) =>
      lines.set(
        event,
        role.kind === 'hit'
          ? {
              ...role,
              phrase,
            }
          : role,
      ),
    );
    return {
      ...song,
      lines,
      phrasePlan: {
        phrases: [phrase],
        phraseOfBar: new Map([[1, phrase]]),
        leadOfBar: new Map([[1, 'vocal']]),
      },
    };
  }
  const onset = (e: ChartEvent): number => (e.timeMs === 2380 ? 0.12 : 0.8);
  it('changes the performed rhythm with energy, retaining every lead and its original attack', () => {
    const quiet = section(0.1);
    const high = section(0.9);
    const base = planDifficulties(quiet, { kind: 'dsp' }).hard;
    const loud = planDifficulties(high, { kind: 'dsp' }).hard;
    expect(noteTimesMs(base)).toEqual(noteTimesMs(loud));
    const spaced = arrangePhrases(quiet, 'hard', base, onset, 'contrast', () => true);
    const drive = arrangePhrases(high, 'hard', loud, onset, 'contrast', () => true);
    expect(spaced.edits[0]?.removed).toEqual([2380]);
    expect(drive.edits[0]?.added).toEqual([3100]);
    expect(noteTimesMs(drive.plan)).not.toContain(2020);
    const added = requireDefined(
      drive.plan.notes.find((n) => n.event.timeMs === 3100),
      'Missing answer',
    );
    expect(added.attack).toBe(added.event.attacks[0]);
    expect(added.attack.voice).toBe('kick');
    expect(spaced.plan.notes.filter((n) => n.stage === 'lead')).toEqual(
      base.notes.filter((n) => n.stage === 'lead'),
    );
    expect(noteTimesMs(base)).toEqual(noteTimesMs(loud));
    expect(spaced.plan.decisions.find((d) => d.event.timeMs === 2380)?.decision).toMatchObject({
      reason: 'phraseRest',
    });
  });
  it('changes the response voice with actual evidence and ignores unsupported or weak onsets', () => {
    const bass = section(1, 'bass');
    const plan = planDifficulties(bass, { kind: 'dsp' }).hard;
    const answer = arrangePhrases(bass, 'hard', plan, onset, 'contrast', () => true);
    expect(answer.plan.notes.at(-1)?.attack.voice).toBe('bass');
    expect(answer.edits[0]?.focus).toBe('bass');
    const weak = arrangePhrases(
      bass,
      'hard',
      plan,
      () => 0.05,
      'contrast',
      () => true,
    );
    expect(weak.plan.notes).toEqual(plan.notes);
    const silent = section(1, 'kick', false);
    const quietPlan = planDifficulties(silent, { kind: 'dsp' }).hard;
    expect(
      arrangePhrases(silent, 'hard', quietPlan, onset, 'contrast', () => true).plan.notes,
    ).toEqual(quietPlan.notes);
  });
  it('does not remove held notes, chords, core hits or unsupported rests', () => {
    const song = section(0.1);
    const plan = planDifficulties(song, { kind: 'dsp' }).hard;
    for (const change of [
      { isCore: true },
      { isChord: true },
      {
        length: {
          kind: 'hold',
          endTimeMs: 2700,
        },
      },
    ] as const) {
      const protectedPlan = {
        ...plan,
        notes: plan.notes.map((n) =>
          n.event.timeMs === 2380
            ? {
                ...n,
                ...change,
              }
            : n,
        ),
      };
      const revised = arrangePhrases(song, 'hard', protectedPlan, onset, 'contrast', () => true);
      expect(revised.plan.notes).toEqual(protectedPlan.notes);
    }
    expect(arrangePhrases(song, 'hard', plan, onset, 'breath', () => false).plan.notes).toEqual(
      plan.notes,
    );
  });
  it('does not count a second detector on the same or nearly identical attack as a new rhythm', () => {
    for (const ms of [2380, 2380.4, 2430]) {
      const song = section(0.9, 'kick', true, ms);
      const plan = planDifficulties(song, { kind: 'dsp' }).hard;
      const result = arrangePhrases(song, 'hard', plan, onset, 'exchange', () => true);
      expect(result.plan.notes).toEqual(plan.notes);
      expect(result.edits[0]?.added).toEqual([]);
      expect(result.edits[0]?.removed).toEqual([]);
    }
  });
  it('retains the source and return bars even with clear extra evidence', () => {
    const song = section(1);
    const phrase = requireDefined(song.phrasePlan.phrases[0], 'Missing source');
    const reply = {
      ...phrase,
      index: 1,
      firstBar: 2,
      lastBar: 2,
      source: {
        firstBar: 1,
        similarity: 1,
      },
    };
    const plan = planDifficulties(song, { kind: 'dsp' }).hard;
    const repeated = {
      ...song,
      phrasePlan: {
        ...song.phrasePlan,
        phrases: [phrase, reply],
        phraseOfBar: new Map([
          [1, phrase],
          [2, reply],
        ]),
      },
    };
    const trial = arrangePhrases(repeated, 'hard', plan, onset, 'contrast', () => true);
    expect(trial.plan.notes).toEqual(plan.notes);
    expect(trial.edits.every((e) => e.added.length + e.removed.length === 0)).toBe(true);
  });
  it('can exchange two real events while keeping the hit count and excluding the original weaker one', () => {
    const song = section(0.9);
    const plan = planDifficulties(song, { kind: 'dsp' }).hard;
    const variant = arrangePhrases(song, 'hard', plan, onset, 'exchange', () => true);
    expect(variant.plan.notes.length).toBe(plan.notes.length);
    expect(noteTimesMs(variant.plan)).not.toContain(2380);
    expect(noteTimesMs(variant.plan)).toContain(3100);
  });
});

describe('sustain release planning', () => {
  const limits = {
    ...LIMITS,
    minGapMs: 100,
    minHoldMs: 276,
  };
  const offsetMs = 17;
  const tone = (
    timeMs: number,
    voice: SoundLayer,
    sustainMs: number,
    options: Partial<EventAttack> = {},
  ): EventAttack => ({
    ...attackAt({
      timeMs,
      voice,
      sustainMs,
      stage: 'lead',
    }),
    source: 'basicPitch',
    pitchMidi: 60,
    ...options,
  });
  function figures(
    attacks: EventAttack[],
    lanes: number[],
    difficulty: Difficulty = 'expert',
    pulse = 1,
  ) {
    const song = songOf(
      attacks.map((a) => ({
        timeMs: a.timeMs,
        stage: 'lead',
        isAccent: a.isAccent,
        otherAttacks: [a],
      })),
      [],
      'vocal',
    );
    const timeline = {
      ...song.timeline,
      events: song.timeline.events.map((e) => ({
        ...e,
        beatIntervalMs: 400,
      })),
    };
    const chart: Chart = {
      songId: 'test',
      difficulty,
      laneCount: 4,
      offsetMs,
      notes: lanes.map((lane, i) => ({
        type: 'tap',
        lane,
        timeMs: requireDefined(attacks[i], 'Missing input').timeMs + offsetMs,
      })),
    };
    const context = {
      timeline,
      phraseStartsMs: [0],
      phrasePlan: song.phrasePlan,
      lines: song.lines,
      audioToVideoOffsetMs: 100,
      gameStartMs: 0,
      gameEndMs: 4000,
      envelope: {
        startMs: 0,
        hopMs: 10,
        values: Array<number>(400).fill(pulse),
      },
    };
    return scoreFigures(chart, context, limits, new Set(chart.notes.map((n) => n.timeMs)));
  }
  function fullSet(
    laneCount: LaneCount,
    difficulty: Difficulty,
    head: readonly number[],
    sounds: readonly EventAttack[],
  ) {
    const padding = Array.from({ length: 90 }, (_, i) => tone(3000 + 700 * i, 'kick', 0));
    const events = [...sounds, ...padding];
    const inputs = events.map((a): HitSpec => ({
      timeMs: a.timeMs,
      stage: 'lead',
      otherAttacks: [a],
    }));
    const song = songOf(inputs, [], 'vocal');
    const timeline = {
      ...song.timeline,
      events: song.timeline.events.map((e) => ({
        ...e,
        beatIntervalMs: 400,
      })),
    };
    const chart: Chart = {
      songId: 'test',
      difficulty,
      laneCount,
      offsetMs,
      notes: events.map((attack, i) => ({
        type: 'tap',
        lane: head[i] ?? i % laneCount,
        timeMs: attack.timeMs + offsetMs,
      })),
    };
    const context = {
      timeline,
      phraseStartsMs: [0],
      phrasePlan: song.phrasePlan,
      lines: describeRhythmLines(timeline, song.phrasePlan),
      audioToVideoOffsetMs: 100,
      gameStartMs: 0,
      gameEndMs: 70000,
      envelope: {
        startMs: 0,
        hopMs: 10,
        values: Array<number>(7000).fill(1),
      },
    };
    const tierLimits = {
      ...limits,
      minHoldSpanBeats: difficulty === 'easy' ? 2 : 1,
      minHoldMs: difficulty === 'easy' ? 552 : 276,
      minGapMs: difficulty === 'easy' ? 368 : 100,
    };
    const trial = stageFullSustains(
      {
        after: chart,
        reason: 'unchanged',
        gestures: [],
      },
      context,
      tierLimits,
    );
    expect(trial.after.notes.map((n) => [n.timeMs, n.lane])).toEqual(
      chart.notes.map((n) => [n.timeMs, n.lane]),
    );
    return trial;
  }

  it.each([4, 5, 6] as const)(
    'stages an exposed cadence in every difficulty at %i keys',
    (laneCount) => {
      const lane = laneCount === 5 ? 2 : laneCount - 1;
      for (const difficulty of ['easy', 'normal', 'hard', 'expert'] as const) {
        const result = fullSet(laneCount, difficulty, [lane], [tone(200, 'vocal', 900)]);
        expect(result.reason).toBe('accepted');
        expect(result.moves).toMatchObject([
          {
            kind: 'breath',
            lane,
            timeMs: 217,
            endTimeMs: 1117,
          },
        ]);
      }
    },
  );
  it('keeps both hands free on beginner charts and demands two beats for Easy', () => {
    const sounds = [tone(200, 'vocal', 800), tone(600, 'melody', 0)];
    expect(fullSet(6, 'hard', [2, 3], sounds).moves[0]?.kind).toBe('answer');
    expect(fullSet(6, 'normal', [2, 3], sounds).moves).toEqual([]);
    expect(fullSet(6, 'easy', [2, 3], sounds).moves).toEqual([]);
    const oneAndHalf = [tone(200, 'vocal', 600)];
    expect(fullSet(4, 'easy', [0], oneAndHalf).moves).toEqual([]);
    expect(fullSet(4, 'normal', [0], oneAndHalf).moves[0]?.kind).toBe('breath');
  });
  it('keeps the shared fifth key free of overlapping side notes in both directions', () => {
    const inputs = [tone(200, 'vocal', 900), tone(480, 'bass', 0), tone(680, 'melody', 0)];
    expect(fullSet(5, 'expert', [1, 3, 4], inputs).moves[0]?.kind).toBe('answer');
    expect(fullSet(5, 'expert', [2, 3, 4], inputs).moves).toEqual([]);
    expect(fullSet(5, 'expert', [1, 2, 4], inputs).moves).toEqual([]);
  });
  it('splits a six-key keyboard at 2/3 and restricts duets to opposing hands on Expert', () => {
    const sounds = [tone(200, 'vocal', 800), tone(700, 'bass', 800)];
    const duet = fullSet(6, 'expert', [2, 3], sounds);
    expect(duet.moves.map((m) => m.kind)).toEqual(['duet', 'duet']);
    expect(fullSet(6, 'expert', [1, 2], sounds).moves.some((m) => m.kind === 'duet')).toBe(false);
    expect(fullSet(6, 'hard', [2, 3], sounds).moves.some((m) => m.kind === 'duet')).toBe(false);
    expect(fullSet(5, 'expert', [2, 3], sounds).moves.some((m) => m.kind === 'duet')).toBe(false);
  });

  it('keeps staggered two-voice overlap in Expert and reserves both release edges', () => {
    const input = [tone(200, 'vocal', 800), tone(700, 'bass', 800)];
    const pair = figures(input, [0, 3]).find((f) => f.moves[0]?.kind === 'duet');
    expect(pair?.moves).toMatchObject([
      {
        timeMs: 217,
        endTimeMs: 1017,
        partnerMs: 717,
      },
      {
        timeMs: 717,
        endTimeMs: 1517,
        partnerMs: 217,
      },
    ]);
    expect(figures(input, [0, 3], 'hard').some((f) => f.moves[0]?.kind === 'duet')).toBe(false);
    expect(figures(input, [0, 1]).some((f) => f.moves[0]?.kind === 'duet')).toBe(false);
    expect(
      figures([tone(200, 'vocal', 800), tone(700, 'vocal', 800)], [0, 3]).some(
        (f) => f.moves[0]?.kind === 'duet',
      ),
    ).toBe(false);
  });
  it('allows a hand-off only when the partner starts after the release gap', () => {
    const pair = figures([tone(200, 'vocal', 640), tone(1000, 'melody', 600)], [1, 3], 'hard').find(
      (f) => f.moves[0]?.kind === 'relay',
    );
    expect(pair?.moves).toMatchObject([
      {
        timeMs: 217,
        partnerMs: 1017,
      },
      {
        timeMs: 1017,
        partnerMs: 217,
      },
    ]);
    expect(pair?.moves[0]?.endTimeMs).toBeLessThanOrEqual(917);
  });
  it('requires a full beat of support even if the minimum millisecond length is met', () => {
    const play = (sound: EventAttack) =>
      figures([sound, tone(470, 'melody', 0), tone(640, 'bass', 0)], [0, 2, 3]);
    expect(play(tone(200, 'vocal', 700)).some((f) => f.moves[0]?.kind === 'answer')).toBe(true);
    [
      tone(200, 'vocal', 399),
      tone(200, 'vocal', 700, { sustainConfidence: 0.299 }),
      tone(200, 'vocal', 700, { corroboratedBy: null }),
      tone(200, 'vocal', 700, { audibilityDb: -25 }),
    ].forEach((a) => expect(play(a)).toEqual([]));
  });
  it('does not ring through a fresh attack of the same voice', () => {
    const list = figures(
      [tone(200, 'vocal', 1300), tone(600, 'vocal', 0), tone(850, 'bass', 0)],
      [0, 3, 2],
    );
    expect(list.flatMap((f) => f.moves).every((m) => m.endTimeMs <= 617)).toBe(true);
  });
  it('leaves recovery space before a strong drum entrance, never a weak one', () => {
    const input = [tone(200, 'melody', 900), tone(1000, 'bass', 0, { isAccent: true })];
    const launch = (pulse: number) =>
      figures(input, [0, 3], 'hard', pulse)
        .flatMap((f) => f.moves)
        .find((m) => m.kind === 'launch');
    expect(launch(1)).toMatchObject({
      timeMs: 217,
      targetMs: 1017,
      endTimeMs: 917,
    });
    const accented = figures(
      [tone(200, 'melody', 900), tone(1000, 'bass', 0), tone(1000, 'vocal', 0)],
      [0, 1, 3],
      'hard',
    );
    expect(accented.flatMap((f) => f.moves).find((m) => m.kind === 'launch')).toMatchObject({
      timeMs: 217,
      targetMs: 1017,
      endTimeMs: 817,
    });
    expect(launch(0)).toBeUndefined();
  });
});
