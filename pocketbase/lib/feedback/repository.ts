import type { FeedbackSubmission } from '../../../src/data/feedback.js';
import type { JsvmContext } from 'pb-query/jsvm';
import { FEEDBACK } from '../../../src/pbSchema.js';
import { formatDbDate } from '../jsvm.js';

export function saveFeedback(
  ctx: JsvmContext,
  feedback: FeedbackSubmission & {
    readonly userAgent: string;
    readonly userId: string | null;
  },
): void {
  ctx.records.create(
    FEEDBACK,
    {
      kind: feedback.kind,
      body: feedback.body,
      appVersion: feedback.appVersion,
      userAgent: feedback.userAgent,
      renderer: feedback.renderer,
      user: feedback.userId ?? '',
    },
    { returning: 'none' },
  );
}

export function deleteFeedbackBefore(ctx: JsvmContext, cutoffAtMs: number): void {
  ctx.db
    .deleteFrom(FEEDBACK)
    .where(FEEDBACK.created.lte(formatDbDate(cutoffAtMs)))
    .execute();
}
