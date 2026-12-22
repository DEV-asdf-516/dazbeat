import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart } from '../../../src/rhythm/types.js';
import { isFiniteNumber, isRecord, isString } from '../../../src/typeGuards.js';
import { loadSeedManifest, updateSeedLevels, type SeedSong } from '../seedManifest.js';
import { findPositionKey, type ChartEvent } from './beatGrid.js';
import {
  InvalidChartFeaturesError,
  parseChartFeatures,
  SOUND_LAYERS,
  type AnalyzedSong,
  type ChartFeatures,
  type SoundLayer,
} from './chartFeatures.js';
import { InvalidCalibrationError, parseCalibration } from './calibration.js';
import { measureNotesPerSecond } from './chartLevel.js';
import { parseOnsetEnvelope } from './chartMetrics.js';
import type { LinePart, PositionKey } from './chartPolicy.js';
import type { DifficultyPlan, EventDecision } from './noteSelection.js';
import {
  InvalidModelChartError,
  parseModelChart,
  type ModelChart,
  type ModelChartInputs,
} from './onsetScores.js';
import { LANE_PREVIEW_VERSION } from './laneComparison.js';
import { buildSongCharts, VARIANT_NAMES, type SongCharts } from './songCharts.js';

export interface GenerateChartsOptions {
  readonly dataDir: URL;
  readonly baselineDir?: URL;
  readonly featuresDir: URL;
  readonly reportsDir: URL;
  readonly isWriting: boolean;
  readonly isResuming?: boolean;
  readonly isComparingLanes?: boolean;
  readonly runId?: string;
  readonly calibrationUrl: URL;
  readonly envelopesDir: URL;
  readonly modelChartsDir?: URL;
  readonly realSeedDir?: URL;
  readonly canWriteRealSeed?: boolean;
  readonly songKeys: readonly string[];
}

export interface GenerateChartsSummary {
  readonly generatedSongKeys: readonly string[];
  readonly skippedSongKeys: readonly string[];
  readonly failedSongKeys: readonly string[];
  readonly resumedSongKeys: readonly string[];
}

interface ModelChartSet {
  readonly usable: readonly ModelChart[];
  readonly quarantined: readonly { readonly fileName: string; readonly reason: string }[];
}

type SongRun =
  | {
      readonly kind: 'generated';
      readonly inputHash: string;
      readonly outputs: Readonly<Record<string, string>>;
      readonly levels: Readonly<Record<string, number>>;
    }
  | { readonly kind: 'skipped'; readonly reason: string }
  | { readonly kind: 'failed'; readonly inputHash: string; readonly reason: string };

export const CHARTGEN_VERSION = 'rhythm-11';

const STATE_FILE_NAME = 'state.json';
const REAL_SEED_DIR = new URL('../data/', import.meta.url);
const RUN_FILE_NAME = 'run.json';
const MANIFEST_FILE_NAME = 'manifest.json';
const MODEL_CHART_EXTENSION = '.json';
const VARIANTS_DIR_NAME = 'variants';
const CANDIDATES_DIR_NAME = 'candidates';
const TEMPORARY_SUFFIX = '.chartgen-tmp';
const SUMMARY_FILE_NAME = 'summary.csv';
const REPORTS_ROOT_NAMES: readonly string[] = [
  '.',
  '..',
  CANDIDATES_DIR_NAME,
  STATE_FILE_NAME,
  RUN_FILE_NAME,
  MANIFEST_FILE_NAME,
  SUMMARY_FILE_NAME,
];

const DECISION_COLUMNS = [
  'videoMs',
  'bar',
  'beat',
  'position',
  'sound',
  'decision',
  'reason',
  'snapDeltaMs',
  'rawMs',
  'snap',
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
  'reason',
];

const NPS_DECIMALS = 2;
const MS_DECIMALS = 1;
const EVENT_SCORE_DECIMALS = 3;

type ModelCountKind = 'requested' | 'succeeded' | 'failed' | 'fallback';

type ModelCounts = Record<ModelCountKind, number>;

const MODEL_COUNT_KINDS: readonly ModelCountKind[] = [
  'requested',
  'succeeded',
  'failed',
  'fallback',
];

const POSITION_LABELS: Readonly<Record<PositionKey, string>> = {
  downbeat: '마디첫박',
  beat: '박',
  half: '1/2박',
  quarter: '1/4박',
  third: '1/3박',
  sixth: '1/6박',
  eighth: '1/8박',
  offGrid: '격자이탈',
  ungridded: '미확정',
};

const LAYER_LABELS: Readonly<Record<SoundLayer, string>> = {
  kick: '킥(추정)',
  snare: '스네어(추정)',
  hat: '하이햇(추정)',
  tom: '탐',
  cymbal: '심벌',
  bass: '베이스(추정)',
  vocal: '보컬(추정)',
  melody: '멜로디(추정)',
  mix: '믹스 공격점',
};

const PART_LABELS: Readonly<Record<LinePart, string>> = {
  vocal: '보컬(추정)',
  melody: '멜로디(추정)',
  drums: '드럼(추정)',
  bass: '베이스(추정)',
};

const DECISION_LABELS: Readonly<Record<EventDecision['kind'], string>> = {
  selected: '선택',
  excluded: '제외',
};

const PHRASE_COLUMNS = [
  'phrase',
  'bar',
  'videoMs',
  'novelty',
  'motif',
  'sourceBar',
  'sourceSimilarity',
  'lead',
  'energy',
  'barLead',
  ...DIFFICULTIES.flatMap((difficulty) => [`${difficulty}Notes`, `${difficulty}Core`]),
];

const SCORE_DECIMALS = 2;

const SELECTED_REASONS = {
  core: '구절 핵심 리듬',
  lead: '주선율',
  answer: '주선율 쉼에 답하는 소리',
  detail: '세부 리듬',
};

const EXCLUDED_REASONS = {
  uncorroborated: '근거 부족, 믹스나 자기 소리의 공격점으로 확인되지 않음',
  stage: '이 난이도에서 연주하지 않는 역할',
  position: '이 난이도에 너무 잘게 쪼갠 위치',
  unmatched: '모델이 치지 않은 타격',
  density: '마디 밀도 상한',
};

function formatCsvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function formatCsvLine(values: readonly string[]): string {
  return `${values.map((value) => formatCsvField(value)).join(',')}\n`;
}

function formatPosition({ position }: ChartEvent): string {
  return POSITION_LABELS[findPositionKey(position)];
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

function formatReason(event: ChartEvent, decision: EventDecision): string {
  if (decision.kind === 'selected') {
    return `${LAYER_LABELS[event.primaryLayer]} ${formatPosition(event)}, ${SELECTED_REASONS[decision.reason]}`;
  }
  const reason =
    decision.reason === 'gap'
      ? `더 뚜렷한 ${requireDefined(decision.blockedByMs ?? undefined, 'Gap without a blocker').toFixed(MS_DECIMALS)} 타격과 간격이 좁음`
      : EXCLUDED_REASONS[decision.reason];
  return decision.isCore ? `핵심 타격 제외: ${reason}` : reason;
}

function formatPhraseTable({ timeline, phrasePlan, plans }: SongCharts): string {
  const rows = phrasePlan.phrases.flatMap((phrase) =>
    Array.from({ length: phrase.lastBar - phrase.firstBar + 1 }, (_, barOffset) => {
      const bar = phrase.firstBar + barOffset;
      const barLead = phrasePlan.leadOfBar.get(bar) ?? null;
      return formatCsvLine([
        String(phrase.index),
        String(bar),
        (timeline.barStartTimesMs[bar - 1] ?? phrase.startMs).toFixed(MS_DECIMALS),
        phrase.novelty.toFixed(SCORE_DECIMALS),
        String(phrase.motif),
        phrase.source === null ? '' : String(phrase.source.firstBar),
        phrase.source === null ? '' : phrase.source.similarity.toFixed(SCORE_DECIMALS),
        phrase.lead === null ? '' : PART_LABELS[phrase.lead],
        phrase.energy.toFixed(SCORE_DECIMALS),
        barLead === null ? '' : PART_LABELS[barLead],
        ...DIFFICULTIES.flatMap((difficulty) => {
          const summary = requireDefined(
            plans[difficulty].bars.find((item) => item.bar === bar),
            'Missing bar summary',
            bar,
          );
          return [String(summary.noteCount), String(summary.coreCount)];
        }),
      ]);
    }),
  );
  return [formatCsvLine(PHRASE_COLUMNS), ...rows].join('');
}

function formatDecisionTable(plan: DifficultyPlan): string {
  const rows = plan.decisions.map(({ event, decision }) =>
    formatCsvLine([
      event.timeMs.toFixed(MS_DECIMALS),
      String(event.bar),
      formatBeat(event),
      formatPosition(event),
      SOUND_LAYERS.filter((layer) => event.layers[layer] !== undefined)
        .toSorted((a, b) => (event.layers[b] ?? 0) - (event.layers[a] ?? 0))
        .map((layer) => LAYER_LABELS[layer])
        .join('+'),
      DECISION_LABELS[decision.kind],
      formatReason(event, decision),
      (event.timeMs - event.measuredTimeMs).toFixed(MS_DECIMALS),
      event.measuredTimeMs.toFixed(MS_DECIMALS),
      event.snap.kind === 'snapped' ? event.snap.division : `raw:${event.snap.reason}`,
      event.score.toFixed(EVENT_SCORE_DECIMALS),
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
  return key.endsWith('Ms') ? Number(value.toFixed(MS_DECIMALS)) : value;
}

function formatSongReport(
  { song, audit, timeline, phrasePlan, charts }: SongCharts,
  inputHash: string,
  analysisGeneratorVersion: string,
  modelCharts: readonly ModelChart[],
): string {
  const report = {
    songKey: song.key,
    chartgenVersion: CHARTGEN_VERSION,
    analysisGeneratorVersion,
    modelCharts: modelCharts.map(({ model, keyCount, difficulty, status, generatorVersion }) => ({
      model,
      keyCount,
      difficulty,
      status,
      generatorVersion,
    })),
    inputHash,
    audit,
    freeRanges: timeline.freeRanges.map(({ startMs, endMs }) => ({
      startMs,
      endMs,
    })),
    phraseCount: phrasePlan.phrases.length,
    repeatedPhraseCount: phrasePlan.phrases.filter((phrase) => phrase.source !== null).length,
    charts: charts.map(
      ({
        laneCount,
        difficulty,
        chosen,
        chart,
        holdCount,
        chordCount,
        plannedChordCount,
        replanned,
        dropped,
        modelTrace,
        variantCharts,
        level,
        warnings,
      }) => ({
        laneCount,
        difficulty,
        chosen,
        noteCount: chart.notes.length,
        holdCount,
        chordCount,
        plannedChordCount,
        replanned,
        dropped,
        phraseReplacements: Object.fromEntries(
          variantCharts.flatMap(({ name, replacement }) =>
            replacement === null ? [] : [[name, replacement]],
          ),
        ),
        modelTrace,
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

async function readOptionalText(fileUrl: URL): Promise<string | undefined> {
  return readFile(fileUrl, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return undefined;
    }
    throw error;
  });
}

export async function readChartFeatures(
  featuresDir: URL,
  song: AnalyzedSong,
): Promise<ChartFeatures | undefined> {
  const featuresUrl = findFeaturesUrl(featuresDir, song.key);
  const text = await readOptionalText(featuresUrl);
  if (text === undefined) {
    return undefined;
  }
  const input = parseJson(text);
  if (input === undefined) {
    throw new InvalidChartFeaturesError(fileURLToPath(featuresUrl), 'is not JSON');
  }
  return parseChartFeatures(input, song);
}

async function readModelChartTexts(
  modelChartsDir: URL | undefined,
  songKey: string,
): Promise<readonly { readonly fileUrl: URL; readonly text: string }[]> {
  if (modelChartsDir === undefined) {
    return [];
  }
  const songDir = new URL(`${encodeURIComponent(songKey)}/`, modelChartsDir);
  const entries = await readdir(songDir, { withFileTypes: true }).catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return [];
    }
    throw error;
  });
  const fileUrls = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(MODEL_CHART_EXTENSION))
    .map((entry) => entry.name)
    .toSorted()
    .map((name) => new URL(encodeURIComponent(name), songDir));
  return Promise.all(
    fileUrls.map(async (fileUrl) => ({
      fileUrl,
      text: await readFile(fileUrl, 'utf8'),
    })),
  );
}

function parseModelCharts(
  files: readonly { readonly fileUrl: URL; readonly text: string }[],
  expected: ModelChartInputs,
): ModelChartSet {
  const usable: ModelChart[] = [];
  const quarantined: { fileName: string; reason: string }[] = [];
  for (const { fileUrl, text } of files) {
    try {
      usable.push(parseModelChart(parseJson(text), expected));
    } catch (error) {
      if (!(error instanceof InvalidModelChartError)) {
        throw error;
      }
      const fileName = basename(fileURLToPath(fileUrl));
      console.warn(`Model chart set aside: ${expected.songKey}/${fileName}: ${error.message}`);
      quarantined.push({
        fileName,
        reason: error.message,
      });
    }
  }
  return {
    usable,
    quarantined,
  };
}

function countModelRuns(modelCharts: readonly ModelChart[]): Record<string, ModelCounts> {
  const counts: Record<string, ModelCounts> = {};
  for (const { model, status, fallback } of modelCharts) {
    const modelCounts = counts[model] ?? {
      requested: 0,
      succeeded: 0,
      failed: 0,
      fallback: 0,
    };
    modelCounts.requested += 1;
    modelCounts[status === 'ok' ? 'succeeded' : 'failed'] += 1;
    modelCounts.fallback += fallback === null || fallback.length === 0 ? 0 : 1;
    counts[model] = modelCounts;
  }
  return counts;
}

function formatManifestEntry(
  { charts }: SongCharts,
  features: ChartFeatures,
  inputHash: string,
  calibrationSha256: string,
  modelChartSet: ModelChartSet,
): Record<string, unknown> {
  return {
    status: 'generated',
    reason: null,
    inputHash,
    analysis: {
      analyzerVersion: features.analyzerVersion,
      wavSha256: features.audio.sha256,
      models: features.models,
    },
    calibrationSha256,
    modelCounts: countModelRuns(modelChartSet.usable),
    quarantinedModelCharts: modelChartSet.quarantined,
    charts: charts.map(({ laneCount, difficulty, chosen, variants, model }) => ({
      laneCount,
      difficulty,
      chosen,
      variants: variants.map((variant) =>
        variant.status === 'valid'
          ? {
              name: variant.name,
              status: variant.status,
              reason: variant.reason,
              metrics: variant.metrics,
              diagnostic: variant.diagnostic,
            }
          : {
              name: variant.name,
              status: variant.status,
              reason: variant.reason,
              metrics: null,
              diagnostic: null,
            },
      ),
      model:
        model === null
          ? null
          : {
              name: model.model,
              revision: model.revision,
              files: model.files,
              seed: model.seed,
              device: model.device,
              precision: model.precision,
              status: model.status,
              fallback: model.fallback,
              resources: model.resources,
            },
    })),
  };
}

function sumModelCounts(entries: readonly unknown[]): Record<string, ModelCounts> {
  const totals: Record<string, ModelCounts> = {};
  for (const entry of entries) {
    const counts = isRecord(entry) ? entry['modelCounts'] : undefined;
    if (!isRecord(counts)) {
      continue;
    }
    for (const [model, modelCounts] of Object.entries(counts)) {
      const total = totals[model] ?? {
        requested: 0,
        succeeded: 0,
        failed: 0,
        fallback: 0,
      };
      for (const kind of MODEL_COUNT_KINDS) {
        const value = isRecord(modelCounts) ? modelCounts[kind] : undefined;
        total[kind] += isFiniteNumber(value) ? value : 0;
      }
      totals[model] = total;
    }
  }
  return totals;
}

async function readVersionedSongs(url: URL): Promise<Readonly<Record<string, unknown>>> {
  const text = await readOptionalText(url);
  const input = text === undefined ? undefined : parseJson(text);
  const songs =
    isRecord(input) && input['chartgenVersion'] === CHARTGEN_VERSION ? input['songs'] : undefined;
  return isRecord(songs) ? songs : {};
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

async function writeFileAtomically(fileUrl: URL, text: string): Promise<void> {
  const temporaryUrl = new URL(`${fileUrl.href}${TEMPORARY_SUFFIX}`);
  await writeFile(temporaryUrl, text);
  await rename(temporaryUrl, fileUrl);
}

async function readRunState(stateUrl: URL): Promise<Map<string, SongRun>> {
  const runs = new Map<string, SongRun>();
  for (const [key, run] of Object.entries(await readVersionedSongs(stateUrl))) {
    const outputs = isRecord(run) ? run['outputs'] : undefined;
    const levels = isRecord(run) ? run['levels'] : undefined;
    if (
      isRecord(run) &&
      run['kind'] === 'generated' &&
      typeof run['inputHash'] === 'string' &&
      isRecord(outputs) &&
      isRecord(levels)
    ) {
      runs.set(key, {
        kind: 'generated',
        inputHash: run['inputHash'],
        outputs: Object.fromEntries(
          Object.entries(outputs).filter((entry): entry is [string, string] => isString(entry[1])),
        ),
        levels: Object.fromEntries(
          Object.entries(levels).filter((entry): entry is [string, number] =>
            isFiniteNumber(entry[1]),
          ),
        ),
      });
    }
  }
  return runs;
}

export async function generateSeedCharts(
  options: GenerateChartsOptions,
): Promise<GenerateChartsSummary> {
  if (options.isComparingLanes === true && (options.isWriting || options.isResuming === true)) {
    throw new Error('--compare-lanes cannot write or resume');
  }
  const baselineDir = options.baselineDir ?? options.dataDir;
  const findRealPath = async (path: string): Promise<string> =>
    realpath(path).catch(async () => {
      const parent = dirname(path);
      return parent === path ? path : join(await findRealPath(parent), basename(path));
    });
  const findRealDir = (dir: URL): Promise<string> => findRealPath(fileURLToPath(dir));
  if (
    options.isWriting &&
    (options.baselineDir === undefined ||
      (await findRealDir(baselineDir)) === (await findRealDir(options.dataDir)))
  ) {
    throw new Error('Writing charts needs a baseline seed data dir apart from the data dir');
  }
  const reportsPath = await findRealDir(options.reportsDir);
  const isWithin = (inner: string, outer: string): boolean => {
    const path = relative(outer, inner);
    return path === '' || (path.split(sep)[0] !== '..' && !isAbsolute(path));
  };
  const otherDirs = [
    options.dataDir,
    baselineDir,
    options.featuresDir,
    options.envelopesDir,
    options.modelChartsDir,
  ].flatMap((dir) => dir ?? []);
  for (const otherPath of await Promise.all(otherDirs.map(findRealDir))) {
    if (isWithin(reportsPath, otherPath) || isWithin(otherPath, reportsPath)) {
      throw new Error(
        'The reports dir must not overlap the data, baseline, features, envelopes and model chart dirs',
      );
    }
  }
  const realSeedPath = await findRealDir(options.realSeedDir ?? REAL_SEED_DIR);
  if (isWithin(reportsPath, realSeedPath) || isWithin(realSeedPath, reportsPath)) {
    throw new Error('The reports dir must not overlap the real seed data dir');
  }
  if (isWithin(await findRealPath(fileURLToPath(options.calibrationUrl)), reportsPath)) {
    throw new Error('The calibration file must not be inside the reports dir');
  }
  const targetSongs = await findTargetSongs(options.dataDir, options.songKeys);
  const seedManifestUrl = new URL(MANIFEST_FILE_NAME, options.dataDir);
  if (options.isWriting && options.canWriteRealSeed !== true) {
    const writtenUrls = [
      seedManifestUrl,
      ...targetSongs.flatMap((song) => song.charts.map(({ fileUrl }) => fileUrl)),
    ];
    for (const path of writtenUrls.map((url) => fileURLToPath(url))) {
      if (isWithin(await findRealPath(dirname(path)), realSeedPath)) {
        throw new Error(
          `Writing charts into the real seed data dir needs --allow-real-seed: ${path}`,
        );
      }
    }
  }
  const reservedKeys = targetSongs
    .map((song) => song.key)
    .filter((key) => REPORTS_ROOT_NAMES.includes(key));
  if (reservedKeys.length > 0) {
    throw new Error(`Song keys must not name a reports dir entry: ${reservedKeys.join(', ')}`);
  }
  const dataPath = fileURLToPath(options.dataDir);
  const reportsDirPath = fileURLToPath(options.reportsDir);
  const candidatesPath = resolve(reportsDirPath, CANDIDATES_DIR_NAME);
  const candidateKeyOf = (fileUrl: URL): string =>
    relative(reportsDirPath, resolve(candidatesPath, chartPathOf(fileUrl)));
  const chartPathOf = (fileUrl: URL): string => relative(dataPath, fileURLToPath(fileUrl));
  const hashText = (text: string): string => createHash('sha256').update(text).digest('hex');
  const baselineSongs = new Map(
    (await loadSeedManifest(baselineDir)).songs.map((song) => [song.key, song]),
  );
  const calibrationText = await readFile(options.calibrationUrl, 'utf8');
  const calibrationInput = parseJson(calibrationText);
  if (calibrationInput === undefined) {
    throw new InvalidCalibrationError(fileURLToPath(options.calibrationUrl), 'is not JSON');
  }
  const calibration = parseCalibration(calibrationInput);
  const calibrationSha256 = createHash('sha256').update(calibrationText).digest('hex');
  await mkdir(options.reportsDir, { recursive: true });
  if (options.isComparingLanes === true && (await readdir(options.reportsDir)).length > 0) {
    throw new Error('--compare-lanes requires an empty output directory');
  }
  if (options.isWriting) {
    await writeFileAtomically(seedManifestUrl, await readFile(seedManifestUrl, 'utf8'));
  }
  const stateUrl = new URL(STATE_FILE_NAME, options.reportsDir);
  const manifestUrl = new URL(MANIFEST_FILE_NAME, options.reportsDir);
  const previousRuns =
    options.isResuming === true ? await readRunState(stateUrl) : new Map<string, SongRun>();
  const previousManifest =
    options.isResuming === true
      ? new Map(Object.entries(await readVersionedSongs(manifestUrl)))
      : new Map<string, unknown>();
  const seedKeys = new Set((await loadSeedManifest(options.dataDir)).songs.map((song) => song.key));
  const runs = new Map<string, SongRun>([...previousRuns].filter(([key]) => seedKeys.has(key)));
  const manifestEntries = new Map<string, unknown>(
    [...previousManifest].filter(([key]) => seedKeys.has(key)),
  );
  const resumedSongKeys: string[] = [];
  const summaryRows = new Map<string, readonly string[]>();
  const writeState = async (): Promise<void> => {
    await writeFileAtomically(
      stateUrl,
      `${JSON.stringify(
        {
          chartgenVersion: CHARTGEN_VERSION,
          songs: Object.fromEntries(runs),
        },
        null,
        2,
      )}\n`,
    );
    const entries = [...manifestEntries];
    await writeFileAtomically(
      manifestUrl,
      `${JSON.stringify(
        {
          chartgenVersion: CHARTGEN_VERSION,
          songs: Object.fromEntries(entries),
          totals: sumModelCounts(entries.map(([, entry]) => entry)),
        },
        roundReportValue,
        2,
      )}\n`,
    );
  };

  for (const song of targetSongs) {
    const featuresUrl = findFeaturesUrl(options.featuresDir, song.key);
    const featuresText = await readOptionalText(featuresUrl);
    if (featuresText === undefined) {
      console.warn(`No analysis JSON, skipped: ${song.key}: ${fileURLToPath(featuresUrl)}`);
      runs.set(song.key, {
        kind: 'skipped',
        reason: 'no analysis JSON',
      });
      manifestEntries.set(song.key, {
        status: 'skipped',
        reason: 'no analysis JSON',
      });
      summaryRows.set(song.key, [
        formatCsvLine([
          song.key,
          song.title,
          '',
          '',
          '',
          '',
          '',
          '',
          'skipped',
          'no analysis JSON',
        ]),
      ]);
      continue;
    }
    const baselineSong = baselineSongs.get(song.key) ?? null;
    const baselineTexts = await Promise.all(
      (baselineSong?.charts ?? []).map(({ fileUrl }) => readFile(fileUrl, 'utf8')),
    );
    const modelChartTexts = await readModelChartTexts(options.modelChartsDir, song.key);
    const envelopeUrl = new URL(`${encodeURIComponent(song.key)}.json`, options.envelopesDir);
    const envelopeText = await readOptionalText(envelopeUrl);
    const featuresSha256 = createHash('sha256').update(featuresText).digest('hex');
    const inputHash = createHash('sha256')
      .update(CHARTGEN_VERSION)
      .update(options.isComparingLanes === true ? LANE_PREVIEW_VERSION : '')
      .update(options.isWriting ? `write:${options.dataDir.href}` : 'dry run')
      .update(song.youtubeVideoId)
      .update(`baseline video:${baselineSong?.youtubeVideoId ?? ''}`)
      .update(featuresText)
      .update(calibrationText)
      .update(baselineTexts.join('\n'))
      .update(modelChartTexts.map(({ text }) => text).join('\n'))
      .update(envelopeText ?? '')
      .update(
        JSON.stringify({
          gameStartMs: song.gameStartMs,
          gameEndMs: song.gameEndMs,
          offsetsMs: song.charts.map(({ laneCount, difficulty, data }) => [
            laneCount,
            difficulty,
            data.offsetMs,
          ]),
        }),
      )
      .digest('hex');
    const previous = previousRuns.get(song.key);
    const previousEntry = previousManifest.get(song.key);
    const isResumable = async (
      outputs: Readonly<Record<string, string>>,
      levels: Readonly<Record<string, number>>,
    ): Promise<boolean> => {
      if (!isRecord(previousEntry) || previousEntry['inputHash'] !== inputHash) {
        return false;
      }
      for (const [path, sha256] of Object.entries(outputs)) {
        const text = await readOptionalText(pathToFileURL(resolve(reportsDirPath, path)));
        if (text === undefined || hashText(text) !== sha256) {
          return false;
        }
      }
      for (const { fileUrl, level } of song.charts) {
        const candidateSha256 = outputs[candidateKeyOf(fileUrl)];
        if (candidateSha256 === undefined) {
          return false;
        }
        if (!options.isWriting) {
          continue;
        }
        const seedText = await readOptionalText(fileUrl);
        if (
          seedText === undefined ||
          hashText(seedText) !== candidateSha256 ||
          levels[chartPathOf(fileUrl)] !== level
        ) {
          return false;
        }
      }
      return true;
    };
    if (
      previous?.kind === 'generated' &&
      previous.inputHash === inputHash &&
      (await isResumable(previous.outputs, previous.levels))
    ) {
      resumedSongKeys.push(song.key);
      summaryRows.set(song.key, [
        formatCsvLine([song.key, song.title, '', '', '', '', '', '', 'resumed', '']),
      ]);
      continue;
    }
    let songCharts: SongCharts;
    let features: ChartFeatures;
    let modelChartSet: ModelChartSet;
    try {
      const input = parseJson(featuresText);
      if (input === undefined) {
        throw new InvalidChartFeaturesError(fileURLToPath(featuresUrl), 'is not JSON');
      }
      features = parseChartFeatures(input, song);
      const envelope = parseOnsetEnvelope(
        parseJson(requireDefined(envelopeText, 'No onset envelope', fileURLToPath(envelopeUrl))),
        song.key,
        features.audio.sha256,
      );
      modelChartSet = parseModelCharts(modelChartTexts, {
        songKey: song.key,
        wavSha256: features.audio.sha256,
        audioToVideoOffsetMs: features.audioToVideoOffsetMs,
        analysisSha256: featuresSha256,
        calibrationSha256,
      });
      songCharts = buildSongCharts(
        song,
        features,
        calibration,
        baselineSong,
        modelChartSet.usable,
        envelope,
        options.isComparingLanes,
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.warn(`Chart generation failed, kept the existing charts: ${song.key}: ${reason}`);
      runs.set(song.key, {
        kind: 'failed',
        inputHash,
        reason,
      });
      manifestEntries.set(song.key, {
        status: 'failed',
        reason,
        inputHash,
      });
      summaryRows.set(song.key, [
        formatCsvLine([song.key, song.title, '', '', '', '', '', '', 'failed', reason]),
      ]);
      await writeState();
      continue;
    }

    const { plans, modelPlans } = songCharts;
    const songReportsPath = fileURLToPath(
      new URL(`${encodeURIComponent(song.key)}/`, options.reportsDir),
    );
    const songFiles = [
      ...songCharts.charts.map(({ fileUrl, chart }) => ({
        path: resolve(candidatesPath, chartPathOf(fileUrl)),
        text: formatChartFile(chart),
      })),
      ...DIFFICULTIES.map((difficulty) => ({
        path: join(songReportsPath, `decisions-${difficulty}.csv`),
        text: formatDecisionTable(plans[difficulty]),
      })),
      ...songCharts.charts.flatMap(({ laneCount, difficulty, variantCharts }) => {
        const lanePlans = modelPlans.get(laneCount);
        if (lanePlans === undefined) {
          return [];
        }
        return (['hybrid', 'model'] as const).map((name) => ({
          path: join(songReportsPath, `decisions-${difficulty}-${name}-${laneCount}k.csv`),
          text: formatDecisionTable(
            variantCharts.find((variant) => variant.name === name)?.plan ??
              lanePlans[name][difficulty],
          ),
        }));
      }),
      {
        path: join(songReportsPath, 'report.json'),
        text: formatSongReport(
          songCharts,
          inputHash,
          features.generatorVersion,
          modelChartSet.usable,
        ),
      },
      {
        path: join(songReportsPath, 'phrases.csv'),
        text: formatPhraseTable(songCharts),
      },
      ...(options.isComparingLanes === true
        ? [
            {
              path: join(songReportsPath, 'lane-comparison.json'),
              text:
                JSON.stringify({
                  version: LANE_PREVIEW_VERSION,
                  inputHash,
                  songKey: song.key,
                  audioToVideoOffsetMs: features.audioToVideoOffsetMs,
                  charts: songCharts.charts.flatMap(({ difficulty, chosen, comparison }) => {
                    if (comparison === undefined) return [];
                    return [
                      {
                        difficulty,
                        chosen,
                        ...comparison,
                      },
                    ];
                  }),
                }) + '\n',
            },
          ]
        : []),
      ...(modelPlans.size === 0
        ? []
        : songCharts.charts.flatMap(({ fileUrl, variantCharts }) =>
            variantCharts.map(({ name, chart }) => ({
              path: resolve(songReportsPath, VARIANTS_DIR_NAME, name, chartPathOf(fileUrl)),
              text: formatChartFile(chart),
            })),
          )),
    ];
    const songFilePaths = new Set(songFiles.map((file) => file.path));
    const stalePaths = [
      join(songReportsPath, 'lane-comparison.json'),
      ...DIFFICULTIES.flatMap((difficulty) =>
        LANE_COUNTS.flatMap((laneCount) =>
          (['hybrid', 'model'] as const).map((name) =>
            join(songReportsPath, `decisions-${difficulty}-${name}-${laneCount}k.csv`),
          ),
        ),
      ),
      ...song.charts.flatMap(({ fileUrl }) =>
        VARIANT_NAMES.map((name) =>
          resolve(songReportsPath, VARIANTS_DIR_NAME, name, chartPathOf(fileUrl)),
        ),
      ),
    ].filter((path) => !songFilePaths.has(path));
    for (const path of [songReportsPath, ...songFilePaths, ...stalePaths]) {
      if (!isWithin(await findRealPath(path), reportsPath)) {
        throw new Error(`A report path resolves outside the reports dir: ${path}`);
      }
    }
    for (const path of stalePaths) {
      await rm(path, { force: true });
    }
    for (const { path, text } of songFiles) {
      await mkdir(dirname(path), { recursive: true });
      await writeFileAtomically(pathToFileURL(path), text);
    }
    if (options.isWriting) {
      for (const { fileUrl, chart } of songCharts.charts) {
        await writeFileAtomically(fileUrl, formatChartFile(chart));
      }
      await updateSeedLevels(options.dataDir, new Map([[song.key, songCharts.levels]]));
    }
    runs.set(song.key, {
      kind: 'generated',
      inputHash,
      outputs: Object.fromEntries(
        songFiles.map(({ path, text }) => [relative(reportsDirPath, path), hashText(text)]),
      ),
      levels: Object.fromEntries(
        songCharts.charts.map(({ fileUrl, level }) => [chartPathOf(fileUrl), level]),
      ),
    });
    manifestEntries.set(
      song.key,
      formatManifestEntry(songCharts, features, inputHash, calibrationSha256, modelChartSet),
    );
    summaryRows.set(
      song.key,
      songCharts.charts.map(({ laneCount, difficulty, chart, level, warnings }) =>
        formatCsvLine([
          song.key,
          song.title,
          String(laneCount),
          difficulty,
          String(chart.notes.length),
          measureNotesPerSecond(chart).toFixed(NPS_DECIMALS),
          String(level),
          warnings === null ? '' : String(warnings.length),
          'generated',
          '',
        ]),
      ),
    );
    await writeState();
  }

  await writeState();
  await writeFileAtomically(
    new URL(SUMMARY_FILE_NAME, options.reportsDir),
    [
      formatCsvLine(SUMMARY_COLUMNS),
      ...targetSongs.flatMap((song) => summaryRows.get(song.key) ?? []),
    ].join(''),
  );
  const keysOf = (kind: SongRun['kind']): string[] =>
    targetSongs
      .filter((song) => runs.get(song.key)?.kind === kind && !resumedSongKeys.includes(song.key))
      .map((song) => song.key);
  const summary: GenerateChartsSummary = {
    generatedSongKeys: keysOf('generated'),
    skippedSongKeys: keysOf('skipped'),
    failedSongKeys: keysOf('failed'),
    resumedSongKeys,
  };
  await writeFileAtomically(
    new URL(RUN_FILE_NAME, options.reportsDir),
    `${JSON.stringify(
      {
        runId: options.runId ?? null,
        ...summary,
      },
      null,
      2,
    )}\n`,
  );
  return summary;
}

async function runGenerateCharts(args: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      data: { type: 'string' },
      baseline: { type: 'string' },
      features: { type: 'string' },
      out: { type: 'string' },
      calibration: { type: 'string' },
      envelopes: { type: 'string' },
      'model-charts': { type: 'string' },
      'compare-lanes': {
        type: 'boolean',
        default: false,
      },
      write: {
        type: 'boolean',
        default: false,
      },
      'allow-real-seed': {
        type: 'boolean',
        default: false,
      },
      resume: {
        type: 'boolean',
        default: false,
      },
      'run-id': { type: 'string' },
    },
    allowPositionals: true,
  });
  const usage =
    'Usage: generateCharts.ts --data <seed data dir> [--baseline <baseline seed data dir>] --features <features dir> --out <reports dir> --calibration <calibration file> --envelopes <onset envelope dir> [--model-charts <model chart dir>] [--compare-lanes] [--write] [--allow-real-seed] [--resume] [--run-id <id>] [songKey...]';
  const toDirectoryUrl = (path: string): URL => pathToFileURL(`${resolve(path)}/`);
  const summary = await generateSeedCharts({
    dataDir: toDirectoryUrl(requireDefined(values.data, usage)),
    ...(values.baseline === undefined ? {} : { baselineDir: toDirectoryUrl(values.baseline) }),
    featuresDir: toDirectoryUrl(requireDefined(values.features, usage)),
    reportsDir: toDirectoryUrl(requireDefined(values.out, usage)),
    isWriting: values.write,
    isComparingLanes: values['compare-lanes'],
    canWriteRealSeed: values['allow-real-seed'],
    isResuming: values.resume,
    ...(values['run-id'] === undefined ? {} : { runId: values['run-id'] }),
    calibrationUrl: pathToFileURL(resolve(requireDefined(values.calibration, usage))),
    envelopesDir: toDirectoryUrl(requireDefined(values.envelopes, usage)),
    ...(values['model-charts'] === undefined
      ? {}
      : { modelChartsDir: toDirectoryUrl(values['model-charts']) }),
    songKeys: positionals,
  });
  console.warn(
    `generated ${summary.generatedSongKeys.length}, resumed ${summary.resumedSongKeys.length}, skipped ${summary.skippedSongKeys.length}, failed ${summary.failedSongKeys.length}`,
  );
  if (summary.skippedSongKeys.length > 0 || summary.failedSongKeys.length > 0) {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  runGenerateCharts(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
