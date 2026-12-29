import { and } from 'pb-query';
import type { JsvmContext } from 'pb-query/jsvm';
import { keyset } from 'pb-query/sql';
import { NOTICES } from '../../../src/pbSchema.js';
import type { NoticeCursor, NoticePage } from './dto.js';

const NOTICE_PAGE_SIZE = 10;
const NOTICE_ORDER = [NOTICES.created.desc(), NOTICES.id.desc()] as const;

export function readNoticePage(ctx: JsvmContext, cursor: NoticeCursor | null): NoticePage {
  const fetched = ctx.db
    .select(
      NOTICES.id,
      NOTICES.created,
      NOTICES.titleKo,
      NOTICES.titleEn,
      NOTICES.titleJa,
      NOTICES.bodyKo,
      NOTICES.bodyEn,
      NOTICES.bodyJa,
    )
    .from(NOTICES)
    .where(
      and(NOTICES.isPublished.eq(true), cursor === null ? undefined : keyset(NOTICE_ORDER, cursor)),
    )
    .orderBy(...NOTICE_ORDER)
    .limit(NOTICE_PAGE_SIZE + 1)
    .fetch();
  const notices = fetched.slice(0, NOTICE_PAGE_SIZE);
  const last = notices.at(-1);
  return {
    notices,
    next:
      fetched.length > NOTICE_PAGE_SIZE && last !== undefined
        ? {
            created: last.created,
            recordId: last.id,
          }
        : null,
  };
}
