import { DIFFICULTIES, ZODIACS } from '../../../src/data/songs.js';
import { and } from 'pb-query';
import { getField } from 'pb-query/jsvm';
import type { JsvmContext, NativeRecord } from 'pb-query/jsvm';
import { fn } from 'pb-query/sql';
import {
  CHART_SNAPSHOTS,
  CHARTS,
  PLAY_SESSION_QUOTAS,
  PLAY_SESSIONS,
  SCORES,
  SONGS,
} from '../../../src/pbSchema.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Difficulty, FinishedGameplayResult, LaneCount } from '../../../src/rhythm/types.js';
import { formatDbDate, parseDbDate, parseOneOf } from '../jsvm.js';
import type { SessionQuota } from './dto.js';

export function readSessionChart(ctx: JsvmContext, chartId: string) {
  const chart = ctx.db
    .select(
      CHARTS.id,
      CHARTS.revision,
      fn.coalesce(CHARTS.data, '').as('data'),
      CHARTS.difficulty,
      CHARTS.laneCount,
      SONGS.key.as('songKey'),
      SONGS.gameStartMs,
      SONGS.gameEndMs,
    )
    .from(CHARTS)
    .innerJoin(SONGS)
    .on(SONGS.id.eq(CHARTS.song))
    // 비공개 곡의 채보는 없는 채보처럼 거절한다.
    .where(and(CHARTS.id.eq(chartId), SONGS.isPublished.eq(true)))
    .fetchFirst();
  return chart === null
    ? undefined
    : {
        ...chart,
        difficulty: parseOneOf(DIFFICULTIES, 'Unknown difficulty', chart.difficulty),
        laneCount: parseOneOf(LANE_COUNTS, 'Unknown lane count', chart.laneCount),
      };
}

export function readSubmittableSession(tx: JsvmContext, sessionId: string, userId: string) {
  const row = tx.db
    .select(
      fn.coalesce(PLAY_SESSIONS.chartData, '').as('chartData'),
      PLAY_SESSIONS.chartRevision,
      PLAY_SESSIONS.issuedAt,
      PLAY_SESSIONS.expiresAt,
      PLAY_SESSIONS.songKey,
      PLAY_SESSIONS.gameStartMs,
      PLAY_SESSIONS.gameEndMs,
      PLAY_SESSIONS.difficulty,
      PLAY_SESSIONS.laneCount,
      CHARTS.id.as('chart'),
      CHARTS.difficulty.as('currentDifficulty'),
      CHARTS.laneCount.as('currentLaneCount'),
      SONGS.id.as('song'),
      SONGS.constellation,
    )
    .from(PLAY_SESSIONS)
    .innerJoin(CHARTS)
    .on(CHARTS.id.eq(PLAY_SESSIONS.chart))
    .innerJoin(SONGS)
    .on(SONGS.id.eq(CHARTS.song))
    .where(and(PLAY_SESSIONS.id.eq(sessionId), PLAY_SESSIONS.user.in([userId, ''])))
    .fetchFirst();
  if (row === null) {
    return undefined;
  }
  // 검증은 발급 때 고정한 값으로, 랭킹·업적 귀속은 제출 시점의 채보·곡 값으로 한다.
  return {
    verification: {
      chartData: row.chartData,
      chartRevision: row.chartRevision,
      issuedAtMs: parseDbDate(row.issuedAt),
      expiresAtMs: parseDbDate(row.expiresAt),
      songKey: row.songKey,
      gameStartMs: row.gameStartMs,
      gameEndMs: row.gameEndMs,
      difficulty: parseOneOf(DIFFICULTIES, 'Unknown difficulty', row.difficulty),
      laneCount: parseOneOf(LANE_COUNTS, 'Unknown lane count', row.laneCount),
    },
    current: {
      chart: row.chart,
      song: row.song,
      constellation: parseOneOf(ZODIACS, 'Unknown constellation', row.constellation),
      difficulty: parseOneOf(DIFFICULTIES, 'Unknown difficulty', row.currentDifficulty),
      laneCount: parseOneOf(LANE_COUNTS, 'Unknown lane count', row.currentLaneCount),
    },
  };
}

export function readCurrentChart(tx: JsvmContext, chartId: string) {
  return (
    tx.db
      .select(CHARTS.revision, SONGS.isPublished)
      .from(CHARTS)
      .innerJoin(SONGS)
      .on(SONGS.id.eq(CHARTS.song))
      .where(CHARTS.id.eq(chartId))
      .fetchFirst() ?? undefined
  );
}

export function saveChartSnapshot(
  tx: JsvmContext,
  snapshot: { readonly revision: string; readonly data: string },
): void {
  const saved = tx.db
    .select(CHART_SNAPSHOTS.revision)
    .from(CHART_SNAPSHOTS)
    .where(CHART_SNAPSHOTS.revision.eq(snapshot.revision))
    .fetchFirst();
  if (saved !== null) {
    return;
  }
  tx.records.create(CHART_SNAPSHOTS, snapshot, { returning: 'none' });
}

/**
 * 세션의 채보 data 스냅샷을 다시 읽지 않도록 레코드가 아니라 행으로 지운다. 레코드 훅·realtime 이벤트를
 * 거치지 않아도 되는 건 play_sessions 가 훅이 없고 다른 컬렉션이 relation 으로 가리키지 않는 서버 전용 컬렉션이라서다.
 */
export function deletePlaySessions(
  tx: JsvmContext,
  selector: { readonly id: string } | { readonly user: string },
): void {
  tx.db
    .deleteFrom(PLAY_SESSIONS)
    .where(
      'id' in selector ? PLAY_SESSIONS.id.eq(selector.id) : PLAY_SESSIONS.user.eq(selector.user),
    )
    .execute();
}

export function deleteExpiredGuestSessions(tx: JsvmContext, nowMs: number): void {
  tx.db
    .deleteFrom(PLAY_SESSIONS)
    .where(and(PLAY_SESSIONS.user.eq(''), PLAY_SESSIONS.expiresAt.lte(formatDbDate(nowMs))))
    .execute();
}

// 고칠 레코드는 tx.records 로 찾는다. pb-query 0.7.0 에서 재 보니 createRecordSql 의 절반쯤 걸렸다.
// findAll 은 LIMIT 가 없어 UNIQUE 인덱스 조건에만 쓰고, findFirst* 는 행이 없으면 예외를 던져 쓰지 않는다.
export function findQuotaRecord(
  tx: JsvmContext,
  userId: string,
): NativeRecord<typeof PLAY_SESSION_QUOTAS> | undefined {
  return tx.records.findAll(PLAY_SESSION_QUOTAS, PLAY_SESSION_QUOTAS.user.eq(userId))[0];
}

export function parseQuotaRecord(record: NativeRecord<typeof PLAY_SESSION_QUOTAS>): SessionQuota {
  return {
    windowStartedAtMs: parseDbDate(getField(record, PLAY_SESSION_QUOTAS.windowStartedAt)),
    issuedCount: getField(record, PLAY_SESSION_QUOTAS.issuedCount),
  };
}

export function saveSessionQuota(
  tx: JsvmContext,
  {
    userId,
    record,
  }: {
    readonly userId: string;
    readonly record: NativeRecord<typeof PLAY_SESSION_QUOTAS> | undefined;
  },
  quota: SessionQuota,
): void {
  const fields = {
    user: userId,
    windowStartedAt: new Date(quota.windowStartedAtMs).toISOString(),
    issuedCount: quota.issuedCount,
  };
  if (record === undefined) {
    tx.records.create(PLAY_SESSION_QUOTAS, fields, { returning: 'none' });
    return;
  }
  tx.records.update(PLAY_SESSION_QUOTAS, record, fields, { returning: 'none' });
}

export function savePlaySession(
  tx: JsvmContext,
  session: {
    readonly userId: string | null;
    readonly chart: {
      readonly id: string;
      readonly revision: string;
      readonly data: string;
      readonly songKey: string;
      readonly gameStartMs: number;
      readonly gameEndMs: number;
      readonly difficulty: Difficulty;
      readonly laneCount: LaneCount;
    };
    readonly issuedAtMs: number;
    readonly expiresAtMs: number;
  },
): string {
  return tx.records.create(
    PLAY_SESSIONS,
    {
      user: session.userId ?? '',
      chart: session.chart.id,
      chartRevision: session.chart.revision,
      // 요청과 비교한 채보 원문을 바이트 그대로 저장해야 sha256 이 chartRevision 과 같다.
      // 객체를 다시 직렬화하면 달라져 모든 제출이 실패할 수 있다.
      chartData: session.chart.data,
      issuedAt: new Date(session.issuedAtMs).toISOString(),
      expiresAt: new Date(session.expiresAtMs).toISOString(),
      songKey: session.chart.songKey,
      gameStartMs: session.chart.gameStartMs,
      gameEndMs: session.chart.gameEndMs,
      difficulty: session.chart.difficulty,
      laneCount: session.chart.laneCount,
    },
    { returning: 'native' },
  ).id;
}

export interface ScoreKey {
  readonly user: string;
  readonly chart: string;
  readonly chartRevision: string;
}

export function findScoreRecord(
  tx: JsvmContext,
  key: ScoreKey,
): NativeRecord<typeof SCORES> | undefined {
  return tx.records.findAll(
    SCORES,
    and(
      SCORES.user.eq(key.user),
      SCORES.chart.eq(key.chart),
      SCORES.chartRevision.eq(key.chartRevision),
    ),
  )[0];
}

export function parseScoreRecord(record: NativeRecord<typeof SCORES>): number {
  return getField(record, SCORES.score);
}

export function saveBestScore(
  tx: JsvmContext,
  {
    key,
    record,
    difficulty,
    laneCount,
  }: {
    readonly key: ScoreKey;
    readonly record: NativeRecord<typeof SCORES> | undefined;
    readonly difficulty: Difficulty;
    readonly laneCount: LaneCount;
  },
  result: Pick<FinishedGameplayResult, 'score' | 'accuracy' | 'maxCombo' | 'counts'>,
  achievedAtMs: number,
): void {
  const fields = {
    user: key.user,
    chart: key.chart,
    chartRevision: key.chartRevision,
    score: result.score,
    accuracy: result.accuracy,
    maxCombo: result.maxCombo,
    counts: result.counts,
    achievedAt: new Date(achievedAtMs).toISOString(),
  };
  if (record === undefined) {
    tx.records.create(
      SCORES,
      {
        ...fields,
        difficulty,
        laneCount,
      },
      { returning: 'none' },
    );
    return;
  }
  tx.records.update(SCORES, record, fields, { returning: 'none' });
}
