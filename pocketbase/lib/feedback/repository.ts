import type { FeedbackSubmission } from '../../../src/data/feedback.js';
import { FEEDBACK } from '../../../src/pbCollections.js';
import { column } from '../../../src/pbSql.js';
import { formatDbDate, saveRecord } from '../jsvm.js';
import type { DbApp, JsvmApp, JsvmRuntime } from '../jsvm.js';

export function saveFeedback(
  runtime: Pick<JsvmRuntime, 'Record'>,
  app: JsvmApp,
  feedback: FeedbackSubmission & {
    readonly userAgent: string;
    readonly userId: string | null;
  },
): void {
  saveRecord(runtime, app, FEEDBACK.name, {
    kind: feedback.kind,
    body: feedback.body,
    appVersion: feedback.appVersion,
    userAgent: feedback.userAgent,
    renderer: feedback.renderer,
    user: feedback.userId ?? '',
  });
}

export function deleteFeedbackBefore(
  runtime: Pick<JsvmRuntime, 'dbx'>,
  app: DbApp,
  cutoffMs: number,
): void {
  const { dbx } = runtime;
  app
    .db()
    .delete(FEEDBACK.name, dbx.between(column(FEEDBACK, 'created'), '', formatDbDate(cutoffMs)))
    .execute();
}
