import { HTTP_STATUS } from '../../../src/httpStatus.js';
import type { NoticesRecord } from '../../../src/pbSchema.js';
import { MAX_CURSOR_LENGTH, parseCursorValues } from '../cursor.js';

type NoticeListRejectionCode = 'invalid_request';

export const NOTICE_LIST_REJECTIONS: Record<NoticeListRejectionCode, { status: number }> = {
  invalid_request: { status: HTTP_STATUS.badRequest },
};

export class InvalidNoticeListError extends Error {
  override readonly name = 'InvalidNoticeListError';

  constructor(
    readonly code: NoticeListRejectionCode,
    message: string,
  ) {
    super(message);
  }
}

export interface NoticeListInput {
  readonly afterCreated: unknown;
  readonly afterId: unknown;
}

export interface NoticeCursor {
  readonly created: string;
  readonly id: string;
}

export type NoticeListItem = Pick<
  NoticesRecord,
  'id' | 'created' | 'titleKo' | 'titleEn' | 'titleJa' | 'bodyKo' | 'bodyEn' | 'bodyJa'
>;

export interface NoticePage {
  readonly notices: readonly NoticeListItem[];
  readonly next: { readonly created: string; readonly recordId: string } | null;
}

export function parseNoticeListInput({
  afterCreated,
  afterId,
}: NoticeListInput): NoticeCursor | null {
  const cursor = parseCursorValues(afterCreated, afterId);
  if (cursor === undefined) {
    throw new InvalidNoticeListError(
      'invalid_request',
      `afterCreated and afterId must both be non-empty strings of at most ${MAX_CURSOR_LENGTH} characters.`,
    );
  }
  return cursor === null
    ? null
    : {
        created: cursor.value,
        id: cursor.id,
      };
}
