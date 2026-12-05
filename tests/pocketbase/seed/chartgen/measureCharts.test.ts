import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { measureSeedCharts } from '../../../../pocketbase/seed/chartgen/measureCharts.js';
import type { Note } from '../../../../src/rhythm/types.js';

const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
const LANE_COUNTS = [4, 5, 6] as const;
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SONG_KEY = 'songM';
const BEAT_INTERVAL_MS = 500;
const BEAT_COUNT = 40;
const BEATS_PER_BAR = 4;
const SEED_NOTES: readonly Note[] = [
  {
    type: 'tap',
    timeMs: 1000,
    lane: 0,
  },
];
const EXPERT_NOTES: readonly Note[] = [
  {
    type: 'tap',
    timeMs: 1000,
    lane: 0,
  },
  {
    type: 'tap',
    timeMs: 1000,
    lane: 2,
  },
  {
    type: 'tap',
    timeMs: 1100,
    lane: 1,
  },
  {
    type: 'hold',
    timeMs: 2000,
    endTimeMs: 3000,
    lane: 0,
  },
  {
    type: 'tap',
    timeMs: 2500,
    lane: 3,
  },
  {
    type: 'hold',
    timeMs: 2600,
    endTimeMs: 3200,
    lane: 2,
  },
  {
    type: 'tap',
    timeMs: 4000,
    lane: 3,
  },
  {
    type: 'tap',
    timeMs: 4100,
    lane: 3,
  },
];
const HARD_NOTES: readonly Note[] = [
  {
    type: 'tap',
    timeMs: 1000,
    lane: 1,
  },
  {
    type: 'tap',
    timeMs: 2000,
    lane: 0,
  },
  {
    type: 'tap',
    timeMs: 4000,
    lane: 2,
  },
];

let rootPath: string;

function chartPath(laneCount: number, difficulty: string): string {
  return `${SONG_KEY}/charts/${laneCount}k-${difficulty}.json`;
}

async function writeChart(
  dir: string,
  laneCount: number,
  difficulty: string,
  notes: readonly Note[],
): Promise<void> {
  await mkdir(join(dir, SONG_KEY, 'charts'), { recursive: true });
  await writeFile(
    join(dir, chartPath(laneCount, difficulty)),
    JSON.stringify({
      songId: SONG_KEY,
      difficulty,
      laneCount,
      offsetMs: 0,
      notes,
    }),
  );
}

async function writeVariant(name: string, expertNotes: readonly Note[]): Promise<string> {
  const dir = join(rootPath, name);
  for (const laneCount of LANE_COUNTS) {
    for (const difficulty of DIFFICULTIES) {
      await writeChart(dir, laneCount, difficulty, SEED_NOTES);
    }
  }
  await writeChart(dir, 4, 'hard', HARD_NOTES);
  await writeChart(dir, 4, 'expert', expertNotes);
  return dir;
}

async function measure(variantDir: string, range: { startMs: number; endMs: number } | null) {
  const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);
  await measureSeedCharts({
    dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
    featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
    variants: [
      {
        label: 'candidate',
        dataDir: pathToFileURL(`${variantDir}/`),
      },
    ],
    outDir,
    laneCounts: [4],
    difficulties: ['hard', 'expert'],
    range,
    songKeys: [SONG_KEY],
  });
  const [header = '', ...lines] = (await readFile(new URL('metrics.csv', outDir), 'utf8'))
    .split('\n')
    .filter((line) => line !== '');
  const columns = header.split(',');
  return {
    rows: lines.map((line) =>
      Object.fromEntries(
        line.split(',').map((value, index): [string, string] => [columns[index] ?? '', value]),
      ),
    ),
    table: await readFile(new URL('metrics.md', outDir), 'utf8'),
  };
}

beforeEach(async () => {
  rootPath = await mkdtemp(join(tmpdir(), 'dazbeat-measure-'));
  const dataPath = join(rootPath, 'data');
  await mkdir(join(dataPath, SONG_KEY), { recursive: true });
  await writeFile(join(dataPath, SONG_KEY, 'jacket.png'), PNG_BYTES);
  const levels = Object.fromEntries(DIFFICULTIES.map((difficulty) => [difficulty, 1]));
  await writeFile(
    join(dataPath, 'manifest.json'),
    JSON.stringify({
      version: 2,
      albums: [],
      songs: [
        {
          key: SONG_KEY,
          title: 'Song M',
          category: 'original',
          youtubeVideoId: 'vid-songM',
          accentColor: 0x123456,
          constellation: 'gemini',
          releasedOn: '2026-01-02',
          gameStartMs: 0,
          gameEndMs: 30000,
          jacket: `${SONG_KEY}/jacket.png`,
          charts: Object.fromEntries(
            LANE_COUNTS.map((laneCount) => [
              laneCount,
              Object.fromEntries(
                DIFFICULTIES.map((difficulty) => [difficulty, chartPath(laneCount, difficulty)]),
              ),
            ]),
          ),
          levels: Object.fromEntries(LANE_COUNTS.map((laneCount) => [laneCount, levels])),
        },
      ],
    }),
  );
  for (const laneCount of LANE_COUNTS) {
    for (const difficulty of DIFFICULTIES) {
      await writeChart(dataPath, laneCount, difficulty, SEED_NOTES);
    }
  }
  await mkdir(join(rootPath, 'features'));
  await writeFile(
    join(rootPath, 'features', `${SONG_KEY}.json`),
    JSON.stringify({
      analyzerVersion: 2,
      songKey: SONG_KEY,
      audio: {
        fileName: 'vid-songM.wav',
        sha256: 'abc',
        durationMs: 30000,
      },
      audioToVideoOffsetMs: 0,
      rangeMs: {
        startMs: 0,
        endMs: 30000,
      },
      beats: Array.from({ length: BEAT_COUNT }, (_, index) => ({
        timeMs: index * BEAT_INTERVAL_MS,
        isDownbeat: index % BEATS_PER_BAR === 0,
      })),
      onsets: [],
    }),
  );
});

afterEach(async () => {
  await rm(rootPath, {
    recursive: true,
    force: true,
  });
});

describe('measureSeedCharts', () => {
  it('measures chords, hand use, jacks and notes during holds of each chart', async () => {
    const variantDir = await writeVariant('candidate', EXPERT_NOTES);

    const { rows, table } = await measure(variantDir, null);

    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      song: SONG_KEY,
      variant: 'candidate',
      laneCount: '4',
      difficulty: 'expert',
      notes: '8',
      peak2s: '6',
      chords: '1',
      chordShapes: '1+3:1',
      leftNotes: '3',
      rightNotes: '5',
      fastSameHand: '1',
      fastJack: '1',
      holds: '2',
      otherHandDuringHold: '2',
      sameHandDuringHold: '0',
      doubleHold: '1',
      lowerShared: '1.00',
    });
    expect(rows[1]?.['phraseNotes']?.split(' ').slice(0, 3)).toEqual(['0', '8', '0']);
    expect(table.split('\n')[0]).toContain('| 곡 | 후보 | 키 | 난이도 | 노트 |');
  });

  it('counts only notes that start inside the range', async () => {
    const variantDir = await writeVariant('candidate', EXPERT_NOTES);

    const { rows } = await measure(variantDir, {
      startMs: 1500,
      endMs: 5000,
    });

    expect(rows[1]).toMatchObject({
      startMs: '1500',
      endMs: '5000',
      notes: '5',
      chords: '0',
      doubleHold: '1',
    });
  });

  it('counts 4-note lane shapes only within runs of single notes between chords', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const variantDir = await writeVariant('candidate', [
      tap(1000, 0),
      tap(1200, 1),
      tap(1400, 0),
      tap(1600, 1),
      tap(1800, 0),
      tap(1800, 3),
      tap(2000, 1),
      tap(2200, 0),
      tap(2400, 1),
    ]);

    const { rows } = await measure(variantDir, null);

    expect(rows[1]).toMatchObject({
      chords: '1',
      patterns: '1',
      topPattern: '1',
      trill: '1',
      staircase: '0',
    });
  });

  it('rejects a chart with two notes overlapping in one lane', async () => {
    const variantDir = await writeVariant('broken', [
      {
        type: 'hold',
        timeMs: 2000,
        endTimeMs: 3000,
        lane: 0,
      },
      {
        type: 'tap',
        timeMs: 2500,
        lane: 0,
      },
    ]);

    await expect(measure(variantDir, null)).rejects.toThrow('overlaps the previous note in lane 0');
  });
});
