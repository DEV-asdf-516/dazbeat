import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import type { Chart, Difficulty } from '../../../src/rhythm/types.js';
import { isRecord } from '../../../src/typeGuards.js';
import { loadSeedManifest, updateSeedLevels, type SeedSong } from '../seedManifest.js';
import type { ChartEvent } from './beatGrid.js';
import {
  InvalidChartFeaturesError,
  parseChartFeatures,
  SOUND_LAYERS,
  type ChartFeatures,
  type SoundLayer,
} from './chartFeatures.js';
import { measureNotesPerSecond } from './chartLevel.js';
import { DIFFICULTY_POLICY, type LayerGroup, type PositionKey } from './chartPolicy.js';
import type { DifficultyPlan, EventDecision } from './noteSelection.js';
import { buildSongCharts, type SongCharts } from './songCharts.js';

export interface GenerateChartsOptions {
  readonly dataDir: URL;
  readonly featuresDir: URL;
  readonly reportsDir: URL;
  readonly isWriting: boolean;
  readonly songKeys: readonly string[];
}

export interface GenerateChartsSummary {
  readonly generatedSongKeys: readonly string[];
  readonly skippedSongKeys: readonly string[];
}

const DECISION_COLUMNS = [
  'videoMs',
  'bar',
  'beat',
  'position',
  'sound',
  'decision',
  'reason',
  'snapDeltaMs',
  'score',
];

const SUMMARY_COLUMNS = [
  'key',
  'title',
  'laneCount',
  'difficulty',
  'notes',
  'nps',
  'level',
  'warnings',
  'status',
];

const NPS_DECIMALS = 2;

const POSITION_LABELS: Readonly<Record<PositionKey, string>> = {
  downbeat: '마디첫박',
  beat: '박',
  half: '1/2박',
  quarter: '1/4박',
  third: '1/3박',
  sixth: '1/6박',
  offGrid: '격자이탈',
  ungridded: '미확정',
};

const LAYER_LABELS: Readonly<Record<SoundLayer, string>> = {
  kick: '킥(추정)',
  snare: '스네어(추정)',
  hat: '하이햇(추정)',
  bass: '베이스(추정)',
  vocal: '보컬(추정)',
  melody: '멜로디(추정)',
};

const DECISION_LABELS: Readonly<Record<EventDecision['kind'], string>> = {
  selected: '선택',
  held: '보류',
  excluded: '제외',
};

const LAYER_GROUP_LABELS: Readonly<Record<LayerGroup, string>> = {
  pitched: '보컬과 멜로디',
  drums: '드럼',
  bass: '베이스',
};

const REPLACING_DIFFICULTIES: readonly Difficulty[] = DIFFICULTIES.filter(
  (difficulty) => DIFFICULTY_POLICY[difficulty].inheritance === 'core',
);

const SECTION_COLUMNS = [
  'bar',
  'videoMs',
  'lead',
  'pitchedScore',
  'drumsScore',
  'bassScore',
  ...DIFFICULTIES.map((difficulty) => `${difficulty}Notes`),
  ...REPLACING_DIFFICULTIES.map((difficulty) => `${difficulty}Replaced`),
];

const SCORE_DECIMALS = 2;

const FIXED_REASON_LABELS = {
  inherited: '아래 난이도에서 이어짐',
  offGrid: '격자에서 35ms 넘게 벗어남, 실측 시각',
  ungridded: '박자 미확정 구간, 실측 시각',
  gap: '간격 부족',
  density: '밀도 상한',
};

function formatCsvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function formatCsvLine(values: readonly string[]): string {
  return `${values.map((value) => formatCsvField(value)).join(',')}\n`;
}

function formatPosition({ position }: ChartEvent): string {
  return POSITION_LABELS[position.kind === 'grid' ? position.division : position.kind];
}

function formatBeat({ position }: ChartEvent): string {
  switch (position.kind) {
    case 'grid':
      return position.numerator === 0
        ? String(position.beatInBar)
        : `${position.beatInBar}+${position.numerator}/${position.denominator}`;
    case 'offGrid':
      return `${position.beatInBar}+이탈`;
    case 'ungridded':
      return '-';
  }
}

function formatEvent(event: ChartEvent): string {
  return `${event.timeMs.toFixed(1)}ms ${LAYER_LABELS[event.primaryLayer]} ${formatPosition(event)}`;
}

function formatReason(event: ChartEvent, decision: EventDecision, difficulty: Difficulty): string {
  switch (decision.reason) {
    case 'added':
      return `${LAYER_LABELS[event.primaryLayer]} ${formatPosition(event)}`;
    case 'lead':
      return `${LAYER_LABELS[event.primaryLayer]} ${formatPosition(event)}, 구간 중심 소리`;
    case 'position':
      return `이 난이도에 없는 위치(${formatPosition(event)})`;
    case 'layer':
      return `이 난이도에 없는 소리(${LAYER_LABELS[event.primaryLayer]})`;
    case 'weak':
      return `소리 약함(점수 ${event.score.toFixed(3)} < ${DIFFICULTY_POLICY[difficulty].minScore})`;
    case 'replaced':
      return `아래 난이도 보조 타격, ${FIXED_REASON_LABELS[decision.crowding]}으로 ${decision.winners.map((winner) => formatEvent(winner)).join('과 ')}에 밀림`;
    case 'inherited':
    case 'offGrid':
    case 'ungridded':
    case 'gap':
    case 'density':
      return FIXED_REASON_LABELS[decision.reason];
  }
}

function formatSectionTable({ timeline, leadGroups, plans }: SongCharts): string {
  const rows = [...leadGroups].map(([bar, { lead, windowScores }]) => {
    const countIn = (difficulty: Difficulty): number =>
      plans[difficulty].notes.filter((note) => note.event.bar === bar).length;
    return formatCsvLine([
      String(bar),
      (timeline.barStartTimesMs[bar - 1] ?? Number.NaN).toFixed(1),
      LAYER_GROUP_LABELS[lead],
      windowScores.pitched.toFixed(SCORE_DECIMALS),
      windowScores.drums.toFixed(SCORE_DECIMALS),
      windowScores.bass.toFixed(SCORE_DECIMALS),
      ...DIFFICULTIES.map((difficulty) => String(countIn(difficulty))),
      ...REPLACING_DIFFICULTIES.map((difficulty) =>
        String(
          plans[difficulty].decisions.filter(
            ({ event, decision }) => event.bar === bar && decision.reason === 'replaced',
          ).length,
        ),
      ),
    ]);
  });
  return [formatCsvLine(SECTION_COLUMNS), ...rows].join('');
}

function formatDecisionTable(plan: DifficultyPlan, difficulty: Difficulty): string {
  const replacedByWinner = new Map<ChartEvent, ChartEvent[]>();
  for (const { event, decision } of plan.decisions) {
    if (decision.reason !== 'replaced') {
      continue;
    }
    decision.winners.forEach((winner) =>
      replacedByWinner.set(winner, [...(replacedByWinner.get(winner) ?? []), event]),
    );
  }
  const formatFullReason = (event: ChartEvent, decision: EventDecision): string => {
    const reason = formatReason(event, decision, difficulty);
    const replaced = replacedByWinner.get(event);
    return replaced === undefined
      ? reason
      : `${reason}, ${replaced.map((replacedEvent) => formatEvent(replacedEvent)).join('과 ')} 대신`;
  };
  const rows = plan.decisions.map(({ event, decision }) =>
    formatCsvLine([
      event.timeMs.toFixed(1),
      String(event.bar),
      formatBeat(event),
      formatPosition(event),
      SOUND_LAYERS.filter((layer) => event.layers[layer] !== undefined)
        .toSorted((a, b) => (event.layers[b] ?? 0) - (event.layers[a] ?? 0))
        .map((layer) => LAYER_LABELS[layer])
        .join('+'),
      DECISION_LABELS[decision.kind],
      formatFullReason(event, decision),
      (event.timeMs - event.measuredTimeMs).toFixed(1),
      event.score.toFixed(3),
    ]),
  );
  return [formatCsvLine(DECISION_COLUMNS), ...rows].join('');
}

export function formatChartFile(chart: Chart): string {
  const noteLines = chart.notes.map((note) => {
    const fields =
      note.type === 'hold'
        ? [
            ['type', note.type],
            ['timeMs', note.timeMs],
            ['endTimeMs', note.endTimeMs],
            ['lane', note.lane],
          ]
        : [
            ['type', note.type],
            ['timeMs', note.timeMs],
            ['lane', note.lane],
          ];
    return `    { ${fields.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(', ')} }`;
  });
  return [
    '{',
    `  "songId": ${JSON.stringify(chart.songId)},`,
    `  "difficulty": ${JSON.stringify(chart.difficulty)},`,
    `  "laneCount": ${JSON.stringify(chart.laneCount)},`,
    `  "offsetMs": ${JSON.stringify(chart.offsetMs)},`,
    '  "notes": [',
    noteLines.join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n');
}

function roundReportValue(key: string, value: unknown): unknown {
  if (typeof value !== 'number') {
    return value;
  }
  if (key === 'nps') {
    return Number(value.toFixed(NPS_DECIMALS));
  }
  return key.endsWith('Ms') ? Number(value.toFixed(1)) : value;
}

function formatSongReport({ song, timeline, charts }: SongCharts): string {
  const report = {
    songKey: song.key,
    gridOffsetMs: timeline.gridOffsetMs,
    unstableRanges: timeline.unstableRanges,
    charts: charts.map(
      ({ laneCount, difficulty, chart, holdCount, chordCount, level, warnings }) => ({
        laneCount,
        difficulty,
        noteCount: chart.notes.length,
        holdCount,
        chordCount,
        nps: measureNotesPerSecond(chart),
        level,
        warnings,
      }),
    ),
  };
  return `${JSON.stringify(report, roundReportValue, 2)}\n`;
}

export function findFeaturesUrl(featuresDir: URL, songKey: string): URL {
  return new URL(`${encodeURIComponent(songKey)}.json`, featuresDir);
}

export async function readChartFeatures(
  featuresDir: URL,
  songKey: string,
): Promise<ChartFeatures | undefined> {
  const featuresUrl = findFeaturesUrl(featuresDir, songKey);
  const text = await readFile(featuresUrl, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
  if (text === undefined) {
    return undefined;
  }
  const input = parseJson(text);
  if (input === undefined) {
    throw new InvalidChartFeaturesError(fileURLToPath(featuresUrl), 'is not JSON');
  }
  return parseChartFeatures(input, songKey);
}

export async function findTargetSongs(
  dataDir: URL,
  songKeys: readonly string[],
): Promise<readonly SeedSong[]> {
  const manifest = await loadSeedManifest(dataDir);
  const manifestKeys = new Set(manifest.songs.map((song) => song.key));
  const unknownKeys = songKeys.filter((key) => !manifestKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`No songs with these keys in the seed manifest: ${unknownKeys.join(', ')}`);
  }
  return songKeys.length === 0
    ? manifest.songs
    : manifest.songs.filter((song) => songKeys.includes(song.key));
}

export async function generateSeedCharts(
  options: GenerateChartsOptions,
): Promise<GenerateChartsSummary> {
  const targetSongs = await findTargetSongs(options.dataDir, options.songKeys);

  const generated: SongCharts[] = [];
  const skippedSongKeys: string[] = [];
  for (const song of targetSongs) {
    const features = await readChartFeatures(options.featuresDir, song.key);
    if (features === undefined) {
      console.warn(
        `No analysis JSON, skipped: ${song.key}: ${fileURLToPath(findFeaturesUrl(options.featuresDir, song.key))}`,
      );
      skippedSongKeys.push(song.key);
      continue;
    }
    generated.push(buildSongCharts(song, features));
  }

  for (const songCharts of generated) {
    const { song, plans } = songCharts;
    const songReportsDir = new URL(`${encodeURIComponent(song.key)}/`, options.reportsDir);
    await mkdir(songReportsDir, { recursive: true });
    for (const difficulty of DIFFICULTIES) {
      await writeFile(
        new URL(`decisions-${difficulty}.csv`, songReportsDir),
        formatDecisionTable(plans[difficulty], difficulty),
      );
    }
    await writeFile(new URL('report.json', songReportsDir), formatSongReport(songCharts));
    await writeFile(new URL('sections.csv', songReportsDir), formatSectionTable(songCharts));
  }
  const generatedByKey = new Map(generated.map((songCharts) => [songCharts.song.key, songCharts]));
  const summaryRows = targetSongs.flatMap((song) => {
    const songCharts = generatedByKey.get(song.key);
    if (songCharts === undefined) {
      return [formatCsvLine([song.key, song.title, '', '', '', '', '', '', 'skipped'])];
    }
    return songCharts.charts.map(({ laneCount, difficulty, chart, level, warnings }) =>
      formatCsvLine([
        song.key,
        song.title,
        String(laneCount),
        difficulty,
        String(chart.notes.length),
        measureNotesPerSecond(chart).toFixed(NPS_DECIMALS),
        String(level),
        String(warnings.length),
        'generated',
      ]),
    );
  });
  await mkdir(options.reportsDir, { recursive: true });
  await writeFile(
    new URL('summary.csv', options.reportsDir),
    [formatCsvLine(SUMMARY_COLUMNS), ...summaryRows].join(''),
  );

  if (options.isWriting) {
    for (const { charts } of generated) {
      for (const { fileUrl, chart } of charts) {
        await writeFile(fileUrl, formatChartFile(chart));
      }
    }
    await updateSeedLevels(
      options.dataDir,
      new Map(generated.map(({ song, levels }) => [song.key, levels])),
    );
  }

  return {
    generatedSongKeys: generated.map(({ song }) => song.key),
    skippedSongKeys,
  };
}

async function runGenerateCharts(args: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      data: { type: 'string' },
      features: { type: 'string' },
      out: { type: 'string' },
      write: {
        type: 'boolean',
        default: false,
      },
    },
    allowPositionals: true,
  });
  const usage =
    'Usage: generateCharts.ts --data <seed data dir> --features <features dir> --out <reports dir> [--write] [songKey...]';
  const toDirectoryUrl = (path: string): URL => pathToFileURL(`${resolve(path)}/`);
  const summary = await generateSeedCharts({
    dataDir: toDirectoryUrl(requireDefined(values.data, usage)),
    featuresDir: toDirectoryUrl(requireDefined(values.features, usage)),
    reportsDir: toDirectoryUrl(requireDefined(values.out, usage)),
    isWriting: values.write,
    songKeys: positionals,
  });
  if (summary.skippedSongKeys.length > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  runGenerateCharts(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
