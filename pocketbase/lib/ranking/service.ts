import { TOP_RANK_LIMIT } from '../../../src/data/ranking.js';
import type { Leaderboard, RankedChartPage, RankedChartQuery } from '../../../src/data/ranking.js';
import { createContext, getField, setField } from 'pb-query/jsvm';
import type { JsvmContext, NativeRecord } from 'pb-query/jsvm';
import { requireDefined } from '../../../src/invariant.js';
import { getAuthUserId } from '../jsvm.js';
import { SCORES } from '../../../src/pbSchema.js';
import type { JsvmAuth, TransactionalApp } from '../jsvm.js';
import {
  findGuestPlayerCountRecord,
  hasOtherRevisionScore,
  parseGuestPlayerCountRecord,
  readPartitionSize,
  readPublishedChart,
  readScoreChartFields,
  readTopScores,
  readUserRank,
  readUserRankedChartPage,
  saveGuestPlayerCount,
} from './repository.js';
import type { ScorePartition } from './repository.js';

const MY_RANKINGS_PAGE_SIZE = 20;

function parseFeaturedAchievement(value: string): string | null {
  return value === '' ? null : value;
}

/**
 * 서버 기록이 없는 플레이어 하나를 지금 revision 의 순위표 플레이어 수에 더한다. 로그인 없이 부르는
 * 라우트라 공개 곡 채보의 지금 revision 만 세고, 다른 경우도 알리지 않는다.
 */
export function recordGuestPlayer(app: TransactionalApp, partition: ScorePartition): void {
  app.runInTransaction((txApp) => {
    const tx = createContext(txApp);
    if (readPublishedChart(tx, partition.chart)?.revision !== partition.chartRevision) {
      return;
    }
    const record = findGuestPlayerCountRecord(tx, partition);
    saveGuestPlayerCount(
      tx,
      {
        partition,
        record,
      },
      record === undefined ? 1 : parseGuestPlayerCountRecord(record) + 1,
    );
  });
}

export type LeaderboardLoad =
  { readonly kind: 'loaded'; readonly leaderboard: Leaderboard } | { readonly kind: 'notFound' };

export function loadLeaderboard(
  ctx: JsvmContext,
  chartId: string,
  auth: JsvmAuth | null,
): LeaderboardLoad {
  const userId = getAuthUserId(auth);
  const chart = readPublishedChart(ctx, chartId);
  if (chart === undefined) {
    return { kind: 'notFound' };
  }
  const { revision: chartRevision, guestPlayers } = chart;
  const partition = {
    chart: chartId,
    chartRevision,
  };
  const top = readTopScores(ctx, partition, TOP_RANK_LIMIT).map((row, index) => ({
    rank: index + 1,
    nickname: row.nickname,
    featuredAchievement: parseFeaturedAchievement(row.featuredAchievement),
    score: row.score,
    accuracy: row.accuracy,
    isMe: row.user === userId,
  }));
  const totalPlayers = readPartitionSize(ctx, partition) + guestPlayers;
  const myRank = userId === null ? undefined : readUserRank(ctx, partition, userId);
  const me =
    myRank === undefined
      ? null
      : {
          ...myRank,
          featuredAchievement: parseFeaturedAchievement(myRank.featuredAchievement),
        };
  return {
    kind: 'loaded',
    leaderboard: {
      chartId,
      chartRevision,
      totalPlayers,
      top,
      me,
      hasPreviousRevisionRecord:
        userId !== null &&
        me === null &&
        hasOtherRevisionScore(ctx, {
          chart: chartId,
          revision: chartRevision,
          userId,
        }),
    },
  };
}

export function loadMyRankings(
  ctx: JsvmContext,
  userId: string,
  query: RankedChartQuery,
): RankedChartPage {
  // 한 개 더 읽어 다음 페이지가 있는지 본다. 마지막 페이지에서 빈 요청을 한 번 더 보내지 않는다.
  const charts = readUserRankedChartPage(ctx, userId, query, MY_RANKINGS_PAGE_SIZE + 1);
  if (charts.length <= MY_RANKINGS_PAGE_SIZE) {
    return {
      items: charts,
      next: null,
    };
  }
  const last = requireDefined(
    charts[MY_RANKINGS_PAGE_SIZE - 1],
    'Ranked chart page without a last item',
    MY_RANKINGS_PAGE_SIZE,
  );
  return {
    items: charts.slice(0, MY_RANKINGS_PAGE_SIZE),
    next: {
      value: {
        score: last.score,
        achieved: last.achievedAtMs,
      }[query.sort],
      chartId: last.chartId,
    },
  };
}

/** 어떤 경로로 기록을 만들어도 채보의 레인과 난이도를 복제하도록 레코드 훅에서 부른다. */
export function fillScoreChartFields(ctx: JsvmContext, record: NativeRecord<typeof SCORES>): void {
  const chart = readScoreChartFields(ctx, getField(record, SCORES.chart));
  if (chart === undefined) {
    return;
  }
  setField(record, SCORES.laneCount, chart.laneCount);
  setField(record, SCORES.difficulty, chart.difficulty);
}
