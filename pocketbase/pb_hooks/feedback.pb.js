/// <reference path="../pb_data/types.d.ts" />

routerAdd(
  'POST',
  '/api/dazbeat/feedback',
  (e) => {
    const { FEEDBACK_REJECTIONS, InvalidFeedbackRequestError, parseFeedbackRequest } = require(
      `${__hooks}/lib/feedback/dto.cjs`,
    );
    const { recordFeedback } = require(`${__hooks}/lib/feedback/service.cjs`);
    const { HTTP_STATUS } = require(`${__hooks}/lib/pbQuery.cjs`);
    const fail = (status, code, message) => e.json(status, { status, code, message });

    let submission;
    try {
      submission = parseFeedbackRequest(e.requestInfo().body);
    } catch (error) {
      if (error instanceof InvalidFeedbackRequestError) {
        return fail(FEEDBACK_REJECTIONS[error.code].status, error.code, error.message);
      }
      throw error;
    }
    recordFeedback(
      { Record, DynamicModel, arrayOf, dbx: $dbx },
      e.app,
      e.auth,
      submission,
      e.request.header.get('User-Agent'),
    );
    return e.noContent(HTTP_STATUS.noContent);
  },
  $apis.bodyLimit(16384),
);

cronAdd('dazbeatFeedbackRetention', '30 19 * * *', () => {
  const { deleteExpiredFeedback } = require(`${__hooks}/lib/feedback/service.cjs`);
  deleteExpiredFeedback({ Record, DynamicModel, arrayOf, dbx: $dbx }, $app, Date.now());
});
