import { afterAll, describe, expect, it } from 'vitest';
import { createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';

const SCHEMA_SNAPSHOT_PATH = '../../../pocketbase/pb_schema.json';
const COLLECTION_TIMESTAMP_KEYS = ['created', 'updated'];

describe('pocketbase/pb_schema.json', () => {
  const tempDirs: string[] = [];
  let server: PocketBaseServer | undefined;

  afterAll(async () => {
    await server?.stop();
    await Promise.all(tempDirs.map((dir) => removeTempDir(dir)));
  });

  it('match the collections of a server started with the repository migrations', async () => {
    const dataDir = await createTempDir('schema-data');
    const emptyHooksDir = await createTempDir('schema-hooks');
    tempDirs.push(dataDir, emptyHooksDir);
    server = await startPocketBase({
      dataDir,
      hooksDir: emptyHooksDir,
    });

    const listed = await server.superuser.collections.getFullList();
    const collections = listed
      .sort((left, right) => left.name.localeCompare(right.name))
      .map((collection) =>
        Object.fromEntries(
          Object.entries(collection).filter(([key]) => !COLLECTION_TIMESTAMP_KEYS.includes(key)),
        ),
      );

    await expect(`${JSON.stringify(collections, null, 2)}\n`).toMatchFileSnapshot(
      SCHEMA_SNAPSHOT_PATH,
    );
  });
});
