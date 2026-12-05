import { truncateUnicodeCodePoints } from '../../../src/codePoints.js';
import type { FeedbackSubmission } from '../../../src/data/feedback.js';
import { getAuthUserId } from '../jsvm.js';
import type { DbApp, JsvmApp, JsvmAuth, JsvmRuntime } from '../jsvm.js';
import { deleteFeedbackBefore, saveFeedback } from './repository.js';

const USER_AGENT_MAX_LENGTH = 512;
const DAY_MS = 86_400_000;
const FEEDBACK_RETENTION_MS = 365 * DAY_MS;

export function recordFeedback(
  runtime: Pick<JsvmRuntime, 'Record'>,
  app: JsvmApp,
  auth: JsvmAuth | null,
  submission: FeedbackSubmission,
  userAgent: string,
): void {
  saveFeedback(runtime, app, {
    ...submission,
    userAgent: truncateUnicodeCodePoints(userAgent, USER_AGENT_MAX_LENGTH),
    userId: getAuthUserId(auth),
  });
}

export function deleteExpiredFeedback(
  runtime: Pick<JsvmRuntime, 'dbx'>,
  app: DbApp,
  nowMs: number,
): void {
  deleteFeedbackBefore(runtime, app, nowMs - FEEDBACK_RETENTION_MS);
}
