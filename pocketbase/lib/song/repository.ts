import { and, f, META, or, table } from 'pb-query';
import { compileRule, eq, ne, path, request } from 'pb-query/filter';
import { createCollections, createContext } from 'pb-query/jsvm';
import type { JsvmContext } from 'pb-query/jsvm';
import { exists, keyset, match, select, unaryPlus } from 'pb-query/sql';
import type { SongCategory } from '../../../src/data/songs.js';
import { parseJson } from '../../../src/json.js';
import { CHARTS, SONGS, USERS } from '../../../src/pbSchema.js';
import type { JsvmApp } from '../jsvm.js';
import type { SongSearchChart, SongSearchItem, SongSearchPage, SongSearchRequest } from './dto.js';

const SONG_SEARCH_BATCH_SIZE = 100;
const SONGS_TITLE_FTS = table('songs_title_fts', { songId: f.text({ required: true }) });
const SONG_SEARCH_ORDER = [SONGS.releasedOn.desc(), SONGS.id.desc()] as const;
const UNINDEXED_SONG_CATEGORY = unaryPlus(SONGS.category);

// 게임은 검색이 준 채보를 채보 기본 API 로 받으므로, 이 규칙이 검색의 범위(공개 곡, 에디터의 all 범위)와 같아야 한다.
// JSVM 은 규칙을 SQL 로 바꾸지 못해 규칙 검사가 레코드마다 쿼리 하나가 되므로 레코드별로 검사하지 않고, 규칙이 바뀌면 멈춘다.
const CHARTS_VIEW_RULE = compileRule(
  CHARTS,
  'view',
  or(
    eq(path(CHARTS.song, SONGS.isPublished), true),
    and(ne(request.auth.id, ''), eq(request.auth(USERS)(USERS.isEditor), true)),
  ),
);

export function readSongSearchPage(
  app: JsvmApp,
  { title, category, cursor, scope, level }: SongSearchRequest,
): SongSearchPage {
  const collections = createCollections(app);
  if (collections.rules(CHARTS).viewRule !== CHARTS_VIEW_RULE) {
    throw new Error('Charts view rule no longer matches the search visibility');
  }
  const isInCategory = (value: SongCategory) =>
    title === null
      ? SONGS.category.eq(value)
      : // 제목이 있으면 카테고리 인덱스는 그 카테고리 곡을 거의 다 읽게 되므로, 단항 + 로 막아 제목 인덱스를 쓰게 한다.
        UNINDEXED_SONG_CATEGORY.eq(value);
  const ctx = createContext(app);
  const listed = ctx.db
    .select(
      SONGS.id,
      SONGS.key,
      SONGS.title,
      SONGS.category,
      SONGS.releasedOn,
      SONGS.youtubeVideoId,
      SONGS.jacket,
      SONGS.accentColor,
      SONGS.constellation,
      SONGS.gameStartMs,
      SONGS.gameEndMs,
      SONGS.previewStartMs,
      SONGS.credit,
    )
    .from(SONGS)
    .where(
      and(
        scope === 'all' ? undefined : SONGS.isPublished.eq(true),
        title?.kind === 'prefix' ? SONGS.title.startsWith(title.term) : undefined,
        category === null ? undefined : isInCategory(category),
        cursor === null ? undefined : keyset(SONG_SEARCH_ORDER, cursor),
        level === null
          ? undefined
          : // IN (SELECT …) 은 걸린 곡을 모두 모아 정렬하므로, 목록 인덱스 순서로 읽다 LIMIT 에서 멈추도록 곡마다 EXISTS 로 본다.
            exists(
              select(CHARTS.song)
                .from(CHARTS)
                .where(
                  and(
                    CHARTS.song.eq(SONGS.id),
                    CHARTS.laneCount.eq(level.laneCount),
                    CHARTS.level.between(level.min, level.max),
                  ),
                ),
            ),
      ),
    )
    .orderBy(...SONG_SEARCH_ORDER)
    .limit(SONG_SEARCH_BATCH_SIZE + 1);
  const matched =
    title?.kind === 'contains'
      ? listed
          .innerJoin(SONGS_TITLE_FTS)
          .on(SONGS_TITLE_FTS.songId.eq(SONGS.id))
          .where(match(SONGS_TITLE_FTS, `"${title.term.replace(/"/g, '""')}"`))
          .fetch()
      : listed.fetch();
  const songs = matched.slice(0, SONG_SEARCH_BATCH_SIZE);
  const last = songs.at(-1);
  if (last === undefined) {
    return {
      songs: [],
      next: null,
    };
  }

  // 목록에 필요한 열만 읽어 채보 data 열은 읽지 않는다.
  const charts = ctx.db
    .select(CHARTS.id, CHARTS.song, CHARTS.difficulty, CHARTS.laneCount, CHARTS.level)
    .from(CHARTS)
    .where(CHARTS.song.in(songs.map((song) => song.id)))
    .fetch();
  const chartsBySong = new Map<string, SongSearchChart[]>();
  for (const { id, song, difficulty, laneCount, level: chartLevel } of charts) {
    const songCharts = chartsBySong.get(song) ?? [];
    songCharts.push({
      id,
      difficulty,
      laneCount,
      level: chartLevel,
    });
    chartsBySong.set(song, songCharts);
  }
  const collectionName = SONGS[META].name;
  const collectionId = collections.get(SONGS).id;
  return {
    songs: songs.map((song): SongSearchItem =>
      Object.assign({}, song, {
        collectionId,
        collectionName,
        credit: song.credit === null ? null : parseJson(song.credit),
        charts: chartsBySong.get(song.id) ?? [],
      }),
    ),
    next:
      matched.length > SONG_SEARCH_BATCH_SIZE
        ? {
            releasedOn: last.releasedOn,
            recordId: last.id,
          }
        : null,
  };
}

export function readChartSong(
  ctx: JsvmContext,
  songId: string,
): { key: string; gameStartMs: number; gameEndMs: number } | undefined {
  return (
    ctx.db
      .select(SONGS.key, SONGS.gameStartMs, SONGS.gameEndMs)
      .from(SONGS)
      .where(SONGS.id.eq(songId))
      .fetchFirst() ?? undefined
  );
}

export function readChartRevision(ctx: JsvmContext, chartId: string): string | undefined {
  return ctx.db.select(CHARTS.revision).from(CHARTS).where(CHARTS.id.eq(chartId)).fetchFirst()
    ?.revision;
}
