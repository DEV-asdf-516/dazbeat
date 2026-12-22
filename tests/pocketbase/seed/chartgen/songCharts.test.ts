import { describe, expect, it } from 'vitest';
import type { ChartEvent } from '../../../../pocketbase/seed/chartgen/beatGrid.js';
import type {
  BarSummary,
  DifficultyPlan,
  NoteLength,
  PlannedNote,
} from '../../../../pocketbase/seed/chartgen/noteSelection.js';
import type { Phrase, PhrasePlan } from '../../../../pocketbase/seed/chartgen/phrasePlan.js';
import {
  findLostCoreEvents,
  replaceLostPhrases,
  traceAdoption,
  type SpliceRules,
  type VariantOutcome,
} from '../../../../pocketbase/seed/chartgen/songCharts.js';
import type { Note } from '../../../../src/rhythm/types.js';

const BAR_MS = 4000;
const RULES: SpliceRules = {
  minGapMs: 80,
  toleranceMs: 0,
  releaseGapMs: 80,
  minHoldMs: 400,
};

function phraseOf(bar: number): Phrase {
  return {
    index: bar - 1,
    firstBar: bar,
    lastBar: bar,
    startMs: (bar - 1) * BAR_MS,
    novelty: 0,
    motif: bar,
    source: null,
    lead: null,
    energy: 1,
  };
}

const PHRASES = [phraseOf(1), phraseOf(2), phraseOf(3)];
const PHRASE_PLAN: PhrasePlan = {
  phrases: PHRASES,
  phraseOfBar: new Map(PHRASES.map((phrase) => [phrase.firstBar, phrase])),
  leadOfBar: new Map(),
};

function planned(
  timeMs: number,
  isCore: boolean,
  { score = 1, length = { kind: 'tap' } }: { score?: number; length?: NoteLength } = {},
): PlannedNote {
  const attack = {
    voice: 'kick',
    source: 'adtof',
    corroboratedBy: null,
    timeMs,
    confidence: 1,
    audibilityDb: 0,
    isAccent: false,
    pitchMidi: null,
    sustainMs: 0,
    sustainConfidence: null,
  } as const;
  const event: ChartEvent = {
    timeMs,
    measuredTimeMs: timeMs,
    bar: Math.floor(timeMs / BAR_MS) + 1,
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
    isAccent: false,
  };
  return {
    event,
    length,
    isChord: false,
    isCore,
    part: null,
    attack,
    stage: 'detail',
  };
}

function planOf(
  notes: readonly PlannedNote[],
  rhythms: readonly BarSummary['rhythm'][],
): DifficultyPlan {
  return {
    decisions: notes.map(({ event }) => ({
      event,
      decision: {
        kind: 'selected',
        reason: 'lead',
      },
    })),
    notes,
    bars: PHRASES.map((phrase, index) => ({
      bar: phrase.firstBar,
      phrase,
      lead: null,
      rhythm: rhythms[index] ?? 'hybrid',
      noteCount: 0,
      coreCount: 0,
    })),
    alignment: null,
  };
}

function toNote({ event, length }: PlannedNote): Note {
  return length.kind === 'hold'
    ? {
        type: 'hold',
        timeMs: event.timeMs,
        endTimeMs: length.endTimeMs,
        lane: 0,
      }
    : {
        type: 'tap',
        timeMs: event.timeMs,
        lane: 0,
      };
}

function builderOf(lostCores: readonly PlannedNote[]) {
  const builtPlans: DifficultyPlan[] = [];
  const build = (plan: DifficultyPlan): VariantOutcome => {
    builtPlans.push(plan);
    const tooClose = plan.notes.find((note, index) => {
      const next = plan.notes[index + 1];
      const busyUntilMs =
        note.length.kind === 'hold'
          ? note.length.endTimeMs + RULES.releaseGapMs
          : note.event.timeMs + RULES.minGapMs;
      return next !== undefined && next.event.timeMs < busyUntilMs;
    });
    if (tooClose !== undefined) {
      return {
        kind: 'rejected',
        reason: `minGap@${tooClose.event.timeMs}`,
      };
    }
    const lost = plan.notes.filter((note) => lostCores.includes(note));
    return {
      kind: 'valid',
      chart: {
        songId: 'song',
        difficulty: 'expert',
        laneCount: 4,
        offsetMs: 0,
        notes: [],
      },
      planned: {
        plan,
        notes: plan.notes.filter((note) => !lost.includes(note)).map(toNote),
        replanned: {
          reducedChord: 0,
          shortenedHold: 0,
          tappedHold: 0,
          droppedNote: lost.length,
        },
        dropped: lost.map(({ event }) => ({
          timeMs: event.timeMs,
          isCore: true,
          blockedLanes: [],
        })),
        replacement: null,
      },
    };
  };
  return {
    build,
    builtPlans,
  };
}

function plannedOf(outcome: VariantOutcome) {
  if (outcome.kind !== 'valid' || outcome.planned === null) {
    throw new Error('Expected a valid planned outcome');
  }
  return outcome.planned;
}

describe('replaceLostPhrases', () => {
  it('replaces only the phrase that lost a core hit and keeps the model hits of the next phrase', () => {
    const lostCore = planned(1667, true);
    const hybrid = planOf([planned(1000, true), lostCore, planned(5250, false)], []);
    const dsp = planOf(
      [planned(1000, true), planned(1500, false), planned(5000, false)],
      ['dsp', 'dsp', 'dsp'],
    );
    const { build, builtPlans } = builderOf([lostCore]);

    const outcome = plannedOf(replaceLostPhrases(hybrid, dsp, PHRASE_PLAN, RULES, build));

    expect(builtPlans).toHaveLength(2);
    expect(outcome.dropped).toEqual([]);
    expect(outcome.plan.notes.map(({ event }) => event.timeMs)).toEqual([1000, 1500, 5250]);
    expect(outcome.plan.bars.map(({ rhythm }) => rhythm)).toEqual(['dsp', 'hybrid', 'hybrid']);
  });

  it('leaves out the weaker side note of a too-close pair at the replaced boundary', () => {
    const lostCore = planned(1667, true);
    const modelSideNote = planned(4000, false, { score: 0.5 });
    const hybrid = planOf([planned(1000, true), lostCore, modelSideNote, planned(5250, false)], []);
    const dsp = planOf(
      [planned(1000, true), planned(1500, false), planned(3950, false), planned(5000, false)],
      ['dsp', 'dsp', 'dsp'],
    );
    const { build } = builderOf([lostCore]);

    const outcome = plannedOf(replaceLostPhrases(hybrid, dsp, PHRASE_PLAN, RULES, build));

    expect(outcome.dropped).toEqual([]);
    expect(outcome.plan.notes.map(({ event }) => event.timeMs)).toEqual([1000, 1500, 3950, 5250]);
    expect(outcome.replacement).toEqual({
      lostCores: [
        {
          timeMs: 1667,
          lostIn: 'laneSearch',
        },
      ],
      replacedPhraseBars: [1],
      skippedPhraseBars: [],
      boundaryExclusions: [
        {
          timeMs: 4000,
          blockedByMs: 3950,
        },
      ],
      shortenedHolds: [],
    });
    expect(
      outcome.plan.decisions.find(({ event }) => event === modelSideNote.event)?.decision,
    ).toEqual({
      kind: 'excluded',
      reason: 'gap',
      blockedByMs: 3950,
      isCore: false,
    });
    expect(outcome.plan.bars.map(({ rhythm }) => rhythm)).toEqual(['dsp', 'hybrid', 'hybrid']);
  });

  it('shortens a replaced hold that would still sound at the first hit of the kept phrase', () => {
    const lostCore = planned(1667, true);
    const hybrid = planOf([planned(1000, true), lostCore, planned(4100, false)], []);
    const dsp = planOf(
      [
        planned(1000, true),
        planned(3000, false, {
          length: {
            kind: 'hold',
            endTimeMs: 4300,
          },
        }),
      ],
      ['dsp', 'dsp', 'dsp'],
    );
    const { build } = builderOf([lostCore]);

    const outcome = plannedOf(replaceLostPhrases(hybrid, dsp, PHRASE_PLAN, RULES, build));

    expect(outcome.dropped).toEqual([]);
    expect(outcome.plan.notes.map(({ event, length }) => [event.timeMs, length])).toEqual([
      [1000, { kind: 'tap' }],
      [
        3000,
        {
          kind: 'hold',
          endTimeMs: 4020,
        },
      ],
      [4100, { kind: 'tap' }],
    ]);
    expect(outcome.plan.notes[1]?.attack).toBe(dsp.notes[1]?.attack);
    expect(outcome.plan.notes[1]?.event).toBe(dsp.notes[1]?.event);
    expect(outcome.plan.notes[2]?.attack).toBe(hybrid.notes[2]?.attack);
    expect(outcome.replacement?.shortenedHolds).toEqual([
      {
        timeMs: 3000,
        endTimeMs: 4020,
      },
    ]);
  });

  it('keeps the replacement of one phrase when the other lost phrase cannot be spliced', () => {
    const firstLost = planned(1667, true);
    const secondLost = planned(5667, true);
    const hybrid = planOf(
      [planned(1000, true), firstLost, planned(5000, true), secondLost, planned(8020, true)],
      [],
    );
    const dsp = planOf(
      [planned(1000, true), planned(1500, false), planned(5000, true), planned(7990, true)],
      ['dsp', 'dsp', 'dsp'],
    );
    const { build } = builderOf([firstLost, secondLost]);

    const outcome = plannedOf(replaceLostPhrases(hybrid, dsp, PHRASE_PLAN, RULES, build));

    expect(outcome.dropped.map(({ timeMs }) => timeMs)).toEqual([5667]);
    expect(outcome.replacement).toMatchObject({
      lostCores: [
        {
          timeMs: 1667,
          lostIn: 'laneSearch',
        },
        {
          timeMs: 5667,
          lostIn: 'laneSearch',
        },
      ],
      replacedPhraseBars: [1],
      skippedPhraseBars: [2],
    });
    expect(outcome.plan.notes.map(({ event }) => event.timeMs)).toEqual([
      1000, 1500, 5000, 5667, 8020,
    ]);
    expect(outcome.plan.bars.map(({ rhythm }) => rhythm)).toEqual(['dsp', 'hybrid', 'hybrid']);
  });
});

describe('findLostCoreEvents', () => {
  it('counts core hits lost in selection and in lane search and replaces a phrase only for a hit the DSP plan keeps', () => {
    const excludedCore = planned(1667, true);
    const laneLost = planned(5667, true);
    const hybridNotes = [planned(1000, true), laneLost];
    const hybrid: DifficultyPlan = {
      ...planOf(hybridNotes, []),
      decisions: [
        ...planOf(hybridNotes, []).decisions,
        {
          event: excludedCore.event,
          decision: {
            kind: 'excluded',
            reason: 'unmatched',
            blockedByMs: null,
            isCore: true,
          },
        },
      ],
    };

    expect(
      findLostCoreEvents({
        plan: hybrid,
        dropped: [
          {
            timeMs: 5667,
            isCore: true,
            blockedLanes: [],
          },
        ],
      }),
    ).toEqual(new Set([laneLost.event, excludedCore.event]));

    const keeping = builderOf([]);
    const kept = plannedOf(
      replaceLostPhrases(
        hybrid,
        planOf([planned(1000, true), excludedCore], ['dsp', 'dsp', 'dsp']),
        PHRASE_PLAN,
        RULES,
        keeping.build,
      ),
    );
    expect(kept.plan.notes.map(({ event }) => event.timeMs)).toEqual([1000, 1667, 5667]);
    expect(kept.plan.bars.map(({ rhythm }) => rhythm)).toEqual(['dsp', 'hybrid', 'hybrid']);
    expect(findLostCoreEvents(kept).size).toBe(0);

    const lacking = builderOf([]);
    const unchanged = plannedOf(
      replaceLostPhrases(
        hybrid,
        planOf([planned(1000, true)], ['dsp', 'dsp', 'dsp']),
        PHRASE_PLAN,
        RULES,
        lacking.build,
      ),
    );
    expect(lacking.builtPlans).toHaveLength(1);
    expect(unchanged.plan.bars.map(({ rhythm }) => rhythm)).toEqual(['hybrid', 'hybrid', 'hybrid']);
  });
});

describe('traceAdoption', () => {
  it('counts only matched hits and their holds in phrases that kept the model rhythm', () => {
    const coincidence = planned(1583, false, {
      length: {
        kind: 'hold',
        endTimeMs: 2200,
      },
    });
    const adopted = planned(5250, false);
    const soundHold = planned(6000, false, {
      length: {
        kind: 'hold',
        endTimeMs: 6600,
      },
    });
    const notes = [coincidence, adopted, soundHold];
    const plan: DifficultyPlan = {
      ...planOf(notes, ['dsp', 'hybrid', 'hybrid']),
      alignment: {
        hitCount: 2,
        matches: new Set([coincidence.event, adopted.event]),
        recovered: [],
        unsupportedMs: [],
      },
    };

    const final = {
      plan,
      notes: notes.map(toNote),
    };

    expect(traceAdoption(final, PHRASE_PLAN)).toEqual({
      hitCount: 1,
      holdCount: 0,
      modelPhraseCount: 1,
      replacedPhraseBars: [1],
    });
  });
});
