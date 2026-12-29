import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { META } from 'pb-query';
import { compileFilter } from 'pb-query/filter';
import type PocketBase from 'pocketbase';
import type { RecordModel } from 'pocketbase';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { requireDefined } from '../../../src/invariant.js';
import { FEEDBACK } from '../../../src/pbSchema.js';
import { createClient, createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import { createUser, excludeLoopbackFromRateLimits } from './testData.js';

const FEEDBACK_PATH = '/api/dazbeat/feedback';
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const VALID_REQUEST = {
  kind: 'bug',
  body: '  HARD 난이도에서 롱노트가 끊겨 보입니다\n',
  appVersion: '0.1.0-beta.1',
  renderer: 'webgl',
};
const USER_AGENT = 'Mozilla/5.0 (Macintosh) Chrome/131.0';

let dataDir: string;
let server: PocketBaseServer;

async function sendFeedback(
  client: PocketBase,
  body: Record<string, unknown>,
  userAgent = USER_AGENT,
): Promise<void> {
  await client.send(FEEDBACK_PATH, {
    method: 'POST',
    body,
    headers: { 'User-Agent': userAgent },
  });
}

async function readFeedbackByBody(body: string): Promise<RecordModel[]> {
  const { expression, params } = compileFilter(FEEDBACK.body.eq(body));
  return server.superuser
    .collection(FEEDBACK[META].name)
    .getFullList({ filter: server.superuser.filter(expression, params) });
}

function moveCreated(id: string, createdAtMs: number): void {
  const db = new DatabaseSync(join(dataDir, 'data.db'), { timeout: 5_000 });
  try {
    db.prepare('UPDATE feedback SET created = ? WHERE id = ?').run(
      new Date(createdAtMs).toISOString().replace('T', ' '),
      id,
    );
  } finally {
    db.close();
  }
}

beforeAll(async () => {
  dataDir = await createTempDir('feedback');
  server = await startPocketBase({ dataDir });
  await excludeLoopbackFromRateLimits(server.superuser);
});

afterAll(async () => {
  await server.stop();
  await removeTempDir(dataDir);
});

describe('POST /api/dazbeat/feedback', () => {
  it('saves a guest feedback without an account and with the User-Agent header', async () => {
    const body = '게스트 의견입니다';

    await sendFeedback(createClient(server.url), {
      kind: 'bug',
      body,
      appVersion: '0.1.0-beta.1',
      renderer: 'canvas',
    });

    const rows = await readFeedbackByBody(body);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'bug',
      body,
      appVersion: '0.1.0-beta.1',
      renderer: 'canvas',
      userAgent: USER_AGENT,
      user: '',
    });
  });

  it('links a signed-in player to the feedback', async () => {
    const player = await createUser(server, 'feedback-player@example.com');
    const body = '회원 의견입니다';

    await sendFeedback(player.client, {
      kind: 'improvement',
      body,
      appVersion: '0.1.0-beta.1',
      renderer: 'webgl',
    });

    const rows = await readFeedbackByBody(body);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'improvement',
      renderer: 'webgl',
      user: player.id,
    });
  });

  it('keeps the first 512 characters of a longer User-Agent', async () => {
    const body = '긴 User-Agent 의견';
    const userAgent = `${'a'.repeat(512)}overflow`;

    await sendFeedback(
      createClient(server.url),
      {
        kind: 'other',
        body,
        appVersion: '0.1.0-beta.1',
        renderer: 'webgl',
      },
      userAgent,
    );

    const rows = await readFeedbackByBody(body);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userAgent: 'a'.repeat(512) });
  });

  it.each([
    ['a body with surrounding whitespace', {}],
    ['a 1000 character body', { body: '가'.repeat(1000) }],
    ['a 1000 code point body of emoji', { body: '🌟'.repeat(1000) }],
    [
      'a 40 character version',
      {
        body: '긴 버전',
        appVersion: 'v'.repeat(40),
      },
    ],
  ])('saves %s as sent', async (_case, change) => {
    const request = {
      ...VALID_REQUEST,
      ...change,
    };

    await sendFeedback(createClient(server.url), request);

    expect(await server.superuser.collection(FEEDBACK[META].name).getFullList()).toContainEqual(
      expect.objectContaining(request),
    );
  });

  it.each([
    ['a missing kind', { kind: undefined }, 'feedback_request_invalid'],
    ['an empty version', { appVersion: '' }, 'feedback_request_invalid'],
    ['a 41 character version', { appVersion: 'v'.repeat(41) }, 'feedback_request_invalid'],
    ['a non-string version', { appVersion: 1 }, 'feedback_request_invalid'],
    ['an empty body', { body: '' }, 'feedback_body_invalid'],
    ['a non-string body', { body: 42 }, 'feedback_body_invalid'],
  ])('rejects %s', async (_case, change, code) => {
    await expect(
      sendFeedback(createClient(server.url), {
        ...VALID_REQUEST,
        ...change,
      }),
    ).rejects.toMatchObject({
      status: 400,
      response: { code },
    });
  });

  it.each([
    [
      'an unknown kind',
      {
        kind: 'praise',
        body: '종류 오류',
        appVersion: '1',
        renderer: 'webgl',
      },
      'feedback_request_invalid',
    ],
    [
      'an unknown renderer',
      {
        kind: 'bug',
        body: '렌더러 오류',
        appVersion: '1',
        renderer: 'webgpu',
      },
      'feedback_request_invalid',
    ],
    [
      'a blank body',
      {
        kind: 'bug',
        body: '   ',
        appVersion: '1',
        renderer: 'webgl',
      },
      'feedback_body_invalid',
    ],
    [
      'a body over 1000 characters',
      {
        kind: 'bug',
        body: '가'.repeat(1001),
        appVersion: '1',
        renderer: 'webgl',
      },
      'feedback_body_invalid',
    ],
  ])('rejects %s and saves nothing', async (_case, request, code) => {
    await expect(sendFeedback(createClient(server.url), request)).rejects.toMatchObject({
      status: 400,
      response: {
        status: 400,
        code,
        message: expect.any(String) as unknown,
      },
    });
    expect(await readFeedbackByBody(String(request.body))).toEqual([]);
  });
});

describe('dazbeatFeedbackRetention cron', () => {
  it('deletes only the feedback received 365 days or more ago', async () => {
    const bodies = ['보관 기간이 지난 의견', '보관 기간이 남은 의견'] as const;
    const createdAtMs = [
      Date.now() - 365 * DAY_MS - MINUTE_MS,
      Date.now() - 365 * DAY_MS + 10 * MINUTE_MS,
    ] as const;
    for (const index of [0, 1] as const) {
      await sendFeedback(createClient(server.url), {
        ...VALID_REQUEST,
        body: bodies[index],
      });
      const [row] = await readFeedbackByBody(bodies[index]);
      moveCreated(
        requireDefined(row, 'Feedback was not saved', bodies[index]).id,
        createdAtMs[index],
      );
    }

    await server.superuser.crons.run('dazbeatFeedbackRetention');

    await expect.poll(() => readFeedbackByBody(bodies[0])).toEqual([]);
    expect(await readFeedbackByBody(bodies[1])).toHaveLength(1);
  });
});
