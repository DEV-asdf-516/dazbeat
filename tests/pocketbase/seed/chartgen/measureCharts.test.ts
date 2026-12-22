import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { measureSeedCharts } from '../../../../pocketbase/seed/chartgen/measureCharts.js';
import type { Note } from '../../../../src/rhythm/types.js';
import { isRecord } from '../../../../src/typeGuards.js';

const DIFFICULTIES = ['easy', 'normal', 'hard', 'expert'] as const;
const LANE_COUNTS = [4, 5, 6] as const;
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SONG_KEY = 'songM';
const HOLDOUT_KEY = 'songH';
const SONG_KEYS = [SONG_KEY, HOLDOUT_KEY] as const;
const ENVELOPE_HOP_MS = 10;
const ENVELOPE_LENGTH = 1000;
const ENVELOPE_PEAKS_MS = [1000, 2000, 4000, 4500];
const ANALYSIS_EVENTS = [
  {
    voice: 'kick',
    attackMs: 1000,
    groupId: 0,
    audibilityDb: -3,
    sustainEndMs: null,
  },
  {
    voice: 'snare',
    attackMs: 2000,
    groupId: 1,
    audibilityDb: -1,
    sustainEndMs: null,
  },
  {
    voice: 'vocal',
    attackMs: 2000,
    groupId: 1,
    audibilityDb: -2,
    sustainEndMs: 3000,
  },
  {
    voice: 'kick',
    attackMs: 4000,
    groupId: 2,
    audibilityDb: -6,
    sustainEndMs: null,
  },
  {
    voice: 'snare',
    attackMs: 4500,
    groupId: 3,
    audibilityDb: -4,
    sustainEndMs: null,
  },
] as const;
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

function chartPath(laneCount: number, difficulty: string, songKey: string = SONG_KEY): string {
  return `${songKey}/charts/${laneCount}k-${difficulty}.json`;
}

async function writeChart(
  dir: string,
  laneCount: number,
  difficulty: string,
  notes: readonly Note[],
  songKey: string = SONG_KEY,
  offsetMs = 0,
): Promise<void> {
  await mkdir(join(dir, songKey, 'charts'), { recursive: true });
  await writeFile(
    join(dir, chartPath(laneCount, difficulty, songKey)),
    JSON.stringify({
      songId: songKey,
      difficulty,
      laneCount,
      offsetMs,
      notes,
    }),
  );
}

async function writeVariant(name: string, expertNotes: readonly Note[]): Promise<string> {
  const dir = join(rootPath, name);
  for (const songKey of SONG_KEYS) {
    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        await writeChart(dir, laneCount, difficulty, SEED_NOTES, songKey);
      }
    }
    await writeChart(dir, 4, 'hard', HARD_NOTES, songKey);
    await writeChart(dir, 4, 'expert', expertNotes, songKey);
  }
  return dir;
}

async function writeVariantManifest(
  dir: string,
  edit: (manifest: string) => string,
): Promise<void> {
  const manifest = await readFile(join(rootPath, 'data', 'manifest.json'), 'utf8');
  await writeFile(join(dir, 'manifest.json'), edit(manifest));
  for (const songKey of SONG_KEYS) {
    await writeFile(join(dir, songKey, 'jacket.png'), PNG_BYTES);
  }
}

function parseCsv(text: string): Record<string, string>[] {
  const [header = '', ...lines] = text.split('\n').filter((line) => line !== '');
  const columns = header.split(',');
  return lines.map((line) =>
    Object.fromEntries(
      line.split(',').map((value, index): [string, string] => [columns[index] ?? '', value]),
    ),
  );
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
  return {
    rows: parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8')),
    table: await readFile(new URL('metrics.md', outDir), 'utf8'),
  };
}

beforeEach(async () => {
  rootPath = await mkdtemp(join(tmpdir(), 'dazbeat-measure-'));
  const dataPath = join(rootPath, 'data');
  await mkdir(dataPath);
  const levels = Object.fromEntries(DIFFICULTIES.map((difficulty) => [difficulty, 1]));
  await writeFile(
    join(dataPath, 'manifest.json'),
    JSON.stringify({
      version: 2,
      albums: [],
      songs: SONG_KEYS.map((songKey) => ({
        key: songKey,
        title: `Song ${songKey}`,
        category: 'original',
        youtubeVideoId: `vid-${songKey}`,
        accentColor: 0x123456,
        constellation: 'gemini',
        releasedOn: '2026-01-02',
        gameStartMs: 0,
        gameEndMs: 30000,
        jacket: `${songKey}/jacket.png`,
        charts: Object.fromEntries(
          LANE_COUNTS.map((laneCount) => [
            laneCount,
            Object.fromEntries(
              DIFFICULTIES.map((difficulty) => [
                difficulty,
                chartPath(laneCount, difficulty, songKey),
              ]),
            ),
          ]),
        ),
        levels: Object.fromEntries(LANE_COUNTS.map((laneCount) => [laneCount, levels])),
      })),
    }),
  );
  await mkdir(join(rootPath, 'features'));
  await mkdir(join(rootPath, 'envelopes'));
  for (const songKey of SONG_KEYS) {
    await mkdir(join(dataPath, songKey), { recursive: true });
    await writeFile(join(dataPath, songKey, 'jacket.png'), PNG_BYTES);
    for (const laneCount of LANE_COUNTS) {
      for (const difficulty of DIFFICULTIES) {
        await writeChart(dataPath, laneCount, difficulty, SEED_NOTES, songKey);
      }
    }
    await writeFile(
      join(rootPath, 'envelopes', `${songKey}.json`),
      JSON.stringify({
        songKey,
        audioSha256: 'abc',
        startMs: 0,
        hopMs: ENVELOPE_HOP_MS,
        values: Array.from({ length: ENVELOPE_LENGTH }, (_, index) =>
          ENVELOPE_PEAKS_MS.includes(index * ENVELOPE_HOP_MS) ? 1 : 0,
        ),
      }),
    );
    await writeFile(
      join(rootPath, 'features', `${songKey}.json`),
      JSON.stringify({
        analyzerVersion: 3,
        generatorVersion: 'rhythm-3',
        cacheKey: { analyzerVersion: 3 },
        songKey,
        audio: {
          fileName: `vid-${songKey}.wav`,
          sha256: 'abc',
          durationMs: 30000,
        },
        audioToVideoOffsetMs: 0,
        rangeMs: {
          startMs: 0,
          endMs: 30000,
        },
        models: [],
        timing: {
          sigmaMs: null,
          frameMs: {
            stemOnset: 11.61,
            mixOnset: 11.61,
          },
          simultaneityFallback: true,
        },
        tempoMap: {
          segments: [
            {
              startMs: 0,
              endMs: (BEAT_COUNT - 1) * BEAT_INTERVAL_MS,
              kind: 'gridded',
              beatsMs: Array.from({ length: BEAT_COUNT }, (_, index) => index * BEAT_INTERVAL_MS),
              downbeatsMs: Array.from(
                { length: BEAT_COUNT },
                (_, index) => index * BEAT_INTERVAL_MS,
              ).filter((_, index) => index % BEATS_PER_BAR === 0),
              beatsPerBar: BEATS_PER_BAR,
              hypothesis: 'x1',
              corrected: false,
              confidence: 1,
              evidence: {
                scores: {},
                drumShare: 0,
                activationMean: 0,
              },
            },
          ],
        },
        mixAttacks: [],
        events: ANALYSIS_EVENTS.map((event, index) => ({
          ...event,
          id: index,
          source: 'stemOnset',
          corroboratedBy: 'mixAttack',
          confidence: 1,
          mixAttackStrength: 1,
          ddcSalience: null,
          accent: false,
          pitchMidi: event.voice === 'vocal' ? 60 : null,
          sustainConfidence: event.sustainEndMs === null ? null : 1,
          beat: null,
        })),
      }),
    );
  }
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
    expect(table.split('\n')[0]).toContain('| 곡 | 후보 | 비교 | 키 | 난이도 | 노트 |');
  });

  it('skips a candidate chart that was not generated and records it', async () => {
    const variantDir = await writeVariant('candidate', EXPERT_NOTES);
    await rm(join(variantDir, chartPath(4, 'normal')));

    const { rows } = await measure(variantDir, null);

    expect(rows.map((row) => [row['difficulty'], row['lowerShared']])).toEqual([
      ['hard', ''],
      ['expert', '1.00'],
    ]);
    expect(
      JSON.parse(
        await readFile(new URL('missing.json', pathToFileURL(`${join(rootPath, 'out')}/`)), 'utf8'),
      ),
    ).toEqual([
      {
        variant: 'candidate',
        songKey: SONG_KEY,
        laneCount: 4,
        difficulty: 'normal',
        reason: 'no candidate chart file',
      },
    ]);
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

  it('cuts the held time of holds that cross the range edges', async () => {
    const variantDir = await writeVariant('crossing', [
      {
        type: 'hold',
        timeMs: 1000,
        endTimeMs: 2400,
        lane: 0,
      },
      {
        type: 'hold',
        timeMs: 1600,
        endTimeMs: 3000,
        lane: 3,
      },
      {
        type: 'tap',
        timeMs: 1800,
        lane: 1,
      },
    ]);

    const { rows } = await measure(variantDir, {
      startMs: 1500,
      endMs: 2000,
    });

    expect(rows[1]).toMatchObject({
      notes: '2',
      heldMs: '500',
      doubleHeldMs: '400',
      bothHandsHeldMs: '400',
      doubleHold: '1',
      sameHandDuringHold: '1',
      otherHandDuringHold: '2',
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

  it('reports audio and rhythm metrics, worst cases, matched-density rows and holdout songs apart', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const baselineDir = await writeVariant('baseline', [
      tap(1000, 0),
      {
        type: 'hold',
        timeMs: 2000,
        endTimeMs: 3000,
        lane: 1,
      },
      tap(4000, 2),
      tap(4500, 3),
      tap(6000, 0),
    ]);
    const candidateDir = await writeVariant('candidate', [tap(1000, 0), tap(2000, 1)]);
    const referencesPath = join(rootPath, 'references');
    await writeChart(referencesPath, 4, 'expert', [
      tap(1000, 0),
      tap(2000, 1),
      tap(4000, 2),
      tap(4500, 3),
    ]);
    await writeFile(
      join(referencesPath, 'alignment.json'),
      JSON.stringify([
        {
          songKey: SONG_KEY,
          youtubeVideoId: `vid-${SONG_KEY}`,
          admitted: true,
          laneCount: 4,
          difficulties: ['expert'],
        },
      ]),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'baseline',
          dataDir: pathToFileURL(`${baselineDir}/`),
        },
        {
          label: 'candidate',
          dataDir: pathToFileURL(`${candidateDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [],
      envelopesDir: pathToFileURL(`${join(rootPath, 'envelopes')}/`),
      referencesDir: pathToFileURL(`${referencesPath}/`),
      holdoutSongKeys: [HOLDOUT_KEY],
      baseVariant: 'baseline',
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    const rowOf = (song: string, variant: string, comparison: string) =>
      rows.find(
        (row) =>
          row['song'] === song && row['variant'] === variant && row['comparison'] === comparison,
      );
    expect(rowOf(SONG_KEY, 'baseline', 'policy')).toMatchObject({
      group: 'tuned',
      laneCount: '4',
      difficulty: 'expert',
      notes: '5',
      envelopePrecision: '0.800',
      envelopeRecall: '1.000',
      envelopeF: '0.889',
      residualMedianMs: '0.000',
      restViolations: '1',
      holdAgreement: '1.000',
      rhythmGroupCompleteness: '0.500',
      referencePrecision: '0.800',
      referenceRecall: '1.000',
      referenceF1: '0.889',
      ngramKeep: '1.000',
    });
    expect(rowOf(SONG_KEY, 'candidate', 'policy')).toMatchObject({
      notes: '2',
      envelopeF: '0.667',
      restViolations: '0',
      separatedAttackKeep: '0.333',
      rhythmGroupCompleteness: '1.000',
      segmentStartsMs: '0',
      beatOffsetMs: '0.000',
      beatHitRate: '0.100',
      referenceF1: '0.667',
      ngramKeep: '0.000',
      referenceBeatOffsetMs: '0.000',
      referenceBeatHitRate: '0.100',
    });
    expect(rowOf(HOLDOUT_KEY, 'candidate', 'policy')).toMatchObject({
      group: 'holdout',
      referenceF1: '',
      ngramKeep: '',
      referenceBeatHitRate: '-',
    });
    expect(rowOf(SONG_KEY, 'baseline', 'matched')).toMatchObject({
      matchedWith: 'candidate',
      notes: '2',
      restViolations: '0',
    });
    expect(rowOf(SONG_KEY, 'candidate', 'matched')).toMatchObject({
      matchedWith: 'baseline',
      notes: '2',
    });

    const worstCases = await readFile(new URL('worst-cases.md', outDir), 'utf8');
    const tunedPart = worstCases.slice(
      worstCases.indexOf('## tuned'),
      worstCases.indexOf('## holdout'),
    );
    const lowestF = tunedPart.slice(tunedPart.indexOf('### 낮은 onset F')).split('\n')[2];
    expect(lowestF).toContain(`(${SONG_KEY}) candidate 4K expert: 0.667`);
    expect(tunedPart).toContain('### 같은 손 빠른 연속 (100노트당)');
    expect(worstCases.slice(worstCases.indexOf('## holdout'))).toContain(`(${HOLDOUT_KEY})`);
    expect(tunedPart).not.toContain(`(${HOLDOUT_KEY})`);

    const summary: unknown = JSON.parse(await readFile(new URL('summary.json', outDir), 'utf8'));
    expect(summary).toContainEqual(
      expect.objectContaining({
        variant: 'candidate',
        comparison: 'policy',
        group: 'holdout',
        scope: 'all',
        songs: 1,
      }),
    );
    expect(summary).toContainEqual(
      expect.objectContaining({
        variant: 'baseline',
        comparison: 'matched:candidate',
        group: 'tuned',
        scope: 'all',
        charts: 1,
      }),
    );
  });

  it('compares only with the legacy charts the alignment report admits for the video, key count and difficulty', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const variantDir = await writeVariant('candidate', [tap(1000, 0), tap(2000, 1)]);
    const referencesPath = join(rootPath, 'references');
    for (const songKey of SONG_KEYS) {
      await writeChart(referencesPath, 4, 'hard', [tap(1000, 0)], songKey);
      await writeChart(referencesPath, 4, 'expert', [tap(1000, 0), tap(2000, 1)], songKey);
    }
    await writeChart(referencesPath, 5, 'hard', SEED_NOTES);
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);
    const referenceF1Of = async (report: unknown): Promise<Record<string, string | undefined>> => {
      await writeFile(join(referencesPath, 'alignment.json'), JSON.stringify(report));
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
        laneCounts: [4, 5],
        difficulties: ['hard', 'expert'],
        range: null,
        songKeys: [],
        referencesDir: pathToFileURL(`${referencesPath}/`),
      });
      const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
      return Object.fromEntries(
        rows
          .filter((row) => row['comparison'] === 'policy' && row['referenceF1'] !== '')
          .map((row) => [
            `${row['song']} ${row['laneCount']}K ${row['difficulty']}`,
            row['referenceF1'],
          ]),
      );
    };

    expect(
      await referenceF1Of([
        {
          songKey: SONG_KEY,
          youtubeVideoId: `vid-${SONG_KEY}`,
          admitted: true,
          laneCount: 4,
          difficulties: ['expert'],
        },
        {
          songKey: HOLDOUT_KEY,
          youtubeVideoId: `vid-${HOLDOUT_KEY}`,
          admitted: false,
          reason: 'lowZScore',
        },
      ]),
    ).toEqual({
      [`${SONG_KEY} 4K expert`]: '1.000',
    });
    expect(
      await referenceF1Of([
        {
          songKey: SONG_KEY,
          youtubeVideoId: `vid-${SONG_KEY}`,
          admitted: true,
          laneCount: 5,
          difficulties: ['hard'],
        },
      ]),
    ).toEqual({
      [`${SONG_KEY} 5K hard`]: '1.000',
    });
    expect(
      await referenceF1Of([
        {
          songKey: SONG_KEY,
          youtubeVideoId: 'vid-another-upload',
          admitted: true,
          laneCount: 4,
          difficulties: ['expert'],
        },
      ]),
    ).toEqual({});
    expect(
      await referenceF1Of([
        {
          songKey: SONG_KEY,
          youtubeVideoId: `vid-${SONG_KEY}`,
          admitted: true,
        },
      ]),
    ).toEqual({
      [`${SONG_KEY} 4K hard`]: '0.500',
      [`${SONG_KEY} 4K expert`]: '1.000',
    });
    for (const legacySongKey of ['sample', 'karma', 'lucy', 'moechakka']) {
      expect(
        await referenceF1Of([
          {
            songKey: SONG_KEY,
            legacySongKey,
            youtubeVideoId: `vid-${SONG_KEY}`,
            admitted: true,
          },
        ]),
      ).toEqual({});
    }

    await rm(join(referencesPath, 'alignment.json'));
    await rm(join(rootPath, 'out'), {
      recursive: true,
      force: true,
    });
    await expect(
      measureSeedCharts({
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
        difficulties: ['expert'],
        range: null,
        songKeys: [],
        referencesDir: pathToFileURL(`${referencesPath}/`),
      }),
    ).rejects.toThrow('no alignment report');
    await expect(readFile(new URL('metrics.csv', outDir), 'utf8')).rejects.toThrow('ENOENT');
  });

  it('leaves out of measurement and comparison a variant song whose manifest names another video', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const baselineDir = await writeVariant('baseline', [tap(1000, 0), tap(2000, 1), tap(4000, 2)]);
    const candidateDir = await writeVariant('candidate', [tap(1000, 0), tap(2000, 1)]);
    await writeVariantManifest(baselineDir, (manifest) =>
      manifest.replace(`"youtubeVideoId":"vid-${SONG_KEY}"`, '"youtubeVideoId":"vid-another"'),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'baseline',
          dataDir: pathToFileURL(`${baselineDir}/`),
        },
        {
          label: 'candidate',
          dataDir: pathToFileURL(`${candidateDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [],
      baseVariant: 'baseline',
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    const keysOf = (song: string) =>
      rows
        .filter((row) => row['song'] === song)
        .map((row) => `${row['variant']} ${row['comparison']}`)
        .toSorted();
    expect(keysOf(SONG_KEY)).toEqual(['candidate policy']);
    expect(keysOf(HOLDOUT_KEY)).toEqual([
      'baseline matched',
      'baseline policy',
      'candidate matched',
      'candidate policy',
    ]);
    const missing: unknown = JSON.parse(await readFile(new URL('missing.json', outDir), 'utf8'));
    expect(missing).toEqual(
      DIFFICULTIES.map((difficulty) => ({
        variant: 'baseline',
        songKey: SONG_KEY,
        laneCount: 4,
        difficulty,
        reason: 'variant song is another video',
      })),
    );
  });

  it('reads a variant with a manifest through the chart paths of that manifest', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const baselineDir = await writeVariant('baseline', [tap(1000, 0)]);
    const movedPath = `${SONG_KEY}/charts/v2-4k-expert.json`;
    await writeFile(
      join(baselineDir, movedPath),
      JSON.stringify({
        songId: SONG_KEY,
        difficulty: 'expert',
        laneCount: 4,
        offsetMs: 0,
        notes: [tap(1000, 0), tap(2000, 1), tap(4000, 2)],
      }),
    );
    await writeVariantManifest(baselineDir, (manifest) =>
      manifest.replace(`"${chartPath(4, 'expert')}"`, `"${movedPath}"`),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'baseline',
          dataDir: pathToFileURL(`${baselineDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    expect(rows.map((row) => row['notes'])).toEqual(['3']);
  });

  it('leaves out a variant song whose game range differs from the current song', async () => {
    const baselineDir = await writeVariant('baseline', SEED_NOTES);
    await writeVariantManifest(baselineDir, (manifest) =>
      manifest.replace('"gameEndMs":30000', '"gameEndMs":20000'),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'baseline',
          dataDir: pathToFileURL(`${baselineDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
    });

    expect(parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'))).toEqual([]);
    const missing: unknown = JSON.parse(await readFile(new URL('missing.json', outDir), 'utf8'));
    expect(missing).toEqual(
      DIFFICULTIES.map((difficulty) => ({
        variant: 'baseline',
        songKey: SONG_KEY,
        laneCount: 4,
        difficulty,
        reason: 'variant song has another game range',
      })),
    );
  });

  it('records a missing chart of a variant with a manifest and measures the rest', async () => {
    const baselineDir = await writeVariant('baseline', SEED_NOTES);
    await writeVariantManifest(baselineDir, (manifest) => manifest);
    await rm(join(baselineDir, chartPath(4, 'normal')));
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'baseline',
          dataDir: pathToFileURL(`${baselineDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    expect(rows.map((row) => `${row['variant']} ${row['difficulty']}`)).toEqual([
      'baseline expert',
    ]);
    const missing: unknown = JSON.parse(await readFile(new URL('missing.json', outDir), 'utf8'));
    expect(missing).toEqual([
      {
        variant: 'baseline',
        songKey: SONG_KEY,
        laneCount: 4,
        difficulty: 'normal',
        reason: 'no candidate chart file',
      },
    ]);
  });

  it('refuses variants that share a label, called directly or from the command line', async () => {
    const candidateDir = await writeVariant('candidate', SEED_NOTES);
    const otherDir = await writeVariant('other', SEED_NOTES);
    const outPath = join(rootPath, 'out');

    await expect(
      measureSeedCharts({
        dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
        featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
        variants: [
          {
            label: 'new',
            dataDir: pathToFileURL(`${candidateDir}/`),
          },
          {
            label: 'new',
            dataDir: pathToFileURL(`${otherDir}/`),
          },
        ],
        outDir: pathToFileURL(`${outPath}/`),
        laneCounts: [4],
        difficulties: ['expert'],
        range: null,
        songKeys: [],
      }),
    ).rejects.toThrow('Each --variant needs its own label: new');
    const cli = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [
          '--import',
          './pocketbase/seed/resolveTsImports.mjs',
          'pocketbase/seed/chartgen/measureCharts.ts',
          '--data',
          join(rootPath, 'data'),
          '--features',
          join(rootPath, 'features'),
          '--variant',
          `new=${candidateDir}`,
          '--variant',
          `new=${otherDir}`,
          '--out',
          outPath,
        ],
        { cwd: fileURLToPath(new URL('../../../../', import.meta.url)) },
        (_error, _stdout, stderr) =>
          resolve({
            code: child.exitCode,
            stderr,
          }),
      );
    });
    expect(cli.code).toBe(1);
    expect(cli.stderr).toContain('Each --variant needs its own label: new');
    await expect(readFile(join(outPath, 'metrics.csv'), 'utf8')).rejects.toThrow('ENOENT');
  });

  it('matches notes one to one with a separate attack truth and records whether one was measured', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const candidateDir = await writeVariant('candidate', [tap(1000, 0), tap(2000, 1)]);
    const truthPath = join(rootPath, 'truth');
    await mkdir(truthPath);
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);
    const measureWith = (attackTruthDir: URL | undefined, variantDir = candidateDir) =>
      measureSeedCharts({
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
        difficulties: ['expert'],
        range: null,
        songKeys: [],
        ...(attackTruthDir === undefined ? {} : { attackTruthDir }),
      });
    const evaluation = async (): Promise<unknown> =>
      JSON.parse(await readFile(new URL('evaluation.json', outDir), 'utf8'));
    const writeTruth = (youtubeVideoId: string) =>
      writeFile(
        join(truthPath, `${SONG_KEY}.json`),
        JSON.stringify({
          songKey: SONG_KEY,
          youtubeVideoId,
          source: 'hand annotation',
          attacksMs: [9000, 1000, 2000],
        }),
      );

    await measureWith(undefined);
    expect(await evaluation()).toEqual({
      independentEvaluation: 'unverified',
      attackTruthSources: {},
    });

    await writeTruth(`vid-${SONG_KEY}`);
    await measureWith(pathToFileURL(`${truthPath}/`));
    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    const truthOf = (song: string) => {
      const row = rows.find((candidate) => candidate['song'] === song);
      return [row?.['truthPrecision'], row?.['truthRecall'], row?.['truthF1']];
    };
    expect(truthOf(SONG_KEY)).toEqual(['1.000', '0.667', '0.800']);
    expect(truthOf(HOLDOUT_KEY)).toEqual(['', '', '']);
    expect(await evaluation()).toEqual({
      independentEvaluation: 'measured',
      attackTruthSources: { [SONG_KEY]: 'hand annotation' },
    });

    const otherVideoDir = await writeVariant('other-video', [tap(1000, 0), tap(2000, 1)]);
    await writeVariantManifest(otherVideoDir, (manifest) =>
      manifest.replace(`"youtubeVideoId":"vid-${SONG_KEY}"`, '"youtubeVideoId":"vid-another"'),
    );
    await measureWith(pathToFileURL(`${truthPath}/`), otherVideoDir);
    expect(await evaluation()).toEqual({
      independentEvaluation: 'unverified',
      attackTruthSources: {},
    });
    await rm(join(candidateDir, SONG_KEY), {
      recursive: true,
    });
    await measureWith(pathToFileURL(`${truthPath}/`));
    expect(await evaluation()).toEqual({
      independentEvaluation: 'unverified',
      attackTruthSources: {},
    });

    await writeTruth('vid-another-upload');
    await expect(measureWith(pathToFileURL(`${truthPath}/`))).rejects.toThrow(
      'The attack truth file must name this song and its video',
    );
  });

  it('refuses a variant manifest that lists a song twice, in either order', async () => {
    const baselineDir = await writeVariant('baseline', [
      {
        type: 'tap',
        timeMs: 1000,
        lane: 0,
      },
    ]);
    const dataManifest: unknown = JSON.parse(
      await readFile(join(rootPath, 'data', 'manifest.json'), 'utf8'),
    );
    const songs =
      isRecord(dataManifest) && Array.isArray(dataManifest['songs']) ? dataManifest['songs'] : [];
    const original: unknown = songs.find(
      (song: unknown) => isRecord(song) && song['key'] === SONG_KEY,
    );
    const copy = JSON.parse(
      JSON.stringify(original).replace(chartPath(4, 'expert'), `${SONG_KEY}/charts/other.json`),
    ) as unknown;
    for (const order of [
      [original, copy],
      [copy, original],
    ]) {
      await writeFile(
        join(baselineDir, 'manifest.json'),
        JSON.stringify({
          ...(isRecord(dataManifest) ? dataManifest : {}),
          songs: order,
        }),
      );
      await expect(
        measureSeedCharts({
          dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
          featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
          variants: [
            {
              label: 'baseline',
              dataDir: pathToFileURL(`${baselineDir}/`),
            },
          ],
          outDir: pathToFileURL(`${join(rootPath, 'out')}/`),
          laneCounts: [4],
          difficulties: ['expert'],
          range: null,
          songKeys: [SONG_KEY],
        }),
      ).rejects.toThrow(`The variant manifest lists a song twice: ${SONG_KEY}`);
    }
  });

  it('records a chart the seed does not list and measures the rest', async () => {
    const candidateDir = await writeVariant('candidate', SEED_NOTES);
    const referencesPath = join(rootPath, 'references');
    await writeChart(referencesPath, 4, 'expert', SEED_NOTES);
    await writeFile(
      join(referencesPath, 'alignment.json'),
      JSON.stringify([
        {
          songKey: SONG_KEY,
          youtubeVideoId: `vid-${SONG_KEY}`,
          admitted: true,
        },
      ]),
    );
    const manifestPath = join(rootPath, 'data', 'manifest.json');
    await writeFile(
      manifestPath,
      (await readFile(manifestPath, 'utf8')).replace(`"normal":"${chartPath(4, 'normal')}",`, ''),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'candidate',
          dataDir: pathToFileURL(`${candidateDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
      referencesDir: pathToFileURL(`${referencesPath}/`),
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    expect(rows.map((row) => [row['difficulty'], row['referenceF1']])).toEqual([
      ['expert', '1.000'],
    ]);
    const missing: unknown = JSON.parse(await readFile(new URL('missing.json', outDir), 'utf8'));
    expect(missing).toEqual([
      {
        variant: 'candidate',
        songKey: SONG_KEY,
        laneCount: 4,
        difficulty: 'normal',
        reason: 'seed has no such chart',
      },
    ]);
  });

  it('compares two charts with different offsets over the video span both can hold', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const manifestPath = join(rootPath, 'data', 'manifest.json');
    await writeFile(
      manifestPath,
      (await readFile(manifestPath, 'utf8')).replace('"gameEndMs":30000', '"gameEndMs":5000'),
    );
    const baselineDir = await writeVariant('baseline', [tap(1000, 0), tap(2000, 1)]);
    await writeChart(baselineDir, 4, 'expert', [tap(1200, 0), tap(2200, 1)], SONG_KEY, 200);
    const candidateDir = await writeVariant('candidate', [tap(1000, 0), tap(2000, 1)]);
    const truthPath = join(rootPath, 'truth');
    await mkdir(truthPath);
    await writeFile(
      join(truthPath, `${SONG_KEY}.json`),
      JSON.stringify({
        songKey: SONG_KEY,
        youtubeVideoId: `vid-${SONG_KEY}`,
        source: 'hand annotation',
        attacksMs: [1000, 2000, 4900],
      }),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'baseline',
          dataDir: pathToFileURL(`${baselineDir}/`),
        },
        {
          label: 'candidate',
          dataDir: pathToFileURL(`${candidateDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
      attackTruthDir: pathToFileURL(`${truthPath}/`),
      baseVariant: 'baseline',
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    const matched = rows
      .filter((row) => row['comparison'] === 'matched')
      .map((row) => [row['variant'], row['endMs'], row['notes'], row['truthF1']])
      .toSorted();
    expect(matched).toEqual([
      ['baseline', '4800', '2', '1.000'],
      ['candidate', '4800', '2', '1.000'],
    ]);
  });

  it('keeps the game end inside a shared span and skips a pair the range leaves no span for', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const manifestPath = join(rootPath, 'data', 'manifest.json');
    await writeFile(
      manifestPath,
      (await readFile(manifestPath, 'utf8')).replace('"gameEndMs":30000', '"gameEndMs":5000'),
    );
    const baselineDir = await writeVariant('baseline', [tap(1000, 0), tap(4800, 1)]);
    await writeChart(baselineDir, 4, 'expert', [tap(1200, 0), tap(5000, 1)], SONG_KEY, 200);
    const candidateDir = await writeVariant('candidate', [tap(1000, 0), tap(4800, 1)]);
    const truthPath = join(rootPath, 'truth');
    await mkdir(truthPath);
    await writeFile(
      join(truthPath, `${SONG_KEY}.json`),
      JSON.stringify({
        songKey: SONG_KEY,
        youtubeVideoId: `vid-${SONG_KEY}`,
        source: 'hand annotation',
        attacksMs: [1000, 4800],
      }),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);
    const measureIn = (range: { startMs: number; endMs: number } | null) =>
      measureSeedCharts({
        dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
        featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
        variants: [
          {
            label: 'baseline',
            dataDir: pathToFileURL(`${baselineDir}/`),
          },
          {
            label: 'candidate',
            dataDir: pathToFileURL(`${candidateDir}/`),
          },
        ],
        outDir,
        laneCounts: [4],
        difficulties: ['expert'],
        range,
        songKeys: [SONG_KEY],
        attackTruthDir: pathToFileURL(`${truthPath}/`),
        baseVariant: 'baseline',
      });
    const rowsOf = async (comparison: string) =>
      parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'))
        .filter((row) => row['comparison'] === comparison)
        .map((row) => [row['variant'], row['startMs'], row['endMs'], row['notes'], row['truthF1']])
        .toSorted();

    await measureIn(null);
    expect((await rowsOf('policy')).map((row) => row.slice(3))).toEqual([
      ['2', '1.000'],
      ['2', '1.000'],
    ]);
    expect((await rowsOf('matched')).map((row) => [row[0], row[2], row[3], row[4]])).toEqual([
      ['baseline', '4800', '2', '1.000'],
      ['candidate', '4800', '2', '1.000'],
    ]);

    await measureIn({
      startMs: 4850,
      endMs: 5000,
    });
    expect(await rowsOf('matched')).toEqual([]);
    const summary: unknown = JSON.parse(await readFile(new URL('summary.json', outDir), 'utf8'));
    expect(summary).not.toContainEqual(
      expect.objectContaining({ comparison: 'matched:candidate' }),
    );
    const missing: unknown = JSON.parse(await readFile(new URL('missing.json', outDir), 'utf8'));
    expect(missing).toEqual([
      {
        variant: 'candidate',
        songKey: SONG_KEY,
        laneCount: 4,
        difficulty: 'expert',
        reason: 'no video span shared with baseline in the range',
      },
    ]);
  });

  it('measures a matched pair only inside the shared video span', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const hold = (timeMs: number, endTimeMs: number, lane: number): Note => ({
      type: 'hold',
      timeMs,
      endTimeMs,
      lane,
    });
    const manifestPath = join(rootPath, 'data', 'manifest.json');
    await writeFile(
      manifestPath,
      (await readFile(manifestPath, 'utf8'))
        .replace('"gameStartMs":0', '"gameStartMs":1000')
        .replace('"gameEndMs":30000', '"gameEndMs":5000'),
    );
    const featuresPath = join(rootPath, 'features', `${SONG_KEY}.json`);
    const features: unknown = JSON.parse(await readFile(featuresPath, 'utf8'));
    if (!isRecord(features) || !Array.isArray(features['events'])) {
      throw new Error('Unexpected features fixture');
    }
    const events: unknown[] = features['events'];
    const snare: unknown = events.find((event) => isRecord(event) && event['voice'] === 'snare');
    if (!isRecord(snare)) {
      throw new Error('Unexpected features fixture');
    }
    await writeFile(
      featuresPath,
      JSON.stringify({
        ...features,
        events: [
          ...events,
          {
            ...snare,
            id: events.length,
            groupId: events.length,
            attackMs: 5000,
          },
        ],
      }),
    );
    const baselineDir = await writeVariant('baseline', [tap(1000, 0)]);
    await writeChart(
      baselineDir,
      4,
      'expert',
      [hold(1100, 1500, 0), hold(1100, 1500, 3), tap(2200, 1), tap(4700, 2)],
      SONG_KEY,
      200,
    );
    const candidateDir = await writeVariant('candidate', [tap(2000, 1), hold(4500, 4900, 2)]);
    const referencesPath = join(rootPath, 'references');
    await writeChart(referencesPath, 4, 'expert', [tap(2000, 1), tap(4500, 2), tap(4900, 3)]);
    await writeFile(
      join(referencesPath, 'alignment.json'),
      JSON.stringify([
        {
          songKey: SONG_KEY,
          youtubeVideoId: `vid-${SONG_KEY}`,
          admitted: true,
          laneCount: 4,
          difficulties: ['expert'],
        },
      ]),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'baseline',
          dataDir: pathToFileURL(`${baselineDir}/`),
        },
        {
          label: 'candidate',
          dataDir: pathToFileURL(`${candidateDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
      referencesDir: pathToFileURL(`${referencesPath}/`),
      baseVariant: 'baseline',
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    const matched = rows
      .filter((row) => row['comparison'] === 'matched')
      .map((row) => [
        row['variant'],
        row['startMs'],
        row['endMs'],
        row['notes'],
        row['heldMs'],
        row['bothHandsHeldMs'],
        row['lineKeep'],
        row['referenceF1'],
        row['rhythmGroupCompleteness'],
      ])
      .toSorted();
    expect(matched).toEqual([
      ['baseline', '1000', '4800', '2', '300', '300', '0.519', '1.000', '1.000'],
      ['candidate', '1000', '4800', '2', '300', '0', '0.519', '1.000', '1.000'],
    ]);
  });

  it('keeps an included range end inside a matched pair with different offsets', async () => {
    const tap = (timeMs: number, lane: number): Note => ({
      type: 'tap',
      timeMs,
      lane,
    });
    const manifestPath = join(rootPath, 'data', 'manifest.json');
    await writeFile(
      manifestPath,
      (await readFile(manifestPath, 'utf8')).replace('"gameEndMs":30000', '"gameEndMs":5000'),
    );
    const baselineDir = await writeVariant('baseline', [tap(1000, 0)]);
    await writeChart(baselineDir, 4, 'expert', [tap(1200, 0), tap(4700, 1)], SONG_KEY, 200);
    const candidateDir = await writeVariant('candidate', [tap(1000, 0), tap(4500, 1)]);
    const truthPath = join(rootPath, 'truth');
    await mkdir(truthPath);
    await writeFile(
      join(truthPath, `${SONG_KEY}.json`),
      JSON.stringify({
        songKey: SONG_KEY,
        youtubeVideoId: `vid-${SONG_KEY}`,
        source: 'hand annotation',
        attacksMs: [1000, 4500],
      }),
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out')}/`);
    const matchedIn = async (startMs: number) => {
      await measureSeedCharts({
        dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
        featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
        variants: [
          {
            label: 'baseline',
            dataDir: pathToFileURL(`${baselineDir}/`),
          },
          {
            label: 'candidate',
            dataDir: pathToFileURL(`${candidateDir}/`),
          },
        ],
        outDir,
        laneCounts: [4],
        difficulties: ['expert'],
        range: {
          startMs,
          endMs: 4500,
          isEndIncluded: true,
        },
        songKeys: [SONG_KEY],
        attackTruthDir: pathToFileURL(`${truthPath}/`),
        baseVariant: 'baseline',
      });
      return parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'))
        .filter((row) => row['comparison'] === 'matched')
        .map((row) => [row['variant'], row['startMs'], row['endMs'], row['notes'], row['truthF1']])
        .toSorted();
    };

    expect(await matchedIn(4000)).toEqual([
      ['baseline', '4000', '4500', '1', '1.000'],
      ['candidate', '4000', '4500', '1', '1.000'],
    ]);
    expect(await matchedIn(4500)).toEqual([
      ['baseline', '4500', '4500', '1', '1.000'],
      ['candidate', '4500', '4500', '1', '1.000'],
    ]);
  });

  it('does not count a note before the onset envelope start as on an onset', async () => {
    await writeFile(
      join(rootPath, 'envelopes', `${SONG_KEY}.json`),
      JSON.stringify({
        songKey: SONG_KEY,
        audioSha256: 'abc',
        startMs: 1000,
        hopMs: ENVELOPE_HOP_MS,
        values: Array.from({ length: ENVELOPE_LENGTH }, () => 1),
      }),
    );
    const earlyDir = await writeVariant('early', [
      {
        type: 'tap',
        timeMs: 100,
        lane: 0,
      },
    ]);
    const outDir = pathToFileURL(`${join(rootPath, 'out-early')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'early',
          dataDir: pathToFileURL(`${earlyDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
      envelopesDir: pathToFileURL(`${join(rootPath, 'envelopes')}/`),
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    expect(rows.find((row) => row['variant'] === 'early')).toMatchObject({
      envelopePrecision: '0.000',
    });
  });

  it('scores onset recall only on envelope peaks inside the game range of the chart time', async () => {
    const manifestPath = join(rootPath, 'data', 'manifest.json');
    await writeFile(
      manifestPath,
      (await readFile(manifestPath, 'utf8')).replaceAll('"gameStartMs":0', '"gameStartMs":1000'),
    );
    await writeFile(
      join(rootPath, 'envelopes', `${SONG_KEY}.json`),
      JSON.stringify({
        songKey: SONG_KEY,
        audioSha256: 'abc',
        startMs: 0,
        hopMs: ENVELOPE_HOP_MS,
        values: Array.from({ length: ENVELOPE_LENGTH }, (_, index) =>
          [300, 800, 1300].includes(index * ENVELOPE_HOP_MS) ? 1 : 0,
        ),
      }),
    );
    const startDir = await writeVariant('start', []);
    await writeChart(
      startDir,
      4,
      'expert',
      [
        {
          type: 'tap',
          timeMs: 1000,
          lane: 0,
        },
        {
          type: 'tap',
          timeMs: 1500,
          lane: 1,
        },
      ],
      SONG_KEY,
      200,
    );
    const outDir = pathToFileURL(`${join(rootPath, 'out-start')}/`);

    await measureSeedCharts({
      dataDir: pathToFileURL(`${join(rootPath, 'data')}/`),
      featuresDir: pathToFileURL(`${join(rootPath, 'features')}/`),
      variants: [
        {
          label: 'start',
          dataDir: pathToFileURL(`${startDir}/`),
        },
      ],
      outDir,
      laneCounts: [4],
      difficulties: ['expert'],
      range: null,
      songKeys: [SONG_KEY],
      envelopesDir: pathToFileURL(`${join(rootPath, 'envelopes')}/`),
    });

    const rows = parseCsv(await readFile(new URL('metrics.csv', outDir), 'utf8'));
    expect(rows.find((row) => row['variant'] === 'start')).toMatchObject({
      envelopePrecision: '1.000',
      envelopeRecall: '1.000',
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
