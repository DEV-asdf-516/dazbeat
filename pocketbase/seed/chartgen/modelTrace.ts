import { requireDefined } from '../../../src/invariant.js';
import { isInRange } from '../../../src/range.js';
import type { Difficulty, Note } from '../../../src/rhythm/types.js';
import type { SeedSong } from '../seedManifest.js';
import { type ChartEvent } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import type { ChartFeatures } from './chartFeatures.js';
import { findNoteConflicts, type NoteConflict } from './chartReview.js';
import { type DifficultyPlan } from './noteSelection.js';
import type { ModelChart } from './onsetScores.js';
import { type PhrasePlan } from './phrasePlan.js';
import type { ModelTrace, ModelUse, PlannedOutcome } from './songChartTypes.js';

interface ModelTraceContext {
  readonly features: ChartFeatures;
  readonly offsetMs: number;
  readonly difficulty: Difficulty;
  readonly limits: DifficultyLimits;
  readonly toleranceMs: number;
  readonly song: SeedSong;
  readonly phrasePlan: PhrasePlan;
}
export function traceAdoption(
  final: Pick<PlannedOutcome, 'plan' | 'notes'> | null,
  phrasePlan: PhrasePlan,
): ModelUse {
  const replacedPhrases = new Set(
    final === null
      ? phrasePlan.phrases
      : final.plan.bars.filter((bar) => bar.rhythm === 'dsp').map((bar) => bar.phrase),
  );
  const placedTimesMs = new Set(final?.notes.map((note) => note.timeMs));
  const matches = final?.plan.alignment?.matches ?? new Set<ChartEvent>();
  const adoptedEvents = (final?.plan.notes ?? [])
    .map((note) => note.event)
    .filter((event) => {
      const phrase = phrasePlan.phraseOfBar.get(event.bar);
      return (
        placedTimesMs.has(event.timeMs) &&
        matches.has(event) &&
        phrase !== undefined &&
        !replacedPhrases.has(phrase)
      );
    });
  const adoptedTimesMs = new Set(adoptedEvents.map((event) => event.timeMs));
  return {
    hitCount: adoptedTimesMs.size,
    holdCount: (final?.notes ?? []).filter(
      (note) => note.type === 'hold' && adoptedTimesMs.has(note.timeMs),
    ).length,
    modelPhraseCount: new Set(
      adoptedEvents.flatMap((event) => phrasePlan.phraseOfBar.get(event.bar) ?? []),
    ).size,
    replacedPhraseBars: phrasePlan.phrases
      .filter((phrase) => replacedPhrases.has(phrase))
      .map((phrase) => phrase.firstBar),
  };
}

export function traceModel(
  modelChart: ModelChart,
  plan: DifficultyPlan,
  final: { readonly plan: DifficultyPlan; readonly notes: readonly Note[] } | null,
  context: ModelTraceContext,
): ModelTrace {
  const { features, offsetMs, difficulty, limits, toleranceMs, song, phrasePlan } = context;
  const rawNotes = modelChart.notes
    .map(({ timeMs, lane, endTimeMs }): Note => {
      const shiftMs = features.audioToVideoOffsetMs + offsetMs;
      return endTimeMs === null
        ? {
            type: 'tap',
            timeMs: Math.round(timeMs + shiftMs),
            lane,
          }
        : {
            type: 'hold',
            timeMs: Math.round(timeMs + shiftMs),
            endTimeMs: Math.round(endTimeMs + shiftMs),
            lane,
          };
    })
    .toSorted((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
  const conflicts: Record<NoteConflict['kind'], number> = {
    duplicateNote: 0,
    insideHold: 0,
    holdEndRepress: 0,
    sameLaneGap: 0,
    minGap: 0,
  };
  findNoteConflicts(rawNotes, difficulty, limits, toleranceMs).forEach(
    ({ kind }) => (conflicts[kind] += 1),
  );
  const alignment = requireDefined(
    plan.alignment ?? undefined,
    'Model plan without an alignment',
    difficulty,
  );
  const modelPhrases = new Set(
    plan.bars.filter((bar) => bar.rhythm === 'model').map((bar) => bar.phrase),
  );
  return {
    conversion: modelChart.conversion,
    raw: {
      noteCount: rawNotes.length,
      hitCount: new Set(rawNotes.map((note) => note.timeMs)).size,
      holdCount: rawNotes.filter((note) => note.type === 'hold').length,
      outsideGameCount: rawNotes.filter(
        (note) => !isInRange(note.timeMs, song.gameStartMs, song.gameEndMs),
      ).length,
      conflicts,
    },
    aligned: {
      matchedCount: alignment.matches.size,
      recoveredCount: alignment.recovered.length,
      unsupportedMs: alignment.unsupportedMs,
    },
    planned: {
      hitCount: plan.notes.filter((note) => alignment.matches.has(note.event)).length,
      holdCount: plan.notes.filter((note) => note.length.kind === 'hold').length,
      modelPhraseCount: modelPhrases.size,
      replacedPhraseBars: phrasePlan.phrases
        .filter((phrase) => !modelPhrases.has(phrase))
        .map((phrase) => phrase.firstBar),
    },
    adopted: traceAdoption(final, phrasePlan),
  };
}
