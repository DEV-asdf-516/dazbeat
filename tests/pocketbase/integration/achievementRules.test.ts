import { META } from 'pb-query';
import { createRecords } from 'pb-query/sdk';
import type { RecordModel } from 'pocketbase';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AchievementMark } from '../../../src/data/achievements.js';
import type { Zodiac } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import {
  ACHIEVEMENTS,
  EARNED_ACHIEVEMENTS,
  EARNED_CHART_MARKS,
  EARNED_SONG_MARKS,
  PLAY_RESULTS,
} from '../../../src/pbSchema.js';
import type { Difficulty } from '../../../src/rhythm/types.js';
import { createTempDir, removeTempDir, startPocketBase } from './pocketBaseServer.js';
import type { PocketBaseServer } from './pocketBaseServer.js';
import {
  createChart,
  createSong,
  createUser,
  excludeLoopbackFromRateLimits,
  fakeChartData,
  findAlbumId,
} from './testData.js';
import type { TestUser } from './testData.js';

interface PublishedChart {
  readonly songId: string;
  readonly constellation: Zodiac;
  readonly record: RecordModel;
}

interface SongOptions {
  readonly constellation?: Zodiac;
  readonly album?: string;
}

interface ProfileResponse {
  readonly stats: Record<string, number>;
  readonly achievements: {
    readonly definition: { readonly key: string };
    readonly current: number;
    readonly target: number;
  }[];
  readonly newAchievements: string[];
}

let dataDir: string;
let server: PocketBaseServer;
let player: TestUser;
let playerCount = 0;
let songCount = 0;

async function publishSong(
  charts: readonly (readonly [difficulty: Difficulty, laneCount?: number])[],
  { constellation = 'aries', album = '' }: SongOptions = {},
): Promise<PublishedChart[]> {
  songCount += 1;
  const key = `rules-${songCount}`;
  const song = await createSong(server.superuser, key, 5_000, {
    constellation,
    album,
  });
  const published: PublishedChart[] = [];
  for (const [difficulty, laneCount = 4] of charts) {
    published.push({
      songId: song.id,
      constellation,
      record: await createChart(
        server.superuser,
        song.id,
        difficulty,
        fakeChartData(key, difficulty, 1_000, laneCount),
        laneCount,
      ),
    });
  }
  return published;
}

async function publishEasySongs(count: number, options?: SongOptions): Promise<PublishedChart[]> {
  const charts: PublishedChart[] = [];
  for (let index = 0; index < count; index += 1) {
    charts.push(...(await publishSong([['easy']], options)));
  }
  return charts;
}

async function storeMarks(
  kind: AchievementMark,
  charts: readonly PublishedChart[],
  overrides: { readonly constellation?: Zodiac; readonly chartRevision?: string } = {},
): Promise<void> {
  for (const { songId, constellation, record } of charts) {
    await server.superuser.collection(EARNED_CHART_MARKS[META].name).create({
      user: player.id,
      kind,
      song: songId,
      difficulty: String(record['difficulty']),
      chart: record.id,
      chartRevision: String(record['revision']),
      constellation,
      source: 'play',
      ...overrides,
    });
  }
}

async function storePlays(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await server.superuser.collection(PLAY_RESULTS[META].name).create({
      user: player.id,
      session: `session-${player.id}-${index}`,
      song: 'playedsong',
      chart: 'playedchart',
      difficulty: 'easy',
      laneCount: 4,
      chartRevision: 'played',
      constellation: 'aries',
      score: 100_000,
      accuracy: 0.5,
      maxCombo: 1,
      counts: {
        perfect: 1,
        great: 0,
        good: 0,
        bad: 0,
        miss: 1,
      },
      reviewStatus: 'approved',
      achievedAt: new Date().toISOString(),
    });
  }
}

async function storeEarned(...achievements: readonly string[]): Promise<void> {
  for (const achievement of achievements) {
    await server.superuser.collection(EARNED_ACHIEVEMENTS[META].name).create({
      user: player.id,
      achievement,
    });
  }
}

async function storeSongMark(song: string, kind: AchievementMark): Promise<void> {
  await server.superuser.collection(EARNED_SONG_MARKS[META].name).create({
    user: player.id,
    song,
    kind,
  });
}

function findSongMarks(): Promise<{ song: string; kind: string }[]> {
  return createRecords(server.superuser)
    .select(EARNED_SONG_MARKS.song, EARNED_SONG_MARKS.kind)
    .from(EARNED_SONG_MARKS)
    .where(EARNED_SONG_MARKS.user.eq(player.id))
    .fetchAll();
}

function getProfile(): Promise<ProfileResponse> {
  return player.client.send<ProfileResponse>('/api/dazbeat/me/profile', { method: 'GET' });
}

function progressOf(profile: ProfileResponse, key: string): { current: number; target: number } {
  const { current, target } = requireDefined(
    profile.achievements.find(({ definition }) => definition.key === key),
    'The profile does not list the achievement',
    key,
  );
  return {
    current,
    target,
  };
}

beforeAll(async () => {
  dataDir = await createTempDir('achievement-rules');
  server = await startPocketBase({ dataDir });
  await excludeLoopbackFromRateLimits(server.superuser);
});

afterAll(async () => {
  await server.stop();
  await removeTempDir(dataDir);
});

beforeEach(async () => {
  const songs = await server.superuser.collection('songs').getFullList();
  for (const song of songs) {
    await server.superuser.collection('songs').delete(song.id);
  }
  playerCount += 1;
  player = await createUser(server, `rules${playerCount}@example.com`);
});

describe('achievement targets', () => {
  it.each([
    [2, false],
    [3, true],
  ])('PLAY_3 with %i plays: %s', async (count, isEarned) => {
    await storePlays(count);

    const { newAchievements } = await getProfile();

    expect(newAchievements.includes('PLAY_3')).toBe(isEarned);
  });

  it.each([
    ['clear', 4, 'CLEAR_5_SONGS', false],
    ['clear', 5, 'CLEAR_5_SONGS', true],
    ['s', 4, 'S_5_CHARTS', false],
    ['s', 5, 'S_5_CHARTS', true],
  ] as const)('%s on %i songs for %s: %s', async (kind, count, key, isEarned) => {
    await storeMarks(kind, await publishEasySongs(count));

    const { newAchievements } = await getProfile();

    expect(newAchievements.includes(key)).toBe(isEarned);
  });

  it.each([
    [2, false],
    [3, true],
  ])('SONG_ALL_CLEAR_3 with %i song marks: %s', async (count, isEarned) => {
    for (let index = 0; index < count; index += 1) {
      await storeSongMark(`marked${index}`, 'clear');
    }

    const { newAchievements } = await getProfile();

    expect(newAchievements.includes('SONG_ALL_CLEAR_3')).toBe(isEarned);
  });

  it.each([
    [2, false],
    [3, true],
  ])('ZODIAC_VISIT_3 with %i zodiacs: %s', async (count, isEarned) => {
    for (const constellation of (['aries', 'taurus', 'gemini'] as const).slice(0, count)) {
      await storeMarks('clear', await publishSong([['easy']], { constellation }));
    }

    const { newAchievements } = await getProfile();

    expect(newAchievements.includes('ZODIAC_VISIT_3')).toBe(isEarned);
  });

  it('counts only expert charts for expert achievements', async () => {
    await storeMarks('clear', [
      ...(await publishSong([['expert']])),
      ...(await publishSong([['hard']])),
      ...(await publishSong([['hard']])),
    ]);

    const profile = await getProfile();

    expect(profile.newAchievements).toContain('EXPERT_CLEAR');
    expect(progressOf(profile, 'EXPERT_5_CHARTS')).toEqual({
      current: 1,
      target: 5,
    });
  });

  it('counts plays below clear only for play achievements', async () => {
    await publishEasySongs(1);
    await storePlays(1);

    expect((await getProfile()).newAchievements).toEqual(['FIRST_FINISH']);
  });

  it('caps the progress at the target', async () => {
    await storePlays(12);

    expect(progressOf(await getProfile(), 'PLAY_10')).toEqual({
      current: 10,
      target: 10,
    });
  });

  it('does not grant achievements already earned', async () => {
    await storePlays(3);
    await storeEarned('FIRST_FINISH');

    expect((await getProfile()).newAchievements).toEqual(['PLAY_3']);
  });

  it('reports stats by distinct songs and charts regardless of lane count and revision', async () => {
    const [easy, hardFourKey, hardSixKey] = await publishSong([['easy'], ['hard'], ['hard', 6]]);
    const other = await publishSong([['easy']], { constellation: 'leo' });
    const charts = [easy, hardFourKey, hardSixKey].map((chart) =>
      requireDefined(chart, 'Missing published chart'),
    );
    await storePlays(7);
    await storeMarks('clear', [...charts, ...other]);
    await storeMarks('s', charts.slice(0, 1));
    await storeMarks('s', charts.slice(0, 1), { chartRevision: 'old' });
    await storeMarks('fc', charts.slice(1));

    const profile = await getProfile();

    expect(profile.stats).toEqual({
      playCount: 7,
      clearedSongCount: 2,
      sChartCount: 1,
      fullComboChartCount: 1,
      allPerfectChartCount: 0,
    });
    expect(progressOf(profile, 'FC_5_CHARTS')).toEqual({
      current: 1,
      target: 5,
    });
  });
});

describe('zodiac completion', () => {
  it('cannot complete a zodiac without target songs', async () => {
    await publishEasySongs(1, { constellation: 'leo' });

    const profile = await getProfile();

    expect(profile.newAchievements).not.toContain('ZODIAC_ARIES');
    expect(progressOf(profile, 'ZODIAC_ARIES')).toEqual({
      current: 0,
      target: 0,
    });
  });

  it('completes with one difficulty per song that has charts and chains the zodiac stage', async () => {
    await publishSong([]);
    await storeMarks('clear', [
      ...(await publishSong([['easy']])),
      ...(await publishSong([['expert']])),
    ]);

    const profile = await getProfile();

    expect(profile.newAchievements).toEqual(
      expect.arrayContaining(['ZODIAC_ARIES', 'ZODIAC_1_COMPLETE']),
    );
    expect(progressOf(profile, 'ZODIAC_3_COMPLETE')).toEqual({
      current: 1,
      target: 3,
    });
  });

  it('lowers the completion when a song is added but keeps the earned achievement', async () => {
    const [old] = await publishEasySongs(2);
    await storeMarks('s', [requireDefined(old, 'Missing published chart')]);
    await storeEarned('ZODIAC_ARIES_S');

    const profile = await getProfile();

    expect(profile.newAchievements).not.toContain('ZODIAC_ARIES_S');
    expect(progressOf(profile, 'ZODIAC_ARIES_S')).toEqual({
      current: 1,
      target: 2,
    });
  });

  it('judges by the current constellation after a reassignment', async () => {
    await storeMarks('fc', await publishEasySongs(1, { constellation: 'leo' }), {
      constellation: 'aries',
    });

    const { newAchievements } = await getProfile();

    expect(newAchievements).toContain('ZODIAC_LEO_FC');
    expect(newAchievements).not.toContain('ZODIAC_ARIES_FC');
  });

  it('does not count a mark on an old revision', async () => {
    await storeMarks('ap', await publishEasySongs(1), { chartRevision: 'old' });

    const { newAchievements } = await getProfile();

    expect(newAchievements).not.toContain('ZODIAC_ARIES_AP');
    expect(newAchievements).toContain('FIRST_AP');
  });

  it('counts earned crests and crests granted at once for the zodiac stage', async () => {
    await storeEarned('ZODIAC_LEO');
    for (const constellation of ['taurus', 'gemini'] as const) {
      await storeMarks('clear', await publishSong([['easy']], { constellation }));
    }

    const { newAchievements } = await getProfile();

    expect(newAchievements).toEqual(
      expect.arrayContaining([
        'ZODIAC_TAURUS',
        'ZODIAC_GEMINI',
        'ZODIAC_1_COMPLETE',
        'ZODIAC_3_COMPLETE',
      ]),
    );
  });

  it('does not count a retired crest for the zodiac stage', async () => {
    const crest = await createRecords(server.superuser)
      .select(ACHIEVEMENTS.id)
      .from(ACHIEVEMENTS)
      .where(ACHIEVEMENTS.key.eq('ZODIAC_ARIES'))
      .fetchOne();
    const achievements = server.superuser.collection(ACHIEVEMENTS[META].name);
    await storeMarks('clear', await publishEasySongs(1));
    await achievements.update(crest.id, { retired: true });
    try {
      const profile = await getProfile();

      expect(profile.newAchievements).not.toContain('ZODIAC_ARIES');
      expect(progressOf(profile, 'ZODIAC_1_COMPLETE')).toEqual({
        current: 0,
        target: 1,
      });
    } finally {
      await achievements.update(crest.id, { retired: false });
    }
  });
});

describe('song marks', () => {
  it('combine lane counts to cover every offered difficulty', async () => {
    const charts = await publishSong([['easy'], ['hard', 6]]);
    await storeMarks('clear', charts);

    const { newAchievements } = await getProfile();

    expect(await findSongMarks()).toEqual([
      expect.objectContaining({
        song: charts[0]?.songId,
        kind: 'clear',
      }),
    ]);
    expect(newAchievements).toContain('ALL_DIFFICULTIES_CLEAR');
  });

  it('require a current-revision mark on every offered difficulty', async () => {
    const [easy, hard] = await publishSong([['easy'], ['hard']]);
    await storeMarks('clear', [requireDefined(easy, 'Missing published chart')]);
    await storeMarks('clear', [requireDefined(hard, 'Missing published chart')], {
      chartRevision: 'old',
    });

    await getProfile();

    expect(await findSongMarks()).toEqual([]);
  });

  it('are kept and not recorded again', async () => {
    const charts = await publishSong([['easy'], ['hard']]);
    await storeMarks('s', charts);
    await storeSongMark(requireDefined(charts[0], 'Missing published chart').songId, 's');
    await storeSongMark('gone', 'clear');

    const { newAchievements } = await getProfile();

    expect(await findSongMarks()).toHaveLength(2);
    expect(newAchievements).toContain('ALL_DIFFICULTIES_CLEAR');
  });

  it('do not grant or report a retired achievement', async () => {
    await storeMarks('s', await publishSong([['easy'], ['hard']]));

    const profile = await getProfile();

    expect((await findSongMarks()).map(({ kind }) => kind)).toEqual(['s']);
    expect(profile.newAchievements).not.toContain('SONG_ALL_S_1');
    expect(profile.achievements.map(({ definition }) => definition.key)).not.toContain(
      'SONG_ALL_S_1',
    );
    expect(profile.newAchievements).toContain('ZODIAC_ARIES_S');
  });
});

describe('album achievements', () => {
  let album: string;

  beforeAll(async () => {
    album = await findAlbumId(server.superuser, 'nemuranaiYume');
  });

  it('stay unmet until the last target song is cleared', async () => {
    const charts = await publishEasySongs(3, { album });
    await storeMarks('clear', charts.slice(0, 2));

    const missingLast = await getProfile();

    expect(missingLast.newAchievements).not.toContain('ALBUM_NEMURANAI_YUME_CLEAR');
    expect(progressOf(missingLast, 'ALBUM_NEMURANAI_YUME_CLEAR')).toEqual({
      current: 2,
      target: 3,
    });
    await storeMarks('clear', charts.slice(2));
    expect((await getProfile()).newAchievements).toContain('ALBUM_NEMURANAI_YUME_CLEAR');
  });

  it('count S and FULL COMBO from different difficulties of the same song', async () => {
    for (let index = 0; index < 2; index += 1) {
      const charts = await publishSong([['easy'], ['hard']], { album });
      await storeMarks('s', charts.slice(0, 1));
      await storeMarks('fc', charts.slice(1));
    }

    const { newAchievements } = await getProfile();

    expect(newAchievements).toEqual(
      expect.arrayContaining(['ALBUM_NEMURANAI_YUME_S', 'ALBUM_NEMURANAI_YUME_FC']),
    );
    expect(newAchievements).not.toContain('ALBUM_NEMURANAI_YUME_CLEAR');
  });

  it('do not count a target song with only an old revision mark', async () => {
    const charts = await publishEasySongs(2, { album });
    await storeMarks('clear', charts.slice(0, 1), { chartRevision: 'old' });
    await storeMarks('clear', charts.slice(1));

    const profile = await getProfile();

    expect(profile.newAchievements).not.toContain('ALBUM_NEMURANAI_YUME_CLEAR');
    expect(progressOf(profile, 'ALBUM_NEMURANAI_YUME_CLEAR')).toEqual({
      current: 1,
      target: 2,
    });
  });

  it('count only the published album songs that have charts', async () => {
    const [unpublished, published] = await publishEasySongs(2, { album });
    await publishSong([], { album });
    const withdrawn = requireDefined(unpublished, 'Missing published chart');
    await server.superuser.collection('songs').update(withdrawn.songId, { isPublished: false });
    await storeMarks('clear', [withdrawn, requireDefined(published, 'Missing published chart')]);

    const profile = await getProfile();

    expect(profile.newAchievements).toContain('ALBUM_NEMURANAI_YUME_CLEAR');
    expect(progressOf(profile, 'ALBUM_NEMURANAI_YUME_CLEAR')).toEqual({
      current: 1,
      target: 1,
    });
  });

  it('stay unmet while no song is assigned to the album', async () => {
    const profile = await getProfile();

    expect(profile.newAchievements).toEqual([]);
    expect(progressOf(profile, 'ALBUM_NEMURANAI_YUME_CLEAR')).toEqual({
      current: 0,
      target: 0,
    });
  });

  it('come with the rhythm and zodiac achievements of the same marks in catalog order', async () => {
    await storeMarks(
      'clear',
      await publishEasySongs(2, {
        album,
        constellation: 'leo',
      }),
    );

    expect((await getProfile()).newAchievements).toEqual([
      'FIRST_CLEAR',
      'ALL_DIFFICULTIES_CLEAR',
      'ZODIAC_LEO',
      'ZODIAC_1_COMPLETE',
      'ALBUM_NEMURANAI_YUME_CLEAR',
    ]);
  });
});
