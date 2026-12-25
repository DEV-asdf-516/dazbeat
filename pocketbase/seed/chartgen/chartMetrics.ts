import type { Chart, Lane, Note } from '../../../src/rhythm/types.js';
import { msToSec } from '../../../src/time.js';
import { type ChartEvent, type ChartTimeline } from './beatGrid.js';
import { DENSITY_WINDOW_MS, REVIEW } from './chartPolicy.js';
import { measureHandUsage } from './measureHandUsage.js';
import { measurePhraseStructure } from './measurePhraseStructure.js';
import { measureSoundAlignment } from './measureSoundAlignment.js';
import { measureTiming } from './measureTiming.js';
import {
  isInVideoRange,
  type ChartMetrics,
  type MeasureContext,
  type VideoRange,
} from './metricContext.js';
export {
  WHOLE_RANGE,
  isInVideoRange,
  type ChartMetrics,
  type MeasureContext,
  type OnsetEnvelope,
  type PhraseLanes,
  type SegmentMetrics,
  type VideoRange,
} from './metricContext.js';
export { matchOnsets, measureOnset, parseOnsetEnvelope } from './metricOnsets.js';

export function findDensityGroupStartsMs(timeline: ChartTimeline): number[] {
  return timeline.barStartTimesMs.filter((_, index) => index % REVIEW.densityGroupBars === 0);
}

export function measureChart(
  chart: Chart,
  range: VideoRange,
  context: MeasureContext,
): ChartMetrics {
  const { phraseStartsMs, timeline } = context;
  const { laneCount, offsetMs } = chart;
  const videoNotes = chart.notes.map((note): Note =>
    note.type === 'hold'
      ? {
          ...note,
          timeMs: note.timeMs - offsetMs,
          endTimeMs: note.endTimeMs - offsetMs,
        }
      : {
          ...note,
          timeMs: note.timeMs - offsetMs,
        },
  );
  const notes = videoNotes.filter((note) => isInVideoRange(range, note.timeMs));

  const firstMs = notes[0]?.timeMs ?? 0;
  const lastMs = notes.at(-1)?.timeMs ?? 0;
  let peakNotes = 0;
  let firstAfter = 0;
  for (const [index, note] of notes.entries()) {
    while (
      (notes[firstAfter]?.timeMs ?? Number.POSITIVE_INFINITY) <
      note.timeMs + DENSITY_WINDOW_MS
    ) {
      firstAfter += 1;
    }
    peakNotes = Math.max(peakNotes, firstAfter - index);
  }

  const phraseBoundsMs = [
    ...phraseStartsMs.filter((startMs) => startMs > range.startMs && startMs < range.endMs),
    Number.POSITIVE_INFINITY,
  ];
  const phraseNoteCounts = phraseBoundsMs.map(
    (endMs, index) =>
      notes.filter(
        (note) =>
          note.timeMs >= (phraseBoundsMs[index - 1] ?? range.startMs) && note.timeMs < endMs,
      ).length,
  );

  const lanesByTime = new Map<number, Lane[]>();
  notes.forEach((note) =>
    lanesByTime.set(note.timeMs, [...(lanesByTime.get(note.timeMs) ?? []), note.lane]),
  );
  const chordShapes = new Map<string, number>();
  for (const lanes of lanesByTime.values()) {
    if (lanes.length > 1) {
      const shape = lanes
        .toSorted((a, b) => a - b)
        .map((lane) => lane + 1)
        .join('+');
      chordShapes.set(shape, (chordShapes.get(shape) ?? 0) + 1);
    }
  }

  const eventByTimeMs = new Map<number, ChartEvent>(
    timeline.events.map((event) => [Math.round(event.timeMs + offsetMs) - offsetMs, event]),
  );
  const eventOf = (note: Note): ChartEvent | undefined => eventByTimeMs.get(note.timeMs);
  const unmatchedNoteCount = notes.filter((note) => eventOf(note) === undefined).length;

  const input = {
    notes,
    videoNotes,
    laneCount,
    range,
    context,
    offsetMs,
    lanesByTime,
    eventByTimeMs,
  };
  const hand = measureHandUsage(input);
  const structure = measurePhraseStructure(input, hand);
  const sound = measureSoundAlignment(input);
  const timing = measureTiming(input, sound);
  return {
    noteCount: notes.length,
    notesPerSecond: notes.length / Math.max(1, msToSec(lastMs - firstMs)),
    peakNotes,
    phraseNoteCounts,
    chordCount: [...chordShapes.values()].reduce((sum, count) => sum + count, 0),
    chordShapes,
    handNoteCounts: hand.handNoteCounts,
    fastSameHandCount: hand.fastSameHandCount,
    fastJackCount: hand.fastJackCount,
    patternCount: hand.patternCount,
    topPatternCount: hand.topPatternCount,
    trillPatternCount: hand.trillPatternCount,
    staircasePatternCount: hand.staircasePatternCount,
    holdCount: hand.holdCount,
    otherHandDuringHoldCount: hand.otherHandDuringHoldCount,
    sameHandDuringHoldCount: hand.sameHandDuringHoldCount,
    doubleHoldCount: hand.doubleHoldCount,
    heldMs: hand.heldMs,
    doubleHeldMs: hand.doubleHeldMs,
    bothHandsHeldMs: hand.bothHandsHeldMs,
    lineKeep: sound.lineKeep,
    lineRestCount: sound.lineRestCount,
    brokenLineRestCount: sound.brokenLineRestCount,
    quickJackCount: hand.quickJackCount,
    handBias: hand.handBias,
    maxHandNotesPerSecond: hand.maxHandNotesPerSecond,
    phraseContrast: structure.phraseContrast,
    motifRhythmKeep: structure.motifRhythmKeep,
    motifLaneKeep: structure.motifLaneKeep,
    crossCopyShare: structure.crossCopyShare,
    unmatchedNoteCount,
    onsetProximity: sound.onsetProximity,
    weakOnsetShare: sound.weakOnsetShare,
    envelopeMatch: sound.envelopeMatch,
    residual: sound.residual,
    segments: timing.segments,
    separatedAttackKeep: sound.separatedAttackKeep,
    restViolationCount: sound.restViolationCount,
    holdAgreement: sound.holdAgreement,
    rhythmGroupCompleteness: sound.rhythmGroupCompleteness,
    voiceContinuity: sound.voiceContinuity,
    audibilityByTimeMs: sound.audibilityByTimeMs,
    referenceMatch: timing.referenceMatch,
    attackTruthMatch: sound.attackTruthMatch,
    ngramKeep: timing.ngramKeep,
    phraseKeep: timing.phraseKeep,
    phraseLanes: structure.phraseLanes,
    startTimesMs: new Set(notes.map((note) => note.timeMs)),
  };
}

export { isFastSameHandStep } from './measureHandUsage.js';
