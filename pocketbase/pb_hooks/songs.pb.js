/// <reference path="../pb_data/types.d.ts" />

// 제목 검색은 코드 포인트를 비교하므로 분해형(NFD) 제목은 조합형 검색어에 걸리지 않는다. NFC 로 저장한다.
onRecordCreate((e) => {
  const { fillNormalizedSongTitle } = require(`${__hooks}/lib/song/service.cjs`);
  fillNormalizedSongTitle(e.record);
  e.next();
}, 'songs');

onRecordUpdate((e) => {
  const { fillNormalizedSongTitle } = require(`${__hooks}/lib/song/service.cjs`);
  fillNormalizedSongTitle(e.record);
  e.next();
}, 'songs');

routerAdd('GET', '/api/dazbeat/songs/search', (e) => {
  const {
    canListUnpublishedSongs,
    parseSongSearchInput,
    InvalidSongSearchError,
    SONG_SEARCH_REJECTIONS,
  } = require(`${__hooks}/lib/song/dto.cjs`);
  const { readSongSearchPage } = require(`${__hooks}/lib/song/repository.cjs`);
  const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);
  const fail = (status, code, message) => e.json(status, { status, code, message });

  const requestInfo = e.requestInfo();
  const { title, category, afterReleasedOn, afterId, scope, laneCount, minLevel, maxLevel } =
    requestInfo.query;
  let request;
  try {
    request = parseSongSearchInput({
      title,
      category,
      afterReleasedOn,
      afterId,
      scope,
      laneCount,
      minLevel,
      maxLevel,
      canListUnpublished: canListUnpublishedSongs(requestInfo.hasSuperuserAuth(), e.auth),
    });
  } catch (error) {
    if (error instanceof InvalidSongSearchError) {
      return fail(SONG_SEARCH_REJECTIONS[error.code].status, error.code, error.message);
    }
    throw error;
  }

  const { songs, hasMore } = readSongSearchPage(e.app, request);
  const last = songs[songs.length - 1];
  const next = hasMore ? { releasedOn: last.releasedOn, recordId: last.id } : null;
  return e.json(HTTP_STATUS.ok, { items: songs, next });
});
