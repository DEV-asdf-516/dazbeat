import { truncateUnicodeCodePoints } from '../../../src/codePoints.js';
import type { FeedbackSubmission } from '../../../src/data/feedback.js';
import type { JsvmContext } from 'pb-query/jsvm';
import { getAuthUserId } from '../jsvm.js';
import type { JsvmAuth } from '../jsvm.js';
import { deleteFeedbackBefore, saveFeedback } from './repository.js';

const USER_AGENT_MAX_LENGTH = 512;
const DAY_MS = 86_400_000;
const FEEDBACK_RETENTION_MS = 365 * DAY_MS;

export function recordFeedback(
  ctx: JsvmContext,
  auth: JsvmAuth | null,
  submission: FeedbackSubmission,
  userAgent: string,
): void {
  saveFeedback(ctx, {
    ...submission,
    userAgent: truncateUnicodeCodePoints(userAgent, USER_AGENT_MAX_LENGTH),
    userId: getAuthUserId(auth),
  });
}

export function deleteExpiredFeedback(ctx: JsvmContext, nowMs: number): void {
  deleteFeedbackBefore(ctx, nowMs - FEEDBACK_RETENTION_MS);
}
