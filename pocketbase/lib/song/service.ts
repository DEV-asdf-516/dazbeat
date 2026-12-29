import { InvalidChartError, parseChart } from '../../../src/data/chartSchema.js';
import { parseJson } from '../../../src/json.js';
import { getField, setField } from 'pb-query/jsvm';
import type { JsvmContext, NativeRecord, UnsafeRecords } from 'pb-query/jsvm';
import { CHARTS, SONGS, USERS } from '../../../src/pbSchema.js';
import type { JsvmSecurity } from '../jsvm.js';
import { InvalidChartSaveError } from './dto.js';
import type { ChartRecord } from './dto.js';
import { readChartRevision, readChartSong } from './repository.js';

export function checkChartRecord(ctx: JsvmContext, record: ChartRecord): void {
  const song = readChartSong(ctx, record.song);
  if (song === undefined) {
    throw new InvalidChartSaveError('invalid_chart', 'The chart song does not exist.');
  }
  try {
    parseChart(
      parseJson(record.data),
      {
        id: song.key,
        gameStartMs: song.gameStartMs,
        gameEndMs: song.gameEndMs,
      },
      record.difficulty,
      record.laneCount,
    );
  } catch (error) {
    if (error instanceof InvalidChartError) {
      throw new InvalidChartSaveError('invalid_chart', error.message);
    }
    throw error;
  }
}

export type ChartRevisionDecision =
  { readonly kind: 'current' } | { readonly kind: 'conflict'; readonly message: string };

export function decideChartRevision(
  tx: JsvmContext,
  chartId: string,
  baseRevision: string,
): ChartRevisionDecision {
  return readChartRevision(tx, chartId) === baseRevision
    ? { kind: 'current' }
    : {
        kind: 'conflict',
        message: 'The chart was saved by someone else since it was loaded.',
      };
}

export function fillChartRevision(
  runtime: { readonly security: Pick<JsvmSecurity, 'sha256'>; toText(raw: unknown): string },
  unsafe: UnsafeRecords,
  record: NativeRecord<typeof CHARTS>,
): void {
  setField(
    record,
    CHARTS.revision,
    runtime.security.sha256(runtime.toText(unsafe.getRaw(CHARTS, record, CHARTS.data))),
  );
}

export function fillNormalizedSongTitle(record: NativeRecord<typeof SONGS>): void {
  setField(record, SONGS.title, getField(record, SONGS.title).normalize('NFC'));
}

// superuser 의 e.auth 는 users 레코드가 아니라 isEditor 가 없다.
export function checkUnpublishedSongAccess(
  isSuperuser: boolean,
  auth: NativeRecord<typeof USERS> | null,
): boolean {
  return isSuperuser || (auth !== null && getField(auth, USERS.isEditor));
}
