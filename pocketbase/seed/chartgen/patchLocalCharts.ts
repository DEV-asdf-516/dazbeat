import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import PocketBase from 'pocketbase';
import { CHARTS, SONGS } from '../../../src/pbCollections.js';
import { relation, select } from '../../../src/pbQuery.js';
import { isRecord } from '../../../src/typeGuards.js';
import { readLocalTarget } from '../seed.js';
import { DEFAULT_SEED_DATA_DIR, loadSeedManifest } from '../seedManifest.js';

export async function patchLocalCharts(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: { data: { type: 'string' } },
    allowPositionals: true,
  });
  const dataDir =
    values.data === undefined ? DEFAULT_SEED_DATA_DIR : pathToFileURL(`${resolve(values.data)}/`);
  const { url, email, password } = readLocalTarget(env);
  const manifest = await loadSeedManifest(dataDir);
  const manifestKeys = new Set(manifest.songs.map((song) => song.key));
  const unknownKeys = positionals.filter((key) => !manifestKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`No songs with these keys in the seed manifest: ${unknownKeys.join(', ')}`);
  }
  const targetSongs =
    positionals.length === 0
      ? manifest.songs
      : manifest.songs.filter((song) => positionals.includes(song.key));

  const pb = new PocketBase(url);
  await pb.collection('_superusers').authWithPassword(email, password);
  const records = await pb
    .collection(CHARTS.name)
    .getFullList(
      select(
        CHARTS,
        ['id', 'difficulty', 'laneCount', 'data', 'level'],
        [relation(CHARTS, 'song', SONGS, ['key'])],
      ),
    );
  const missingCharts: string[] = [];
  for (const song of targetSongs) {
    for (const { laneCount, difficulty, level, data } of song.charts) {
      const record = records.find((candidate) => {
        const expandedSong: unknown = candidate.expand?.['song'];
        return (
          isRecord(expandedSong) &&
          expandedSong['key'] === song.key &&
          candidate['laneCount'] === laneCount &&
          candidate['difficulty'] === difficulty
        );
      });
      if (record === undefined) {
        missingCharts.push(`${song.key} ${laneCount}K ${difficulty}`);
        continue;
      }
      if (record['level'] !== level || !isDeepStrictEqual(record['data'], data)) {
        await pb.collection(CHARTS.name).update(record.id, {
          data,
          level,
        });
      }
    }
  }
  if (missingCharts.length > 0) {
    console.warn(
      `No local chart records for these seed charts, skipped: ${missingCharts.join(', ')}`,
    );
  }
}

if (import.meta.main) {
  patchLocalCharts(process.argv.slice(2), process.env).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
