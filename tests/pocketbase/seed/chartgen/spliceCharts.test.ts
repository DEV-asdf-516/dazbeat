import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spliceSeedCharts } from '../../../../pocketbase/seed/chartgen/spliceCharts.js';
import { parseJson } from '../../../../src/json.js';
import type { Note } from '../../../../src/rhythm/types.js';
import { isRecord } from '../../../../src/typeGuards.js';

const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
const LANE_COUNTS = [4, 5, 6] as const;
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SONG_KEY = 'songS';
const CHART_OFFSET_MS = 7;
const RANGE = {
  startMs: 2000,
  endMs: 6000,
};
const BASE_NOTES: readonly Note[] = [
  {
    type: 'tap',
    timeMs: 1000,
    lane: 0,
  },
  {
    type: 'tap',
    timeMs: RANGE.startMs + CHART_OFFSET_MS - 2,
    lane: 1,
  },
  {
    type: 'tap',
    timeMs: 3000,
    lane: 1,
  },
  {
    type: 'tap',
    timeMs: RANGE.endMs + CHART_OFFSET_MS,
    lane: 2,
  },
  {
    type: 'tap',
    timeMs: 7000,
    lane: 3,
  },
];
const VARIANT_NOTES: readonly Note[] = [
  {
    type: 'tap',
    timeMs: 1000,
    lane: 3,
  },
  {
    type: 'tap',
    timeMs: RANGE.startMs + CHART_OFFSET_MS,
    lane: 2,
  },
  {
    type: 'tap',
    timeMs: 3500,
    lane: 0,
  },
  {
    type: 'tap',
    timeMs: RANGE.endMs + CHART_OFFSET_MS - 1,
    lane: 1,
  },
  {
    type: 'tap',
    timeMs: 7000,
    lane: 0,
  },
];

let rootPath: string;

function chartPath(laneCount: number, difficulty: string): string {
  return `${SONG_KEY}/charts/${laneCount}k-${difficulty}.json`;
}

async function writeCharts(dir: string, expertNotes: readonly Note[]): Promise<void> {
  await mkdir(join(dir, SONG_KEY, 'charts'), { recursive: true });
  for (const laneCount of LANE_COUNTS) {
    for (const difficulty of DIFFICULTIES) {
      await writeFile(
        join(dir, chartPath(laneCount, difficulty)),
        JSON.stringify({
          songId: SONG_KEY,
          difficulty,
          laneCount,
          offsetMs: CHART_OFFSET_MS,
          notes: laneCount === 4 && difficulty === 'expert' ? expertNotes : BASE_NOTES,
        }),
      );
    }
  }
}

async function splice(baseNotes: readonly Note[], variantNotes: readonly Note[]) {
  await writeCharts(join(rootPath, 'base'), baseNotes);
  await writeCharts(join(rootPath, 'variant'), variantNotes);
  const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);
  await spliceSeedCharts({
    dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
    baseDir: pathToFileURL(`${join(rootPath, 'base')}/`),
    variantDir: pathToFileURL(`${join(rootPath, 'variant')}/`),
    outDir,
    range: RANGE,
    laneCounts: [4],
    difficulties: ['expert'],
    songKeys: [SONG_KEY],
  });
  const chart = parseJson(await readFile(new URL(chartPath(4, 'expert'), outDir), 'utf8'));
  return isRecord(chart) ? chart['notes'] : undefined;
}

beforeEach(async () => {
  rootPath = await mkdtemp(join(tmpdir(), 'dazbeat-splice-'));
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
          title: 'Song S',
          category: 'original',
          youtubeVideoId: 'vid-songS',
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
  await writeCharts(dataPath, BASE_NOTES);
});

afterEach(async () => {
  await rm(rootPath, {
    recursive: true,
    force: true,
  });
});

describe('spliceSeedCharts', () => {
  it('takes notes inside the video range from the variant and keeps every other note of the base', async () => {
    const notes = await splice(BASE_NOTES, VARIANT_NOTES);

    expect(notes).toEqual([
      BASE_NOTES[0],
      BASE_NOTES[1],
      VARIANT_NOTES[1],
      VARIANT_NOTES[2],
      VARIANT_NOTES[3],
      BASE_NOTES[3],
      BASE_NOTES[4],
    ]);
  });

  it('rejects a splice that leaves a base hold overlapping a variant note in one lane', async () => {
    await expect(
      splice(
        [
          {
            type: 'hold',
            timeMs: 1500,
            endTimeMs: 2500,
            lane: 0,
          },
        ],
        [
          {
            type: 'tap',
            timeMs: 2200,
            lane: 0,
          },
        ],
      ),
    ).rejects.toThrow('overlaps the previous note in lane 0');
  });
});
