import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { patchLocalCharts } from '../../../../pocketbase/seed/chartgen/patchLocalCharts.js';

interface ChartRecord {
  id: string;
  songKey: string;
  laneCount: number;
  difficulty: string;
  level: number;
  data: unknown;
}

interface PatchRequest {
  recordId: string;
  body: unknown;
}

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const LOCAL_ENV = {
  VITE_POCKETBASE_URL: 'http://127.0.0.1:8090',
  PB_SUPERUSER_EMAIL: 'admin@example.com',
  PB_SUPERUSER_PASSWORD: 'test-pass',
};

const SEED_LEVELS = {
  easy: 1,
  expert: 4.5,
};

let dataDirPath: string;

function seedChart(key: string, difficulty: string) {
  return {
    songId: key,
    difficulty,
    laneCount: 4,
    offsetMs: 0,
    notes: [
      {
        type: 'tap',
        timeMs: 1000,
        lane: 0,
      },
      {
        type: 'hold',
        timeMs: 2000,
        endTimeMs: 3000,
        lane: 3,
      },
    ],
  };
}

function reorderedChart(key: string, difficulty: string) {
  return {
    notes: [
      {
        lane: 0,
        timeMs: 1000,
        type: 'tap',
      },
      {
        lane: 3,
        endTimeMs: 3000,
        timeMs: 2000,
        type: 'hold',
      },
    ],
    offsetMs: 0,
    laneCount: 4,
    difficulty,
    songId: key,
  };
}

function staleChart(key: string, difficulty: string) {
  return {
    ...seedChart(key, difficulty),
    notes: [
      {
        type: 'tap',
        timeMs: 1500,
        lane: 1,
      },
    ],
  };
}

async function writeDataFile(relativePath: string, content: string | Uint8Array): Promise<void> {
  const target = join(dataDirPath, relativePath);
  await mkdir(join(target, '..'), { recursive: true });
  await writeFile(target, content);
}

async function writeSeed(keys: readonly string[]): Promise<void> {
  for (const key of keys) {
    await writeDataFile(`${key}/jacket.png`, PNG_BYTES);
    for (const difficulty of ['easy', 'expert']) {
      await writeDataFile(
        `${key}/charts/${difficulty}.json`,
        JSON.stringify(seedChart(key, difficulty)),
      );
    }
  }
  await writeDataFile(
    'manifest.json',
    JSON.stringify({
      version: 2,
      albums: [],
      songs: keys.map((key) => ({
        key,
        title: `Fake ${key}`,
        category: 'original',
        youtubeVideoId: `vid-${key}`,
        accentColor: 0x123456,
        constellation: 'gemini',
        releasedOn: '2026-01-02',
        gameStartMs: 0,
        gameEndMs: 10000,
        jacket: `${key}/jacket.png`,
        charts: {
          4: {
            easy: `${key}/charts/easy.json`,
            expert: `${key}/charts/expert.json`,
          },
        },
        levels: { 4: SEED_LEVELS },
      })),
    }),
  );
}

function staleRecords(key: string): ChartRecord[] {
  return [
    {
      id: `${key}-easy`,
      songKey: key,
      laneCount: 4,
      difficulty: 'easy',
      level: 2,
      data: staleChart(key, 'easy'),
    },
    {
      id: `${key}-expert`,
      songKey: key,
      laneCount: 4,
      difficulty: 'expert',
      level: 3,
      data: staleChart(key, 'expert'),
    },
  ];
}

function stubPocketBase(records: readonly ChartRecord[]) {
  const patches: PatchRequest[] = [];
  const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
    (input, init) => {
      const url = new URL(input);
      if (url.pathname === '/api/collections/_superusers/auth-with-password') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              token: 'superuser-token',
              record: {
                id: 'superuser_1',
                collectionName: '_superusers',
              },
            }),
          ),
        );
      }
      if (url.pathname === '/api/collections/charts/records' && (init?.method ?? 'GET') === 'GET') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              page: 1,
              perPage: 1000,
              totalItems: -1,
              totalPages: -1,
              items: records.map(({ songKey, ...record }) => ({
                ...record,
                expand: { song: { key: songKey } },
              })),
            }),
          ),
        );
      }
      const recordId = /^\/api\/collections\/charts\/records\/([\w-]+)$/.exec(url.pathname)?.[1];
      if (recordId !== undefined && init?.method === 'PATCH' && typeof init.body === 'string') {
        const body: unknown = JSON.parse(init.body);
        patches.push({
          recordId,
          body,
        });
        return Promise.resolve(new Response(JSON.stringify({ id: recordId })));
      }
      return Promise.resolve(new Response('not found', { status: 404 }));
    },
  );
  vi.stubGlobal('fetch', fetchMock);
  return {
    fetchMock,
    patches,
  };
}

async function patchError(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<unknown> {
  return patchLocalCharts(args, env).then(
    () => undefined,
    (reason: unknown) => reason,
  );
}

beforeEach(async () => {
  dataDirPath = await mkdtemp(join(tmpdir(), 'dazbeat-patch-charts-'));
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(dataDirPath, {
    recursive: true,
    force: true,
  });
});

describe('patchLocalCharts', () => {
  it('patches only the given song charts with the seed data and level', async () => {
    await writeSeed(['fake-a', 'fake-b']);
    const { patches } = stubPocketBase([...staleRecords('fake-a'), ...staleRecords('fake-b')]);

    await patchLocalCharts(['--data', dataDirPath, 'fake-a'], LOCAL_ENV);

    expect(patches).toEqual([
      {
        recordId: 'fake-a-easy',
        body: {
          data: seedChart('fake-a', 'easy'),
          level: SEED_LEVELS.easy,
        },
      },
      {
        recordId: 'fake-a-expert',
        body: {
          data: seedChart('fake-a', 'expert'),
          level: SEED_LEVELS.expert,
        },
      },
    ]);
  });

  it('patches every song in the manifest when no song key is given', async () => {
    await writeSeed(['fake-a', 'fake-b']);
    const { patches } = stubPocketBase([...staleRecords('fake-a'), ...staleRecords('fake-b')]);

    await patchLocalCharts(['--data', dataDirPath], LOCAL_ENV);

    expect(patches.map(({ recordId }) => recordId)).toEqual([
      'fake-a-easy',
      'fake-a-expert',
      'fake-b-easy',
      'fake-b-expert',
    ]);
  });

  it('skips charts whose data and level already match and patches when either differs', async () => {
    await writeSeed(['fake-a', 'fake-b']);
    const { patches } = stubPocketBase([
      {
        id: 'fake-a-easy',
        songKey: 'fake-a',
        laneCount: 4,
        difficulty: 'easy',
        level: SEED_LEVELS.easy,
        data: reorderedChart('fake-a', 'easy'),
      },
      {
        id: 'fake-a-expert',
        songKey: 'fake-a',
        laneCount: 4,
        difficulty: 'expert',
        level: 4,
        data: seedChart('fake-a', 'expert'),
      },
      {
        id: 'fake-b-easy',
        songKey: 'fake-b',
        laneCount: 4,
        difficulty: 'easy',
        level: SEED_LEVELS.easy,
        data: staleChart('fake-b', 'easy'),
      },
      {
        id: 'fake-b-expert',
        songKey: 'fake-b',
        laneCount: 4,
        difficulty: 'expert',
        level: SEED_LEVELS.expert,
        data: seedChart('fake-b', 'expert'),
      },
    ]);

    await patchLocalCharts(['--data', dataDirPath], LOCAL_ENV);

    expect(patches.map(({ recordId }) => recordId)).toEqual(['fake-a-expert', 'fake-b-easy']);
  });

  it('warns once and skips seed charts that have no local record', async () => {
    await writeSeed(['fake-a', 'fake-b']);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { patches } = stubPocketBase(staleRecords('fake-a').slice(0, 1));

    await patchLocalCharts(['--data', dataDirPath], LOCAL_ENV);

    expect(patches.map(({ recordId }) => recordId)).toEqual(['fake-a-easy']);
    expect(warn).toHaveBeenCalledTimes(1);
    const message: unknown = warn.mock.calls[0]?.[0];
    expect(message).toEqual(expect.stringContaining('fake-a 4K expert'));
    expect(message).toEqual(expect.stringContaining('fake-b 4K easy'));
    expect(message).toEqual(expect.stringContaining('fake-b 4K expert'));
  });

  it('rejects a non-loopback target without any request', async () => {
    await writeSeed(['fake-a']);
    const { fetchMock } = stubPocketBase(staleRecords('fake-a'));

    const error = await patchError(['--data', dataDirPath], {
      ...LOCAL_ENV,
      VITE_POCKETBASE_URL: 'https://pb.example.com',
    });

    expect(error).toBeInstanceOf(Error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a song key missing from the manifest without any request', async () => {
    await writeSeed(['fake-a']);
    const { fetchMock } = stubPocketBase(staleRecords('fake-a'));

    const error = await patchError(['--data', dataDirPath, 'fake-missing'], LOCAL_ENV);

    expect(error).toBeInstanceOf(Error);
    expect(error instanceof Error ? error.message : undefined).toContain('fake-missing');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
