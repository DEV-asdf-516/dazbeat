import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateSeedCharts } from '../../../../pocketbase/seed/chartgen/generateCharts.js';
import { loadSeedManifest } from '../../../../pocketbase/seed/seedManifest.js';
import { CHART_LEVELS } from '../../../../src/data/songs.js';
import { requireDefined } from '../../../../src/invariant.js';
import { parseJson } from '../../../../src/json.js';
import { getDistance } from '../../../../src/range.js';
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
const SKIPPED_KICK_BEAT_INDICES = [18, 23, 27];
const REPEATED_BAR_FIRST_BEAT_INDICES = [20, 24];
const HALF_INTERVAL_INDEX = 9;
const HALF_VOCAL_LATE_MS = 3;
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
  readonly score: string;
}

let rootPath: string;
let dataDir: URL;
let featuresDir: URL;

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
      layer: 'vocal',
      timeMs: halfMs + KICK_LAG_MS + HALF_VOCAL_LATE_MS,
      strength: 1,
      pitchMidi: 60,
      sustainMs: 100,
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

function featuresJson(
  songKey: string,
  audioToVideoOffsetMs: number,
  extraOnsets: readonly FeatureOnsetJson[],
) {
  return {
    analyzerVersion: 2,
    songKey,
    audio: {
      fileName: `vid-${songKey}.wav`,
      sha256: 'abc',
      durationMs: 30000,
    },
    audioToVideoOffsetMs,
    rangeMs: {
      startMs: -audioToVideoOffsetMs,
      endMs: 30000 - audioToVideoOffsetMs,
    },
    beats: beatTimesMs().map((timeMs, index) => ({
      timeMs,
      isDownbeat: index % BEATS_PER_BAR === 0,
    })),
    onsets: [...featureOnsets(), ...extraOnsets].toSorted(
      (a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer),
    ),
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

async function writeSeedData(songs: readonly SeedSongSpec[]): Promise<void> {
  const dataPath = join(rootPath, 'data');
  await writeFile(
    join(dataPath, 'manifest.json'),
    JSON.stringify({
      version: 2,
      albums: [],
      songs: songs.map((song) => manifestSong(song)),
    }),
  );
  for (const { key, chartOffsetsMs } of songs) {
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
            notes: [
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
    JSON.stringify({
      ...featuresJson(songKey, 0, []),
      beats: timesMs.map((timeMs, index) => ({
        timeMs,
        isDownbeat: index % BEATS_PER_BAR === 0,
      })),
      onsets: [...vocals, ...kicks].toSorted((a, b) => a.timeMs - b.timeMs),
    }),
  );
}

async function writeFeatures(
  songKey: string,
  audioToVideoOffsetMs: number,
  extraOnsets: readonly FeatureOnsetJson[] = [],
): Promise<void> {
  await writeFile(
    join(rootPath, 'features', `${songKey}.json`),
    JSON.stringify(featuresJson(songKey, audioToVideoOffsetMs, extraOnsets)),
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

async function readSeedFiles(): Promise<Map<string, string>> {
  const dataPath = join(rootPath, 'data');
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
  expect(header).toBe('videoMs,bar,beat,position,sound,decision,reason,snapDeltaMs,score');
  return lines.map((line) => {
    const [videoMs, bar, beat, position, sound, decision, reason, snapDeltaMs, score] =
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
      score: score ?? '',
    };
  });
}

function chosenTimes(rows: readonly DecisionRow[]): Set<string> {
  return new Set(
    rows
      .filter((row) => row.decision === '선택' || row.decision === '보류')
      .map((row) => row.videoMs),
  );
}

const REPLACED_REASON = /^아래 난이도 보조 타격, (간격 부족|밀도 상한)으로 (.+)에 밀림$/;
const REASON_TIME = /(\d+\.\d)ms/g;

function expectNormalBeatsInHard(
  normalRows: readonly DecisionRow[],
  hardRows: readonly DecisionRow[],
): void {
  const hardTimes = chosenTimes(hardRows);
  const normalBeatTimes = normalRows
    .filter((row) => row.decision === '선택' && ['마디첫박', '박'].includes(row.position))
    .map((row) => row.videoMs);
  expect(normalBeatTimes.length).toBeGreaterThan(0);
  expect(normalBeatTimes.every((videoMs) => hardTimes.has(videoMs))).toBe(true);
  for (const videoMs of chosenTimes(normalRows)) {
    if (hardTimes.has(videoMs)) {
      continue;
    }
    const hardRow = requireDefined(
      hardRows.find((row) => row.videoMs === videoMs),
      'Missing hard row',
      videoMs,
    );
    const winners = REPLACED_REASON.exec(hardRow.reason)?.[2] ?? '';
    const winnerTimes = [...winners.matchAll(REASON_TIME)].map((match) => match[1]);
    expect(winnerTimes.length).toBeGreaterThan(0);
    expect(winnerTimes.every((winnerMs) => hardTimes.has(winnerMs ?? ''))).toBe(true);
  }
}

async function generate(reportsName: string, songKeys: readonly string[] = [], isWriting = false) {
  const reportsDir = pathToFileURL(`${join(rootPath, reportsName)}/`);
  const summary = await generateSeedCharts({
    dataDir,
    featuresDir,
    reportsDir,
    isWriting,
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
  dataDir = pathToFileURL(`${join(rootPath, 'data')}/`);
  featuresDir = pathToFileURL(`${join(rootPath, 'features')}/`);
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

describe('generateSeedCharts decision tables', () => {
  it('places a half-beat event between the actual neighbouring beats plus the grid offset', async () => {
    const { reportsDir } = await generate('reports');
    const rows = await readDecisionTable(reportsDir, 'songA', 'normal');

    const beatStartMs = beatAt(HALF_INTERVAL_INDEX);
    const beatEndMs = beatAt(HALF_INTERVAL_INDEX + 1);
    const expectedMs = beatStartMs + (beatEndMs - beatStartMs) / 2 + KICK_LAG_MS;
    const fixedIntervalMs = beatStartMs + OPENING_INTERVAL_MS / 2 + KICK_LAG_MS;
    const halfRow = rows.find((row) => row.videoMs === expectedMs.toFixed(1));

    expect(halfRow).toMatchObject({
      position: '1/2박',
      beat: '2+1/2',
      sound: '보컬(추정)',
      decision: '선택',
      snapDeltaMs: (-HALF_VOCAL_LATE_MS).toFixed(1),
    });
    expect(rows.some((row) => row.videoMs === fixedIntervalMs.toFixed(1))).toBe(false);
  });

  it('shifts every event by audioToVideoOffsetMs', async () => {
    const { reportsDir } = await generate('reports');

    for (const difficulty of DIFFICULTIES) {
      const baseRows = await readDecisionTable(reportsDir, 'songA', difficulty);
      const shiftedRows = await readDecisionTable(reportsDir, 'songB', difficulty);
      expect(shiftedRows).toEqual(
        baseRows.map((row) => ({
          ...row,
          videoMs: (Number(row.videoMs) + AUDIO_TO_VIDEO_OFFSET_MS).toFixed(1),
        })),
      );
    }
  });

  it('only lists events that come from analysed onsets', async () => {
    const { reportsDir } = await generate('reports');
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

  it('keeps easy inside normal, the normal beats in hard, the core of hard in expert and limits easy and normal positions', async () => {
    const { reportsDir } = await generate('reports');
    const rowsByDifficulty = await Promise.all(
      DIFFICULTIES.map((difficulty) => readDecisionTable(reportsDir, 'songA', difficulty)),
    );
    const [easyRows = [], normalRows = [], hardRows = [], expertRows = []] = rowsByDifficulty;

    const normalTimes = chosenTimes(normalRows);
    expect([...chosenTimes(easyRows)].every((videoMs) => normalTimes.has(videoMs))).toBe(true);
    expectNormalBeatsInHard(normalRows, hardRows);
    const expertTimes = chosenTimes(expertRows);
    const hardCoreTimes = hardRows
      .filter(
        (row) =>
          row.decision === '선택' &&
          (row.reason === '아래 난이도에서 이어짐' || ['마디첫박', '박'].includes(row.position)),
      )
      .map((row) => row.videoMs);
    expect(hardCoreTimes.length).toBeGreaterThan(0);
    expect(hardCoreTimes.every((videoMs) => expertTimes.has(videoMs))).toBe(true);
    for (const videoMs of chosenTimes(hardRows)) {
      const expertRow = requireDefined(
        expertRows.find((row) => row.videoMs === videoMs),
        'Missing expert row',
        videoMs,
      );
      expect(expertTimes.has(videoMs) || REPLACED_REASON.test(expertRow.reason)).toBe(true);
    }
    const chosenPositions = (rows: readonly DecisionRow[]) =>
      new Set(
        rows
          .filter((row) => row.decision === '선택' || row.decision === '보류')
          .map((row) => row.position),
      );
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
    const { reportsDir } = await generate('reports');
    const unstableKickMs = beatAt(UNSTABLE_KICK_BEAT_INDEX) + KICK_LAG_MS;

    for (const difficulty of DIFFICULTIES) {
      const rows = await readDecisionTable(reportsDir, 'songA', difficulty);
      expect(rows.find((row) => row.videoMs === unstableKickMs.toFixed(1))).toMatchObject({
        beat: '-',
        position: '미확정',
        decision: '보류',
        snapDeltaMs: '0.0',
      });
    }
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
    });
    await expect(generate('unknown', ['songA', 'missingSong'])).rejects.toThrow('missingSong');
    expect(await readSeedFiles()).toEqual(seedBefore);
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

  it('takes every note from an analysed onset and shares note times across lane counts', async () => {
    const manifest = await writeCharts();

    for (const [key, audioToVideoOffsetMs] of [
      ['songA', 0],
      ['songB', AUDIO_TO_VIDEO_OFFSET_MS],
    ] as const) {
      const onsetVideoTimesMs = featureOnsets().map((onset) => onset.timeMs + audioToVideoOffsetMs);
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
          difficulty === 'expert'
            ? 'normal'
            : (DIFFICULTIES[DIFFICULTIES.indexOf(difficulty) - 1] ?? ''),
        );
        if (lowerTimes !== undefined) {
          expect([...lowerTimes].every((timeMs) => times.has(timeMs))).toBe(true);
        }
        timesByDifficulty.set(difficulty, times);
      }
    }
  });

  it('repeats the lane order of a repeated bar', async () => {
    const manifest = await writeCharts();
    const barLanes = (
      notes: readonly { timeMs: number; lane: number }[],
      firstBeatIndex: number,
    ) => {
      const startMs = beatAt(firstBeatIndex) + KICK_LAG_MS;
      const endMs = beatAt(firstBeatIndex + BEATS_PER_BAR) + KICK_LAG_MS;
      return notes
        .filter((note) => note.timeMs >= startMs && note.timeMs < endMs)
        .map((note) => note.lane);
    };

    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        const { notes } = chartOf(manifest, 'songA', laneCount, difficulty).data;
        const [firstBar = [], secondBar = []] = REPEATED_BAR_FIRST_BEAT_INDICES.map((index) =>
          barLanes(notes, index),
        );
        expect(firstBar.length).toBeGreaterThan(1);
        expect(secondBar).toEqual(firstBar);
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
    const { reportsDir } = await generate('reports');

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
    expect(lines[0]).toBe('key,title,laneCount,difficulty,notes,nps,level,warnings,status');
    expect(lines).toContain('songC,Song songC,,,,,,,skipped');
    const generatedRows = lines.filter((line) => line.endsWith(',generated'));
    expect(generatedRows).toHaveLength(4 * LANE_COUNTS.length * DIFFICULTIES.length);
    expect(generatedRows[0]).toMatch(
      /^songA,Song songA,4,easy,\d+,\d+\.\d{2},[\d.]+,\d+,generated$/,
    );
  });
});

const UNIFORM_BEAT_COUNT = 40;
const THIRD_MS = OPENING_INTERVAL_MS / 3;
const HALF_MS = OPENING_INTERVAL_MS / 2;
const QUARTER_MS = OPENING_INTERVAL_MS / 4;
const SIXTH_MS = OPENING_INTERVAL_MS / 6;
const HARD_MIN_GAP_MS = QUARTER_MS;
const HARD_MAX_NOTES_PER_WINDOW = 10;
const DENSITY_WINDOW_MS = 2000;
const OFF_GRID_LATE_MS = 45;
const REPLACED_BEAT_INDEX = 13;
const MELODY_PITCHES = [60, 62, 64, 65, 67, 65, 64, 62];
const SLOW_BEAT_INTERVAL_MS = 7600 / 9;
const SLOW_BEAT_COUNT = 32;
const SIXTEENTH_RUN_FIRST_BEAT = 8;
const SIXTEENTH_RUN_BEATS = 2;
const CLOSE_PAIR_BEAT = 16;

describe('generateSeedCharts hard and expert selection and lanes', () => {
  function uniformBeatMs(index: number): number {
    return FIRST_BEAT_MS + index * OPENING_INTERVAL_MS;
  }

  async function writeUniformSong(key: string, onsets: readonly FeatureOnsetJson[]) {
    await writeSeedData([wideSong(key, 0)]);
    await writeFile(
      join(rootPath, 'features', `${key}.json`),
      JSON.stringify({
        ...featuresJson(key, 0, []),
        beats: Array.from({ length: UNIFORM_BEAT_COUNT }, (_, index) => ({
          timeMs: uniformBeatMs(index),
          isDownbeat: index % BEATS_PER_BAR === 0,
        })),
        onsets: onsets.toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer)),
      }),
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

  it('lets the sound that carries the phrase take the hard slot of a stronger normal off-beat hit, vocal or drum alike', async () => {
    const beatIndices = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index);
    const replacedBeatMs = uniformBeatMs(REPLACED_BEAT_INDEX);
    const phrases = [
      {
        key: 'songV',
        phrase: beatIndices.map((index) =>
          onset('vocal', uniformBeatMs(index), 1, melodyPitch(index)),
        ),
        normalHit: onset('snare', replacedBeatMs + HALF_MS, 1),
        normalLabel: '스네어(추정) 1/2박',
        phraseHit: onset('vocal', replacedBeatMs + THIRD_MS, 1, 69),
        phraseLabel: '보컬(추정) 1/3박',
      },
      {
        key: 'songW',
        phrase: beatIndices.map((index) => onset('kick', uniformBeatMs(index), 1)),
        normalHit: onset('vocal', replacedBeatMs + HALF_MS, 1, 64),
        normalLabel: '보컬(추정) 1/2박',
        phraseHit: onset('snare', replacedBeatMs + THIRD_MS, 1),
        phraseLabel: '스네어(추정) 1/3박',
      },
    ];

    for (const { key, phrase, normalHit, normalLabel, phraseHit, phraseLabel } of phrases) {
      await writeUniformSong(key, [...phrase, normalHit, phraseHit]);
      const { reportsDir } = await generate('reports', [key], true);

      const normalRows = await readDecisionTable(reportsDir, key, 'normal');
      const hardRows = await readDecisionTable(reportsDir, key, 'hard');
      expect(Number(rowAt(normalRows, normalHit.timeMs).score)).toBeGreaterThan(
        Number(rowAt(hardRows, phraseHit.timeMs).score),
      );
      expect(rowAt(normalRows, normalHit.timeMs).decision).toBe('선택');
      expect(rowAt(hardRows, normalHit.timeMs)).toMatchObject({
        decision: '제외',
        reason: `아래 난이도 보조 타격, 간격 부족으로 ${phraseHit.timeMs.toFixed(1)}ms ${phraseLabel}에 밀림`,
      });
      expect(rowAt(hardRows, phraseHit.timeMs)).toMatchObject({
        decision: '선택',
        reason: `${phraseLabel}, ${normalHit.timeMs.toFixed(1)}ms ${normalLabel} 대신`,
      });
      expect(getDistance(phraseHit.timeMs, normalHit.timeMs)).toBeLessThan(HARD_MIN_GAP_MS);
      const hardNoteTimes = new Set(
        (await readChart(key, 4, 'hard')).notes.map((note) => note.timeMs),
      );
      expect(hardNoteTimes.has(Math.round(phraseHit.timeMs))).toBe(true);
      expect(hardNoteTimes.has(Math.round(normalHit.timeMs))).toBe(false);
    }
  });

  it('keeps hits on the beat in hard and expert when a sound of the phrase within the hard gap would outrank them by phrase', async () => {
    const normalBeatMs = uniformBeatMs(REPLACED_BEAT_INDEX);
    const hardBeatMs = uniformBeatMs(REPLACED_BEAT_INDEX + BEATS_PER_BAR);
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) =>
      uniformBeatMs(index),
    )
      .filter((timeMs) => timeMs !== normalBeatMs && timeMs !== hardBeatMs)
      .map((timeMs, index) => onset('vocal', timeMs, 1, melodyPitch(index)));
    await writeUniformSong('songX', [
      ...vocals,
      onset('kick', normalBeatMs, 0.6),
      onset('vocal', normalBeatMs + OFF_GRID_LATE_MS, 1.5, 69),
      onset('kick', hardBeatMs, 0.3),
      onset('vocal', hardBeatMs + OFF_GRID_LATE_MS, 0.5, 69),
    ]);

    const { reportsDir } = await generate('reports', ['songX']);

    const normalRows = await readDecisionTable(reportsDir, 'songX', 'normal');
    const hardRows = await readDecisionTable(reportsDir, 'songX', 'hard');
    const expertRows = await readDecisionTable(reportsDir, 'songX', 'expert');
    expect(rowAt(normalRows, normalBeatMs)).toMatchObject({
      position: '박',
      decision: '선택',
    });
    expect(rowAt(normalRows, hardBeatMs).decision).toBe('제외');
    expect(Number(rowAt(hardRows, normalBeatMs + OFF_GRID_LATE_MS).score)).toBeGreaterThan(
      Number(rowAt(hardRows, normalBeatMs).score),
    );
    expect(rowAt(hardRows, normalBeatMs)).toMatchObject({
      decision: '선택',
      reason: '아래 난이도에서 이어짐',
    });
    expect(rowAt(hardRows, hardBeatMs)).toMatchObject({
      decision: '선택',
      reason: '킥(추정) 박',
    });
    for (const beatMs of [normalBeatMs, hardBeatMs]) {
      expect(getDistance(beatMs + OFF_GRID_LATE_MS, beatMs)).toBeLessThan(HARD_MIN_GAP_MS);
      expect(rowAt(hardRows, beatMs + OFF_GRID_LATE_MS)).toMatchObject({
        position: '격자이탈',
        decision: '제외',
        reason: '간격 부족',
      });
      expect(rowAt(expertRows, beatMs)).toMatchObject({
        decision: '선택',
        reason: '아래 난이도에서 이어짐',
      });
    }
  });

  it('keeps the hard gap and the two-second cap when phrase sounds take normal slots in a dense run', async () => {
    const onsets = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => [
      onset('vocal', uniformBeatMs(index), 1, melodyPitch(index)),
      onset('vocal', uniformBeatMs(index) + THIRD_MS, 1, melodyPitch(index + 1)),
      onset('snare', uniformBeatMs(index) + HALF_MS, 1),
      onset('vocal', uniformBeatMs(index) + 2 * THIRD_MS, 1, melodyPitch(index + 2)),
    ]).flat();
    await writeUniformSong('songY', onsets);

    const { reportsDir } = await generate('reports', ['songY'], true);

    const normalRows = await readDecisionTable(reportsDir, 'songY', 'normal');
    const hardRows = await readDecisionTable(reportsDir, 'songY', 'hard');
    expectNormalBeatsInHard(normalRows, hardRows);
    const crowdings = new Set(
      hardRows.flatMap((row) => {
        const crowding = REPLACED_REASON.exec(row.reason)?.[1];
        return crowding === undefined ? [] : [crowding];
      }),
    );
    expect(crowdings).toEqual(new Set(['간격 부족', '밀도 상한']));
    const noteTimes = [
      ...new Set((await readChart('songY', 4, 'hard')).notes.map((note) => note.timeMs)),
    ].toSorted((a, b) => a - b);
    for (const [index, timeMs] of noteTimes.entries()) {
      const nextMs = noteTimes[index + 1];
      if (nextMs !== undefined) {
        expect(nextMs - timeMs).toBeGreaterThanOrEqual(Math.floor(HARD_MIN_GAP_MS));
      }
      expect(
        noteTimes.filter((otherMs) => otherMs >= timeMs && otherMs < timeMs + DENSITY_WINDOW_MS)
          .length,
      ).toBeLessThanOrEqual(HARD_MAX_NOTES_PER_WINDOW);
    }
  });

  it("lets expert replace a hard off-beat hit with a nearby sound of the bar's lead layer", async () => {
    const vocals = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => [
      onset('vocal', uniformBeatMs(index), 1, 60 + (index % 5)),
      onset('vocal', uniformBeatMs(index) + SIXTH_MS, 1, 62 + (index % 5)),
    ]).flat();
    const kickMs = uniformBeatMs(REPLACED_BEAT_INDEX) + QUARTER_MS;
    await writeUniformSong('songF', [...vocals, onset('kick', kickMs, 1.5)]);

    const { reportsDir } = await generate('reports', ['songF']);

    const hardRows = await readDecisionTable(reportsDir, 'songF', 'hard');
    const expertRows = await readDecisionTable(reportsDir, 'songF', 'expert');
    const vocalMs = uniformBeatMs(REPLACED_BEAT_INDEX) + SIXTH_MS;
    expect(rowAt(hardRows, kickMs).decision).toBe('선택');
    expect(rowAt(hardRows, vocalMs)).toMatchObject({
      decision: '제외',
      reason: '이 난이도에 없는 위치(1/6박)',
    });
    expect(rowAt(expertRows, kickMs)).toMatchObject({
      decision: '제외',
      reason: `아래 난이도 보조 타격, 간격 부족으로 ${vocalMs.toFixed(1)}ms 보컬(추정) 1/6박에 밀림`,
    });
    expect(rowAt(expertRows, vocalMs)).toMatchObject({
      decision: '선택',
      reason: `보컬(추정) 1/6박, 구간 중심 소리, ${kickMs.toFixed(1)}ms 킥(추정) 1/4박 대신`,
    });
    expect(getDistance(vocalMs, kickMs)).toBeLessThan(SIXTH_MS);
    const sections = (await readFile(new URL('songF/sections.csv', reportsDir), 'utf8'))
      .split('\n')
      .filter((line) => line !== '');
    expect(sections[0]).toBe(
      'bar,videoMs,lead,pitchedScore,drumsScore,bassScore,easyNotes,normalNotes,hardNotes,expertNotes,hardReplaced,expertReplaced',
    );
    expect(sections.slice(1).every((line) => line.split(',')[2] === '보컬과 멜로디')).toBe(true);
  });

  it('overlaps holds of two different sustained sounds on both hands only in expert', async () => {
    const vocalMs = uniformBeatMs(8);
    const melodyMs = uniformBeatMs(9);
    const kicks = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index)
      .filter((index) => index < 8 || index >= 14)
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
    const repeatedVocals = Array.from({ length: 9 }, (_, index) =>
      onset('vocal', holdMs + (index + 1) * THIRD_MS, 1, 64),
    );
    const kicks = Array.from({ length: UNIFORM_BEAT_COUNT - 1 }, (_, index) => index)
      .filter((index) => index < 8 || index >= 15)
      .map((index) => onset('kick', uniformBeatMs(index), 1));
    await writeUniformSong('songJ', [
      ...kicks,
      {
        ...onset('melody', holdMs, 1, 60),
        sustainMs: 2000,
      },
      ...repeatedVocals,
      onset('vocal', uniformBeatMs(13), 1, 67),
    ]);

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
      ]).flat(),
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

  it('adds chords when only the bar marks split, because the chord limit counts bars', async () => {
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
      .toSorted((a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer));
    const beatsPerBarByKey = {
      songK: BEATS_PER_BAR,
      songL: BEATS_PER_BAR / 2,
    };
    await writeSeedData(Object.keys(beatsPerBarByKey).map((key) => wideSong(key, 0)));
    for (const [key, beatsPerBar] of Object.entries(beatsPerBarByKey)) {
      await writeFile(
        join(rootPath, 'features', `${key}.json`),
        JSON.stringify({
          ...featuresJson(key, 0, []),
          beats: Array.from({ length: UNIFORM_BEAT_COUNT }, (_, index) => ({
            timeMs: uniformBeatMs(index),
            isDownbeat: index % beatsPerBar === 0,
          })),
          onsets,
        }),
      );
    }

    await generate('reports', Object.keys(beatsPerBarByKey), true);

    for (const difficulty of ['normal', 'hard', 'expert']) {
      const notesPerTime = async (key: string) => {
        const counts = new Map<number, number>();
        (await readChart(key, 4, difficulty)).notes.forEach((note) =>
          counts.set(note.timeMs, (counts.get(note.timeMs) ?? 0) + 1),
        );
        return counts;
      };
      const fourBeatBars = await notesPerTime('songK');
      const twoBeatBars = await notesPerTime('songL');
      const chordCount = (counts: Map<number, number>) =>
        [...counts.values()].filter((count) => count > 1).length;
      expect([...twoBeatBars.keys()]).toEqual([...fourBeatBars.keys()]);
      expect(chordCount(twoBeatBars)).toBeGreaterThan(chordCount(fourBeatBars));
    }
  });

  it('keeps hits exactly one minimum gap apart in a slow song and still drops closer ones', async () => {
    const slowBeatMs = (index: number) => FIRST_BEAT_MS + index * SLOW_BEAT_INTERVAL_MS;
    const kicks = Array.from({ length: SLOW_BEAT_COUNT - 1 }, (_, index) =>
      onset('kick', slowBeatMs(index), 1),
    );
    const sixteenths = Array.from({ length: SIXTEENTH_RUN_BEATS * 4 }, (_, step) =>
      onset(
        'vocal',
        slowBeatMs(SIXTEENTH_RUN_FIRST_BEAT) + (step * SLOW_BEAT_INTERVAL_MS) / 4,
        1,
        60 + (step % 4),
      ),
    );
    const closePair = [1 / 3, 1 / 2].map((fraction) =>
      onset('vocal', slowBeatMs(CLOSE_PAIR_BEAT) + fraction * SLOW_BEAT_INTERVAL_MS, 1, 64),
    );
    await writeSeedData([wideSong('songS', 0)]);
    await writeFile(
      join(rootPath, 'features', 'songS.json'),
      JSON.stringify({
        ...featuresJson('songS', 0, []),
        beats: Array.from({ length: SLOW_BEAT_COUNT }, (_, index) => ({
          timeMs: slowBeatMs(index),
          isDownbeat: index % BEATS_PER_BAR === 0,
        })),
        onsets: [...kicks, ...sixteenths, ...closePair].toSorted(
          (a, b) => a.timeMs - b.timeMs || a.layer.localeCompare(b.layer),
        ),
      }),
    );

    await generate('reports', ['songS'], true);

    const noteTimesBetween = async (difficulty: string, fromMs: number, toMs: number) =>
      new Set(
        (await readChart('songS', 4, difficulty)).notes
          .map((note) => note.timeMs)
          .filter((timeMs) => timeMs > fromMs && timeMs < toMs),
      ).size;
    const runStartMs = slowBeatMs(SIXTEENTH_RUN_FIRST_BEAT) - 1;
    const runEndMs = slowBeatMs(SIXTEENTH_RUN_FIRST_BEAT + SIXTEENTH_RUN_BEATS) - 1;
    const pairStartMs = slowBeatMs(CLOSE_PAIR_BEAT) + 1;
    const pairEndMs = slowBeatMs(CLOSE_PAIR_BEAT + 1) - 1;
    expect(await noteTimesBetween('hard', runStartMs, runEndMs)).toBe(sixteenths.length);
    expect(await noteTimesBetween('hard', pairStartMs, pairEndMs)).toBe(1);
    expect(await noteTimesBetween('expert', pairStartMs, pairEndMs)).toBe(closePair.length);
  });
});
