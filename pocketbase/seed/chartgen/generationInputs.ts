import { readFile, readdir } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseJson } from '../../../src/json.js';
import { isRecord } from '../../../src/typeGuards.js';
import { loadSeedManifest, type SeedSong } from '../seedManifest.js';
import {
  InvalidChartFeaturesError,
  parseChartFeatures,
  type AnalyzedSong,
  type ChartFeatures,
} from './chartFeatures.js';
import { type ModelChartSet } from './generationTypes.js';
import {
  InvalidModelChartError,
  parseModelChart,
  type ModelChart,
  type ModelChartInputs,
} from './onsetScores.js';

const MODEL_CHART_EXTENSION = '.json';

export function findFeaturesUrl(featuresDir: URL, songKey: string): URL {
  return new URL(`${encodeURIComponent(songKey)}.json`, featuresDir);
}

export async function readOptionalText(fileUrl: URL): Promise<string | undefined> {
  return readFile(fileUrl, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
}

export async function readChartFeatures(
  featuresDir: URL,
  song: AnalyzedSong,
): Promise<ChartFeatures | undefined> {
  const featuresUrl = findFeaturesUrl(featuresDir, song.key);
  const text = await readOptionalText(featuresUrl);
  if (text === undefined) {
    return undefined;
  }
  const input = parseJson(text);
  if (input === undefined) {
    throw new InvalidChartFeaturesError(fileURLToPath(featuresUrl), 'is not JSON');
  }
  return parseChartFeatures(input, song);
}

export async function readModelChartTexts(
  modelChartsDir: URL | undefined,
  songKey: string,
): Promise<readonly { readonly fileUrl: URL; readonly text: string }[]> {
  if (modelChartsDir === undefined) {
    return [];
  }
  const songDir = new URL(`${encodeURIComponent(songKey)}/`, modelChartsDir);
  const entries = await readdir(songDir, { withFileTypes: true }).catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return [];
    }
    throw error;
  });
  const fileUrls = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(MODEL_CHART_EXTENSION))
    .map((entry) => entry.name)
    .toSorted()
    .map((name) => new URL(encodeURIComponent(name), songDir));
  return Promise.all(
    fileUrls.map(async (fileUrl) => ({
      fileUrl,
      text: await readFile(fileUrl, 'utf8'),
    })),
  );
}

export function parseModelCharts(
  files: readonly { readonly fileUrl: URL; readonly text: string }[],
  expected: ModelChartInputs,
): ModelChartSet {
  const usable: ModelChart[] = [];
  const quarantined: { fileName: string; reason: string }[] = [];
  for (const { fileUrl, text } of files) {
    try {
      usable.push(parseModelChart(parseJson(text), expected));
    } catch (error) {
      if (!(error instanceof InvalidModelChartError)) {
        throw error;
      }
      const fileName = basename(fileURLToPath(fileUrl));
      console.warn(`Model chart set aside: ${expected.songKey}/${fileName}: ${error.message}`);
      quarantined.push({
        fileName,
        reason: error.message,
      });
    }
  }
  return {
    usable,
    quarantined,
  };
}

export async function findTargetSongs(
  dataDir: URL,
  songKeys: readonly string[],
): Promise<readonly SeedSong[]> {
  const manifest = await loadSeedManifest(dataDir);
  const manifestKeys = new Set(manifest.songs.map((song) => song.key));
  const unknownKeys = songKeys.filter((key) => !manifestKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`No songs with these keys in the seed manifest: ${unknownKeys.join(', ')}`);
  }
  return songKeys.length === 0
    ? manifest.songs
    : manifest.songs.filter((song) => songKeys.includes(song.key));
}
