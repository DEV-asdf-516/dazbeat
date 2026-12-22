import { MY_RANK_LIMIT, TOP_RANK_LIMIT } from '../../../src/data/ranking.js';
import type {
  ChartTopRank,
  LeaderboardEntry,
  MyChartRecord,
  RankedChart,
  RankedChartCursor,
  RankedChartQuery,
  RankedChartSort,
} from '../../../src/data/ranking.js';
import { DIFFICULTIES, ZODIACS } from '../../../src/data/songs.js';
import { alias, and, or } from 'pb-query';
import { getField } from 'pb-query/jsvm';
import type { DbxSelectStep, JsvmContext, NativeRecord } from 'pb-query/jsvm';
import { count, fn, keyset, max, scalar, select } from 'pb-query/sql';
import type { SelectItem } from 'pb-query/sql';
import { CHARTS, GUEST_PLAYER_COUNTS, SCORES, SONGS, USERS } from '../../../src/pbSchema.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import { isShallowEqual } from '../../../src/shallowEqual.js';
import { formatDbDate, parseDbDate, parseOneOf } from '../jsvm.js';

export interface ScorePartition {
  readonly chart: string;
  readonly chartRevision: string;
}

const RANKED = alias(SCORES, 'ranked');
const AHEAD = alias(SCORES, 'ahead');

/** 공동 순위 없이 점수, 정확도, 달성 시각, id 순으로 가른다. */
const IS_AHEAD = and(
  AHEAD.chart.eq(RANKED.chart),
  AHEAD.chartRevision.eq(RANKED.chartRevision),
  // 점수 하한을 OR 밖에 따로 두어야 인덱스에서 앞선 점수 범위만 읽는다.
  AHEAD.score.gte(RANKED.score),
  or(
    AHEAD.score.gt(RANKED.score),
    and(AHEAD.score.eq(RANKED.score), AHEAD.accuracy.gt(RANKED.accuracy)),
    and(
      AHEAD.score.eq(RANKED.score),
      AHEAD.accuracy.eq(RANKED.accuracy),
      AHEAD.achievedAt.lt(RANKED.achievedAt),
    ),
    and(
      AHEAD.score.eq(RANKED.score),
      AHEAD.accuracy.eq(RANKED.accuracy),
      AHEAD.achievedAt.eq(RANKED.achievedAt),
      AHEAD.id.lt(RANKED.id),
    ),
  ),
);

function buildAheadCount(limit: number) {
  const counted = select(AHEAD.id).from(AHEAD).where(IS_AHEAD).limit(limit).as('counted');
  return fn.coalesce(scalar(select(count().as('total')).from(counted)), 0).as('aheadCount');
}

const MY_RANK_AHEAD_COUNT = buildAheadCount(MY_RANK_LIMIT);
const TOP_RANK_AHEAD_COUNT = buildAheadCount(TOP_RANK_LIMIT);

export function readUserRank(
  ctx: JsvmContext,
  partition: ScorePartition,
  userId: string,
):
  | (Omit<LeaderboardEntry, 'isMe' | 'featuredAchievement'> & {
      readonly featuredAchievement: string;
    })
  | undefined {
  const row = ctx.db
    .select(
      USERS.nickname,
      USERS.featuredAchievement,
      RANKED.score,
      RANKED.accuracy,
      MY_RANK_AHEAD_COUNT,
    )
    .from(RANKED)
    .innerJoin(USERS)
    .on(USERS.id.eq(RANKED.user))
    .where(
      and(
        RANKED.user.eq(userId),
        RANKED.chart.eq(partition.chart),
        RANKED.chartRevision.eq(partition.chartRevision),
      ),
    )
    .fetchFirst();
  return row === null
    ? undefined
    : {
        rank: 1 + row.aheadCount,
        nickname: row.nickname,
        featuredAchievement: row.featuredAchievement,
        score: row.score,
        accuracy: row.accuracy,
      };
}

export function readPublishedChart(
  ctx: JsvmContext,
  chartId: string,
): { readonly revision: string; readonly guestPlayers: number } | undefined {
  return (
    ctx.db
      .select(CHARTS.revision, fn.coalesce(GUEST_PLAYER_COUNTS.playerCount, 0).as('guestPlayers'))
      .from(CHARTS)
      .innerJoin(SONGS)
      .on(SONGS.id.eq(CHARTS.song))
      .leftJoin(GUEST_PLAYER_COUNTS)
      .on(
        and(
          GUEST_PLAYER_COUNTS.chart.eq(CHARTS.id),
          GUEST_PLAYER_COUNTS.chartRevision.eq(CHARTS.revision),
        ),
      )
      .where(and(CHARTS.id.eq(chartId), SONGS.isPublished.eq(true)))
      .fetchFirst() ?? undefined
  );
}

export function findGuestPlayerCountRecord(
  tx: JsvmContext,
  partition: ScorePartition,
): NativeRecord<typeof GUEST_PLAYER_COUNTS> | undefined {
  return tx.records.findAll(
    GUEST_PLAYER_COUNTS,
    and(
      GUEST_PLAYER_COUNTS.chart.eq(partition.chart),
      GUEST_PLAYER_COUNTS.chartRevision.eq(partition.chartRevision),
    ),
  )[0];
}

export function parseGuestPlayerCountRecord(
  record: NativeRecord<typeof GUEST_PLAYER_COUNTS>,
): number {
  return getField(record, GUEST_PLAYER_COUNTS.playerCount);
}

export function saveGuestPlayerCount(
  tx: JsvmContext,
  target: {
    readonly partition: ScorePartition;
    readonly record: NativeRecord<typeof GUEST_PLAYER_COUNTS> | undefined;
  },
  playerCount: number,
): void {
  const fields = {
    chart: target.partition.chart,
    chartRevision: target.partition.chartRevision,
    playerCount,
  };
  if (target.record === undefined) {
    tx.records.create(GUEST_PLAYER_COUNTS, fields, { returning: 'none' });
    return;
  }
  tx.records.update(GUEST_PLAYER_COUNTS, target.record, fields, { returning: 'none' });
}

function isInPartition(partition: ScorePartition) {
  return and(SCORES.chart.eq(partition.chart), SCORES.chartRevision.eq(partition.chartRevision));
}

export function readTopScores(ctx: JsvmContext, partition: ScorePartition, limit: number) {
  return ctx.db
    .select(SCORES.user, SCORES.score, SCORES.accuracy, USERS.nickname, USERS.featuredAchievement)
    .from(SCORES)
    .innerJoin(USERS)
    .on(USERS.id.eq(SCORES.user))
    .where(isInPartition(partition))
    .orderBy(SCORES.score.desc(), SCORES.accuracy.desc(), SCORES.achievedAt.asc(), SCORES.id.asc())
    .limit(limit)
    .fetch();
}

export function readPartitionSize(ctx: JsvmContext, partition: ScorePartition): number {
  return ctx.db
    .select(count(SCORES.id).as('total'))
    .from(SCORES)
    .where(isInPartition(partition))
    .fetchOne().total;
}

export function hasOtherRevisionScore(
  ctx: JsvmContext,
  key: { readonly chart: string; readonly revision: string; readonly userId: string },
): boolean {
  const { total } = ctx.db
    .select(count(SCORES.id).as('total'))
    .from(SCORES)
    .where(
      and(
        SCORES.user.eq(key.userId),
        SCORES.chart.eq(key.chart),
        SCORES.chartRevision.ne(key.revision),
      ),
    )
    .fetchOne();
  return total > 0;
}

function selectUserCharts<const S extends readonly SelectItem[]>(
  selected: DbxSelectStep<S>,
  userId: string,
) {
  return (
    selected
      .from(RANKED)
      // 통계가 있으면 플래너가 songs 전체부터 훑어 기록이 몇 개뿐인 사용자도 모든 채보를 읽는다.
      // SQLite 는 CROSS JOIN 의 순서를 바꾸지 않으므로 내 기록부터 읽게 고정한다.
      // 채보의 현재 revision 기록만 순위가 있다.
      .crossJoin(CHARTS)
      .on(and(CHARTS.id.eq(RANKED.chart), CHARTS.revision.eq(RANKED.chartRevision)))
      .crossJoin(SONGS)
      .on(SONGS.id.eq(CHARTS.song))
      .where(and(RANKED.user.eq(userId), SONGS.isPublished.eq(true)))
  );
}

export function readUserTopRanks(ctx: JsvmContext, userId: string): readonly ChartTopRank[] {
  return (
    selectUserCharts(ctx.db.select(RANKED.chart.as('chartId'), TOP_RANK_AHEAD_COUNT), userId)
      .fetch()
      // WHERE 에서 aheadCount 별칭으로 거르면 SQLite 가 상관 서브쿼리를 채보 조인 전에 한 번 더 계산한다.
      .filter(({ aheadCount }) => aheadCount < TOP_RANK_LIMIT)
      .map(({ chartId, aheadCount }) => ({
        chartId,
        rank: 1 + aheadCount,
      }))
  );
}

const SCORE_ORDER = [RANKED.score.desc(), RANKED.chart.asc()] as const;
const ACHIEVED_ORDER = [RANKED.achievedAt.desc(), RANKED.chart.asc()] as const;

const RANKED_CHART_SORT_KEYS = {
  score: {
    order: SCORE_ORDER,
    isAfter: ({ value, chartId }: RankedChartCursor) =>
      keyset(SCORE_ORDER, {
        score: value,
        chart: chartId,
      }),
  },
  achieved: {
    order: ACHIEVED_ORDER,
    isAfter: ({ value, chartId }: RankedChartCursor) =>
      keyset(ACHIEVED_ORDER, {
        achievedAt: formatDbDate(value),
        chart: chartId,
      }),
  },
} as const satisfies Record<RankedChartSort, unknown>;

/** 내 기록을 인덱스 순서대로 읽다가 limit 에서 멈추고, 순위는 돌려줄 행에만 계산한다. */
export function readUserRankedChartPage(
  ctx: JsvmContext,
  userId: string,
  { sort, laneCount, difficulty, cursor }: RankedChartQuery,
  limit: number,
): readonly RankedChart[] {
  const { order, isAfter } = RANKED_CHART_SORT_KEYS[sort];
  const rows = selectUserCharts(
    ctx.db.select(
      RANKED.chart.as('chartId'),
      SONGS.id.as('songId'),
      SONGS.title.as('songTitle'),
      SONGS.constellation,
      RANKED.laneCount,
      RANKED.difficulty,
      RANKED.score,
      RANKED.achievedAt,
      MY_RANK_AHEAD_COUNT,
    ),
    userId,
  )
    .where(
      and(
        laneCount === null ? undefined : RANKED.laneCount.eq(laneCount),
        difficulty === null ? undefined : RANKED.difficulty.eq(difficulty),
        cursor === null ? undefined : isAfter(cursor),
      ),
    )
    .orderBy(...order)
    .limit(limit)
    .fetch();
  return rows.map((row): RankedChart => ({
    chartId: row.chartId,
    songId: row.songId,
    songTitle: row.songTitle,
    constellation: parseOneOf(ZODIACS, 'Unknown zodiac', row.constellation),
    laneCount: parseOneOf(LANE_COUNTS, 'Unknown lane count', row.laneCount),
    difficulty: parseOneOf(DIFFICULTIES, 'Unknown difficulty', row.difficulty),
    rank: 1 + row.aheadCount,
    score: row.score,
    achievedAtMs: parseDbDate(row.achievedAt),
  }));
}

export function readScoreChartFields(ctx: JsvmContext, chartId: string) {
  return (
    ctx.db
      .select(CHARTS.laneCount, CHARTS.difficulty)
      .from(CHARTS)
      .where(CHARTS.id.eq(chartId))
      .fetchFirst() ?? undefined
  );
}

function readCopiedChartFields(chart: NativeRecord<typeof CHARTS>) {
  return {
    laneCount: Math.trunc(getField(chart, CHARTS.laneCount)),
    difficulty: parseOneOf(DIFFICULTIES, 'Unknown difficulty', getField(chart, CHARTS.difficulty)),
  };
}

export function hasChangedScoreChartFields(
  before: NativeRecord<typeof CHARTS>,
  after: NativeRecord<typeof CHARTS>,
): boolean {
  return !isShallowEqual(readCopiedChartFields(before), readCopiedChartFields(after));
}

/** 기록 하나하나를 저장하면 인기 채보에서 수만 번 저장하게 되고, 복제 열만 고치므로 훅과 autodate 가 필요 없다. */
export function saveScoreChartFields(ctx: JsvmContext, chart: NativeRecord<typeof CHARTS>): void {
  ctx.db
    .update(SCORES)
    .set(readCopiedChartFields(chart))
    .where(SCORES.chart.eq(chart.id))
    .execute();
}

export function readUserBestRecords(ctx: JsvmContext, userId: string): readonly MyChartRecord[] {
  const rows = ctx.db
    .select(
      SONGS.key.as('songId'),
      // 레인과 난이도는 행이 많은 scores 의 커버링 인덱스에 담지 않으려고 charts 인덱스에서 읽는다.
      CHARTS.laneCount,
      CHARTS.difficulty,
      // 채보를 고쳐도 내 기록은 남도록 revision 을 가리지 않고 필드별로 합친다.
      fn.coalesce(max(SCORES.score), 0).as('score'),
      fn.coalesce(max(SCORES.accuracy), 0).as('accuracy'),
      fn.coalesce(max(SCORES.maxCombo), 0).as('maxCombo'),
    )
    .from(SCORES)
    .innerJoin(CHARTS)
    .on(CHARTS.id.eq(SCORES.chart))
    .innerJoin(SONGS)
    .on(SONGS.id.eq(CHARTS.song))
    .where(and(SCORES.user.eq(userId), SONGS.isPublished.eq(true)))
    .groupBy(SCORES.chart)
    .fetch();
  return rows.map((row): MyChartRecord => ({
    songId: row.songId,
    laneCount: parseOneOf(LANE_COUNTS, 'Unknown lane count', row.laneCount),
    difficulty: parseOneOf(DIFFICULTIES, 'Unknown difficulty', row.difficulty),
    score: row.score,
    accuracy: row.accuracy,
    maxCombo: row.maxCombo,
  }));
}
