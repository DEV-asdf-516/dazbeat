import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { FULL_VERSION } from './fullChart.js';
import { rateFullLevels } from './fullLevel.js';
import { ARRANGEMENT_VERSION } from './arrangementComparison.js';
import { type ChartFeatures } from './chartFeatures.js';
import { rateSongLevels } from './chartLevel.js';
import { formatSongReport } from './generationReports.js';
import { formatChartFile, formatDecisionTable, formatPhraseTable } from './generationTables.js';
import {
  VARIANTS_DIR_NAME,
  type GenerateChartsOptions,
  type ModelChartSet,
} from './generationTypes.js';
import { LANE_PREVIEW_VERSION } from './laneComparison.js';
import { PERFORMANCE_VERSION } from './performance.js';
import { type SongCharts } from './songCharts.js';
import { SUSTAIN_VERSION } from './sustain.js';

interface GenerationFilesInput {
  readonly options: GenerateChartsOptions;
  readonly songCharts: SongCharts;
  readonly features: ChartFeatures;
  readonly modelChartSet: ModelChartSet;
  readonly inputHash: string;
  readonly dataPath: string;
  readonly reportsDirPath: string;
  readonly candidatesPath: string;
  readonly songReportsPath: string;
}
export function formatSongFiles({
  options,
  songCharts,
  features,
  modelChartSet,
  inputHash,
  dataPath,
  reportsDirPath,
  candidatesPath,
  songReportsPath,
}: GenerationFilesInput): readonly { readonly path: string; readonly text: string }[] {
  const { song } = songCharts;
  const chartPathOf = (fileUrl: URL): string => relative(dataPath, fileURLToPath(fileUrl));
  const { plans, modelPlans } = songCharts;
  const staged = options.isComparingFull
    ? songCharts.charts.map(({ laneCount, difficulty, chosen, full }) => ({
        laneCount,
        difficulty,
        chosen,
        ...requireDefined(full, 'Missing staged chart', difficulty),
      }))
    : [];
  return [
    ...(options.isComparingFull
      ? [
          {
            path: join(songReportsPath, 'full-comparison.json'),
            text:
              JSON.stringify({
                version: FULL_VERSION,
                inputHash,
                songKey: song.key,
                audioToVideoOffsetMs: features.audioToVideoOffsetMs,
                levels: rateFullLevels(
                  staged.map(({ laneCount, difficulty, after }) => ({
                    laneCount,
                    difficulty,
                    chart: after,
                  })),
                ),
                charts: staged,
              }) + '\n',
          },
          ...songCharts.charts.map(({ fileUrl, full }) => ({
            path: resolve(reportsDirPath, 'full-charts', chartPathOf(fileUrl)),
            text: formatChartFile(requireDefined(full, 'Missing staged chart').after),
          })),
        ]
      : []),
    ...songCharts.charts.map(({ fileUrl, chart }) => ({
      path: resolve(candidatesPath, chartPathOf(fileUrl)),
      text: formatChartFile(chart),
    })),
    ...DIFFICULTIES.map((difficulty) => ({
      path: join(songReportsPath, `decisions-${difficulty}.csv`),
      text: formatDecisionTable(plans[difficulty]),
    })),
    ...songCharts.charts.flatMap(({ laneCount, difficulty, variantCharts }) => {
      const lanePlans = modelPlans.get(laneCount);
      if (lanePlans === undefined) {
        return [];
      }
      return (['hybrid', 'model'] as const).map((name) => ({
        path: join(songReportsPath, `decisions-${difficulty}-${name}-${laneCount}k.csv`),
        text: formatDecisionTable(
          variantCharts.find((variant) => variant.name === name)?.plan ??
            lanePlans[name][difficulty],
        ),
      }));
    }),
    {
      path: join(songReportsPath, 'report.json'),
      text: formatSongReport(
        songCharts,
        inputHash,
        features.generatorVersion,
        modelChartSet.usable,
      ),
    },
    {
      path: join(songReportsPath, 'phrases.csv'),
      text: formatPhraseTable(songCharts),
    },
    ...(options.isComparingSustain
      ? [
          {
            path: join(songReportsPath, 'sustain-comparison.json'),
            text:
              JSON.stringify({
                version: SUSTAIN_VERSION,
                baselineVersion: PERFORMANCE_VERSION,
                inputHash,
                songKey: song.key,
                audioToVideoOffsetMs: features.audioToVideoOffsetMs,
                levels: rateSongLevels(
                  songCharts.charts.map(({ chart, laneCount, difficulty, sustain }) => ({
                    laneCount,
                    difficulty,
                    chart: sustain?.after ?? chart,
                  })),
                ),
                charts: songCharts.charts.flatMap(({ difficulty, chosen, sustain }) => {
                  if (sustain === undefined) return [];
                  return [
                    {
                      difficulty,
                      chosen,
                      ...sustain,
                    },
                  ];
                }),
              }) + '\n',
          },
          ...songCharts.charts.flatMap(({ fileUrl, sustain }) => {
            if (sustain === undefined) return [];
            return [
              {
                path: resolve(reportsDirPath, 'sustain-charts', chartPathOf(fileUrl)),
                text: formatChartFile(sustain.after),
              },
            ];
          }),
        ]
      : []),
    ...(options.isComparingPerformance
      ? [
          {
            path: join(songReportsPath, 'performance-comparison.json'),
            text:
              JSON.stringify({
                version: PERFORMANCE_VERSION,
                baselineVersion: ARRANGEMENT_VERSION,
                inputHash,
                songKey: song.key,
                audioToVideoOffsetMs: features.audioToVideoOffsetMs,
                charts: songCharts.charts.flatMap(({ difficulty, chosen, performance }) => {
                  if (performance === undefined) return [];
                  return [
                    {
                      difficulty,
                      chosen,
                      ...performance,
                    },
                  ];
                }),
              }) + '\n',
          },
        ]
      : []),
    ...(options.isComparingArrangement === true
      ? [
          {
            path: join(songReportsPath, 'arrangement-comparison.json'),
            text:
              JSON.stringify({
                version: ARRANGEMENT_VERSION,
                laneVersion: LANE_PREVIEW_VERSION,
                inputHash,
                songKey: song.key,
                audioToVideoOffsetMs: features.audioToVideoOffsetMs,
                charts: songCharts.charts.flatMap(({ difficulty, chosen, arrangement }) => {
                  if (arrangement === undefined) return [];
                  return [
                    {
                      difficulty,
                      chosen,
                      ...arrangement,
                    },
                  ];
                }),
              }) + '\n',
          },
        ]
      : []),
    ...(options.isComparingLanes === true
      ? [
          {
            path: join(songReportsPath, 'lane-comparison.json'),
            text:
              JSON.stringify({
                version: LANE_PREVIEW_VERSION,
                inputHash,
                songKey: song.key,
                audioToVideoOffsetMs: features.audioToVideoOffsetMs,
                charts: songCharts.charts.flatMap(({ difficulty, chosen, comparison }) => {
                  if (comparison === undefined) return [];
                  return [
                    {
                      difficulty,
                      chosen,
                      ...comparison,
                    },
                  ];
                }),
              }) + '\n',
          },
        ]
      : []),
    ...(modelPlans.size === 0
      ? []
      : songCharts.charts.flatMap(({ fileUrl, variantCharts }) =>
          variantCharts.map(({ name, chart }) => ({
            path: resolve(songReportsPath, VARIANTS_DIR_NAME, name, chartPathOf(fileUrl)),
            text: formatChartFile(chart),
          })),
        )),
  ];
}
