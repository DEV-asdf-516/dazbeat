/// <reference path="../pb_data/types.d.ts" />

routerAdd(
  'GET',
  '/api/dazbeat/me/profile',
  (e) => {
    const { loadProfileAchievements } = require(`${__hooks}/lib/achievement/service/grant.cjs`);
    const { parseUserProfileRecord } = require(`${__hooks}/lib/profile/repository.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);
    const toDefinition = ({ fields, names }) => Object.assign({}, fields, { names });

    const profile = parseUserProfileRecord(e.auth);
    const { stats, newAchievements, progress, retired, featured, albums } = loadProfileAchievements(
      e.app,
      e.auth.id,
      profile.featuredAchievement,
    );
    return e.json(HTTP_STATUS.ok, {
      nickname: profile.nickname,
      featuredAchievement: featured === null ? null : toDefinition(featured),
      stats,
      achievements: progress.map(({ achievement, earnedAtMs, current, target }) => ({
        definition: toDefinition(achievement),
        earnedAt: earnedAtMs === null ? null : new Date(earnedAtMs).toISOString(),
        current,
        target,
      })),
      retiredAchievements: retired.map(toDefinition),
      albums: Object.fromEntries(albums),
      newAchievements,
    });
  },
  $apis.requireAuth('users'),
  $apis.bodyLimit(4096),
);

// 입력 중 안내일 뿐이다. 그 사이 다른 사람이 가질 수 있으므로 저장은 닉네임 유일 인덱스가 판정한다.
routerAdd(
  'GET',
  '/api/dazbeat/me/nickname/available',
  (e) => {
    const {
      parseNicknameRequest,
      InvalidProfileRequestError,
      InvalidProfileFieldError,
      PROFILE_REJECTIONS,
    } = require(`${__hooks}/lib/profile/dto.cjs`);
    const { createContext } = require(`${__hooks}/lib/context.cjs`);
    const { isNicknameTaken } = require(`${__hooks}/lib/profile/repository.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);
    const fail = (status, code, message) => e.json(status, { status, code, message });

    let nickname;
    try {
      nickname = parseNicknameRequest(e.requestInfo().query);
    } catch (error) {
      if (
        error instanceof InvalidProfileRequestError ||
        error instanceof InvalidProfileFieldError
      ) {
        return fail(PROFILE_REJECTIONS[error.code].status, error.code, error.message);
      }
      throw error;
    }
    const available = !isNicknameTaken(createContext(e.app), nickname, e.auth.id);
    return e.json(HTTP_STATUS.ok, { available });
  },
  $apis.requireAuth('users'),
  $apis.bodyLimit(4096),
);

routerAdd(
  'GET',
  '/api/dazbeat/me/rankings',
  (e) => {
    const {
      InvalidRankingRequestError,
      RANKING_REJECTIONS,
      parseRankedChartCursor,
      parseRankedChartDifficulty,
      parseRankedChartLaneCount,
      parseRankedChartSort,
    } = require(`${__hooks}/lib/ranking/dto.cjs`);
    const { createContext } = require(`${__hooks}/lib/context.cjs`);
    const { loadMyRankings } = require(`${__hooks}/lib/ranking/service.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);
    const fail = (status, code, message) => e.json(status, { status, code, message });

    const {
      sort: rawSort,
      laneCount,
      difficulty,
      afterValue,
      afterChartId,
    } = e.requestInfo().query;
    let query;
    try {
      const sort = parseRankedChartSort(rawSort);
      query = {
        sort,
        laneCount: parseRankedChartLaneCount(laneCount),
        difficulty: parseRankedChartDifficulty(difficulty),
        cursor: parseRankedChartCursor(sort, afterValue, afterChartId),
      };
    } catch (error) {
      if (error instanceof InvalidRankingRequestError) {
        return fail(RANKING_REJECTIONS[error.code].status, error.code, error.message);
      }
      throw error;
    }
    const { items, next } = loadMyRankings(createContext(e.app), e.auth.id, query);
    return e.json(HTTP_STATUS.ok, {
      items: items.map(({ achievedAtMs, ...chart }) =>
        Object.assign(chart, { achievedAt: new Date(achievedAtMs).toISOString() }),
      ),
      next,
    });
  },
  $apis.requireAuth('users'),
  $apis.bodyLimit(4096),
);

routerAdd(
  'GET',
  '/api/dazbeat/me/top-ranks',
  (e) => {
    const { createContext } = require(`${__hooks}/lib/context.cjs`);
    const { readUserTopRanks } = require(`${__hooks}/lib/ranking/repository.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);

    return e.json(HTTP_STATUS.ok, {
      items: readUserTopRanks(createContext(e.app), e.auth.id),
    });
  },
  $apis.requireAuth('users'),
  $apis.bodyLimit(4096),
);

routerAdd(
  'GET',
  '/api/dazbeat/me/records',
  (e) => {
    const { createContext } = require(`${__hooks}/lib/context.cjs`);
    const { readUserBestRecords } = require(`${__hooks}/lib/ranking/repository.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);

    return e.json(HTTP_STATUS.ok, {
      items: readUserBestRecords(createContext(e.app), e.auth.id),
    });
  },
  $apis.requireAuth('users'),
  $apis.bodyLimit(4096),
);
