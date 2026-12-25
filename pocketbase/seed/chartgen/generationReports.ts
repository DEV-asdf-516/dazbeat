import { isFiniteNumber, isRecord } from '../../../src/typeGuards.js';
import { type ChartFeatures } from './chartFeatures.js';
import { measureNotesPerSecond } from './chartLevel.js';
import { roundReportValue } from './generationTables.js';
import { CHARTGEN_VERSION, type ModelChartSet } from './generationTypes.js';
import { type ModelChart } from './onsetScores.js';
import { type SongCharts } from './songCharts.js';

type ModelCountKind = 'requested' | 'succeeded' | 'failed' | 'fallback';

type ModelCounts = Record<ModelCountKind, number>;

const MODEL_COUNT_KINDS: readonly ModelCountKind[] = [
  'requested',
  'succeeded',
  'failed',
  'fallback',
];

export function formatSongReport(
  { song, audit, timeline, phrasePlan, charts }: SongCharts,
  inputHash: string,
  analysisGeneratorVersion: string,
  modelCharts: readonly ModelChart[],
): string {
  const report = {
    songKey: song.key,
    chartgenVersion: CHARTGEN_VERSION,
    analysisGeneratorVersion,
    modelCharts: modelCharts.map(({ model, keyCount, difficulty, status, generatorVersion }) => ({
      model,
      keyCount,
      difficulty,
      status,
      generatorVersion,
    })),
    inputHash,
    audit,
    freeRanges: timeline.freeRanges.map(({ startMs, endMs }) => ({
      startMs,
      endMs,
    })),
    phraseCount: phrasePlan.phrases.length,
    repeatedPhraseCount: phrasePlan.phrases.filter((phrase) => phrase.source !== null).length,
    charts: charts.map(
      ({
        laneCount,
        difficulty,
        chosen,
        chart,
        holdCount,
        chordCount,
        plannedChordCount,
        replanned,
        dropped,
        modelTrace,
        variantCharts,
        level,
        warnings,
      }) => ({
        laneCount,
        difficulty,
        chosen,
        noteCount: chart.notes.length,
        holdCount,
        chordCount,
        plannedChordCount,
        replanned,
        dropped,
        phraseReplacements: Object.fromEntries(
          variantCharts.flatMap(({ name, replacement }) =>
            replacement === null ? [] : [[name, replacement]],
          ),
        ),
        modelTrace,
        nps: measureNotesPerSecond(chart),
        level,
        warnings,
      }),
    ),
  };
  return `${JSON.stringify(report, roundReportValue, 2)}\n`;
}

function countModelRuns(modelCharts: readonly ModelChart[]): Record<string, ModelCounts> {
  const counts: Record<string, ModelCounts> = {};
  for (const { model, status, fallback } of modelCharts) {
    const modelCounts = counts[model] ?? {
      requested: 0,
      succeeded: 0,
      failed: 0,
      fallback: 0,
    };
    modelCounts.requested += 1;
    modelCounts[status === 'ok' ? 'succeeded' : 'failed'] += 1;
    modelCounts.fallback += fallback === null || fallback.length === 0 ? 0 : 1;
    counts[model] = modelCounts;
  }
  return counts;
}

export function formatManifestEntry(
  { charts }: SongCharts,
  features: ChartFeatures,
  inputHash: string,
  calibrationSha256: string,
  modelChartSet: ModelChartSet,
): Record<string, unknown> {
  return {
    status: 'generated',
    reason: null,
    inputHash,
    analysis: {
      analyzerVersion: features.analyzerVersion,
      wavSha256: features.audio.sha256,
      models: features.models,
    },
    calibrationSha256,
    modelCounts: countModelRuns(modelChartSet.usable),
    quarantinedModelCharts: modelChartSet.quarantined,
    charts: charts.map(({ laneCount, difficulty, chosen, variants, model }) => ({
      laneCount,
      difficulty,
      chosen,
      variants: variants.map((variant) =>
        variant.status === 'valid'
          ? {
              name: variant.name,
              status: variant.status,
              reason: variant.reason,
              metrics: variant.metrics,
              diagnostic: variant.diagnostic,
            }
          : {
              name: variant.name,
              status: variant.status,
              reason: variant.reason,
              metrics: null,
              diagnostic: null,
            },
      ),
      model:
        model === null
          ? null
          : {
              name: model.model,
              revision: model.revision,
              files: model.files,
              seed: model.seed,
              device: model.device,
              precision: model.precision,
              status: model.status,
              fallback: model.fallback,
              resources: model.resources,
            },
    })),
  };
}

export function sumModelCounts(entries: readonly unknown[]): Record<string, ModelCounts> {
  const totals: Record<string, ModelCounts> = {};
  for (const entry of entries) {
    const counts = isRecord(entry) ? entry['modelCounts'] : undefined;
    if (!isRecord(counts)) {
      continue;
    }
    for (const [model, modelCounts] of Object.entries(counts)) {
      const total = totals[model] ?? {
        requested: 0,
        succeeded: 0,
        failed: 0,
        fallback: 0,
      };
      for (const kind of MODEL_COUNT_KINDS) {
        const value = isRecord(modelCounts) ? modelCounts[kind] : undefined;
        total[kind] += isFiniteNumber(value) ? value : 0;
      }
      totals[model] = total;
    }
  }
  return totals;
}
