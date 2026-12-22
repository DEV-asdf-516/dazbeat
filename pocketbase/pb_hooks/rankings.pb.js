/// <reference path="../pb_data/types.d.ts" />

routerAdd(
  'GET',
  '/api/dazbeat/leaderboards/{chartId}',
  (e) => {
    const { RANKING_REJECTIONS } = require(`${__hooks}/lib/ranking/dto.cjs`);
    const { createContext } = require(`${__hooks}/lib/context.cjs`);
    const { loadLeaderboard } = require(`${__hooks}/lib/ranking/service.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);
    const fail = (status, code, message) => e.json(status, { status, code, message });

    const load = loadLeaderboard(createContext(e.app), e.request.pathValue('chartId'), e.auth);
    if (load.kind === 'notFound') {
      const { status, message } = RANKING_REJECTIONS.chart_not_found;
      return fail(status, 'chart_not_found', message);
    }
    return e.json(HTTP_STATUS.ok, load.leaderboard);
  },
  $apis.bodyLimit(4096),
);

// 로그인 판은 순위표 기록으로 세므로, 이 라우트는 로그인하지 않은 플레이어만 받는다.
routerAdd(
  'POST',
  '/api/dazbeat/charts/{chartId}/guest',
  (e) => {
    const { InvalidRankingRequestError, RANKING_REJECTIONS, parseGuestPlayerRevision } = require(
      `${__hooks}/lib/ranking/dto.cjs`,
    );
    const { recordGuestPlayer } = require(`${__hooks}/lib/ranking/service.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);
    const fail = (status, code, message) => e.json(status, { status, code, message });

    if (e.auth !== null) {
      const { status, message } = RANKING_REJECTIONS.signed_in_player;
      return fail(status, 'signed_in_player', message);
    }
    let chartRevision;
    try {
      chartRevision = parseGuestPlayerRevision(e.requestInfo().body);
    } catch (error) {
      if (error instanceof InvalidRankingRequestError) {
        return fail(RANKING_REJECTIONS[error.code].status, error.code, error.message);
      }
      throw error;
    }
    recordGuestPlayer(e.app, {
      chart: e.request.pathValue('chartId'),
      chartRevision,
    });
    return e.noContent(HTTP_STATUS.noContent);
  },
  $apis.bodyLimit(4096),
);

onRecordCreate((e) => {
  const { createContext } = require(`${__hooks}/lib/context.cjs`);
  const { fillScoreChartFields } = require(`${__hooks}/lib/ranking/service.cjs`);
  fillScoreChartFields(createContext(e.app), e.record);
  e.next();
}, 'scores');
