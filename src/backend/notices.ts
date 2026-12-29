import type PocketBase from 'pocketbase';
import { z } from 'zod';
import type { Notice, NoticeCursor, NoticePage } from '../data/notices.js';
import { NOTICES } from '../pbSchema.js';
import { isString } from '../typeGuards.js';
import { sendApiRequest } from './apiRequest.js';
import { readRecordDateMs, readRecordField } from './recordField.js';
import type { RecordFields } from './recordField.js';

const NOTICE_LIST_PATH = '/api/dazbeat/notices';

const noticeListResponse = z.object({
  items: z.array(z.looseObject({ id: z.string() })),
  next: z
    .object({
      created: z.string(),
      recordId: z.string(),
    })
    .nullable(),
});

export async function loadNoticePage(
  pb: PocketBase,
  cursor: NoticeCursor | null,
): Promise<NoticePage> {
  const response = await sendApiRequest(
    pb,
    NOTICE_LIST_PATH,
    {
      method: 'GET',
      query: {
        afterCreated: cursor?.created,
        afterId: cursor?.recordId,
      },
    },
    noticeListResponse,
    (error) => error,
  );
  const notices: Notice[] = [];
  for (const record of response.items) {
    try {
      notices.push(parseNoticeRecord(record));
    } catch (error) {
      console.warn('Skipping invalid notice', record.id, error);
    }
  }
  return {
    notices,
    next: response.next,
  };
}

function parseNoticeRecord(record: RecordFields): Notice {
  return {
    id: readRecordField(record, NOTICES.id, isString),
    createdAtMs: readRecordDateMs(record, NOTICES.created),
    title: {
      ko: readRecordField(record, NOTICES.titleKo, isString),
      ja: readRecordField(record, NOTICES.titleJa, isString),
      en: readRecordField(record, NOTICES.titleEn, isString),
    },
    body: {
      ko: readRecordField(record, NOTICES.bodyKo, isString),
      ja: readRecordField(record, NOTICES.bodyJa, isString),
      en: readRecordField(record, NOTICES.bodyEn, isString),
    },
  };
}
