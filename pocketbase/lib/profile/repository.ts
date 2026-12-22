import type { AchievementId } from '../../../src/data/achievements.js';
import { and } from 'pb-query';
import { getField } from 'pb-query/jsvm';
import type { JsvmContext, NativeRecord } from 'pb-query/jsvm';
import { collate, count, glob } from 'pb-query/sql';
import { EARNED_ACHIEVEMENTS, USERS } from '../../../src/pbSchema.js';

const NOCASE_NICKNAME = collate(USERS.nickname, 'NOCASE');

export function parseUserProfileRecord(user: NativeRecord<typeof USERS>): {
  nickname: string;
  featuredAchievement: string;
} {
  return {
    nickname: getField(user, USERS.nickname),
    featuredAchievement: getField(user, USERS.featuredAchievement),
  };
}

export function hasEarnedAchievement(
  ctx: JsvmContext,
  userId: string,
  achievementId: AchievementId,
): boolean {
  // (user, achievement) 유니크 인덱스라 개수는 0 아니면 1 이다.
  const { total } = ctx.db
    .select(count(EARNED_ACHIEVEMENTS.id).as('total'))
    .from(EARNED_ACHIEVEMENTS)
    .where(
      and(EARNED_ACHIEVEMENTS.user.eq(userId), EARNED_ACHIEVEMENTS.achievement.eq(achievementId)),
    )
    .fetchOne();
  return total > 0;
}

export function isNicknameTaken(ctx: JsvmContext, nickname: string, userId: string): boolean {
  // 닉네임 유니크 인덱스가 NOCASE 라 비교도 NOCASE 여야 인덱스로 찾는다. NOCASE 는 ASCII 만 접는데,
  // 닉네임에서 대소문자가 있는 글자는 ASCII 영문뿐이다. 저장 여부는 유니크 인덱스가 판정한다.
  const { total } = ctx.db
    .select(count(USERS.id).as('total'))
    .from(USERS)
    .where(and(NOCASE_NICKNAME.eq(nickname), USERS.id.ne(userId)))
    .fetchOne();
  return total > 0;
}

export function readTakenNicknames(
  ctx: JsvmContext,
  candidates: readonly string[],
): ReadonlySet<string> {
  const takenRows = ctx.db
    .select(USERS.nickname)
    .from(USERS)
    .where(NOCASE_NICKNAME.in(candidates))
    .fetch();
  return new Set(takenRows.map((row) => row.nickname));
}

// 자릿수가 같은 숫자 문자열이라 닉네임 순서가 곧 번호 순서다.
export function readNumberedNicknames(ctx: JsvmContext, prefix: string, digits: number): string[] {
  // GLOB 은 NOCASE 인덱스를 쓰지 못해, 같은 자릿수 번호의 범위로 인덱스를 좁힌 뒤 GLOB 으로 거른다.
  // 정렬도 NOCASE 여야 인덱스 순서로 읽는다. 거른 행은 접두어가 같고 뒤가 숫자뿐이라 순서는 BINARY 와 같다.
  const lowest = `${prefix}${'0'.repeat(digits)}`;
  const highest = `${prefix}${'9'.repeat(digits)}`;
  const pattern = `${prefix}${'[0-9]'.repeat(digits)}`;
  return ctx.db
    .select(USERS.nickname)
    .from(USERS)
    .where(and(NOCASE_NICKNAME.between(lowest, highest), glob(USERS.nickname, pattern)))
    .orderBy(NOCASE_NICKNAME.asc())
    .fetch()
    .map(({ nickname }) => nickname);
}
