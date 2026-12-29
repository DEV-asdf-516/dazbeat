import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHARTGEN_VERSION,
  generateSeedCharts,
} from '../../../../pocketbase/seed/chartgen/generateCharts.js';
import { beforeRest, readTexture } from '../../../../pocketbase/seed/chartgen/stageTexture.js';
import { generateStage } from '../../../../pocketbase/seed/chartgen/stageGenerator.js';
import { loadSeedManifest } from '../../../../pocketbase/seed/seedManifest.js';
import { parseChart } from '../../../../src/data/chartSchema.js';
import { CHART_LEVELS } from '../../../../src/data/songs.js';
import { requireDefined } from '../../../../src/invariant.js';
import { parseJson } from '../../../../src/json.js';
import { getDistance, isInRange } from '../../../../src/range.js';
import { msToSec } from '../../../../src/time.js';
import { isRecord } from '../../../../src/typeGuards.js';

const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
const LANE_COUNTS = [4, 5, 6] as const;
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const FIRST_BEAT_MS = 1000;
const OPENING_INTERVAL_MS = 500;
const BEAT_INTERVALS_MS = [
  ...Array<number>(8).fill(OPENING_INTERVAL_MS),
  ...Array<number>(8).fill(460),
  800,
  300,
  800,
  ...Array<number>(12).fill(500),
];
const BEATS_PER_BAR = 4;
const KICK_LAG_MS = 10;
const SILENT_BEAT_INDEX = 2;
const UNSTABLE_KICK_BEAT_INDEX = 17;
const UNSTABLE_BEAT_SPAN = {
  first: 16,
  last: 19,
};
const SKIPPED_KICK_BEAT_INDICES = [18, 23, 27];
const HALF_INTERVAL_INDEX = 9;
const HALF_SNARE_LATE_MS = 3;
const QUARTER_INTERVAL_INDEX = 1;
const QUARTER_SNARE_EARLY_MS = 2;
const AUDIO_TO_VIDEO_OFFSET_MS = 200;
const SNAP_TOLERANCE_MS = 35;
const SONG_B_CHART_OFFSET_MS = 7;
const EDGE_CHART_OFFSETS_MS = {
  4: 7,
  5: -5,
  6: 0,
};
const EDGE_GAME_START_MS = FIRST_BEAT_MS + KICK_LAG_MS + AUDIO_TO_VIDEO_OFFSET_MS;
const EDGE_GAME_END_MS = 16295;
const EDGE_VOCAL_AUDIO_MS = 14800;
const EDGE_VOCAL_SUSTAIN_MS = 4000;
const EDGE_VOCAL_LEAD_IN_COUNT = 16;
const NOTE_LINE =
  /^ {4}\{ "type": "(tap|hold)", "timeMs": -?\d+, ("endTimeMs": -?\d+, )?"lane": \d+ \},?$/;

interface SeedSongSpec {
  readonly key: string;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly chartOffsetsMs: Readonly<Record<(typeof LANE_COUNTS)[number], number>>;
}

interface FeatureOnsetJson {
  layer: string;
  timeMs: number;
  strength: number;
  pitchMidi: number | null;
  sustainMs: number;
  isAccent?: boolean;
  source?: string;
  corroboratedBy?: 'mixAttack' | null;
  audibilityDb?: number;
  sustainConfidence?: number;
}

interface DecisionRow {
  readonly videoMs: string;
  readonly bar: string;
  readonly beat: string;
  readonly position: string;
  readonly sound: string;
  readonly decision: string;
  readonly reason: string;
  readonly snapDeltaMs: string;
  readonly rawMs: string;
  readonly snap: string;
  readonly score: string;
}

const MAX_NOTES_PER_SECOND = {
  easy: 2,
  normal: 4,
  hard: 8,
  expert: 12,
};
const MIN_GAP_MS = {
  easy: 400,
  normal: 200,
  hard: 110,
  expert: 80,
};
const CALIBRATION = {
  calibrationVersion: 2,
  tempoCorrectionMargin: 0.1,
  maxNotesPerSecond: MAX_NOTES_PER_SECOND,
  minGapMs: MIN_GAP_MS,
  comfortLaneGapMs: {
    easy: 500,
    normal: 500,
    hard: 500,
    expert: 500,
  },
  minHoldMs: {
    easy: 800,
    normal: 450,
    hard: 400,
    expert: 350,
  },
  minHoldSpanBeats: {
    easy: 2,
    normal: 1,
    hard: 1,
    expert: 1,
  },
  minReleaseGapMs: {
    easy: 250,
    normal: 250,
    hard: 110,
    expert: 80,
  },
  starTargets: {
    easy: 1.5,
    normal: 2.5,
    hard: 3.5,
    expert: 4.5,
  },
  holdRatioTargets: {
    easy: 0.1,
    normal: 0.1,
    hard: 0.1,
    expert: 0.1,
  },
  sources: {
    maxNotesPerSecond: {
      statistic: 'fixture',
      data: [],
    },
  },
};

const ENVELOPE_HOP_MS = 10;

let rootPath: string;
let dataDir: URL;
let baselineDir: URL;
let featuresDir: URL;
let calibrationUrl: URL;
let envelopesDir: URL;
let modelChartsDir: URL;

function beatTimesMs(): number[] {
  const timesMs = [FIRST_BEAT_MS];
  BEAT_INTERVALS_MS.forEach((intervalMs) =>
    timesMs.push((timesMs.at(-1) ?? FIRST_BEAT_MS) + intervalMs),
  );
  return timesMs;
}

function beatAt(index: number): number {
  return requireDefined(beatTimesMs()[index], 'No beat', index);
}

function featureOnsets(): FeatureOnsetJson[] {
  const kicks = beatTimesMs()
    .filter((_, index) => index !== SILENT_BEAT_INDEX && !SKIPPED_KICK_BEAT_INDICES.includes(index))
    .map((timeMs) => ({
      layer: 'kick',
      timeMs: timeMs + KICK_LAG_MS,
      strength: 1,
      pitchMidi: null,
      sustainMs: 0,
    }));
  const halfMs = (beatAt(HALF_INTERVAL_INDEX) + beatAt(HALF_INTERVAL_INDEX + 1)) / 2;
  const quarterMs =
    beatAt(QUARTER_INTERVAL_INDEX) +
    (beatAt(QUARTER_INTERVAL_INDEX + 1) - beatAt(QUARTER_INTERVAL_INDEX)) / 4;
  return [
    ...kicks,
    {
      layer: 'snare',
      timeMs: halfMs + KICK_LAG_MS + HALF_SNARE_LATE_MS,
      strength: 1,
      pitchMidi: null,
      sustainMs: 0,
    },
    {
      layer: 'snare',
      timeMs: quarterMs + KICK_LAG_MS - QUARTER_SNARE_EARLY_MS,
      strength: 0.9,
      pitchMidi: null,
      sustainMs: 0,
    },
  ].toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer));
}

interface FeatureSpec {
  readonly songKey: string;
  readonly audioToVideoOffsetMs: number;
  readonly beats: readonly { readonly timeMs: number; readonly isDownbeat: boolean }[];
  readonly onsets: readonly FeatureOnsetJson[];
  readonly freeBeatSpans?: readonly { readonly first: number; readonly last: number }[];
  readonly generatorVersion?: string;
  readonly sigmaMs?: number | null;
  readonly mixAttacksMs?: readonly number[];
}

function featuresJson(
  songKey: string,
  audioToVideoOffsetMs: number,
  extraOnsets: readonly FeatureOnsetJson[],
): FeatureSpec {
  return {
    songKey,
    audioToVideoOffsetMs,
    beats: beatTimesMs().map((timeMs, index) => ({
      timeMs: timeMs + KICK_LAG_MS,
      isDownbeat: index % BEATS_PER_BAR === 0,
    })),
    onsets: [...featureOnsets(), ...extraOnsets].toSorted(
      (a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer),
    ),
    freeBeatSpans: [
      {
        first: UNSTABLE_BEAT_SPAN.first,
        last: UNSTABLE_BEAT_SPAN.last,
      },
    ],
  };
}

function tempoSegment(kind: 'gridded' | 'free', beats: FeatureSpec['beats']) {
  const timesMs = beats.map((beat) => beat.timeMs);
  return {
    startMs: requireDefined(timesMs[0], 'Missing segment start'),
    endMs: requireDefined(timesMs.at(-1), 'Missing segment end'),
    kind,
    beatsMs: kind === 'gridded' ? timesMs : [],
    downbeatsMs:
      kind === 'gridded' ? beats.filter((beat) => beat.isDownbeat).map((beat) => beat.timeMs) : [],
    beatsPerBar: kind === 'gridded' ? BEATS_PER_BAR : null,
    hypothesis: 'x1',
    corrected: false,
    confidence: 1,
    evidence: {
      scores: {},
      drumShare: 1,
      activationMean: 1,
    },
  };
}

function analysisJson(spec: FeatureSpec) {
  const segments: ReturnType<typeof tempoSegment>[] = [];
  let first = 0;
  for (const span of spec.freeBeatSpans ?? []) {
    segments.push(tempoSegment('gridded', spec.beats.slice(first, span.first + 1)));
    segments.push(tempoSegment('free', spec.beats.slice(span.first, span.last + 1)));
    first = span.last;
  }
  if (first < spec.beats.length - 1) {
    segments.push(tempoSegment('gridded', spec.beats.slice(first)));
  }
  const onsets = spec.onsets.toSorted(
    (a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer),
  );
  const groupIds = new Map<number, number>();
  return {
    analyzerVersion: 3,
    generatorVersion: spec.generatorVersion ?? 'rhythm-3',
    cacheKey: { analyzerVersion: 3 },
    songKey: spec.songKey,
    audio: {
      fileName: `vid-${spec.songKey}.wav`,
      sha256: `sha-${spec.songKey}`,
      durationMs: 30000,
    },
    audioToVideoOffsetMs: spec.audioToVideoOffsetMs,
    rangeMs: {
      startMs: -spec.audioToVideoOffsetMs,
      endMs: 30000 - spec.audioToVideoOffsetMs,
    },
    models: [],
    timing: {
      sigmaMs: spec.sigmaMs ?? null,
      frameMs: {
        stemOnset: 11.61,
        mixOnset: 11.61,
      },
      simultaneityFallback: (spec.sigmaMs ?? null) === null,
    },
    tempoMap: { segments },
    mixAttacks: (spec.mixAttacksMs ?? []).map((timeMs) => ({
      timeMs,
      strength: 1,
    })),
    events: onsets.map((onset, index) => {
      if (!groupIds.has(onset.timeMs)) {
        groupIds.set(onset.timeMs, groupIds.size);
      }
      return {
        id: index,
        voice: onset.layer,
        source: onset.source ?? 'stemOnset',
        corroboratedBy: onset.corroboratedBy === undefined ? 'mixAttack' : onset.corroboratedBy,
        attackMs: onset.timeMs,
        confidence: Math.min(1, onset.strength),
        groupId: groupIds.get(onset.timeMs),
        mixAttackStrength: 1,
        ddcSalience: null,
        audibilityDb: onset.audibilityDb ?? 0,
        accent: onset.isAccent ?? false,
        pitchMidi: onset.pitchMidi,
        sustainEndMs: onset.sustainMs > 0 ? onset.timeMs + onset.sustainMs : null,
        sustainConfidence: onset.sustainMs > 0 ? (onset.sustainConfidence ?? 1) : null,
        beat: null,
      };
    }),
  };
}

function manifestSong({ key, gameStartMs, gameEndMs }: SeedSongSpec) {
  const chartPaths = (laneCount: number) =>
    Object.fromEntries(
      DIFFICULTIES.map((difficulty) => [
        difficulty,
        `${key}/charts/${laneCount}k-${difficulty}.json`,
      ]),
    );
  const levels = Object.fromEntries(DIFFICULTIES.map((difficulty) => [difficulty, 1]));
  return {
    key,
    title: `Song ${key}`,
    category: 'original',
    youtubeVideoId: `vid-${key}`,
    accentColor: 0x123456,
    constellation: 'gemini',
    releasedOn: '2026-01-02',
    gameStartMs,
    gameEndMs,
    jacket: `${key}/jacket.png`,
    charts: Object.fromEntries(LANE_COUNTS.map((laneCount) => [laneCount, chartPaths(laneCount)])),
    levels: Object.fromEntries(LANE_COUNTS.map((laneCount) => [laneCount, levels])),
  };
}

const HEAVY_BASELINE_NOTES = 40;
const HEAVY_BASELINE_STEP_MS = 50;

const JACK_BURST_START_MS = 20000;

function heavyBaselineNotes(gameStartMs: number, isJack: boolean) {
  return Array.from({ length: HEAVY_BASELINE_NOTES }, (_, index) => ({
    type: 'tap',
    timeMs: gameStartMs + HEAVY_BASELINE_STEP_MS * (index + 1),
    lane: isJack ? 0 : index % 2,
  }));
}

async function writeEnvelope(songKey: string, values: readonly number[] = []): Promise<void> {
  await writeFile(
    join(rootPath, 'envelopes', `${songKey}.json`),
    JSON.stringify({
      envelopeVersion: 1,
      songKey,
      audioSha256: `sha-${songKey}`,
      startMs: 0,
      endMs: 30000,
      hopMs: ENVELOPE_HOP_MS,
      values,
    }),
  );
}

async function writeSeedData(songs: readonly SeedSongSpec[]): Promise<void> {
  for (const { key } of songs) {
    await writeEnvelope(key);
  }
  for (const dataPath of [join(rootPath, 'data'), join(rootPath, 'baseline')]) {
    await mkdir(dataPath, { recursive: true });
    await writeFile(
      join(dataPath, 'manifest.json'),
      JSON.stringify({
        version: 2,
        albums: [],
        songs: songs.map((song) => manifestSong(song)),
      }),
    );
    for (const { key, gameStartMs, chartOffsetsMs } of songs) {
      await mkdir(join(dataPath, key, 'charts'), { recursive: true });
      await writeFile(join(dataPath, key, 'jacket.png'), PNG_BYTES);
      for (const laneCount of LANE_COUNTS) {
        for (const difficulty of DIFFICULTIES) {
          await writeFile(
            join(dataPath, key, 'charts', `${laneCount}k-${difficulty}.json`),
            JSON.stringify({
              songId: key,
              difficulty,
              laneCount,
              offsetMs: chartOffsetsMs[laneCount],
              notes:
                dataPath === join(rootPath, 'baseline')
                  ? heavyBaselineNotes(
                      gameStartMs,
                      laneCount === 6 && (difficulty === 'hard' || difficulty === 'expert'),
                    )
                  : [
                      {
                        type: 'tap',
                        timeMs: 2000,
                        lane: 0,
                      },
                    ],
            }),
          );
        }
      }
    }
  }
}

async function writeBaselineChart(
  key: string,
  laneCount: (typeof LANE_COUNTS)[number],
  difficulty: (typeof DIFFICULTIES)[number],
  notes: readonly { readonly timeMs: number; readonly lane: number }[],
): Promise<void> {
  await writeFile(
    join(rootPath, 'baseline', key, 'charts', `${laneCount}k-${difficulty}.json`),
    JSON.stringify({
      songId: key,
      difficulty,
      laneCount,
      offsetMs: 0,
      notes: [
        ...notes.map(({ timeMs, lane }) => ({
          type: 'tap',
          timeMs,
          lane,
        })),
        ...heavyBaselineNotes(JACK_BURST_START_MS, true),
      ],
    }),
  );
}

const SAME_HAND_RUN_MS = 100;

function sameHandRun(noteCount: number) {
  return Array.from({ length: noteCount }, (_, index) => ({
    timeMs: FIRST_BEAT_MS + index * SAME_HAND_RUN_MS,
    lane: 3 + (index % 2),
  }));
}

const STAIRCASE_BEAT_COUNT = 40;
const STAIRCASE_VOCAL_BEATS = 16;
const STAIRCASE_PITCHES = [60, 62, 64, 66];
const SPARSE_KICK_BEAT_INDICES = [16, 20];

async function writeStaircaseFeatures(songKey: string): Promise<void> {
  const timesMs = Array.from(
    { length: STAIRCASE_BEAT_COUNT },
    (_, index) => FIRST_BEAT_MS + index * OPENING_INTERVAL_MS,
  );
  const vocals = timesMs.slice(0, STAIRCASE_VOCAL_BEATS).map((timeMs, index) => ({
    layer: 'vocal',
    timeMs,
    strength: 1,
    pitchMidi: requireDefined(
      STAIRCASE_PITCHES[index % STAIRCASE_PITCHES.length],
      'Missing pitch',
      index,
    ),
    sustainMs: 0,
  }));
  const kicks = SPARSE_KICK_BEAT_INDICES.map((index) => ({
    layer: 'kick',
    timeMs: requireDefined(timesMs[index], 'Missing beat', index),
    strength: 1,
    pitchMidi: null,
    sustainMs: 0,
  }));
  await writeFile(
    join(rootPath, 'features', `${songKey}.json`),
    JSON.stringify(
      analysisJson({
        ...featuresJson(songKey, 0, []),
        freeBeatSpans: [],
        beats: timesMs.map((timeMs, index) => ({
          timeMs,
          isDownbeat: index % BEATS_PER_BAR === 0,
        })),
        onsets: [...vocals, ...kicks].toSorted((a, b) => a.timeMs - b.timeMs),
      }),
    ),
  );
}

async function writeFeatures(
  songKey: string,
  audioToVideoOffsetMs: number,
  extraOnsets: readonly FeatureOnsetJson[] = [],
): Promise<void> {
  await writeFile(
    join(rootPath, 'features', `${songKey}.json`),
    JSON.stringify(analysisJson(featuresJson(songKey, audioToVideoOffsetMs, extraOnsets))),
  );
}

function wideSong(key: string, chartOffsetMs: number): SeedSongSpec {
  return {
    key,
    gameStartMs: 0,
    gameEndMs: 30000,
    chartOffsetsMs: {
      4: chartOffsetMs,
      5: chartOffsetMs,
      6: chartOffsetMs,
    },
  };
}

async function readSeedFiles(dirName: 'data' | 'baseline' = 'data'): Promise<Map<string, string>> {
  const dataPath = join(rootPath, dirName);
  const entries = await readdir(dataPath, {
    recursive: true,
    withFileTypes: true,
  });
  const files = new Map<string, string>();
  for (const entry of entries.filter((item) => item.isFile())) {
    const filePath = join(entry.parentPath, entry.name);
    files.set(filePath, await readFile(filePath, 'utf8'));
  }
  return files;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let field = '';
  let isQuoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line.charAt(index);
    if (isQuoted && char === '"' && line.charAt(index + 1) === '"') {
      field += '"';
      index += 1;
    } else if (char === '"') {
      isQuoted = !isQuoted;
    } else if (char === ',' && !isQuoted) {
      fields.push(field);
      field = '';
    } else {
      field += char;
    }
  }
  fields.push(field);
  return fields;
}

async function readDecisionTable(
  reportsDir: URL,
  songKey: string,
  difficulty: string,
): Promise<DecisionRow[]> {
  const text = await readFile(
    new URL(`${songKey}/decisions-${difficulty}.csv`, reportsDir),
    'utf8',
  );
  const [header, ...lines] = text.split('\n').filter((line) => line !== '');
  expect(header).toBe(
    'videoMs,bar,beat,position,sound,decision,reason,snapDeltaMs,rawMs,snap,score',
  );
  return lines.map((line) => {
    const [videoMs, bar, beat, position, sound, decision, reason, snapDeltaMs, rawMs, snap, score] =
      parseCsvLine(line);
    return {
      videoMs: videoMs ?? '',
      bar: bar ?? '',
      beat: beat ?? '',
      position: position ?? '',
      sound: sound ?? '',
      decision: decision ?? '',
      reason: reason ?? '',
      snapDeltaMs: snapDeltaMs ?? '',
      rawMs: rawMs ?? '',
      snap: snap ?? '',
      score: score ?? '',
    };
  });
}

function chosenTimes(rows: readonly DecisionRow[]): Set<string> {
  return new Set(rows.filter((row) => row.decision === '선택').map((row) => row.videoMs));
}

function expectLowerCoreInHigher(
  lowerRows: readonly DecisionRow[],
  higherRows: readonly DecisionRow[],
): void {
  const higherTimes = chosenTimes(higherRows);
  const lowerCoreTimes = lowerRows
    .filter((row) => row.decision === '선택' && ['마디첫박', '박'].includes(row.position))
    .map((row) => row.videoMs);
  expect(lowerCoreTimes.length).toBeGreaterThan(0);
  expect(lowerCoreTimes.every((videoMs) => higherTimes.has(videoMs))).toBe(true);
}

async function generate(
  reportsName: string,
  songKeys: readonly string[] = [],
  isWriting = false,
  isComparingLanes = false,
  isComparingArrangement = false,
  isResuming = false,
  isComparingPerformance = false,
  isComparingSustain = false,
  isComparingFull = false,
) {
  const reportsDir = pathToFileURL(`${join(rootPath, reportsName)}/`);
  const summary = await generateSeedCharts({
    dataDir,
    baselineDir,
    featuresDir,
    calibrationUrl,
    envelopesDir,
    modelChartsDir,
    reportsDir,
    isWriting,
    isComparingLanes,
    isComparingArrangement,
    isComparingPerformance,
    isComparingSustain,
    isComparingFull,
    isResuming,
    songKeys,
  });
  return {
    reportsDir,
    summary,
  };
}

beforeEach(async () => {
  rootPath = await mkdtemp(join(tmpdir(), 'dazbeat-chartgen-'));
  await mkdir(join(rootPath, 'data'));
  await mkdir(join(rootPath, 'features'));
  await mkdir(join(rootPath, 'envelopes'));
  envelopesDir = pathToFileURL(`${join(rootPath, 'envelopes')}/`);
  modelChartsDir = pathToFileURL(`${join(rootPath, 'model-charts')}/`);
  dataDir = pathToFileURL(`${join(rootPath, 'data')}/`);
  baselineDir = pathToFileURL(`${join(rootPath, 'baseline')}/`);
  featuresDir = pathToFileURL(`${join(rootPath, 'features')}/`);
  calibrationUrl = pathToFileURL(join(rootPath, 'calibration.json'));
  await writeFile(join(rootPath, 'calibration.json'), JSON.stringify(CALIBRATION));
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await writeSeedData([
    wideSong('songA', 0),
    wideSong('songB', SONG_B_CHART_OFFSET_MS),
    wideSong('songC', 0),
    wideSong('songE', 0),
    {
      key: 'songD',
      gameStartMs: EDGE_GAME_START_MS,
      gameEndMs: EDGE_GAME_END_MS,
      chartOffsetsMs: EDGE_CHART_OFFSETS_MS,
    },
  ]);
  await writeFeatures('songA', 0);
  await writeFeatures('songB', AUDIO_TO_VIDEO_OFFSET_MS);
  await writeStaircaseFeatures('songE');
  await writeFeatures('songD', AUDIO_TO_VIDEO_OFFSET_MS, [
    ...Array.from({ length: EDGE_VOCAL_LEAD_IN_COUNT }, (_, index) => ({
      layer: 'vocal',
      timeMs: EDGE_VOCAL_AUDIO_MS - (index + 1) * OPENING_INTERVAL_MS,
      strength: 1,
      pitchMidi: 60,
      sustainMs: 0,
    })),
    {
      layer: 'vocal',
      timeMs: EDGE_VOCAL_AUDIO_MS,
      strength: 1,
      pitchMidi: 64,
      sustainMs: EDGE_VOCAL_SUSTAIN_MS,
    },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(rootPath, {
    recursive: true,
    force: true,
  });
});

describe('musical arrangements', () => {
  it('stops only the fading stem and translates the audio clock once', () => {
    const texture = {
      startMs: 0,
      hopMs: 90,
      frames: [[0, 0, 0, 0, 0, 0]],
      rests: {
        vocal: [],
        melody: [
          [0, 940],
          [1450, 1590],
        ],
        bass: [[860, 1300]],
      },
    };
    const limit = beforeRest(readTexture({ stageExpression: { texture } }), 100);
    expect(limit('melody', 1000, 2030)).toBe(1550);
    expect(limit('melody', 1000, 1300)).toBe(1300);
    expect(limit('vocal', 1000, 2050)).toBe(2050);
    expect(limit('bass', 1000, 1880)).toBe(1000);
    expect(beforeRest(undefined, 100)('melody', 1000, 2030)).toBe(2030);
    texture.rests.melody.reverse();
    expect(() => readTexture({ stageExpression: { texture } })).toThrow();
  });

  function stageOptions(folder: string) {
    return {
      data: join(rootPath, 'data'),
      features: join(rootPath, 'features'),
      calibration: join(rootPath, 'calibration.json'),
      envelopes: join(rootPath, 'envelopes'),
      out: join(rootPath, folder),
      songs: ['songB'],
    };
  }

  function shiftedAttacks() {
    const frontsMs = featureOnsets().map((x) => x.timeMs - 12);
    return {
      version: 'stem-windows-3',
      songKey: 'songB',
      sha256: 'sha-songB',
      audioToVideoOffsetMs: AUDIO_TO_VIDEO_OFFSET_MS,
      rangeMs: {
        startMs: -AUDIO_TO_VIDEO_OFFSET_MS,
        endMs: 30000 - AUDIO_TO_VIDEO_OFFSET_MS,
      },
      joints: frontsMs.map((atMs) => ({
        atMs,
        power: 1,
      })),
      frontsMs,
      entries: [],
      parts: {
        drums: frontsMs.map((atMs) => ({
          atMs,
          power: 1,
          presence: 1,
        })),
        vocals: [],
        other: [],
        bass: [],
      },
    };
  }

  it('moves the played onset toward the stem front and translates the audio clock once', async () => {
    const stemWindows = join(rootPath, 'windows');
    await mkdir(stemWindows);
    const wave = shiftedAttacks();
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    await writeFile(join(stemWindows, 'songB.json'), JSON.stringify(wave));
    const options = {
      ...stageOptions('window-arrangement'),
      stemWindows,
    };
    await generateStage(options);
    const report = parseJson(await readFile(join(options.out, 'songB/stage.json'), 'utf8'));
    if (!isRecord(report) || !Array.isArray(report['charts'])) throw new Error('Missing stem pass');
    expect(report['version']).toBe('rhythm-30');
    expect(report['charts']).toHaveLength(12);
    let changed = 0;
    for (const k of LANE_COUNTS)
      for (const d of DIFFICULTIES) {
        const raw = parseJson(
          await readFile(
            join(options.out, 'stage-charts/songB/charts/' + String(k) + 'k-' + d + '.json'),
            'utf8',
          ),
        );
        const chart = parseChart(
          raw,
          {
            id: 'songB',
            gameStartMs: 0,
            gameEndMs: 30000,
          },
          d,
          k,
        );
        expect(chart.offsetMs).toBe(0);
        for (const n of chart.notes) {
          const error = Math.min(
            ...wave.frontsMs.map((t) => getDistance(t + AUDIO_TO_VIDEO_OFFSET_MS, n.timeMs)),
          );
          if (error <= 3) changed++;
          expect(error).toBeLessThanOrEqual(40);
        }
      }
    expect(changed).toBeGreaterThan(20);
  });

  function runStageCommand(folder: string) {
    const { data, features, calibration, envelopes, out, songs } = stageOptions(folder);
    return promisify(execFile)(process.execPath, [
      '--import',
      './pocketbase/seed/resolveTsImports.mjs',
      'pocketbase/seed/chartgen/stageGenerator.ts',
      ...['--data', data, '--features', features, '--calibration', calibration],
      ...['--envelopes', envelopes, '--out', out, ...songs],
    ]);
  }

  it('reads stem windows beside the features by default and stops when they are missing', async () => {
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    await expect(runStageCommand('without-windows')).rejects.toMatchObject({
      stderr: expect.stringContaining(join(rootPath, 'windows', 'songB.json')) as string,
    });
    await expect(
      lstat(join(rootPath, 'without-windows/stage-charts/manifest.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });

    await mkdir(join(rootPath, 'windows'));
    await writeFile(join(rootPath, 'windows', 'songB.json'), JSON.stringify(shiftedAttacks()));
    await runStageCommand('default-windows');
    const report = parseJson(
      await readFile(join(rootPath, 'default-windows/songB/stage.json'), 'utf8'),
    );
    expect(report).toMatchObject({ version: 'rhythm-30' });
  });

  it('keeps the original clock when a stem would pull each lane off an existing master attack', async () => {
    const options = stageOptions('plain');
    const stemWindows = join(rootPath, 'master');
    await mkdir(stemWindows);
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    await generateStage(options);
    const first = new Set<number>();
    for (const k of LANE_COUNTS)
      for (const d of DIFFICULTIES) {
        const file = 'stage-charts/songB/charts/' + String(k) + 'k-' + d + '.json';
        const chart = parseChart(
          parseJson(await readFile(join(options.out, file), 'utf8')),
          {
            id: 'songB',
            gameStartMs: 0,
            gameEndMs: 30000,
          },
          d,
          k,
        );
        chart.notes.forEach((n) => first.add(n.timeMs));
      }
    const originalMs = [...first].sort((a, b) => a - b);
    await writeFile(
      join(stemWindows, 'songB.json'),
      JSON.stringify({
        ...shiftedAttacks(),
        originalMs,
      }),
    );
    const guarded = {
      ...stageOptions('master-guarded'),
      stemWindows,
    };
    await generateStage(guarded);
    for (const k of LANE_COUNTS)
      for (const d of DIFFICULTIES) {
        const file = 'stage-charts/songB/charts/' + String(k) + 'k-' + d + '.json';
        expect(await readFile(join(guarded.out, file), 'utf8')).toBe(
          await readFile(join(options.out, file), 'utf8'),
        );
      }
  });

  it('rejects a wrong song, source, clock, range or out-of-order stem file before publication', async () => {
    const stemWindows = join(rootPath, 'windows');
    await mkdir(stemWindows);
    const wave = shiftedAttacks();
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    for (const [i, wrong] of [
      { songKey: 'songA' },
      { sha256: 'sha-songA' },
      { audioToVideoOffsetMs: 0 },
      {
        rangeMs: {
          ...wave.rangeMs,
          startMs: 0,
        },
      },
      { frontsMs: wave.frontsMs.toReversed() },
      { originalMs: [410, 307] },
      { originalMs: [] },
      {
        parts: {
          ...wave.parts,
          drums: wave.parts.drums.toReversed(),
        },
      },
    ].entries()) {
      const options = {
        ...stageOptions('bad-window-' + String(i)),
        stemWindows,
      };
      await writeFile(
        join(stemWindows, 'songB.json'),
        JSON.stringify({
          ...wave,
          ...wrong,
        }),
      );
      await expect(generateStage(options)).rejects.toThrow();
      await expect(lstat(join(options.out, 'stage-charts/manifest.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    }
  });

  it('rejects an unresolved run of identical pulses before writing the release manifest', async () => {
    const options = stageOptions('strict-repetition');
    const onsets = Array.from({ length: 14 }, (_, i) => ({
      layer: 'kick',
      timeMs: 1010 + i * 500,
      strength: 1,
      pitchMidi: null,
      sustainMs: 0,
    }));
    await writeFile(
      join(options.features, 'songB.json'),
      JSON.stringify(
        analysisJson({
          ...featuresJson('songB', 0, []),
          onsets,
          mixAttacksMs: onsets.map((n) => n.timeMs),
        }),
      ),
    );
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    await expect(
      generateStage({
        ...options,
        isCheckingPatterns: true,
      }),
    ).rejects.toThrow('Pattern budget exceeded');
    await expect(lstat(join(options.out, 'stage-charts/manifest.json'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('compares neighboring songs and counts mirrored six-onset passages against the smaller chart', async () => {
    const onsets = Array.from({ length: 90 }, (_, i) => ({
      layer: i % 3 === 0 ? 'kick' : 'melody',
      timeMs:
        1010 +
        Math.floor(i / 3) * 875 +
        requireDefined([0, 250, 625][i % 3], 'Missing subdivision'),
      strength: 0.86 + 0.06 * (i % 3),
      pitchMidi: i % 3 === 0 ? null : 54 + (i % 9),
      sustainMs: 0,
    }));
    const options = {
      ...stageOptions('catalog'),
      songs: ['songB', 'songA'],
    };
    for (const songKey of options.songs) {
      const features = analysisJson({
        ...featuresJson(songKey, 0, []),
        onsets,
        mixAttacksMs: onsets.map((n) => n.timeMs),
      });
      await writeFile(join(options.features, songKey + '.json'), JSON.stringify(features));
      await writeEnvelope(songKey, Array<number>(3000).fill(1.5));
    }
    await generateStage(options);
    const words = async (songKey: string) => {
      const file = join(options.out, 'stage-charts', songKey, 'charts/6k-hard.json');
      const chart = parseChart(
        parseJson(await readFile(file, 'utf8')),
        {
          id: songKey,
          gameStartMs: 0,
          gameEndMs: 30000,
        },
        'hard',
        6,
      );
      const groups = new Map<number, number[]>();
      for (const n of chart.notes) {
        const keys = groups.get(n.timeMs) ?? [];
        groups.set(n.timeMs, [...keys, n.lane]);
      }
      const rows = Array.from(groups.values());
      expect(rows.length).toBeGreaterThan(30);
      const forward = rows.map((keys) => keys.join('')).join('/');
      const reverse = rows
        .map((keys) =>
          keys
            .map((key) => 5 - key)
            .reverse()
            .join(''),
        )
        .join('/');
      return rows.slice(5).map(
        (_, i) =>
          [forward, reverse]
            .map((line) =>
              line
                .split('/')
                .slice(i, i + 6)
                .join('/'),
            )
            .sort()[0],
      );
    };
    const a = await words('songA'),
      b = await words('songB');
    const limit = Math.min(a.length, b.length);
    const rest = a.slice();
    let shared = 0;
    for (const key of b) {
      const index = rest.indexOf(key);
      if (index < 0) continue;
      shared++;
      rest.splice(index, 1);
    }
    expect(shared * 10).toBeLessThanOrEqual(limit);
    expect(10 * (b.length - new Set(b).size)).toBeLessThanOrEqual(b.length);
  }, 20_000);

  it('builds twelve charts from the manifest, detections and envelope alone', async () => {
    const first = stageOptions('arranged');
    const second = stageOptions('rebuilt');
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    await expect(generateStage(first)).resolves.toBe(1);
    await rename(join(first.data, 'songB', 'charts'), join(rootPath, 'previous'));
    await expect(generateStage(second)).resolves.toBe(1);
    const identical = async (file: string) => {
      const raw = await readFile(join(first.out, file), 'utf8');
      expect(raw).toBe(await readFile(join(second.out, file), 'utf8'));
      return parseJson(raw);
    };
    const report = await identical('songB/stage.json');
    await identical('stage-charts/manifest.json');
    if (!isRecord(report) || !Array.isArray(report['charts'])) throw new Error('Missing stage');
    expect(report['version']).toBe('rhythm-29');
    const charts: readonly unknown[] = report['charts'];
    expect(charts).toHaveLength(12);
    for (const count of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        const row = charts.find(
          (c) => isRecord(c) && c['laneCount'] === count && c['difficulty'] === difficulty,
        );
        if (!isRecord(row)) throw new Error('Missing level');
        const output = await identical(
          'stage-charts/songB/charts/' + String(count) + 'k-' + difficulty + '.json',
        );
        expect(output).toEqual(row['chart']);
        const center = row['centerLeft'];
        if (!Array.isArray(center)) throw new Error('Missing centre guide');
        const chart = parseChart(
          output,
          {
            id: 'songB',
            gameStartMs: 0,
            gameEndMs: 30000,
          },
          difficulty,
          count,
        );
        expect(chart.offsetMs).toBe(0);
        expect(chart.notes.length).toBeGreaterThan(0);
        expect(new Set(chart.notes.map((n) => n.timeMs)).size).toBe(row['hits']);
        const review = row['accentReview'];
        if (!isRecord(review) || !Array.isArray(review['drafted']))
          throw new Error('Missing accent review');
        const planned = review['drafted'];
        const beforeRecovery = review['beforeRecovery'];
        if (!Array.isArray(beforeRecovery)) throw new Error('Missing recorded hand changes');
        expect(beforeRecovery.length).toBe(review['reassignedTaps']);
        expect(beforeRecovery).toEqual([]);
        const counts = new Map<number, number>();
        for (const note of chart.notes) {
          const countAtTime = counts.get(note.timeMs) ?? 0;
          counts.set(note.timeMs, countAtTime + 1);
        }
        const strokes = Array.from(counts);
        const dyads = strokes.filter(([, size]) => size === 2);
        expect(dyads.every(([time]) => planned.includes(time))).toBe(true);
        expect(dyads.length).toBe(review['retained']);
        expect(strokes.filter(([, size]) => size > 2).length).toBe(review['peaks']);
        expect(dyads.length * Number(review['guideHeads'])).toBeLessThanOrEqual(
          planned.length * strokes.length,
        );

        const guide: readonly unknown[] = center;
        expect(new Set(guide).size).toBe(guide.length);
        expect(
          guide.every(
            (t) => count === 5 && chart.notes.some((n) => n.timeMs === t && n.lane === 2),
          ),
        ).toBe(true);
        expect(
          chart.notes.every(
            (n) =>
              Number.isInteger(n.timeMs) && (n.type === 'tap' || Number.isInteger(n.endTimeMs)),
          ),
        ).toBe(true);
        if (difficulty === 'easy')
          expect(new Set(chart.notes.map((n) => n.timeMs)).size).toBe(chart.notes.length);
      }
    }
    await expect(generateStage(first)).rejects.toMatchObject({ code: 'EEXIST' });
  });
  it.each([
    [570, 777],
    [580, 780],
    [590, 800],
    [559, 800],
    [630, 818],
  ])(
    'uses the confirmed mix attack at %i ms within two frames before adding the video offset',
    async (mix, expected) => {
      const options = stageOptions('aligned');
      const input = analysisJson({
        ...featuresJson('songB', AUDIO_TO_VIDEO_OFFSET_MS, []),
        onsets: [
          {
            layer: 'kick',
            timeMs: 600,
            strength: 1,
            pitchMidi: null,
            sustainMs: 0,
          },
        ],
        mixAttacksMs: [mix],
      });
      await writeFile(join(options.features, 'songB.json'), JSON.stringify(input));
      await writeEnvelope('songB', Array<number>(3000).fill(1.5));
      await generateStage(options);
      const chart = parseChart(
        parseJson(
          await readFile(join(options.out, 'stage-charts/songB/charts/4k-expert.json'), 'utf8'),
        ),
        {
          id: 'songB',
          gameStartMs: 0,
          gameEndMs: 30000,
        },
        'expert',
        4,
      );
      expect(chart.notes.map((n) => n.timeMs)).toEqual([expected]);
    },
  );
  it('combines a returning vocal with a drum, leaving a free hand and keeping the video offset', async () => {
    const options = stageOptions('expression');
    const input = {
      ...analysisJson({
        ...featuresJson('songB', AUDIO_TO_VIDEO_OFFSET_MS, []),
        onsets: [1010, 1510, 2010, 3010].map((timeMs) => ({
          layer: 'kick',
          timeMs,
          strength: 1,
          pitchMidi: null,
          sustainMs: 0,
        })),
      }),
      stageExpression: {
        startMs: 0,
        hopMs: 1000,
        intensity: [0.4, 0.9, 0.8, 0.6],
        vocals: [
          {
            atMs: 1014,
            durationMs: 850,
            pitch: 66,
            entry: true,
            db: -4,
            confidence: 0.87,
          },
          {
            atMs: 2510,
            durationMs: 120,
            pitch: 69,
            entry: true,
            db: -5,
            confidence: 0.72,
          },
        ],
      },
    };
    const file = join(options.features, 'songB.json');
    await writeFile(file, JSON.stringify(input));
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    await generateStage(options);
    for (const count of LANE_COUNTS) {
      const chart = parseChart(
        parseJson(
          await readFile(
            join(options.out, 'stage-charts/songB/charts/' + String(count) + 'k-expert.json'),
            'utf8',
          ),
        ),
        {
          id: 'songB',
          gameStartMs: 0,
          gameEndMs: 30000,
        },
        'expert',
        count,
      );
      const attack = chart.notes.filter((n) => n.timeMs === 1210);
      expect(attack).toHaveLength(2);
      expect(attack.filter((n) => n.type === 'hold')).toHaveLength(1);
      expect(chart.notes.some((n) => n.timeMs === 1710)).toBe(true);
      expect(chart.notes.filter((n) => n.timeMs === 2710)).toHaveLength(1);
    }
    input.stageExpression.intensity[1] = 1.1;
    await writeFile(file, JSON.stringify(input));
    await expect(generateStage(stageOptions('bad-expression'))).rejects.toThrow();
  });

  async function playPhrase(
    name: string,
    onsets: FeatureOnsetJson[],
    voicings: { firstMs: number; lastMs: number; width: number }[] = [],
    texture?: {
      startMs: number;
      hopMs: number;
      frames: number[][];
      directions?: { fromMs: number; part: string; shape: string }[];
    },
    peaks: readonly number[] = [],
  ) {
    const options = stageOptions(name);
    const input = {
      ...analysisJson({
        songKey: 'songB',
        audioToVideoOffsetMs: AUDIO_TO_VIDEO_OFFSET_MS,
        beats: Array.from({ length: 33 }, (_, i) => ({
          timeMs: 1010 + i * 500,
          isDownbeat: i % 4 === 0,
        })),
        onsets,
        mixAttacksMs: Array.from(new Set(onsets.map((x) => x.timeMs))).sort((a, b) => a - b),
      }),
      stageExpression: {
        startMs: 0,
        hopMs: 1000,
        intensity: Array<number>(30).fill(0.96),
        vocals: [],
        parts: [],
        voicings,
        texture,
      },
    };
    const envelope = Array<number>(3000).fill(1.5);
    peaks.forEach((t) => (envelope[Math.round(t / ENVELOPE_HOP_MS)] = 3.2));
    await writeEnvelope('songB', envelope);
    await writeFile(join(options.features, 'songB.json'), JSON.stringify(input));
    await generateStage(options);
    return async (k: (typeof LANE_COUNTS)[number], d: (typeof DIFFICULTIES)[number]) =>
      parseChart(
        parseJson(
          await readFile(
            join(options.out, 'stage-charts/songB/charts/' + String(k) + 'k-' + d + '.json'),
            'utf8',
          ),
        ),
        {
          id: 'songB',
          gameStartMs: 0,
          gameEndMs: 30000,
        },
        d,
        k,
      );
  }

  function texture(level: number) {
    return {
      startMs: 0,
      hopMs: 100,
      frames: Array.from({ length: 240 }, () => [0.65, 0.6, 0.51, 0.45, level, 0.2]),
    };
  }

  it.each([
    [664, 864],
    [600, 800],
  ])(
    'uses the audible onset of a grouped event unless the mix confirms its existing time at %i',
    async (mix, expected) => {
      const options = stageOptions('quiet-layer');
      const raw = analysisJson({
        ...featuresJson('songB', AUDIO_TO_VIDEO_OFFSET_MS, []),
        onsets: [
          {
            timeMs: 600,
            layer: 'kick',
            strength: 0.41,
            audibilityDb: -42,
            pitchMidi: null,
            sustainMs: 0,
          },
          {
            timeMs: 664,
            layer: 'melody',
            strength: 0.94,
            audibilityDb: -4,
            pitchMidi: 64,
            sustainMs: 0,
          },
        ],
        mixAttacksMs: [mix],
      });
      const input = {
        ...raw,
        events: raw.events.map((e) => ({
          ...e,
          groupId: 0,
        })),
        stageExpression: {
          startMs: 0,
          hopMs: 1000,
          intensity: [0.9],
          vocals: [],
          texture: texture(0.8),
        },
      };
      await writeEnvelope('songB', Array<number>(3000).fill(1.5));
      await writeFile(join(options.features, 'songB.json'), JSON.stringify(input));
      await generateStage(options);
      const chart = parseChart(
        parseJson(
          await readFile(join(options.out, 'stage-charts/songB/charts/4k-expert.json'), 'utf8'),
        ),
        {
          id: 'songB',
          gameStartMs: 0,
          gameEndMs: 30000,
        },
        'expert',
        4,
      );
      expect(chart.notes.map((n) => n.timeMs)).toEqual([expected]);
    },
  );

  it('passes a measured pair of intervals between hands while keeping the response gap', async () => {
    const entries = Array.from({ length: 14 }, (_, i) => {
      const start = 1010 + i * 1750;
      const gap = i % 2 === 0 ? 500 : 750;
      const times = [start, start + 250, start + 250 + gap, start + 500 + gap];
      const sign = i % 3 === 1 ? -1 : 1;
      const notes = times.map((timeMs, j) => ({
        layer: j < 2 ? 'melody' : 'vocal',
        timeMs,
        strength: j % 2 ? 0.91 : 0.99,
        source: 'basicPitch',
        pitchMidi: 54 + (i % 4) + (j % 2) * sign * 2 + Number(j >= 2) * 7,
        sustainMs: 0,
      }));
      return {
        times,
        sign,
        notes,
      };
    });
    const onsets: FeatureOnsetJson[] = entries.flatMap((row, i) => [
      ...row.notes,
      {
        timeMs: requireDefined(row.times[0], 'Missing phrase') + (i % 3 === 0 ? 1500 : 1375),
        layer: i % 2 === 1 ? 'kick' : 'snare',
        strength: 0.84,
        pitchMidi: null,
        sustainMs: 0,
      },
    ]);
    const play = await playPhrase('handed-answer', onsets, [], texture(0.6));
    let answered = 0;
    for (const k of LANE_COUNTS) {
      const chart = await play(k, 'expert');
      expect(
        chart.notes.every((n) =>
          onsets.some((m) => getDistance(m.timeMs + AUDIO_TO_VIDEO_OFFSET_MS, n.timeMs) <= 20),
        ),
      ).toBe(true);
      for (const { times, sign } of entries) {
        const lanes = times.map(
          (t) =>
            chart.notes.find((n) => getDistance(n.timeMs, t + AUDIO_TO_VIDEO_OFFSET_MS) <= 20)
              ?.lane,
        );
        const [a, b, c, d] = lanes;
        if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
        const side = (l: number) => Math.sign(2 * l - k + 1);
        if (side(a) * side(c) >= 0 || side(a) !== side(b) || side(c) !== side(d)) continue;
        if ((b - a) * sign > 0 && (d - c) * sign > 0) answered++;
      }
    }
    expect(answered).toBeGreaterThan(0);
  });

  it('keeps a five-onset trill on an audible alternating line in each expert layout', async () => {
    const times = Array.from({ length: 56 }, (_, i) => 1010 + i * 250);
    const chart = await playPhrase(
      'trill-answer',
      times.map((timeMs, i) => ({
        timeMs,
        layer: i % 2 === 0 ? 'melody' : 'vocal',
        pitchMidi: i % 2 === 0 ? 56 : 70,
        strength: i % 2 === 0 ? 0.85 : 1,
        sustainMs: 0,
        isAccent: i % 4 === 0,
      })),
      [],
      texture(0.72),
    );
    for (const k of LANE_COUNTS) {
      const { notes } = await chart(k, 'expert');
      expect(
        notes.every((n) =>
          times.some((t) => getDistance(n.timeMs, t + AUDIO_TO_VIDEO_OFFSET_MS) <= 2),
        ),
      ).toBe(true);
      const trills = notes.filter((n, i) => {
        const b = notes[i + 1];
        if (!b || n.lane === b.lane || i + 4 >= notes.length) return false;
        return notes
          .slice(i, i + 5)
          .every(
            (q, j) =>
              q.lane === (j % 2 === 0 ? n.lane : b.lane) &&
              getDistance(q.timeMs, n.timeMs + j * 250) <= 2,
          );
      });
      expect(trills.length).toBeGreaterThan(0);
    }
  });

  it('assigns the two parts of a returning line to opposite hands without changing the attacks', async () => {
    const starts = Array.from({ length: 32 }, (_, i) => ({
      timeMs: 1010 + i * 500,
      layer: i % 3 === 1 ? 'kick' : 'vocal',
      strength: 0.92,
      pitchMidi: i % 3 === 1 ? null : 66 + (i % 2),
      sustainMs: 0,
      isAccent: i % 4 === 0,
      source: i % 3 === 1 ? 'stemOnset' : 'basicPitch',
    }));
    const get = await playPhrase('hands', starts, [], texture(0.8));
    const times = starts.map((q) => q.timeMs + AUDIO_TO_VIDEO_OFFSET_MS);
    for (const k of LANE_COUNTS) {
      const { notes } = await get(k, 'expert');
      expect(notes.every((n) => times.includes(n.timeMs))).toBe(true);
      const side = (t: number) => {
        const note = notes.find((n) => n.timeMs === t);
        return note ? Math.sign(2 * note.lane - k + 1) : 0;
      };
      const onsets = new Set(notes.map((n) => n.timeMs));
      const phrases = times.filter(
        (t, i) => i % 3 === 0 && [t, t + 500, t + 1000].every((ms) => onsets.has(ms)),
      );
      expect(phrases.length).toBeGreaterThanOrEqual(5);
      const resolved = phrases.filter(
        (t) => side(t) * side(t + 500) < 0 && side(t) === side(t + 1000),
      );
      expect(resolved.length).toBeGreaterThan(phrases.length / 2);
    }
  });

  it('leaves out wide strikes on a flat three-part pulse in every layout', async () => {
    const times = Array.from({ length: 32 }, (_, i) => 1010 + i * 500);
    const chart = await playPhrase(
      'ensemble-rests',
      times.flatMap((timeMs) =>
        ['vocal', 'bass', 'kick'].map((layer, i) => ({
          layer,
          timeMs,
          pitchMidi: layer === 'kick' ? null : 66 - i * 15,
          strength: 1,
          sustainMs: 0,
          isAccent: true,
        })),
      ),
      [],
      texture(0.92),
    );
    for (const k of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        const { notes } = await chart(k, difficulty);
        const widths = times.map(
          (t) =>
            notes.filter((n) => getDistance(n.timeMs, t + AUDIO_TO_VIDEO_OFFSET_MS) <= 2).length,
        );
        expect(Math.max(...widths)).toBeLessThanOrEqual(2);
        if (difficulty === 'expert')
          expect(widths.filter((n) => n > 0).length).toBeGreaterThanOrEqual(26);
      }
    }
  });

  it.each([5010, 11010])(
    'moves the only wide strike with the measured peak at %i',
    async (accentMs) => {
      const times = Array.from({ length: 32 }, (_, i) => 1010 + i * 500);
      const source = times.flatMap((timeMs) =>
        ['vocal', 'bass', 'kick'].map((layer, i) => ({
          layer,
          timeMs,
          pitchMidi: layer === 'kick' ? null : 66 - 15 * i,
          strength: 1,
          sustainMs: 0,
          isAccent: true,
        })),
      );
      const chart = await playPhrase('peak-' + String(accentMs), source, [], texture(0.92), [
        accentMs,
      ]);
      for (const k of LANE_COUNTS) {
        for (const d of DIFFICULTIES) {
          const { notes } = await chart(k, d);
          const peaks = Array.from(new Set(notes.map((n) => n.timeMs))).filter(
            (t) => notes.filter((n) => n.timeMs === t).length >= 3,
          );
          expect(peaks).toEqual(
            d === 'expert' || d === 'hard' ? [accentMs + AUDIO_TO_VIDEO_OFFSET_MS] : [],
          );
        }
      }
    },
  );

  it('lets two distinct measured voices overlap and checks each release in Expert', async () => {
    const onsetMs = 7010;
    const starts = Array.from({ length: 32 }, (_, i) => 1010 + i * 500).filter(
      (t) => t !== onsetMs + 1000,
    );
    const attacks = starts.map((timeMs) => ({
      timeMs,
      source: 'basicPitch',
      layer: timeMs === onsetMs ? 'vocal' : 'melody',
      pitchMidi: timeMs === onsetMs ? 67 : 54,
      strength: 0.95,
      isAccent: true,
      sustainMs: timeMs === onsetMs || timeMs === onsetMs + 500 ? 800 : 0,
    }));
    const line = await playPhrase('overlapping-voices', attacks, [], texture(0.86));
    const dry = await playPhrase(
      'short-second-voice',
      attacks.map((q) =>
        q.timeMs === onsetMs + 500
          ? {
              ...q,
              sustainMs: 0,
            }
          : q,
      ),
      [],
      texture(0.86),
    );
    for (const k of LANE_COUNTS) {
      for (const d of DIFFICULTIES) {
        const { notes } = await line(k, d);
        const held = notes.filter((n) => n.type === 'hold');
        const first = held.find((h) => h.timeMs === onsetMs + AUDIO_TO_VIDEO_OFFSET_MS);
        const second = held.find((h) => h.timeMs === onsetMs + 500 + AUDIO_TO_VIDEO_OFFSET_MS);
        const hasOverlap = held.some((a) =>
          held.some((b) => a.timeMs < b.timeMs && b.timeMs < a.endTimeMs),
        );
        expect(hasOverlap).toBe(d === 'expert');
        if (d === 'expert') {
          expect(first && second && (2 * first.lane - k + 1) * (2 * second.lane - k + 1) < 0).toBe(
            true,
          );
          expect(first && second && first.endTimeMs < second.endTimeMs).toBe(true);
          const control = await dry(k, d);
          expect(
            control.notes.some(
              (n) => n.timeMs === onsetMs + 500 + AUDIO_TO_VIDEO_OFFSET_MS && n.type === 'hold',
            ),
          ).toBe(false);
        }
      }
    }
  });

  it('uses four fingers only for a separated Expert peak with four sounding parts', async () => {
    const pulse = Array.from({ length: 24 }, (_, i) => 1010 + 500 * i);
    const parts = pulse.flatMap((timeMs, i) =>
      (i % 4 === 0 ? ['vocal', 'melody', 'bass', 'kick'] : ['melody']).map((layer, j) => ({
        layer,
        timeMs,
        pitchMidi: layer === 'kick' ? null : 68 - j * 9 + (i % 4),
        strength: i % 4 === 0 ? 1 : 0.79,
        sustainMs: 0,
        isAccent: i % 4 === 0,
      })),
    );
    const peak = await playPhrase('full-peak', parts, [], texture(0.95));
    const sparse = await playPhrase(
      'no-bottom',
      parts.filter((x) => x.layer !== 'bass'),
      [],
      texture(0.95),
    );
    const soft = await playPhrase('soft-peak', parts, [], texture(0.31));
    for (const k of LANE_COUNTS)
      for (const d of DIFFICULTIES) {
        const chart = await peak(k, d);
        const grips = pulse.map((t) =>
          chart.notes.filter((n) => n.timeMs === t + AUDIO_TO_VIDEO_OFFSET_MS),
        );
        expect(Math.max(...grips.map((g) => g.length))).toBeLessThanOrEqual(
          {
            easy: 1,
            normal: 2,
            hard: 3,
            expert: 4,
          }[d],
        );
        for (const g of grips.filter((x) => x.length === 4)) {
          expect(g.every((n) => n.type === 'tap')).toBe(true);
          expect(
            pulse
              .filter((_, i) => i % 4 === 0)
              .some((t) => t + AUDIO_TO_VIDEO_OFFSET_MS === g[0]?.timeMs),
          ).toBe(true);
        }
        if (d === 'expert') {
          expect(grips.some((x) => x.length === 4)).toBe(true);
          for (const other of [sparse, soft]) {
            const notes = (await other(k, d)).notes;
            expect(
              pulse.every(
                (t) => notes.filter((n) => n.timeMs === t + AUDIO_TO_VIDEO_OFFSET_MS).length < 4,
              ),
            ).toBe(true);
          }
        }
      }
  });

  it('keeps a recurring melodic turn on its own attacks and disregards an inaudible cue', async () => {
    const melody = [56, 58, 60, 58, 56, 58, 60, 58, 56, 58, 60, 58, 56].map((pitchMidi, i) => ({
      timeMs: 1010 + 250 * i,
      layer: 'melody',
      strength: 0.94,
      pitchMidi,
      sustainMs: 0,
    }));
    const heard = {
      ...texture(0.54),
      frames: Array.from({ length: 240 }, () => [0, 0.75, 0, 0, 0.54, 0]),
    };
    const natural = await playPhrase('moving-note', melody, [], heard);
    const missing = await playPhrase('missing-bass', melody, [], {
      ...heard,
      directions: [
        {
          fromMs: 0,
          part: 'bass',
          shape: 'swell',
        },
      ],
    });
    for (const k of LANE_COUNTS)
      for (const d of DIFFICULTIES) {
        const chart = await natural(k, d);
        expect(chart).toEqual(await missing(k, d));
        expect(
          chart.notes.every(
            (n) =>
              n.type === 'tap' &&
              melody.some((m) => n.timeMs === m.timeMs + AUDIO_TO_VIDEO_OFFSET_MS),
          ),
        ).toBe(true);
        if (d !== 'expert') continue;
        const steps = chart.notes.slice(1).map((n, i) => n.lane - (chart.notes[i]?.lane ?? 0));
        expect(
          steps.some(
            (v, i) => v === 1 && steps[i + 1] === 1 && steps[i + 2] === -1 && steps[i + 3] === -1,
          ),
        ).toBe(true);
      }
    await expect(playPhrase('invalid-texture', melody, [], texture(1.2))).rejects.toThrow();
    await expect(
      playPhrase('unordered', melody, [], {
        ...heard,
        directions: [
          {
            fromMs: 3100,
            part: 'melody',
            shape: 'contour',
          },
          {
            fromMs: 1200,
            part: 'melody',
            shape: 'pulse',
          },
        ],
      }),
    ).rejects.toThrow();
  });

  it('remembers the voice across an intervening reply on the same timing grid', async () => {
    const song = (isSame: boolean) =>
      Array.from({ length: 6 }, (_, i) => {
        const t = 1010 + 2000 * i;
        return [
          {
            timeMs: t,
            layer: 'vocal',
            pitchMidi: 62,
            strength: 0.96,
            sustainMs: 0,
          },
          {
            timeMs: t + 500,
            layer: 'melody',
            pitchMidi: 50 + i,
            strength: 0.94,
            sustainMs: 0,
          },
          {
            timeMs: t + 1000,
            layer: 'vocal',
            pitchMidi: isSame ? 62 : 66,
            strength: 0.96,
            sustainMs: 0,
          },
        ];
      }).flat();
    const band = {
      ...texture(0.68),
      directions: [
        {
          fromMs: 0,
          part: 'vocal',
          shape: 'response',
        },
      ],
    };
    const echoed = await playPhrase('answer-same', song(true), [], band);
    const raised = await playPhrase('answer-higher', song(false), [], band);
    for (const count of LANE_COUNTS) {
      const simple = await echoed(count, 'easy');
      const voiced = await echoed(count, 'expert');
      const moving = await raised(count, 'expert');
      expect(simple.notes.every((n) => n.type === 'tap')).toBe(true);
      const connected = (notes: typeof voiced.notes, sign: number) => {
        return song(true)
          .filter((n) => n.layer === 'melody')
          .filter((n) => {
            const center = n.timeMs + AUDIO_TO_VIDEO_OFFSET_MS;
            const part = (t: number) => notes.find((x) => x.timeMs === t)?.lane;
            const a = part(center - 500),
              b = part(center),
              c = part(center + 500);
            if (a === undefined || b === undefined || c === undefined) return false;
            return Math.sign(c - a) === sign && (2 * a - count + 1) * (2 * b - count + 1) < 0;
          }).length;
      };
      expect(connected(voiced.notes, 0)).toBeGreaterThan(0);
      expect(connected(moving.notes, 1)).toBeGreaterThan(0);
    }
  });

  it('keeps an answer playable underneath an audible long tone and requires the sustain', async () => {
    const song = (sustainMs: number) =>
      Array.from({ length: 8 }, (_, i) => {
        const t = 1010 + 2000 * i;
        return [
          {
            timeMs: t,
            layer: 'vocal',
            source: 'basicPitch',
            pitchMidi: 64 + (i % 2),
            strength: 1,
            sustainMs,
            isAccent: true,
          },
          {
            timeMs: t + 500,
            layer: 'melody',
            source: 'basicPitch',
            pitchMidi: 48 + (i % 4),
            strength: 0.9,
            sustainMs: 0,
          },
          {
            timeMs: t + 1000,
            layer: 'kick',
            pitchMidi: null,
            strength: 1,
            sustainMs: 0,
          },
        ];
      }).flat();
    const band = {
      ...texture(0.7),
      directions: [
        {
          fromMs: 0,
          part: 'vocal',
          shape: 'legato',
        },
      ],
    };
    const sustained = await playPhrase('legato-enter', song(900), [], band);
    const plain = await playPhrase('legato-gap', song(0), [], band);
    for (const k of LANE_COUNTS)
      for (const d of DIFFICULTIES) {
        const chart = await sustained(k, d);
        const free = await plain(k, d);
        expect(free.notes.every((n) => n.type === 'tap')).toBe(true);
        let answers = 0;
        for (const n of chart.notes) {
          if (n.type !== 'hold') continue;
          expect(n.endTimeMs - n.timeMs).toBeLessThanOrEqual(1000);
          for (const other of chart.notes.filter(
            (x) => x.timeMs > n.timeMs && x.timeMs < n.endTimeMs,
          )) {
            expect((2 * n.lane - k + 1) * (2 * other.lane - k + 1)).toBeLessThan(0);
            answers++;
          }
        }
        if (d === 'easy' || d === 'normal') expect(answers).toBe(0);
        else expect(answers).toBeGreaterThan(0);
      }
  });

  it('keeps narrow melodic handoffs closer than octave responses on the same attacks', async () => {
    const phrase = (interval: number) =>
      Array.from({ length: 8 }, (_, i) => ({
        timeMs: 2260 + 4000 * Math.floor(i / 2) + 750 * (i % 2),
        isAccent: true,
        layer: i % 2 ? 'vocal' : 'melody',
        source: 'basicPitch',
        pitchMidi: 52 + (i % 3) + (i % 2) * interval,
        strength: 0.94,
        sustainMs: 0,
      })).flatMap((r, j) =>
        j % 2 === 0
          ? [r]
          : [
              r,
              {
                timeMs: r.timeMs + 500,
                layer: 'hat',
                strength: 0.47,
                pitchMidi: null,
                sustainMs: 0,
              },
              {
                timeMs: r.timeMs + 250,
                layer: 'hat',
                strength: 0.42,
                pitchMidi: null,
                sustainMs: 0,
              },
            ],
      );
    const band = {
      ...texture(0.58),
      directions: [
        {
          fromMs: 0,
          part: 'melody',
          shape: 'response',
        },
      ],
    };
    const close = await playPhrase('near-handoff', phrase(2), [], band);
    const far = await playPhrase('far-response', phrase(12), [], band);
    const sparse = await playPhrase(
      'sparse-reply',
      phrase(2).filter((n) => n.layer !== 'hat'),
      [],
      band,
    );
    const easy = await sparse(5, 'easy');
    expect(
      easy.notes.every((n) =>
        phrase(2).some(
          (x) => x.layer === 'melody' && x.timeMs + AUDIO_TO_VIDEO_OFFSET_MS === n.timeMs,
        ),
      ),
    ).toBe(true);
    for (const d of DIFFICULTIES) {
      let checks = 0;
      let nearDistance = 0,
        farDistance = 0;
      for (const k of LANE_COUNTS) {
        const a = await close(k, d),
          b = await far(k, d);
        expect(a.notes.map((n) => n.timeMs)).toEqual(b.notes.map((n) => n.timeMs));
        const notes = new Map(b.notes.map((n) => [n.timeMs, n.lane]));
        for (const [i, n] of a.notes.entries()) {
          const last = a.notes[i - 1];
          if (!last || n.timeMs - last.timeMs !== 750) continue;
          const x = notes.get(n.timeMs),
            y = notes.get(last.timeMs);
          if (x === undefined || y === undefined) continue;
          checks++;
          nearDistance += getDistance(n.lane, last.lane);
          farDistance += getDistance(x, y);
        }
      }
      expect(checks).toBe(12);
      expect(nearDistance).toBeLessThan(farDistance);
    }
  });

  it('reserves one lane only for a recurring part and keeps distinct answers off that lane', async () => {
    const phrase = (isRepeated: boolean) =>
      Array.from({ length: 24 }, (_, i) => {
        const t = 1010 + 500 * i;
        return [
          {
            timeMs: t,
            layer: isRepeated ? 'kick' : 'vocal',
            strength: 1,
            pitchMidi: isRepeated ? null : 45 + i,
            sustainMs: 0,
            isAccent: true,
          },
          {
            timeMs: t + ([125, 250, 375, 250, 250, 125][i % 6] ?? 250),
            layer: 'melody',
            strength: 0.88,
            pitchMidi: 80 - i,
            sustainMs: 0,
          },
        ];
      }).flat();
    const inspect = async (name: string, isRepeated: boolean) => {
      const onsets = phrase(isRepeated);
      const chart = await playPhrase(name, onsets);
      const report = parseJson(
        await readFile(join(stageOptions(name).out, 'songB/stage.json'), 'utf8'),
      );
      if (!isRecord(report) || !Array.isArray(report['charts'])) throw new Error('Missing report');
      let found = 0;
      const entries: readonly unknown[] = report['charts'];
      for (const k of LANE_COUNTS)
        for (const d of ['hard', 'expert'] as const) {
          const { notes } = await chart(k, d);
          const detail = entries.find(
            (x) => isRecord(x) && x['laneCount'] === k && x['difficulty'] === d,
          );
          if (!isRecord(detail) || !Array.isArray(detail['lines']))
            throw new Error('Missing parts');
          const lines: readonly unknown[] = detail['lines'];
          for (const item of lines) {
            if (!isRecord(item) || !Array.isArray(item['times'])) throw new Error('Missing timing');
            const times: readonly unknown[] = item['times'];
            const t = times.filter((m): m is number => typeof m === 'number');
            expect(item['voice']).toBe('kick');
            expect(t.length).toBeGreaterThanOrEqual(3);
            expect(
              t.every((at) =>
                onsets.some(
                  (x) =>
                    x.layer === 'kick' && getDistance(at, x.timeMs + AUDIO_TO_VIDEO_OFFSET_MS) <= 2,
                ),
              ),
            ).toBe(true);
            const start = requireDefined(t[0], 'No first note');
            const end = requireDefined(t.at(-1), 'No last note');
            const span = notes.filter((n) => isInRange(n.timeMs, start, end));
            expect(span.filter((n) => n.lane === item['lane']).map((n) => n.timeMs)).toEqual(t);
            const other = span.filter((n) => !t.includes(n.timeMs));
            expect(new Set(other.map((n) => n.lane)).size).toBeGreaterThan(1);
            found++;
          }
        }
      return found;
    };
    expect(await inspect('kick-line', true)).toBeGreaterThan(0);
    expect(await inspect('moving-line', false)).toBe(0);
  });

  it('uses three corroborated tones in the vocal and accompaniment only when their onsets coincide', async () => {
    const times = Array.from({ length: 24 }, (_, j) => 1010 + 500 * j);
    const parts = times.flatMap((timeMs) =>
      ['melody', 'vocal'].map((layer, index) => ({
        layer,
        timeMs,
        source: 'basicPitch',
        pitchMidi: index ? 64 : 55,
        strength: 0.94,
        sustainMs: 0,
        isAccent: true,
      })),
    );
    const marks = (shift: number, width: number) =>
      times
        .filter((_, i) => i % 4 === 0)
        .map((t) => ({
          firstMs: t + shift,
          lastMs: t + shift + 12,
          width,
        }));
    const together = await playPhrase('same', parts, marks(0, 3));
    const delayed = await playPhrase('late', parts, marks(60, 3));
    const narrow = await playPhrase('pair', parts, marks(0, 2));
    const missing = await playPhrase(
      'no-vocal',
      parts.filter((s) => s.layer === 'melody'),
      marks(0, 3),
    );
    const hasTriple = (c: Awaited<ReturnType<typeof together>>) =>
      times.some(
        (t) => c.notes.filter((n) => n.timeMs === t + AUDIO_TO_VIDEO_OFFSET_MS).length === 3,
      );
    for (const k of LANE_COUNTS) {
      for (const d of DIFFICULTIES) {
        const mixed = await together(k, d);
        expect(hasTriple(mixed)).toBe(d === 'hard' || d === 'expert');
        expect(hasTriple(await delayed(k, d))).toBe(false);
        expect(hasTriple(await narrow(k, d))).toBe(false);
        expect(hasTriple(await missing(k, d))).toBe(false);
        if (d === 'easy' || d === 'normal') expect(mixed).toEqual(await delayed(k, d));
      }
    }
    await expect(
      playPhrase('invalid', parts, [
        {
          firstMs: 1000,
          lastMs: 1100,
          width: 3,
        },
      ]),
    ).rejects.toThrow();
  });

  it('retains long-short timing and answers the pickup across hands without inventing even subdivisions', async () => {
    const times = Array.from(
      { length: 32 },
      (_, i) => 1010 + Math.floor(i / 2) * 500 + (i % 2 === 0 ? 0 : 333),
    );
    const groove = await playPhrase(
      'shuffle',
      times.map((t, i) => ({
        timeMs: t,
        layer: i % 2 === 0 ? 'bass' : 'vocal',
        strength: 0.95,
        pitchMidi: null,
        sustainMs: 0,
        isAccent: i % 2 === 0,
      })),
    );
    const anchors = times.map((t) => t + AUDIO_TO_VIDEO_OFFSET_MS);
    const chart = await groove(4, 'expert');
    const steps = chart.notes;
    expect(steps.length).toBeGreaterThanOrEqual(26);
    expect(steps.every((n) => anchors.some((t) => getDistance(n.timeMs, t) <= 2))).toBe(true);
    const swaps = steps.slice(1).filter((n, i) => n.lane < 2 !== (steps[i]?.lane ?? 0) < 2);
    expect(swaps.length).toBeGreaterThan(steps.length * 0.75);
  });

  it('ties sustained lines to opposite-hand releases without holding a rearticulated note', async () => {
    const phrase = (length: number) =>
      Array.from({ length: 12 }, (_, i) => i * 1000 + 1010).flatMap((t) => [
        {
          timeMs: t,
          layer: 'vocal',
          source: 'basicPitch',
          strength: 0.96,
          sustainMs: length,
          pitchMidi: 68,
        },
        {
          timeMs: t + 500,
          layer: 'melody',
          source: 'basicPitch',
          strength: 0.91,
          sustainMs: 0,
          pitchMidi: 53,
        },
      ]);
    const long = await playPhrase('sustained', phrase(700));
    const short = await playPhrase('detached', phrase(200));
    const recut = await playPhrase(
      'rearticulated',
      phrase(700).flatMap((a) =>
        a.layer === 'vocal'
          ? [
              a,
              {
                ...a,
                timeMs: a.timeMs + 300,
                sustainMs: 0,
              },
            ]
          : [a],
      ),
    );
    for (const k of LANE_COUNTS) {
      for (const d of ['hard', 'expert'] as const) {
        const { notes } = await long(k, d);
        const holds = notes.filter((n) => n.type === 'hold');
        expect(holds.length).toBeGreaterThan(1);
        for (const h of holds) {
          expect(h.endTimeMs - h.timeMs).toBeLessThanOrEqual(700);
          expect(
            notes.some(
              (n) => n.lane === h.lane && n.timeMs > h.timeMs && n.timeMs < h.endTimeMs + 200,
            ),
          ).toBe(false);
        }
        expect((await short(k, d)).notes.every((n) => n.type === 'tap')).toBe(true);
        expect((await recut(k, d)).notes.every((n) => n.type === 'tap')).toBe(true);
      }
    }
  });

  it('follows the sound layers on the same clock, without filling the rest or changing beginner charts', async () => {
    const at = (index: number) => 1010 + index * 125;
    const steps = Array.from({ length: 32 }, (_, i) => i).concat([48, 52, 56, 60]);
    const render = async (name: string, voices: readonly string[], shift: number) => {
      const options = stageOptions(name);
      const input = {
        ...analysisJson({
          songKey: 'songB',
          audioToVideoOffsetMs: AUDIO_TO_VIDEO_OFFSET_MS,
          beats: Array.from({ length: 21 }, (_, index) => ({
            timeMs: at(4 * index),
            isDownbeat: index % 4 === 0,
          })),
          onsets: steps.map((i) => ({
            layer: 'melody',
            timeMs: at(i),
            strength: 0.9,
            pitchMidi: null,
            sustainMs: 0,
          })),
          mixAttacksMs: steps.map(at),
        }),
        stageExpression: {
          startMs: 0,
          hopMs: 1000,
          intensity: Array<number>(30).fill(0.98),
          vocals: [],
          parts: steps
            .filter((i) => i % 4 === shift || i >= 48)
            .flatMap((i) =>
              voices.map((voice) => ({
                atMs: at(i),
                voice,
                pitch: null,
                db: -4,
                confidence: 0.96,
                accent: true,
                harmony: false,
              })),
            ),
        },
      };
      await writeEnvelope('songB', Array<number>(3000).fill(1.5));
      await writeFile(join(options.features, 'songB.json'), JSON.stringify(input));
      await generateStage(options);
      return async (k: (typeof LANE_COUNTS)[number], d: (typeof DIFFICULTIES)[number]) => {
        const path = join(
          options.out,
          'stage-charts/songB/charts/' + String(k) + 'k-' + d + '.json',
        );
        return parseChart(
          parseJson(await readFile(path, 'utf8')),
          {
            id: 'songB',
            gameStartMs: 0,
            gameEndMs: 30000,
          },
          d,
          k,
        );
      };
    };
    const bare = await render('single-voice', [], 0);
    const duplicated = await render('doubled-detector', ['melody', 'melody'], 0);
    const layered = await render('accented', ['kick', 'bass'], 0);
    const moved = await render('syncopated', ['kick', 'bass'], 2);
    const width = (c: Awaited<ReturnType<typeof bare>>, i: number) =>
      c.notes.filter((n) => n.timeMs === at(i) + AUDIO_TO_VIDEO_OFFSET_MS).length;
    for (const k of LANE_COUNTS) {
      for (const d of DIFFICULTIES) {
        const solo = await bare(k, d);
        const strong = await layered(k, d);
        const answer = await moved(k, d);
        expect(await duplicated(k, d)).toEqual(solo);
        if (d === 'easy' || d === 'normal') {
          expect(strong).toEqual(solo);
          expect(answer).toEqual(solo);
          continue;
        }
        expect(steps.every((i) => width(solo, i) <= 1)).toBe(true);
        expect(
          steps.some((i) => width(strong, i) === 3),
          [k, d, steps.map((i) => width(strong, i)).join('')].join('/'),
        ).toBe(true);
        expect(
          strong.notes.every((n) =>
            steps.some((i) => at(i) + AUDIO_TO_VIDEO_OFFSET_MS === n.timeMs),
          ),
        ).toBe(true);
        const fast = steps.filter((i) => i < 32);
        expect(fast.every((i) => i % 4 === 0 || width(strong, i) <= 1)).toBe(true);
        expect(fast.every((i) => i % 4 === 2 || width(answer, i) <= 1)).toBe(true);
        if (d === 'expert') {
          expect(fast.filter((i) => width(strong, i) > 1).length).toBeGreaterThanOrEqual(2);
          expect(fast.some((i) => width(strong, i) === 3)).toBe(true);
          expect(fast.filter((i) => width(answer, i) > 1).length).toBeGreaterThanOrEqual(2);
        }
        for (const [j, n] of strong.notes.entries()) {
          const prev = strong.notes.slice(0, j).findLast((x) => x.lane === n.lane);
          if (prev) expect(n.timeMs - prev.timeMs).toBeGreaterThanOrEqual(d === 'hard' ? 200 : 180);
        }
      }
    }
  });

  it('refuses unknown song keys and never publishes a manifest with missing inputs', async () => {
    const options = stageOptions('incomplete');
    await expect(
      generateStage({
        ...options,
        songs: ['unknown'],
      }),
    ).rejects.toThrow('Missing or duplicated');
    await expect(generateStage(options)).rejects.toThrow();
    await expect(
      readFile(join(options.out, 'stage-charts', 'manifest.json')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('generateSeedCharts decision tables', () => {
  it('places a half-beat event between the actual neighbouring tempo-map beats', async () => {
    const { reportsDir } = await generate('reports', ['songA']);
    const rows = await readDecisionTable(reportsDir, 'songA', 'normal');

    const beatStartMs = beatAt(HALF_INTERVAL_INDEX);
    const beatEndMs = beatAt(HALF_INTERVAL_INDEX + 1);
    const expectedMs = beatStartMs + (beatEndMs - beatStartMs) / 2 + KICK_LAG_MS;
    const fixedIntervalMs = beatStartMs + OPENING_INTERVAL_MS / 2 + KICK_LAG_MS;
    const halfRow = rows.find((row) => row.videoMs === expectedMs.toFixed(1));

    expect(halfRow).toMatchObject({
      position: '1/2박',
      beat: '2+1/2',
      sound: '스네어(추정)',
      decision: '선택',
      snapDeltaMs: (-HALF_SNARE_LATE_MS).toFixed(1),
    });
    expect(rows.some((row) => row.videoMs === fixedIntervalMs.toFixed(1))).toBe(false);
  });

  it('shifts every event by audioToVideoOffsetMs', async () => {
    const { reportsDir } = await generate('reports', ['songA', 'songB']);

    for (const difficulty of DIFFICULTIES) {
      const baseRows = await readDecisionTable(reportsDir, 'songA', difficulty);
      const shiftedRows = await readDecisionTable(reportsDir, 'songB', difficulty);
      expect(shiftedRows).toEqual(
        baseRows.map((row) => ({
          ...row,
          videoMs: (Number(row.videoMs) + AUDIO_TO_VIDEO_OFFSET_MS).toFixed(1),
          rawMs: (Number(row.rawMs) + AUDIO_TO_VIDEO_OFFSET_MS).toFixed(1),
        })),
      );
    }
  });

  it('only lists events that come from analysed onsets', async () => {
    const { reportsDir } = await generate('reports', ['songA']);
    const onsetTimesMs = featureOnsets().map((onset) => onset.timeMs);
    const silentBeatMs = beatAt(SILENT_BEAT_INDEX) + KICK_LAG_MS;

    for (const difficulty of DIFFICULTIES) {
      const rows = await readDecisionTable(reportsDir, 'songA', difficulty);
      rows.forEach((row) =>
        expect(
          onsetTimesMs.some(
            (onsetMs) => getDistance(onsetMs, Number(row.videoMs)) <= SNAP_TOLERANCE_MS,
          ),
        ).toBe(true),
      );
      expect(rows.some((row) => row.videoMs === silentBeatMs.toFixed(1))).toBe(false);
    }
  });

  it('keeps the core hits of each lower difficulty and limits easy and normal positions', async () => {
    const { reportsDir } = await generate('reports', ['songA']);
    const rowsByDifficulty = await Promise.all(
      DIFFICULTIES.map((difficulty) => readDecisionTable(reportsDir, 'songA', difficulty)),
    );
    const [easyRows = [], normalRows = [], hardRows = [], expertRows = []] = rowsByDifficulty;

    expectLowerCoreInHigher(easyRows, normalRows);
    expectLowerCoreInHigher(normalRows, hardRows);
    expectLowerCoreInHigher(hardRows, expertRows);
    const chosenPositions = (rows: readonly DecisionRow[]) =>
      new Set(rows.filter((row) => row.decision === '선택').map((row) => row.position));
    expect(
      [...chosenPositions(easyRows)].every((position) =>
        ['마디첫박', '박', '미확정'].includes(position),
      ),
    ).toBe(true);
    expect(
      [...chosenPositions(normalRows)].every((position) =>
        ['마디첫박', '박', '1/2박', '미확정'].includes(position),
      ),
    ).toBe(true);
    expect(chosenPositions(normalRows).has('1/2박')).toBe(true);
    expect(chosenPositions(easyRows).has('박')).toBe(true);
  });

  it('holds onsets in an unsteady beat stretch at their measured time', async () => {
    const { reportsDir } = await generate('reports', ['songA']);
    const unstableKickMs = beatAt(UNSTABLE_KICK_BEAT_INDEX) + KICK_LAG_MS;

    for (const difficulty of DIFFICULTIES) {
      const rows = await readDecisionTable(reportsDir, 'songA', difficulty);
      expect(rows.find((row) => row.videoMs === unstableKickMs.toFixed(1))).toMatchObject({
        beat: '-',
        position: '미확정',
        decision: '선택',
        snapDeltaMs: '0.0',
      });
    }
  });

  it('isolates the 4K comparison and keeps every original candidate byte-identical', async () => {
    const original = await generate('before', ['songA']);
    const preview = await generate('trial', ['songA'], false, true);
    const path = 'songA/lane-comparison.json';
    await expect(readFile(new URL(path, original.reportsDir))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(parseJson(await readFile(new URL(path, preview.reportsDir), 'utf8'))).toMatchObject({
      songKey: 'songA',
      charts: [{ difficulty: 'hard' }, { difficulty: 'expert' }],
    });
    for (const count of LANE_COUNTS)
      for (const difficulty of DIFFICULTIES) {
        const file = 'candidates/songA/charts/' + String(count) + 'k-' + difficulty + '.json';
        expect(await readFile(new URL(file, preview.reportsDir))).toEqual(
          await readFile(new URL(file, original.reportsDir)),
        );
      }
    await expect(generate('trial', ['songA'], false, true)).rejects.toThrow('empty output');
    await expect(generate('write', ['songA'], true, true)).rejects.toThrow('cannot write');
  });

  it('isolates arrangement trials from seed, lane-only and resume outputs', async () => {
    const input = await readSeedFiles();
    const preview = await generate('arrange', ['songA'], false, false, true);
    const report = new URL('songA/arrangement-comparison.json', preview.reportsDir);
    const text = await readFile(report, 'utf8');
    expect(parseJson(text)).toMatchObject({
      songKey: 'songA',
      version: 'rhythm-13-preview.1',
      laneVersion: 'rhythm-12-preview.1',
      charts: [
        {
          difficulty: 'hard',
          before: { laneCount: 4 },
          after: { laneCount: 4 },
        },
        {
          difficulty: 'expert',
          before: { laneCount: 4 },
          after: { laneCount: 4 },
        },
      ],
    });
    const rerun = await generate('other', ['songA'], false, false, true);
    expect(
      await readFile(new URL('songA/arrangement-comparison.json', rerun.reportsDir), 'utf8'),
    ).toBe(text);
    await expect(
      readFile(new URL('songA/lane-comparison.json', preview.reportsDir)),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(generate('arrange', ['songA'], false, false, true)).rejects.toThrow(
      'empty output',
    );
    await expect(generate('both', ['songA'], false, true, true)).rejects.toThrow('one preview');
    await expect(generate('resume', ['songA'], false, false, true, true)).rejects.toThrow(
      'cannot write or resume',
    );
    await expect(generate('write', ['songA'], true, false, true)).rejects.toThrow(
      'cannot write or resume',
    );
    expect(await readSeedFiles()).toEqual(input);
  });

  it('isolates the performance preview from write, resume, other reports and the default candidates', async () => {
    const input = await readSeedFiles();
    const trial = (
      dir: string,
      isWriting = false,
      isComparingLanes = false,
      isComparingArrangement = false,
      isResuming = false,
    ) =>
      generate(
        dir,
        ['songB'],
        isWriting,
        isComparingLanes,
        isComparingArrangement,
        isResuming,
        true,
      );
    const original = await generate('base', ['songB']);
    const a = await trial('perform');
    const b = await trial('again');
    const path = 'songB/performance-comparison.json';
    const report = await readFile(new URL(path, a.reportsDir), 'utf8');
    expect(parseJson(report)).toMatchObject({
      version: 'rhythm-14-preview.1',
      baselineVersion: 'rhythm-13-preview.1',
      audioToVideoOffsetMs: AUDIO_TO_VIDEO_OFFSET_MS,
      charts: ['hard', 'expert'].map((difficulty) => ({
        difficulty,
        before: {
          laneCount: 4,
          offsetMs: SONG_B_CHART_OFFSET_MS,
        },
        after: {
          laneCount: 4,
          offsetMs: SONG_B_CHART_OFFSET_MS,
        },
        accents: [],
      })),
    });
    expect(await readFile(new URL(path, b.reportsDir), 'utf8')).toBe(report);
    await expect(readFile(new URL(path, original.reportsDir))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    for (const file of ['lane-comparison.json', 'arrangement-comparison.json']) {
      await expect(readFile(new URL('songB/' + file, a.reportsDir))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    }
    for (const count of LANE_COUNTS)
      for (const difficulty of DIFFICULTIES) {
        const file = 'candidates/songB/charts/' + String(count) + 'k-' + difficulty + '.json';
        expect(await readFile(new URL(file, a.reportsDir))).toEqual(
          await readFile(new URL(file, original.reportsDir)),
        );
      }
    await expect(trial('perform')).rejects.toThrow('empty output');
    await expect(trial('both', false, true)).rejects.toThrow('one preview');
    await expect(trial('overlap', false, false, true)).rejects.toThrow('one preview');
    await expect(trial('write', true)).rejects.toThrow('cannot write or resume');
    await expect(trial('resume', false, false, false, true)).rejects.toThrow(
      'cannot write or resume',
    );
    expect(await readSeedFiles()).toEqual(input);
  });

  it('scores and stages all twelve playable modes deterministically without touching seed or default candidates', async () => {
    const seed = await readSeedFiles();
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    const trial = (dir: string, isWrite = false, isResume = false, isOther = false) =>
      generate(dir, ['songB'], isWrite, false, false, isResume, false, isOther, true);
    const a = await trial('all');
    const b = await trial('all-repeat');
    const base = await generate('no-preview', ['songB']);
    const read = (dir: URL, file: string) => readFile(new URL(file, dir), 'utf8');
    const report = 'songB/full-comparison.json';
    const raw = await read(a.reportsDir, report);
    expect(raw).toBe(await read(b.reportsDir, report));
    await expect(read(base.reportsDir, report)).rejects.toMatchObject({ code: 'ENOENT' });
    const data = parseJson(raw);
    if (!isRecord(data) || !isRecord(data['levels']) || !Array.isArray(data['charts']))
      throw new Error('Missing full preview');
    expect(data).toMatchObject({
      version: 'rhythm-16-preview.1',
      audioToVideoOffsetMs: AUDIO_TO_VIDEO_OFFSET_MS,
    });
    const previews: readonly unknown[] = data['charts'];
    expect(previews).toHaveLength(12);
    const song = {
      id: 'songB',
      gameStartMs: 0,
      gameEndMs: 30000,
    };
    const changed = new Set<number>();
    for (const count of LANE_COUNTS) {
      const levels = data['levels'][String(count)];
      if (!isRecord(levels)) throw new Error('Missing levels');
      let previous = 0;
      for (const difficulty of DIFFICULTIES) {
        const entry = previews.find(
          (c) => isRecord(c) && c['difficulty'] === difficulty && c['laneCount'] === count,
        );
        if (!isRecord(entry)) throw new Error('Missing chart');
        const level = levels[difficulty];
        if (typeof level !== 'number') throw new Error('Missing level');
        expect(level - previous).toBeGreaterThanOrEqual(0.5);
        previous = level;
        const rel = '/songB/charts/' + String(count) + 'k-' + difficulty + '.json';
        const playable = await read(a.reportsDir, 'full-charts' + rel);
        expect(playable).toBe(await read(b.reportsDir, 'full-charts' + rel));
        expect(parseJson(playable)).toEqual(entry['after']);
        expect(await read(a.reportsDir, 'candidates' + rel)).toBe(
          await read(base.reportsDir, 'candidates' + rel),
        );
        const before = parseChart(entry['before'], song, difficulty, count);
        const after = parseChart(entry['after'], song, difficulty, count);
        expect(after.offsetMs).toBe(SONG_B_CHART_OFFSET_MS);
        const times = new Set(after.notes.map((n) => n.timeMs));
        expect(before.notes.every((n) => times.has(n.timeMs))).toBe(true);
        if (difficulty === 'easy') expect(entry['accents']).toEqual([]);
        if (difficulty === 'normal')
          expect(times.size).toBe(new Set(before.notes.map((n) => n.timeMs)).size);
        if (entry['reason'] === 'accepted') {
          expect(after.notes).not.toEqual(before.notes);
          changed.add(count);
        }
      }
    }
    expect(changed).toEqual(new Set(LANE_COUNTS));
    await expect(trial('all')).rejects.toThrow('empty output');
    await expect(trial('mixed', false, false, true)).rejects.toThrow('one preview');
    await expect(trial('no-write', true)).rejects.toThrow('cannot write or resume');
    await expect(trial('no-resume', false, true)).rejects.toThrow('cannot write or resume');
    expect(await readSeedFiles()).toEqual(seed);
  });

  it('isolates playable sustain charts, including offsets, levels and the preview flags', async () => {
    const original = await readSeedFiles();
    const trial = (
      dir: string,
      isWriting = false,
      isResuming = false,
      isComparingPerformance = false,
    ) =>
      generate(dir, ['songB'], isWriting, false, false, isResuming, isComparingPerformance, true);
    const a = await trial('sustain');
    const b = await trial('sustain-repeat');
    const previous = await generate(
      'performance-base',
      ['songB'],
      false,
      false,
      false,
      false,
      true,
    );
    const read = (dir: URL, file: string) => readFile(new URL(file, dir), 'utf8');
    const report = await read(a.reportsDir, 'songB/sustain-comparison.json');
    expect(report).toBe(await read(b.reportsDir, 'songB/sustain-comparison.json'));
    const charts = await Promise.all(
      ['hard', 'expert'].map(async (difficulty) => {
        const file = 'sustain-charts/songB/charts/4k-' + difficulty + '.json';
        const raw = await read(a.reportsDir, file);
        expect(raw).toBe(await read(b.reportsDir, file));
        return {
          difficulty,
          after: parseJson(raw),
          before: {
            laneCount: 4,
            offsetMs: SONG_B_CHART_OFFSET_MS,
          },
        };
      }),
    );
    expect(parseJson(report)).toMatchObject({
      version: 'rhythm-15-preview.1',
      baselineVersion: 'rhythm-14-preview.1',
      audioToVideoOffsetMs: AUDIO_TO_VIDEO_OFFSET_MS,
      charts,
    });
    const value = parseJson(report);
    const levels = isRecord(value) ? value['levels'] : undefined;
    const four = isRecord(levels) ? levels['4'] : undefined;
    expect(isRecord(four) && four['hard']).toBeTypeOf('number');
    expect(isRecord(four) && four['expert']).toBeTypeOf('number');
    expect(value).toMatchObject({
      charts: ['hard', 'expert'].map((difficulty) => ({
        difficulty,
        reason: 'unavailable',
        moves: [],
      })),
    });
    for (const name of ['lane', 'arrangement', 'performance'])
      await expect(read(a.reportsDir, 'songB/' + name + '-comparison.json')).rejects.toMatchObject({
        code: 'ENOENT',
      });
    await expect(read(previous.reportsDir, 'songB/sustain-comparison.json')).rejects.toMatchObject({
      code: 'ENOENT',
    });
    for (const count of LANE_COUNTS)
      for (const difficulty of DIFFICULTIES) {
        const path = 'candidates/songB/charts/' + String(count) + 'k-' + difficulty + '.json';
        expect(await read(a.reportsDir, path)).toBe(await read(previous.reportsDir, path));
      }
    await expect(trial('sustain')).rejects.toThrow('empty output');
    await expect(trial('mixed', false, false, true)).rejects.toThrow('one preview');
    await expect(trial('no-write', true)).rejects.toThrow('cannot write or resume');
    await expect(trial('no-resume', false, true)).rejects.toThrow('cannot write or resume');
    expect(await readSeedFiles()).toEqual(original);
  });

  it('keeps original attacks and holds, and places two-hand accents only on corroborated layers', async () => {
    const extra = featureOnsets()
      .filter((x) => x.layer === 'kick' && x.timeMs < 9000)
      .map((x) => ({
        ...x,
        layer: 'bass',
      }));
    const spec = featuresJson('songB', AUDIO_TO_VIDEO_OFFSET_MS, extra);
    await writeFile(
      join(rootPath, 'features', 'songB.json'),
      JSON.stringify(
        analysisJson({
          ...spec,
          onsets: spec.onsets.map((x) => ({
            ...x,
            audibilityDb: x.timeMs < 9000 ? 0 : -16,
          })),
        }),
      ),
    );
    await writeEnvelope('songB', Array<number>(3000).fill(1.5));
    const { reportsDir } = await generate(
      'layered',
      ['songB', 'songD', 'songE'],
      false,
      false,
      false,
      false,
      true,
    );
    for (const id of ['songB', 'songD', 'songE']) {
      const data = parseJson(
        await readFile(new URL(id + '/performance-comparison.json', reportsDir), 'utf8'),
      );
      if (!isRecord(data) || !Array.isArray(data['charts'])) throw new Error('Missing preview');
      const charts: readonly unknown[] = data['charts'];
      const applied: unknown[] = [];
      let gestureCount = 0;
      for (const c of charts) {
        if (!isRecord(c)) throw new Error('Missing difficulty');
        const d = c['difficulty'];
        if (Array.isArray(c['gestures'])) gestureCount += c['gestures'].length;
        if (d !== 'hard' && d !== 'expert') throw new Error('Wrong difficulty');
        const song = {
          id,
          gameStartMs: 0,
          gameEndMs: 30000,
        };
        const before = parseChart(c['before'], song, d, 4);
        const after = parseChart(c['after'], song, d, 4);
        const resultTimes = new Set(after.notes.map((n) => n.timeMs));
        expect(before.notes.every((n) => resultTimes.has(n.timeMs))).toBe(true);
        expect(after.notes.filter((n) => n.type === 'hold')).toEqual(
          before.notes.filter((n) => n.type === 'hold'),
        );
        const accents: readonly unknown[] = Array.isArray(c['accents']) ? c['accents'] : [];
        expect(after.notes.length - before.notes.length).toBe(accents.length);
        for (const a of accents) {
          if (!isRecord(a) || a['kind'] !== 'impact') continue;
          const t = a['timeMs'];
          const notes = after.notes.filter((n) => n.timeMs === t);
          expect(notes).toHaveLength(2);
          expect(notes.map((n) => n.lane < 2)).toEqual([true, false]);
          expect(a['layer']).toMatchObject({ corroboratedBy: 'mixAttack' });
          expect(
            extra.some((e) => e.timeMs + AUDIO_TO_VIDEO_OFFSET_MS + SONG_B_CHART_OFFSET_MS === t),
          ).toBe(true);
          applied.push(a);
        }
      }
      if (id === 'songB') {
        expect(applied.length).toBeGreaterThan(0);
        expect(gestureCount).toBeGreaterThan(0);
      } else expect(applied).toHaveLength(0);
    }
  });

  it('keeps the returning hand pattern on matched cues and needs evidence to fill a gap', async () => {
    const probe = async (dir: string, hasSupport: boolean) => {
      const extras = featureOnsets()
        .filter((x) => x.layer === 'kick' && x.timeMs < 9000)
        .map((x): FeatureOnsetJson => ({
          ...x,
          timeMs: x.timeMs + 230,
          layer: 'hat',
          corroboratedBy: hasSupport ? 'mixAttack' : null,
        }));
      const spec = featuresJson('songB', AUDIO_TO_VIDEO_OFFSET_MS, extras);
      await writeEnvelope('songB', Array<number>(3000).fill(1.5));
      await writeFile(
        join(rootPath, 'features', 'songB.json'),
        JSON.stringify(
          analysisJson({
            ...spec,
            onsets: spec.onsets.map((x) => ({
              ...x,
              audibilityDb: x.timeMs < 9000 ? 0 : -16,
            })),
          }),
        ),
      );
      const { reportsDir } = await generate(dir, ['songB'], false, false, false, false, true);
      const data = parseJson(
        await readFile(new URL('songB/performance-comparison.json', reportsDir), 'utf8'),
      );
      if (!isRecord(data) || !Array.isArray(data['charts'])) throw new Error('Missing preview');
      const charts: readonly unknown[] = data['charts'];
      const song = {
        id: 'songB',
        gameStartMs: 0,
        gameEndMs: 30000,
      };
      expect(charts).toHaveLength(2);
      for (const c of charts) {
        if (!isRecord(c)) throw new Error('Missing chart');
        const difficulty = c['difficulty'];
        if (difficulty !== 'hard' && difficulty !== 'expert') throw new Error('Wrong tier');
        const after = parseChart(c['after'], song, difficulty, 4);
        const before = parseChart(c['before'], song, difficulty, 4);
        const times = new Set(before.notes.map((x) => x.timeMs));
        const added = after.notes.filter((x) => !times.has(x.timeMs));
        if (!hasSupport) {
          expect(added).toHaveLength(0);
          expect(c['accents']).toEqual([]);
          continue;
        }
        const first =
          FIRST_BEAT_MS + KICK_LAG_MS + AUDIO_TO_VIDEO_OFFSET_MS + SONG_B_CHART_OFFSET_MS;
        if (difficulty === 'hard') {
          const pickup = first + OPENING_INTERVAL_MS / 2;
          expect(added.map((x) => x.timeMs)).toContain(pickup);
          const list: readonly unknown[] = Array.isArray(c['accents']) ? c['accents'] : [];
          expect(list.find((x) => isRecord(x) && x['timeMs'] === pickup)).toMatchObject({
            kind: 'pickup',
            attack: {
              voice: 'hat',
              corroboratedBy: 'mixAttack',
            },
          });
        } else {
          const figure = (from: number) =>
            after.notes
              .filter((x) => isInRange(x.timeMs, from, from + OPENING_INTERVAL_MS))
              .map((x) => x.lane);
          const original = figure(first);
          const repeat = first + OPENING_INTERVAL_MS * 6;
          expect(original).toHaveLength(3);
          expect(figure(repeat)).toEqual(original);
          expect(c['gestures']).toContainEqual(
            expect.objectContaining({
              kind: 'echo',
              fromMs: first,
              lanes: original,
            }),
          );
        }
      }
    };
    await probe('supported', true);
    await probe('unsupported', false);
  });

  it('writes the same decision tables for the same input', async () => {
    const first = await generate('first');
    const second = await generate('second');

    for (const key of ['songA', 'songB']) {
      for (const difficulty of DIFFICULTIES) {
        const path = `${key}/decisions-${difficulty}.csv`;
        expect(await readFile(new URL(path, second.reportsDir))).toEqual(
          await readFile(new URL(path, first.reportsDir)),
        );
      }
    }
  });

  it('skips songs without analysis JSON, rejects unknown keys and leaves the seed data alone', async () => {
    const seedBefore = await readSeedFiles();

    const { summary } = await generate('reports');

    expect(summary).toEqual({
      generatedSongKeys: ['songA', 'songB', 'songE', 'songD'],
      skippedSongKeys: ['songC'],
      failedSongKeys: [],
      resumedSongKeys: [],
    });
    await expect(generate('unknown', ['songA', 'missingSong'])).rejects.toThrow('missingSong');
    expect(await readSeedFiles()).toEqual(seedBefore);
  });

  it('refuses a dry run whose reports dir overlaps the data dir and keeps the seed files', async () => {
    const seedBefore = await readSeedFiles();

    for (const reportsDir of [
      dataDir,
      pathToFileURL(`${rootPath}/`),
      new URL('reports/', dataDir),
    ]) {
      await expect(
        generateSeedCharts({
          dataDir,
          featuresDir,
          calibrationUrl,
          envelopesDir,
          reportsDir,
          isWriting: false,
          songKeys: ['songA'],
        }),
      ).rejects.toThrow('reports dir');
    }
    expect(await readSeedFiles()).toEqual(seedBefore);
  });

  it('refuses report paths that a link sends into the data dir and keeps the seed files', async () => {
    const seedBefore = await readSeedFiles();

    for (const [name, linkPath, target] of [
      ['linked-candidates', 'candidates', join(rootPath, 'data')],
      ['linked-song', 'songA', join(rootPath, 'data', 'songA')],
      [
        'linked-decisions',
        join('songA', 'decisions-easy.csv'),
        join(rootPath, 'data', 'manifest.json'),
      ],
    ] as const) {
      const reportsPath = join(rootPath, name);
      await mkdir(dirname(join(reportsPath, linkPath)), { recursive: true });
      await symlink(target, join(reportsPath, linkPath));
      await expect(
        generateSeedCharts({
          dataDir,
          featuresDir,
          calibrationUrl,
          envelopesDir,
          reportsDir: pathToFileURL(`${reportsPath}/`),
          isWriting: false,
          songKeys: ['songA'],
        }),
      ).rejects.toThrow('outside the reports dir');
    }
    const linkedFilesPath = join(rootPath, 'linked-files');
    await mkdir(linkedFilesPath);
    await symlink(join(rootPath, 'data', 'manifest.json'), join(linkedFilesPath, 'summary.csv'));
    await generateSeedCharts({
      dataDir,
      featuresDir,
      calibrationUrl,
      envelopesDir,
      reportsDir: pathToFileURL(`${linkedFilesPath}/`),
      isWriting: false,
      songKeys: ['songA'],
    });
    expect(await readSeedFiles()).toEqual(seedBefore);
  });

  it('refuses a reports dir that overlaps an input dir and keeps the input files', async () => {
    const sharedPath = join(rootPath, 'shared');
    const sharedDir = pathToFileURL(`${sharedPath}/`);
    const modelChartPath = join(sharedPath, 'songA', 'v32-4k-expert.json');
    await mkdir(dirname(modelChartPath), { recursive: true });
    await writeFile(modelChartPath, '{"kept":true}');
    const sharedCalibrationPath = join(sharedPath, 'calibration.json');
    await writeFile(sharedCalibrationPath, await readFile(calibrationUrl, 'utf8'));
    const options = {
      dataDir,
      featuresDir,
      calibrationUrl,
      envelopesDir,
      reportsDir: sharedDir,
      isWriting: false,
      songKeys: ['songA'],
    };

    for (const inputs of [
      { modelChartsDir: sharedDir },
      { modelChartsDir: new URL('songA/', sharedDir) },
      { featuresDir: sharedDir },
      { envelopesDir: sharedDir },
    ]) {
      await expect(
        generateSeedCharts({
          ...options,
          ...inputs,
        }),
      ).rejects.toThrow('must not overlap');
    }
    await expect(
      generateSeedCharts({
        ...options,
        calibrationUrl: pathToFileURL(sharedCalibrationPath),
      }),
    ).rejects.toThrow('calibration file');
    expect(await readFile(modelChartPath, 'utf8')).toBe('{"kept":true}');
    expect(await readdir(sharedPath, { recursive: true })).toEqual(
      expect.arrayContaining(['songA', join('songA', 'v32-4k-expert.json'), 'calibration.json']),
    );
    expect(await readdir(sharedPath, { recursive: true })).toHaveLength(3);
  });

  it('refuses a song key that names an entry of the reports dir before writing anything', async () => {
    await writeSeedData([wideSong('candidates', 0)]);
    const reportsPath = join(rootPath, 'reserved-reports');

    await expect(
      generateSeedCharts({
        dataDir,
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir: pathToFileURL(`${reportsPath}/`),
        isWriting: false,
        songKeys: ['candidates'],
      }),
    ).rejects.toThrow('Song keys must not name a reports dir entry: candidates');
    await expect(readdir(reportsPath)).rejects.toThrow('ENOENT');
  });

  it('fails a song whose analysis names another video or misses part of the game range', async () => {
    const featuresPath = join(rootPath, 'features', 'songA.json');
    const goodFeatures = parseJson(await readFile(featuresPath, 'utf8'));
    if (!isRecord(goodFeatures) || !isRecord(goodFeatures['audio'])) {
      throw new Error('Invalid features fixture');
    }
    const cases = [
      [
        'fileName',
        {
          ...goodFeatures,
          audio: {
            ...goodFeatures['audio'],
            fileName: 'vid-other.wav',
          },
        },
      ],
      [
        'rangeMs',
        {
          ...goodFeatures,
          rangeMs: {
            startMs: 5000,
            endMs: 6000,
          },
        },
      ],
    ] as const;
    for (const [field, features] of cases) {
      await writeFile(featuresPath, JSON.stringify(features));

      const { summary } = await generate(`identity-${field}`, ['songA']);

      expect(summary.failedSongKeys).toEqual(['songA']);
      const manifest = parseJson(
        await readFile(join(rootPath, `identity-${field}`, 'manifest.json'), 'utf8'),
      );
      expect(JSON.stringify(manifest)).toContain(field);
    }
  });
});

describe('generateSeedCharts chart files', () => {
  async function writeCharts() {
    await generate('reports', [], true);
    return loadSeedManifest(dataDir);
  }

  function chartOf(
    manifest: Awaited<ReturnType<typeof loadSeedManifest>>,
    key: string,
    laneCount: number,
    difficulty: string,
  ) {
    const song = requireDefined(
      manifest.songs.find((item) => item.key === key),
      'Missing song',
      key,
    );
    return requireDefined(
      song.charts.find((chart) => chart.laneCount === laneCount && chart.difficulty === difficulty),
      'Missing chart',
      `${key} ${laneCount} ${difficulty}`,
    );
  }

  it('writes all twelve charts per song so the seed manifest loads them again', async () => {
    const manifest = await writeCharts();

    for (const key of ['songA', 'songB', 'songD']) {
      for (const laneCount of LANE_COUNTS) {
        for (const difficulty of DIFFICULTIES) {
          const { data, fileUrl } = chartOf(manifest, key, laneCount, difficulty);
          expect(data.notes.length).toBeGreaterThan(0);
          const lines = (await readFile(fileUrl, 'utf8')).split('\n');
          expect(lines.slice(0, 6)).toEqual([
            '{',
            `  "songId": "${key}",`,
            `  "difficulty": "${difficulty}",`,
            `  "laneCount": ${laneCount},`,
            `  "offsetMs": ${data.offsetMs},`,
            '  "notes": [',
          ]);
          expect(lines.slice(-3)).toEqual(['  ]', '}', '']);
          const noteLines = lines.slice(6, -3);
          expect(noteLines).toHaveLength(data.notes.length);
          expect(noteLines.every((line) => NOTE_LINE.test(line))).toBe(true);
          expect(noteLines.at(-1)?.endsWith(',')).toBe(false);
        }
      }
    }
  });

  it('converts note times with the audio offset and the chart offset', async () => {
    const manifest = await writeCharts();
    const beatStartMs = beatAt(HALF_INTERVAL_INDEX);
    const beatEndMs = beatAt(HALF_INTERVAL_INDEX + 1);
    const halfNoteMs = Math.round(
      beatStartMs +
        (beatEndMs - beatStartMs) / 2 +
        KICK_LAG_MS +
        AUDIO_TO_VIDEO_OFFSET_MS +
        SONG_B_CHART_OFFSET_MS,
    );
    const kickNoteMs = Math.round(
      beatAt(4) + KICK_LAG_MS + AUDIO_TO_VIDEO_OFFSET_MS + SONG_B_CHART_OFFSET_MS,
    );

    for (const laneCount of LANE_COUNTS) {
      const normalTimes = chartOf(manifest, 'songB', laneCount, 'normal').data.notes.map(
        (note) => note.timeMs,
      );
      expect(normalTimes).toContain(halfNoteMs);
      expect(normalTimes).toContain(kickNoteMs);
    }
  });

  it('keeps notes inside the song range for every chart offset and cuts a hold at the end', async () => {
    const manifest = await writeCharts();

    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        const { data } = chartOf(manifest, 'songD', laneCount, difficulty);
        expect(data.notes[0]?.timeMs).toBeGreaterThan(EDGE_GAME_START_MS);
      }
    }
    const holdEndsMs = chartOf(manifest, 'songD', 4, 'hard').data.notes.flatMap((note) =>
      note.type === 'hold' ? [note.endTimeMs] : [],
    );
    expect(holdEndsMs).toEqual([EDGE_GAME_END_MS]);
  });

  it('takes every note from an analysed onset, shares note times across lane counts and keeps lower core hits', async () => {
    const manifest = await writeCharts();

    for (const [key, audioToVideoOffsetMs] of [
      ['songA', 0],
      ['songB', AUDIO_TO_VIDEO_OFFSET_MS],
    ] as const) {
      const onsetVideoTimesMs = featureOnsets().map((onset) => onset.timeMs + audioToVideoOffsetMs);
      const gridBeatTimesMs = new Set(
        beatTimesMs()
          .filter(
            (_, index) => index <= UNSTABLE_BEAT_SPAN.first || index >= UNSTABLE_BEAT_SPAN.last,
          )
          .map((timeMs) => timeMs + KICK_LAG_MS + audioToVideoOffsetMs),
      );
      const timesByDifficulty = new Map<string, Set<number>>();
      for (const difficulty of DIFFICULTIES) {
        const timesByLaneCount = LANE_COUNTS.map((laneCount) => {
          const { data } = chartOf(manifest, key, laneCount, difficulty);
          data.notes.forEach((note) =>
            expect(
              onsetVideoTimesMs.some(
                (onsetMs) => getDistance(note.timeMs - data.offsetMs, onsetMs) <= SNAP_TOLERANCE_MS,
              ),
            ).toBe(true),
          );
          return [...new Set(data.notes.map((note) => note.timeMs - data.offsetMs))];
        });
        const [fourKeyTimes] = timesByLaneCount;
        timesByLaneCount.forEach((times) => expect(times).toEqual(fourKeyTimes));
        const times = new Set(fourKeyTimes);
        const lowerTimes = timesByDifficulty.get(
          DIFFICULTIES[DIFFICULTIES.indexOf(difficulty) - 1] ?? '',
        );
        if (lowerTimes !== undefined) {
          const lowerCoreTimes = [...lowerTimes].filter((timeMs) => gridBeatTimesMs.has(timeMs));
          expect(lowerCoreTimes.length).toBeGreaterThan(0);
          expect(lowerCoreTimes.every((timeMs) => times.has(timeMs))).toBe(true);
        }
        timesByDifficulty.set(difficulty, times);
      }
    }
  });

  it('writes the same chart files for the same input', async () => {
    await writeCharts();
    const first = await readSeedFiles();

    await writeCharts();

    expect(await readSeedFiles()).toEqual(first);
  });
});

describe('generateSeedCharts reports and levels', () => {
  async function readManifestSongs(): Promise<Record<string, unknown>[]> {
    const manifest = parseJson(await readFile(join(rootPath, 'data', 'manifest.json'), 'utf8'));
    const songs: unknown = isRecord(manifest) ? manifest['songs'] : undefined;
    const songList: unknown[] = Array.isArray(songs) ? songs : [];
    return songList.filter((song) => isRecord(song));
  }

  it('writes rising chart levels to the manifest and changes nothing else', async () => {
    const before = await readManifestSongs();

    await generate('reports', [], true);

    const after = await readManifestSongs();
    const withoutLevels = (songs: readonly Record<string, unknown>[]) =>
      songs.map((song) => Object.entries(song).filter(([key]) => key !== 'levels'));
    expect(withoutLevels(after)).toEqual(withoutLevels(before));
    const skipped = requireDefined(
      after.find((song) => song['key'] === 'songC'),
      'Missing song',
      'songC',
    );
    expect(skipped['levels']).toEqual(before.find((song) => song['key'] === 'songC')?.['levels']);
    const manifest = await loadSeedManifest(dataDir);
    for (const song of manifest.songs.filter((item) => item.key !== 'songC')) {
      for (const laneCount of LANE_COUNTS) {
        const levels = DIFFICULTIES.map((difficulty) =>
          requireDefined(
            song.charts.find(
              (chart) => chart.laneCount === laneCount && chart.difficulty === difficulty,
            ),
            'Missing chart',
            difficulty,
          ),
        ).map((chart) => chart.level);
        expect(levels.every((level) => CHART_LEVELS.includes(level))).toBe(true);
        for (const [index, level] of levels.entries()) {
          const lower = levels[index - 1];
          if (lower !== undefined) {
            expect(level).toBeGreaterThanOrEqual(Math.min(lower + 0.5, 5));
          }
        }
      }
    }
  });

  it('reports staircase and density jump warnings', async () => {
    const { reportsDir } = await generate('reports', ['songE']);

    const report = parseJson(await readFile(new URL('songE/report.json', reportsDir), 'utf8'));
    const charts: unknown = isRecord(report) ? report['charts'] : undefined;
    const chartList: unknown[] = Array.isArray(charts) ? charts : [];
    const expert = requireDefined(
      chartList
        .filter((chart) => isRecord(chart))
        .find((chart) => chart['laneCount'] === 4 && chart['difficulty'] === 'expert'),
      'Missing chart report',
    );
    const warnings: unknown = expert['warnings'];
    const warningList: unknown[] = Array.isArray(warnings) ? warnings : [];
    const kinds = warningList.map((warning) => (isRecord(warning) ? warning['kind'] : undefined));
    expect(kinds).toContain('staircase');
    expect(kinds).toContain('densityJump');
  });

  it('lists generated charts and skipped songs in the summary', async () => {
    const { reportsDir } = await generate('reports');

    const lines = (await readFile(new URL('summary.csv', reportsDir), 'utf8'))
      .split('\n')
      .filter((line) => line !== '');
    expect(lines[0]).toBe('key,title,laneCount,difficulty,notes,nps,level,warnings,status,reason');
    expect(lines).toContain('songC,Song songC,,,,,,,skipped,no analysis JSON');
    const generatedRows = lines.filter((line) => line.endsWith(',generated,'));
    expect(generatedRows).toHaveLength(4 * LANE_COUNTS.length * DIFFICULTIES.length);
    expect(generatedRows[0]).toMatch(
      /^songA,Song songA,4,easy,\d+,\d+\.\d{2},[\d.]+,\d+,generated,$/,
    );
  });
});

const UNIFORM_BEAT_COUNT = 40;
const THIRD_MS = OPENING_INTERVAL_MS / 3;
const HALF_MS = OPENING_INTERVAL_MS / 2;
const MELODY_PITCHES = [60, 62, 64, 65, 67, 65, 64, 62];
const RUN_PITCHES = [60, 62, 64, 65];
const FAST_SAME_HAND_MS = 180;
const FAST_RUN_NOTES = 32;

describe('generateSeedCharts hard and expert selection and lanes', () => {
  function uniformBeatMs(index: number): number {
    return FIRST_BEAT_MS + index * OPENING_INTERVAL_MS;
  }

  async function writeUniformSong(key: string, onsets: readonly FeatureOnsetJson[]) {
    await writeSeedData([wideSong(key, 0)]);
    await writeFile(
      join(rootPath, 'features', `${key}.json`),
      JSON.stringify(
        analysisJson({
          ...featuresJson(key, 0, []),
          freeBeatSpans: [],
          beats: Array.from({ length: UNIFORM_BEAT_COUNT }, (_, index) => ({
            timeMs: uniformBeatMs(index),
            isDownbeat: index % BEATS_PER_BAR === 0,
          })),
          onsets: onsets.toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer)),
        }),
      ),
    );
  }

  function onset(layer: string, timeMs: number, strength: number, pitchMidi: number | null = null) {
    return {
      layer,
      timeMs,
      strength,
      pitchMidi,
      sustainMs: 0,
    };
  }

  function accented(item: FeatureOnsetJson): FeatureOnsetJson {
    return {
      ...item,
      isAccent: true,
    };
  }

  async function readChart(key: string, laneCount: number, difficulty: string) {
    const manifest = await loadSeedManifest(dataDir);
    const song = requireDefined(
      manifest.songs.find((item) => item.key === key),
      'Missing song',
      key,
    );
    return requireDefined(
      song.charts.find((chart) => chart.laneCount === laneCount && chart.difficulty === difficulty),
      'Missing chart',
      `${key} ${laneCount} ${difficulty}`,
    ).data;
  }

  function rowAt(rows: readonly DecisionRow[], videoMs: number): DecisionRow {
    return requireDefined(
      rows.find((row) => row.videoMs === videoMs.toFixed(1)),
      'Missing row',
      videoMs,
    );
  }

  function melodyPitch(index: number): number {
    return requireDefined(MELODY_PITCHES[index % MELODY_PITCHES.length], 'Missing pitch', index);
  }

  it('overlaps holds of two different sustained sounds on both hands only in expert', async () => {
    const vocalMs = uniformBeatMs(10);
    const melodyMs = uniformBeatMs(12);
    const kicks = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index)
      .filter((index) => index < 8 || index >= 16)
      .map((index) => onset('kick', uniformBeatMs(index), 1));
    await writeUniformSong('songG', [
      ...kicks,
      {
        ...onset('vocal', vocalMs, 1, 60),
        sustainMs: 2000,
      },
      {
        ...onset('melody', melodyMs, 1, 72),
        sustainMs: 2000,
      },
    ]);

    await generate('reports', ['songG'], true);

    for (const laneCount of LANE_COUNTS) {
      const holds = (await readChart('songG', laneCount, 'expert')).notes.flatMap((note) =>
        note.type === 'hold' ? [note] : [],
      );
      expect(holds.map((hold) => hold.timeMs)).toEqual([vocalMs, melodyMs]);
      const [first, second] = holds;
      expect(second?.timeMs).toBeLessThan(first?.endTimeMs ?? 0);
      expect(second?.lane).not.toBe(first?.lane);
    }
    const fourKeyHolds = (await readChart('songG', 4, 'expert')).notes.filter(
      (note) => note.type === 'hold',
    );
    expect(new Set(fourKeyHolds.map((hold) => hold.lane < 2))).toEqual(new Set([true, false]));
    const hardHolds = (await readChart('songG', 4, 'hard')).notes.filter(
      (note) => note.type === 'hold',
    );
    expect(hardHolds.map((hold) => hold.timeMs)).toEqual([vocalMs]);
  });

  it('keeps 5-key and 6-key notes off the hand that holds a long note', async () => {
    const holdMs = uniformBeatMs(8);
    const repeatedMelody = Array.from({ length: 8 }, (_, index) =>
      onset('melody', holdMs + (index + 2) * THIRD_MS, 1, 64),
    );
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index)
      .filter((index) => index < 8 || index >= 15)
      .map((index) => onset('vocal', uniformBeatMs(index), 1, melodyPitch(index)));
    await writeUniformSong('songJ', [
      ...vocals,
      {
        ...onset('vocal', holdMs, 1, 60),
        sustainMs: 2000,
      },
      ...repeatedMelody,
      onset('melody', uniformBeatMs(13), 1, 67),
    ]);
    for (const difficulty of ['hard', 'expert'] as const) {
      await writeBaselineChart('songJ', 6, difficulty, sameHandRun(repeatedMelody.length + 1));
    }

    await generate('reports', ['songJ'], true);

    for (const laneCount of [5, 6]) {
      const handOf = (lane: number): string => {
        if (lane < Math.floor(laneCount / 2)) {
          return 'left';
        }
        return lane >= Math.ceil(laneCount / 2) ? 'right' : 'center';
      };
      for (const difficulty of ['hard', 'expert']) {
        const { notes } = await readChart('songJ', laneCount, difficulty);
        const holds = notes.flatMap((note) => (note.type === 'hold' ? [note] : []));
        expect(holds.map((hold) => hold.timeMs)).toEqual([holdMs]);
        for (const hold of holds) {
          const sameHandNotes = notes.filter(
            (note) =>
              note.timeMs > hold.timeMs &&
              note.timeMs < hold.endTimeMs &&
              handOf(hold.lane) !== 'center' &&
              handOf(note.lane) === handOf(hold.lane),
          );
          expect(sameHandNotes).toEqual([]);
        }
      }
    }
  });

  it('places 4-key hard and expert chords beyond the two mirrored lane pairs', async () => {
    await writeUniformSong(
      'songH',
      Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => [
        onset('kick', uniformBeatMs(index), 1),
        onset(
          'vocal',
          uniformBeatMs(index),
          1,
          requireDefined(MELODY_PITCHES[index % MELODY_PITCHES.length], 'Missing pitch', index),
        ),
      ])
        .flat()
        .map((item) => accented(item)),
    );

    await generate('reports', ['songH'], true);

    for (const difficulty of ['hard', 'expert']) {
      const { notes } = await readChart('songH', 4, difficulty);
      const lanesByTime = new Map<number, number[]>();
      notes.forEach((note) =>
        lanesByTime.set(note.timeMs, [...(lanesByTime.get(note.timeMs) ?? []), note.lane]),
      );
      const shapes = [...lanesByTime.values()]
        .filter((lanes) => lanes.length === 2)
        .map((lanes) => lanes.toSorted((a, b) => a - b).join('+'));
      expect(shapes.length).toBeGreaterThan(0);
      expect(shapes.some((shape) => shape !== '0+3' && shape !== '1+2')).toBe(true);
    }
  });

  it('keeps the hard and expert chords when only the bar marks split, while normal still counts bars', async () => {
    const onsets = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => [
      onset('kick', uniformBeatMs(index), 1),
      onset(
        'vocal',
        uniformBeatMs(index),
        1,
        requireDefined(MELODY_PITCHES[index % MELODY_PITCHES.length], 'Missing pitch', index),
      ),
    ])
      .flat()
      .map((item) => accented(item))
      .toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer));
    const beatsPerBarByKey = {
      songK: BEATS_PER_BAR,
      songL: BEATS_PER_BAR / 2,
    };
    await writeSeedData(Object.keys(beatsPerBarByKey).map((key) => wideSong(key, 0)));
    for (const [key, beatsPerBar] of Object.entries(beatsPerBarByKey)) {
      await writeFile(
        join(rootPath, 'features', `${key}.json`),
        JSON.stringify(
          analysisJson({
            ...featuresJson(key, 0, []),
            freeBeatSpans: [],
            beats: Array.from({ length: UNIFORM_BEAT_COUNT }, (_, index) => ({
              timeMs: uniformBeatMs(index),
              isDownbeat: index % beatsPerBar === 0,
            })),
            onsets,
          }),
        ),
      );
    }

    await generate('reports', Object.keys(beatsPerBarByKey), true);

    const notesPerTime = async (key: string, laneCount: number, difficulty: string) => {
      const counts = new Map<number, number>();
      (await readChart(key, laneCount, difficulty)).notes.forEach((note) =>
        counts.set(note.timeMs, (counts.get(note.timeMs) ?? 0) + 1),
      );
      return counts;
    };
    const chordTimes = (counts: Map<number, number>) =>
      [...counts].filter(([, count]) => count > 1).map(([timeMs]) => timeMs);
    const normalFourBeatBars = await notesPerTime('songK', 4, 'normal');
    const normalTwoBeatBars = await notesPerTime('songL', 4, 'normal');
    expect([...normalTwoBeatBars.keys()]).toEqual([...normalFourBeatBars.keys()]);
    expect(chordTimes(normalTwoBeatBars).length).toBeGreaterThan(
      chordTimes(normalFourBeatBars).length,
    );
    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of ['hard', 'expert']) {
        const fourBeatBars = await notesPerTime('songK', laneCount, difficulty);
        const twoBeatBars = await notesPerTime('songL', laneCount, difficulty);
        expect([...twoBeatBars.keys()]).toEqual([...fourBeatBars.keys()]);
        expect(chordTimes(fourBeatBars).length).toBeGreaterThan(0);
        expect(chordTimes(twoBeatBars)).toEqual(chordTimes(fourBeatBars));
      }
    }
  });

  it('gives the chord of a four-beat stretch to the clearest overlap, even when a bar mark sits on an earlier hit', async () => {
    const blockFirstBeat = 3 * BEATS_PER_BAR;
    const earlierMs = uniformBeatMs(blockFirstBeat + 1);
    const strongerMs = uniformBeatMs(blockFirstBeat + 2);
    const thirdMs = uniformBeatMs(blockFirstBeat + 3);
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index)
      .filter((index) => index <= blockFirstBeat || index >= blockFirstBeat + BEATS_PER_BAR)
      .map((index) => onset('vocal', uniformBeatMs(index), 1, melodyPitch(index)));
    const onsets = [
      ...vocals,
      accented(onset('kick', earlierMs, 0.85)),
      accented(onset('snare', earlierMs, 0.62)),
      accented(onset('kick', strongerMs, 0.9)),
      accented(onset('vocal', strongerMs, 0.85, 69)),
      accented(onset('kick', thirdMs, 0.8)),
      accented(onset('snare', thirdMs, 0.75)),
    ].toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer));
    const downbeatPhaseByKey = {
      songM: 0,
      songN: 1,
    };
    await writeSeedData(Object.keys(downbeatPhaseByKey).map((key) => wideSong(key, 0)));
    for (const [key, downbeatPhase] of Object.entries(downbeatPhaseByKey)) {
      await writeFile(
        join(rootPath, 'features', `${key}.json`),
        JSON.stringify(
          analysisJson({
            ...featuresJson(key, 0, []),
            freeBeatSpans: [],
            beats: Array.from({ length: UNIFORM_BEAT_COUNT }, (_, index) => ({
              timeMs: uniformBeatMs(index),
              isDownbeat: index % BEATS_PER_BAR === downbeatPhase,
            })),
            onsets,
          }),
        ),
      );
    }

    const { reportsDir } = await generate('reports', Object.keys(downbeatPhaseByKey), true);
    const firstCharts = await readSeedFiles();
    await generate('reports', Object.keys(downbeatPhaseByKey), true);

    expect(await readSeedFiles()).toEqual(firstCharts);
    const songMHardRows = await readDecisionTable(reportsDir, 'songM', 'hard');
    const songNHardRows = await readDecisionTable(reportsDir, 'songN', 'hard');
    expect(rowAt(songMHardRows, earlierMs).position).toBe('박');
    expect(rowAt(songNHardRows, earlierMs).position).toBe('마디첫박');
    expect(Number(rowAt(songNHardRows, earlierMs).score)).toBeGreaterThan(
      Number(rowAt(songNHardRows, strongerMs).score),
    );
    const expectedChordTimes = {
      hard: [strongerMs],
      expert: [strongerMs, thirdMs],
    };
    for (const laneCount of LANE_COUNTS) {
      for (const [difficulty, expectedTimes] of Object.entries(expectedChordTimes)) {
        const noteTimes = async (key: string) =>
          (await readChart(key, laneCount, difficulty)).notes.map((note) => note.timeMs);
        const chordTimes = (times: readonly number[]) => [
          ...new Set(times.filter((timeMs, index) => times.indexOf(timeMs) !== index)),
        ];
        const songMTimes = await noteTimes('songM');
        const songNTimes = await noteTimes('songN');
        expect(new Set(songNTimes)).toEqual(new Set(songMTimes));
        expect(chordTimes(songMTimes)).toEqual(expectedTimes);
        expect(chordTimes(songNTimes)).toEqual(expectedTimes);
      }
    }
  });

  it('spends the chord budget only on chords that can leave a held note', async () => {
    const holdMs = uniformBeatMs(3 * BEATS_PER_BAR);
    const holdEndMs = holdMs + 2.5 * OPENING_INTERVAL_MS;
    const candidates = [
      {
        timeMs: holdMs + OPENING_INTERVAL_MS,
        strength: 1,
      },
      {
        timeMs: holdMs + 2 * OPENING_INTERVAL_MS,
        strength: 0.95,
      },
      {
        timeMs: holdMs + 3 * OPENING_INTERVAL_MS,
        strength: 0.7,
      },
    ];
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) =>
      uniformBeatMs(index),
    )
      .filter((timeMs) => timeMs < holdMs || timeMs >= holdMs + BEATS_PER_BAR * OPENING_INTERVAL_MS)
      .map((timeMs, index) => onset('vocal', timeMs, 1, melodyPitch(index)));
    await writeUniformSong('songO', [
      ...vocals,
      {
        ...onset('vocal', holdMs, 1, 60),
        sustainMs: holdEndMs - holdMs,
      },
      ...candidates.flatMap(({ timeMs, strength }) => [
        accented(onset('kick', timeMs, strength)),
        accented(onset('snare', timeMs, strength)),
      ]),
    ]);

    await generate('reports', ['songO'], true);

    const [firstMs, secondMs, lastMs] = candidates.map(({ timeMs }) => timeMs);
    const expectedCounts = {
      hard: [0, 0, 2],
      expert: [1, 1, 2],
    };
    for (const laneCount of LANE_COUNTS) {
      for (const [difficulty, counts] of Object.entries(expectedCounts)) {
        const { notes } = await readChart('songO', laneCount, difficulty);
        const countAt = (timeMs: number | undefined) =>
          notes.filter((note) => note.timeMs === timeMs).length;
        expect(notes.filter((note) => note.type === 'hold')).toEqual([
          expect.objectContaining({
            timeMs: holdMs,
            endTimeMs: holdEndMs,
          }),
        ]);
        expect([countAt(firstMs), countAt(secondMs), countAt(lastMs)]).toEqual(counts);
      }
    }
  });

  it('keeps the expert overlapping hold of a chord candidate that sits under another hold', async () => {
    const melodyBarMs = uniformBeatMs(2 * BEATS_PER_BAR);
    const melodyMs = uniformBeatMs(3 * BEATS_PER_BAR - 1);
    const vocalMs = melodyMs + OPENING_INTERVAL_MS;
    const melodyEndMs = melodyMs + BEATS_PER_BAR * OPENING_INTERVAL_MS;
    const vocalEndMs = vocalMs + 2 * OPENING_INTERVAL_MS;
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) =>
      uniformBeatMs(index),
    )
      .filter((timeMs) => timeMs < melodyBarMs || timeMs >= melodyEndMs)
      .map((timeMs, index) => onset('vocal', timeMs, 1, melodyPitch(index)));
    await writeUniformSong('songP', [
      ...vocals,
      {
        ...onset('melody', melodyMs, 1, 60),
        sustainMs: melodyEndMs - melodyMs,
      },
      {
        ...onset('vocal', vocalMs, 1, 72),
        sustainMs: vocalEndMs - vocalMs,
      },
      onset('kick', vocalMs, 0.9),
    ]);

    await generate('reports', ['songP'], true);

    for (const laneCount of LANE_COUNTS) {
      const { notes } = await readChart('songP', laneCount, 'expert');
      expect(notes.filter((note) => note.type === 'hold')).toEqual([
        expect.objectContaining({
          timeMs: melodyMs,
          endTimeMs: melodyEndMs,
        }),
        expect.objectContaining({
          timeMs: vocalMs,
          endTimeMs: vocalEndMs,
        }),
      ]);
      expect(notes.filter((note) => note.timeMs === vocalMs)).toHaveLength(1);
    }
  });

  it('lets a stronger hit under a hold take a chord once the hold start itself becomes a chord', async () => {
    const holdMs = uniformBeatMs(3 * BEATS_PER_BAR);
    const holdEndMs = holdMs + 2 * OPENING_INTERVAL_MS;
    const coveredMs = holdMs + OPENING_INTERVAL_MS;
    const freeMs = holdMs + 3 * OPENING_INTERVAL_MS;
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) =>
      uniformBeatMs(index),
    )
      .filter((timeMs) => timeMs < holdMs || timeMs >= holdMs + BEATS_PER_BAR * OPENING_INTERVAL_MS)
      .map((timeMs, index) => onset('vocal', timeMs, 1, melodyPitch(index)));
    await writeUniformSong('songQ', [
      ...vocals,
      {
        ...onset('vocal', holdMs, 1, 72),
        sustainMs: holdEndMs - holdMs,
      },
      accented(onset('kick', holdMs, 0.6)),
      accented(onset('kick', coveredMs, 0.9)),
      accented(onset('snare', coveredMs, 0.9)),
      accented(onset('kick', freeMs, 0.7)),
      accented(onset('snare', freeMs, 0.7)),
    ]);

    await generate('reports', ['songQ'], true);

    const expectedByDifficulty = {
      hard: {
        chordTimes: [freeMs],
        holds: [
          expect.objectContaining({
            timeMs: holdMs,
            endTimeMs: holdEndMs,
          }),
        ],
      },
      expert: {
        chordTimes: [holdMs, coveredMs],
        holds: [],
      },
    };
    for (const laneCount of LANE_COUNTS) {
      for (const [difficulty, expected] of Object.entries(expectedByDifficulty)) {
        const { notes } = await readChart('songQ', laneCount, difficulty);
        const times = notes.map((note) => note.timeMs);
        const chordTimes = [
          ...new Set(times.filter((timeMs, index) => times.indexOf(timeMs) !== index)),
        ];
        expect(chordTimes).toEqual(expected.chordTimes);
        expect(notes.filter((note) => note.type === 'hold')).toEqual(expected.holds);
      }
    }
  });

  it('keeps the hand motif of a returning phrase and gives a different phrase of the same rhythm its own lanes', async () => {
    const melody = [60, 64, 62, 67, 65, 69, 64, 60];
    const phraseBeats = 2 * BEATS_PER_BAR;
    const onsets = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => {
      const step = index % phraseBeats;
      const pitch = requireDefined(melody[step], 'Missing pitch', step);
      const beatMs = uniformBeatMs(index);
      return Math.floor(index / phraseBeats) % 2 === 0
        ? [onset('vocal', beatMs, 1, pitch), onset('vocal', beatMs + HALF_MS, 0.8, pitch + 2)]
        : [onset('kick', beatMs, 1), onset('snare', beatMs + HALF_MS, 0.8)];
    }).flat();
    await writeUniformSong('songR', onsets);

    await generate('reports', ['songR'], true);

    const phraseLanes = (
      notes: readonly { timeMs: number; lane: number }[],
      phraseIndex: number,
      mirrorOf: (lane: number) => number = (lane) => lane,
    ) => {
      const startMs = Math.round(uniformBeatMs(phraseIndex * phraseBeats));
      const endMs = startMs + phraseBeats * OPENING_INTERVAL_MS;
      const lanesByOffset = new Map<number, number[]>();
      for (const note of notes.filter((item) => item.timeMs >= startMs && item.timeMs < endMs)) {
        const offsetMs = note.timeMs - startMs;
        lanesByOffset.set(offsetMs, [...(lanesByOffset.get(offsetMs) ?? []), mirrorOf(note.lane)]);
      }
      return [...lanesByOffset].map(
        ([offsetMs, lanes]) => `${offsetMs}:${lanes.toSorted((a, b) => a - b).join('+')}`,
      );
    };
    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        const { notes } = await readChart('songR', laneCount, difficulty);
        const first = phraseLanes(notes, 0);
        const mirrored = phraseLanes(notes, 0, (lane) => laneCount - 1 - lane);
        const drums = phraseLanes(notes, 1);
        expect(first.length).toBeGreaterThan(1);
        expect([first, mirrored]).toContainEqual(phraseLanes(notes, 2));
        expect(drums.map((slot) => slot.split(':')[0])).toEqual(
          first.map((slot) => slot.split(':')[0]),
        );
        expect([first, mirrored]).not.toContainEqual(drums);
      }
    }
  });

  it('moves the chord to a real accent change', async () => {
    const accentBeat = 4 * BEATS_PER_BAR + 3;
    const onsets = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => [
      onset('kick', uniformBeatMs(index), 0.8),
      onset('vocal', uniformBeatMs(index), 0.8, melodyPitch(index)),
    ]).flat();
    const songs = {
      songT: {
        onsets,
        isMarked: (index: number) => index % BEATS_PER_BAR === 0,
      },
      songW: {
        onsets: [...onsets, accented(onset('snare', uniformBeatMs(accentBeat), 1))],
        isMarked: (index: number) => index % BEATS_PER_BAR === 0,
      },
    };
    await writeSeedData(Object.keys(songs).map((key) => wideSong(key, 0)));
    for (const [key, { onsets: songOnsets, isMarked }] of Object.entries(songs)) {
      await writeFile(
        join(rootPath, 'features', `${key}.json`),
        JSON.stringify(
          analysisJson({
            ...featuresJson(key, 0, []),
            freeBeatSpans: [],
            beats: Array.from({ length: UNIFORM_BEAT_COUNT }, (_, index) => ({
              timeMs: uniformBeatMs(index),
              isDownbeat: isMarked(index),
            })),
            onsets: songOnsets.toSorted(
              (a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer),
            ),
          }),
        ),
      );
    }

    await generate('reports', Object.keys(songs), true);

    const chordTimes = (notes: readonly { timeMs: number }[]) => {
      const times = notes.map((note) => note.timeMs);
      return [...new Set(times.filter((timeMs, index) => times.indexOf(timeMs) !== index))];
    };
    for (const laneCount of LANE_COUNTS) {
      const accented = chordTimes((await readChart('songW', laneCount, 'hard')).notes);
      expect(accented).toContain(Math.round(uniformBeatMs(accentBeat)));
      expect(accented).not.toEqual(chordTimes((await readChart('songT', laneCount, 'hard')).notes));
    }
  });

  function laneSteps(notes: readonly { readonly timeMs: number; readonly lane: number }[]) {
    return notes.slice(1).map((note, index) => note.lane - (notes[index]?.lane ?? note.lane));
  }

  function countFastSameHandSteps(
    notes: readonly { readonly timeMs: number; readonly lane: number }[],
    laneCount: number,
  ): number {
    const countsByTime = new Map<number, number>();
    notes.forEach((note) =>
      countsByTime.set(note.timeMs, (countsByTime.get(note.timeMs) ?? 0) + 1),
    );
    const handOf = (lane: number): string => {
      if (lane < Math.floor(laneCount / 2)) {
        return 'left';
      }
      return lane >= Math.ceil(laneCount / 2) ? 'right' : 'center';
    };
    return notes.filter((note, index) => {
      const previous = notes[index - 1];
      return (
        previous !== undefined &&
        countsByTime.get(note.timeMs) === 1 &&
        countsByTime.get(previous.timeMs) === 1 &&
        previous.lane !== note.lane &&
        handOf(note.lane) !== 'center' &&
        handOf(note.lane) === handOf(previous.lane) &&
        note.timeMs - previous.timeMs < FAST_SAME_HAND_MS
      );
    }).length;
  }

  async function readReplanned(
    reportsDir: URL,
    key: string,
    laneCount: number,
    difficulty: string,
  ) {
    const report = parseJson(await readFile(new URL(`${key}/report.json`, reportsDir), 'utf8'));
    const charts = isRecord(report) && Array.isArray(report['charts']) ? report['charts'] : [];
    const chart: unknown = charts.find(
      (item) =>
        isRecord(item) && item['laneCount'] === laneCount && item['difficulty'] === difficulty,
    );
    return isRecord(chart) ? chart['replanned'] : undefined;
  }

  it('keeps a two-voice trill and moves a rising run with its pitch on 4, 5 and 6 keys', async () => {
    const trill = Array.from({ length: 2 * BEATS_PER_BAR }, (_, index) => [
      onset('kick', uniformBeatMs(index), 1),
      onset('snare', uniformBeatMs(index) + HALF_MS, 0.8),
    ]).flat();
    const runBeat = 2 * BEATS_PER_BAR;
    const run = RUN_PITCHES.map((pitch, index) =>
      onset('vocal', uniformBeatMs(runBeat + index), 1, pitch),
    );
    const kicks = Array.from({ length: UNIFORM_BEAT_COUNT - 1 - 3 * BEATS_PER_BAR }, (_, index) =>
      onset('kick', uniformBeatMs(3 * BEATS_PER_BAR + index), 1),
    );
    await writeUniformSong('songL', [...trill, ...run, ...kicks]);

    await generate('reports', ['songL'], true);

    const trillTimes = trill.map((item) => Math.round(item.timeMs));
    const runTimes = run.map((item) => Math.round(item.timeMs));
    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of ['hard', 'expert']) {
        const { notes } = await readChart('songL', laneCount, difficulty);
        const trillNotes = notes.filter((note) => trillTimes.includes(note.timeMs));
        expect(trillNotes.map((note) => note.timeMs)).toEqual(trillTimes);
        const runNotes = notes.filter((note) => runTimes.includes(note.timeMs));
        expect(runNotes.map((note) => note.timeMs)).toEqual(runTimes);
        expect(laneSteps(runNotes).every((step) => step > 0)).toBe(true);
        if (laneCount !== 6) {
          const trillLanes = trillNotes.map((note) => note.lane);
          expect(
            trillLanes.some(
              (lane, index) =>
                lane !== trillLanes[index + 1] &&
                lane === trillLanes[index + 2] &&
                trillLanes[index + 1] === trillLanes[index + 3],
            ),
          ).toBe(true);
        }
      }
    }
  });

  it('fails the song instead of choosing a baseline chart that breaks the hard limits', async () => {
    await writeUniformSong(
      'songX',
      Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) =>
        onset('hat', uniformBeatMs(index), 1),
      ),
    );
    const clashMs = uniformBeatMs(BEATS_PER_BAR);
    await writeBaselineChart('songX', 4, 'easy', [
      {
        timeMs: clashMs,
        lane: 0,
      },
      {
        timeMs: clashMs + 10,
        lane: 1,
      },
    ]);
    const seedBefore = await readChart('songX', 4, 'easy');

    const { summary } = await generate('reports', ['songX'], true);

    expect(summary.failedSongKeys).toEqual(['songX']);
    expect(await readChart('songX', 4, 'easy')).toEqual(seedBefore);
  });

  it('keeps 6-key expert fast same-hand steps within the baseline chart', async () => {
    const fast = Array.from({ length: FAST_RUN_NOTES }, (_, index) =>
      onset(
        'vocal',
        uniformBeatMs(BEATS_PER_BAR) + (index * OPENING_INTERVAL_MS) / 4,
        1,
        60 + (index % 8),
      ),
    );
    const kicks = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index)
      .filter((index) => index < BEATS_PER_BAR || index >= 3 * BEATS_PER_BAR)
      .map((index) => onset('kick', uniformBeatMs(index), 1));
    const baselineSteps = 2;
    await writeSeedData([wideSong('songF', 0), wideSong('songU', 0), wideSong('songV', 0)]);
    const baselineManifestPath = join(rootPath, 'baseline', 'manifest.json');
    await writeFile(
      baselineManifestPath,
      (await readFile(baselineManifestPath, 'utf8')).replace(
        '"youtubeVideoId":"vid-songV"',
        '"youtubeVideoId":"vid-another-upload"',
      ),
    );
    for (const [key, baselineNotes] of [
      ['songF', baselineSteps + 1],
      ['songU', FAST_RUN_NOTES + 1],
      ['songV', baselineSteps + 1],
    ] as const) {
      await writeFile(
        join(rootPath, 'features', `${key}.json`),
        JSON.stringify(
          analysisJson({
            ...featuresJson(key, 0, []),
            freeBeatSpans: [],
            beats: Array.from({ length: UNIFORM_BEAT_COUNT }, (_, index) => ({
              timeMs: uniformBeatMs(index),
              isDownbeat: index % BEATS_PER_BAR === 0,
            })),
            onsets: [...fast, ...kicks].toSorted((a, b) => a.timeMs - b.timeMs),
          }),
        ),
      );
      await writeBaselineChart(key, 6, 'expert', sameHandRun(baselineNotes));
    }

    const { reportsDir } = await generate('reports', ['songF', 'songU', 'songV'], true);

    const capped = await readChart('songF', 6, 'expert');
    const uncapped = await readChart('songU', 6, 'expert');
    expect(countFastSameHandSteps(capped.notes, 6)).toBeLessThanOrEqual(baselineSteps);
    expect(countFastSameHandSteps(uncapped.notes, 6)).toBeGreaterThan(baselineSteps);
    expect((await readChart('songV', 6, 'expert')).notes).toEqual(uncapped.notes);
    const songVManifest = parseJson(await readFile(new URL('manifest.json', reportsDir), 'utf8'));
    const songVEntry =
      isRecord(songVManifest) && isRecord(songVManifest['songs'])
        ? songVManifest['songs']['songV']
        : undefined;
    const songVCharts = isRecord(songVEntry) ? songVEntry['charts'] : undefined;
    const songVChart: unknown = Array.isArray(songVCharts) ? songVCharts[0] : undefined;
    const songVVariants = isRecord(songVChart) ? songVChart['variants'] : undefined;
    const songVBaseline: unknown = Array.isArray(songVVariants)
      ? songVVariants.find((variant) => isRecord(variant) && variant['name'] === 'baseline')
      : undefined;
    expect(songVBaseline).toEqual({
      name: 'baseline',
      status: 'absent',
      reason: 'baseline is another video',
      metrics: null,
      diagnostic: null,
    });
    expect(capped.notes.map((note) => note.timeMs)).toEqual(
      uncapped.notes.map((note) => note.timeMs),
    );
    expect(await readReplanned(reportsDir, 'songF', 6, 'expert')).toEqual({
      reducedChord: 0,
      shortenedHold: 0,
      tappedHold: 0,
      droppedNote: 0,
    });
  });

  it('replans a hold that blocks the only free hand, counts it and keeps 5-key center notes during expert holds', async () => {
    const holdMs = uniformBeatMs(8);
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index)
      .filter((index) => index < 8 || index >= 15)
      .map((index) => onset('vocal', uniformBeatMs(index), 1, melodyPitch(index)));
    await writeUniformSong('songK', [
      ...vocals,
      {
        ...onset('vocal', holdMs, 1, 60),
        sustainMs: 2000,
      },
      ...Array.from({ length: 8 }, (_, index) =>
        onset('melody', holdMs + (index + 2) * THIRD_MS, 1, 64),
      ),
      onset('melody', uniformBeatMs(13), 1, 67),
    ]);

    const { reportsDir } = await generate('reports', ['songK'], true);

    const handOf = (laneCount: number, lane: number): string => {
      if (lane < Math.floor(laneCount / 2)) {
        return 'left';
      }
      return lane >= Math.ceil(laneCount / 2) ? 'right' : 'center';
    };
    const hardFiveKey = await readChart('songK', 5, 'hard');
    const hardHold = requireDefined(
      hardFiveKey.notes.find((note) => note.type === 'hold'),
      'Missing hard 5-key hold',
    );
    expect(
      hardFiveKey.notes.filter(
        (note) => note.timeMs > hardHold.timeMs && note.timeMs < hardHold.endTimeMs,
      ),
    ).toEqual([]);
    for (const difficulty of ['expert']) {
      const fiveKey = await readChart('songK', 5, difficulty);
      const fiveKeyHold = requireDefined(
        fiveKey.notes.find((note) => note.type === 'hold'),
        'Missing 5-key hold',
      );
      const duringHold = fiveKey.notes.filter(
        (note) => note.timeMs > fiveKeyHold.timeMs && note.timeMs < fiveKeyHold.endTimeMs,
      );
      expect(duringHold.some((note) => handOf(5, note.lane) === 'center')).toBe(true);
      expect(duringHold.some((note) => handOf(5, note.lane) === handOf(5, fiveKeyHold.lane))).toBe(
        false,
      );

      const sixKey = await readChart('songK', 6, difficulty);
      expect(sixKey.notes.map((note) => note.timeMs)).toEqual(
        fiveKey.notes.map((note) => note.timeMs),
      );
      expect(countFastSameHandSteps(sixKey.notes, 6)).toBe(0);
      const sixKeyHolds = sixKey.notes.flatMap((note) => (note.type === 'hold' ? [note] : []));
      expect(
        sixKeyHolds.some((hold) =>
          sixKey.notes.some(
            (note) =>
              note.timeMs > hold.timeMs &&
              note.timeMs < hold.endTimeMs &&
              handOf(6, note.lane) === handOf(6, hold.lane),
          ),
        ),
      ).toBe(false);
      const replanned = await readReplanned(reportsDir, 'songK', 6, difficulty);
      expect(replanned).toMatchObject({
        reducedChord: 0,
        droppedNote: 0,
      });
      expect(
        isRecord(replanned)
          ? Number(replanned['shortenedHold']) + Number(replanned['tappedHold'])
          : 0,
      ).toBeGreaterThan(0);
      expect(await readReplanned(reportsDir, 'songK', 5, difficulty)).toEqual({
        reducedChord: 0,
        shortenedHold: 0,
        tappedHold: 0,
        droppedNote: 0,
      });
    }
  });
});

describe('generateSeedCharts batch runs', () => {
  it('drops resume entries of songs that left the seed manifest', async () => {
    const reportsDir = pathToFileURL(`${join(rootPath, 'pruned-run')}/`);
    const run = (isResuming: boolean) =>
      generateSeedCharts({
        dataDir,
        baselineDir,
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir,
        isWriting: false,
        isResuming,
        songKeys: [],
      });
    await run(false);
    const seedManifestPath = join(rootPath, 'data', 'manifest.json');
    const seedManifest = parseJson(await readFile(seedManifestPath, 'utf8'));
    if (!isRecord(seedManifest) || !Array.isArray(seedManifest['songs'])) {
      throw new Error('Unexpected seed manifest fixture');
    }
    await writeFile(
      seedManifestPath,
      JSON.stringify({
        ...seedManifest,
        songs: seedManifest['songs'].filter((song) => isRecord(song) && song['key'] !== 'songB'),
      }),
    );

    await run(true);

    const songsOf = async (name: string): Promise<string[]> => {
      const value = parseJson(await readFile(new URL(name, reportsDir), 'utf8'));
      return isRecord(value) && isRecord(value['songs']) ? Object.keys(value['songs']) : [];
    };
    expect(await songsOf('manifest.json')).not.toContain('songB');
    expect(await songsOf('manifest.json')).toContain('songA');
  });

  it('keeps reports out of the real seed dir and writes into it only when allowed', async () => {
    const run = (options: {
      readonly reportsName: string;
      readonly realSeedDir: URL;
      readonly isWriting: boolean;
      readonly canWriteRealSeed?: boolean;
    }) =>
      generateSeedCharts({
        dataDir,
        baselineDir,
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir: pathToFileURL(`${join(rootPath, options.reportsName)}/`),
        isWriting: options.isWriting,
        realSeedDir: options.realSeedDir,
        ...(options.canWriteRealSeed === undefined
          ? {}
          : { canWriteRealSeed: options.canWriteRealSeed }),
        songKeys: ['songA'],
      });
    const dataBefore = await readSeedFiles();
    await mkdir(join(rootPath, 'real-seed'));
    const realSeedDir = pathToFileURL(`${join(rootPath, 'real-seed')}/`);

    for (const reportsName of ['real-seed', 'real-seed/reports']) {
      await expect(
        run({
          reportsName,
          realSeedDir,
          isWriting: false,
        }),
      ).rejects.toThrow('real seed');
    }
    expect(await readdir(join(rootPath, 'real-seed'))).toEqual([]);
    await expect(
      run({
        reportsName: 'reports',
        realSeedDir: dataDir,
        isWriting: true,
      }),
    ).rejects.toThrow('real seed');
    expect(await readSeedFiles()).toEqual(dataBefore);

    expect(
      await run({
        reportsName: 'reports',
        realSeedDir: dataDir,
        isWriting: true,
        canWriteRealSeed: true,
      }),
    ).toMatchObject({
      generatedSongKeys: ['songA'],
    });
  });

  it('refuses a write that a linked song dir sends into the real seed and unlinks a shared seed manifest', async () => {
    const realSeedPath = join(rootPath, 'real-seed');
    await mkdir(realSeedPath);
    const write = () =>
      generateSeedCharts({
        dataDir,
        baselineDir,
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir: pathToFileURL(`${join(rootPath, 'reports')}/`),
        isWriting: true,
        realSeedDir: pathToFileURL(`${realSeedPath}/`),
        songKeys: ['songA'],
      });
    const readRealSeed = async (): Promise<Map<string, string>> => {
      const entries = await readdir(realSeedPath, {
        recursive: true,
        withFileTypes: true,
      });
      const files = new Map<string, string>();
      for (const entry of entries.filter((item) => item.isFile())) {
        const path = join(entry.parentPath, entry.name);
        files.set(path, await readFile(path, 'utf8'));
      }
      return files;
    };
    const songADataPath = join(rootPath, 'data', 'songA');
    await rename(songADataPath, join(realSeedPath, 'songA'));
    await symlink(join(realSeedPath, 'songA'), songADataPath);
    const linkedSongBefore = await readRealSeed();

    await expect(write()).rejects.toThrow('real seed');
    expect(await readRealSeed()).toEqual(linkedSongBefore);

    await rm(songADataPath);
    await rename(join(realSeedPath, 'songA'), songADataPath);
    const manifestDataPath = join(rootPath, 'data', 'manifest.json');
    await rename(manifestDataPath, join(realSeedPath, 'manifest.json'));
    await symlink(join(realSeedPath, 'manifest.json'), manifestDataPath);
    const linkedManifestBefore = await readRealSeed();

    expect(await write()).toMatchObject({
      generatedSongKeys: ['songA'],
    });
    expect(await readRealSeed()).toEqual(linkedManifestBefore);
    expect((await lstat(manifestDataPath)).isSymbolicLink()).toBe(false);
  });

  it('writes into the data dir apart from the baseline dir, resumes every written song and refuses a write without a baseline dir', async () => {
    const reportsDir = pathToFileURL(`${join(rootPath, 'baseline-run')}/`);
    const run = (options: { readonly isResuming: boolean; readonly baseline?: URL }) =>
      generateSeedCharts({
        dataDir,
        ...(options.baseline === undefined ? {} : { baselineDir: options.baseline }),
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir,
        isWriting: true,
        isResuming: options.isResuming,
        songKeys: ['songA', 'songB'],
      });
    const baselineBefore = await readSeedFiles('baseline');
    const dataBefore = await readSeedFiles();

    await expect(run({ isResuming: false })).rejects.toThrow('baseline');
    await expect(
      run({
        isResuming: false,
        baseline: dataDir,
      }),
    ).rejects.toThrow('baseline');
    expect(await readSeedFiles()).toEqual(dataBefore);
    await expect(readdir(join(rootPath, 'baseline-run'))).rejects.toThrow();

    expect(
      await run({
        isResuming: false,
        baseline: baselineDir,
      }),
    ).toMatchObject({
      generatedSongKeys: ['songA', 'songB'],
    });
    expect(await readSeedFiles()).not.toEqual(dataBefore);
    expect(
      await run({
        isResuming: true,
        baseline: baselineDir,
      }),
    ).toEqual({
      generatedSongKeys: [],
      skippedSongKeys: [],
      failedSongKeys: [],
      resumedSongKeys: ['songA', 'songB'],
    });
    await generateSeedCharts({
      dataDir,
      baselineDir,
      featuresDir,
      calibrationUrl,
      envelopesDir,
      reportsDir,
      isWriting: true,
      isResuming: true,
      songKeys: ['songA'],
    });
    expect(
      parseJson(await readFile(join(rootPath, 'baseline-run', 'manifest.json'), 'utf8')),
    ).toMatchObject({
      songs: {
        songA: { status: 'generated' },
        songB: { status: 'generated' },
      },
    });
    await symlink(join(rootPath, 'data'), join(rootPath, 'data-link'));
    await expect(
      run({
        isResuming: false,
        baseline: pathToFileURL(`${join(rootPath, 'data-link')}/`),
      }),
    ).rejects.toThrow('baseline');
    expect(await readSeedFiles('baseline')).toEqual(baselineBefore);
  });

  it('refuses a calibration whose density limits decrease toward expert', async () => {
    await writeFile(
      join(rootPath, 'calibration.json'),
      JSON.stringify({
        ...CALIBRATION,
        maxNotesPerSecond: {
          ...MAX_NOTES_PER_SECOND,
          hard: MAX_NOTES_PER_SECOND.normal - 1,
        },
      }),
    );

    await expect(generate('reports', ['songA'])).rejects.toThrow('must not decrease');
  });

  it('keeps the other songs and the failed song charts when one song fails, then resumes only the unfinished songs', async () => {
    const goodFeatures = await readFile(join(rootPath, 'features', 'songB.json'), 'utf8');
    await writeFile(
      join(rootPath, 'features', 'songB.json'),
      JSON.stringify({
        analyzerVersion: 2,
        songKey: 'songB',
        audio: {
          fileName: 'vid-songB.wav',
          sha256: 'sha-songB',
          durationMs: 30000,
        },
        audioToVideoOffsetMs: AUDIO_TO_VIDEO_OFFSET_MS,
        rangeMs: {
          startMs: 0,
          endMs: 30000,
        },
        beats: beatTimesMs().map((timeMs) => ({
          timeMs,
          isDownbeat: false,
        })),
        onsets: featureOnsets(),
      }),
    );
    const songBChart = join(rootPath, 'data', 'songB', 'charts', '4k-hard.json');
    const songBBefore = await readFile(songBChart, 'utf8');
    const reportsDir = pathToFileURL(`${join(rootPath, 'batch')}/`);
    const run = (isResuming: boolean) =>
      generateSeedCharts({
        dataDir,
        baselineDir,
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir,
        isWriting: true,
        isResuming,
        songKeys: [],
      });

    expect(await run(false)).toEqual({
      generatedSongKeys: ['songA', 'songE', 'songD'],
      skippedSongKeys: ['songC'],
      failedSongKeys: ['songB'],
      resumedSongKeys: [],
    });
    expect(await readFile(songBChart, 'utf8')).toBe(songBBefore);
    const summary = await readFile(new URL('summary.csv', reportsDir), 'utf8');
    expect(summary).toMatch(/^songB,Song songB,,,,,,,failed,.*analyzerVersion 2, expected 3/m);
    expect(await run(true)).toEqual({
      generatedSongKeys: [],
      skippedSongKeys: ['songC'],
      failedSongKeys: ['songB'],
      resumedSongKeys: ['songA', 'songE', 'songD'],
    });

    await writeFile(join(rootPath, 'features', 'songB.json'), goodFeatures);
    const dryRunReports = pathToFileURL(`${join(rootPath, 'dry-then-write')}/`);
    const songAChart = join(rootPath, 'data', 'songA', 'charts', '4k-hard.json');
    await writeFile(
      songAChart,
      JSON.stringify({
        songId: 'songA',
        difficulty: 'hard',
        laneCount: 4,
        offsetMs: 0,
        notes: [
          {
            type: 'tap',
            timeMs: 2000,
            lane: 0,
          },
        ],
      }),
    );
    const songABefore = await readFile(songAChart, 'utf8');
    const dryThenWrite = (isWriting: boolean) =>
      generateSeedCharts({
        dataDir,
        ...(isWriting ? { baselineDir } : {}),
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir: dryRunReports,
        isWriting,
        isResuming: true,
        songKeys: ['songA'],
      });
    await dryThenWrite(false);
    expect(await dryThenWrite(true)).toMatchObject({
      generatedSongKeys: ['songA'],
      resumedSongKeys: [],
    });
    expect(await readFile(songAChart, 'utf8')).not.toBe(songABefore);
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songB'],
      skippedSongKeys: ['songC'],
      failedSongKeys: [],
      resumedSongKeys: ['songA', 'songE', 'songD'],
    });
    expect(await readFile(songBChart, 'utf8')).not.toBe(songBBefore);
  });
});

const V3_BEAT_COUNT = 40;
const V3_FIRST_BEAT_MS = 1000.4;

describe('generateSeedCharts analysis v3 input', () => {
  function v3BeatMs(index: number): number {
    return V3_FIRST_BEAT_MS + index * OPENING_INTERVAL_MS;
  }

  function v3Beats(): FeatureSpec['beats'] {
    return Array.from({ length: V3_BEAT_COUNT }, (_, index) => ({
      timeMs: v3BeatMs(index),
      isDownbeat: index % BEATS_PER_BAR === 0,
    }));
  }

  function tap(layer: string, timeMs: number, strength = 1): FeatureOnsetJson {
    return {
      layer,
      timeMs,
      strength,
      pitchMidi: null,
      sustainMs: 0,
    };
  }

  async function writeAnalysis(spec: FeatureSpec): Promise<void> {
    await writeFile(
      join(rootPath, 'features', `${spec.songKey}.json`),
      JSON.stringify(analysisJson(spec)),
    );
  }

  async function readReport(reportsDir: URL, songKey: string): Promise<Record<string, unknown>> {
    const report = parseJson(await readFile(new URL(`${songKey}/report.json`, reportsDir), 'utf8'));
    return isRecord(report) ? report : {};
  }

  it('adds audioToVideoOffsetMs and the chart offset once and records the timeline audit', async () => {
    const audioToVideoOffsetMs = 120;
    const chartOffsetMs = -40;
    await writeSeedData([wideSong('songO', chartOffsetMs)]);
    const kicksMs = Array.from({ length: V3_BEAT_COUNT - 1 }, (_, index) => v3BeatMs(index));
    await writeAnalysis({
      songKey: 'songO',
      audioToVideoOffsetMs,
      beats: v3Beats(),
      onsets: kicksMs.map((timeMs) => tap('kick', timeMs)),
    });

    const { reportsDir } = await generate('reports', ['songO'], true);

    const expectedTimes = new Set(
      kicksMs.map((timeMs) => Math.round(timeMs + audioToVideoOffsetMs + chartOffsetMs)),
    );
    const manifest = await loadSeedManifest(dataDir);
    const song = requireDefined(
      manifest.songs.find((item) => item.key === 'songO'),
      'Missing song',
    );
    for (const { data } of song.charts) {
      expect(data.notes.length).toBeGreaterThan(0);
      expect(data.notes.every((note) => expectedTimes.has(note.timeMs))).toBe(true);
    }
    const report = await readReport(reportsDir, 'songO');
    expect(report['audit']).toMatchObject({
      wavSha256: 'sha-songO',
      audioToVideoOffsetMs,
      transform: 'chart = audio + audioToVideoOffsetMs + chart.offsetMs',
    });
    const audit = report['audit'];
    const chartOffsets: unknown = isRecord(audit) ? audit['chartOffsetsMs'] : undefined;
    expect(chartOffsets).toHaveLength(LANE_COUNTS.length * DIFFICULTIES.length);
    expect(
      (Array.isArray(chartOffsets) ? chartOffsets : []).every(
        (entry) => isRecord(entry) && entry['offsetMs'] === chartOffsetMs,
      ),
    ).toBe(true);
  });

  it('fails a v2 analysis, lists the recorded generator version and resumes only a changed input', async () => {
    await writeSeedData([wideSong('songP', 0), wideSong('songQ', 0), wideSong('songR', 0)]);
    await writeFile(
      join(rootPath, 'features', 'songP.json'),
      JSON.stringify({
        analyzerVersion: 2,
        songKey: 'songP',
        audio: {
          fileName: 'vid-songP.wav',
          sha256: 'sha-songP',
          durationMs: 30000,
        },
        audioToVideoOffsetMs: 0,
        rangeMs: {
          startMs: 0,
          endMs: 30000,
        },
        beats: v3Beats(),
        onsets: [],
      }),
    );
    const kicks = Array.from({ length: V3_BEAT_COUNT - 1 }, (_, index) =>
      tap('kick', v3BeatMs(index)),
    );
    await writeAnalysis({
      songKey: 'songQ',
      audioToVideoOffsetMs: 0,
      beats: v3Beats(),
      onsets: kicks,
      generatorVersion: 'rhythm-2',
    });
    await writeAnalysis({
      songKey: 'songR',
      audioToVideoOffsetMs: 0,
      beats: v3Beats(),
      onsets: kicks,
    });
    const songPChart = join(rootPath, 'data', 'songP', 'charts', '4k-hard.json');
    const songPBefore = await readFile(songPChart, 'utf8');
    const seedChartOf = (songKey: string): string =>
      join(rootPath, 'data', songKey, 'charts', '4k-hard.json');
    const songQSeedBefore = await readFile(seedChartOf('songQ'), 'utf8');
    const reportsDir = pathToFileURL(`${join(rootPath, 'v3-batch')}/`);
    const run = (isResuming: boolean) =>
      generateSeedCharts({
        dataDir,
        baselineDir,
        featuresDir,
        calibrationUrl,
        envelopesDir,
        reportsDir,
        isWriting: true,
        isResuming,
        songKeys: ['songP', 'songQ', 'songR'],
      });

    expect(await run(false)).toEqual({
      generatedSongKeys: ['songQ', 'songR'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: [],
    });
    expect(await readFile(songPChart, 'utf8')).toBe(songPBefore);
    const summary = await readFile(new URL('summary.csv', reportsDir), 'utf8');
    expect(summary).toMatch(/^songP,Song songP,,,,,,,failed,.*analyzerVersion 2, expected 3/m);
    expect((await readReport(reportsDir, 'songQ'))['analysisGeneratorVersion']).toBe('rhythm-2');
    expect((await readReport(reportsDir, 'songR'))['chartgenVersion']).toBe(CHARTGEN_VERSION);

    await writeAnalysis({
      songKey: 'songR',
      audioToVideoOffsetMs: 0,
      beats: v3Beats(),
      onsets: [...kicks, tap('snare', v3BeatMs(5) + OPENING_INTERVAL_MS / 2)],
    });
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songR'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: ['songQ'],
    });

    const stateUrl = new URL('state.json', reportsDir);
    await writeFile(
      stateUrl,
      (await readFile(stateUrl, 'utf8')).replace(
        `"chartgenVersion": "${CHARTGEN_VERSION}"`,
        '"chartgenVersion": "rhythm-10"',
      ),
    );
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songQ', 'songR'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: [],
    });

    const candidateOf = (songKey: string): string =>
      join(rootPath, 'v3-batch', 'candidates', songKey, 'charts', '4k-hard.json');
    const songQCandidate = await readFile(candidateOf('songQ'), 'utf8');
    await writeFile(candidateOf('songQ'), songQCandidate.replace('"notes"', '"notes" '));
    await rename(candidateOf('songR'), `${candidateOf('songR')}.moved`);
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songQ', 'songR'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: [],
    });
    expect(await readFile(candidateOf('songQ'), 'utf8')).toBe(songQCandidate);
    expect(await run(true)).toEqual({
      generatedSongKeys: [],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: ['songQ', 'songR'],
    });

    const baselineManifestPath = join(rootPath, 'baseline', 'manifest.json');
    const baselineManifestText = await readFile(baselineManifestPath, 'utf8');
    const otherVideoText = baselineManifestText.replace(
      '"youtubeVideoId":"vid-songQ"',
      '"youtubeVideoId":"vid-another-upload"',
    );
    expect(otherVideoText).not.toBe(baselineManifestText);
    await writeFile(baselineManifestPath, otherVideoText);
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songQ'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: ['songR'],
    });
    await writeFile(baselineManifestPath, baselineManifestText);
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songQ'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: ['songR'],
    });

    const seedManifestPath = join(rootPath, 'data', 'manifest.json');
    const seedManifestText = await readFile(seedManifestPath, 'utf8');
    const seedManifest = parseJson(seedManifestText);
    if (!isRecord(seedManifest) || !Array.isArray(seedManifest['songs'])) {
      throw new Error('Invalid seed manifest');
    }
    const seedSongs: unknown[] = seedManifest['songs'];
    const withChangedSongRLevel = (song: unknown): unknown => {
      const levels = isRecord(song) ? song['levels'] : undefined;
      const fourKeyLevels = isRecord(levels) ? levels['4'] : undefined;
      if (
        !isRecord(song) ||
        song['key'] !== 'songR' ||
        !isRecord(levels) ||
        !isRecord(fourKeyLevels)
      ) {
        return song;
      }
      return {
        ...song,
        levels: {
          ...levels,
          4: {
            ...fourKeyLevels,
            hard: fourKeyLevels['hard'] === 1 ? 2 : 1,
          },
        },
      };
    };
    await writeFile(seedChartOf('songQ'), songQSeedBefore);
    await writeFile(
      seedManifestPath,
      JSON.stringify({
        ...seedManifest,
        songs: seedSongs.map(withChangedSongRLevel),
      }),
    );
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songQ', 'songR'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: [],
    });
    expect(await readFile(seedChartOf('songQ'), 'utf8')).toBe(songQCandidate);
    expect(await readFile(seedManifestPath, 'utf8')).toBe(seedManifestText);

    const songQReport = join(rootPath, 'v3-batch', 'songQ', 'report.json');
    const leftoverPath = join(rootPath, 'v3-batch', 'songQ', 'decisions-hard-hybrid-4k.csv');
    await writeFile(songQReport, `${await readFile(songQReport, 'utf8')} `);
    await writeFile(leftoverPath, 'from another run\n');
    const unrelatedPath = join(rootPath, 'v3-batch', 'songQ', 'notes.txt');
    await writeFile(unrelatedPath, 'kept\n');
    const reportsManifestPath = join(rootPath, 'v3-batch', 'manifest.json');
    const reportsManifest = parseJson(await readFile(reportsManifestPath, 'utf8'));
    const reportsSongs = isRecord(reportsManifest) ? reportsManifest['songs'] : undefined;
    const songREntry = isRecord(reportsSongs) ? reportsSongs['songR'] : undefined;
    if (!isRecord(reportsManifest) || !isRecord(reportsSongs) || !isRecord(songREntry)) {
      throw new Error('Invalid reports manifest');
    }
    await writeFile(
      reportsManifestPath,
      JSON.stringify({
        ...reportsManifest,
        songs: {
          ...reportsSongs,
          songR: {
            ...songREntry,
            inputHash: 'another-run',
          },
        },
      }),
    );
    expect(await run(true)).toEqual({
      generatedSongKeys: ['songQ', 'songR'],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: [],
    });
    await expect(readFile(leftoverPath, 'utf8')).rejects.toThrow('ENOENT');
    expect(await readFile(unrelatedPath, 'utf8')).toBe('kept\n');
    expect(await run(true)).toEqual({
      generatedSongKeys: [],
      skippedSongKeys: [],
      failedSongKeys: ['songP'],
      resumedSongKeys: ['songQ', 'songR'],
    });
  });

  it('keeps separate attacks apart, joins only simultaneous ones, snaps 1/8 and triplet hits and leaves a free segment ungridded', async () => {
    const sigmaMs = 5;
    const pairBeat = 9;
    const groupBeat = 12;
    const eighthBeat = 16;
    const tripletBeat = 20;
    const freeSpan = {
      first: 28,
      last: V3_BEAT_COUNT - 1,
    };
    const freeHitMs = v3BeatMs(32) + 100;
    const kicks = Array.from({ length: freeSpan.first }, (_, index) =>
      tap('kick', v3BeatMs(index)),
    );
    const eighthMs = OPENING_INTERVAL_MS / 8;
    const tripletMs = OPENING_INTERVAL_MS / 3;
    const pairSnareMs = v3BeatMs(pairBeat) + 20;
    await writeSeedData([wideSong('songG', 0)]);
    await writeAnalysis({
      songKey: 'songG',
      audioToVideoOffsetMs: 0,
      beats: v3Beats(),
      sigmaMs,
      freeBeatSpans: [freeSpan],
      onsets: [
        ...kicks,
        tap('snare', pairSnareMs),
        tap('snare', v3BeatMs(groupBeat)),
        tap('hat', v3BeatMs(eighthBeat) + eighthMs),
        tap('hat', v3BeatMs(eighthBeat) + 3 * eighthMs),
        tap('hat', v3BeatMs(tripletBeat) + tripletMs),
        tap('hat', v3BeatMs(tripletBeat) + 2 * tripletMs),
        tap('kick', freeHitMs),
      ],
    });

    const { reportsDir } = await generate('reports', ['songG']);

    const rows = await readDecisionTable(reportsDir, 'songG', 'expert');
    const rowAtRaw = (rawMs: number) =>
      requireDefined(
        rows.find((row) => row.rawMs === rawMs.toFixed(1)),
        'Missing row',
        rawMs,
      );
    expect(rowAtRaw(v3BeatMs(pairBeat))).toMatchObject({
      sound: '킥(추정)',
      snap: 'beat',
    });
    expect(rowAtRaw(pairSnareMs)).toMatchObject({
      sound: '스네어(추정)',
      videoMs: pairSnareMs.toFixed(1),
      snap: 'raw:spread',
    });
    expect(rows.filter((row) => row.rawMs === v3BeatMs(groupBeat).toFixed(1))).toEqual([
      expect.objectContaining({
        sound: '킥(추정)+스네어(추정)',
        snap: 'downbeat',
      }),
    ]);
    for (const step of [1, 3]) {
      const rawMs = v3BeatMs(eighthBeat) + step * eighthMs;
      expect(rowAtRaw(rawMs)).toMatchObject({
        position: '1/8박',
        snap: 'eighth',
        snapDeltaMs: '0.0',
      });
    }
    [1, 2].forEach((step) =>
      expect(rowAtRaw(v3BeatMs(tripletBeat) + step * tripletMs)).toMatchObject({
        position: '1/3박',
        snap: 'third',
      }),
    );
    expect(rowAtRaw(freeHitMs)).toMatchObject({
      position: '미확정',
      snap: 'raw:free',
      beat: '-',
    });

    const freeRange = {
      startMs: v3BeatMs(freeSpan.first),
      endMs: v3BeatMs(freeSpan.last),
    };
    const report = await readReport(reportsDir, 'songG');
    expect(report['freeRanges']).toEqual([freeRange]);
    const charts: unknown = report['charts'];
    const chartList: unknown[] = Array.isArray(charts) ? charts : [];
    expect(chartList).toHaveLength(LANE_COUNTS.length * DIFFICULTIES.length);
    for (const chart of chartList) {
      const warnings: unknown = isRecord(chart) ? chart['warnings'] : undefined;
      expect(Array.isArray(warnings) ? warnings : []).toContainEqual({
        kind: 'unstableGrid',
        ranges: [freeRange],
      });
    }
  });
});

const SELECTION_BEAT_MS = 500;
const SELECTION_BEAT_COUNT = 41;
const SELECTION_BAR_MS = BEATS_PER_BAR * SELECTION_BEAT_MS;
const GROOVE_STEP_MS = SELECTION_BEAT_MS / 2;
const GROOVE_STEPS = 16;
const LOUD_HIT_LATE_MS = SELECTION_BEAT_MS / 8;
const HOLD_SUSTAIN_MS = 1500;
const SHORT_SYLLABLE_MS = 400;
const WEAK_SUSTAIN_CONFIDENCE = 0.2;
const GROOVE_LEVELS = ['마디첫박', '박', '1/2박'];

describe('generateSeedCharts sequence selection', () => {
  function selectionBeatMs(index: number): number {
    return FIRST_BEAT_MS + index * SELECTION_BEAT_MS;
  }

  function hit(
    layer: string,
    timeMs: number,
    strength: number,
    extra: Partial<FeatureOnsetJson> = {},
  ): FeatureOnsetJson {
    return {
      layer,
      timeMs,
      strength,
      pitchMidi: null,
      sustainMs: 0,
      ...extra,
    };
  }

  async function writeSelectionSong(key: string, onsets: readonly FeatureOnsetJson[]) {
    await writeSeedData([wideSong(key, 0)]);
    await writeFile(
      join(rootPath, 'features', `${key}.json`),
      JSON.stringify(
        analysisJson({
          ...featuresJson(key, 0, []),
          freeBeatSpans: [],
          beats: Array.from({ length: SELECTION_BEAT_COUNT }, (_, index) => ({
            timeMs: selectionBeatMs(index),
            isDownbeat: index % BEATS_PER_BAR === 0,
          })),
          onsets: onsets.toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer)),
        }),
      ),
    );
  }

  async function readChart(key: string, laneCount: number, difficulty: string) {
    const manifest = await loadSeedManifest(dataDir);
    const song = requireDefined(
      manifest.songs.find((item) => item.key === key),
      'Missing song',
      key,
    );
    return requireDefined(
      song.charts.find((chart) => chart.laneCount === laneCount && chart.difficulty === difficulty),
      'Missing chart',
      `${key} ${laneCount} ${difficulty}`,
    ).data;
  }

  function rowAt(rows: readonly DecisionRow[], videoMs: number): DecisionRow {
    return requireDefined(
      rows.find((row) => row.videoMs === videoMs.toFixed(1)),
      'Missing row',
      videoMs,
    );
  }

  async function readBarTable(reportsDir: URL, key: string) {
    const [header = '', ...lines] = (
      await readFile(new URL(`${key}/phrases.csv`, reportsDir), 'utf8')
    )
      .split('\n')
      .filter((line) => line !== '');
    const columns = parseCsvLine(header);
    return lines.map((line) => {
      const fields = parseCsvLine(line);
      return (column: string): string =>
        requireDefined(fields[columns.indexOf(column)], 'Missing column', column);
    });
  }

  it('keeps a groove in whole pattern levels, keeps each voice in its bar, holds on sustain evidence, chords only on accents and never picks an uncorroborated stem onset', async () => {
    const grooveKicks = Array.from({ length: GROOVE_STEPS }, (_, step) =>
      hit('kick', selectionBeatMs(0) + step * GROOVE_STEP_MS, 0.6),
    );
    const loudHit = hit('snare', selectionBeatMs(5) + LOUD_HIT_LATE_MS, 1);
    const vocals = [8, 9, 10, 11].map((index) =>
      hit('vocal', selectionBeatMs(index), 1, { pitchMidi: 60 + index }),
    );
    const melodies = [12, 13, 14, 15].map((index) =>
      hit('melody', selectionBeatMs(index), 1, { pitchMidi: 70 + index }),
    );
    const heldVocal = hit('vocal', selectionBeatMs(16), 1, {
      pitchMidi: 64,
      sustainMs: HOLD_SUSTAIN_MS,
    });
    const weakSustain = hit('vocal', selectionBeatMs(20), 1, {
      pitchMidi: 65,
      sustainMs: HOLD_SUSTAIN_MS,
      sustainConfidence: WEAK_SUSTAIN_CONFIDENCE,
    });
    const accentedMs = selectionBeatMs(24);
    const plainMs = selectionBeatMs(26);
    const uncorroborated = hit('kick', selectionBeatMs(32), 1, { corroboratedBy: null });
    const corroborated = hit('kick', selectionBeatMs(34), 1);
    await writeSelectionSong('songZ', [
      ...grooveKicks,
      loudHit,
      ...vocals,
      ...melodies,
      heldVocal,
      weakSustain,
      hit('kick', accentedMs, 1, { isAccent: true }),
      hit('snare', accentedMs, 1, { isAccent: true }),
      hit('kick', plainMs, 1),
      hit('snare', plainMs, 1),
      uncorroborated,
      corroborated,
    ]);

    const { reportsDir } = await generate('reports', ['songZ'], true);

    let lowerRows: readonly DecisionRow[] | null = null;
    let isCorroboratedChosen = false;
    for (const difficulty of DIFFICULTIES) {
      const rows = await readDecisionTable(reportsDir, 'songZ', difficulty);
      const chosen = chosenTimes(rows);
      expect(rows.every((row) => row.reason !== '')).toBe(true);
      expect(rowAt(rows, uncorroborated.timeMs)).toMatchObject({ decision: '제외' });
      expect(rowAt(rows, uncorroborated.timeMs).reason).toContain('근거 부족');
      expect(rowAt(rows, corroborated.timeMs).reason).not.toContain('근거 부족');
      isCorroboratedChosen ||= chosen.has(corroborated.timeMs.toFixed(1));
      expect(rowAt(rows, loudHit.timeMs).decision).toBe('제외');
      for (const bar of [0, 1]) {
        const kickRows = grooveKicks
          .filter((kick) => Math.floor((kick.timeMs - FIRST_BEAT_MS) / SELECTION_BAR_MS) === bar)
          .map((kick) => rowAt(rows, kick.timeMs));
        for (const [level, position] of GROOVE_LEVELS.entries()) {
          const ofLevel = kickRows.filter((row) => row.position === position);
          const chosenCount = ofLevel.filter((row) => chosen.has(row.videoMs)).length;
          expect([0, ofLevel.length]).toContain(chosenCount);
          if (chosenCount > 0) {
            expect(
              kickRows
                .filter((row) => GROOVE_LEVELS.indexOf(row.position) < level)
                .every((row) => chosen.has(row.videoMs)),
            ).toBe(true);
          }
        }
      }
      [...vocals, ...melodies].forEach((item) =>
        expect(chosen.has(item.timeMs.toFixed(1))).toBe(true),
      );
      if (lowerRows !== null) {
        expectLowerCoreInHigher(lowerRows, rows);
      }
      lowerRows = rows;

      const { notes } = await readChart('songZ', 4, difficulty);
      const times = [...new Set(notes.map((note) => note.timeMs))].toSorted((a, b) => a - b);
      times
        .slice(1)
        .forEach((timeMs, index) =>
          expect(timeMs - (times[index] ?? 0)).toBeGreaterThanOrEqual(MIN_GAP_MS[difficulty] - 1),
        );
      const maxNotesPerBar = Math.max(
        1,
        Math.round(MAX_NOTES_PER_SECOND[difficulty] * msToSec(SELECTION_BAR_MS)),
      );
      for (let bar = 0; bar * BEATS_PER_BAR < SELECTION_BEAT_COUNT; bar += 1) {
        const startMs = selectionBeatMs(bar * BEATS_PER_BAR);
        expect(
          times.filter((timeMs) => timeMs >= startMs && timeMs < startMs + SELECTION_BAR_MS).length,
        ).toBeLessThanOrEqual(maxNotesPerBar);
      }
      expect(notes.filter((note) => note.type === 'hold').map((note) => note.timeMs)).toEqual([
        heldVocal.timeMs,
      ]);
      expect(notes.filter((note) => note.timeMs === weakSustain.timeMs)).toEqual([
        expect.objectContaining({ type: 'tap' }),
      ]);
      const chordTimes = times.filter(
        (timeMs) => notes.filter((note) => note.timeMs === timeMs).length > 1,
      );
      expect(chordTimes).toEqual(difficulty === 'easy' ? [] : [accentedMs]);
    }

    expect(isCorroboratedChosen).toBe(true);
    const bars = await readBarTable(reportsDir, 'songZ');
    const voiceOfBar = (bar: number): string =>
      requireDefined(
        bars.find((column) => column('bar') === String(bar)),
        'Missing bar row',
        bar,
      )('barLead');
    expect(voiceOfBar(3)).toBe('보컬(추정)');
    expect(voiceOfBar(4)).toBe('멜로디(추정)');
  });

  it('generates a song with no gridded segment with and without a tracker beat interval', async () => {
    const allFree = (key: string, trackerBeatIntervalMs: number | null) => {
      const spec = {
        ...featuresJson(key, 0, []),
        beats: Array.from({ length: SELECTION_BEAT_COUNT }, (_, index) => ({
          timeMs: selectionBeatMs(index),
          isDownbeat: index % BEATS_PER_BAR === 0,
        })),
        onsets: Array.from({ length: SELECTION_BEAT_COUNT }, (_, index) =>
          hit('kick', selectionBeatMs(index), 1),
        ),
      };
      const analysis = analysisJson(spec);
      return {
        ...analysis,
        tempoMap: {
          segments: [
            {
              ...tempoSegment('free', spec.beats),
              trackerBeatIntervalMs,
            },
          ],
        },
      };
    };
    await writeSeedData([wideSong('songAllFree', 0), wideSong('songNoTracker', 0)]);
    await writeFile(
      join(rootPath, 'features', 'songAllFree.json'),
      JSON.stringify(allFree('songAllFree', SELECTION_BEAT_MS)),
    );
    await writeFile(
      join(rootPath, 'features', 'songNoTracker.json'),
      JSON.stringify(allFree('songNoTracker', null)),
    );

    const { summary } = await generate('reports', ['songAllFree', 'songNoTracker']);

    expect(summary.generatedSongKeys).toEqual(['songAllFree', 'songNoTracker']);
  });

  it('plays a free tempo stretch at its measured times', async () => {
    const freeHits = [1, 2, 3, 4, 5, 6, 7].map((index) => hit('kick', selectionBeatMs(index), 1));
    await writeSeedData([wideSong('songFree', 0)]);
    await writeFile(
      join(rootPath, 'features', 'songFree.json'),
      JSON.stringify(
        analysisJson({
          ...featuresJson('songFree', 0, []),
          freeBeatSpans: [
            {
              first: 0,
              last: 8,
            },
          ],
          beats: Array.from({ length: SELECTION_BEAT_COUNT }, (_, index) => ({
            timeMs: selectionBeatMs(index),
            isDownbeat: index % BEATS_PER_BAR === 0,
          })),
          onsets: [
            ...freeHits,
            ...Array.from({ length: SELECTION_BEAT_COUNT - 8 }, (_, index) =>
              hit('kick', selectionBeatMs(index + 8), 1),
            ),
          ],
        }),
      ),
    );

    const { reportsDir } = await generate('reports', ['songFree']);

    const easyRows = await readDecisionTable(reportsDir, 'songFree', 'easy');
    freeHits.forEach((freeHit) =>
      expect(rowAt(easyRows, freeHit.timeMs)).toMatchObject({
        position: '미확정',
        decision: '선택',
      }),
    );
  });

  it('leaves the rests of the sung line empty up to normal and answers them with the drums from hard', async () => {
    const barCount = (SELECTION_BEAT_COUNT - 1) / BEATS_PER_BAR;
    const answers = Array.from({ length: barCount }, (_, bar) =>
      hit('snare', selectionBeatMs(bar * BEATS_PER_BAR + 3), 0.5),
    );
    await writeSelectionSong('songAns', [
      ...Array.from({ length: barCount }, (_, bar) => [
        hit('vocal', selectionBeatMs(bar * BEATS_PER_BAR), 1, { pitchMidi: 60 }),
        hit('vocal', selectionBeatMs(bar * BEATS_PER_BAR + 1), 1, { pitchMidi: 62 }),
      ]).flat(),
      ...answers,
    ]);

    const { reportsDir } = await generate('reports', ['songAns']);

    const bars = await readBarTable(reportsDir, 'songAns');
    expect(bars.length).toBeGreaterThan(0);
    bars.forEach((column) => expect(column('lead')).toBe('보컬(추정)'));
    for (const difficulty of DIFFICULTIES) {
      const rows = await readDecisionTable(reportsDir, 'songAns', difficulty);
      const isAnswering = difficulty === 'hard' || difficulty === 'expert';
      answers.forEach((answer) =>
        expect(rowAt(rows, answer.timeMs)).toMatchObject(
          isAnswering
            ? {
                decision: '선택',
                reason: '스네어(추정) 박, 주선율 쉼에 답하는 소리',
              }
            : {
                decision: '제외',
                reason: '이 난이도에서 연주하지 않는 역할',
              },
        ),
      );
    }
  });

  it('keeps the rhythm of a returning chorus and still plays its new fill', async () => {
    const phraseBars = 4;
    const chorusHalves = [0, 1, 3, 4, 6];
    const verseHalves = [0, 2, 4, 6];
    const line = (firstBar: number, halves: readonly number[], pitchMidi: number) =>
      Array.from({ length: phraseBars }, (_, bar) =>
        halves.map((half) =>
          hit(
            'vocal',
            selectionBeatMs((firstBar + bar) * BEATS_PER_BAR) + half * GROOVE_STEP_MS,
            1,
            { pitchMidi: pitchMidi + half },
          ),
        ),
      ).flat();
    const fillMs = selectionBeatMs((2 * phraseBars + 1) * BEATS_PER_BAR - 1) + GROOVE_STEP_MS;
    await writeSelectionSong('songChorus', [
      ...line(0, chorusHalves, 60),
      ...line(phraseBars, verseHalves, 72),
      ...line(2 * phraseBars, chorusHalves, 60).filter(
        (item) => item.timeMs < selectionBeatMs(SELECTION_BEAT_COUNT - 1),
      ),
      hit('vocal', fillMs, 1, { pitchMidi: 67 }),
    ]);

    const { reportsDir } = await generate('reports', ['songChorus'], true);

    for (const difficulty of ['normal', 'hard', 'expert']) {
      const rows = await readDecisionTable(reportsDir, 'songChorus', difficulty);
      const chosen = chosenTimes(rows);
      const halvesOfBar = (bar: number): number[] =>
        Array.from({ length: 2 * BEATS_PER_BAR }, (_, half) => half).filter((half) =>
          chosen.has((selectionBeatMs(bar * BEATS_PER_BAR) + half * GROOVE_STEP_MS).toFixed(1)),
        );
      expect(halvesOfBar(0)).toEqual(chorusHalves);
      expect(halvesOfBar(2 * phraseBars + 1)).toEqual(chorusHalves);
      expect(chosen.has(fillMs.toFixed(1))).toBe(true);
    }
  });

  it('borrows the clear accompaniment attack next to a sung note without a clear onset and plays nothing in silence', async () => {
    const pianoMs = selectionBeatMs(6);
    const breathyMs = pianoMs - 45;
    const lonelyBreathMs = selectionBeatMs(14);
    const unclear = (timeMs: number) =>
      hit('vocal', timeMs, 1, {
        pitchMidi: 64,
        corroboratedBy: null,
      });
    await writeSelectionSong('songBreath', [
      ...[0, 1, 2, 3, 4, 5, 8, 9, 10, 11].map((index) =>
        hit('vocal', selectionBeatMs(index), 1, { pitchMidi: 60 + (index % 4) }),
      ),
      unclear(breathyMs),
      hit('melody', pianoMs, 1, { pitchMidi: 72 }),
      unclear(lonelyBreathMs),
      ...[20, 21, 22, 23].map((index) =>
        hit('vocal', selectionBeatMs(index), 1, { pitchMidi: 60 }),
      ),
    ]);

    const { reportsDir } = await generate('reports', ['songBreath'], true);

    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        const times = (await readChart('songBreath', laneCount, difficulty)).notes.map(
          (note) => note.timeMs,
        );
        expect(times).toContain(pianoMs);
        expect(
          times.filter((timeMs) => timeMs > selectionBeatMs(11) && timeMs < selectionBeatMs(20)),
        ).toEqual([]);
      }
    }
    const normalRows = await readDecisionTable(reportsDir, 'songBreath', 'normal');
    expect(rowAt(normalRows, lonelyBreathMs)).toMatchObject({ decision: '제외' });
  });

  it('holds only while the same sound is sustained and lets go before it starts again', async () => {
    const heldMs = selectionBeatMs(4);
    const againMs = selectionBeatMs(6);
    await writeSelectionSong('songRelease', [
      ...[0, 1, 2, 3, 8, 9, 10, 11].map((index) =>
        hit('vocal', selectionBeatMs(index), 1, { pitchMidi: 60 + (index % 4) }),
      ),
      hit('vocal', heldMs, 1, {
        pitchMidi: 64,
        sustainMs: 2 * HOLD_SUSTAIN_MS,
      }),
      hit('vocal', againMs, 1, { pitchMidi: 64 }),
    ]);

    await generate('reports', ['songRelease'], true);

    for (const difficulty of DIFFICULTIES) {
      const { notes } = await readChart('songRelease', 4, difficulty);
      const holds = notes.flatMap((note) => (note.type === 'hold' ? [note] : []));
      expect(holds.map((hold) => hold.timeMs)).toEqual(difficulty === 'easy' ? [] : [heldMs]);
      expect(holds.every((hold) => hold.endTimeMs < againMs)).toBe(true);
      expect(notes.map((note) => note.timeMs)).toContain(againMs);
    }
  });

  it('taps a sung note that ends within its beat and holds one that fills the beat', async () => {
    const shortMs = selectionBeatMs(4);
    const fullMs = selectionBeatMs(8);
    await writeSelectionSong('songSyllables', [
      ...[0, 1, 2, 3, 5, 6, 7, 9, 10, 11].map((index) =>
        hit('vocal', selectionBeatMs(index), 1, { pitchMidi: 60 + (index % 4) }),
      ),
      hit('vocal', shortMs, 1, {
        pitchMidi: 64,
        sustainMs: SHORT_SYLLABLE_MS,
      }),
      hit('vocal', fullMs, 1, {
        pitchMidi: 64,
        sustainMs: selectionBeatMs(9) - fullMs,
      }),
    ]);

    await generate('reports', ['songSyllables'], true);

    const { notes } = await readChart('songSyllables', 4, 'expert');
    expect(SHORT_SYLLABLE_MS).toBeGreaterThan(CALIBRATION.minHoldMs.expert);
    expect(notes.map((note) => note.timeMs)).toContain(shortMs);
    expect(notes.flatMap((note) => (note.type === 'hold' ? [note.timeMs] : []))).toEqual([fullMs]);
  });

  it('releases a sung hold before the next sung pitch that the mix does not confirm', async () => {
    const heldMs = selectionBeatMs(4);
    const nextPitchMs = selectionBeatMs(6);
    await writeSelectionSong('songLegato', [
      ...[0, 1, 2, 3, 8, 9, 10, 11].map((index) =>
        hit('vocal', selectionBeatMs(index), 1, { pitchMidi: 60 + (index % 4) }),
      ),
      hit('vocal', heldMs, 1, {
        pitchMidi: 64,
        sustainMs: selectionBeatMs(8) - heldMs,
      }),
      hit('vocal', nextPitchMs, 1, {
        pitchMidi: 67,
        corroboratedBy: null,
      }),
    ]);

    await generate('reports', ['songLegato'], true);

    const { notes } = await readChart('songLegato', 4, 'expert');
    const held = notes.find((note) => note.timeMs === heldMs);
    expect(held?.type).toBe('hold');
    expect(held?.type === 'hold' ? held.endTimeMs : null).toBeLessThan(nextPitchMs);
    expect(notes.map((note) => note.timeMs)).not.toContain(nextPitchMs);
  });

  it('taps a long bass note under a sung line', async () => {
    const bassMs = selectionBeatMs(6) + GROOVE_STEP_MS;
    await writeSelectionSong('songBassline', [
      ...Array.from({ length: 16 }, (_, index) =>
        hit('vocal', selectionBeatMs(index), 1, { pitchMidi: 60 + (index % 4) }),
      ),
      hit('bass', bassMs, 1, {
        pitchMidi: 40,
        sustainMs: HOLD_SUSTAIN_MS,
      }),
    ]);

    await generate('reports', ['songBassline'], true);

    const { notes } = await readChart('songBassline', 4, 'expert');
    expect(notes.find((note) => note.timeMs === bassMs)?.type).toBe('tap');
  });
});

const MODEL_BEAT_MS = 500;
const MODEL_BEAT_COUNT = 41;
const MODEL_BAR_BEATS = 4;
const CLOSE_HITS_BEAT = 18;
const RECOVERED_BEAT = 27.5;
const UNSUPPORTED_BEAT = 35.5;
const KICK_BEAT_COUNT = 20;
const SAME_LANE_BEAT = 20;
const SAME_LANE_LATE_MS = 125;
const EVIDENCE_FIRST_BEAT_MS = 1050;
const EVIDENCE_BEAT_MS = 840;
const EVIDENCE_REACH_MS = 60;
const HOLD_END_HIT_MS = 2310;
const INSIDE_HOLD_HIT_MS = 5880;
const EVIDENCE_NOTES = [
  [1050, 1, 2310],
  [1470, 2, 2310],
  [1890, 5, 2310],
  [1890, 0, 2310],
  [2310, 2, 2730],
  [2310, 5, 2730],
  [2310, 0, 3150],
  [2730, 3, 2940],
  [2730, 2, 3570],
  [5460, 2, 6090],
  [5670, 3, 6090],
  [5880, 4, 6510],
  [5880, 3, 6930],
  [6300, 1, 6930],
  [6300, 2, 7350],
].map(([timeMs = 0, lane = 0, endTimeMs = 0]) => ({
  timeMs,
  lane,
  endTimeMs,
}));

describe('generateSeedCharts model variants', () => {
  function modelBeatMs(index: number): number {
    return FIRST_BEAT_MS + index * MODEL_BEAT_MS;
  }

  function hit(layer: string, timeMs: number, pitchMidi: number | null = null): FeatureOnsetJson {
    return {
      layer,
      timeMs,
      strength: 1,
      pitchMidi,
      sustainMs: 0,
    };
  }

  async function writeModelSong(
    key: string,
    onsets: readonly FeatureOnsetJson[],
    mixAttacksMs: readonly number[] = [],
  ): Promise<void> {
    await writeFile(
      join(rootPath, 'features', `${key}.json`),
      JSON.stringify(
        analysisJson({
          ...featuresJson(key, 0, []),
          freeBeatSpans: [],
          beats: Array.from({ length: MODEL_BEAT_COUNT }, (_, index) => ({
            timeMs: modelBeatMs(index),
            isDownbeat: index % MODEL_BAR_BEATS === 0,
          })),
          onsets: onsets.toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer)),
          mixAttacksMs,
        }),
      ),
    );
  }

  async function writeModelChart(
    key: string,
    keyCount: number,
    difficulty: string,
    notes: readonly { timeMs: number; lane: number; endTimeMs?: number }[],
    overrides: Record<string, unknown> = {},
  ): Promise<void> {
    const sha256Of = async (path: string): Promise<string> =>
      createHash('sha256')
        .update(await readFile(path, 'utf8'))
        .digest('hex');
    const analysisSha256 = await sha256Of(join(rootPath, 'features', `${key}.json`));
    const calibrationSha256 = await sha256Of(join(rootPath, 'calibration.json'));
    await mkdir(join(rootPath, 'model-charts', key), { recursive: true });
    await writeFile(
      join(rootPath, 'model-charts', key, `v32-${keyCount}k-${difficulty}.json`),
      JSON.stringify({
        modelChartVersion: 3,
        generatorVersion: 'rhythm-3',
        cacheKey: {},
        songKey: key,
        model: 'v32',
        revision: 'rev-1',
        license: 'MIT',
        files: [
          {
            path: 'model.safetensors',
            sha256: 'file-sha',
          },
        ],
        keyCount,
        difficulty,
        starTarget: 2,
        starRequested: 2,
        holdRatioTarget: 0.1,
        seed: 0,
        settingsSha256: 'settings-sha',
        timingOsuSha256: 'timing-sha',
        wavSha256: `sha-${key}`,
        analysisSha256,
        calibrationSha256,
        audioToVideoOffsetMs: 0,
        device: 'mps',
        precision: 'fp32',
        status: 'ok',
        reason: null,
        fallback: null,
        resources: { elapsedMs: 1000 },
        conversion: {
          hitObjects: notes.length,
          outsideRange: 0,
          holds: 0,
          zeroLengthHolds: 0,
          reversedHolds: 0,
        },
        notes: notes.map(({ timeMs, lane, endTimeMs }) => ({
          timeMs,
          lane,
          endTimeMs: endTimeMs ?? null,
        })),
        ...overrides,
      }),
    );
  }

  async function readJson(url: URL): Promise<Record<string, unknown>> {
    const value = parseJson(await readFile(url, 'utf8'));
    return isRecord(value) ? value : {};
  }

  function recordAt(value: unknown, key: string): Record<string, unknown> {
    const item = isRecord(value) ? value[key] : undefined;
    return isRecord(item) ? item : {};
  }

  function chartEntry(
    manifest: Record<string, unknown>,
    songKey: string,
    laneCount: number,
    difficulty: string,
  ): Record<string, unknown> {
    const charts: unknown = recordAt(recordAt(manifest, 'songs'), songKey)['charts'];
    const list: readonly unknown[] = Array.isArray(charts) ? charts : [];
    const entry = list.find(
      (item) =>
        isRecord(item) && item['laneCount'] === laneCount && item['difficulty'] === difficulty,
    );
    return isRecord(entry) ? entry : {};
  }

  function variantOf(entry: Record<string, unknown>, name: string): Record<string, unknown> {
    const variants: unknown = entry['variants'];
    const list: readonly unknown[] = Array.isArray(variants) ? variants : [];
    const variant = list.find((item) => isRecord(item) && item['name'] === name);
    return isRecord(variant) ? variant : {};
  }

  async function readWrittenChart(key: string, laneCount: number, difficulty: string) {
    const manifest = await loadSeedManifest(dataDir);
    const song = requireDefined(
      manifest.songs.find((item) => item.key === key),
      'Missing song',
      key,
    );
    return requireDefined(
      song.charts.find((chart) => chart.laneCount === laneCount && chart.difficulty === difficulty),
      'Missing chart',
      `${key} ${laneCount} ${difficulty}`,
    ).data;
  }

  it('ignores a model hit on a mix attack outside every phrase instead of failing the song', async () => {
    const lateMs = modelBeatMs(MODEL_BEAT_COUNT - 2);
    await writeSeedData([wideSong('songOut', 0)]);
    await writeModelSong(
      'songOut',
      Array.from({ length: MODEL_BAR_BEATS * 2 }, (_, beat) => hit('kick', modelBeatMs(beat))),
      [lateMs],
    );
    await writeModelChart('songOut', 4, 'hard', [
      {
        timeMs: lateMs,
        lane: 0,
      },
    ]);

    const { summary } = await generate('reports', ['songOut'], true);

    expect(summary.generatedSongKeys).toEqual(['songOut']);
    expect(summary.failedSongKeys).toEqual([]);
  });

  async function readModelRows(reportsDir: URL, key: string, name: string) {
    const text = await readFile(new URL(`${key}/decisions-${name}.csv`, reportsDir), 'utf8');
    return text
      .split('\n')
      .slice(1)
      .filter((line) => line !== '')
      .map((line) => parseCsvLine(line));
  }

  function chosenRowTimes(rows: readonly string[][]): string[] {
    return rows.filter((fields) => fields[5] === '선택').map((fields) => fields[0] ?? '');
  }

  it('lets the model decide between close support hits, recovers its hit only on a mix attack and sets a model chart of another WAV aside', async () => {
    const strongMs = modelBeatMs(CLOSE_HITS_BEAT) + MODEL_BEAT_MS / 3;
    const modelMs = modelBeatMs(CLOSE_HITS_BEAT) + MODEL_BEAT_MS / 4;
    const recoveredMs = modelBeatMs(RECOVERED_BEAT);
    const unsupportedMs = modelBeatMs(UNSUPPORTED_BEAT);
    const onsets = [
      ...Array.from({ length: MODEL_BEAT_COUNT - 1 }, (_, index) =>
        hit('vocal', modelBeatMs(index), 60),
      ),
      hit('vocal', strongMs, 62),
      {
        ...hit('vocal', modelMs, 64),
        strength: 0.6,
      },
    ];
    await writeSeedData([wideSong('songHy', 0), wideSong('songWav', 0)]);
    await writeModelSong('songHy', onsets, [recoveredMs]);
    await writeModelChart(
      'songHy',
      4,
      'expert',
      [modelMs, recoveredMs, unsupportedMs].map((timeMs, lane) => ({
        timeMs,
        lane,
      })),
      { generatorVersion: 'rhythm-older' },
    );
    await writeModelSong('songWav', onsets);
    await writeModelChart(
      'songWav',
      4,
      'expert',
      [
        {
          timeMs: modelMs,
          lane: 0,
        },
      ],
      { wavSha256: 'sha-another-recording' },
    );

    const { reportsDir, summary } = await generate('reports', ['songHy', 'songWav'], true);

    expect(summary.generatedSongKeys).toEqual(['songHy', 'songWav']);
    const dspTimes = chosenRowTimes(await readModelRows(reportsDir, 'songHy', 'expert'));
    const hybridTimes = chosenRowTimes(
      await readModelRows(reportsDir, 'songHy', 'expert-hybrid-4k'),
    );
    expect(dspTimes).toContain(strongMs.toFixed(1));
    expect(dspTimes).not.toContain(modelMs.toFixed(1));
    expect(hybridTimes).toContain(modelMs.toFixed(1));
    expect(hybridTimes).not.toContain(strongMs.toFixed(1));
    expect(dspTimes).not.toContain(recoveredMs.toFixed(1));
    expect(hybridTimes).toContain(recoveredMs.toFixed(1));
    expect([...dspTimes, ...hybridTimes]).not.toContain(unsupportedMs.toFixed(1));

    const report = await readJson(new URL('songHy/report.json', reportsDir));
    expect(report['modelCharts']).toEqual([
      {
        model: 'v32',
        keyCount: 4,
        difficulty: 'expert',
        status: 'ok',
        generatorVersion: 'rhythm-older',
      },
    ]);
    const songs = recordAt(await readJson(new URL('manifest.json', reportsDir)), 'songs');
    expect(recordAt(songs, 'songHy')['quarantinedModelCharts']).toEqual([]);
    expect(JSON.stringify(recordAt(songs, 'songWav')['quarantinedModelCharts'])).toMatch(
      /^\[\{"fileName":"v32-4k-expert\.json","reason":"[^"]*wavSha256[^"]*"\}\]$/,
    );
    const wavEntry = chartEntry({ songs }, 'songWav', 4, 'expert');
    expect(wavEntry['chosen']).toBe('dsp');
    expect(variantOf(wavEntry, 'hybrid')['status']).toBe('absent');
  });

  it('keeps the real V32 hits that reuse a lane at a hold end or inside a hold, and adds none where the song has no attack', async () => {
    const onsets = (missingMs: readonly number[]) =>
      [
        ...new Set(EVIDENCE_NOTES.map((note) => note.timeMs)),
        ...Array.from(
          { length: MODEL_BEAT_COUNT - 8 },
          (_, index) => EVIDENCE_FIRST_BEAT_MS + (index + 8) * EVIDENCE_BEAT_MS,
        ),
      ]
        .filter((timeMs) => !missingMs.includes(timeMs))
        .map((timeMs) => hit('vocal', timeMs, 60 + (timeMs % 5)));
    const writeEvidenceSong = async (key: string, missingMs: readonly number[]): Promise<void> => {
      await writeFile(
        join(rootPath, 'features', `${key}.json`),
        JSON.stringify(
          analysisJson({
            ...featuresJson(key, 0, []),
            freeBeatSpans: [],
            beats: Array.from({ length: MODEL_BEAT_COUNT }, (_, index) => ({
              timeMs: EVIDENCE_FIRST_BEAT_MS + index * EVIDENCE_BEAT_MS,
              isDownbeat: index % MODEL_BAR_BEATS === 0,
            })),
            onsets: onsets(missingMs).toSorted((a, b) => a.timeMs - b.timeMs),
          }),
        ),
      );
      for (const difficulty of ['hard', 'expert']) {
        await writeModelChart(key, 6, difficulty, EVIDENCE_NOTES);
      }
    };
    await writeSeedData([wideSong('songHit', 0), wideSong('songNoHit', 0)]);
    await writeEvidenceSong('songHit', []);
    await writeEvidenceSong('songNoHit', [HOLD_END_HIT_MS, INSIDE_HOLD_HIT_MS]);

    const { reportsDir, summary } = await generate('reports', ['songHit', 'songNoHit'], true);

    expect(summary.generatedSongKeys).toEqual(['songHit', 'songNoHit']);
    for (const difficulty of ['hard', 'expert']) {
      for (const name of [`${difficulty}-hybrid-6k`, `${difficulty}-model-6k`]) {
        const kept = chosenRowTimes(await readModelRows(reportsDir, 'songHit', name));
        expect(kept).toContain(HOLD_END_HIT_MS.toFixed(1));
        expect(kept).toContain(INSIDE_HOLD_HIT_MS.toFixed(1));
      }
      const written = (await readWrittenChart('songHit', 6, difficulty)).notes.map(
        (note) => note.timeMs,
      );
      expect(written).toContain(HOLD_END_HIT_MS);
      expect(written).toContain(INSIDE_HOLD_HIT_MS);
      const silent = (await readWrittenChart('songNoHit', 6, difficulty)).notes.map(
        (note) => note.timeMs,
      );
      const inventedMs = silent.filter((timeMs) =>
        [HOLD_END_HIT_MS, INSIDE_HOLD_HIT_MS].some(
          (missingMs) => getDistance(timeMs, missingMs) < EVIDENCE_REACH_MS,
        ),
      );
      expect(inventedMs).toEqual([]);
    }
    const report = await readJson(new URL('songHit/report.json', reportsDir));
    const charts: readonly unknown[] = Array.isArray(report['charts']) ? report['charts'] : [];
    const hard = charts.find(
      (chart) => isRecord(chart) && chart['laneCount'] === 6 && chart['difficulty'] === 'hard',
    );
    expect(recordAt(hard, 'modelTrace')).toMatchObject({
      raw: {
        noteCount: EVIDENCE_NOTES.length,
        holdCount: EVIDENCE_NOTES.length,
        conflicts: {
          duplicateNote: 0,
          insideHold: 1,
          holdEndRepress: 4,
        },
      },
      aligned: {
        unsupportedMs: [],
      },
    });
  });

  it('builds four variants per chart from the same core hits, repairs raw model conflicts and writes a resumable manifest', async () => {
    const onsets = [
      ...Array.from({ length: MODEL_BEAT_COUNT - 1 }, (_, index) =>
        hit(index < KICK_BEAT_COUNT ? 'kick' : 'snare', modelBeatMs(index)),
      ),
      hit('snare', modelBeatMs(SAME_LANE_BEAT) + SAME_LANE_LATE_MS),
    ];
    await writeSeedData([wideSong('songV', 0), wideSong('songBad', 0)]);
    await writeModelSong('songV', onsets);
    await writeFile(
      join(rootPath, 'features', 'songBad.json'),
      JSON.stringify({
        ...analysisJson(featuresJson('songBad', 0, [])),
        analyzerVersion: 2,
      }),
    );
    const beatsMs = Array.from({ length: MODEL_BEAT_COUNT - 1 }, (_, index) => modelBeatMs(index));
    const modelNotes = beatsMs.map((timeMs, index) => ({
      timeMs,
      lane: index % 4,
    }));
    await writeModelChart('songV', 4, 'easy', modelNotes);
    await writeModelChart('songV', 4, 'expert', [
      ...modelNotes,
      {
        timeMs: modelBeatMs(SAME_LANE_BEAT) + SAME_LANE_LATE_MS,
        lane: SAME_LANE_BEAT % 4,
      },
    ]);
    await writeModelChart('songV', 5, 'easy', [], {
      status: 'failed',
      reason: 'every step failed',
      device: null,
      precision: null,
      resources: null,
      conversion: null,
    });

    const first = await generate('reports', ['songV', 'songBad'], true);

    expect(first.summary.generatedSongKeys).toEqual(['songV']);
    expect(first.summary.failedSongKeys).toEqual(['songBad']);
    const manifest = await readJson(new URL('manifest.json', first.reportsDir));
    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        const entry = chartEntry(manifest, 'songV', laneCount, difficulty);
        const hasModel = laneCount === 4 && (difficulty === 'easy' || difficulty === 'expert');
        expect(
          ['baseline', 'dsp', 'hybrid', 'model'].map((name) => variantOf(entry, name)['status']),
        ).toEqual(['valid', 'valid', ...Array<string>(2).fill(hasModel ? 'valid' : 'absent')]);
        expect(entry['chosen']).toBe(hasModel ? 'hybrid' : 'dsp');
        const dsp = variantOf(entry, 'dsp');
        expect(recordAt(dsp, 'metrics')).toMatchObject({
          droppedCoreCount: 0,
          holdCount: 0,
          heldMs: 0,
          bothHandsHeldMs: 0,
          brokenLineRestCount: 0,
        });
        expect(typeof recordAt(dsp, 'diagnostic')['f']).toBe('number');
      }
    }
    const reports = await readJson(new URL('songV/report.json', first.reportsDir));
    const charts: readonly unknown[] = Array.isArray(reports['charts']) ? reports['charts'] : [];
    const expert = charts.find(
      (chart) => isRecord(chart) && chart['laneCount'] === 4 && chart['difficulty'] === 'expert',
    );
    expect(recordAt(expert, 'modelTrace')).toMatchObject({
      raw: {
        conflicts: {
          sameLaneGap: 1,
        },
      },
    });
    const expertTrace = recordAt(expert, 'modelTrace');
    expect(recordAt(expertTrace, 'adopted')['hitCount']).toBeGreaterThan(0);
    expect(recordAt(expertTrace, 'adopted')['hitCount']).toBeLessThanOrEqual(
      Number(recordAt(expertTrace, 'planned')['hitCount']),
    );
    const writtenExpert = await readWrittenChart('songV', 4, 'expert');
    expect(writtenExpert.notes.map((note) => note.timeMs)).toContain(
      modelBeatMs(SAME_LANE_BEAT) + SAME_LANE_LATE_MS,
    );

    const readVariantNotes = async (name: string): Promise<unknown> =>
      (
        await readJson(
          new URL(`songV/variants/${name}/songV/charts/4k-expert.json`, first.reportsDir),
        )
      )['notes'];
    expect(await readVariantNotes('hybrid')).toEqual(writtenExpert.notes);
    expect(await readVariantNotes('dsp')).not.toEqual([]);
    expect(await readVariantNotes('model')).not.toEqual([]);

    const songV = recordAt(recordAt(manifest, 'songs'), 'songV');
    expect(songV).toMatchObject({
      status: 'generated',
      analysis: {
        analyzerVersion: 3,
        wavSha256: 'sha-songV',
      },
    });
    expect(typeof songV['inputHash']).toBe('string');
    expect(typeof songV['calibrationSha256']).toBe('string');
    const easy = chartEntry(manifest, 'songV', 4, 'easy');
    expect(easy['model']).toMatchObject({
      name: 'v32',
      revision: 'rev-1',
      files: [
        {
          path: 'model.safetensors',
          sha256: 'file-sha',
        },
      ],
      status: 'ok',
    });
    expect(recordAt(recordAt(manifest, 'songs'), 'songBad')['status']).toBe('failed');
    expect(recordAt(manifest, 'totals')).toEqual({
      v32: {
        requested: 3,
        succeeded: 2,
        failed: 1,
        fallback: 0,
      },
    });
    const badChart = await readFile(
      join(rootPath, 'data', 'songBad', 'charts', '4k-easy.json'),
      'utf8',
    );
    expect(JSON.parse(badChart)).toMatchObject({
      notes: [
        {
          timeMs: 2000,
          lane: 0,
        },
      ],
    });

    const resumed = await generateSeedCharts({
      dataDir,
      baselineDir,
      featuresDir,
      calibrationUrl,
      envelopesDir,
      modelChartsDir,
      reportsDir: first.reportsDir,
      isWriting: true,
      isResuming: true,
      songKeys: ['songV', 'songBad'],
    });
    expect(resumed.resumedSongKeys).toEqual(['songV']);
    expect(
      chartEntry(await readJson(new URL('manifest.json', first.reportsDir)), 'songV', 4, 'easy'),
    ).toEqual(easy);

    const rerun = await generate('rerun', ['songV'], true);
    const rerunManifest = await readJson(new URL('manifest.json', rerun.reportsDir));
    const entriesOf = (source: Record<string, unknown>) =>
      LANE_COUNTS.flatMap((laneCount) =>
        DIFFICULTIES.map((difficulty) => chartEntry(source, 'songV', laneCount, difficulty)),
      );
    expect(entriesOf(rerunManifest)).toEqual(entriesOf(manifest));
  });
});
