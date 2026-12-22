import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import { createUser } from './testData.js';

let dataDir: string;
let server: PocketBaseServer;

beforeAll(async () => {
  dataDir = await createTempDir('dazbeat-db-optimize-');
  server = await startPocketBase({ dataDir });
});

afterAll(async () => {
  await server.stop();
  await removeTempDir(dataDir);
});

function countUsersStatistics(): number {
  const db = new DatabaseSync(join(dataDir, 'data.db'), { readOnly: true });
  try {
    const hasTable = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_stat1'")
      .get();
    if (hasTable === undefined) {
      return 0;
    }
    const row = db.prepare("SELECT count(*) AS total FROM sqlite_stat1 WHERE tbl = 'users'").get();
    return Number(row?.['total']);
  } finally {
    db.close();
  }
}

describe('dazbeatDbOptimize cron', () => {
  it('fills statistics of the users table that had none', async () => {
    await createUser(server, 'optimize@example.com');
    expect(countUsersStatistics()).toBe(0);

    await server.superuser.crons.run('dazbeatDbOptimize');

    await expect.poll(countUsersStatistics).toBeGreaterThan(0);
  });
});
