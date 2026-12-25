import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { Chart } from '../../../src/rhythm/types.js';
import { measureChart, measureOnset, WHOLE_RANGE, type MeasureContext } from './chartMetrics.js';
import { compareLoad, peakPairShare, type LaneComparison } from './laneComparison.js';
import type { LaneStyle } from './laneMotion.js';
import {
  arrangePhrases,
  type DifficultyPlan,
  type ArrangementMode,
  type PlannedNote,
  type PhraseEdit,
  type SongRhythm,
} from './noteSelection.js';
import type { VariantOutcome } from './songCharts.js';

export const ARRANGEMENT_VERSION = 'rhythm-13-preview.1';
export type PlacementAnchors = ReadonlyMap<number, readonly number[]>;

function assess(chart: Chart, context: MeasureContext) {
  const {
    fastSameHandCount,
    fastJackCount,
    quickJackCount,
    maxHandNotesPerSecond,
    handBias,
    motifLaneKeep,
    onsetProximity,
    weakOnsetShare,
    restViolationCount,
    motifRhythmKeep,
    brokenLineRestCount,
    peakNotes,
    envelopeMatch,
    phraseContrast,
    voiceContinuity,
  } = measureChart(chart, WHOLE_RANGE, context);
  return {
    fastSameHandCount,
    fastJackCount,
    quickJackCount,
    maxHandNotesPerSecond,
    handBias,
    motifLaneKeep,
    peakPairShare: peakPairShare(chart.notes),
    onsetProximity,
    weakOnsetShare,
    restViolationCount,
    motifRhythmKeep,
    brokenLineRestCount,
    peakNotes,
    envelopeF: envelopeMatch?.f ?? null,
    phraseContrast,
    voiceContinuity,
  };
}

type Assessment = ReturnType<typeof assess>;
interface Attempt {
  readonly mode: ArrangementMode;
  readonly isAnchored: boolean;
  readonly style: LaneStyle;
  readonly reasons: readonly string[];
  readonly metrics: Assessment | null;
}

function trace(plan: DifficultyPlan, context: MeasureContext, offsetMs: number) {
  return plan.notes.map(({ event, attack, isCore, part, stage }) => {
    const phrase = requireDefined(context.phrasePlan.phraseOfBar.get(event.bar), 'Missing phrase');
    return {
      timeMs: Math.round(event.timeMs + offsetMs),
      eventMs: event.timeMs,
      beatMs: event.beatIntervalMs,
      bar: event.bar,
      phrase: phrase.index,
      lead: phrase.lead,
      energy: phrase.energy,
      attack,
      part,
      stage,
      isCore,
    };
  });
}

export interface ArrangementComparison {
  readonly baseline: LaneStyle;
  readonly reason: string;
  readonly before: Chart;
  readonly after: Chart;
  readonly reference: Assessment;
  readonly attempts: readonly Attempt[];
  readonly edits: readonly PhraseEdit[];
  readonly originalHits: ReturnType<typeof trace>;
  readonly hits: ReturnType<typeof trace>;
}

function assessChanges(a: Assessment, b: Assessment): string[] {
  const errors = compareLoad(a, b);
  if (b.restViolationCount > a.restViolationCount) errors.push('off-sound');
  if (b.peakNotes > a.peakNotes) errors.push('density');
  if (
    a.weakOnsetShare !== null &&
    (b.weakOnsetShare === null || b.weakOnsetShare > a.weakOnsetShare)
  )
    errors.push('weak-onset');
  if (
    a.motifRhythmKeep !== null &&
    (b.motifRhythmKeep === null || b.motifRhythmKeep < a.motifRhythmKeep)
  )
    errors.push('lost-repeat');
  if (b.brokenLineRestCount > a.brokenLineRestCount) errors.push('line-rest');
  if (
    a.onsetProximity !== null &&
    (b.onsetProximity === null || b.onsetProximity < a.onsetProximity)
  )
    errors.push('onset-proximity');
  return errors;
}

// A quieter fallback only omits weak interruptions, in left/right pairs or on the busier hand.
function chooseRests(
  before: Chart,
  plan: DifficultyPlan,
  reference: Assessment,
  onset: (e: PlannedNote['event']) => number,
): (n: PlannedNote) => boolean {
  let remaining = before.notes;
  let skew = remaining.reduce((sum, n) => sum + (n.lane < 2 ? 1 : -1), 0);
  const minCount = remaining.length - Math.floor(plan.notes.length * 0.05);
  return (n) => {
    if (remaining.length <= minCount || onset(n.event) > (reference.onsetProximity ?? 0))
      return false;
    const at = Math.round(n.event.timeMs + before.offsetMs);
    const note = remaining.find((x) => x.timeMs === at);
    if (!note) return false;
    const sign = note.lane < 2 ? 1 : -1;
    if (skew * sign < 0) return false;
    const next = remaining.filter((x) => x.timeMs !== at);
    const peak = peakPairShare(next);
    if (reference.peakPairShare !== null && (peak === null || peak > reference.peakPairShare))
      return false;
    remaining = next;
    skew -= sign;
    return true;
  };
}

function matchesPlan(chart: Chart, plan: DifficultyPlan): boolean {
  const actual = new Map<number, (number | null)[]>();
  for (const note of chart.notes) {
    const ends = actual.get(note.timeMs) ?? [];
    ends.push(note.type === 'hold' ? note.endTimeMs : null);
    actual.set(note.timeMs, ends);
  }
  return (
    actual.size === plan.notes.length &&
    plan.notes.every((n) => {
      const ends = actual.get(Math.round(n.event.timeMs + chart.offsetMs));
      if (ends?.length !== (n.isChord ? 2 : 1)) return false;
      const holds = ends.filter((end) => end !== null);
      if (n.length.kind === 'tap') return holds.length === 0;
      return holds.length === 1 && holds[0] === Math.round(n.length.endTimeMs + chart.offsetMs);
    })
  );
}

export function compareArrangement(
  comparison: LaneComparison,
  plan: DifficultyPlan | null,
  rhythm: SongRhythm,
  context: MeasureContext,
  build: (plan: DifficultyPlan, style: LaneStyle, anchors?: PlacementAnchors) => VariantOutcome,
): ArrangementComparison {
  const before = comparison.trials.find((t) => t.style === comparison.selected)?.chart;
  if (!before) throw new Error('Missing lane preview');
  const anchors = new Map<number, number[]>();
  before.notes.forEach(({ timeMs, lane }) =>
    anchors.set(timeMs, [...(anchors.get(timeMs) ?? []), lane]),
  );
  const reference = assess(before, context);
  const attempts: Attempt[] = [];
  const originalHits =
    plan === null || comparison.reason === 'no-traceable-plan'
      ? []
      : trace(plan, context, before.offsetMs);
  const unchanged = {
    baseline: comparison.selected,
    before,
    after: before,
    reference,
    attempts,
    edits: [],
    originalHits,
    hits: originalHits,
  };
  const { envelope } = context;
  if (
    !plan ||
    envelope === null ||
    comparison.reason === 'no-traceable-plan' ||
    plan.alignment !== null ||
    !matchesPlan(before, plan)
  ) {
    return {
      ...unchanged,
      reason: 'unavailable-plan',
    };
  }
  const style = comparison.selected === 'response' ? 'response' : 'accent';
  const strength = (event: PlannedNote['event']): number =>
    measureOnset(
      Math.round(event.timeMs + before.offsetMs) - before.offsetMs,
      envelope,
      context.audioToVideoOffsetMs,
    );
  for (const mode of ['contrast', 'restrained', 'exchange', 'breath'] as const) {
    const canRest = chooseRests(before, plan, reference, strength);
    const proposal = arrangePhrases(rhythm, before.difficulty, plan, strength, mode, canRest);
    const edited = proposal.plan;
    if (
      edited.notes.length === plan.notes.length &&
      edited.notes.every(
        (n, i) => Math.round(n.event.timeMs + before.offsetMs) === originalHits[i]?.timeMs,
      )
    )
      continue;
    if (getDistance(edited.notes.length, plan.notes.length) > 0.05 * plan.notes.length) {
      attempts.push({
        mode,
        isAnchored: true,
        style,
        reasons: ['hit-budget'],
        metrics: null,
      });
      continue;
    }
    const preferred = new Map(anchors);
    proposal.edits
      .flatMap((edit) => edit.revoiced)
      .forEach((t) => preferred.delete(Math.round(t + before.offsetMs)));
    if (mode === 'exchange') {
      for (const edit of proposal.edits) {
        for (const [i, timeMs] of edit.added.entries()) {
          const removed = requireDefined(edit.removed[i], 'Missing exchange');
          const previous = anchors.get(Math.round(removed + before.offsetMs));
          if (previous !== undefined) preferred.set(Math.round(timeMs + before.offsetMs), previous);
        }
      }
    }
    for (const isAnchored of [true, false]) {
      const built = build(edited, style, isAnchored ? preferred : undefined);
      if (
        built.kind !== 'valid' ||
        !built.planned ||
        !matchesPlan(built.chart, edited) ||
        Object.values(built.planned.replanned).some((n) => n > 0)
      ) {
        attempts.push({
          mode,
          isAnchored,
          style,
          reasons: [built.kind === 'valid' ? 'replanned' : built.reason],
          metrics: null,
        });
        continue;
      }
      const metrics = assess(built.chart, context);
      const reasons = assessChanges(reference, metrics);
      attempts.push({
        mode,
        isAnchored,
        style,
        metrics,
        reasons,
      });
      if (reasons.length === 0)
        return {
          ...unchanged,
          after: built.chart,
          edits: proposal.edits,
          hits: trace(edited, context, before.offsetMs),
          reason: 'accepted',
        };
    }
  }
  return {
    ...unchanged,
    reason: attempts.length === 0 ? 'no-change' : 'no-safe-change',
  };
}
