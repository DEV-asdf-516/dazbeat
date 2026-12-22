import { InvalidChartError, parseChart } from '../../../src/data/chartSchema.js';
import { DIFFICULTIES, type ChartLevel } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import type { Chart, Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { SeedLevels, SeedSong } from '../seedManifest.js';
import {
  buildChartTimeline,
  type ChartEvent,
  type ChartTimeBounds,
  type ChartTimeline,
} from './beatGrid.js';
import type { Calibration } from './calibration.js';
import type { ChartFeatures } from './chartFeatures.js';
import { rateSongLevels } from './chartLevel.js';
import { DIFFICULTY_POLICY } from './chartPolicy.js';
import {
  findDensityGroupStartsMs,
  measureChart,
  WHOLE_RANGE,
  type MeasureContext,
  type OnsetEnvelope,
} from './chartMetrics.js';
import {
  findChartViolations,
  findNoteConflicts,
  reviewChart,
  type ChartWarning,
  type NoteConflict,
} from './chartReview.js';
import { compareLanes, type LaneComparison } from './laneComparison.js';
import type { LaneStyle } from './laneMotion.js';
import { searchLanes, type DroppedNote, type ReplanCounts } from './laneSearch.js';
import {
  isGapAllowed,
  planDifficulties,
  type DifficultyPlan,
  type ExclusionReason,
  type PlannedNote,
  type SongPlans,
  type SongRhythm,
} from './noteSelection.js';
import type { ModelChart, ModelConversion } from './onsetScores.js';
import { planPhrases, type Phrase, type PhrasePlan } from './phrasePlan.js';
import { describeRhythmLines } from './rhythmLine.js';
import { chooseVariant, type VariantName } from './variantSelection.js';

export interface VariantMetrics {
  readonly droppedCoreCount: number;
  readonly lineKeep: number;
  readonly fastSameHandCount: number;
  readonly quickJackCount: number;
  readonly maxHandNotesPerSecond: number;
  readonly holdCount: number;
  readonly heldMs: number;
  readonly doubleHeldMs: number;
  readonly bothHandsHeldMs: number;
  readonly lineRestCount: number;
  readonly brokenLineRestCount: number;
}

export interface VariantDiagnostic {
  readonly precision: number;
  readonly recall: number;
  readonly f: number;
}

export interface ModelTrace {
  readonly conversion: ModelConversion | null;
  readonly raw: {
    readonly noteCount: number;
    readonly hitCount: number;
    readonly holdCount: number;
    readonly outsideGameCount: number;
    readonly conflicts: Readonly<Record<NoteConflict['kind'], number>>;
  };
  readonly aligned: {
    readonly matchedCount: number;
    readonly recoveredCount: number;
    readonly unsupportedMs: readonly number[];
  };
  readonly planned: ModelUse;
  readonly adopted: ModelUse;
}

export interface ModelUse {
  readonly hitCount: number;
  readonly holdCount: number;
  readonly modelPhraseCount: number;
  readonly replacedPhraseBars: readonly number[];
}

export type VariantReport =
  | { readonly name: VariantName; readonly status: 'absent'; readonly reason: string }
  | { readonly name: VariantName; readonly status: 'rejected'; readonly reason: string }
  | {
      readonly name: VariantName;
      readonly status: 'valid';
      readonly reason: null;
      readonly metrics: VariantMetrics;
      readonly diagnostic: VariantDiagnostic;
    };

export interface GeneratedChart {
  readonly comparison?: LaneComparison;
  readonly laneCount: LaneCount;
  readonly difficulty: Difficulty;
  readonly fileUrl: URL;
  readonly chosen: VariantName;
  readonly chart: Chart;
  readonly level: ChartLevel;
  readonly warnings: readonly ChartWarning[] | null;
  readonly holdCount: number;
  readonly chordCount: number;
  readonly plannedChordCount: number | null;
  readonly replanned: ReplanCounts | null;
  readonly dropped: readonly DroppedNote[];
  readonly modelTrace: ModelTrace | null;
  readonly variantCharts: readonly {
    readonly name: VariantName;
    readonly chart: Chart;
    readonly plan: DifficultyPlan | null;
    readonly replacement: PhraseReplacement | null;
  }[];
  readonly variants: readonly VariantReport[];
  readonly model: ModelChart | null;
}

export interface TimelineAudit {
  readonly wavSha256: string;
  readonly durationMs: number;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly audioToVideoOffsetMs: number;
  readonly chartOffsetsMs: readonly {
    readonly laneCount: LaneCount;
    readonly difficulty: Difficulty;
    readonly offsetMs: number;
  }[];
  readonly transform: string;
}

export interface SongCharts {
  readonly song: SeedSong;
  readonly audit: TimelineAudit;
  readonly timeline: ChartTimeline;
  readonly phrasePlan: PhrasePlan;
  readonly plans: SongPlans;
  readonly modelPlans: ReadonlyMap<LaneCount, Readonly<Record<'hybrid' | 'model', SongPlans>>>;
  readonly charts: readonly GeneratedChart[];
  readonly levels: SeedLevels;
}

export interface PhraseReplacement {
  readonly lostCores: readonly {
    readonly timeMs: number;
    readonly lostIn: 'laneSearch' | ExclusionReason;
  }[];
  readonly replacedPhraseBars: readonly number[];
  readonly skippedPhraseBars: readonly number[];
  readonly boundaryExclusions: readonly { readonly timeMs: number; readonly blockedByMs: number }[];
  readonly shortenedHolds: readonly {
    readonly timeMs: number;
    readonly endTimeMs: number | null;
  }[];
}

export type VariantOutcome =
  | { readonly kind: 'absent'; readonly reason: string }
  | { readonly kind: 'rejected'; readonly reason: string }
  | {
      readonly kind: 'valid';
      readonly chart: Chart;
      readonly planned: {
        readonly plan: DifficultyPlan;
        readonly notes: readonly Note[];
        readonly replanned: ReplanCounts;
        readonly dropped: readonly DroppedNote[];
        readonly replacement: PhraseReplacement | null;
      } | null;
    };

interface PlannedEvent {
  readonly event: ChartEvent;
}

export interface SpliceRules {
  readonly minGapMs: number;
  readonly toleranceMs: number;
  readonly releaseGapMs: number;
  readonly minHoldMs: number;
}

interface PlannedOutcome {
  readonly plan: DifficultyPlan;
  readonly notes: readonly Note[];
  readonly dropped: readonly DroppedNote[];
}

const CHART_TIME_TRANSFORM = 'chart = audio + audioToVideoOffsetMs + chart.offsetMs';

const SAME_HAND_CAPPED_LANE_COUNT: LaneCount = 6;

const SAME_HAND_CAPPED_DIFFICULTIES: readonly Difficulty[] = ['hard', 'expert'];

export const VARIANT_NAMES: readonly VariantName[] = ['baseline', 'dsp', 'hybrid', 'model'];

const REFERENCE_MODEL = 'ensomi';

const CHART_ROUNDING_MS = 1;

export function findChartTimeBounds(song: SeedSong): ChartTimeBounds {
  const offsetsMs = song.charts.map((chart) => chart.data.offsetMs);
  return {
    gameStartMs: song.gameStartMs,
    gameEndMs: song.gameEndMs,
    minOffsetMs: Math.min(...offsetsMs),
    maxOffsetMs: Math.max(...offsetsMs),
  };
}

function findReferenceCharts(
  okModelCharts: readonly ModelChart[],
  laneCount: LaneCount,
): readonly ModelChart[] {
  return DIFFICULTIES.flatMap(
    (difficulty) =>
      okModelCharts
        .filter((chart) => chart.keyCount === laneCount && chart.difficulty === difficulty)
        .toSorted(
          (a, b) => Number(a.model === REFERENCE_MODEL) - Number(b.model === REFERENCE_MODEL),
        )[0] ?? [],
  );
}

function describeError(error: unknown): string {
  if (error instanceof InvalidChartError) {
    return error.message;
  }
  throw error;
}

export function findLostCoreEvents(
  planned: Pick<PlannedOutcome, 'plan' | 'dropped'>,
): ReadonlySet<ChartEvent> {
  const eventAt = new Map(planned.plan.notes.map((note) => [note.event.timeMs, note.event]));
  return new Set([
    ...planned.dropped.flatMap((note) => {
      const event = note.isCore ? eventAt.get(note.timeMs) : undefined;
      return event === undefined ? [] : [event];
    }),
    ...planned.plan.decisions.flatMap(({ event, decision }) =>
      decision.kind === 'excluded' && decision.isCore ? [event] : [],
    ),
  ]);
}

export function replaceLostPhrases(
  plan: DifficultyPlan,
  dspPlan: DifficultyPlan,
  phrasePlan: PhrasePlan,
  rules: SpliceRules,
  buildPlanned: (plan: DifficultyPlan) => VariantOutcome,
): VariantOutcome {
  const phraseOf = (event: ChartEvent): Phrase | undefined => phrasePlan.phraseOfBar.get(event.bar);
  const byTime = (a: PlannedEvent, b: PlannedEvent): number =>
    a.event.timeMs - b.event.timeMs || a.event.measuredTimeMs - b.event.measuredTimeMs;
  const dspBars = new Map(dspPlan.bars.map((bar) => [bar.bar, bar]));
  const dspEvents = new Set(dspPlan.notes.map((note) => note.event));
  const splice = (
    phrases: ReadonlySet<Phrase>,
  ): {
    readonly plan: DifficultyPlan;
    readonly boundaryExclusions: PhraseReplacement['boundaryExclusions'];
    readonly shortenedHolds: PhraseReplacement['shortenedHolds'];
  } => {
    const isReplaced = (event: ChartEvent): boolean => {
      const phrase = phraseOf(event);
      return phrase !== undefined && phrases.has(phrase);
    };
    const merged = [
      ...plan.notes.filter(({ event }) => !isReplaced(event)),
      ...dspPlan.notes.filter(({ event }) => isReplaced(event)),
    ].toSorted(byTime);
    const blockerOf = new Map<ChartEvent, number>();
    const kept: PlannedNote[] = [];
    for (const note of merged) {
      const last = kept.at(-1);
      if (
        last === undefined ||
        isReplaced(last.event) === isReplaced(note.event) ||
        isGapAllowed(
          getDistance(Math.round(last.event.timeMs), Math.round(note.event.timeMs)),
          rules.minGapMs,
          rules.toleranceMs,
        )
      ) {
        kept.push(note);
        continue;
      }
      const [weaker] = [last, note]
        .filter((candidate) => !candidate.isCore)
        .toSorted((a, b) => a.event.score - b.event.score);
      if (weaker === undefined) {
        kept.push(note);
        continue;
      }
      blockerOf.set(weaker.event, (weaker === last ? note : last).event.timeMs);
      if (weaker === last) {
        kept.splice(-1, 1, note);
      }
    }
    const notes = kept.map((note, index): PlannedNote => {
      if (note.length.kind !== 'hold') {
        return note;
      }
      const crossing = kept
        .slice(index + 1)
        .find((later) => isReplaced(later.event) !== isReplaced(note.event));
      if (
        crossing === undefined ||
        crossing.event.timeMs >= note.length.endTimeMs + rules.releaseGapMs
      ) {
        return note;
      }
      const endTimeMs = crossing.event.timeMs - rules.releaseGapMs;
      return {
        ...note,
        length:
          endTimeMs - note.event.timeMs >= rules.minHoldMs
            ? {
                kind: 'hold',
                endTimeMs,
              }
            : { kind: 'tap' },
      };
    });
    const decisions = [
      ...plan.decisions.filter(({ event }) => !isReplaced(event)),
      ...dspPlan.decisions.filter(({ event }) => isReplaced(event)),
    ]
      .map(({ event, decision }) => {
        const blockedByMs = blockerOf.get(event);
        return blockedByMs === undefined
          ? {
              event,
              decision,
            }
          : {
              event,
              decision: {
                kind: 'excluded' as const,
                reason: 'gap' as const,
                blockedByMs,
                isCore: false,
              },
            };
      })
      .toSorted(byTime);
    return {
      plan: {
        decisions,
        notes,
        bars: plan.bars.map((bar) =>
          phrases.has(bar.phrase) ? (dspBars.get(bar.bar) ?? bar) : bar,
        ),
        alignment: plan.alignment,
      },
      boundaryExclusions: [...blockerOf]
        .map(([event, blockedByMs]) => ({
          timeMs: event.timeMs,
          blockedByMs,
        }))
        .toSorted((a, b) => a.timeMs - b.timeMs),
      shortenedHolds: notes.flatMap((note, index) =>
        note === kept[index]
          ? []
          : [
              {
                timeMs: note.event.timeMs,
                endTimeMs: note.length.kind === 'hold' ? note.length.endTimeMs : null,
              },
            ],
      ),
    };
  };

  const replaced = new Set<Phrase>();
  const tried = new Set<Phrase>();
  let spliced: ReturnType<typeof splice> | null = null;
  const first = buildPlanned(plan);
  let outcome = first;
  while (outcome.kind === 'valid' && outcome.planned !== null) {
    const { planned } = outcome;
    const plannedEvents = new Set(planned.plan.notes.map((note) => note.event));
    const lostPhrases = [
      ...new Set(
        [...findLostCoreEvents(planned)]
          .filter((event) => plannedEvents.has(event) || dspEvents.has(event))
          .flatMap((event) => phraseOf(event) ?? []),
      ),
    ].filter((phrase) => !tried.has(phrase));
    if (lostPhrases.length === 0) {
      break;
    }
    lostPhrases.forEach((phrase) => tried.add(phrase));
    const together = splice(new Set([...replaced, ...lostPhrases]));
    let next = buildPlanned(together.plan);
    if (next.kind === 'valid') {
      lostPhrases.forEach((phrase) => replaced.add(phrase));
      spliced = together;
    } else {
      next = outcome;
      for (const phrase of lostPhrases.length > 1 ? lostPhrases : []) {
        const single = splice(new Set([...replaced, phrase]));
        const built = buildPlanned(single.plan);
        if (built.kind === 'valid') {
          replaced.add(phrase);
          spliced = single;
          next = built;
        }
      }
    }
    if (next === outcome) {
      break;
    }
    outcome = next;
  }
  if (outcome.kind !== 'valid' || outcome.planned === null) {
    return outcome;
  }
  const firstPlanned = first.kind === 'valid' ? first.planned : null;
  const reasonOf = new Map(
    (firstPlanned?.plan.decisions ?? []).flatMap(({ event, decision }) =>
      decision.kind === 'excluded' ? [[event, decision.reason] as const] : [],
    ),
  );
  const firstBarsOf = (isIncluded: (phrase: Phrase) => boolean): number[] =>
    phrasePlan.phrases.filter(isIncluded).map((phrase) => phrase.firstBar);
  return {
    ...outcome,
    planned: {
      ...outcome.planned,
      replacement: {
        lostCores: [...(firstPlanned === null ? [] : findLostCoreEvents(firstPlanned))]
          .map((event) => ({
            timeMs: event.timeMs,
            lostIn: reasonOf.get(event) ?? ('laneSearch' as const),
          }))
          .toSorted((a, b) => a.timeMs - b.timeMs),
        replacedPhraseBars: firstBarsOf((phrase) => replaced.has(phrase)),
        skippedPhraseBars: firstBarsOf((phrase) => tried.has(phrase) && !replaced.has(phrase)),
        boundaryExclusions: spliced?.boundaryExclusions ?? [],
        shortenedHolds: spliced?.shortenedHolds ?? [],
      },
    },
  };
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

export function buildSongCharts(
  song: SeedSong,
  features: ChartFeatures,
  calibration: Calibration,
  baselineSong: SeedSong | null,
  modelCharts: readonly ModelChart[],
  envelope: OnsetEnvelope,
  isComparingLanes = false,
): SongCharts {
  const okModelCharts = modelCharts.filter((modelChart) => modelChart.status === 'ok');
  const bounds = findChartTimeBounds(song);
  const timeline = buildChartTimeline(features, bounds);
  const phrasePlan = planPhrases(timeline, bounds);
  const rhythm: SongRhythm = {
    timeline,
    bounds,
    phrasePlan,
    lines: describeRhythmLines(timeline, phrasePlan),
    limits: calibration.limits,
  };
  const plans = planDifficulties(rhythm, { kind: 'dsp' });
  const modelPlans = new Map<LaneCount, Readonly<Record<'hybrid' | 'model', SongPlans>>>();
  for (const { laneCount } of song.charts) {
    const laneModelCharts = findReferenceCharts(okModelCharts, laneCount);
    if (laneModelCharts.length > 0 && !modelPlans.has(laneCount)) {
      const source = {
        modelCharts: laneModelCharts,
        dspPlans: plans,
      };
      modelPlans.set(laneCount, {
        hybrid: planDifficulties(rhythm, {
          kind: 'hybrid',
          ...source,
        }),
        model: planDifficulties(rhythm, {
          kind: 'model',
          ...source,
        }),
      });
    }
  }
  const toleranceMs = timeline.sigmaMs ?? 0;
  const measureContext: MeasureContext = {
    phraseStartsMs: findDensityGroupStartsMs(timeline),
    timeline,
    phrasePlan,
    lines: rhythm.lines,
    audioToVideoOffsetMs: features.audioToVideoOffsetMs,
    gameStartMs: song.gameStartMs,
    gameEndMs: song.gameEndMs,
    envelope,
  };
  const chartSong = {
    id: song.key,
    gameStartMs: song.gameStartMs,
    gameEndMs: song.gameEndMs,
  };
  const noteCounts = new Map<string, number>();
  const isBaselineOtherVideo =
    baselineSong !== null && baselineSong.youtubeVideoId !== song.youtubeVideoId;
  const reviewedCharts = song.charts.map(({ laneCount, difficulty, fileUrl, data }) => {
    const { offsetMs } = data;
    const limits = calibration.limits[difficulty];
    const baselineChart = isBaselineOtherVideo
      ? undefined
      : baselineSong?.charts.find(
          (chart) => chart.laneCount === laneCount && chart.difficulty === difficulty,
        );
    const baselineMetrics =
      baselineChart === undefined
        ? null
        : measureChart(baselineChart.data, WHOLE_RANGE, measureContext);
    const fastSameHandCap =
      baselineMetrics === null ||
      laneCount !== SAME_HAND_CAPPED_LANE_COUNT ||
      !SAME_HAND_CAPPED_DIFFICULTIES.includes(difficulty)
        ? null
        : baselineMetrics.fastSameHandCount;

    const buildPlanned = (plan: DifficultyPlan, style: LaneStyle = 'original'): VariantOutcome => {
      const lanes = searchLanes(
        plan,
        {
          difficulty,
          laneCount,
          offsetMs,
          fastSameHandCap,
          limits,
        },
        phrasePlan,
        style,
      );
      const notes = lanes.notes
        .map((note) =>
          note.type === 'hold'
            ? {
                ...note,
                timeMs: Math.round(note.timeMs + offsetMs),
                endTimeMs: Math.round(note.endTimeMs + offsetMs),
              }
            : {
                ...note,
                timeMs: Math.round(note.timeMs + offsetMs),
              },
        )
        .toSorted((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
      let chart: Chart;
      try {
        chart = parseChart(
          {
            songId: song.key,
            difficulty,
            laneCount,
            offsetMs,
            notes,
          },
          chartSong,
          difficulty,
          laneCount,
        );
      } catch (error) {
        return {
          kind: 'rejected',
          reason: describeError(error),
        };
      }
      const violations = findChartViolations(
        chart.notes,
        new Set(plan.notes.map((note) => Math.round(note.event.timeMs + offsetMs))),
        difficulty,
        laneCount,
        limits,
        toleranceMs + CHART_ROUNDING_MS,
      );
      if (violations.length > 0) {
        return {
          kind: 'rejected',
          reason: violations.map((violation) => `${violation.kind}@${violation.timeMs}`).join(', '),
        };
      }
      return {
        kind: 'valid',
        chart,
        planned: {
          plan,
          notes: lanes.notes,
          replanned: lanes.replanned,
          dropped: lanes.dropped,
          replacement: null,
        },
      };
    };

    const traceModel = (
      modelChart: ModelChart,
      plan: DifficultyPlan,
      final: { readonly plan: DifficultyPlan; readonly notes: readonly Note[] } | null,
    ): ModelTrace => {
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
    };

    const chartModels = modelCharts.filter(
      (modelChart) => modelChart.keyCount === laneCount && modelChart.difficulty === difficulty,
    );
    const modelChart =
      findReferenceCharts(okModelCharts, laneCount).find(
        (chart) => chart.difficulty === difficulty,
      ) ?? null;
    const lanePlans = modelChart === null ? undefined : modelPlans.get(laneCount);
    const noModelChart: VariantOutcome = {
      kind: 'absent',
      reason: 'no model chart for this key count and difficulty',
    };
    const spliceRules: SpliceRules = {
      minGapMs: limits.minGapMs,
      toleranceMs,
      releaseGapMs:
        DIFFICULTY_POLICY[difficulty].duringHold === 'none'
          ? limits.minReleaseGapMs
          : limits.minGapMs,
      minHoldMs: limits.minHoldMs,
    };
    const outcomes: Readonly<Record<VariantName, VariantOutcome>> = {
      baseline:
        baselineChart === undefined
          ? {
              kind: 'absent',
              reason: isBaselineOtherVideo ? 'baseline is another video' : 'no baseline chart',
            }
          : {
              kind: 'valid',
              chart: baselineChart.data,
              planned: null,
            },
      dsp: buildPlanned(plans[difficulty]),
      hybrid:
        lanePlans === undefined
          ? noModelChart
          : replaceLostPhrases(
              lanePlans.hybrid[difficulty],
              plans[difficulty],
              phrasePlan,
              spliceRules,
              buildPlanned,
            ),
      model:
        lanePlans === undefined
          ? noModelChart
          : replaceLostPhrases(
              lanePlans.model[difficulty],
              plans[difficulty],
              phrasePlan,
              spliceRules,
              buildPlanned,
            ),
    };
    const measuredOf = new Map<
      VariantName,
      { readonly metrics: VariantMetrics; readonly diagnostic: VariantDiagnostic }
    >();
    for (const name of VARIANT_NAMES) {
      const outcome = outcomes[name];
      if (outcome.kind !== 'valid') {
        continue;
      }
      const metrics =
        name === 'baseline' && baselineMetrics !== null
          ? baselineMetrics
          : measureChart(outcome.chart, WHOLE_RANGE, measureContext);
      measuredOf.set(name, {
        metrics: {
          droppedCoreCount: outcome.planned === null ? 0 : findLostCoreEvents(outcome.planned).size,
          lineKeep: metrics.lineKeep ?? 0,
          fastSameHandCount: metrics.fastSameHandCount,
          quickJackCount: metrics.quickJackCount,
          maxHandNotesPerSecond: metrics.maxHandNotesPerSecond,
          holdCount: metrics.holdCount,
          heldMs: metrics.heldMs,
          doubleHeldMs: metrics.doubleHeldMs,
          bothHandsHeldMs: metrics.bothHandsHeldMs,
          lineRestCount: metrics.lineRestCount,
          brokenLineRestCount: metrics.brokenLineRestCount,
        },
        diagnostic: requireDefined(
          metrics.envelopeMatch ?? undefined,
          'Variant diagnostic needs an onset envelope',
          name,
        ),
      });
    }
    const isLegalBaseline = (chart: Chart): boolean => {
      try {
        parseChart(chart, chartSong, difficulty, laneCount);
      } catch (error) {
        if (error instanceof InvalidChartError) {
          return false;
        }
        throw error;
      }
      const noteTimesMs = new Set(chart.notes.map((note) => note.timeMs));
      return (
        findChartViolations(
          chart.notes,
          noteTimesMs,
          difficulty,
          laneCount,
          limits,
          toleranceMs + CHART_ROUNDING_MS,
        ).length === 0
      );
    };
    const isBaselineChoosable = baselineChart !== undefined && isLegalBaseline(baselineChart.data);
    const chosenName = chooseVariant(
      [...measuredOf]
        .filter(([name]) => name !== 'baseline' || isBaselineChoosable)
        .map(([name, { metrics }]) => ({
          name,
          ...metrics,
        })),
    );
    const variants = VARIANT_NAMES.map((name): VariantReport => {
      const outcome = outcomes[name];
      return outcome.kind === 'valid'
        ? {
            name,
            status: 'valid',
            reason: null,
            ...requireDefined(measuredOf.get(name), 'Missing variant metrics', name),
          }
        : {
            name,
            status: outcome.kind,
            reason: outcome.reason,
          };
    });
    const chosen = outcomes[chosenName];
    if (chosen.kind !== 'valid') {
      throw new Error(`Chosen variant is not valid: ${chosenName}`);
    }
    const { chart, planned } = chosen;
    const lowerDifficulty = DIFFICULTIES[DIFFICULTIES.indexOf(difficulty) - 1];
    const warnings =
      planned === null
        ? null
        : reviewChart({
            notes: planned.notes,
            plan: planned.plan,
            timeline,
            difficulty,
            laneCount,
            lowerNoteCount:
              lowerDifficulty === undefined
                ? null
                : (noteCounts.get(`${laneCount}:${lowerDifficulty}`) ?? null),
          });
    noteCounts.set(`${laneCount}:${difficulty}`, chart.notes.length);
    const notesPerTime = new Map<number, number>();
    let holdCount = 0;
    for (const note of chart.notes) {
      notesPerTime.set(note.timeMs, (notesPerTime.get(note.timeMs) ?? 0) + 1);
      if (note.type === 'hold') {
        holdCount += 1;
      }
    }
    return {
      laneCount,
      difficulty,
      fileUrl,
      chosen: chosenName,
      ...(isComparingLanes && laneCount === 4 && (difficulty === 'hard' || difficulty === 'expert')
        ? { comparison: compareLanes(chart, planned?.plan ?? null, measureContext, buildPlanned) }
        : {}),
      chart,
      warnings,
      holdCount,
      chordCount: [...notesPerTime.values()].filter((count) => count > 1).length,
      plannedChordCount:
        planned === null ? null : planned.plan.notes.filter((note) => note.isChord).length,
      replanned: planned?.replanned ?? null,
      dropped: planned?.dropped ?? [],
      modelTrace:
        modelChart === null || lanePlans === undefined
          ? null
          : traceModel(
              modelChart,
              lanePlans.model[difficulty],
              chosenName === 'hybrid' || chosenName === 'model' ? planned : null,
            ),
      variantCharts: VARIANT_NAMES.flatMap((name) => {
        const outcome = outcomes[name];
        return outcome.kind === 'valid'
          ? [
              {
                name,
                chart: outcome.chart,
                plan: outcome.planned?.plan ?? null,
                replacement: outcome.planned?.replacement ?? null,
              },
            ]
          : [];
      }),
      variants,
      model: modelChart ?? chartModels[0] ?? null,
    };
  });
  const levels = rateSongLevels(reviewedCharts);
  return {
    song,
    audit: {
      wavSha256: features.audio.sha256,
      durationMs: features.audio.durationMs,
      gameStartMs: song.gameStartMs,
      gameEndMs: song.gameEndMs,
      audioToVideoOffsetMs: features.audioToVideoOffsetMs,
      chartOffsetsMs: song.charts.map(({ laneCount, difficulty, data }) => ({
        laneCount,
        difficulty,
        offsetMs: data.offsetMs,
      })),
      transform: CHART_TIME_TRANSFORM,
    },
    timeline,
    phrasePlan,
    plans,
    modelPlans,
    charts: reviewedCharts.map((generated): GeneratedChart => ({
      ...generated,
      level: requireDefined(
        levels[`${generated.laneCount}`]?.[generated.difficulty],
        'Missing generated level',
        `${generated.laneCount} ${generated.difficulty}`,
      ),
    })),
    levels,
  };
}
