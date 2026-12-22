import { createFiles } from 'pb-query/sdk';
import type PocketBase from 'pocketbase';
import type { RecordModel } from 'pocketbase';
import { z } from 'zod';
import { parseOrThrow } from '../data/parseIssue.js';
import { CHART_LEVELS, DIFFICULTIES, SONG_CATEGORIES, ZODIACS } from '../data/songs.js';
import type {
  Song,
  SongBatch,
  SongBatchCursor,
  SongCharts,
  SongQuery,
  SongScope,
} from '../data/songs.js';
import { SONGS } from '../pbSchema.js';
import { LANE_COUNTS } from '../rhythm/lanes.js';
import { isFiniteNumber, isOneOf, isString } from '../typeGuards.js';
import { sendApiRequest } from './apiRequest.js';
import { readRecordField } from './recordField.js';

const SONG_SEARCH_PATH = '/api/dazbeat/songs/search';

const isCategory = isOneOf(SONG_CATEGORIES);
const isZodiac = isOneOf(ZODIACS);

const songCharts = z.array(
  z.object({
    id: z.string(),
    difficulty: z.enum(DIFFICULTIES),
    laneCount: z.literal(LANE_COUNTS),
    level: z.literal(CHART_LEVELS),
  }),
);

const songSearchResponse = z.object({
  items: z.array(
    z.looseObject({
      id: z.string(),
      collectionId: z.string(),
      collectionName: z.string(),
    }),
  ),
  next: z
    .object({
      releasedOn: z.string(),
      recordId: z.string(),
    })
    .nullable(),
});

function isCredit(value: unknown): value is string[] | null {
  return value === null || (Array.isArray(value) && value.every(isString));
}

function readCharts(record: RecordModel): SongCharts {
  const charts: SongCharts = {};
  parseOrThrow(songCharts, record['charts'], 'charts', `songs record ${record.id}`).forEach(
    ({ id, difficulty, laneCount, level }) =>
      (charts[laneCount] = {
        ...charts[laneCount],
        [difficulty]: {
          id,
          level,
        },
      }),
  );
  return charts;
}

function parseSongRecord(pb: PocketBase, record: RecordModel): Song {
  const credit = readRecordField(record, 'songs', 'credit', isCredit);
  const previewStartMs = readRecordField(record, 'songs', 'previewStartMs', isFiniteNumber);
  return {
    id: readRecordField(record, 'songs', 'key', isString),
    title: readRecordField(record, 'songs', 'title', isString),
    category: readRecordField(record, 'songs', 'category', isCategory),
    youtubeVideoId: readRecordField(record, 'songs', 'youtubeVideoId', isString),
    jacketUrl: createFiles(pb).url(
      SONGS,
      record,
      SONGS.jacket,
      readRecordField(record, 'songs', 'jacket', isString),
    ),
    accentColor: readRecordField(record, 'songs', 'accentColor', isFiniteNumber),
    constellation: readRecordField(record, 'songs', 'constellation', isZodiac),
    gameStartMs: readRecordField(record, 'songs', 'gameStartMs', isFiniteNumber),
    gameEndMs: readRecordField(record, 'songs', 'gameEndMs', isFiniteNumber),
    charts: readCharts(record),
    ...(previewStartMs === 0 ? {} : { previewStartMs }),
    ...(credit === null ? {} : { credit }),
  };
}

export async function loadSongBatch(
  pb: PocketBase,
  scope: SongScope,
  query: SongQuery,
  cursor: SongBatchCursor | null,
): Promise<SongBatch> {
  // SDK 자동 취소는 같은 경로의 다른 feed 요청까지 취소하므로 끈다.
  const response = await sendApiRequest(
    pb,
    SONG_SEARCH_PATH,
    {
      method: 'GET',
      requestKey: null,
      query: {
        ...(query.title === '' ? {} : { title: query.title }),
        ...(query.category === 'all' ? {} : { category: query.category }),
        ...(scope === 'all' ? { scope: 'all' } : {}),
        laneCount: query.level?.laneCount,
        minLevel: query.level?.min,
        maxLevel: query.level?.max,
        afterReleasedOn: cursor?.releasedOn,
        afterId: cursor?.recordId,
      },
    },
    songSearchResponse,
    (error) => error,
  );
  return {
    songs: response.items.map((record) => parseSongRecord(pb, record)),
    next: response.next,
  };
}
