/// <reference path="../pb_data/types.d.ts" />
// 마이그레이션의 app.save() 도 모델 훅을 거치므로 전체 검증은 요청 훅에서 한다.
onRecordCreateRequest((e) => {
  const { createContext, createUnsafeRecords } = require(`${__hooks}/lib/context.cjs`);
  const { checkChartRecord } = require(`${__hooks}/lib/song/service.cjs`);
  const { CHART_SAVE_REJECTIONS, InvalidChartSaveError, parseChartRecord } = require(
    `${__hooks}/lib/song/dto.cjs`,
  );
  try {
    checkChartRecord(
      createContext(e.app),
      parseChartRecord({ toText: toString }, createUnsafeRecords(e.app), e.record),
    );
  } catch (error) {
    if (error instanceof InvalidChartSaveError) {
      const { status, field } = CHART_SAVE_REJECTIONS[error.code];
      throw new ApiError(status, error.message, {
        [field]: new ValidationError(error.code, error.message),
      });
    }
    throw error;
  }
  e.next();
}, 'charts');

onRecordUpdateRequest((e) => {
  const { createContext, createUnsafeRecords } = require(`${__hooks}/lib/context.cjs`);
  const { checkChartRecord, decideChartRevision } = require(`${__hooks}/lib/song/service.cjs`);
  const {
    CHART_SAVE_REJECTIONS,
    InvalidChartSaveError,
    parseBaseRevision,
    parseChartRecord,
  } = require(`${__hooks}/lib/song/dto.cjs`);
  const reject = (code, message) => {
    const { status, field } = CHART_SAVE_REJECTIONS[code];
    return new ApiError(status, message, {
      [field]: new ValidationError(code, message),
    });
  };
  // superuser 수정은 운영 작업이라 기준 revision 없이 저장한다.
  const isSuperuser = e.hasSuperuserAuth();
  let baseRevision;
  try {
    baseRevision = isSuperuser ? undefined : parseBaseRevision(e.requestInfo().body.baseRevision);
    checkChartRecord(
      createContext(e.app),
      parseChartRecord({ toText: toString }, createUnsafeRecords(e.app), e.record),
    );
  } catch (error) {
    if (error instanceof InvalidChartSaveError) {
      throw reject(error.code, error.message);
    }
    throw error;
  }
  if (isSuperuser) {
    e.next();
    return;
  }
  // 비교와 저장을 한 트랜잭션에 묶어, 같은 기준으로 동시에 저장하면 하나만 통과한다.
  e.app.runInTransaction((txApp) => {
    const decision = decideChartRevision(createContext(txApp), e.record.id, baseRevision);
    if (decision.kind === 'conflict') {
      throw reject('chart_revision_conflict', decision.message);
    }
    e.app = txApp;
    e.next();
  });
}, 'charts');

// revision 은 저장된 채보 data 의 해시다. 요청 본문으로 위조할 수 없도록 저장할 때마다 다시 계산한다.
onRecordCreate((e) => {
  const { createUnsafeRecords } = require(`${__hooks}/lib/context.cjs`);
  const { fillChartRevision } = require(`${__hooks}/lib/song/service.cjs`);
  fillChartRevision(
    { security: $security, toText: toString },
    createUnsafeRecords(e.app),
    e.record,
  );
  e.next();
}, 'charts');

onRecordUpdate((e) => {
  const { createUnsafeRecords } = require(`${__hooks}/lib/context.cjs`);
  const { fillChartRevision } = require(`${__hooks}/lib/song/service.cjs`);
  fillChartRevision(
    { security: $security, toText: toString },
    createUnsafeRecords(e.app),
    e.record,
  );
  e.next();
}, 'charts');

// 어떤 경로로 고쳐도 scores 의 복제 값이 함께 바뀌도록 모델 훅에서 같은 트랜잭션으로 묶는다.
onRecordUpdate((e) => {
  const { createContext } = require(`${__hooks}/lib/context.cjs`);
  const { hasChangedScoreChartFields, saveScoreChartFields } = require(
    `${__hooks}/lib/ranking/repository.cjs`,
  );
  if (!hasChangedScoreChartFields(e.record.original(), e.record)) {
    e.next();
    return;
  }
  e.app.runInTransaction((txApp) => {
    e.app = txApp;
    e.next();
    saveScoreChartFields(createContext(txApp), e.record);
  });
}, 'charts');
