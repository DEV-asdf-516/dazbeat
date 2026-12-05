import type PocketBase from 'pocketbase';
import type { RecordModel } from 'pocketbase';
import type { Notice } from '../data/notices.js';
import { NOTICES } from '../pbCollections.js';
import { desc, select, sortBy } from '../pbQuery.js';
import { isString } from '../typeGuards.js';
import { readRecordDateMs, readRecordField } from './recordField.js';

const NOTICE_LIMIT = 10;

export async function loadNotices(pb: PocketBase): Promise<readonly Notice[]> {
  const { items: records } = await pb.collection(NOTICES.name).getList(1, NOTICE_LIMIT, {
    ...select(NOTICES, [
      'id',
      'created',
      'titleKo',
      'titleEn',
      'titleJa',
      'bodyKo',
      'bodyEn',
      'bodyJa',
    ]),
    sort: sortBy(NOTICES, [desc('created')]),
    skipTotal: true,
  });
  const notices: Notice[] = [];
  for (const record of records) {
    try {
      notices.push(parseNoticeRecord(record));
    } catch (error) {
      console.warn('Skipping invalid notice', record.id, error);
    }
  }
  return notices;
}

function parseNoticeRecord(record: RecordModel): Notice {
  const field = (name: string): string => readRecordField(record, NOTICES.name, name, isString);
  return {
    id: field('id'),
    createdAtMs: readRecordDateMs(record, NOTICES.name, 'created'),
    title: {
      ko: field('titleKo'),
      ja: field('titleJa'),
      en: field('titleEn'),
    },
    body: {
      ko: field('bodyKo'),
      ja: field('bodyJa'),
      en: field('bodyEn'),
    },
  };
}
