import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import { createUser, excludeLoopbackFromRateLimits } from './testData.js';

const FREE_NICKNAME = '과즙이7777';

let dataDir: string;
let server: PocketBaseServer;

function takeEveryFourDigitNicknameExceptFree(): void {
  const db = new DatabaseSync(join(dataDir, 'data.db'), { timeout: 5_000 });
  try {
    const insert = db.prepare(
      'INSERT INTO users (id, tokenKey, email, password, nickname) VALUES (?, ?, ?, ?, ?)',
    );
    db.exec('BEGIN');
    for (let number = 0; number < 10_000; number += 1) {
      const digits = String(number).padStart(4, '0');
      const nickname = `과즙이${digits}`;
      if (nickname !== FREE_NICKNAME) {
        insert.run(
          `nicknametest${digits}`.slice(-15),
          `nickname-token-${digits}`,
          `nickname${digits}@example.com`,
          'unused',
          nickname,
        );
      }
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

async function signUp(email: string): Promise<string> {
  const { id } = await createUser(server, email);
  return String((await server.superuser.collection('users').getOne(id))['nickname']);
}

beforeAll(async () => {
  dataDir = await createTempDir('default-nicknames');
  server = await startPocketBase({ dataDir });
  await excludeLoopbackFromRateLimits(server.superuser);
  takeEveryFourDigitNicknameExceptFree();
});

afterAll(async () => {
  await server.stop();
  await removeTempDir(dataDir);
});

describe('default nicknames', () => {
  it('use the last free four-digit value before moving to five digits', async () => {
    expect(await signUp('last-four-digits@example.com')).toBe(FREE_NICKNAME);
    expect(await signUp('first-five-digits@example.com')).toMatch(/^과즙이\d{5}$/);
  });
});
