import { createContext, getField, setField } from 'pb-query/jsvm';
import type { NativeRecord } from 'pb-query/jsvm';
import { requireDefined } from '../../../../src/invariant.js';
import { PLAY_RESULTS } from '../../../../src/pbSchema.js';
import type { JsvmApp } from '../../jsvm.js';
import { parseReviewUpdate } from '../dto.js';
import type { ReviewDecision } from '../dto.js';
import { findPlayResultRecord, parsePlayResultRecord, savePlayReview } from '../repository.js';
import { readCurrentChart } from '../../session/repository.js';
import { applyApprovedPlay } from './approve.js';

export type PlayDecision = { readonly kind: 'decided' } | { readonly kind: 'alreadyReviewed' };

export function fillReviewUpdate(
  original: NativeRecord<typeof PLAY_RESULTS>,
  record: NativeRecord<typeof PLAY_RESULTS>,
): { readonly decision: ReviewDecision; readonly note: string } | undefined {
  const readReviewFields = (source: NativeRecord<typeof PLAY_RESULTS>) => ({
    reviewStatus: getField(source, PLAY_RESULTS.reviewStatus),
    reviewNote: getField(source, PLAY_RESULTS.reviewNote),
  });
  const update = parseReviewUpdate(readReviewFields(original), readReviewFields(record));
  if (update === undefined) {
    return undefined;
  }
  setField(record, PLAY_RESULTS.reviewNote, update.note);
  return update;
}

/** 플레이 레코드의 상태 저장은 호출자가 같은 트랜잭션에서 한다. */
export function applyPlayDecision(
  txApp: JsvmApp,
  request: {
    readonly playId: string;
    readonly decision: ReviewDecision;
    readonly note: string;
    readonly reviewer: { readonly id: string; readonly email: string };
  },
): PlayDecision {
  const { playId, decision } = request;
  const tx = createContext(txApp);
  // 요청이 읽은 레코드가 아니라 트랜잭션 안에서 다시 읽어, 동시에 결정해도 하나만 통과한다.
  const record = requireDefined(findPlayResultRecord(tx, playId), 'Play result is missing', playId);
  if (getField(record, PLAY_RESULTS.reviewStatus) !== 'pending') {
    return { kind: 'alreadyReviewed' };
  }
  savePlayReview(tx, {
    playResult: playId,
    decision,
    reviewerId: request.reviewer.id,
    reviewerEmail: request.reviewer.email,
    note: request.note,
  });
  if (decision === 'rejected') {
    return { kind: 'decided' };
  }
  const play = parsePlayResultRecord(record);
  applyApprovedPlay(tx, {
    ...play,
    chart: {
      ...play.chart,
      // 지워진 채보는 현재 상태가 없다.
      current: readCurrentChart(tx, play.chart.id) ?? null,
    },
  });
  return { kind: 'decided' };
}
