import { InvalidChartError, parseChart } from '../../../src/data/chartSchema.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import type { Chart, Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import type { SeedSong } from '../seedManifest.js';
import { compareArrangement, type PlacementAnchors } from './arrangementComparison.js';
import { buildChartTimeline, type ChartTimeBounds } from './beatGrid.js';
import type { Calibration } from './calibration.js';
import type { ChartFeatures } from './chartFeatures.js';
import { rateSongLevels } from './chartLevel.js';
import {
  WHOLE_RANGE,
  findDensityGroupStartsMs,
  measureChart,
  type MeasureContext,
  type OnsetEnvelope,
} from './chartMetrics.js';
import { DIFFICULTY_POLICY } from './chartPolicy.js';
import { findChartViolations, reviewChart } from './chartReview.js';
import { compareLanes } from './laneComparison.js';
import type { LaneStyle } from './laneMotion.js';
import { searchLanes } from './laneSearch.js';
import { traceModel } from './modelTrace.js';
import {
  planDifficulties,
  type DifficultyPlan,
  type SongPlans,
  type SongRhythm,
} from './noteSelection.js';
import type { ModelChart } from './onsetScores.js';
import { performFullChart } from './fullChart.js';
import { performChart } from './performance.js';
import { planPhrases } from './phrasePlan.js';
import { findLostCoreEvents, replaceLostPhrases } from './phraseRepair.js';
import { describeRhythmLines } from './rhythmLine.js';
import {
  type GeneratedChart,
  type SongCharts,
  type SpliceRules,
  type VariantDiagnostic,
  type VariantMetrics,
  type VariantOutcome,
  type VariantReport,
} from './songChartTypes.js';
import { stageSustains } from './sustain.js';
import { chooseVariant, type VariantName } from './variantSelection.js';
export { findLostCoreEvents, replaceLostPhrases } from './phraseRepair.js';
export {
  type GeneratedChart,
  type ModelTrace,
  type ModelUse,
  type PhraseReplacement,
  type SongCharts,
  type SpliceRules,
  type TimelineAudit,
  type VariantDiagnostic,
  type VariantMetrics,
  type VariantOutcome,
  type VariantReport,
} from './songChartTypes.js';

export { traceAdoption } from './modelTrace.js';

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

export function buildSongCharts(
  song: SeedSong,
  features: ChartFeatures,
  calibration: Calibration,
  baselineSong: SeedSong | null,
  modelCharts: readonly ModelChart[],
  envelope: OnsetEnvelope,
  isComparingLanes = false,
  isComparingArrangement = false,
  isComparingPerformance = false,
  isComparingSustain = false,
  isComparingFull = false,
): SongCharts {
  const isSustainRequired = isComparingSustain || isComparingFull;
  const isPerformanceRequired = isComparingPerformance || isSustainRequired;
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

    const buildPlanned = (
      plan: DifficultyPlan,
      style: LaneStyle = 'original',
      anchors?: PlacementAnchors,
    ): VariantOutcome => {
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
        anchors,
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
    const comparison =
      (isComparingLanes || isComparingArrangement || isPerformanceRequired) &&
      laneCount === 4 &&
      (difficulty === 'hard' || difficulty === 'expert')
        ? compareLanes(chart, planned?.plan ?? null, measureContext, buildPlanned)
        : undefined;
    const arrangement =
      (isComparingArrangement || isPerformanceRequired) && comparison !== undefined
        ? compareArrangement(
            comparison,
            chosenName === 'dsp' ? (planned?.plan ?? null) : null,
            rhythm,
            measureContext,
            buildPlanned,
          )
        : undefined;
    const performance =
      isPerformanceRequired && arrangement !== undefined
        ? performChart(arrangement, measureContext, limits)
        : undefined;
    const sustain =
      isSustainRequired && performance !== undefined
        ? stageSustains(performance, measureContext, limits)
        : undefined;
    const full = isComparingFull
      ? performFullChart(
          sustain?.after ?? chart,
          measureContext,
          limits,
          performance?.gestures ?? [],
        )
      : undefined;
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
      ...(comparison === undefined ? {} : { comparison }),
      ...(arrangement === undefined ? {} : { arrangement }),
      ...(performance === undefined ? {} : { performance }),
      ...(sustain === undefined ? {} : { sustain }),
      ...(full === undefined ? {} : { full }),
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
              {
                features,
                offsetMs,
                difficulty,
                limits,
                toleranceMs,
                song,
                phrasePlan,
              },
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
