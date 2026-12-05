import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseChart } from '../../../src/data/chartSchema.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import { isOneOf } from '../../../src/typeGuards.js';
import { buildChartTimeline } from './beatGrid.js';
import { measureChart, type ChartMetrics, type VideoRange } from './chartMetrics.js';
import { REVIEW } from './chartPolicy.js';
import {
  findFeaturesUrl,
  findTargetSongs,
  formatCsvLine,
  readChartFeatures,
} from './generateCharts.js';
import { findChartTimeBounds } from './songCharts.js';
import type { SeedSong } from '../seedManifest.js';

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
}

interface MeasuredRow {
  readonly songKey: string;
  readonly variant: string;
  readonly laneCount: LaneCount;
  readonly difficulty: Difficulty;
  readonly range: VideoRange;
  readonly metrics: ChartMetrics;
  readonly lowerSharedShare: number | null;
}

const METRIC_COLUMNS = [
  'song',
  'variant',
  'laneCount',
  'difficulty',
  'startMs',
  'endMs',
  'notes',
  'nps',
  'peak2s',
  'phraseNotes',
  'chords',
  'chordShapes',
  'leftNotes',
  'rightNotes',
  'centerNotes',
  'fastSameHand',
  'fastJack',
  'patterns',
  'topPattern',
  'trill',
  'staircase',
  'holds',
  'otherHandDuringHold',
  'sameHandDuringHold',
  'doubleHold',
  'lowerShared',
];

const SHARE_DECIMALS = 2;
const PERCENT = 100;
const WHOLE_RANGE: VideoRange = {
  startMs: Number.NEGATIVE_INFINITY,
  endMs: Number.POSITIVE_INFINITY,
};

function formatShapes(shapes: ReadonlyMap<string, number>): string {
  return [...shapes]
    .toSorted(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))
    .map(([shape, count]) => `${shape}:${count}`)
    .join(' ');
}

function formatPercent(part: number, whole: number): string {
  return whole === 0 ? '-' : `${Math.round((PERCENT * part) / whole)}%`;
}

function formatRangeMs(valueMs: number): string {
  return Number.isFinite(valueMs) ? String(valueMs) : '';
}

function formatMetricsCsv(rows: readonly MeasuredRow[]): string {
  const lines = rows.map(
    ({ songKey, variant, laneCount, difficulty, range, metrics, lowerSharedShare }) =>
      formatCsvLine([
        songKey,
        variant,
        String(laneCount),
        difficulty,
        formatRangeMs(range.startMs),
        formatRangeMs(range.endMs),
        String(metrics.noteCount),
        metrics.notesPerSecond.toFixed(SHARE_DECIMALS),
        String(metrics.peakNotes),
        metrics.phraseNoteCounts.join(' '),
        String(metrics.chordCount),
        formatShapes(metrics.chordShapes),
        String(metrics.handNoteCounts.left),
        String(metrics.handNoteCounts.right),
        String(metrics.handNoteCounts.center),
        String(metrics.fastSameHandCount),
        String(metrics.fastJackCount),
        String(metrics.patternCount),
        String(metrics.topPatternCount),
        String(metrics.trillPatternCount),
        String(metrics.staircasePatternCount),
        String(metrics.holdCount),
        String(metrics.otherHandDuringHoldCount),
        String(metrics.sameHandDuringHoldCount),
        String(metrics.doubleHoldCount),
        lowerSharedShare === null ? '' : lowerSharedShare.toFixed(SHARE_DECIMALS),
      ]),
  );
  return [formatCsvLine(METRIC_COLUMNS), ...lines].join('');
}

function formatMetricsTable(rows: readonly MeasuredRow[]): string {
  const header = [
    '곡',
    '후보',
    '키',
    '난이도',
    '노트',
    'NPS',
    '2초 피크',
    '4마디별 노트',
    '동시타(조합)',
    '왼손:오른손',
    '같은 손 빠른 연속',
    '빠른 연타',
    '최다 4노트 모양',
    'ABAB',
    '계단',
    '홀드',
    '홀드 중 반대 손',
    '홀드 중 같은 손',
    '겹홀드',
    '아래 난이도 공유',
  ];
  const lines = rows.map(
    ({ songKey, variant, laneCount, difficulty, metrics, lowerSharedShare }) => {
      const { handNoteCounts, patternCount } = metrics;
      return `| ${[
        songKey,
        variant,
        `${laneCount}K`,
        difficulty,
        String(metrics.noteCount),
        metrics.notesPerSecond.toFixed(SHARE_DECIMALS),
        String(metrics.peakNotes),
        metrics.phraseNoteCounts.join(' '),
        `${metrics.chordCount} (${formatShapes(metrics.chordShapes)})`,
        `${handNoteCounts.left}:${handNoteCounts.right}`,
        String(metrics.fastSameHandCount),
        String(metrics.fastJackCount),
        formatPercent(metrics.topPatternCount, patternCount),
        formatPercent(metrics.trillPatternCount, patternCount),
        formatPercent(metrics.staircasePatternCount, patternCount),
        String(metrics.holdCount),
        String(metrics.otherHandDuringHoldCount),
        String(metrics.sameHandDuringHoldCount),
        String(metrics.doubleHoldCount),
        lowerSharedShare === null ? '-' : `${Math.round(PERCENT * lowerSharedShare)}%`,
      ].join(' | ')} |`;
    },
  );
  return [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => ' --- ').join('|')}|`,
    ...lines,
    '',
  ].join('\n');
}

export async function readVariantChart(
  song: SeedSong,
  scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
  dirs: { readonly dataDir: URL; readonly variantDir: URL },
): Promise<Chart> {
  const { laneCount, difficulty } = scope;
  const seedChart = requireDefined(
    song.charts.find((chart) => chart.laneCount === laneCount && chart.difficulty === difficulty),
    'Missing seed chart',
    `${song.key} ${laneCount} ${difficulty}`,
  );
  const chartUrl = new URL(
    relative(fileURLToPath(dirs.dataDir), fileURLToPath(seedChart.fileUrl)),
    dirs.variantDir,
  );
  return parseChart(
    parseJson(await readFile(chartUrl, 'utf8')),
    {
      id: song.key,
      gameStartMs: song.gameStartMs,
      gameEndMs: song.gameEndMs,
    },
    difficulty,
    laneCount,
  );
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

export async function measureSeedCharts(options: MeasureChartsOptions): Promise<void> {
  const songs = await findTargetSongs(options.dataDir, options.songKeys);
  const rows: MeasuredRow[] = [];
  for (const song of songs) {
    const features = requireDefined(
      await readChartFeatures(options.featuresDir, song.key),
      'No analysis JSON',
      fileURLToPath(findFeaturesUrl(options.featuresDir, song.key)),
    );
    const timeline = buildChartTimeline(features, findChartTimeBounds(song));
    const phraseStartsMs = timeline.barStartTimesMs.filter(
      (_, index) => index % REVIEW.densityGroupBars === 0,
    );
    const range = options.range ?? WHOLE_RANGE;
    for (const variant of options.variants) {
      for (const laneCount of options.laneCounts) {
        let lowerStartTimesMs: ReadonlySet<number> | null = null;
        for (const difficulty of DIFFICULTIES) {
          const chart = await readVariantChart(
            song,
            {
              laneCount,
              difficulty,
            },
            {
              dataDir: options.dataDir,
              variantDir: variant.dataDir,
            },
          );
          const metrics = measureChart(chart, range, phraseStartsMs);
          const lowerTimesMs = lowerStartTimesMs;
          lowerStartTimesMs = metrics.startTimesMs;
          if (!options.difficulties.includes(difficulty)) {
            continue;
          }
          rows.push({
            songKey: song.key,
            variant: variant.label,
            laneCount,
            difficulty,
            range,
            metrics,
            lowerSharedShare:
              lowerTimesMs === null || lowerTimesMs.size === 0
                ? null
                : [...lowerTimesMs].filter((timeMs) => metrics.startTimesMs.has(timeMs)).length /
                  lowerTimesMs.size,
          });
        }
      }
    }
  }
  await mkdir(options.outDir, { recursive: true });
  await writeFile(new URL('metrics.csv', options.outDir), formatMetricsCsv(rows));
  await writeFile(new URL('metrics.md', options.outDir), formatMetricsTable(rows));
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
    },
    allowPositionals: true,
  });
  const usage =
    'Usage: measureCharts.ts --data <seed data dir> --features <features dir> --variant <label>=<data dir> [--variant ...] --out <dir> [--lanes 4,5,6] [--difficulties hard,expert] [--range <startMs>-<endMs>] [songKey...]';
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
  });
}

if (import.meta.main) {
  runMeasureCharts(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
