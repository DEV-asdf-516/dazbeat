import { createRecords } from 'pb-query/sdk';
import { ClientResponseError } from 'pocketbase';
import type PocketBase from 'pocketbase';
import { parseChart } from '../data/chartSchema.js';
import { CHART_LEVELS } from '../data/songs.js';
import type { ChartLevel, ChartRef, Song } from '../data/songs.js';
import { HTTP_STATUS } from '../httpStatus.js';
import { requireDefined } from '../invariant.js';
import { CHARTS, SONGS } from '../pbSchema.js';
import type { Chart, Difficulty, LaneCount } from '../rhythm/types.js';
import { isOneOf, isString } from '../typeGuards.js';
import { readRecordField } from './recordField.js';
import type { RecordFields } from './recordField.js';

export interface LoadedChart {
  chart: Chart;
  revision: string;
  level: ChartLevel;
}

const isChartLevel = isOneOf(CHART_LEVELS);

export type SaveChartResult =
  | { readonly kind: 'saved'; readonly chartId: string; readonly loaded: LoadedChart }
  | { readonly kind: 'conflict' };

function parseLoadedChartRecord(
  record: RecordFields,
  song: Song,
  difficulty: Difficulty,
  laneCount: LaneCount,
): LoadedChart {
  const data: unknown = record['data'];
  const chart = parseChart(data, song, difficulty, laneCount);
  const revision = readRecordField(record, 'charts', 'revision', isString);
  return {
    chart,
    revision,
    level: readRecordField(record, 'charts', 'level', isChartLevel),
  };
}

export async function loadChart(pb: PocketBase, ref: ChartRef): Promise<LoadedChart> {
  const record = await createRecords(pb)
    .select(CHARTS.data, CHARTS.revision, CHARTS.level)
    .from(CHARTS)
    .getOne(ref.chartId);
  return parseLoadedChartRecord(record, ref.song, ref.difficulty, ref.laneCount);
}

export async function saveChart(
  pb: PocketBase,
  song: Song,
  chart: Chart,
  level: ChartLevel,
  baseRevision: string | null,
): Promise<SaveChartResult> {
  const records = createRecords(pb);
  const chartId = song.charts[chart.laneCount]?.[chart.difficulty]?.id;
  if (chartId !== undefined) {
    if (baseRevision === null) {
      throw new Error('Updating a saved chart requires the revision it was loaded with.');
    }
    try {
      const updated = await records.update(
        CHARTS,
        chartId,
        {
          data: chart,
          level,
        },
        { extra: { baseRevision } },
      );
      return {
        kind: 'saved',
        chartId,
        loaded: parseLoadedChartRecord(updated, song, chart.difficulty, chart.laneCount),
      };
    } catch (error) {
      // 다른 곳에서 먼저 저장해 기준 revision 이 낡았다.
      if (error instanceof ClientResponseError && error.status === HTTP_STATUS.conflict) {
        return { kind: 'conflict' };
      }
      throw error;
    }
  }
  const songRecord = requireDefined(
    (await records.select(SONGS.id).from(SONGS).where(SONGS.key.eq(song.id)).fetchFirst()) ??
      undefined,
    'Missing songs record for key',
    song.id,
  );
  const created = await records.create(CHARTS, {
    song: readRecordField(songRecord, 'songs', 'id', isString),
    difficulty: chart.difficulty,
    laneCount: chart.laneCount,
    data: chart,
    level,
  });
  return {
    kind: 'saved',
    chartId: readRecordField(created, 'charts', 'id', isString),
    loaded: parseLoadedChartRecord(created, song, chart.difficulty, chart.laneCount),
  };
}
