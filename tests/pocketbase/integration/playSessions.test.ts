import { and, META } from 'pb-query';
import { compileFilter } from 'pb-query/filter';
import type PocketBase from 'pocketbase';
import type { RecordModel } from 'pocketbase';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SESSION_GRACE_MS } from '../../../pocketbase/lib/session/service/issue.js';
import type { PlayReview } from '../../../src/data/ranking.js';
import { PLAY_RESULTS, PLAY_SESSIONS, SCORES } from '../../../src/pbSchema.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { getPlayDurationMs } from '../../../src/rhythm/playTiming.js';
import type { Chart, Difficulty, InputEvent, LaneCount } from '../../../src/rhythm/types.js';
import { simulateClientPlay } from '../../rhythm/playSimulation.js';
import { createClient, createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import { createChart, createSong, createUser, excludeLoopbackFromRateLimits } from './testData.js';
import type { TestUser } from './testData.js';
import { requireDefined } from '../../../src/invariant.js';

const SONG_KEY = 'ranked';
const MUTABLE_SONG_KEY = 'mutable';
const UNPUBLISHED_SONG_KEY = 'unpublished';
const WITHDRAWN_SONG_KEY = 'withdrawn';
const SHORTENED_SONG_KEY = 'shortened';
const REASSIGNED_SONG_KEY = 'reassigned';
const RANKING_SONG_KEY = 'ranking';
const GAME_END_MS = 5_000;
// Longer than the minimum elapsed time (0.9 × play duration) of a 5 s song.
const ELAPSED_PLAY_MS = 10_000;
const FRAME_INTERVAL_MS = 17;
const FRAME_TIMES_MS = Array.from(
  { length: Math.ceil((GAME_END_MS + 1_000) / FRAME_INTERVAL_MS) },
  (_, index) => index * FRAME_INTERVAL_MS,
);

// The granted achievements are checked in achievements.test.ts; here only their presence is.
const ANY_ACHIEVEMENTS: unknown = expect.any(Array);
// Shared charts collect other tests' plays, so only the approval is checked there.
const APPROVED_REVIEW: unknown = expect.objectContaining({ kind: 'approved' });

interface SessionResponse {
  sessionId: string;
  expiresAt: string;
}

interface ResultResponse {
  score: number;
  accuracy: number;
  maxCombo: number;
  counts: Record<string, number>;
  newAchievements: string[];
  review: PlayReview;
}

interface PlayBody {
  inputOffsetMs: unknown;
  events: unknown;
  [field: string]: unknown;
}

function chartOf(
  songKey: string,
  difficulty: Difficulty,
  notes: Chart['notes'],
  laneCount: LaneCount = 4,
): Chart {
  return {
    songId: songKey,
    difficulty,
    laneCount,
    offsetMs: 0,
    notes,
  };
}

const tapChart = chartOf(SONG_KEY, 'easy', [
  {
    type: 'tap',
    timeMs: 1_000,
    lane: 0,
  },
  {
    type: 'tap',
    timeMs: 1_500,
    lane: 1,
  },
  {
    type: 'tap',
    timeMs: 2_000,
    lane: 2,
  },
  {
    type: 'tap',
    timeMs: 2_500,
    lane: 3,
  },
]);
const holdChart = chartOf(SONG_KEY, 'normal', [
  {
    type: 'hold',
    timeMs: 1_000,
    endTimeMs: 2_000,
    lane: 0,
  },
  {
    type: 'hold',
    timeMs: 2_500,
    endTimeMs: 3_500,
    lane: 2,
  },
]);
const mixedChart = chartOf(SONG_KEY, 'hard', [
  {
    type: 'tap',
    timeMs: 1_000,
    lane: 0,
  },
  {
    type: 'hold',
    timeMs: 2_000,
    endTimeMs: 3_000,
    lane: 1,
  },
  {
    type: 'tap',
    timeMs: 2_500,
    lane: 3,
  },
  {
    type: 'tap',
    timeMs: 3_500,
    lane: 0,
  },
]);
// Twenty misses empty the HP, so a play without inputs fails.
const failingChart = chartOf(
  SONG_KEY,
  'expert',
  Array.from({ length: 25 }, (_, index) => ({
    type: 'tap' as const,
    timeMs: 1_000 + index * 100,
    lane: 0 as const,
  })),
);
// Taps from the end of tapChart's hold, so inputs for tapChart hit at most one and the misses empty the HP.
const lateFailingNotes: Chart['notes'] = Array.from({ length: 25 }, (_, index) => ({
  type: 'tap' as const,
  timeMs: 3_000 + index * 60,
  lane: 0 as const,
}));
// Each test that saves a chart gets its own record so no test depends on another's edit.
const snapshotPassingChart = chartOf(MUTABLE_SONG_KEY, 'easy', tapChart.notes);
const snapshotFailingChart = chartOf(MUTABLE_SONG_KEY, 'normal', lateFailingNotes);
const staleIssueChart = chartOf(MUTABLE_SONG_KEY, 'hard', tapChart.notes);
const unpublishedChart = chartOf(UNPUBLISHED_SONG_KEY, 'easy', tapChart.notes);
// 플레이 중 비공개로 바꾸는 곡이라 다른 테스트와 나눠 둔다.
const withdrawnChart = chartOf(WITHDRAWN_SONG_KEY, 'easy', tapChart.notes);
// 플레이 중 곡이 짧아지면 마지막 노트가 새 gameEndMs 를 넘는다.
const shortenedChart = chartOf(SHORTENED_SONG_KEY, 'easy', [
  ...tapChart.notes,
  {
    type: 'tap',
    timeMs: 3_000,
    lane: 0,
  },
]);
const reassignedChart = chartOf(REASSIGNED_SONG_KEY, 'easy', tapChart.notes);
// 순위를 확인하는 테스트만 플레이하는 채보다.
const rankingChart = chartOf(RANKING_SONG_KEY, 'easy', tapChart.notes);

// One tap per lane, the last lane included, on the same song and difficulty as tapChart.
const wideLaneCharts = ([5, 6] as const).map((laneCount) =>
  chartOf(
    SONG_KEY,
    'easy',
    Array.from({ length: laneCount }, (_, lane) => ({
      type: 'tap' as const,
      timeMs: 1_000 + lane * 500,
      lane,
    })),
    laneCount,
  ),
);

function perfectTapInputs(chart: Chart): InputEvent[] {
  return chart.notes.flatMap((note) => [
    {
      lane: note.lane,
      kind: 'press',
      songTimeMs: note.timeMs,
    },
    {
      lane: note.lane,
      kind: 'release',
      songTimeMs: note.timeMs + 50,
    },
  ]);
}

const tapPerfectInputs = perfectTapInputs(tapChart);

let dataDir: string;
let server: PocketBaseServer;
let editor: TestUser;
let userCount = 0;
const chartRecords = new Map<Chart, RecordModel>();

async function newPlayer(): Promise<TestUser> {
  userCount += 1;
  return createUser(server, `player${userCount}@example.com`);
}

function recordOf(chart: Chart): RecordModel {
  return requireDefined(
    chartRecords.get(chart),
    'Chart was not created',
    `${chart.songId}/${chart.difficulty}`,
  );
}

function issueSession(client: PocketBase, body: unknown): Promise<SessionResponse> {
  return client.send<SessionResponse>('/api/dazbeat/play', {
    method: 'POST',
    body,
  });
}

function revisionOf(record: RecordModel): string {
  const revision: unknown = record['revision'];
  if (typeof revision !== 'string') {
    throw new Error(`Chart ${record.id} has no revision`);
  }
  return revision;
}

function sessionBodyOf(record: RecordModel): { chartId: string; chartRevision: string } {
  return {
    chartId: record.id,
    chartRevision: revisionOf(record),
  };
}

function submitResult(
  client: PocketBase,
  sessionId: string,
  body: PlayBody,
): Promise<ResultResponse> {
  return client.send<ResultResponse>(`/api/dazbeat/play/${sessionId}/result`, {
    method: 'POST',
    body,
  });
}

/** Moves issuedAt into the past so a submission is not rejected as too short without waiting. */
async function backdateSession(sessionId: string): Promise<void> {
  await server.superuser
    .collection('play_sessions')
    .update(sessionId, { issuedAt: new Date(Date.now() - ELAPSED_PLAY_MS).toISOString() });
}

async function startRankedPlay(player: TestUser, chart: Chart): Promise<string> {
  const { sessionId } = await issueSession(player.client, sessionBodyOf(recordOf(chart)));
  await backdateSession(sessionId);
  return sessionId;
}

function findScores(userId: string, chart: Chart): Promise<RecordModel[]> {
  const filter = compileFilter(and(SCORES.user.eq(userId), SCORES.chart.eq(recordOf(chart).id)));
  return server.superuser.collection(SCORES[META].name).getFullList({
    filter: server.superuser.filter(filter.expression, filter.params),
  });
}

function expectRejection(request: Promise<unknown>, status: number, code: string): Promise<void> {
  return expect(request).rejects.toMatchObject({
    status,
    response: {
      status,
      code,
    },
  });
}

function sessionExists(sessionId: string): Promise<boolean> {
  return server.superuser
    .collection('play_sessions')
    .getOne(sessionId)
    .then(
      () => true,
      (error: unknown) => {
        expect(error).toMatchObject({ status: 404 });
        return false;
      },
    );
}

async function expectServerMatchesClient(
  chart: Chart,
  inputs: readonly InputEvent[],
): Promise<void> {
  const player = await newPlayer();
  const play = simulateClientPlay(chart, inputs, FRAME_TIMES_MS);
  const { outcome, ...expected } = play.result;
  expect(outcome).toBe('finished');

  const sessionId = await startRankedPlay(player, chart);
  const response = await submitResult(player.client, sessionId, {
    inputOffsetMs: 0,
    events: play.inputs,
  });

  expect(response).toEqual({
    ...expected,
    newAchievements: ANY_ACHIEVEMENTS,
    review: APPROVED_REVIEW,
  });
  const [stored, ...others] = await findScores(player.id, chart);
  expect(others).toEqual([]);
  expect(stored).toMatchObject({
    ...expected,
    chartRevision: revisionOf(recordOf(chart)),
  });
}

beforeAll(async () => {
  dataDir = await createTempDir('play-sessions');
  server = await startPocketBase({ dataDir });
  await excludeLoopbackFromRateLimits(server.superuser);
  editor = await createUser(server, 'editor@example.com', true);
  const song = await createSong(server.superuser, SONG_KEY, GAME_END_MS);
  const mutableSong = await createSong(server.superuser, MUTABLE_SONG_KEY, GAME_END_MS);
  for (const chart of [tapChart, holdChart, mixedChart, failingChart, ...wideLaneCharts]) {
    chartRecords.set(
      chart,
      await createChart(editor.client, song.id, chart.difficulty, chart, chart.laneCount),
    );
  }
  for (const chart of [snapshotPassingChart, snapshotFailingChart, staleIssueChart]) {
    chartRecords.set(
      chart,
      await createChart(editor.client, mutableSong.id, chart.difficulty, chart),
    );
  }
  const unpublishedSong = await createSong(server.superuser, UNPUBLISHED_SONG_KEY, GAME_END_MS, {
    isPublished: false,
  });
  chartRecords.set(
    unpublishedChart,
    await createChart(
      editor.client,
      unpublishedSong.id,
      unpublishedChart.difficulty,
      unpublishedChart,
    ),
  );
  const withdrawnSong = await createSong(server.superuser, WITHDRAWN_SONG_KEY, GAME_END_MS);
  chartRecords.set(
    withdrawnChart,
    await createChart(editor.client, withdrawnSong.id, withdrawnChart.difficulty, withdrawnChart),
  );
  for (const chart of [shortenedChart, reassignedChart, rankingChart]) {
    const chartSong = await createSong(server.superuser, chart.songId, GAME_END_MS);
    chartRecords.set(
      chart,
      await createChart(editor.client, chartSong.id, chart.difficulty, chart),
    );
  }
});

afterAll(async () => {
  await server.stop();
  await removeTempDir(dataDir);
});

describe('POST /api/dazbeat/play', () => {
  it('issues a session bound to the current chart revision', async () => {
    const player = await newPlayer();
    const record = recordOf(tapChart);
    const beforeMs = Date.now();
    const response = await issueSession(player.client, sessionBodyOf(record));

    const session = await server.superuser.collection('play_sessions').getOne(response.sessionId);
    expect(session).toMatchObject({
      user: player.id,
      chart: record.id,
      chartRevision: revisionOf(record),
      chartData: tapChart,
    });
    // testData 의 곡은 gameStartMs 0 으로 만든다.
    const validForMs = getPlayDurationMs(0, GAME_END_MS) + SESSION_GRACE_MS;
    const expiresAtMs = Date.parse(response.expiresAt);
    expect(expiresAtMs).toBeGreaterThanOrEqual(beforeMs + validForMs);
    expect(expiresAtMs).toBeLessThanOrEqual(Date.now() + validForMs);
  });

  it('replaces the previous session of the same user', async () => {
    const player = await newPlayer();
    const first = await issueSession(player.client, sessionBodyOf(recordOf(tapChart)));
    const second = await issueSession(player.client, sessionBodyOf(recordOf(holdChart)));

    expect(await sessionExists(first.sessionId)).toBe(false);
    const filter = compileFilter(PLAY_SESSIONS.user.eq(player.id));
    const sessions = await server.superuser.collection(PLAY_SESSIONS[META].name).getFullList({
      filter: server.superuser.filter(filter.expression, filter.params),
    });
    expect(sessions.map((session) => session.id)).toEqual([second.sessionId]);
    await expectRejection(
      submitResult(player.client, first.sessionId, {
        inputOffsetMs: 0,
        events: [],
      }),
      404,
      'session_not_found',
    );
  });

  it('rejects a malformed body, a missing chart and a stale revision', async () => {
    const player = await newPlayer();
    const record = recordOf(tapChart);
    await expectRejection(
      issueSession(player.client, {
        chartId: 1,
        chartRevision: revisionOf(record),
      }),
      400,
      'invalid_request',
    );
    await expectRejection(
      issueSession(player.client, {
        chartId: 'missingchart123',
        chartRevision: 'x',
      }),
      404,
      'chart_not_found',
    );
    await expectRejection(
      issueSession(player.client, {
        chartId: record.id,
        chartRevision: 'stale',
      }),
      409,
      'chart_changed',
    );
  });

  it('rejects a chart of an unpublished song as missing for players and editors', async () => {
    const body = sessionBodyOf(recordOf(unpublishedChart));
    for (const client of [(await newPlayer()).client, editor.client]) {
      await expectRejection(issueSession(client, body), 404, 'chart_not_found');
    }
  });

  it('issues a guest session without a user to a signed-out client and another collection', async () => {
    const record = recordOf(tapChart);
    for (const client of [createClient(server.url), server.superuser]) {
      const beforeMs = Date.now();
      const response = await issueSession(client, sessionBodyOf(record));

      expect(Object.keys(response).sort()).toEqual(['expiresAt', 'sessionId']);
      const session = await server.superuser.collection('play_sessions').getOne(response.sessionId);
      expect(session).toMatchObject({
        user: '',
        chart: record.id,
        chartRevision: revisionOf(record),
      });
      const validForMs = getPlayDurationMs(0, GAME_END_MS) + SESSION_GRACE_MS;
      const expiresAtMs = Date.parse(response.expiresAt);
      expect(expiresAtMs).toBeGreaterThanOrEqual(beforeMs + validForMs);
      expect(expiresAtMs).toBeLessThanOrEqual(Date.now() + validForMs);
    }
  });

  it('keeps several guest sessions of the same client', async () => {
    const guest = createClient(server.url);
    const first = await issueSession(guest, sessionBodyOf(recordOf(tapChart)));
    const second = await issueSession(guest, sessionBodyOf(recordOf(holdChart)));

    expect(await sessionExists(first.sessionId)).toBe(true);
    expect(await sessionExists(second.sessionId)).toBe(true);
  });

  it('deletes only expired guest sessions when it issues a guest session', async () => {
    const guest = createClient(server.url);
    const body = sessionBodyOf(recordOf(tapChart));
    const expiredGuest = await issueSession(guest, body);
    const activeGuest = await issueSession(guest, body);
    const player = await newPlayer();
    const expiredUser = await issueSession(player.client, body);
    const expiredAt = new Date(Date.now() - 1_000).toISOString();
    for (const { sessionId } of [expiredGuest, expiredUser]) {
      await server.superuser
        .collection('play_sessions')
        .update(sessionId, { expiresAt: expiredAt });
    }

    await issueSession(guest, body);

    expect(await sessionExists(expiredGuest.sessionId)).toBe(false);
    expect(await sessionExists(activeGuest.sessionId)).toBe(true);
    expect(await sessionExists(expiredUser.sessionId)).toBe(true);
  });
});

describe('POST /api/dazbeat/play/{sessionId}/result', () => {
  it('matches the client result for a TAP chart', async () => {
    await expectServerMatchesClient(tapChart, tapPerfectInputs);
  });

  it.each(wideLaneCharts)(
    'matches the client result for a $laneCount-lane chart',
    async (chart) => {
      await expectServerMatchesClient(chart, perfectTapInputs(chart));
    },
  );

  it.each(wideLaneCharts)(
    'rejects an event outside the lanes of a $laneCount-lane chart with invalid_events',
    async (chart) => {
      const player = await newPlayer();
      const sessionId = await startRankedPlay(player, chart);
      await expectRejection(
        submitResult(player.client, sessionId, {
          inputOffsetMs: 0,
          events: [
            {
              lane: chart.laneCount,
              kind: 'press',
              songTimeMs: 1_000,
            },
          ],
        }),
        400,
        'invalid_events',
      );
      expect(await findScores(player.id, chart)).toEqual([]);
    },
  );

  it('matches the client result for a HOLD chart', async () => {
    await expectServerMatchesClient(holdChart, [
      {
        lane: 0,
        kind: 'press',
        songTimeMs: 1_010,
      },
      {
        lane: 0,
        kind: 'release',
        songTimeMs: 1_900,
      },
      {
        lane: 2,
        kind: 'press',
        songTimeMs: 2_480,
      },
      {
        lane: 2,
        kind: 'release',
        songTimeMs: 3_600,
      },
    ]);
  });

  it('matches the client result for a mixed chart', async () => {
    await expectServerMatchesClient(mixedChart, [
      {
        lane: 0,
        kind: 'press',
        songTimeMs: 1_060,
      },
      {
        lane: 0,
        kind: 'release',
        songTimeMs: 1_100,
      },
      {
        lane: 1,
        kind: 'press',
        songTimeMs: 2_000,
      },
      {
        lane: 3,
        kind: 'press',
        songTimeMs: 2_520,
      },
      {
        lane: 3,
        kind: 'release',
        songTimeMs: 2_560,
      },
      {
        lane: 1,
        kind: 'release',
        songTimeMs: 2_700,
      },
      {
        lane: 0,
        kind: 'press',
        songTimeMs: 3_500,
      },
      {
        lane: 0,
        kind: 'release',
        songTimeMs: 3_550,
      },
    ]);
  });

  it('matches the client result on judgment window boundaries', async () => {
    const { perfectMs, badMs } = JUDGMENT_WINDOWS;
    await expectServerMatchesClient(tapChart, [
      {
        lane: 0,
        kind: 'press',
        songTimeMs: 1_000 + badMs,
      },
      {
        lane: 1,
        kind: 'press',
        songTimeMs: 1_500 - badMs,
      },
      {
        lane: 2,
        kind: 'press',
        songTimeMs: 2_000 + badMs + 1,
      },
      {
        lane: 3,
        kind: 'press',
        songTimeMs: 2_500 + perfectMs,
      },
    ]);
  });

  it('accepts a release without a press, consecutive presses and a press while holding', async () => {
    await expectServerMatchesClient(mixedChart, [
      {
        lane: 0,
        kind: 'release',
        songTimeMs: 500,
      },
      {
        lane: 0,
        kind: 'press',
        songTimeMs: 1_000,
      },
      {
        lane: 0,
        kind: 'press',
        songTimeMs: 1_010,
      },
      {
        lane: 1,
        kind: 'press',
        songTimeMs: 2_000,
      },
      {
        lane: 1,
        kind: 'press',
        songTimeMs: 2_100,
      },
      {
        lane: 1,
        kind: 'release',
        songTimeMs: 3_000,
      },
    ]);
  });

  it('ignores forged result fields and user ids in the body', async () => {
    const player = await newPlayer();
    const other = await newPlayer();
    const play = simulateClientPlay(tapChart, [tapPerfectInputs[0]!], FRAME_TIMES_MS);
    const sessionId = await startRankedPlay(player, tapChart);

    const response = await submitResult(player.client, sessionId, {
      inputOffsetMs: 0,
      events: play.inputs,
      score: 1_000_000,
      accuracy: 100,
      maxCombo: 4,
      counts: {
        perfect: 4,
        great: 0,
        good: 0,
        bad: 0,
        miss: 0,
      },
      user: other.id,
    });

    expect(response.score).toBe(play.result.score);
    expect(response.counts).toEqual(play.result.counts);
    expect(await findScores(other.id, tapChart)).toEqual([]);
    const [stored] = await findScores(player.id, tapChart);
    expect(stored).toMatchObject({
      score: play.result.score,
    });
  });

  it.each<[string, PlayBody]>([
    [
      'a corrupted event',
      {
        inputOffsetMs: 0,
        events: [
          {
            lane: 7,
            kind: 'press',
            songTimeMs: 1_000,
          },
        ],
      },
    ],
    [
      'events going back in time',
      {
        inputOffsetMs: 0,
        events: [
          {
            lane: 0,
            kind: 'press',
            songTimeMs: 1_000,
          },
          {
            lane: 0,
            kind: 'release',
            songTimeMs: 999,
          },
        ],
      },
    ],
    [
      'an input offset out of range',
      {
        inputOffsetMs: 301,
        events: [],
      },
    ],
    [
      'an event after the allowed range',
      {
        inputOffsetMs: 0,
        events: [
          {
            lane: 0,
            kind: 'press',
            songTimeMs: 60_000,
          },
        ],
      },
    ],
    [
      'too many events',
      {
        inputOffsetMs: 0,
        events: Array.from({ length: 1_000 }, () => ({
          lane: 0,
          kind: 'press',
          songTimeMs: 1_000,
        })),
      },
    ],
  ])('rejects %s with 400 and stores nothing', async (_case, body) => {
    const player = await newPlayer();
    const sessionId = await startRankedPlay(player, tapChart);
    await expectRejection(submitResult(player.client, sessionId, body), 400, 'invalid_events');
    expect(await sessionExists(sessionId)).toBe(false);
    expect(await findScores(player.id, tapChart)).toEqual([]);
  });

  it('rejects a submission sooner than the play could finish and consumes the session', async () => {
    const player = await newPlayer();
    const { sessionId } = await issueSession(player.client, sessionBodyOf(recordOf(tapChart)));
    const body = {
      inputOffsetMs: 0,
      events: tapPerfectInputs,
    };

    await expectRejection(submitResult(player.client, sessionId, body), 422, 'too_short');
    expect(await sessionExists(sessionId)).toBe(false);
    await expectRejection(submitResult(player.client, sessionId, body), 404, 'session_not_found');
    expect(await findScores(player.id, tapChart)).toEqual([]);
  });

  it('accepts a session only once', async () => {
    const player = await newPlayer();
    const sessionId = await startRankedPlay(player, tapChart);
    const body = {
      inputOffsetMs: 0,
      events: tapPerfectInputs,
    };

    await submitResult(player.client, sessionId, body);
    await expectRejection(submitResult(player.client, sessionId, body), 404, 'session_not_found');
  });

  it('accepts exactly one of parallel submissions of the same session', async () => {
    const player = await newPlayer();
    const sessionId = await startRankedPlay(player, tapChart);
    const body = {
      inputOffsetMs: 0,
      events: tapPerfectInputs,
    };

    const outcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () => submitResult(player.client, sessionId, body)),
    );

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') {
        expect(outcome.reason).toMatchObject({
          status: 404,
          response: { code: 'session_not_found' },
        });
      }
    }
    expect(await findScores(player.id, tapChart)).toHaveLength(1);
  });

  it("hides another user's session and keeps it for its owner", async () => {
    const owner = await newPlayer();
    const intruder = await newPlayer();
    const sessionId = await startRankedPlay(owner, tapChart);
    const body = {
      inputOffsetMs: 0,
      events: tapPerfectInputs,
    };

    await expectRejection(submitResult(intruder.client, sessionId, body), 404, 'session_not_found');
    expect(await sessionExists(sessionId)).toBe(true);
    await submitResult(owner.client, sessionId, body);
    expect(await findScores(intruder.id, tapChart)).toEqual([]);
    expect(await findScores(owner.id, tapChart)).toHaveLength(1);
  });

  it('records a guest session for the signed-in user who submits it once', async () => {
    const player = await newPlayer();
    const { sessionId } = await issueSession(
      createClient(server.url),
      sessionBodyOf(recordOf(tapChart)),
    );
    await backdateSession(sessionId);
    const body = {
      inputOffsetMs: 0,
      events: tapPerfectInputs,
    };

    await submitResult(player.client, sessionId, body);

    expect(await sessionExists(sessionId)).toBe(false);
    expect(await findScores(player.id, tapChart)).toHaveLength(1);
    await expectRejection(submitResult(player.client, sessionId, body), 404, 'session_not_found');
  });

  it('rejects a guest session submitted right after it was issued', async () => {
    const player = await newPlayer();
    const { sessionId } = await issueSession(
      createClient(server.url),
      sessionBodyOf(recordOf(tapChart)),
    );

    await expectRejection(
      submitResult(player.client, sessionId, {
        inputOffsetMs: 0,
        events: tapPerfectInputs,
      }),
      422,
      'too_short',
    );
    expect(await findScores(player.id, tapChart)).toEqual([]);
  });

  it('verifies a play on the issued chart after the chart changed and records it on the issued revision', async () => {
    const player = await newPlayer();
    const record = recordOf(snapshotPassingChart);
    const changedChart = {
      ...snapshotPassingChart,
      notes: lateFailingNotes,
    };
    const play = simulateClientPlay(snapshotPassingChart, tapPerfectInputs, FRAME_TIMES_MS);
    const { outcome, ...expected } = play.result;
    expect(outcome).toBe('finished');
    expect(simulateClientPlay(changedChart, tapPerfectInputs, FRAME_TIMES_MS).result.outcome).toBe(
      'failed',
    );

    const sessionId = await startRankedPlay(player, snapshotPassingChart);
    await editor.client.collection('charts').update(record.id, {
      data: changedChart,
      baseRevision: String(record['revision']),
    });
    const response = await submitResult(player.client, sessionId, {
      inputOffsetMs: 0,
      events: play.inputs,
    });

    expect(response).toEqual({
      ...expected,
      newAchievements: ANY_ACHIEVEMENTS,
      review: {
        kind: 'approved',
        ranking: null,
      },
    });
    expect(await sessionExists(sessionId)).toBe(false);
    const [stored, ...others] = await findScores(player.id, snapshotPassingChart);
    expect(others).toEqual([]);
    expect(stored).toMatchObject({
      ...expected,
      chartRevision: revisionOf(record),
    });
  });

  it('stores a play whose song was unpublished after the session was issued', async () => {
    const player = await newPlayer();
    const play = simulateClientPlay(withdrawnChart, tapPerfectInputs, FRAME_TIMES_MS);
    const { outcome, ...expected } = play.result;
    expect(outcome).toBe('finished');

    const sessionId = await startRankedPlay(player, withdrawnChart);
    await server.superuser
      .collection('songs')
      .update(String(recordOf(withdrawnChart)['song']), { isPublished: false });
    const response = await submitResult(player.client, sessionId, {
      inputOffsetMs: 0,
      events: play.inputs,
    });

    expect(response).toEqual({
      ...expected,
      newAchievements: ANY_ACHIEVEMENTS,
      review: {
        kind: 'approved',
        ranking: null,
      },
    });
    const [stored, ...others] = await findScores(player.id, withdrawnChart);
    expect(others).toEqual([]);
    expect(stored).toMatchObject({
      ...expected,
      chartRevision: revisionOf(recordOf(withdrawnChart)),
    });
  });

  it('verifies a play on the issued song timing after the song was shortened', async () => {
    const player = await newPlayer();
    const record = recordOf(shortenedChart);
    const play = simulateClientPlay(
      shortenedChart,
      perfectTapInputs(shortenedChart),
      FRAME_TIMES_MS,
    );
    const { outcome, ...expected } = play.result;
    expect(outcome).toBe('finished');

    const sessionId = await startRankedPlay(player, shortenedChart);
    await server.superuser.collection('songs').update(String(record['song']), { gameEndMs: 2_500 });
    const response = await submitResult(player.client, sessionId, {
      inputOffsetMs: 0,
      events: play.inputs,
    });

    expect(response).toEqual({
      ...expected,
      newAchievements: ANY_ACHIEVEMENTS,
      review: {
        kind: 'approved',
        ranking: {
          rank: 1,
          isNewBest: true,
        },
      },
    });
    const [stored, ...others] = await findScores(player.id, shortenedChart);
    expect(others).toEqual([]);
    expect(stored).toMatchObject({
      ...expected,
      chartRevision: revisionOf(record),
    });
  });

  it('verifies a play on the issued difficulty and records it on the current one', async () => {
    const player = await newPlayer();
    const record = recordOf(reassignedChart);
    const play = simulateClientPlay(reassignedChart, tapPerfectInputs, FRAME_TIMES_MS);
    const { outcome, ...expected } = play.result;
    expect(outcome).toBe('finished');

    const sessionId = await startRankedPlay(player, reassignedChart);
    await editor.client.collection('charts').update(record.id, {
      difficulty: 'hard',
      data: {
        ...reassignedChart,
        difficulty: 'hard',
      },
      baseRevision: revisionOf(record),
    });
    const response = await submitResult(player.client, sessionId, {
      inputOffsetMs: 0,
      events: play.inputs,
    });

    expect(response).toEqual({
      ...expected,
      newAchievements: ANY_ACHIEVEMENTS,
      review: {
        kind: 'approved',
        ranking: null,
      },
    });
    const [stored, ...others] = await findScores(player.id, reassignedChart);
    expect(others).toEqual([]);
    expect(stored).toMatchObject({
      ...expected,
      chartRevision: revisionOf(record),
    });
    const filter = compileFilter(PLAY_RESULTS.session.eq(sessionId));
    const results = await server.superuser.collection(PLAY_RESULTS[META].name).getFullList({
      filter: server.superuser.filter(filter.expression, filter.params),
    });
    expect(results).toEqual([
      expect.objectContaining({
        chart: record.id,
        difficulty: 'hard',
        laneCount: 4,
      }),
    ]);
  });

  it('rejects a play that only finishes on the changed chart', async () => {
    const player = await newPlayer();
    const record = recordOf(snapshotFailingChart);
    const changedChart = {
      ...snapshotFailingChart,
      notes: tapChart.notes,
    };
    expect(
      simulateClientPlay(snapshotFailingChart, tapPerfectInputs, FRAME_TIMES_MS).result.outcome,
    ).toBe('failed');
    expect(simulateClientPlay(changedChart, tapPerfectInputs, FRAME_TIMES_MS).result.outcome).toBe(
      'finished',
    );

    const sessionId = await startRankedPlay(player, snapshotFailingChart);
    await editor.client.collection('charts').update(record.id, {
      data: changedChart,
      baseRevision: String(record['revision']),
    });

    await expectRejection(
      submitResult(player.client, sessionId, {
        inputOffsetMs: 0,
        events: tapPerfectInputs,
      }),
      422,
      'not_finished',
    );
    expect(await findScores(player.id, snapshotFailingChart)).toEqual([]);
  });

  it('rejects a new session on a revision older than the current chart', async () => {
    const player = await newPlayer();
    const before = recordOf(staleIssueChart);
    await editor.client.collection('charts').update(before.id, {
      data: {
        ...staleIssueChart,
        offsetMs: 10,
      },
      baseRevision: String(before['revision']),
    });

    await expectRejection(issueSession(player.client, sessionBodyOf(before)), 409, 'chart_changed');
  });

  it('rejects an expired session', async () => {
    const player = await newPlayer();
    const sessionId = await startRankedPlay(player, tapChart);
    await server.superuser
      .collection('play_sessions')
      .update(sessionId, { expiresAt: new Date(Date.now() - 1_000).toISOString() });

    await expectRejection(
      submitResult(player.client, sessionId, {
        inputOffsetMs: 0,
        events: tapPerfectInputs,
      }),
      410,
      'session_expired',
    );
    expect(await sessionExists(sessionId)).toBe(false);
  });

  it('does not store a failed play', async () => {
    const player = await newPlayer();
    const sessionId = await startRankedPlay(player, failingChart);

    await expectRejection(
      submitResult(player.client, sessionId, {
        inputOffsetMs: 0,
        events: [],
      }),
      422,
      'not_finished',
    );
    expect(await findScores(player.id, failingChart)).toEqual([]);
  });

  it('requires a signed-in user', async () => {
    const player = await newPlayer();
    const sessionId = await startRankedPlay(player, tapChart);
    const body = {
      inputOffsetMs: 0,
      events: tapPerfectInputs,
    };

    await expect(submitResult(createClient(server.url), sessionId, body)).rejects.toMatchObject({
      status: 401,
    });
    await expect(submitResult(server.superuser, sessionId, body)).rejects.toMatchObject({
      status: 403,
    });
    expect(await sessionExists(sessionId)).toBe(true);
  });

  it('keeps only the best result of each user and chart revision and answers its rank', async () => {
    const player = await newPlayer();
    const rival = await newPlayer();
    const lowInputs = [tapPerfectInputs[0]!];
    const low = simulateClientPlay(rankingChart, lowInputs, FRAME_TIMES_MS).result;
    const high = simulateClientPlay(rankingChart, tapPerfectInputs, FRAME_TIMES_MS).result;
    expect(high.score).toBeGreaterThan(low.score);
    const play = async (
      user: TestUser,
      inputs: readonly InputEvent[],
    ): Promise<ResultResponse['review']> =>
      (
        await submitResult(user.client, await startRankedPlay(user, rankingChart), {
          inputOffsetMs: 0,
          events: inputs,
        })
      ).review;
    const approved = (rank: number, isNewBest: boolean): PlayReview => ({
      kind: 'approved',
      ranking: {
        rank,
        isNewBest,
      },
    });
    const expectStoredBest = async (best: typeof low): Promise<void> => {
      const [stored, ...others] = await findScores(player.id, rankingChart);
      expect(others).toEqual([]);
      expect(stored).toMatchObject({
        score: best.score,
        accuracy: best.accuracy,
        maxCombo: best.maxCombo,
        counts: best.counts,
      });
    };

    expect(await play(player, lowInputs)).toEqual(approved(1, true));
    const [first] = await findScores(player.id, rankingChart);
    expect(await play(player, lowInputs)).toEqual(approved(1, false));
    expect(await findScores(player.id, rankingChart)).toEqual([first]);
    expect(await play(rival, tapPerfectInputs)).toEqual(approved(1, true));
    expect(await play(player, lowInputs)).toEqual(approved(2, false));
    await expectStoredBest(low);
    // 같은 점수와 정확도면 먼저 달성한 기록이 앞선다.
    expect(await play(player, tapPerfectInputs)).toEqual(approved(2, true));
    await expectStoredBest(high);
  });
});
