import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseChart } from '../../../src/data/chartSchema.js';
import { requireDefined } from '../../../src/invariant.js';
import type { Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { VideoRange } from './chartMetrics.js';
import { findTargetSongs, formatChartFile } from './generateCharts.js';
import {
  parseDifficulties,
  parseLaneCounts,
  parseVideoRange,
  readVariantChart,
} from './measureCharts.js';

export interface SpliceChartsOptions {
  readonly dataDir: URL;
  readonly baseDir: URL;
  readonly variantDir: URL;
  readonly outDir: URL;
  readonly range: VideoRange;
  readonly laneCounts: readonly LaneCount[];
  readonly difficulties: readonly Difficulty[];
  readonly songKeys: readonly string[];
}

export async function spliceSeedCharts(options: SpliceChartsOptions): Promise<void> {
  const songs = await findTargetSongs(options.dataDir, options.songKeys);
  const { range } = options;
  for (const song of songs) {
    for (const laneCount of options.laneCounts) {
      for (const difficulty of options.difficulties) {
        const scope = {
          laneCount,
          difficulty,
        };
        const base = await readVariantChart(song, scope, {
          dataDir: options.dataDir,
          variantDir: options.baseDir,
        });
        const variant = await readVariantChart(song, scope, {
          dataDir: options.dataDir,
          variantDir: options.variantDir,
        });
        if (variant.offsetMs !== base.offsetMs) {
          throw new Error(
            `Chart offsets differ: ${song.key} ${laneCount} ${difficulty}: ${base.offsetMs} and ${variant.offsetMs}`,
          );
        }
        const isInside = (note: Note): boolean =>
          note.timeMs - base.offsetMs >= range.startMs && note.timeMs - base.offsetMs < range.endMs;
        const chart = parseChart(
          {
            ...base,
            notes: [
              ...base.notes.filter((note) => !isInside(note)),
              ...variant.notes.filter((note) => isInside(note)),
            ].toSorted((a, b) => a.timeMs - b.timeMs || a.lane - b.lane),
          },
          {
            id: song.key,
            gameStartMs: song.gameStartMs,
            gameEndMs: song.gameEndMs,
          },
          difficulty,
          laneCount,
        );
        const seedChart = requireDefined(
          song.charts.find(
            (item) => item.laneCount === laneCount && item.difficulty === difficulty,
          ),
          'Missing seed chart',
          `${song.key} ${laneCount} ${difficulty}`,
        );
        const outUrl = new URL(
          relative(fileURLToPath(options.dataDir), fileURLToPath(seedChart.fileUrl)),
          options.outDir,
        );
        await mkdir(dirname(fileURLToPath(outUrl)), { recursive: true });
        await writeFile(outUrl, formatChartFile(chart));
      }
    }
  }
}

async function runSpliceCharts(args: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      data: { type: 'string' },
      base: { type: 'string' },
      variant: { type: 'string' },
      out: { type: 'string' },
      range: { type: 'string' },
      lanes: {
        type: 'string',
        default: '4',
      },
      difficulties: {
        type: 'string',
        default: 'hard,expert',
      },
    },
    allowPositionals: true,
  });
  const usage =
    'Usage: spliceCharts.ts --data <seed data dir> --base <data dir> --variant <data dir> --out <dir> --range <startMs>-<endMs> [--lanes 4,5,6] [--difficulties hard,expert] [songKey...]';
  const toDirectoryUrl = (path: string): URL => pathToFileURL(`${resolve(path)}/`);
  await spliceSeedCharts({
    dataDir: toDirectoryUrl(requireDefined(values.data, usage)),
    baseDir: toDirectoryUrl(requireDefined(values.base, usage)),
    variantDir: toDirectoryUrl(requireDefined(values.variant, usage)),
    outDir: toDirectoryUrl(requireDefined(values.out, usage)),
    range: parseVideoRange(requireDefined(values.range, usage)),
    laneCounts: parseLaneCounts(values.lanes),
    difficulties: parseDifficulties(values.difficulties),
    songKeys: positionals,
  });
}

if (import.meta.main) {
  runSpliceCharts(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
