import { requireDefined } from '../../../src/invariant.js';
import type { Chart, Note } from '../../../src/rhythm/types.js';
import {
  measureChart,
  WHOLE_RANGE,
  type MeasureContext,
  type ChartMetrics,
} from './chartMetrics.js';
import { planMotion, type Motion, type LaneStyle } from './laneMotion.js';
import type { DifficultyPlan, PlannedNote } from './noteSelection.js';
import type { VariantOutcome } from './songCharts.js';

export const LANE_PREVIEW_VERSION = 'rhythm-12-preview.1';

const LOAD = [
  'fastSameHandCount',
  'fastJackCount',
  'quickJackCount',
  'maxHandNotesPerSecond',
  'handBias',
] as const;
const TRIALS = ['voice', 'noTravel', 'accent', 'response'] as const;

type Measures = Pick<ChartMetrics, (typeof LOAD)[number] | 'motifLaneKeep'> & {
  readonly peakPairShare: number | null;
};

interface Trial {
  readonly style: LaneStyle;
  readonly metrics: Measures | null;
  readonly reasons: readonly string[];
  readonly chart: Chart | null;
}

interface HitTrace {
  readonly timeMs: number;
  readonly attack: PlannedNote['attack'];
  readonly stage: PlannedNote['stage'];
  readonly part: PlannedNote['part'];
  readonly primary: PlannedNote['event']['primaryLayer'];
  readonly groupPitch: number | null;
  readonly bar: number;
  readonly phrase: number;
  readonly energy: number;
  readonly sourceBar: number | null;
  readonly lanes: readonly number[];
  readonly motion: Motion | null;
}

export interface LaneComparison {
  readonly selected: LaneStyle;
  readonly reason: string;
  readonly trials: readonly Trial[];
  readonly trace: readonly HitTrace[];
}

function groupHits(notes: readonly Note[]): Map<number, number[]> {
  const hits = new Map<number, number[]>();
  for (const { timeMs, lane } of notes) {
    const lanes = hits.get(timeMs) ?? [];
    lanes.push(lane);
    hits.set(timeMs, lanes);
  }
  return hits;
}

export function peakPairShare(notes: readonly Note[]): number | null {
  const counts = new Map<string, number>();
  let previous: number | undefined;
  let total = 0;
  for (const lanes of groupHits(notes).values()) {
    const lane = lanes.length === 1 ? lanes[0] : undefined;
    if (previous !== undefined && lane !== undefined) {
      const key = [Math.min(previous, lane), Math.max(previous, lane)].join(',');
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total++;
    }
    previous = lane;
  }
  return total === 0 ? null : Math.max(...counts.values()) / total;
}

function measure(chart: Chart, context: MeasureContext): Measures {
  const {
    fastSameHandCount,
    fastJackCount,
    quickJackCount,
    maxHandNotesPerSecond,
    handBias,
    motifLaneKeep,
  } = measureChart(chart, WHOLE_RANGE, {
    ...context,
    envelope: null,
  });
  return {
    fastSameHandCount,
    fastJackCount,
    quickJackCount,
    maxHandNotesPerSecond,
    handBias,
    motifLaneKeep,
    peakPairShare: peakPairShare(chart.notes),
  };
}

export function compareLoad(before: Measures, after: Measures): string[] {
  const reasons: string[] = [];
  for (const key of [...LOAD, 'peakPairShare', 'motifLaneKeep'] as const) {
    const a = before[key];
    const b = after[key];
    if (a === null && (key === 'motifLaneKeep' || key === 'peakPairShare')) continue;
    if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b))
      reasons.push('missing:' + key);
    else if (key === 'motifLaneKeep' ? b < a : b > a) reasons.push('worse:' + key);
  }
  return reasons;
}

export function sameRhythm(a: Chart, b: Chart): boolean {
  const signature = ({ notes }: Chart): string =>
    JSON.stringify(
      notes
        .map((note) => [note.timeMs, note.type, note.type === 'hold' ? note.endTimeMs : null])
        .sort(),
    );
  return (
    a.songId === b.songId &&
    a.difficulty === b.difficulty &&
    a.laneCount === b.laneCount &&
    a.offsetMs === b.offsetMs &&
    signature(a) === signature(b)
  );
}

export function compareLanes(
  original: Chart,
  plan: DifficultyPlan | null,
  context: MeasureContext,
  build: (plan: DifficultyPlan, style: LaneStyle) => VariantOutcome,
): LaneComparison {
  const before = measure(original, context);
  const trials: Trial[] = [
    {
      style: 'original',
      chart: original,
      metrics: before,
      reasons: [],
    },
  ];
  if (
    !plan ||
    plan.notes.length === 0 ||
    plan.notes.some(
      (n) =>
        !n.event.attacks.includes(n.attack) || !context.phrasePlan.phraseOfBar.has(n.event.bar),
    )
  ) {
    return {
      selected: 'original',
      reason: 'no-traceable-plan',
      trials,
      trace: [],
    };
  }
  let selected: LaneStyle = 'original';
  let chart = original;
  for (const style of TRIALS) {
    const outcome = build(plan, style);
    if (outcome.kind !== 'valid' || !sameRhythm(original, outcome.chart)) {
      trials.push({
        style,
        chart: null,
        metrics: null,
        reasons: [outcome.kind === 'valid' ? 'rhythm-changed' : outcome.reason],
      });
      continue;
    }
    const metrics = measure(outcome.chart, context);
    const reasons = compareLoad(before, metrics);
    if (
      outcome.chart.notes.every(
        (note, i) => note.lane === original.notes[i]?.lane && note.type === original.notes[i]?.type,
      )
    )
      reasons.push('unchanged');
    trials.push({
      style,
      chart: outcome.chart,
      metrics,
      reasons,
    });
    if (
      selected === 'original' &&
      (style === 'accent' || style === 'response') &&
      reasons.length === 0
    ) {
      selected = style;
      chart = outcome.chart;
    }
  }
  const phrases = plan.notes.map((n) =>
    requireDefined(context.phrasePlan.phraseOfBar.get(n.event.bar), 'Missing phrase'),
  );
  const motion = selected === 'original' ? [] : planMotion(plan.notes, phrases, selected);
  const hits = groupHits(chart.notes);
  const trace = plan.notes.map(({ event, attack, stage, part }, index): HitTrace => {
    const timeMs = Math.round(event.timeMs + chart.offsetMs);
    const phrase = requireDefined(phrases[index], 'Missing phrase');
    return {
      timeMs,
      attack,
      stage,
      part,
      primary: event.primaryLayer,
      groupPitch: event.pitchMidi,
      bar: event.bar,
      phrase: phrase.index,
      energy: phrase.energy,
      sourceBar: phrase.source?.firstBar ?? null,
      lanes: hits.get(timeMs) ?? [],
      motion: motion[index] ?? null,
    };
  });
  return {
    selected,
    reason: selected === 'original' ? 'no-safe-change' : 'first-safe-change',
    trials,
    trace,
  };
}
