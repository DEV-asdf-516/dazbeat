import { CHART_LEVELS, DIFFICULTIES, SONG_CATEGORIES } from '../../../src/data/songs.js';
import type { SongCategory, SongLevelQuery, SongScope } from '../../../src/data/songs.js';
import { countUnicodeCodePoints } from '../../../src/codePoints.js';
import { HTTP_STATUS } from '../../../src/httpStatus.js';
import { getField } from 'pb-query/jsvm';
import type { NativeRecord, UnsafeRecords } from 'pb-query/jsvm';
import { CHARTS, USERS } from '../../../src/pbSchema.js';
import type { SongsRecord } from '../../../src/pbSchema.js';
import { isInRange } from '../../../src/range.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import { isOneOf, isString } from '../../../src/typeGuards.js';
import { MAX_CURSOR_LENGTH, parseCursorValues } from '../cursor.js';

const MAX_TITLE_LENGTH = 100;
// 1~2 문자는 trigram 이 만들어지지 않아 FTS 로 찾을 수 없다.
const MAX_PREFIX_LENGTH = 2;

const isCategory = isOneOf(SONG_CATEGORIES);
const isDifficulty = isOneOf(DIFFICULTIES);
const isLaneCount = isOneOf(LANE_COUNTS);
const isChartLevel = isOneOf(CHART_LEVELS);

type SongSearchRejectionCode = 'invalid_request' | 'editor_required';

export const SONG_SEARCH_REJECTIONS: Record<SongSearchRejectionCode, { status: number }> = {
  invalid_request: { status: HTTP_STATUS.badRequest },
  editor_required: { status: HTTP_STATUS.forbidden },
};

export class InvalidSongSearchError extends Error {
  override readonly name = 'InvalidSongSearchError';

  constructor(
    readonly code: SongSearchRejectionCode,
    message: string,
  ) {
    super(message);
  }
}

export type ChartSaveRejectionCode =
  'invalid_chart' | 'invalid_level' | 'base_revision_required' | 'chart_revision_conflict';

export const CHART_SAVE_REJECTIONS: Record<
  ChartSaveRejectionCode,
  { status: number; field: string }
> = {
  invalid_chart: {
    status: HTTP_STATUS.badRequest,
    field: 'data',
  },
  invalid_level: {
    status: HTTP_STATUS.badRequest,
    field: 'level',
  },
  base_revision_required: {
    status: HTTP_STATUS.badRequest,
    field: 'baseRevision',
  },
  chart_revision_conflict: {
    status: HTTP_STATUS.conflict,
    field: 'baseRevision',
  },
};

export class InvalidChartSaveError extends Error {
  override readonly name = 'InvalidChartSaveError';

  constructor(
    readonly code: Exclude<ChartSaveRejectionCode, 'chart_revision_conflict'>,
    message: string,
  ) {
    super(message);
  }
}

export interface ChartRecord {
  readonly song: string;
  readonly difficulty: Difficulty;
  readonly laneCount: LaneCount;
  readonly data: string;
  readonly level: number;
}

export function parseChartRecord(
  runtime: { toText(raw: unknown): string },
  unsafe: UnsafeRecords,
  record: NativeRecord<typeof CHARTS>,
): ChartRecord {
  const difficulty = getField(record, CHARTS.difficulty);
  const laneCount = Math.trunc(getField(record, CHARTS.laneCount));
  const level = getField(record, CHARTS.level);
  if (!isDifficulty(difficulty)) {
    throw new InvalidChartSaveError(
      'invalid_chart',
      `difficulty must be one of ${DIFFICULTIES.join(', ')}.`,
    );
  }
  if (!isLaneCount(laneCount)) {
    throw new InvalidChartSaveError(
      'invalid_chart',
      `laneCount must be one of ${LANE_COUNTS.join(', ')}.`,
    );
  }
  if (!isChartLevel(level)) {
    throw new InvalidChartSaveError(
      'invalid_level',
      `level must be one of ${CHART_LEVELS.join(', ')}.`,
    );
  }
  return {
    song: getField(record, CHARTS.song),
    difficulty,
    laneCount,
    data: runtime.toText(unsafe.getRaw(CHARTS, record, CHARTS.data)),
    level,
  };
}

export function parseBaseRevision(value: unknown): string {
  if (!isString(value) || value === '') {
    throw new InvalidChartSaveError(
      'base_revision_required',
      'baseRevision must be a non-empty string.',
    );
  }
  return value;
}

// superuser 의 e.auth 는 users 레코드가 아니라 isEditor 가 없다.
export function canListUnpublishedSongs(
  isSuperuser: boolean,
  auth: NativeRecord<typeof USERS> | null,
): boolean {
  return isSuperuser || (auth !== null && getField(auth, USERS.isEditor));
}

export interface SongSearchInput {
  readonly title: unknown;
  readonly category: unknown;
  readonly afterReleasedOn: unknown;
  readonly afterId: unknown;
  readonly scope: unknown;
  readonly laneCount: unknown;
  readonly minLevel: unknown;
  readonly maxLevel: unknown;
  readonly canListUnpublished: boolean;
}

export interface TitleSearch {
  readonly kind: 'prefix' | 'contains';
  readonly term: string;
}

export interface SongSearchCursor {
  readonly releasedOn: string;
  readonly id: string;
}

export interface SongSearchRequest {
  readonly title: TitleSearch | null;
  readonly category: SongCategory | null;
  readonly cursor: SongSearchCursor | null;
  readonly scope: SongScope;
  readonly level: SongLevelQuery | null;
}

export function parseSongSearchInput(input: SongSearchInput): SongSearchRequest {
  return {
    title: parseTitle(input.title),
    category: parseCategory(input.category),
    cursor: parseCursor(input.afterReleasedOn, input.afterId),
    scope: parseScope(input.scope, input.canListUnpublished),
    level: parseLevel(input.laneCount, input.minLevel, input.maxLevel),
  };
}

function parseTitle(value: unknown): TitleSearch | null {
  if (value === undefined) {
    return null;
  }
  if (!isString(value)) {
    throw new InvalidSongSearchError('invalid_request', 'title must be a string.');
  }
  // 저장된 제목과 같은 NFC 로 맞춰야 조합형으로 입력한 검색어도 찾는다.
  const term = value.normalize('NFC').trim();
  const termLength = countUnicodeCodePoints(term);
  if (!isInRange(termLength, 1, MAX_TITLE_LENGTH)) {
    throw new InvalidSongSearchError(
      'invalid_request',
      `title must be 1 to ${MAX_TITLE_LENGTH} characters.`,
    );
  }
  return {
    kind: termLength <= MAX_PREFIX_LENGTH ? 'prefix' : 'contains',
    term,
  };
}

function parseCategory(value: unknown): SongCategory | null {
  if (value === undefined) {
    return null;
  }
  if (!isCategory(value)) {
    throw new InvalidSongSearchError(
      'invalid_request',
      `category must be one of ${SONG_CATEGORIES.join(', ')}.`,
    );
  }
  return value;
}

// 명시적 published 는 받지 않는다. 생략과 all 두 가지만 허용한다(사용자 결정).
function parseScope(value: unknown, canListUnpublished: boolean): SongScope {
  if (value === undefined) {
    return 'published';
  }
  if (value !== 'all') {
    throw new InvalidSongSearchError('invalid_request', 'scope must be omitted or all.');
  }
  if (!canListUnpublished) {
    throw new InvalidSongSearchError(
      'editor_required',
      'Listing unpublished songs requires an editor.',
    );
  }
  return value;
}

function parseCursor(releasedOn: unknown, id: unknown): SongSearchCursor | null {
  const cursor = parseCursorValues(releasedOn, id);
  if (cursor === undefined) {
    throw new InvalidSongSearchError(
      'invalid_request',
      `afterReleasedOn and afterId must both be non-empty strings of at most ${MAX_CURSOR_LENGTH} characters.`,
    );
  }
  return cursor === null
    ? null
    : {
        releasedOn: cursor.value,
        id: cursor.id,
      };
}

function parseLevel(
  laneCount: unknown,
  minLevel: unknown,
  maxLevel: unknown,
): SongLevelQuery | null {
  if (laneCount === undefined && minLevel === undefined && maxLevel === undefined) {
    return null;
  }
  if (!isString(laneCount) || !isString(minLevel) || !isString(maxLevel)) {
    throw new InvalidSongSearchError(
      'invalid_request',
      'laneCount, minLevel and maxLevel must all be given.',
    );
  }
  const lanes = Number(laneCount);
  if (!isLaneCount(lanes)) {
    throw new InvalidSongSearchError(
      'invalid_request',
      `laneCount must be one of ${LANE_COUNTS.join(', ')}.`,
    );
  }
  const min = Number(minLevel);
  const max = Number(maxLevel);
  if (!isChartLevel(min) || !isChartLevel(max)) {
    throw new InvalidSongSearchError(
      'invalid_request',
      `minLevel and maxLevel must be one of ${CHART_LEVELS.join(', ')}.`,
    );
  }
  if (min > max) {
    throw new InvalidSongSearchError('invalid_request', 'minLevel must not exceed maxLevel.');
  }
  return {
    laneCount: lanes,
    min,
    max,
  };
}

export interface SongSearchChart {
  readonly id: string;
  readonly difficulty: string;
  readonly laneCount: number;
  readonly level: number;
}

export interface SongSearchItem extends Pick<
  SongsRecord,
  | 'id'
  | 'key'
  | 'title'
  | 'category'
  | 'releasedOn'
  | 'youtubeVideoId'
  | 'jacket'
  | 'accentColor'
  | 'constellation'
  | 'gameStartMs'
  | 'gameEndMs'
  | 'previewStartMs'
> {
  readonly collectionId: string;
  readonly collectionName: string;
  readonly credit: unknown;
  readonly charts: readonly SongSearchChart[];
}

export interface SongSearchPage {
  readonly songs: readonly SongSearchItem[];
  readonly hasMore: boolean;
}
