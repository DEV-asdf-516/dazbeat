import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { parseChart } from '../../../src/data/chartSchema.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { parseJson } from '../../../src/json.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import { msToSec } from '../../../src/time.js';
import { isFiniteNumber, isOneOf, isRecord, isString } from '../../../src/typeGuards.js';
import { buildChartTimeline } from './beatGrid.js';
import {
  findDensityGroupStartsMs,
  isInVideoRange,
  measureChart,
  parseOnsetEnvelope,
  WHOLE_RANGE,
  type ChartMetrics,
  type PhraseLanes,
  type SegmentMetrics,
  type VideoRange,
} from './chartMetrics.js';
import { planPhrases, type Phrase } from './phrasePlan.js';
import { describeRhythmLines } from './rhythmLine.js';
import {
  findFeaturesUrl,
  findTargetSongs,
  formatCsvLine,
  readChartFeatures,
} from './generateCharts.js';
import { findChartTimeBounds } from './songCharts.js';
import type { SeedSong } from '../seedManifest.js';

export interface ChartVariant {
  readonly label: string;
  readonly dataDir: URL;
}

export interface MeasureChartsOptions {
  readonly dataDir: URL;
  readonly featuresDir: URL;
  readonly variants: readonly ChartVariant[];
  readonly outDir: URL;
  readonly laneCounts: readonly LaneCount[];
  readonly difficulties: readonly Difficulty[];
  readonly range: VideoRange | null;
  readonly songKeys: readonly string[];
  readonly envelopesDir?: URL;
  readonly referencesDir?: URL;
  readonly attackTruthDir?: URL;
  readonly holdoutSongKeys?: readonly string[];
  readonly baseVariant?: string;
}

type Comparison =
  { readonly kind: 'policy' } | { readonly kind: 'matched'; readonly against: string };

type SongGroup = 'tuned' | 'holdout';

interface MeasuredRow {
  readonly songKey: string;
  readonly title: string;
  readonly phrases: readonly Phrase[];
  readonly variant: string;
  readonly comparison: Comparison;
  readonly group: SongGroup;
  readonly laneCount: LaneCount;
  readonly difficulty: Difficulty;
  readonly range: VideoRange;
  readonly metrics: ChartMetrics;
  readonly lowerSharedShare: number | null;
}

const METRIC_COLUMNS = [
  'song',
  'variant',
  'comparison',
  'matchedWith',
  'group',
  'laneCount',
  'difficulty',
  'startMs',
  'endMs',
  'notes',
  'nps',
  'peak2s',
  'phraseNotes',
  'chords',
  'chordShapes',
  'leftNotes',
  'rightNotes',
  'centerNotes',
  'fastSameHand',
  'fastJack',
  'patterns',
  'topPattern',
  'trill',
  'staircase',
  'holds',
  'otherHandDuringHold',
  'sameHandDuringHold',
  'doubleHold',
  'heldMs',
  'doubleHeldMs',
  'bothHandsHeldMs',
  'lineKeep',
  'lineRests',
  'brokenLineRests',
  'lowerShared',
  'quickJack',
  'handBias',
  'maxHandNps',
  'phraseContrast',
  'motifRhythmKeep',
  'motifLaneKeep',
  'crossCopy',
  'unmatched',
  'onsetProximity',
  'weakOnsetShare',
  'envelopePrecision',
  'envelopeRecall',
  'envelopeF',
  'residualMedianMs',
  'residualP10Ms',
  'residualP90Ms',
  'restViolations',
  'separatedAttackKeep',
  'holdAgreement',
  'rhythmGroupCompleteness',
  'voiceContinuity',
  'segmentStartsMs',
  'driftMs',
  'beatOffsetMs',
  'beatHitRate',
  'downbeatContrast',
  'referencePrecision',
  'referenceRecall',
  'referenceF1',
  'ngramKeep',
  'phraseKeep',
  'referenceBeatOffsetMs',
  'referenceBeatHitRate',
  'referenceDownbeatContrast',
  'truthPrecision',
  'truthRecall',
  'truthF1',
];

const CHANGE_COLUMNS = [
  'song',
  'variant',
  'base',
  'laneCount',
  'difficulty',
  'sharedStartShare',
  'phrases',
  'rhythmChangedPhrases',
  'sameRhythmLaneChangedPhrases',
  'sameRhythmLessStrainPhrases',
  'sameRhythmMoreStrainPhrases',
];

const SUMMARY_KEYS = [
  'notes',
  'nps',
  'peak2s',
  'chords',
  'holds',
  'quickJackPer100',
  'fastSameHandPer100',
  'fastJackPer100',
  'topPatternShare',
  'trillShare',
  'staircaseShare',
  'handBias',
  'maxHandNps',
  'sameHandDuringHold',
  'doubleHold',
  'heldMs',
  'doubleHeldMs',
  'bothHandsHeldMs',
  'lineKeep',
  'brokenLineRestShare',
  'phraseContrast',
  'motifRhythmKeep',
  'motifLaneKeep',
  'crossCopy',
  'onsetProximity',
  'weakOnsetShare',
  'envelopePrecision',
  'envelopeRecall',
  'envelopeF',
  'residualMedianMs',
  'restViolationPer100',
  'separatedAttackKeep',
  'holdAgreement',
  'rhythmGroupCompleteness',
  'voiceContinuity',
  'referenceF1',
  'ngramKeep',
  'phraseKeep',
  'truthF1',
] as const;

type SummaryKey = (typeof SUMMARY_KEYS)[number];

interface ChangeExample {
  readonly songKey: string;
  readonly score: number;
  readonly text: string;
}

const EXAMPLE_COUNT = 12;
const ALIGNMENT_REPORT_FILE_NAME = 'alignment.json';
const VARIANT_MANIFEST_FILE_NAME = 'manifest.json';
const LEGACY_ALIGNED_LANE_COUNT = 4;
const SONG_GROUPS: readonly SongGroup[] = ['tuned', 'holdout'];
const WORST_CASES: readonly {
  readonly title: string;
  readonly key: SummaryKey;
  readonly order: 'lowest' | 'highest';
}[] = [
  {
    title: '낮은 onset F',
    key: 'envelopeF',
    order: 'lowest',
  },
  {
    title: '같은 손 빠른 연속 (100노트당)',
    key: 'fastSameHandPer100',
    order: 'highest',
  },
  {
    title: '짧은 연타 (100노트당)',
    key: 'quickJackPer100',
    order: 'highest',
  },
  {
    title: '한 손 최대 NPS',
    key: 'maxHandNps',
    order: 'highest',
  },
];
const EXAMPLE_LANES = 24;
const METRIC_DECIMALS = 3;

const SHARE_DECIMALS = 2;
const PERCENT = 100;

function formatShapes(shapes: ReadonlyMap<string, number>): string {
  return [...shapes]
    .toSorted(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))
    .map(([shape, count]) => `${shape}:${count}`)
    .join(' ');
}

function formatPercent(part: number, whole: number): string {
  return whole === 0 ? '-' : `${Math.round((PERCENT * part) / whole)}%`;
}

function formatOptional(value: number | null): string {
  return value === null ? '' : value.toFixed(METRIC_DECIMALS);
}

function formatRangeMs(valueMs: number): string {
  return Number.isFinite(valueMs) ? String(valueMs) : '';
}

function formatSegments(
  segments: readonly SegmentMetrics[],
  valueOf: (segment: SegmentMetrics) => number | null,
): string {
  return segments
    .map((segment) => {
      const value = valueOf(segment);
      return value === null ? '-' : value.toFixed(METRIC_DECIMALS);
    })
    .join(' ');
}

function describeComparison(comparison: Comparison): string {
  return comparison.kind === 'policy' ? 'policy' : `matched:${comparison.against}`;
}

function formatMetricsCsv(rows: readonly MeasuredRow[]): string {
  const lines = rows.map(
    ({
      songKey,
      variant,
      comparison,
      group,
      laneCount,
      difficulty,
      range,
      metrics,
      lowerSharedShare,
    }) =>
      formatCsvLine([
        songKey,
        variant,
        comparison.kind,
        comparison.kind === 'matched' ? comparison.against : '',
        group,
        String(laneCount),
        difficulty,
        formatRangeMs(range.startMs),
        formatRangeMs(range.endMs),
        String(metrics.noteCount),
        metrics.notesPerSecond.toFixed(SHARE_DECIMALS),
        String(metrics.peakNotes),
        metrics.phraseNoteCounts.join(' '),
        String(metrics.chordCount),
        formatShapes(metrics.chordShapes),
        String(metrics.handNoteCounts.left),
        String(metrics.handNoteCounts.right),
        String(metrics.handNoteCounts.center),
        String(metrics.fastSameHandCount),
        String(metrics.fastJackCount),
        String(metrics.patternCount),
        String(metrics.topPatternCount),
        String(metrics.trillPatternCount),
        String(metrics.staircasePatternCount),
        String(metrics.holdCount),
        String(metrics.otherHandDuringHoldCount),
        String(metrics.sameHandDuringHoldCount),
        String(metrics.doubleHoldCount),
        metrics.heldMs.toFixed(0),
        metrics.doubleHeldMs.toFixed(0),
        metrics.bothHandsHeldMs.toFixed(0),
        formatOptional(metrics.lineKeep),
        String(metrics.lineRestCount),
        String(metrics.brokenLineRestCount),
        lowerSharedShare === null ? '' : lowerSharedShare.toFixed(SHARE_DECIMALS),
        String(metrics.quickJackCount),
        metrics.handBias.toFixed(METRIC_DECIMALS),
        metrics.maxHandNotesPerSecond.toFixed(SHARE_DECIMALS),
        formatOptional(metrics.phraseContrast),
        formatOptional(metrics.motifRhythmKeep),
        formatOptional(metrics.motifLaneKeep),
        formatOptional(metrics.crossCopyShare),
        String(metrics.unmatchedNoteCount),
        formatOptional(metrics.onsetProximity),
        formatOptional(metrics.weakOnsetShare),
        formatOptional(metrics.envelopeMatch?.precision ?? null),
        formatOptional(metrics.envelopeMatch?.recall ?? null),
        formatOptional(metrics.envelopeMatch?.f ?? null),
        formatOptional(metrics.residual?.medianMs ?? null),
        formatOptional(metrics.residual?.p10Ms ?? null),
        formatOptional(metrics.residual?.p90Ms ?? null),
        String(metrics.restViolationCount),
        formatOptional(metrics.separatedAttackKeep),
        formatOptional(metrics.holdAgreement),
        formatOptional(metrics.rhythmGroupCompleteness),
        formatOptional(metrics.voiceContinuity),
        metrics.segments.map(({ startMs }) => String(startMs)).join(' '),
        formatSegments(metrics.segments, ({ driftMs }) => driftMs),
        formatSegments(metrics.segments, ({ beatOffsetMs }) => beatOffsetMs),
        formatSegments(metrics.segments, ({ beatHitRate }) => beatHitRate),
        formatSegments(metrics.segments, ({ downbeatContrast }) => downbeatContrast),
        formatOptional(metrics.referenceMatch?.precision ?? null),
        formatOptional(metrics.referenceMatch?.recall ?? null),
        formatOptional(metrics.referenceMatch?.f ?? null),
        formatOptional(metrics.ngramKeep),
        formatOptional(metrics.phraseKeep),
        formatSegments(metrics.segments, ({ referenceBeatOffsetMs }) => referenceBeatOffsetMs),
        formatSegments(metrics.segments, ({ referenceBeatHitRate }) => referenceBeatHitRate),
        formatSegments(
          metrics.segments,
          ({ referenceDownbeatContrast }) => referenceDownbeatContrast,
        ),
        formatOptional(metrics.attackTruthMatch?.precision ?? null),
        formatOptional(metrics.attackTruthMatch?.recall ?? null),
        formatOptional(metrics.attackTruthMatch?.f ?? null),
      ]),
  );
  return [formatCsvLine(METRIC_COLUMNS), ...lines].join('');
}

function formatMetricsTable(rows: readonly MeasuredRow[]): string {
  const header = [
    '곡',
    '후보',
    '비교',
    '키',
    '난이도',
    '노트',
    'NPS',
    '2초 피크',
    '4마디별 노트',
    '동시타(조합)',
    '왼손:오른손',
    '같은 손 빠른 연속',
    '빠른 연타',
    '최다 4노트 모양',
    'ABAB',
    '계단',
    '홀드',
    '홀드 중 반대 손',
    '홀드 중 같은 손',
    '겹홀드',
    '아래 난이도 공유',
    'onset F',
  ];
  const lines = rows.map(
    ({ songKey, variant, comparison, laneCount, difficulty, metrics, lowerSharedShare }) => {
      const { handNoteCounts, patternCount } = metrics;
      return `| ${[
        songKey,
        variant,
        describeComparison(comparison),
        `${laneCount}K`,
        difficulty,
        String(metrics.noteCount),
        metrics.notesPerSecond.toFixed(SHARE_DECIMALS),
        String(metrics.peakNotes),
        metrics.phraseNoteCounts.join(' '),
        `${metrics.chordCount} (${formatShapes(metrics.chordShapes)})`,
        `${handNoteCounts.left}:${handNoteCounts.right}`,
        String(metrics.fastSameHandCount),
        String(metrics.fastJackCount),
        formatPercent(metrics.topPatternCount, patternCount),
        formatPercent(metrics.trillPatternCount, patternCount),
        formatPercent(metrics.staircasePatternCount, patternCount),
        String(metrics.holdCount),
        String(metrics.otherHandDuringHoldCount),
        String(metrics.sameHandDuringHoldCount),
        String(metrics.doubleHoldCount),
        lowerSharedShare === null ? '-' : `${Math.round(PERCENT * lowerSharedShare)}%`,
        metrics.envelopeMatch === null ? '-' : metrics.envelopeMatch.f.toFixed(METRIC_DECIMALS),
      ].join(' | ')} |`;
    },
  );
  return [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => ' --- ').join('|')}|`,
    ...lines,
    '',
  ].join('\n');
}

const NOT_HUMAN_LEGACY_KEYS: ReadonlySet<string> = new Set([
  'sample',
  'karma',
  'lucy',
  'moechakka',
]);

interface AlignedReference {
  readonly youtubeVideoId: string;
  readonly laneCount: number;
  readonly difficulties: ReadonlySet<Difficulty>;
}

async function readAlignedReferences(
  referencesDir: URL,
): Promise<ReadonlyMap<string, AlignedReference>> {
  const reportUrl = new URL(ALIGNMENT_REPORT_FILE_NAME, referencesDir);
  const text = await readFile(reportUrl, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      throw new Error(
        `The references dir has no alignment report, so the origin of its charts is unknown; run align_reference.py into it first: ${fileURLToPath(reportUrl)}`,
      );
    }
    throw error;
  });
  const entries = parseJson(text);
  if (!Array.isArray(entries)) {
    throw new Error(`The alignment report is not a JSON list: ${fileURLToPath(reportUrl)}`);
  }
  const isDifficulty = isOneOf(DIFFICULTIES);
  return new Map(
    entries.flatMap((entry: unknown): [string, AlignedReference][] => {
      if (
        !isRecord(entry) ||
        entry['admitted'] !== true ||
        !isString(entry['songKey']) ||
        !isString(entry['youtubeVideoId'])
      ) {
        return [];
      }
      const legacySongKey = entry['legacySongKey'] ?? entry['songKey'];
      if (isString(legacySongKey) && NOT_HUMAN_LEGACY_KEYS.has(legacySongKey)) {
        return [];
      }
      const { difficulties, laneCount } = entry;
      return [
        [
          entry['songKey'],
          {
            youtubeVideoId: entry['youtubeVideoId'],
            laneCount: typeof laneCount === 'number' ? laneCount : LEGACY_ALIGNED_LANE_COUNT,
            difficulties: new Set(
              Array.isArray(difficulties) ? difficulties.filter(isDifficulty) : DIFFICULTIES,
            ),
          },
        ],
      ];
    }),
  );
}

interface VariantSong {
  readonly youtubeVideoId: string;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly chartUrls: ReadonlyMap<string, URL>;
}

function chartKeyOf(laneCount: LaneCount, difficulty: Difficulty): string {
  return `${laneCount} ${difficulty}`;
}

async function readVariantSongs(variantDir: URL): Promise<ReadonlyMap<string, VariantSong> | null> {
  const manifestUrl = new URL(VARIANT_MANIFEST_FILE_NAME, variantDir);
  const text = await readFile(manifestUrl, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (text === null) {
    return null;
  }
  const manifest = parseJson(text);
  const songs = isRecord(manifest) ? manifest['songs'] : undefined;
  if (!Array.isArray(songs)) {
    throw new Error(`The variant manifest has no song list: ${fileURLToPath(manifestUrl)}`);
  }
  const entries = songs.map((song: unknown): [string, VariantSong] => {
    if (
      !isRecord(song) ||
      !isString(song['key']) ||
      !isString(song['youtubeVideoId']) ||
      !isFiniteNumber(song['gameStartMs']) ||
      !isFiniteNumber(song['gameEndMs']) ||
      !isRecord(song['charts'])
    ) {
      throw new Error(
        `A variant manifest song lacks its key, video, game range or charts: ${fileURLToPath(manifestUrl)}`,
      );
    }
    const { charts } = song;
    const chartUrls = LANE_COUNTS.flatMap((laneCount) =>
      DIFFICULTIES.flatMap((difficulty): [string, URL][] => {
        const paths = charts[`${laneCount}`];
        const path = isRecord(paths) ? paths[difficulty] : undefined;
        if (!isString(path)) {
          return [];
        }
        const url = new URL(path, variantDir);
        if (isAbsolute(path) || URL.canParse(path) || !url.href.startsWith(variantDir.href)) {
          throw new Error(`A variant manifest chart path leaves its dir: ${path}`);
        }
        return [[chartKeyOf(laneCount, difficulty), url]];
      }),
    );
    return [
      song['key'],
      {
        youtubeVideoId: song['youtubeVideoId'],
        gameStartMs: song['gameStartMs'],
        gameEndMs: song['gameEndMs'],
        chartUrls: new Map(chartUrls),
      },
    ];
  });
  const keys = entries.map(([key]) => key);
  const duplicateKeys = new Set(keys.filter((key, index) => keys.indexOf(key) !== index));
  if (duplicateKeys.size > 0) {
    throw new Error(
      `The variant manifest lists a song twice: ${[...duplicateKeys].join(', ')} in ${fileURLToPath(manifestUrl)}`,
    );
  }
  return new Map(entries);
}

function findMissingChartReason(
  variantSong: VariantSong | undefined,
  chartUrl: URL | undefined,
): string {
  if (chartUrl !== undefined) {
    return 'no candidate chart file';
  }
  return variantSong === undefined
    ? 'seed has no such chart'
    : 'variant manifest has no such chart';
}

function findVariantSkipReason(
  song: SeedSong,
  variantSongs: ReadonlyMap<string, VariantSong> | null,
): string | null {
  if (variantSongs === null) {
    return null;
  }
  const variantSong = variantSongs.get(song.key);
  if (variantSong === undefined) {
    return 'variant manifest has no such song';
  }
  if (variantSong.youtubeVideoId !== song.youtubeVideoId) {
    return 'variant song is another video';
  }
  if (variantSong.gameStartMs !== song.gameStartMs || variantSong.gameEndMs !== song.gameEndMs) {
    return 'variant song has another game range';
  }
  return null;
}

interface AttackTruth {
  readonly source: string;
  readonly attacksMs: readonly number[];
}

async function readAttackTruth(truthDir: URL, song: SeedSong): Promise<AttackTruth | null> {
  const url = new URL(`${encodeURIComponent(song.key)}.json`, truthDir);
  const text = await readFile(url, 'utf8').catch((error: unknown) => {
    if (isRecord(error) && error['code'] === 'ENOENT') {
      return null;
    }
    throw error;
  });
  if (text === null) {
    return null;
  }
  const input = parseJson(text);
  const attacksMs: unknown = isRecord(input) ? input['attacksMs'] : undefined;
  const source = isRecord(input) ? input['source'] : undefined;
  const times = Array.isArray(attacksMs) ? attacksMs.filter(isFiniteNumber) : [];
  if (
    !isRecord(input) ||
    input['songKey'] !== song.key ||
    input['youtubeVideoId'] !== song.youtubeVideoId ||
    !isString(source) ||
    source === '' ||
    !Array.isArray(attacksMs) ||
    times.length !== attacksMs.length
  ) {
    throw new Error(
      `The attack truth file must name this song and its video, a source and a list of attack times in ms: ${fileURLToPath(url)}`,
    );
  }
  return {
    source,
    attacksMs: [...new Set(times)].toSorted((a, b) => a - b),
  };
}

export async function readVariantChart(
  song: SeedSong,
  scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
  dirs: { readonly dataDir: URL; readonly variantDir: URL },
): Promise<Chart> {
  const chartUrl = requireDefined(
    findVariantChartUrl(song, scope, dirs),
    'Missing seed chart',
    `${song.key} ${scope.laneCount} ${scope.difficulty}`,
  );
  return readChartAt(chartUrl, song, scope);
}

function findVariantChartUrl(
  song: SeedSong,
  scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
  dirs: { readonly dataDir: URL; readonly variantDir: URL },
): URL | undefined {
  const { laneCount, difficulty } = scope;
  const seedChart = song.charts.find(
    (chart) => chart.laneCount === laneCount && chart.difficulty === difficulty,
  );
  if (seedChart === undefined) {
    return undefined;
  }
  return new URL(
    relative(fileURLToPath(dirs.dataDir), fileURLToPath(seedChart.fileUrl)),
    dirs.variantDir,
  );
}

async function readChartAt(
  chartUrl: URL,
  song: SeedSong,
  scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
): Promise<Chart> {
  const { laneCount, difficulty } = scope;
  return parseChart(
    parseJson(await readFile(chartUrl, 'utf8')),
    {
      id: song.key,
      gameStartMs: song.gameStartMs,
      gameEndMs: song.gameEndMs,
    },
    difficulty,
    laneCount,
  );
}

export function parseLaneCounts(text: string): LaneCount[] {
  const isLaneCount = isOneOf(LANE_COUNTS);
  return text.split(',').map((item) => {
    const laneCount = Number(item);
    if (!isLaneCount(laneCount)) {
      throw new Error(`Unknown lane count: ${item}`);
    }
    return laneCount;
  });
}

export function parseDifficulties(text: string): Difficulty[] {
  const isDifficulty = isOneOf(DIFFICULTIES);
  return text.split(',').map((item) => {
    if (!isDifficulty(item)) {
      throw new Error(`Unknown difficulty: ${item}`);
    }
    return item;
  });
}

export function parseVideoRange(text: string): VideoRange {
  const match = /^(\d+)-(\d+)$/.exec(text);
  if (match === null) {
    throw new Error(`Range must look like <startMs>-<endMs>: ${text}`);
  }
  return {
    startMs: Number(match[1]),
    endMs: Number(match[2]),
  };
}

function summarizeRow({ metrics }: MeasuredRow): Readonly<Record<SummaryKey, number | null>> {
  const per100 = (count: number): number =>
    metrics.noteCount === 0 ? 0 : (PERCENT * count) / metrics.noteCount;
  const shareOfPatterns = (count: number): number | null =>
    metrics.patternCount === 0 ? null : count / metrics.patternCount;
  return {
    notes: metrics.noteCount,
    nps: metrics.notesPerSecond,
    peak2s: metrics.peakNotes,
    chords: metrics.chordCount,
    holds: metrics.holdCount,
    quickJackPer100: per100(metrics.quickJackCount),
    fastSameHandPer100: per100(metrics.fastSameHandCount),
    fastJackPer100: per100(metrics.fastJackCount),
    topPatternShare: shareOfPatterns(metrics.topPatternCount),
    trillShare: shareOfPatterns(metrics.trillPatternCount),
    staircaseShare: shareOfPatterns(metrics.staircasePatternCount),
    handBias: metrics.handBias,
    maxHandNps: metrics.maxHandNotesPerSecond,
    sameHandDuringHold: metrics.sameHandDuringHoldCount,
    doubleHold: metrics.doubleHoldCount,
    heldMs: metrics.heldMs,
    doubleHeldMs: metrics.doubleHeldMs,
    bothHandsHeldMs: metrics.bothHandsHeldMs,
    lineKeep: metrics.lineKeep,
    brokenLineRestShare:
      metrics.lineRestCount === 0 ? null : metrics.brokenLineRestCount / metrics.lineRestCount,
    phraseContrast: metrics.phraseContrast,
    motifRhythmKeep: metrics.motifRhythmKeep,
    motifLaneKeep: metrics.motifLaneKeep,
    crossCopy: metrics.crossCopyShare,
    onsetProximity: metrics.onsetProximity,
    weakOnsetShare: metrics.weakOnsetShare,
    envelopePrecision: metrics.envelopeMatch?.precision ?? null,
    envelopeRecall: metrics.envelopeMatch?.recall ?? null,
    envelopeF: metrics.envelopeMatch?.f ?? null,
    residualMedianMs: metrics.residual?.medianMs ?? null,
    restViolationPer100: per100(metrics.restViolationCount),
    separatedAttackKeep: metrics.separatedAttackKeep,
    holdAgreement: metrics.holdAgreement,
    rhythmGroupCompleteness: metrics.rhythmGroupCompleteness,
    voiceContinuity: metrics.voiceContinuity,
    referenceF1: metrics.referenceMatch?.f ?? null,
    ngramKeep: metrics.ngramKeep,
    phraseKeep: metrics.phraseKeep,
    truthF1: metrics.attackTruthMatch?.f ?? null,
  };
}

function formatSummary(rows: readonly MeasuredRow[]): string {
  const groups = new Map<string, MeasuredRow[]>();
  for (const row of rows) {
    for (const scope of [`${row.laneCount}K ${row.difficulty}`, 'all']) {
      const key = `${row.variant}|${describeComparison(row.comparison)}|${row.group}|${scope}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
  }
  const summary = [...groups].map(([key, groupRows]) => {
    const [variant, comparison, group, scope] = key.split('|');
    const summaries = groupRows.map((row) => summarizeRow(row));
    const means = Object.fromEntries(
      SUMMARY_KEYS.map((metric) => {
        const values = summaries.flatMap((item) => {
          const value = item[metric];
          return value === null ? [] : [value];
        });
        return [
          metric,
          values.length === 0
            ? null
            : Number(
                (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(
                  METRIC_DECIMALS,
                ),
              ),
        ];
      }),
    );
    return {
      variant,
      comparison,
      group,
      scope,
      charts: groupRows.length,
      songs: new Set(groupRows.map((row) => row.songKey)).size,
      means,
    };
  });
  return `${JSON.stringify(summary, null, 2)}\n`;
}

function formatChanges(
  rows: readonly MeasuredRow[],
  baseVariant: string,
): { readonly csv: string; readonly examples: string } {
  const baseRows = new Map(
    rows
      .filter((row) => row.variant === baseVariant)
      .map((row) => [`${row.songKey}|${row.laneCount}|${row.difficulty}`, row]),
  );
  const lines: string[] = [];
  const rhythmExamples: ChangeExample[] = [];
  const handExamples: ChangeExample[] = [];
  const describeLanes = (phraseLanes: PhraseLanes): string =>
    phraseLanes.laneSequence.slice(0, EXAMPLE_LANES).join(' ');
  for (const row of rows) {
    const base = baseRows.get(`${row.songKey}|${row.laneCount}|${row.difficulty}`);
    if (row.variant === baseVariant || base === undefined) {
      continue;
    }
    const union = new Set([...row.metrics.startTimesMs, ...base.metrics.startTimesMs]);
    const shared = [...row.metrics.startTimesMs].filter((timeMs) =>
      base.metrics.startTimesMs.has(timeMs),
    ).length;
    let rhythmChanged = 0;
    let laneChanged = 0;
    let lessStrain = 0;
    let moreStrain = 0;
    for (const [index, current] of row.metrics.phraseLanes.entries()) {
      const before = base.metrics.phraseLanes[index];
      const phrase = row.phrases[index];
      if (before === undefined || phrase === undefined || current.slots.size === 0) {
        continue;
      }
      const isSameRhythm =
        current.slots.size === before.slots.size &&
        [...current.slots].every((slot) => before.slots.has(slot));
      const where = `${row.title} (${row.songKey}) ${row.laneCount}K ${row.difficulty}, 구절 ${phrase.index} 마디 ${phrase.firstBar}~${phrase.lastBar} (${msToSec(phrase.startMs).toFixed(1)}초~, 주 소리 ${phrase.lead})`;
      if (!isSameRhythm) {
        rhythmChanged += 1;
        const kept = [...current.slots].filter((slot) => before.slots.has(slot)).length;
        rhythmExamples.push({
          songKey: row.songKey,
          score: current.slots.size + before.slots.size - 2 * kept,
          text: `- ${where}: 타격 자리 ${before.slots.size} → ${current.slots.size}, 공통 ${kept}\n  - 전: ${describeLanes(before)}\n  - 후: ${describeLanes(current)}`,
        });
        continue;
      }
      const isLaneChanged = [...current.lanesBySlot].some(
        ([slot, lanes]) => before.lanesBySlot.get(slot) !== lanes,
      );
      if (!isLaneChanged) {
        continue;
      }
      laneChanged += 1;
      lessStrain += current.strain < before.strain ? 1 : 0;
      moreStrain += current.strain > before.strain ? 1 : 0;
      if (current.strain < before.strain) {
        handExamples.push({
          songKey: row.songKey,
          score: before.strain - current.strain,
          text: `- ${where}: 같은 리듬, 빠른 같은 손 연속과 짧은 연타 ${before.strain} → ${current.strain}\n  - 전: ${describeLanes(before)}\n  - 후: ${describeLanes(current)}`,
        });
      }
    }
    lines.push(
      formatCsvLine([
        row.songKey,
        row.variant,
        baseVariant,
        String(row.laneCount),
        row.difficulty,
        (union.size === 0 ? 1 : shared / union.size).toFixed(METRIC_DECIMALS),
        String(row.metrics.phraseLanes.length),
        String(rhythmChanged),
        String(laneChanged),
        String(lessStrain),
        String(moreStrain),
      ]),
    );
  }
  const pick = (examples: readonly ChangeExample[]): string[] => {
    const seenSongs = new Set<string>();
    return examples
      .toSorted((a, b) => b.score - a.score || a.text.localeCompare(b.text))
      .filter(({ songKey }) => {
        if (seenSongs.has(songKey)) {
          return false;
        }
        seenSongs.add(songKey);
        return true;
      })
      .slice(0, EXAMPLE_COUNT)
      .map(({ text }) => text);
  };
  return {
    csv: [formatCsvLine(CHANGE_COLUMNS), ...lines].join(''),
    examples: [
      `# ${baseVariant} 대비 사례`,
      '',
      '레인은 시각 순서, 동시타는 `+` 로 잇는다. 레인 번호는 0부터다.',
      '',
      '## 리듬이 달라진 구절',
      '',
      ...pick(rhythmExamples),
      '',
      '## 같은 리듬에서 손 부담이 줄어든 구절',
      '',
      ...pick(handExamples),
      '',
    ].join('\n'),
  };
}

function formatWorstCases(rows: readonly MeasuredRow[]): string {
  const sections = SONG_GROUPS.flatMap((group) => {
    const groupRows = rows.filter((row) => row.group === group);
    if (groupRows.length === 0) {
      return [];
    }
    return [
      `## ${group}`,
      '',
      ...WORST_CASES.flatMap(({ title, key, order }) => {
        const ranked = groupRows
          .flatMap((row) => {
            const value = summarizeRow(row)[key];
            return value === null
              ? []
              : [
                  {
                    row,
                    value,
                  },
                ];
          })
          .toSorted((a, b) => (order === 'lowest' ? a.value - b.value : b.value - a.value))
          .slice(0, EXAMPLE_COUNT);
        return [
          `### ${title}`,
          '',
          ...ranked.map(
            ({ row, value }) =>
              `- ${row.title} (${row.songKey}) ${row.variant} ${row.laneCount}K ${row.difficulty}: ${value.toFixed(METRIC_DECIMALS)}`,
          ),
          '',
        ];
      }),
    ];
  });
  return ['# 최악 사례', '', ...sections].join('\n');
}

function trimToNoteCount(
  chart: Chart,
  range: VideoRange,
  metrics: ChartMetrics,
  noteCount: number,
): Chart {
  const audibilityOf = (note: Note): number =>
    metrics.audibilityByTimeMs.get(note.timeMs - chart.offsetMs) ?? Number.NEGATIVE_INFINITY;
  const measured = chart.notes.filter((note) =>
    isInVideoRange(range, note.timeMs - chart.offsetMs),
  );
  const dropped = new Set(
    measured
      .toSorted(
        (a, b) => audibilityOf(a) - audibilityOf(b) || a.timeMs - b.timeMs || a.lane - b.lane,
      )
      .slice(0, measured.length - noteCount),
  );
  return {
    ...chart,
    notes: chart.notes.filter((note) => !dropped.has(note)),
  };
}

export async function measureSeedCharts(options: MeasureChartsOptions): Promise<void> {
  const labels = options.variants.map(({ label }) => label);
  const duplicateLabels = new Set(labels.filter((label, index) => labels.indexOf(label) !== index));
  if (duplicateLabels.size > 0) {
    throw new Error(`Each --variant needs its own label: ${[...duplicateLabels].join(', ')}`);
  }
  const songs = await findTargetSongs(options.dataDir, options.songKeys);
  const holdoutSongKeys = new Set(options.holdoutSongKeys ?? []);
  const alignedReferences =
    options.referencesDir === undefined ? null : await readAlignedReferences(options.referencesDir);
  const songsByVariant = new Map(
    await Promise.all(
      options.variants.map(
        async ({ label, dataDir }) => [label, await readVariantSongs(dataDir)] as const,
      ),
    ),
  );
  const attackTruthSources = new Map<string, string>();
  const rows: MeasuredRow[] = [];
  const matchedRows: MeasuredRow[] = [];
  const missingCharts: {
    readonly variant: string;
    readonly songKey: string;
    readonly laneCount: LaneCount;
    readonly difficulty: Difficulty;
    readonly reason: string;
  }[] = [];
  for (const song of songs) {
    const features = requireDefined(
      await readChartFeatures(options.featuresDir, song),
      'No analysis JSON',
      fileURLToPath(findFeaturesUrl(options.featuresDir, song.key)),
    );
    const bounds = findChartTimeBounds(song);
    const timeline = buildChartTimeline(features, bounds);
    const phrasePlan = planPhrases(timeline, bounds);
    const attackTruth =
      options.attackTruthDir === undefined
        ? null
        : await readAttackTruth(options.attackTruthDir, song);
    const context = {
      ...(attackTruth === null ? {} : { attackTruthMs: attackTruth.attacksMs }),
      phraseStartsMs: findDensityGroupStartsMs(timeline),
      timeline,
      phrasePlan,
      lines: describeRhythmLines(timeline, phrasePlan),
      audioToVideoOffsetMs: features.audioToVideoOffsetMs,
      gameStartMs: song.gameStartMs,
      gameEndMs: song.gameEndMs,
      envelope:
        options.envelopesDir === undefined
          ? null
          : parseOnsetEnvelope(
              parseJson(
                await readFile(
                  new URL(`${encodeURIComponent(song.key)}.json`, options.envelopesDir),
                  'utf8',
                ),
              ),
              song.key,
              features.audio.sha256,
            ),
    };
    const range = options.range ?? WHOLE_RANGE;
    const group: SongGroup = holdoutSongKeys.has(song.key) ? 'holdout' : 'tuned';
    const rowOf = (
      variant: string,
      scope: { readonly laneCount: LaneCount; readonly difficulty: Difficulty },
      comparison: Comparison,
      metrics: ChartMetrics,
      lowerSharedShare: number | null,
      rowRange: VideoRange = range,
    ): MeasuredRow => ({
      songKey: song.key,
      title: song.title,
      phrases: phrasePlan.phrases,
      variant,
      comparison,
      group,
      laneCount: scope.laneCount,
      difficulty: scope.difficulty,
      range: rowRange,
      metrics,
      lowerSharedShare,
    });
    for (const laneCount of options.laneCounts) {
      const lowerStartTimesByVariant = new Map<string, ReadonlySet<number>>();
      for (const difficulty of DIFFICULTIES) {
        const scope = {
          laneCount,
          difficulty,
        };
        const { referencesDir } = options;
        const aligned = alignedReferences?.get(song.key);
        const isAligned =
          aligned?.youtubeVideoId === song.youtubeVideoId &&
          aligned.laneCount === laneCount &&
          aligned.difficulties.has(difficulty);
        const referenceUrl =
          referencesDir === undefined || !isAligned
            ? undefined
            : findVariantChartUrl(song, scope, {
                dataDir: options.dataDir,
                variantDir: referencesDir,
              });
        const reference =
          referenceUrl === undefined
            ? undefined
            : await readChartAt(referenceUrl, song, scope).catch((error: unknown) => {
                if (isRecord(error) && error['code'] === 'ENOENT') {
                  return undefined;
                }
                throw error;
              });
        const chartContext =
          reference === undefined
            ? context
            : {
                ...context,
                reference,
              };
        const measured: { label: string; chart: Chart; metrics: ChartMetrics }[] = [];
        for (const variant of options.variants) {
          const variantSongs = songsByVariant.get(variant.label) ?? null;
          const skipReason = findVariantSkipReason(song, variantSongs);
          if (skipReason !== null) {
            lowerStartTimesByVariant.delete(variant.label);
            missingCharts.push({
              variant: variant.label,
              songKey: song.key,
              laneCount,
              difficulty,
              reason: skipReason,
            });
            continue;
          }
          const variantSong = variantSongs?.get(song.key);
          const chartUrl =
            variantSong === undefined
              ? findVariantChartUrl(song, scope, {
                  dataDir: options.dataDir,
                  variantDir: variant.dataDir,
                })
              : variantSong.chartUrls.get(chartKeyOf(laneCount, difficulty));
          const chart =
            chartUrl === undefined
              ? undefined
              : await readChartAt(chartUrl, song, scope).catch((error: unknown) => {
                  if (isRecord(error) && error['code'] === 'ENOENT') {
                    return undefined;
                  }
                  throw error;
                });
          if (chart === undefined) {
            lowerStartTimesByVariant.delete(variant.label);
            missingCharts.push({
              variant: variant.label,
              songKey: song.key,
              laneCount,
              difficulty,
              reason: findMissingChartReason(variantSong, chartUrl),
            });
            continue;
          }
          const metrics = measureChart(chart, range, chartContext);
          const lowerTimesMs = lowerStartTimesByVariant.get(variant.label);
          lowerStartTimesByVariant.set(variant.label, metrics.startTimesMs);
          measured.push({
            label: variant.label,
            chart,
            metrics,
          });
          if (!options.difficulties.includes(difficulty)) {
            continue;
          }
          if (attackTruth !== null && metrics.attackTruthMatch !== null) {
            attackTruthSources.set(song.key, attackTruth.source);
          }
          rows.push(
            rowOf(
              variant.label,
              scope,
              { kind: 'policy' },
              metrics,
              lowerTimesMs === undefined || lowerTimesMs.size === 0
                ? null
                : [...lowerTimesMs].filter((timeMs) => metrics.startTimesMs.has(timeMs)).length /
                    lowerTimesMs.size,
            ),
          );
        }
        const base = measured.find(({ label }) => label === options.baseVariant);
        if (!options.difficulties.includes(difficulty) || base === undefined) {
          continue;
        }
        for (const other of measured) {
          if (other === base) {
            continue;
          }
          const commonStartMs = Math.max(
            song.gameStartMs - base.chart.offsetMs,
            song.gameStartMs - other.chart.offsetMs,
          );
          const commonEndMs = Math.min(
            song.gameEndMs - base.chart.offsetMs,
            song.gameEndMs - other.chart.offsetMs,
          );
          const pairWindow = {
            startMs: Math.max(range.startMs, commonStartMs),
            endMs: Math.min(range.endMs, commonEndMs),
            isEndIncluded: commonEndMs < range.endMs || range.isEndIncluded === true,
          };
          if (!isInVideoRange(pairWindow, pairWindow.startMs)) {
            missingCharts.push({
              variant: other.label,
              songKey: song.key,
              laneCount,
              difficulty,
              reason: `no video span shared with ${base.label} in the range`,
            });
            continue;
          }
          const isSameWindow = other.chart.offsetMs === base.chart.offsetMs;
          const pairRange = isSameWindow ? range : pairWindow;
          const inPair = (entry: (typeof measured)[number]): (typeof measured)[number] => ({
            ...entry,
            metrics: isSameWindow
              ? entry.metrics
              : measureChart(entry.chart, pairRange, chartContext),
          });
          const baseInPair = inPair(base);
          const otherInPair = inPair(other);
          const [denser, sparser] =
            otherInPair.metrics.noteCount > baseInPair.metrics.noteCount
              ? [otherInPair, baseInPair]
              : [baseInPair, otherInPair];
          const trimmed = trimToNoteCount(
            denser.chart,
            pairRange,
            denser.metrics,
            sparser.metrics.noteCount,
          );
          matchedRows.push(
            rowOf(
              denser.label,
              scope,
              {
                kind: 'matched',
                against: sparser.label,
              },
              measureChart(trimmed, pairRange, chartContext),
              null,
              pairRange,
            ),
            rowOf(
              sparser.label,
              scope,
              {
                kind: 'matched',
                against: denser.label,
              },
              sparser.metrics,
              null,
              pairRange,
            ),
          );
        }
      }
    }
  }
  await mkdir(options.outDir, { recursive: true });
  await writeFile(
    new URL('missing.json', options.outDir),
    `${JSON.stringify(missingCharts, null, 2)}\n`,
  );
  await writeFile(
    new URL('evaluation.json', options.outDir),
    `${JSON.stringify(
      {
        independentEvaluation: attackTruthSources.size === 0 ? 'unverified' : 'measured',
        attackTruthSources: Object.fromEntries(attackTruthSources),
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    new URL('metrics.csv', options.outDir),
    formatMetricsCsv([...rows, ...matchedRows]),
  );
  await writeFile(
    new URL('metrics.md', options.outDir),
    formatMetricsTable([...rows, ...matchedRows]),
  );
  await writeFile(
    new URL('summary.json', options.outDir),
    formatSummary([...rows, ...matchedRows]),
  );
  await writeFile(new URL('worst-cases.md', options.outDir), formatWorstCases(rows));
  if (options.baseVariant !== undefined) {
    const { csv, examples } = formatChanges(rows, options.baseVariant);
    await writeFile(new URL('changes.csv', options.outDir), csv);
    await writeFile(new URL('examples.md', options.outDir), examples);
  }
}

async function runMeasureCharts(args: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args],
    options: {
      data: { type: 'string' },
      features: { type: 'string' },
      variant: {
        type: 'string',
        multiple: true,
      },
      out: { type: 'string' },
      lanes: {
        type: 'string',
        default: '4',
      },
      difficulties: {
        type: 'string',
        default: 'hard,expert',
      },
      range: { type: 'string' },
      envelopes: { type: 'string' },
      references: { type: 'string' },
      'attack-truth': { type: 'string' },
      holdout: { type: 'string' },
      base: { type: 'string' },
    },
    allowPositionals: true,
  });
  const usage =
    'Usage: measureCharts.ts --data <seed data dir> --features <features dir> --variant <label>=<data dir> [--variant ...] --out <dir> [--lanes 4,5,6] [--difficulties hard,expert] [--range <startMs>-<endMs>] [--envelopes <dir>] [--references <dir>] [--attack-truth <dir>] [--holdout <key,key>] [--base <label>] [songKey...]';
  const toDirectoryUrl = (path: string): URL => pathToFileURL(`${resolve(path)}/`);
  const variants = requireDefined(values.variant, usage).map((entry) => {
    const [label, path] = entry.split('=');
    return {
      label: requireDefined(label, usage),
      dataDir: toDirectoryUrl(requireDefined(path, usage)),
    };
  });
  await measureSeedCharts({
    dataDir: toDirectoryUrl(requireDefined(values.data, usage)),
    featuresDir: toDirectoryUrl(requireDefined(values.features, usage)),
    variants,
    outDir: toDirectoryUrl(requireDefined(values.out, usage)),
    laneCounts: parseLaneCounts(values.lanes),
    difficulties: parseDifficulties(values.difficulties),
    range: values.range === undefined ? null : parseVideoRange(values.range),
    songKeys: positionals,
    ...(values.envelopes === undefined ? {} : { envelopesDir: toDirectoryUrl(values.envelopes) }),
    ...(values.holdout === undefined ? {} : { holdoutSongKeys: values.holdout.split(',') }),
    ...(values.references === undefined
      ? {}
      : { referencesDir: toDirectoryUrl(values.references) }),
    ...(values['attack-truth'] === undefined
      ? {}
      : { attackTruthDir: toDirectoryUrl(values['attack-truth']) }),
    ...(values.base === undefined ? {} : { baseVariant: values.base }),
  });
}

if (import.meta.main) {
  runMeasureCharts(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
