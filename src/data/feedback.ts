export const FEEDBACK_KINDS = ['bug', 'improvement', 'other'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

export const FEEDBACK_RENDERERS = ['webgl', 'canvas'] as const;
export type FeedbackRenderer = (typeof FEEDBACK_RENDERERS)[number];

export const FEEDBACK_BODY_MAX_LENGTH = 1000;

export interface FeedbackSubmission {
  readonly kind: FeedbackKind;
  readonly body: string;
  readonly appVersion: string;
  readonly renderer: FeedbackRenderer;
}
