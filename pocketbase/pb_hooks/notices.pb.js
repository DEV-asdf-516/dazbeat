/// <reference path="../pb_data/types.d.ts" />

routerAdd('GET', '/api/dazbeat/notices', (e) => {
  const { parseNoticeListInput, InvalidNoticeListError, NOTICE_LIST_REJECTIONS } = require(
    `${__hooks}/lib/notice/dto.cjs`,
  );
  const { readNoticePage } = require(`${__hooks}/lib/notice/repository.cjs`);
  const { createContext } = require(`${__hooks}/lib/context.cjs`);
  const { HTTP_STATUS } = require(`${__hooks}/lib/httpStatus.cjs`);
  const fail = (status, code, message) => e.json(status, { status, code, message });

  const { afterCreated, afterId } = e.requestInfo().query;
  let cursor;
  try {
    cursor = parseNoticeListInput({ afterCreated, afterId });
  } catch (error) {
    if (error instanceof InvalidNoticeListError) {
      return fail(NOTICE_LIST_REJECTIONS[error.code].status, error.code, error.message);
    }
    throw error;
  }

  const { notices, hasMore } = readNoticePage(createContext(e.app), cursor);
  const last = notices[notices.length - 1];
  const next = hasMore ? { created: last.created, recordId: last.id } : null;
  return e.json(HTTP_STATUS.ok, { items: notices, next });
});
