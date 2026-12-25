import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import { isRecord } from '../../../src/typeGuards.js';
import { loadSeedManifest, updateSeedLevels } from '../seedManifest.js';
import { ARRANGEMENT_VERSION } from './arrangementComparison.js';
import { InvalidCalibrationError, parseCalibration } from './calibration.js';
import {
  InvalidChartFeaturesError,
  parseChartFeatures,
  type ChartFeatures,
} from './chartFeatures.js';
import { measureNotesPerSecond } from './chartLevel.js';
import { parseOnsetEnvelope } from './chartMetrics.js';
import { formatSongFiles } from './generationFiles.js';
import {
  findFeaturesUrl,
  findTargetSongs,
  parseModelCharts,
  readModelChartTexts,
  readOptionalText,
} from './generationInputs.js';
import { formatManifestEntry, sumModelCounts } from './generationReports.js';
import { readRunState, readVersionedSongs, writeFileAtomically } from './generationState.js';
import {
  NPS_DECIMALS,
  formatChartFile,
  formatCsvLine,
  roundReportValue,
} from './generationTables.js';
import {
  CHARTGEN_VERSION,
  VARIANTS_DIR_NAME,
  type GenerateChartsOptions,
  type GenerateChartsSummary,
  type ModelChartSet,
  type SongRun,
} from './generationTypes.js';
import { LANE_PREVIEW_VERSION } from './laneComparison.js';
import { FULL_VERSION } from './fullChart.js';
import { PERFORMANCE_VERSION } from './performance.js';
import { VARIANT_NAMES, buildSongCharts, type SongCharts } from './songCharts.js';
import { SUSTAIN_VERSION } from './sustain.js';
export { findFeaturesUrl, findTargetSongs, readChartFeatures } from './generationInputs.js';
export { formatChartFile, formatCsvLine } from './generationTables.js';
export {
  CHARTGEN_VERSION,
  type GenerateChartsOptions,
  type GenerateChartsSummary,
} from './generationTypes.js';

const STATE_FILE_NAME = 'state.json';

const REAL_SEED_DIR = new URL('../data/', import.meta.url);

const RUN_FILE_NAME = 'run.json';

const MANIFEST_FILE_NAME = 'manifest.json';

const CANDIDATES_DIR_NAME = 'candidates';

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

export async function generateSeedCharts(
  options: GenerateChartsOptions,
): Promise<GenerateChartsSummary> {
  const isSustainRequired = options.isComparingSustain || options.isComparingFull;
  const isPerformanceRequired = options.isComparingPerformance || isSustainRequired;
  const modes = [
    ...(options.isComparingFull ? ['--compare-full'] : []),
    ...(options.isComparingSustain ? ['--compare-sustain'] : []),
    ...(options.isComparingPerformance ? ['--compare-performance'] : []),
    ...(options.isComparingArrangement ? ['--compare-arrangement'] : []),
    ...(options.isComparingLanes ? ['--compare-lanes'] : []),
  ];
  if (modes.length > 1) throw new Error('Choose one preview mode');
  const preview = modes[0];
  const isPreview = preview !== undefined;
  if (isPreview && (options.isWriting || options.isResuming === true))
    throw new Error(`${preview} cannot write or resume`);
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
  if (isPreview && (await readdir(options.reportsDir)).length > 0)
    throw new Error(`${preview} requires an empty output directory`);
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
      .update(isPreview ? LANE_PREVIEW_VERSION : '')
      .update(options.isComparingArrangement || isPerformanceRequired ? ARRANGEMENT_VERSION : '')
      .update(isPerformanceRequired ? PERFORMANCE_VERSION : '')
      .update(isSustainRequired ? SUSTAIN_VERSION : '')
      .update(options.isComparingFull ? FULL_VERSION : '')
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
        options.isComparingArrangement,
        options.isComparingPerformance,
        options.isComparingSustain,
        options.isComparingFull,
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

    const songReportsPath = fileURLToPath(
      new URL(`${encodeURIComponent(song.key)}/`, options.reportsDir),
    );
    const songFiles = formatSongFiles({
      options,
      songCharts,
      features,
      modelChartSet,
      inputHash,
      dataPath,
      reportsDirPath,
      candidatesPath,
      songReportsPath,
    });
    const songFilePaths = new Set(songFiles.map((file) => file.path));
    const stalePaths = [
      join(songReportsPath, 'lane-comparison.json'),
      join(songReportsPath, 'arrangement-comparison.json'),
      join(songReportsPath, 'performance-comparison.json'),
      join(songReportsPath, 'sustain-comparison.json'),
      join(songReportsPath, 'full-comparison.json'),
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
      'compare-full': {
        type: 'boolean',
        default: false,
      },
      'compare-sustain': {
        type: 'boolean',
        default: false,
      },
      'compare-performance': {
        type: 'boolean',
        default: false,
      },
      'compare-arrangement': {
        type: 'boolean',
        default: false,
      },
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
    'Usage: generateCharts.ts --data <seed data dir> [--baseline <baseline seed data dir>] --features <features dir> --out <reports dir> --calibration <calibration file> --envelopes <onset envelope dir> [--model-charts <model chart dir>] [--compare-lanes | --compare-arrangement | --compare-performance | --compare-sustain | --compare-full] [--write] [--allow-real-seed] [--resume] [--run-id <id>] [songKey...]';
  const toDirectoryUrl = (path: string): URL => pathToFileURL(`${resolve(path)}/`);
  const summary = await generateSeedCharts({
    dataDir: toDirectoryUrl(requireDefined(values.data, usage)),
    ...(values.baseline === undefined ? {} : { baselineDir: toDirectoryUrl(values.baseline) }),
    featuresDir: toDirectoryUrl(requireDefined(values.features, usage)),
    reportsDir: toDirectoryUrl(requireDefined(values.out, usage)),
    isWriting: values.write,
    isComparingLanes: values['compare-lanes'],
    isComparingArrangement: values['compare-arrangement'],
    isComparingPerformance: values['compare-performance'],
    isComparingSustain: values['compare-sustain'],
    isComparingFull: values['compare-full'],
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
