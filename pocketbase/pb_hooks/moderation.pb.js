/// <reference path="../pb_data/types.d.ts" />
// 검토는 PocketBase 대시보드에서 superuser 가 play_results 의 reviewStatus 와 reviewNote 를 고쳐 한다.
// play_results 는 서버 전용이라 이 요청 훅에는 superuser 만 들어온다.
onRecordUpdateRequest((e) => {
  const { InvalidModerationRequestError, MODERATION_REJECTIONS } = require(
    `${__hooks}/lib/review/dto.cjs`,
  );
  const { fillReviewUpdate, applyPlayDecision } = require(
    `${__hooks}/lib/review/service/moderate.cjs`,
  );
  const { createContext } = require(`${__hooks}/lib/context.cjs`);
  const { parseReviewerRecord } = require(`${__hooks}/lib/review/repository.cjs`);
  const toApiError = (code) => {
    const { status, field, message } = MODERATION_REJECTIONS[code];
    return new ApiError(status, message, { [field]: new ValidationError(code, message) });
  };

  let update;
  try {
    update = fillReviewUpdate(e.record.original(), e.record);
  } catch (error) {
    if (error instanceof InvalidModerationRequestError) {
      throw toApiError(error.code);
    }
    throw error;
  }
  if (update === undefined) {
    e.next();
    return;
  }
  // 결정과 감사 이력, 점수와 업적 반영, 상태 저장을 한 트랜잭션에 묶는다.
  let decided;
  e.app.runInTransaction((txApp) => {
    decided = applyPlayDecision(createContext(txApp), {
      playId: e.record.id,
      decision: update.decision,
      note: update.note,
      reviewer: parseReviewerRecord(e.auth),
    });
    if (decided.kind === 'decided') {
      e.app = txApp;
      e.next();
    }
  });
  if (decided.kind === 'alreadyReviewed') {
    throw toApiError('already_reviewed');
  }
}, 'play_results');
