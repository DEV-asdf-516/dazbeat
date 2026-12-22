import { readFile } from 'node:fs/promises';
import { createAuth, createRecords } from 'pb-query/sdk';
import PocketBase from 'pocketbase';
import { z } from 'zod';
import { parseOrThrow } from '../../src/data/parseIssue.js';
import { parseJson } from '../../src/json.js';
import { SONGS, SUPERUSERS } from '../../src/pbSchema.js';
import { readLocalTarget } from './seed.js';
import { requireDefined } from '../../src/invariant.js';

const previewStarts = z.record(z.string(), z.looseObject({ previewStartMs: z.int().min(0) }));

async function patchPreviewStarts(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const filePath = requireDefined(
    args[0],
    'Usage: patchPreviewStarts.ts <preview-starts.json path>',
  );
  const { url, email, password } = readLocalTarget(env);
  const input = requireDefined(
    parseJson(await readFile(filePath, 'utf8')),
    'Invalid preview starts, not JSON',
    filePath,
  );
  const starts = parseOrThrow(previewStarts, input, 'previewStarts', `preview starts: ${filePath}`);

  const pb = new PocketBase(url);
  await createAuth(pb).authWithPassword(SUPERUSERS, email, password);
  const records = createRecords(pb);
  const songs = await records
    .select(SONGS.id, SONGS.key, SONGS.previewStartMs)
    .from(SONGS)
    .fetchAll();
  const missingKeys: string[] = [];
  for (const [key, { previewStartMs }] of Object.entries(starts)) {
    const song = songs.find((record) => record.key === key);
    if (song === undefined) {
      missingKeys.push(key);
      continue;
    }
    if (song.previewStartMs !== previewStartMs) {
      await records.update(SONGS, song.id, { previewStartMs });
    }
  }
  if (missingKeys.length > 0) {
    console.warn(`No songs with these keys, skipped: ${missingKeys.join(', ')}`);
  }
}

if (import.meta.main) {
  patchPreviewStarts(process.argv.slice(2), process.env).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
