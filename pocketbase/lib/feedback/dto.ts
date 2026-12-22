import {
  FEEDBACK_BODY_MAX_LENGTH,
  FEEDBACK_KINDS,
  FEEDBACK_RENDERERS,
} from '../../../src/data/feedback.js';
import { countUnicodeCodePoints } from '../../../src/codePoints.js';
import type { FeedbackSubmission } from '../../../src/data/feedback.js';
import { HTTP_STATUS } from '../../../src/httpStatus.js';
import { isInRange } from '../../../src/range.js';
import { isOneOf, isRecord, isString } from '../../../src/typeGuards.js';

const APP_VERSION_MAX_LENGTH = 40;

const isFeedbackKind = isOneOf(FEEDBACK_KINDS);
const isFeedbackRenderer = isOneOf(FEEDBACK_RENDERERS);

type FeedbackRejectionCode = 'feedback_request_invalid' | 'feedback_body_invalid';

export const FEEDBACK_REJECTIONS: Record<
  FeedbackRejectionCode,
  { status: number; message: string }
> = {
  feedback_request_invalid: {
    status: HTTP_STATUS.badRequest,
    message: `kind, renderer and an appVersion of 1 to ${APP_VERSION_MAX_LENGTH} characters are required.`,
  },
  feedback_body_invalid: {
    status: HTTP_STATUS.badRequest,
    message: `body must have 1 to ${FEEDBACK_BODY_MAX_LENGTH} characters besides spaces.`,
  },
};

export class InvalidFeedbackRequestError extends Error {
  override readonly name = 'InvalidFeedbackRequestError';

  constructor(readonly code: FeedbackRejectionCode) {
    super(FEEDBACK_REJECTIONS[code].message);
  }
}

export function parseFeedbackRequest(body: unknown): FeedbackSubmission {
  if (!isRecord(body)) {
    throw new InvalidFeedbackRequestError('feedback_request_invalid');
  }
  const { kind, renderer, appVersion, body: text } = body;
  if (
    !isFeedbackKind(kind) ||
    !isFeedbackRenderer(renderer) ||
    !isString(appVersion) ||
    !isInRange(countUnicodeCodePoints(appVersion), 1, APP_VERSION_MAX_LENGTH)
  ) {
    throw new InvalidFeedbackRequestError('feedback_request_invalid');
  }
  if (
    !isString(text) ||
    text.trim().length === 0 ||
    countUnicodeCodePoints(text) > FEEDBACK_BODY_MAX_LENGTH
  ) {
    throw new InvalidFeedbackRequestError('feedback_body_invalid');
  }
  return {
    kind,
    body: text,
    appVersion,
    renderer,
  };
}
