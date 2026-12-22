import {
  ACHIEVEMENT_MARK_KINDS,
  parseAchievementDefinition,
} from '../../../src/data/achievements.js';
import { InvalidAchievementDefinitionError } from '../../../src/data/achievements.js';
import type {
  AchievementAlbum,
  AchievementId,
  AchievementMark,
} from '../../../src/data/achievements.js';
import { DIFFICULTIES, ZODIACS } from '../../../src/data/songs.js';
import type { Zodiac } from '../../../src/data/songs.js';
import { and } from 'pb-query';
import { getField } from 'pb-query/jsvm';
import type { JsvmContext } from 'pb-query/jsvm';
import { caseWhen, count } from 'pb-query/sql';
import {
  ACHIEVEMENTS,
  ALBUMS,
  CHARTS,
  EARNED_ACHIEVEMENTS,
  EARNED_CHART_MARKS,
  EARNED_SONG_MARKS,
  PLAY_RESULTS,
  SONGS,
} from '../../../src/pbSchema.js';
import type { Difficulty } from '../../../src/rhythm/types.js';
import { parseDbDate, parseOneOf } from '../jsvm.js';
import type { PublishedSong, StoredAchievement, StoredMark, UserAchievements } from './dto.js';

export function readAchievements(ctx: JsvmContext, key?: AchievementId): StoredAchievement[] {
  const rows = ctx.db
    .select(
      ACHIEVEMENTS.key,
      ACHIEVEMENTS.achievementSet,
      ACHIEVEMENTS.category,
      ACHIEVEMENTS.kind,
      ACHIEVEMENTS.target,
      ACHIEVEMENTS.mark,
      ACHIEVEMENTS.difficulty,
      ACHIEVEMENTS.zodiac,
      ACHIEVEMENTS.album,
      ACHIEVEMENTS.retired,
      ACHIEVEMENTS.nameKo,
      ACHIEVEMENTS.nameJa,
      ACHIEVEMENTS.nameEn,
    )
    .from(ACHIEVEMENTS)
    .where(and(key === undefined ? undefined : ACHIEVEMENTS.key.eq(key)))
    .orderBy(ACHIEVEMENTS.sortOrder.asc(), ACHIEVEMENTS.key.asc())
    .fetch();
  return rows.flatMap(({ nameKo, nameJa, nameEn, ...fields }) => {
    try {
      return [
        {
          fields,
          names: {
            ko: nameKo,
            ja: nameJa,
            en: nameEn,
          },
          definition: parseAchievementDefinition(fields),
        },
      ];
    } catch (error) {
      if (error instanceof InvalidAchievementDefinitionError) {
        // 앨범 삭제로 album 이 비는 것처럼 저장 검사 뒤에 무효가 된 행은 그 업적만 빼고 계속한다.
        console.warn(
          `Skipping invalid achievement ${fields.key}: ${error.field} ${error.code} (${error.message})`,
        );
        return [];
      }
      throw error;
    }
  });
}

export function readMarks(ctx: JsvmContext, userId: string): StoredMark[] {
  // 채보가 지워졌거나 revision 이 바뀌었거나 곡이 비공개인 증거를 가려내려고 채보, 곡과 붙여 읽는다.
  const markRows = ctx.db
    .select(
      EARNED_CHART_MARKS.kind,
      EARNED_CHART_MARKS.song,
      EARNED_CHART_MARKS.difficulty,
      EARNED_CHART_MARKS.chart,
      EARNED_CHART_MARKS.chartRevision,
      EARNED_CHART_MARKS.constellation,
      caseWhen(
        and(CHARTS.revision.eq(EARNED_CHART_MARKS.chartRevision), SONGS.isPublished.eq(true)),
        true,
      )
        .else(false)
        .as('isCurrent'),
    )
    .from(EARNED_CHART_MARKS)
    .leftJoin(CHARTS)
    .on(CHARTS.id.eq(EARNED_CHART_MARKS.chart))
    .leftJoin(SONGS)
    .on(SONGS.id.eq(EARNED_CHART_MARKS.song))
    .where(EARNED_CHART_MARKS.user.eq(userId))
    .fetch();
  return markRows.map((row) => ({
    kind: parseOneOf(ACHIEVEMENT_MARK_KINDS, 'Unknown achievement mark', row.kind),
    song: row.song,
    difficulty: parseOneOf(DIFFICULTIES, 'Unknown difficulty', row.difficulty),
    chart: row.chart,
    chartRevision: row.chartRevision,
    isCurrent: row.isCurrent,
    constellation: parseOneOf(ZODIACS, 'Unknown constellation', row.constellation),
  }));
}

export function readEarnedState(
  ctx: JsvmContext,
  userId: string,
): {
  readonly playCount: number;
  readonly songMarks: readonly { song: string; kind: AchievementMark }[];
  readonly earnedAtMsById: ReadonlyMap<AchievementId, number>;
} {
  const { total: playCount } = ctx.db
    .select(count(PLAY_RESULTS.id).as('total'))
    .from(PLAY_RESULTS)
    .where(and(PLAY_RESULTS.user.eq(userId), PLAY_RESULTS.reviewStatus.eq('approved')))
    .fetchOne();
  const songMarks = ctx.db
    .select(EARNED_SONG_MARKS.song, EARNED_SONG_MARKS.kind)
    .from(EARNED_SONG_MARKS)
    .where(EARNED_SONG_MARKS.user.eq(userId))
    .fetch()
    .map((row) => ({
      song: row.song,
      kind: parseOneOf(ACHIEVEMENT_MARK_KINDS, 'Unknown achievement mark', row.kind),
    }));
  const earnedAtMsById = new Map(
    ctx.db
      .select(EARNED_ACHIEVEMENTS.achievement, EARNED_ACHIEVEMENTS.earnedAt)
      .from(EARNED_ACHIEVEMENTS)
      .where(EARNED_ACHIEVEMENTS.user.eq(userId))
      .fetch()
      .map((row) => [row.achievement, parseDbDate(row.earnedAt)] as const),
  );
  return {
    playCount,
    songMarks,
    earnedAtMsById,
  };
}

export function readPublishedSongs(ctx: JsvmContext): PublishedSong[] {
  // 채보 data 열은 크고 수가 많아 곡과 제공 난이도 조합만 읽고, 곡별로 묶는 건 여기서 한다.
  const songs = new Map<
    string,
    {
      id: string;
      constellation: Zodiac;
      album: string | null;
      difficulties: [Difficulty, ...Difficulty[]];
    }
  >();
  const rows = ctx.db
    .selectDistinct(SONGS.id, SONGS.constellation, SONGS.album, CHARTS.difficulty)
    .from(SONGS)
    .innerJoin(CHARTS)
    .on(CHARTS.song.eq(SONGS.id))
    .where(SONGS.isPublished.eq(true))
    .fetch();
  for (const row of rows) {
    const difficulty = parseOneOf(DIFFICULTIES, 'Unknown difficulty', row.difficulty);
    const song = songs.get(row.id);
    if (song === undefined) {
      songs.set(row.id, {
        id: row.id,
        constellation: parseOneOf(ZODIACS, 'Unknown constellation', row.constellation),
        album: row.album === '' ? null : row.album,
        difficulties: [difficulty],
      });
    } else {
      song.difficulties.push(difficulty);
    }
  }
  return [...songs.values()];
}

export function readAlbums(ctx: JsvmContext): ReadonlyMap<string, AchievementAlbum> {
  return new Map(
    ctx.db
      .select(ALBUMS.id, ALBUMS.key, ALBUMS.name)
      .from(ALBUMS)
      .fetch()
      .map(({ id, key, name }) => [
        id,
        {
          key,
          name,
        },
      ]),
  );
}

export function savePlayChartMark(
  tx: JsvmContext,
  userId: string,
  mark: Omit<StoredMark, 'isCurrent'>,
): void {
  tx.records.create(
    EARNED_CHART_MARKS,
    {
      ...mark,
      user: userId,
      source: 'play',
    },
    { returning: 'none' },
  );
}

export function saveUserAchievements(
  tx: JsvmContext,
  userId: string,
  achievements: UserAchievements,
): UserAchievements {
  achievements.newSongMarks.forEach((songMark) =>
    tx.records.create(
      EARNED_SONG_MARKS,
      {
        user: userId,
        song: songMark.song,
        kind: songMark.kind,
      },
      { returning: 'none' },
    ),
  );
  const earnedAtMsById = new Map(achievements.earnedAtMsById);
  for (const id of achievements.newAchievements) {
    const record = tx.records.create(
      EARNED_ACHIEVEMENTS,
      {
        user: userId,
        achievement: id,
      },
      { returning: 'native' },
    );
    earnedAtMsById.set(id, parseDbDate(getField(record, EARNED_ACHIEVEMENTS.earnedAt)));
  }
  return {
    ...achievements,
    earnedAtMsById,
  };
}
