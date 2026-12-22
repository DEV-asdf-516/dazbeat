import { META } from 'pb-query';
import { compileFilter } from 'pb-query/filter';
import type PocketBase from 'pocketbase';
import type { RecordModel } from 'pocketbase';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FEEDBACK } from '../../../src/pbSchema.js';
import { createClient, createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import { createUser, excludeLoopbackFromRateLimits } from './testData.js';

const FEEDBACK_PATH = '/api/dazbeat/feedback';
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
