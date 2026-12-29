import PocketBase from 'pocketbase';
import type { RecordModel } from 'pocketbase';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChartCache } from '../../src/backend/ChartCache.js';
import { preparePlay, submitPlay } from '../../src/backend/playSessions.js';
import type { AchievementCatalog } from '../../src/data/achievements.js';
import type { VerifiedPlay } from '../../src/data/playSession.js';
import type { PlaySubmission } from '../../src/data/playSubmission.js';
import type { ChartRef, Song } from '../../src/data/songs.js';
import { requireDefined } from '../../src/invariant.js';
import { msToSec } from '../../src/time.js';

const song: Song = {
  id: 'test-song',
  title: 'Test Song',
  category: 'original',
  youtubeVideoId: 'aaaaaaaaaaa',
  jacketUrl: 'http://pb.test/api/files/songs/s1/jacket.png',
  accentColor: 0xffffff,
  constellation: 'gemini',
  gameStartMs: 0,
  gameEndMs: 10000,
  charts: {
    4: {
      normal: {
        id: 'chart_normal',
        level: 1,
      },
    },
  },
};

const normalChart: ChartRef = {
  song,
  laneCount: 4,
  difficulty: 'normal',
  chartId: 'chart_normal',
  level: 1,
};

const REVISION = 'a'.repeat(64);

const CATALOG: AchievementCatalog = {
  definitions: ['FIRST_FINISH', 'FIRST_CLEAR', 'PLAY_3'].map((id) => ({
    id,
    set: 'rhythm',
    category: 'play',
    rule: {
      kind: 'plays',
      target: 1,
    },
    isRetired: false,
    names: {
      ko: id,
      ja: id,
      en: id,
    },
  })),
  albums: new Map(),
};

function base64Url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

// getCurrentUser 가 유효하다고 보도록 만료가 한 시간 뒤인 JWT 모양 토큰.
const TOKEN = `${base64Url({
  alg: 'HS256',
  typ: 'JWT',
})}.${base64Url({
  exp: Math.floor(msToSec(Date.now())) + 3600,
})}.signature`;

const USER_RECORD: RecordModel = {
  id: 'user1',
  collectionId: 'users_collection',
  collectionName: 'users',
  email: 'player@example.com',
  name: 'Player',
  nickname: 'Star',
  featuredAchievement: '',
  avatar: 'avatar.png',
  verified: true,
  isEditor: false,
};

const submission: PlaySubmission = {
  inputOffsetMs: 12,
  events: [
    {
      lane: 0,
      kind: 'press',
      songTimeMs: 1000,
    },
    {
      lane: 0,
      kind: 'release',
      songTimeMs: 1100,
    },
  ],
};

const verifiedResponse = {
  score: 1000000,
  accuracy: 100,
  maxCombo: 1,
  newAchievements: [],
  counts: {
    perfect: 1,
    great: 0,
    good: 0,
    bad: 0,
    miss: 0,
  },
  review: {
    kind: 'approved',
    ranking: {
      rank: 1,
      isNewBest: true,
    },
  },
};

type FetchCall = [input: string, init?: RequestInit];

function stubFetch(response: (...args: FetchCall) => Promise<Response>) {
  const fetchMock = vi.fn<(...args: FetchCall) => Promise<Response>>(response);
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function respondWith(status: number, body: unknown) {
  return stubFetch(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
}

function getRequest(fetchMock: ReturnType<typeof stubFetch>, index = 0) {
  const [input, init] = requireDefined(fetchMock.mock.calls[index], 'missing request', index);
  const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
  return {
    url: new URL(input),
    method: init?.method,
    authorization: new Headers(init?.headers).get('Authorization'),
    body,
  };
}

function pendingUntilAbortFetch(_input: string, init?: RequestInit): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'));
    });
  });
}

function signedInClient(): PocketBase {
  const pb = new PocketBase('http://pb.test');
  pb.authStore.save(TOKEN, USER_RECORD);
  return pb;
}

async function submitSaved(): Promise<VerifiedPlay> {
  const result = await submitPlay(signedInClient(), CATALOG, 'session1', submission);
  if (result.kind !== 'saved') {
    throw new Error(`expected a saved play, got ${result.kind}`);
  }
  return result.play;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('submitPlay', () => {
  it('posts only the input offset and events to the session result path', async () => {
    const fetchMock = respondWith(200, verifiedResponse);

    const withExtraFields = {
      ...submission,
      score: 999,
      userId: 'other',
    };
    await submitPlay(signedInClient(), CATALOG, 'session1', withExtraFields);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const request = getRequest(fetchMock);
    expect(request.method).toBe('POST');
    expect(request.url.pathname).toBe('/api/dazbeat/play/session1/result');
    expect(request.authorization).toBe(TOKEN);
    expect(request.body).toEqual({
      inputOffsetMs: submission.inputOffsetMs,
      events: submission.events,
    });
  });

  it('resolves the verified result with its new achievements', async () => {
    respondWith(200, {
      ...verifiedResponse,
      newAchievements: ['FIRST_FINISH', 'FIRST_CLEAR'],
    });

    const { newAchievements, ...play } = await submitSaved();

    expect(play).toEqual({
      score: 1000000,
      accuracy: 100,
      maxCombo: 1,
      review: {
        kind: 'approved',
        ranking: {
          rank: 1,
          isNewBest: true,
        },
      },
    });
    expect(newAchievements.map(({ id }) => id)).toEqual(['FIRST_FINISH', 'FIRST_CLEAR']);
  });

  it('drops unknown achievement IDs with a warning and keeps the result', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    respondWith(200, {
      ...verifiedResponse,
      newAchievements: ['FIRST_FINISH', 'COMBO_100', 'PLAY_3'],
    });

    const play = await submitSaved();

    expect(play.newAchievements.map(({ id }) => id)).toEqual(['FIRST_FINISH', 'PLAY_3']);
    expect(play.score).toBe(1000000);
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'COMBO_100');
  });

  it('rejects a response without newAchievements', async () => {
    respondWith(200, {
      ...verifiedResponse,
      newAchievements: undefined,
    });

    await expect(submitSaved()).rejects.toThrow('newAchievements');
  });

  it('rejects when newAchievements is not a list of strings', async () => {
    respondWith(200, {
      ...verifiedResponse,
      newAchievements: [1],
    });

    await expect(submitPlay(signedInClient(), CATALOG, 'session1', submission)).rejects.toThrow();
  });

  it.each([
    [
      'an approved play without a visible ranking',
      {
        kind: 'approved',
        ranking: null,
      },
    ],
    ['a play held for review', { kind: 'pending' }],
  ])('resolves the review of %s', async (_case, review) => {
    respondWith(200, {
      ...verifiedResponse,
      review,
    });

    expect((await submitSaved()).review).toEqual(review);
  });

  it.each([
    ['a response from before reviews', { bestScore: 1000000 }],
    ['an unknown review kind', { review: { kind: 'rejected' } }],
  ])('rejects %s', async (_case, fields) => {
    // JSON 으로 보낼 때 undefined 필드는 빠진다.
    respondWith(200, {
      ...verifiedResponse,
      review: undefined,
      ...fields,
    });

    await expect(submitPlay(signedInClient(), CATALOG, 'session1', submission)).rejects.toThrow();
  });

  it('rejects when the response is not a verified result', async () => {
    respondWith(200, {
      ...verifiedResponse,
      score: 'high',
    });

    await expect(submitPlay(signedInClient(), CATALOG, 'session1', submission)).rejects.toThrow();
  });

  it.each([
    [404, 'session_not_found'],
    [422, 'too_short'],
    [400, 'invalid_events'],
    [409, 'chart_changed'],
  ])('resolves HTTP %i with the server error code %s as rejected', async (status, code) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    respondWith(status, {
      status,
      code,
      message: 'Rejected.',
    });

    await expect(submitPlay(signedInClient(), CATALOG, 'session1', submission)).resolves.toEqual({
      kind: 'rejected',
    });
    expect(warn.mock.calls).toEqual([
      [
        'Failed to submit ranked play',
        expect.objectContaining({
          name: 'PlaySessionError',
          status,
          code,
        }),
      ],
    ]);
  });

  it.each([
    [401, 'unauthorized'],
    [413, 'payload_too_large'],
    [429, 'rate_limited'],
    [500, 'http_500'],
    [503, 'http_503'],
  ])('resolves HTTP %i without a code as rejected with %s', async (status, code) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    respondWith(status, {
      status,
      message: 'Rejected.',
      data: {},
    });

    await expect(submitPlay(signedInClient(), CATALOG, 'session1', submission)).resolves.toEqual({
      kind: 'rejected',
    });
    expect(warn.mock.calls).toEqual([
      [
        'Failed to submit ranked play',
        expect.objectContaining({
          name: 'PlaySessionError',
          status,
          code,
        }),
      ],
    ]);
  });

  it('resolves a network failure as unknown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    stubFetch(() => Promise.reject(new TypeError('Failed to fetch')));

    await expect(submitPlay(signedInClient(), CATALOG, 'session1', submission)).resolves.toEqual({
      kind: 'unknown',
    });
    expect(warn.mock.calls).toEqual([
      [
        'Failed to submit ranked play',
        expect.objectContaining({
          name: 'PlaySessionError',
          status: 0,
          code: 'network',
        }),
      ],
    ]);
  });

  it('gives up as unknown after 15 seconds without a response and aborts the request', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchMock = stubFetch(pendingUntilAbortFetch);
    let isSettled = false;
    const result = submitPlay(signedInClient(), CATALOG, 'session1', submission).finally(() => {
      isSettled = true;
    });

    await vi.advanceTimersByTimeAsync(14_999);
    expect(isSettled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    await expect(result).resolves.toEqual({ kind: 'unknown' });
    const [, init] = requireDefined(fetchMock.mock.calls[0], 'missing request', 0);
    expect(init?.signal?.aborted).toBe(true);
  });

  it('keeps a response that arrives within 15 seconds without aborting the request', async () => {
    vi.useFakeTimers();
    const fetchMock = respondWith(200, verifiedResponse);

    const result = await submitPlay(signedInClient(), CATALOG, 'session1', submission);
    await vi.advanceTimersByTimeAsync(15_000);

    expect(result.kind).toBe('saved');
    const [, init] = requireDefined(fetchMock.mock.calls[0], 'missing request', 0);
    expect(init?.signal?.aborted).toBe(false);
  });
});

describe('preparePlay', () => {
  const chartPath = '/api/collections/charts/records/chart_normal';
  const sessionsPath = '/api/dazbeat/play';
  const revisionB = 'b'.repeat(64);

  function chartData(timeMs: number) {
    return {
      songId: 'test-song',
      difficulty: 'normal',
      laneCount: 4,
      offsetMs: 0,
      notes: [
        {
          type: 'tap',
          timeMs,
          lane: 0,
        },
      ],
    };
  }

  function json(status: number, body: unknown): Response {
    return new Response(JSON.stringify(body), { status });
  }

  const chartChanged = () =>
    json(409, {
      status: 409,
      code: 'chart_changed',
      message: 'Chart changed.',
    });

  function stubRoutes(routes: Record<string, (Response | Error)[]>) {
    return stubFetch((input) => {
      const reply = requireDefined(
        routes[new URL(input).pathname]?.shift(),
        'unexpected request',
        input,
      );
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
    });
  }

  function requests(fetchMock: ReturnType<typeof stubFetch>) {
    return fetchMock.mock.calls.map(([input, init]) => {
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      return {
        path: new URL(input).pathname,
        body,
      };
    });
  }

  function setUp(pb: PocketBase) {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    return {
      pb,
      charts: new ChartCache(pb),
    };
  }

  it('requests the chart only for the first of two plays and issues each with its revision', async () => {
    const fetchMock = stubRoutes({
      [chartPath]: [
        json(200, {
          data: chartData(1000),
          revision: REVISION,
          level: 1,
        }),
      ],
      [sessionsPath]: [json(200, { sessionId: 'session1' }), json(200, { sessionId: 'session2' })],
    });
    const { pb, charts } = setUp(signedInClient());

    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(1000),
      ranking: {
        kind: 'issued',
        sessionId: 'session1',
      },
    });
    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(1000),
      ranking: {
        kind: 'issued',
        sessionId: 'session2',
      },
    });
    const issueBody = {
      chartId: 'chart_normal',
      chartRevision: REVISION,
    };
    expect(requests(fetchMock)).toEqual([
      {
        path: chartPath,
        body: undefined,
      },
      {
        path: sessionsPath,
        body: issueBody,
      },
      {
        path: sessionsPath,
        body: issueBody,
      },
    ]);
  });

  it('posts the chart id and revision with the auth token and resolves the session id', async () => {
    const fetchMock = stubRoutes({
      [chartPath]: [
        json(200, {
          data: chartData(1000),
          revision: REVISION,
          level: 1,
        }),
      ],
      [sessionsPath]: [
        json(200, {
          sessionId: 'session1',
          expiresAt: '2026-10-09T00:00:00.000Z',
        }),
      ],
    });
    const { pb, charts } = setUp(signedInClient());

    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(1000),
      ranking: {
        kind: 'issued',
        sessionId: 'session1',
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const request = getRequest(fetchMock, 1);
    expect(request.method).toBe('POST');
    expect(request.url.pathname).toBe('/api/dazbeat/play');
    expect(request.authorization).toBe(TOKEN);
    expect(request.body).toEqual({
      chartId: 'chart_normal',
      chartRevision: REVISION,
    });
  });

  it('resolves a failed issue when the response has no string sessionId', async () => {
    stubRoutes({
      [chartPath]: [
        json(200, {
          data: chartData(1000),
          revision: REVISION,
          level: 1,
        }),
      ],
      [sessionsPath]: [json(200, { sessionId: 1 })],
    });
    const { pb, charts } = setUp(signedInClient());

    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(1000),
      ranking: {
        kind: 'issueFailed',
        chartRevision: REVISION,
      },
    });
  });

  it('issues a guest session when signed out', async () => {
    const fetchMock = stubRoutes({
      [chartPath]: [
        json(200, {
          data: chartData(1000),
          revision: REVISION,
          level: 1,
        }),
      ],
      [sessionsPath]: [json(200, { sessionId: 'guest1' })],
    });
    const { pb, charts } = setUp(new PocketBase('http://pb.test'));

    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(1000),
      ranking: {
        kind: 'guest',
        sessionId: 'guest1',
        chartRevision: REVISION,
      },
    });
    expect(requests(fetchMock).map((request) => request.path)).toEqual([chartPath, sessionsPath]);
    const request = getRequest(fetchMock, 1);
    expect(request.method).toBe('POST');
    expect(request.body).toEqual({
      chartId: 'chart_normal',
      chartRevision: REVISION,
    });
  });

  it('resolves a signed-out ranking when the guest session issue fails', async () => {
    stubRoutes({
      [chartPath]: [
        json(200, {
          data: chartData(1000),
          revision: REVISION,
          level: 1,
        }),
      ],
      [sessionsPath]: [json(200, { sessionId: 1 })],
    });
    const { pb, charts } = setUp(new PocketBase('http://pb.test'));

    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(1000),
      ranking: {
        kind: 'signedOut',
        chartRevision: REVISION,
      },
    });
  });

  it('reloads the chart once and reissues with the new revision after chart_changed', async () => {
    const fetchMock = stubRoutes({
      [chartPath]: [
        json(200, {
          data: chartData(1000),
          revision: REVISION,
          level: 1,
        }),
        json(200, {
          data: chartData(2000),
          revision: revisionB,
          level: 1,
        }),
      ],
      [sessionsPath]: [
        chartChanged(),
        json(200, { sessionId: 'session1' }),
        json(200, { sessionId: 'session2' }),
      ],
    });
    const { pb, charts } = setUp(signedInClient());

    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(2000),
      ranking: {
        kind: 'issued',
        sessionId: 'session1',
      },
    });
    await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
      chart: chartData(2000),
      ranking: {
        kind: 'issued',
        sessionId: 'session2',
      },
    });
    expect(requests(fetchMock)).toEqual([
      {
        path: chartPath,
        body: undefined,
      },
      {
        path: sessionsPath,
        body: {
          chartId: 'chart_normal',
          chartRevision: REVISION,
        },
      },
      {
        path: chartPath,
        body: undefined,
      },
      {
        path: sessionsPath,
        body: {
          chartId: 'chart_normal',
          chartRevision: revisionB,
        },
      },
      {
        path: sessionsPath,
        body: {
          chartId: 'chart_normal',
          chartRevision: revisionB,
        },
      },
    ]);
  });

  it.each([
    ['chart_changed again', chartChanged],
    [
      'rate limited',
      () =>
        json(429, {
          status: 429,
          code: 'session_rate_limited',
          message: 'Too many.',
        }),
    ],
    ['a network failure', () => new TypeError('Failed to fetch')],
  ])(
    'resolves the new chart with a failed issue when the reissue fails with %s',
    async (_, failure) => {
      const fetchMock = stubRoutes({
        [chartPath]: [
          json(200, {
            data: chartData(1000),
            revision: REVISION,
            level: 1,
          }),
          json(200, {
            data: chartData(2000),
            revision: revisionB,
            level: 1,
          }),
        ],
        [sessionsPath]: [chartChanged(), failure()],
      });
      const { pb, charts } = setUp(signedInClient());

      await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
        chart: chartData(2000),
        ranking: {
          kind: 'issueFailed',
          chartRevision: revisionB,
        },
      });
      expect(requests(fetchMock).map((request) => request.path)).toEqual([
        chartPath,
        sessionsPath,
        chartPath,
        sessionsPath,
      ]);
    },
  );

  it('rejects when the chart reload after chart_changed fails', async () => {
    const fetchMock = stubRoutes({
      [chartPath]: [
        json(200, {
          data: chartData(1000),
          revision: REVISION,
          level: 1,
        }),
        json(500, {
          status: 500,
          message: 'Failed.',
          data: {},
        }),
      ],
      [sessionsPath]: [chartChanged()],
    });
    const { pb, charts } = setUp(signedInClient());

    await expect(preparePlay(pb, charts, normalChart)).rejects.toThrow();
    expect(requests(fetchMock).map((request) => request.path)).toEqual([
      chartPath,
      sessionsPath,
      chartPath,
    ]);
  });

  it.each([
    [
      'rate limited',
      () =>
        json(429, {
          status: 429,
          code: 'session_rate_limited',
          message: 'Too many.',
        }),
    ],
    ['a network failure', () => new TypeError('Failed to fetch')],
  ])(
    'resolves the first chart with a failed issue and no reload when issuing fails with %s',
    async (_, failure) => {
      const fetchMock = stubRoutes({
        [chartPath]: [
          json(200, {
            data: chartData(1000),
            revision: REVISION,
            level: 1,
          }),
        ],
        [sessionsPath]: [failure()],
      });
      const { pb, charts } = setUp(signedInClient());

      await expect(preparePlay(pb, charts, normalChart)).resolves.toEqual({
        chart: chartData(1000),
        ranking: {
          kind: 'issueFailed',
          chartRevision: REVISION,
        },
      });
      expect(requests(fetchMock).map((request) => request.path)).toEqual([chartPath, sessionsPath]);
    },
  );
});
