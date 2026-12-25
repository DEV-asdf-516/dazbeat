import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import { isOneOf, isRecord } from '../../../src/typeGuards.js';
import { buildChartTimeline } from './beatGrid.js';
import {
  WHOLE_RANGE,
  findDensityGroupStartsMs,
  isInVideoRange,
  measureChart,
  parseOnsetEnvelope,
  type ChartMetrics,
  type VideoRange,
} from './chartMetrics.js';
import { findFeaturesUrl, findTargetSongs, readChartFeatures } from './generateCharts.js';
import { formatChanges } from './measurementChanges.js';
import {
  chartKeyOf,
  findMissingChartReason,
  findVariantChartUrl,
  findVariantSkipReason,
  readAlignedReferences,
  readAttackTruth,
  readChartAt,
  readVariantSongs,
} from './measurementInputs.js';
import { type Comparison, type MeasuredRow, type SongGroup } from './measurementRows.js';
import { formatSummary, formatWorstCases } from './measurementSummary.js';
import { formatMetricsCsv, formatMetricsTable } from './measurementTables.js';
import { planPhrases } from './phrasePlan.js';
import { describeRhythmLines } from './rhythmLine.js';
import { findChartTimeBounds } from './songCharts.js';
export { readVariantChart } from './measurementInputs.js';

export interface ChartVariant {
  readonly label: string;
  readonly dataDir: URL;
}

export interface MeasureChartsOptions {
  readonly dataDir: URL;
  readonly featuresDir: URL;
  readonly variants: readonly ChartVariant[];
  readonly outDir: URL;
  readonly laneCounts: readonly LaneCount[];
  readonly difficulties: readonly Difficulty[];
  readonly range: VideoRange | null;
  readonly songKeys: readonly string[];
  readonly envelopesDir?: URL;
  readonly referencesDir?: URL;
  readonly attackTruthDir?: URL;
  readonly holdoutSongKeys?: readonly string[];
  readonly baseVariant?: string;
}

export function parseLaneCounts(text: string): LaneCount[] {
  const isLaneCount = isOneOf(LANE_COUNTS);
  return text.split(',').map((item) => {
    const laneCount = Number(item);
    if (!isLaneCount(laneCount)) {
      throw new Error(`Unknown lane count: ${item}`);
    }
    return laneCount;
  });
}

export function parseDifficulties(text: string): Difficulty[] {
  const isDifficulty = isOneOf(DIFFICULTIES);
  return text.split(',').map((item) => {
    if (!isDifficulty(item)) {
      throw new Error(`Unknown difficulty: ${item}`);
    }
    return item;
  });
}

export function parseVideoRange(text: string): VideoRange {
  const match = /^(\d+)-(\d+)$/.exec(text);
  if (match === null) {
    throw new Error(`Range must look like <startMs>-<endMs>: ${text}`);
  }
  return {
    startMs: Number(match[1]),
    endMs: Number(match[2]),
  };
}

function trimToNoteCount(
  chart: Chart,
  range: VideoRange,
  metrics: ChartMetrics,
  noteCount: number,
): Chart {
  const audibilityOf = (note: Note): number =>
    metrics.audibilityByTimeMs.get(note.timeMs - chart.offsetMs) ?? Number.NEGATIVE_INFINITY;
  const measured = chart.notes.filter((note) =>
    isInVideoRange(range, note.timeMs - chart.offsetMs),
  );
  const dropped = new Set(
    measured
      .toSorted(
        (a, b) => audibilityOf(a) - audibilityOf(b) || a.timeMs - b.timeMs || a.lane - b.lane,
      )
      .slice(0, measured.length - noteCount),
  );
  return {
    ...chart,
    notes: chart.notes.filter((note) => !dropped.has(note)),
  };
}

export async function measureSeedCharts(options: MeasureChartsOptions): Promise<void> {
  const labels = options.variants.map(({ label }) => label);
  const duplicateLabels = new Set(labels.filter((label, index) => labels.indexOf(label) !== index));
  if (duplicateLabels.size > 0) {
    throw new Error(`Each --variant needs its own label: ${[...duplicateLabels].join(', ')}`);
  }
  const songs = await findTargetSongs(options.dataDir, options.songKeys);
  const holdoutSongKeys = new Set(options.holdoutSongKeys ?? []);
  const alignedReferences =
    options.referencesDir === undefined ? null : await readAlignedReferences(options.referencesDir);
  const songsByVariant = new Map(
    await Promise.all(
      options.variants.map(
        async ({ label, dataDir }) => [label, await readVariantSongs(dataDir)] as const,
      ),
    ),
  );
  const attackTruthSources = new Map<string, string>();
  const rows: MeasuredRow[] = [];
  const matchedRows: MeasuredRow[] = [];
  const missingCharts: {
    readonly variant: string;
    readonly songKey: string;
    readonly laneCount: LaneCount;
    readonly difficulty: Difficulty;
    readonly reason: string;
  }[] = [];
  for (const song of songs) {
    const features = requireDefined(
      await readChartFeatures(options.featuresDir, song),
      'No analysis JSON',
      fileURLToPath(findFeaturesUrl(options.featuresDir, song.key)),
    );
    const bounds = findChartTimeBounds(song);
    const timeline = buildChartTimeline(features, bounds);
    const phrasePlan = planPhrases(timeline, bounds);
    const attackTruth =
      options.attackTruthDir === undefined
        ? null
        : await readAttackTruth(options.attackTruthDir, song);
    const context = {
      ...(attackTruth === null ? {} : { attackTruthMs: attackTruth.attacksMs }),
      phraseStartsMs: findDensityGroupStartsMs(timeline),
      timeline,
      phrasePlan,
      lines: describeRhythmLines(timeline, phrasePlan),
      audioToVideoOffsetMs: features.audioToVideoOffsetMs,
      gameStartMs: song.gameStartMs,
      gameEndMs: song.gameEndMs,
      envelope:
        options.envelopesDir === undefined
          ? null
          : parseOnsetEnvelope(
              parseJson(
                await readFile(
                  new URL(`${encodeURIComponent(song.key)}.json`, options.envelopesDir),
                  'utf8',
                ),
              ),
              song.key,
              features.audio.sha256,
            ),
    };
    const range = options.range ?? WHOLE_RANGE;
    const group: SongGroup = holdoutSongKeys.has(song.key) ? 'holdout' : 'tuned';
    const rowOf = (
      variant: string,
      scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
      comparison: Comparison,
      metrics: ChartMetrics,
      lowerSharedShare: number | null,
      rowRange: VideoRange = range,
    ): MeasuredRow => ({
      songKey: song.key,
      title: song.title,
      phrases: phrasePlan.phrases,
      variant,
      comparison,
      group,
      laneCount: scope.laneCount,
      difficulty: scope.difficulty,
      range: rowRange,
      metrics,
      lowerSharedShare,
    });
    for (const laneCount of options.laneCounts) {
      const lowerStartTimesByVariant = new Map<string, ReadonlySet<number>>();
      for (const difficulty of DIFFICULTIES) {
        const scope = {
          laneCount,
          difficulty,
        };
        const { referencesDir } = options;
        const aligned = alignedReferences?.get(song.key);
        const isAligned =
          aligned?.youtubeVideoId === song.youtubeVideoId &&
          aligned.laneCount === laneCount &&
          aligned.difficulties.has(difficulty);
        const referenceUrl =
          referencesDir === undefined || !isAligned
            ? undefined
            : findVariantChartUrl(song, scope, {
                dataDir: options.dataDir,
                variantDir: referencesDir,
              });
        const reference =
          referenceUrl === undefined
            ? undefined
            : await readChartAt(referenceUrl, song, scope).catch((error: unknown) => {
                if (isRecord(error) && error['code'] === 'ENOENT') {
                  return undefined;
                }
                throw error;
              });
        const chartContext =
          reference === undefined
            ? context
            : {
                ...context,
                reference,
              };
        const measured: { label: string; chart: Chart; metrics: ChartMetrics }[] = [];
        for (const variant of options.variants) {
          const variantSongs = songsByVariant.get(variant.label) ?? null;
          const skipReason = findVariantSkipReason(song, variantSongs);
          if (skipReason !== null) {
            lowerStartTimesByVariant.delete(variant.label);
            missingCharts.push({
              variant: variant.label,
              songKey: song.key,
              laneCount,
              difficulty,
              reason: skipReason,
            });
            continue;
          }
          const variantSong = variantSongs?.get(song.key);
          const chartUrl =
            variantSong === undefined
              ? findVariantChartUrl(song, scope, {
                  dataDir: options.dataDir,
                  variantDir: variant.dataDir,
                })
              : variantSong.chartUrls.get(chartKeyOf(laneCount, difficulty));
          const chart =
            chartUrl === undefined
              ? undefined
              : await readChartAt(chartUrl, song, scope).catch((error: unknown) => {
                  if (isRecord(error) && error['code'] === 'ENOENT') {
                    return undefined;
                  }
                  throw error;
                });
          if (chart === undefined) {
            lowerStartTimesByVariant.delete(variant.label);
            missingCharts.push({
              variant: variant.label,
              songKey: song.key,
              laneCount,
              difficulty,
              reason: findMissingChartReason(variantSong, chartUrl),
            });
            continue;
          }
          const metrics = measureChart(chart, range, chartContext);
          const lowerTimesMs = lowerStartTimesByVariant.get(variant.label);
          lowerStartTimesByVariant.set(variant.label, metrics.startTimesMs);
          measured.push({
            label: variant.label,
            chart,
            metrics,
          });
          if (!options.difficulties.includes(difficulty)) {
            continue;
          }
          if (attackTruth !== null && metrics.attackTruthMatch !== null) {
            attackTruthSources.set(song.key, attackTruth.source);
          }
          rows.push(
            rowOf(
              variant.label,
              scope,
              { kind: 'policy' },
              metrics,
              lowerTimesMs === undefined || lowerTimesMs.size === 0
                ? null
                : [...lowerTimesMs].filter((timeMs) => metrics.startTimesMs.has(timeMs)).length /
                    lowerTimesMs.size,
            ),
          );
        }
        const base = measured.find(({ label }) => label === options.baseVariant);
        if (!options.difficulties.includes(difficulty) || base === undefined) {
          continue;
        }
        for (const other of measured) {
          if (other === base) {
            continue;
          }
          const commonStartMs = Math.max(
            song.gameStartMs - base.chart.offsetMs,
            song.gameStartMs - other.chart.offsetMs,
          );
          const commonEndMs = Math.min(
            song.gameEndMs - base.chart.offsetMs,
            song.gameEndMs - other.chart.offsetMs,
          );
          const pairWindow = {
            startMs: Math.max(range.startMs, commonStartMs),
            endMs: Math.min(range.endMs, commonEndMs),
            isEndIncluded: commonEndMs < range.endMs || range.isEndIncluded === true,
          };
          if (!isInVideoRange(pairWindow, pairWindow.startMs)) {
            missingCharts.push({
              variant: other.label,
              songKey: song.key,
              laneCount,
              difficulty,
              reason: `no video span shared with ${base.label} in the range`,
            });
            continue;
          }
          const isSameWindow = other.chart.offsetMs === base.chart.offsetMs;
          const pairRange = isSameWindow ? range : pairWindow;
          const inPair = (entry: (typeof measured)[number]): (typeof measured)[number] => ({
            ...entry,
            metrics: isSameWindow
              ? entry.metrics
              : measureChart(entry.chart, pairRange, chartContext),
          });
          const baseInPair = inPair(base);
          const otherInPair = inPair(other);
          const [denser, sparser] =
            otherInPair.metrics.noteCount > baseInPair.metrics.noteCount
              ? [otherInPair, baseInPair]
              : [baseInPair, otherInPair];
          const trimmed = trimToNoteCount(
            denser.chart,
            pairRange,
            denser.metrics,
            sparser.metrics.noteCount,
          );
          matchedRows.push(
            rowOf(
              denser.label,
              scope,
              {
                kind: 'matched',
                against: sparser.label,
              },
              measureChart(trimmed, pairRange, chartContext),
              null,
              pairRange,
            ),
            rowOf(
              sparser.label,
              scope,
              {
                kind: 'matched',
                against: denser.label,
              },
              sparser.metrics,
              null,
              pairRange,
            ),
          );
        }
      }
    }
  }
  await mkdir(options.outDir, { recursive: true });
  await writeFile(
    new URL('missing.json', options.outDir),
    `${JSON.stringify(missingCharts, null, 2)}\n`,
  );
  await writeFile(
    new URL('evaluation.json', options.outDir),
    `${JSON.stringify(
      {
        independentEvaluation: attackTruthSources.size === 0 ? 'unverified' : 'measured',
        attackTruthSources: Object.fromEntries(attackTruthSources),
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    new URL('metrics.csv', options.outDir),
    formatMetricsCsv([...rows, ...matchedRows]),
  );
  await writeFile(
    new URL('metrics.md', options.outDir),
    formatMetricsTable([...rows, ...matchedRows]),
  );
  await writeFile(
    new URL('summary.json', options.outDir),
    formatSummary([...rows, ...matchedRows]),
  );
  await writeFile(new URL('worst-cases.md', options.outDir), formatWorstCases(rows));
  if (options.baseVariant !== undefined) {
    const { csv, examples } = formatChanges(rows, options.baseVariant);
    await writeFile(new URL('changes.csv', options.outDir), csv);
    await writeFile(new URL('examples.md', options.outDir), examples);
  }
}

async function runMeasureCharts(args: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      data: { type: 'string' },
      features: { type: 'string' },
      variant: {
        type: 'string',
        multiple: true,
      },
      out: { type: 'string' },
      lanes: {
        type: 'string',
        default: '4',
      },
      difficulties: {
        type: 'string',
        default: 'hard,expert',
      },
      range: { type: 'string' },
      envelopes: { type: 'string' },
      references: { type: 'string' },
      'attack-truth': { type: 'string' },
      holdout: { type: 'string' },
      base: { type: 'string' },
    },
    allowPositionals: true,
  });
  const usage =
    'Usage: measureCharts.ts --data <seed data dir> --features <features dir> --variant <label>=<data dir> [--variant ...] --out <dir> [--lanes 4,5,6] [--difficulties hard,expert] [--range <startMs>-<endMs>] [--envelopes <dir>] [--references <dir>] [--attack-truth <dir>] [--holdout <key,key>] [--base <label>] [songKey...]';
  const toDirectoryUrl = (path: string): URL => pathToFileURL(`${resolve(path)}/`);
  const variants = requireDefined(values.variant, usage).map((entry) => {
    const [label, path] = entry.split('=');
    return {
      label: requireDefined(label, usage),
      dataDir: toDirectoryUrl(requireDefined(path, usage)),
    };
  });
  await measureSeedCharts({
    dataDir: toDirectoryUrl(requireDefined(values.data, usage)),
    featuresDir: toDirectoryUrl(requireDefined(values.features, usage)),
    variants,
    outDir: toDirectoryUrl(requireDefined(values.out, usage)),
    laneCounts: parseLaneCounts(values.lanes),
    difficulties: parseDifficulties(values.difficulties),
    range: values.range === undefined ? null : parseVideoRange(values.range),
    songKeys: positionals,
    ...(values.envelopes === undefined ? {} : { envelopesDir: toDirectoryUrl(values.envelopes) }),
    ...(values.holdout === undefined ? {} : { holdoutSongKeys: values.holdout.split(',') }),
    ...(values.references === undefined
      ? {}
      : { referencesDir: toDirectoryUrl(values.references) }),
    ...(values['attack-truth'] === undefined
      ? {}
      : { attackTruthDir: toDirectoryUrl(values['attack-truth']) }),
    ...(values.base === undefined ? {} : { baseVariant: values.base }),
  });
}

if (import.meta.main) {
  runMeasureCharts(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
