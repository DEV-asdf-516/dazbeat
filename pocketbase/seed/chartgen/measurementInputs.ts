import { readFile } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseChart } from '../../../src/data/chartSchema.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import { isFiniteNumber, isOneOf, isRecord, isString } from '../../../src/typeGuards.js';
import type { SeedSong } from '../seedManifest.js';

const ALIGNMENT_REPORT_FILE_NAME = 'alignment.json';

const VARIANT_MANIFEST_FILE_NAME = 'manifest.json';

const LEGACY_ALIGNED_LANE_COUNT = 4;

const NOT_HUMAN_LEGACY_KEYS: ReadonlySet<string> = new Set([
  'sample',
  'karma',
  'lucy',
  'moechakka',
]);

interface AlignedReference {
  readonly youtubeVideoId: string;
  readonly laneCount: number;
  readonly difficulties: ReadonlySet<Difficulty>;
}

export async function readAlignedReferences(
  referencesDir: URL,
): Promise<ReadonlyMap<string, AlignedReference>> {
  const reportUrl = new URL(ALIGNMENT_REPORT_FILE_NAME, referencesDir);
  const text = await readFile(reportUrl, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      throw new Error(
        `The references dir has no alignment report, so the origin of its charts is unknown; run align_reference.py into it first: ${fileURLToPath(reportUrl)}`,
      );
    }
    throw error;
  });
  const entries = parseJson(text);
  if (!Array.isArray(entries)) {
    throw new Error(`The alignment report is not a JSON list: ${fileURLToPath(reportUrl)}`);
  }
  const isDifficulty = isOneOf(DIFFICULTIES);
  return new Map(
    entries.flatMap((entry: unknown): [string, AlignedReference][] => {
      if (
        !isRecord(entry) ||
        entry['admitted'] !== true ||
        !isString(entry['songKey']) ||
        !isString(entry['youtubeVideoId'])
      ) {
        return [];
      }
      const legacySongKey = entry['legacySongKey'] ?? entry['songKey'];
      if (isString(legacySongKey) && NOT_HUMAN_LEGACY_KEYS.has(legacySongKey)) {
        return [];
      }
      const { difficulties, laneCount } = entry;
      return [
        [
          entry['songKey'],
          {
            youtubeVideoId: entry['youtubeVideoId'],
            laneCount: typeof laneCount === 'number' ? laneCount : LEGACY_ALIGNED_LANE_COUNT,
            difficulties: new Set(
              Array.isArray(difficulties) ? difficulties.filter(isDifficulty) : DIFFICULTIES,
            ),
          },
        ],
      ];
    }),
  );
}

interface VariantSong {
  readonly youtubeVideoId: string;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly chartUrls: ReadonlyMap<string, URL>;
}

export function chartKeyOf(laneCount: LaneCount, difficulty: Difficulty): string {
  return `${laneCount} ${difficulty}`;
}

export async function readVariantSongs(
  variantDir: URL,
): Promise<ReadonlyMap<string, VariantSong> | null> {
  const manifestUrl = new URL(VARIANT_MANIFEST_FILE_NAME, variantDir);
  const text = await readFile(manifestUrl, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (text === null) {
    return null;
  }
  const manifest = parseJson(text);
  const songs = isRecord(manifest) ? manifest['songs'] : undefined;
  if (!Array.isArray(songs)) {
    throw new Error(`The variant manifest has no song list: ${fileURLToPath(manifestUrl)}`);
  }
  const entries = songs.map((song: unknown): [string, VariantSong] => {
    if (
      !isRecord(song) ||
      !isString(song['key']) ||
      !isString(song['youtubeVideoId']) ||
      !isFiniteNumber(song['gameStartMs']) ||
      !isFiniteNumber(song['gameEndMs']) ||
      !isRecord(song['charts'])
    ) {
      throw new Error(
        `A variant manifest song lacks its key, video, game range or charts: ${fileURLToPath(manifestUrl)}`,
      );
    }
    const { charts } = song;
    const chartUrls = LANE_COUNTS.flatMap((laneCount) =>
      DIFFICULTIES.flatMap((difficulty): [string, URL][] => {
        const paths = charts[`${laneCount}`];
        const path = isRecord(paths) ? paths[difficulty] : undefined;
        if (!isString(path)) {
          return [];
        }
        const url = new URL(path, variantDir);
        if (isAbsolute(path) || URL.canParse(path) || !url.href.startsWith(variantDir.href)) {
          throw new Error(`A variant manifest chart path leaves its dir: ${path}`);
        }
        return [[chartKeyOf(laneCount, difficulty), url]];
      }),
    );
    return [
      song['key'],
      {
        youtubeVideoId: song['youtubeVideoId'],
        gameStartMs: song['gameStartMs'],
        gameEndMs: song['gameEndMs'],
        chartUrls: new Map(chartUrls),
      },
    ];
  });
  const keys = entries.map(([key]) => key);
  const duplicateKeys = new Set(keys.filter((key, index) => keys.indexOf(key) !== index));
  if (duplicateKeys.size > 0) {
    throw new Error(
      `The variant manifest lists a song twice: ${[...duplicateKeys].join(', ')} in ${fileURLToPath(manifestUrl)}`,
    );
  }
  return new Map(entries);
}

export function findMissingChartReason(
  variantSong: VariantSong | undefined,
  chartUrl: URL | undefined,
): string {
  if (chartUrl !== undefined) {
    return 'no candidate chart file';
  }
  return variantSong === undefined
    ? 'seed has no such chart'
    : 'variant manifest has no such chart';
}

export function findVariantSkipReason(
  song: SeedSong,
  variantSongs: ReadonlyMap<string, VariantSong> | null,
): string | null {
  if (variantSongs === null) {
    return null;
  }
  const variantSong = variantSongs.get(song.key);
  if (variantSong === undefined) {
    return 'variant manifest has no such song';
  }
  if (variantSong.youtubeVideoId !== song.youtubeVideoId) {
    return 'variant song is another video';
  }
  if (variantSong.gameStartMs !== song.gameStartMs || variantSong.gameEndMs !== song.gameEndMs) {
    return 'variant song has another game range';
  }
  return null;
}

interface AttackTruth {
  readonly source: string;
  readonly attacksMs: readonly number[];
}

export async function readAttackTruth(truthDir: URL, song: SeedSong): Promise<AttackTruth | null> {
  const url = new URL(`${encodeURIComponent(song.key)}.json`, truthDir);
  const text = await readFile(url, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (text === null) {
    return null;
  }
  const input = parseJson(text);
  const attacksMs: unknown = isRecord(input) ? input['attacksMs'] : undefined;
  const source = isRecord(input) ? input['source'] : undefined;
  const times = Array.isArray(attacksMs) ? attacksMs.filter(isFiniteNumber) : [];
  if (
    !isRecord(input) ||
    input['songKey'] !== song.key ||
    input['youtubeVideoId'] !== song.youtubeVideoId ||
    !isString(source) ||
    source === '' ||
    !Array.isArray(attacksMs) ||
    times.length !== attacksMs.length
  ) {
    throw new Error(
      `The attack truth file must name this song and its video, a source and a list of attack times in ms: ${fileURLToPath(url)}`,
    );
  }
  return {
    source,
    attacksMs: [...new Set(times)].toSorted((a, b) => a - b),
  };
}

export async function readVariantChart(
  song: SeedSong,
  scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
  dirs: { readonly dataDir: URL; readonly variantDir: URL },
): Promise<Chart> {
  const chartUrl = requireDefined(
    findVariantChartUrl(song, scope, dirs),
    'Missing seed chart',
    `${song.key} ${scope.laneCount} ${scope.difficulty}`,
  );
  return readChartAt(chartUrl, song, scope);
}

export function findVariantChartUrl(
  song: SeedSong,
  scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
  dirs: { readonly dataDir: URL; readonly variantDir: URL },
): URL | undefined {
  const { laneCount, difficulty } = scope;
  const seedChart = song.charts.find(
    (chart) => chart.laneCount === laneCount && chart.difficulty === difficulty,
  );
  if (seedChart === undefined) {
    return undefined;
  }
  return new URL(
    relative(fileURLToPath(dirs.dataDir), fileURLToPath(seedChart.fileUrl)),
    dirs.variantDir,
  );
}

export async function readChartAt(
  chartUrl: URL,
  song: SeedSong,
  scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
): Promise<Chart> {
  const { laneCount, difficulty } = scope;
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
