import { describe, expect, it, vi } from 'vitest';
import type { YouTubePlayerHandlers } from '../../../src/audio/YouTubePlayer.js';
import type { MaintenanceWindow } from '../../../src/maintenance.js';
import type { ChartTopRank, MyChartRecord } from '../../../src/data/ranking.js';
import { ALL_SONGS_QUERY, getAvailableCharts } from '../../../src/data/songs.js';
import type {
  ChartRef,
  Song,
  SongBatch,
  SongBatchCursor,
  SongCategory,
  SongFilter,
  SongQuery,
} from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import { readMenuAction } from '../../../src/game/ui/state/menuAction.js';
import { isInRange } from '../../../src/range.js';
import { AccountRejoinBlockedError } from '../../../src/data/account.js';
import type { AuthUser } from '../../../src/data/account.js';
import { parseNickname } from '../../../src/data/nickname.js';
import { isShallowEqual } from '../../../src/shallowEqual.js';
import type { Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import type { PlayMode, SongSelectRestore } from '../../../src/game/app/sceneRoutes.js';
import { getPlayDurationMs } from '../../../src/rhythm/playTiming.js';
import { SharedSongFeeds, SongFeed } from '../../../src/game/app/SongFeed.js';
import { isControlsHelpShown } from '../../../src/game/app/controlsGuide.js';
import { SongSelectController } from '../../../src/game/songSelect/SongSelectController.js';
import {
  getChangedRegions,
  getChangedRowIndices,
  getRetryButtonView,
  getSelectedRecordView,
  getSongRow,
} from '../../../src/game/songSelect/state/songSelectState.js';
import type {
  SongRowView,
  SongSelectView,
} from '../../../src/game/songSelect/state/songSelectState.js';
import type { ChartRecords } from '../../../src/storage/chartRecords.js';
import type { SoundEffect } from '../../../src/game/ui/state/soundEffect.js';

const PAGE_SIZE = 2;
const VISIBLE_ROW_COUNT = 3;
const CATALOG_SIZE = 6;
const RELEASED_ON = '2026-05-01';
const WHEEL_STEP_PX = 100;
const RECORDS: ChartRecords = new Map([
  [
    'song-000/4k/easy',
    {
      score: 900000,
      accuracy: 0.95,
      maxCombo: 120,
    },
  ],
]);

function makeSong(
  index: number,
  category: SongCategory = 'original',
  charts: Song['charts'] = {
    4: {
      easy: {
        id: `easy-${index}`,
        level: 1,
      },
      hard: {
        id: `hard-${index}`,
        level: 1,
      },
    },
  },
): Song {
  return {
    id: `song-${String(index).padStart(3, '0')}`,
    title: `Title ${index}`,
    category,
    youtubeVideoId: 'aaaaaaaaaaa',
    jacketUrl: `https://example.test/${index}.jpg`,
    accentColor: 0x48d6e8,
    constellation: 'gemini',
    gameStartMs: 0,
    gameEndMs: 30000,
    charts,
  };
}

interface PendingCall {
  readonly query: SongQuery;
  readonly after: SongBatchCursor | null;
  readonly batch: SongBatch;
  readonly resolve: (batch?: SongBatch) => void;
  readonly reject: () => void;
}

/** 서버처럼 카테고리와 레벨 범위로 거른 곡을 커서 다음부터 잘라 주되, 응답 시점은 테스트가 정한다. 같은 게시일이라 커서는 record id 로만 갈린다. */
function createServer(songs: readonly Song[]) {
  const calls: PendingCall[] = [];
  const recordIdOf = (song: Song): string =>
    `r${String(songs.length - songs.indexOf(song)).padStart(4, '0')}`;
  const cursorOf = (song: Song): SongBatchCursor => ({
    releasedOn: RELEASED_ON,
    recordId: recordIdOf(song),
  });
  const loadBatch = (query: SongQuery, after: SongBatchCursor | null): Promise<SongBatch> => {
    const { level } = query;
    const inQuery = songs.filter(
      (song) =>
        (query.category === 'all' || song.category === query.category) &&
        (level === null ||
          getAvailableCharts(song, level.laneCount).some((chart) =>
            isInRange(chart.level, level.min, level.max),
          )),
    );
    const matched = inQuery
      .filter((song) => after === null || recordIdOf(song) < after.recordId)
      .slice(0, PAGE_SIZE);
    const last = matched.at(-1);
    const batch: SongBatch = {
      songs: matched,
      next: matched.length === PAGE_SIZE && last !== undefined ? cursorOf(last) : null,
    };
    return new Promise<SongBatch>((resolve, reject) => {
      calls.push({
        query,
        after,
        batch,
        resolve: (override) => resolve(override ?? batch),
        reject: () => reject(new Error('Request failed')),
      });
    });
  };
  return {
    calls,
    loadBatch,
    cursorOf,
  };
}

function windowRows(view: SongSelectView): SongRowView[] {
  const { state } = view;
  return Array.from({ length: state.visibleRowCount }, (_, slot) =>
    getSongRow(state, state.topIndex + slot),
  );
}

async function settle(
  call: PendingCall | undefined,
  kind: 'resolve' | 'reject' = 'resolve',
  batch?: SongBatch,
) {
  const pending = requireDefined(call, 'Missing call');
  if (kind === 'resolve') {
    pending.resolve(batch);
  } else {
    pending.reject();
  }
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

interface FakePlayer {
  readonly videoId: string;
  readonly handlers: YouTubePlayerHandlers;
  readonly videoLoads: { readonly videoId: string; readonly fromSec: number }[];
  readonly playsSec: number[];
  readonly volumes: number[];
  pauseCount: number;
  isDestroyed: boolean;
  load(videoId: string, fromSec: number): void;
  requestPlay(fromSec: number): void;
  setVolume(volume: number): void;
  pause(): void;
  destroy(): void;
}

interface PendingLoad {
  readonly resolve: () => void;
  readonly reject: () => void;
}

/** API 로드 완료 시점과 시계는 테스트가 정한다. */
function createPreview(volume: number) {
  const loads: PendingLoad[] = [];
  const players: FakePlayer[] = [];
  const clock = { nowMs: 0 };
  const control = { isCreateFailing: false };
  return {
    loads,
    players,
    clock,
    control,
    ports: {
      players: {
        loadApi: () =>
          new Promise<void>((resolve, reject) => {
            loads.push({
              resolve,
              reject: () => reject(new Error('Load failed')),
            });
          }),
        create: (videoId: string, handlers: YouTubePlayerHandlers): FakePlayer => {
          if (control.isCreateFailing) {
            throw new Error('Create failed');
          }
          const player: FakePlayer = {
            videoId,
            handlers,
            videoLoads: [],
            playsSec: [],
            volumes: [],
            pauseCount: 0,
            isDestroyed: false,
            load: (loadedVideoId, fromSec) =>
              player.videoLoads.push({
                videoId: loadedVideoId,
                fromSec,
              }),
            requestPlay: (fromSec) => player.playsSec.push(fromSec),
            setVolume: (value) => player.volumes.push(value),
            pause: () => {
              player.pauseCount += 1;
            },
            destroy: () => {
              player.isDestroyed = true;
            },
          };
          players.push(player);
          return player;
        },
      },
      now: () => clock.nowMs,
      volume,
    },
  };
}

/** 전체 곡 목록을 아직 받지 않았다. */
function createEmptyCatalogHarness(
  songs: readonly Song[],
  laneCount: LaneCount = 4,
  random: () => number = () => 0,
  volume = 0.5,
  isSignedIn = false,
  signIn: () => Promise<AuthUser | null> = () => Promise.resolve(null),
) {
  const preview = createPreview(volume);
  const server = createServer(songs);
  const sharedFeeds = new SharedSongFeeds(server.loadBatch);
  const { catalog } = sharedFeeds;
  const created: SongFeed[] = [];
  const renders: { view: SongSelectView; previous: SongSelectView | null }[] = [];
  const plays: { chart: ChartRef; restore: SongSelectRestore }[] = [];
  const settings: SongSelectRestore[] = [];
  const rankingOpens: { chart: ChartRef; restore: SongSelectRestore }[] = [];
  const myRankingRequests: {
    resolve: (ranked: readonly ChartTopRank[]) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const sounds: SoundEffect[] = [];
  const myRecordRequests: {
    resolve: (items: readonly MyChartRecord[]) => void;
    reject: (error: unknown) => void;
  }[] = [];
  const maintenanceLoads: ((loaded: MaintenanceWindow | null) => void)[] = [];
  const wallClock = { nowMs: 0 };
  let localRecordReads = 0;
  let mainExits = 0;
  let profileOpens = 0;
  let accountRenders = 0;
  let controller: SongSelectController | undefined;
  const open = (
    restore?: SongSelectRestore,
    feeds: 'fake' | 'shared' = 'fake',
    mode: PlayMode = 'standard',
  ): SongSelectController => {
    controller = new SongSelectController(
      {
        feeds:
          feeds === 'shared'
            ? sharedFeeds
            : {
                catalog,
                create: (query) => {
                  if (isShallowEqual(query, ALL_SONGS_QUERY)) {
                    return catalog;
                  }
                  const feed = new SongFeed(query, server.loadBatch);
                  created.push(feed);
                  return feed;
                },
              },
        random,
        preview: preview.ports,
        rankings: {
          isSignedIn: () => isSignedIn,
          loadMyTopRanks: () =>
            new Promise((resolve, reject) => {
              myRankingRequests.push({
                resolve,
                reject,
              });
            }),
          loadMyRecords: () =>
            new Promise((resolve, reject) => {
              myRecordRequests.push({
                resolve,
                reject,
              });
            }),
        },
        loadLocalRecords: () => {
          localRecordReads += 1;
          return RECORDS;
        },
        loadMaintenanceWindow: () =>
          new Promise((resolve) => {
            maintenanceLoads.push(resolve);
          }),
        clock: () => wallClock.nowMs,
        signIn,
      },
      {
        render: (previous, view) =>
          renders.push({
            view,
            previous,
          }),
        play: (chart, restore) =>
          plays.push({
            chart,
            restore,
          }),
        openSettings: (restore) => settings.push(restore),
        openRanking: (chart, restore) =>
          rankingOpens.push({
            chart,
            restore,
          }),
        backToMain: () => {
          mainExits += 1;
        },
        openProfile: () => {
          profileOpens += 1;
        },
        renderAccount: () => {
          accountRenders += 1;
        },
        playSound: (sound) => sounds.push(sound),
      },
      VISIBLE_ROW_COUNT,
      laneCount,
      restore,
      WHEEL_STEP_PX,
      mode,
    );
    controller.start();
    return controller;
  };
  return {
    preview,
    server,
    catalog,
    created,
    renders,
    plays,
    settings,
    rankingOpens,
    myRankingRequests,
    myRecordRequests,
    maintenanceLoads,
    wallClock,
    open,
    get localRecordReads(): number {
      return localRecordReads;
    },
    get focusSounds(): number {
      return sounds.filter((sound) => sound === 'menuFocus').length;
    },
    get clickSounds(): number {
      return sounds.filter((sound) => sound === 'click').length;
    },
    get closeSounds(): number {
      return sounds.filter((sound) => sound === 'close').length;
    },
    get mainExits(): number {
      return mainExits;
    },
    get profileOpens(): number {
      return profileOpens;
    },
    get accountRenders(): number {
      return accountRenders;
    },
    get controller(): SongSelectController {
      return requireDefined(controller, 'Not opened');
    },
    get view(): SongSelectView {
      return requireDefined(renders.at(-1)?.view, 'Nothing rendered');
    },
  };
}

/** 이미 두 페이지 이상을 받아 둔 전체 곡 목록. */
async function createHarness(
  songs: readonly Song[],
  laneCount?: LaneCount,
  random?: () => number,
  volume?: number,
  isSignedIn?: boolean,
  signIn?: () => Promise<AuthUser | null>,
) {
  const harness = createEmptyCatalogHarness(songs, laneCount, random, volume, isSignedIn, signIn);
  const { catalog, server } = harness;
  const request = catalog.requestMore();
  const loaded = songs.slice(0, CATALOG_SIZE);
  const last = loaded.at(-1);
  await settle(server.calls[0], 'resolve', {
    songs: loaded,
    next: songs.length > CATALOG_SIZE && last !== undefined ? server.cursorOf(last) : null,
  });
  await request;
  server.calls.length = 0;
  return harness;
}

function wheelSongs(
  harness: { readonly controller: Pick<SongSelectController, 'scrollByWheel'> },
  rows: number,
) {
  harness.controller.scrollByWheel(rows * WHEEL_STEP_PX, 0);
}

async function openHarness(
  songs: readonly Song[],
  laneCount: LaneCount = 4,
  random?: () => number,
) {
  const harness = await createHarness(songs, laneCount, random);
  harness.open();
  return harness;
}

function songIds(view: SongSelectView): string[] {
  return view.state.songs.map((song) => song.id);
}

function selectedId(view: SongSelectView): string | null {
  const { current } = view.state;
  return current.kind === 'song' ? current.song.id : null;
}

function difficultyOf(view: SongSelectView): Difficulty | null {
  const { current } = view.state;
  return current.kind === 'song' ? (current.chart?.difficulty ?? null) : current.difficulty;
}

const songs = Array.from({ length: 14 }, (_, index) =>
  makeSong(index, index % 2 === 0 ? 'original' : 'cover'),
);
const covers = songs.filter((song) => song.category === 'cover');
const coverIds = covers.map((song) => song.id);

describe('SongSelectController categories', () => {
  it('opens ALL with the shared catalog and no request when it already holds two windows of songs', async () => {
    const harness = await openHarness(songs);

    expect(harness.server.calls).toHaveLength(0);
    expect(harness.created).toHaveLength(0);
    expect(harness.renders).toHaveLength(1);
    expect(harness.renders[0]?.previous).toBeNull();
    expect(harness.view.state.filter).toBe('all');
    expect(songIds(harness.view)).toEqual(songs.slice(0, CATALOG_SIZE).map((song) => song.id));
    expect(selectedId(harness.view)).toBe('song-000');
    expect(harness.view.notice).toBeNull();
  });

  it('shows songs arriving on an empty catalog that was loading when opened', async () => {
    const harness = createEmptyCatalogHarness(songs);
    harness.open();

    expect(harness.view.notice).toBe('loading');
    expect(harness.server.calls).toHaveLength(1);
    expect(harness.server.calls[0]?.after).toBeNull();

    await settle(harness.server.calls[0]);

    expect(harness.view.notice).toBeNull();
    expect(songIds(harness.view)).toEqual(songs.slice(0, PAGE_SIZE).map((song) => song.id));
    expect(selectedId(harness.view)).toBe('song-000');
  });

  it('shows a failed first catalog batch and receives it again on user input and on reopening', async () => {
    const harness = createEmptyCatalogHarness(songs);
    harness.open();

    await settle(harness.server.calls[0], 'reject');

    expect(harness.view.notice).toBe('loadFailed');
    expect(harness.server.calls).toHaveLength(1);

    wheelSongs(harness, 1);

    expect(harness.server.calls).toHaveLength(2);
    expect(harness.server.calls[1]?.after).toBeNull();
    expect(harness.view.notice).toBe('loading');

    await settle(harness.server.calls[1], 'reject');
    harness.controller.close();
    harness.open();

    expect(harness.server.calls).toHaveLength(3);
    expect(harness.server.calls[2]?.after).toBeNull();

    await settle(harness.server.calls[2]);

    expect(harness.view.notice).toBeNull();
    expect(songIds(harness.view)).toEqual(songs.slice(0, PAGE_SIZE).map((song) => song.id));
  });

  it('switches ORIGINAL and COVER to new category feeds and shows the server songs as they are', async () => {
    const harness = await openHarness(songs);

    harness.controller.selectFilter('cover');

    expect(harness.created.map((feed) => feed.query)).toEqual([
      {
        category: 'cover',
        title: '',
        level: null,
      },
    ]);
    expect(
      harness.server.calls.map(({ query, after }) => ({
        query,
        after,
      })),
    ).toEqual([
      {
        query: {
          category: 'cover',
          title: '',
          level: null,
        },
        after: null,
      },
    ]);
    expect(harness.view.state.filter).toBe('cover');
    expect(harness.view.state.songs).toEqual([]);
    expect(harness.view.notice).toBe('loading');

    const served = [makeSong(100, 'original'), makeSong(101, 'cover')];
    await settle(harness.server.calls[0], 'resolve', {
      songs: served,
      next: null,
    });

    expect(harness.view.state.songs).toEqual(served);
    expect(selectedId(harness.view)).toBe('song-100');
    expect(harness.view.notice).toBeNull();

    harness.controller.cycleFilter('previous');

    expect(harness.created.map((feed) => feed.query)).toEqual([
      {
        category: 'cover',
        title: '',
        level: null,
      },
      {
        category: 'original',
        title: '',
        level: null,
      },
    ]);
    expect(harness.server.calls.at(-1)?.query).toEqual({
      category: 'original',
      title: '',
      level: null,
    });
    expect(harness.view.state.filter).toBe('original');
  });

  it('returns to the shared catalog for ALL without a new request', async () => {
    const harness = await openHarness(songs);
    harness.controller.cycleFilter('previous');
    const callCount = harness.server.calls.length;

    harness.controller.cycleFilter('next');

    expect(harness.view.state.filter).toBe('all');
    expect(harness.view.state.songs).toBe(harness.catalog.songs);
    expect(harness.created).toHaveLength(1);
    expect(harness.server.calls).toHaveLength(callCount);
  });

  it('does nothing when the current category is selected again', async () => {
    const harness = await openHarness(songs);

    harness.controller.selectFilter('all');
    expect(harness.renders).toHaveLength(1);
    expect(harness.server.calls).toHaveLength(0);

    harness.controller.selectFilter('cover');
    const renderCount = harness.renders.length;
    harness.controller.selectFilter('cover');

    expect(harness.renders).toHaveLength(renderCount);
    expect(harness.created).toHaveLength(1);
    expect(harness.server.calls).toHaveLength(1);
  });

  it('shows only the latest category when an earlier category response arrives later', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('original');
    harness.controller.selectFilter('cover');
    const renderCount = harness.renders.length;

    await settle(harness.server.calls[0]);

    expect(harness.renders).toHaveLength(renderCount);
    expect(harness.view.state.filter).toBe('cover');
    expect(harness.view.state.songs).toEqual([]);

    await settle(harness.server.calls[1]);

    expect(songIds(harness.view)).toEqual(coverIds.slice(0, PAGE_SIZE));
  });

  it('keeps the previous difficulty for the first song of the new category, even after loading', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectDifficulty('hard');

    harness.controller.selectFilter('cover');

    expect(difficultyOf(harness.view)).toBe('hard');
    await settle(harness.server.calls[0]);
    expect(selectedId(harness.view)).toBe(coverIds[0]);
    expect(difficultyOf(harness.view)).toBe('hard');

    harness.controller.selectFilter('all');
    expect(selectedId(harness.view)).toBe('song-000');
    expect(difficultyOf(harness.view)).toBe('hard');
  });
});

describe('SongSelectController notices', () => {
  it('shows loading, then a failure without retrying on its own, then retries on user input', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    expect(harness.view.notice).toBe('loading');

    await settle(harness.server.calls[0], 'reject');

    expect(harness.view.notice).toBe('loadFailed');
    expect(harness.server.calls).toHaveLength(1);

    wheelSongs(harness, 1);

    expect(harness.server.calls).toHaveLength(2);
    expect(harness.server.calls[1]?.after).toBeNull();
    expect(harness.view.notice).toBe('loading');

    await settle(harness.server.calls[1]);

    expect(harness.view.notice).toBeNull();
    expect(songIds(harness.view)).toEqual(coverIds.slice(0, PAGE_SIZE));
  });

  it('shows no songs for a category that completes empty', async () => {
    const harness = await openHarness(songs.filter((song) => song.category === 'original'));
    harness.controller.selectFilter('cover');

    await settle(harness.server.calls[0]);

    expect(harness.view.notice).toBe('noSongs');
    expect(selectedId(harness.view)).toBeNull();
  });
});

describe('SongSelectController batches', () => {
  it('requests the next batch only when fewer songs than a window are left below the window', async () => {
    const harness = await openHarness(songs);

    wheelSongs(harness, 1);
    expect(harness.view.state.topIndex).toBe(0);
    expect(harness.server.calls).toHaveLength(0);
    wheelSongs(harness, 1);

    expect(harness.view.state.topIndex).toBe(1);
    expect(harness.server.calls).toHaveLength(1);
    expect(harness.server.calls[0]?.after).toEqual(
      harness.server.cursorOf(requireDefined(songs[5], 'Missing song', 5)),
    );

    await settle(harness.server.calls[0]);

    expect(harness.view.state.songs).toHaveLength(CATALOG_SIZE + PAGE_SIZE);
    expect(selectedId(harness.view)).toBe('song-002');
    expect(harness.server.calls).toHaveLength(1);
  });

  it('shows loading more only while the next batch of a listed category is on its way', async () => {
    const harness = await openHarness(songs);

    expect(harness.view.isLoadingMore).toBe(false);

    wheelSongs(harness, CATALOG_SIZE - 1);

    expect(harness.view.isLoadingMore).toBe(true);
    expect(harness.view.notice).toBeNull();

    await settle(harness.server.calls[0]);

    expect(harness.server.calls).toHaveLength(2);
    expect(harness.view.isLoadingMore).toBe(true);

    await settle(harness.server.calls[1]);

    expect(harness.view.isLoadingMore).toBe(false);

    harness.controller.selectFilter('cover');

    expect(harness.view.notice).toBe('loading');
    expect(harness.view.isLoadingMore).toBe(false);
  });

  it('requests the next batch after a response that leaves fewer songs than a window below the window', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');

    await settle(harness.server.calls[0]);

    expect(harness.server.calls).toHaveLength(2);
    expect(harness.server.calls[1]?.after).toEqual(
      harness.server.cursorOf(requireDefined(covers[1], 'Missing cover song', 1)),
    );
  });
});

describe('SongSelectController selection', () => {
  it('selects the song in the clicked slot of the window', async () => {
    const harness = await openHarness(songs);
    wheelSongs(harness, 3);
    expect(harness.view.state.topIndex).toBe(2);

    harness.controller.selectRow(0);

    expect(selectedId(harness.view)).toBe('song-002');
    expect(harness.renders.at(-1)?.previous?.state.current).toMatchObject({ index: 3 });
  });

  it('moves the window with key and wheel moves and renders the moved window', async () => {
    const harness = await openHarness(songs);
    wheelSongs(harness, 1);
    const renderCount = harness.renders.length;

    wheelSongs(harness, 1);

    expect(harness.renders[renderCount]?.previous?.state.topIndex).toBe(0);
    expect(harness.renders[renderCount]?.view.state.topIndex).toBe(1);

    harness.controller.scrollByWheel(WHEEL_STEP_PX, 0);

    expect(selectedId(harness.view)).toBe('song-003');
    expect(harness.renders.at(-1)?.view.state.topIndex).toBe(2);
  });

  it('plays only a playable selection', async () => {
    const noChart = makeSong(200, 'cover', {});
    const harness = await openHarness([makeSong(0), noChart]);

    harness.controller.moveDifficulty('next');
    harness.controller.play();

    expect(harness.plays.map(({ chart }) => chart)).toEqual([
      {
        song: harness.catalog.songs[0],
        laneCount: 4,
        difficulty: 'hard',
        chartId: 'hard-0',
        level: 1,
      },
    ]);

    wheelSongs(harness, 1);
    harness.controller.play();
    expect(harness.plays).toHaveLength(1);

    harness.controller.selectFilter('original');
    await settle(harness.server.calls[0], 'resolve', {
      songs: [],
      next: null,
    });
    harness.controller.play();
    expect(harness.plays).toHaveLength(1);
  });

  it('plays the chart of the lane count it was opened with', async () => {
    const mixed = makeSong(300, 'original', {
      4: {
        easy: {
          id: 'easy-4k',
          level: 1,
        },
      },
      6: {
        hard: {
          id: 'hard-6k',
          level: 1,
        },
      },
    });
    const harness = await openHarness([mixed, makeSong(1)], 6);

    harness.controller.play();

    expect(harness.plays.map(({ chart }) => chart)).toEqual([
      {
        song: mixed,
        laneCount: 6,
        difficulty: 'hard',
        chartId: 'hard-6k',
        level: 1,
      },
    ]);
  });

  it('ignores play for a song without charts of its lane count', async () => {
    const harness = await openHarness([makeSong(0)], 5);

    harness.controller.play();

    expect(selectedId(harness.view)).toBe('song-000');
    expect(harness.plays).toHaveLength(0);
  });
});

describe('SongSelectController focus sound', () => {
  it('plays the focus sound once when the wheel changes the selected song', async () => {
    const harness = await openHarness(songs);

    wheelSongs(harness, 1);

    expect(selectedId(harness.view)).toBe('song-001');
    expect(harness.focusSounds).toBe(1);
  });

  it('stays silent when the wheel is blocked at the start of the list', async () => {
    const harness = await openHarness(songs);

    wheelSongs(harness, -1);

    expect(selectedId(harness.view)).toBe('song-000');
    expect(harness.focusSounds).toBe(0);
  });

  it('plays the focus sound when a clicked row changes the selected song', async () => {
    const harness = await openHarness(songs);

    harness.controller.selectRow(0);
    expect(harness.focusSounds).toBe(0);

    harness.controller.selectRow(1);
    expect(selectedId(harness.view)).toBe('song-001');
    expect(harness.focusSounds).toBe(1);
  });

  it('stays silent for selection changes other than moving or clicking a song', async () => {
    const harness = await openHarness(songs, 4, () => 0.5);
    const rendered = (): number => harness.renders.length;
    const changes = [
      () => harness.controller.moveDifficulty('next'),
      () => harness.controller.selectDifficulty('easy'),
      () => harness.controller.selectRandomSong(),
      () => harness.controller.selectFilter('cover'),
    ];

    for (const change of changes) {
      const before = rendered();
      change();
      expect(rendered()).toBeGreaterThan(before);
    }
    expect(harness.focusSounds).toBe(0);
  });
});

describe('SongSelectController click sound', () => {
  it('plays the click sound once for each filter, difficulty, random, play and settings action', async () => {
    const harness = await openHarness(songs, 4, () => 0.5);
    const actions = [
      () => harness.controller.cycleFilter('next'),
      () => harness.controller.selectFilter('all'),
      () => harness.controller.moveDifficulty('next'),
      () => harness.controller.selectDifficulty('easy'),
      () => harness.controller.selectRandomSong(),
      () => harness.controller.openSettings(),
      () => harness.controller.pointerDown('settings'),
      () => harness.controller.pointerUp('settings'),
      () => harness.controller.play(),
    ];

    actions.forEach((action) => action());

    expect(harness.clickSounds).toBe(8);
    expect(harness.settings).toHaveLength(2);
    expect(harness.plays).toHaveLength(1);
  });

  it('stays silent when the action changes nothing or is disabled', async () => {
    const harness = await openHarness([makeSong(0), makeSong(1, 'original', {})]);

    harness.controller.selectFilter('all');
    harness.controller.selectDifficulty('easy');
    harness.controller.selectRandomSong();
    wheelSongs(harness, 1);
    harness.controller.play();

    expect(harness.clickSounds).toBe(0);
    expect(harness.plays).toHaveLength(0);
  });
});

describe('SongSelectController back', () => {
  it('plays the close sound and returns to main', async () => {
    const harness = await openHarness(songs);

    harness.controller.back();

    expect(harness.closeSounds).toBe(1);
    expect(harness.mainExits).toBe(1);
    expect(harness.clickSounds).toBe(0);
  });
});

describe('SongSelectController hover', () => {
  it('renders the hovered target with the previous hover', async () => {
    const harness = await openHarness(songs);

    harness.controller.hover({
      kind: 'filter',
      filter: 'cover',
    });

    expect(harness.view.state.hover).toEqual({
      kind: 'filter',
      filter: 'cover',
    });
    expect(harness.renders.at(-1)?.previous?.state.hover).toBeNull();

    harness.controller.hover({
      kind: 'row',
      slot: 1,
    });

    expect(harness.view.state.hover).toEqual({
      kind: 'row',
      slot: 1,
    });
    expect(harness.renders.at(-1)?.previous?.state.hover).toEqual({
      kind: 'filter',
      filter: 'cover',
    });
  });

  it('renders nothing for the same target again or an unhovered target, and clears on its own out', async () => {
    const harness = await openHarness(songs);
    harness.controller.hover({
      kind: 'action',
      action: 'play',
    });
    const renderCount = harness.renders.length;

    harness.controller.hover({
      kind: 'action',
      action: 'play',
    });
    harness.controller.unhover({
      kind: 'action',
      action: 'random',
    });

    expect(harness.renders).toHaveLength(renderCount);

    harness.controller.unhover({
      kind: 'action',
      action: 'play',
    });

    expect(harness.renders).toHaveLength(renderCount + 1);
    expect(harness.view.state.hover).toBeNull();
  });

  it('plays no focus sound', async () => {
    const harness = await openHarness(songs);

    harness.controller.hover({
      kind: 'row',
      slot: 1,
    });
    harness.controller.hover({
      kind: 'difficulty',
      difficulty: 'hard',
    });
    harness.controller.unhover({
      kind: 'difficulty',
      difficulty: 'hard',
    });

    expect(harness.renders).toHaveLength(4);
    expect(harness.focusSounds).toBe(0);
  });

  it('clears a row hover when the filter change leaves that row empty', async () => {
    const harness = await openHarness(songs);
    harness.controller.hover({
      kind: 'row',
      slot: 2,
    });

    harness.controller.selectFilter('cover');

    expect(harness.view.state.songs).toEqual([]);
    expect(harness.view.state.hover).toBeNull();
  });

  it('clears a PLAY hover when the selected song has no chart', async () => {
    const harness = await openHarness([makeSong(0), makeSong(200, 'cover', {})]);
    harness.controller.hover({
      kind: 'action',
      action: 'play',
    });

    wheelSongs(harness, 1);

    expect(selectedId(harness.view)).toBe('song-200');
    expect(harness.view.state.hover).toBeNull();
  });

  it('clears a RANDOM hover when no song is left to pick', async () => {
    const harness = await openHarness(songs);
    harness.controller.hover({
      kind: 'action',
      action: 'random',
    });

    harness.controller.selectFilter('cover');

    expect(harness.view.state.hover).toBeNull();
  });

  it('keeps filter and difficulty hovers across song and filter changes', async () => {
    const harness = await openHarness(songs);
    const hovers = [
      {
        kind: 'filter',
        filter: 'original',
      },
      {
        kind: 'difficulty',
        difficulty: 'hard',
      },
    ] as const;

    for (const hover of hovers) {
      harness.controller.hover(hover);
      wheelSongs(harness, 1);
      expect(harness.view.state.hover).toEqual(hover);
      harness.controller.cycleFilter('next');
      expect(harness.view.state.hover).toEqual(hover);
    }
  });
});

describe('SongSelectController random song', () => {
  it('selects the candidate the injected random value picks and renders it with the previous state', async () => {
    const harness = await openHarness(songs.slice(0, CATALOG_SIZE), 4, () => 0.5);
    wheelSongs(harness, 1);

    harness.controller.selectRandomSong();

    expect(selectedId(harness.view)).toBe('song-003');
    const picked = harness.renders.find(({ view }) => selectedId(view) === 'song-003');
    expect(picked?.previous?.state.current).toMatchObject({ index: 1 });
    expect(harness.plays).toHaveLength(0);
  });

  it('does nothing with one playable song or less', async () => {
    const harness = await openHarness([makeSong(0), makeSong(1, 'original', {})], 4, () => 0);
    const renderCount = harness.renders.length;

    harness.controller.selectRandomSong();

    expect(harness.renders).toHaveLength(renderCount);
    expect(selectedId(harness.view)).toBe('song-000');
    expect(harness.plays).toHaveLength(0);
  });

  it('loads the remaining songs first so every song of the filter is a candidate', async () => {
    const harness = await openHarness(songs, 4, () => 0.99);

    harness.controller.selectRandomSong();
    expect(selectedId(harness.view)).toBe('song-000');
    for (let index = 0; index < harness.server.calls.length; index += 1) {
      await settle(harness.server.calls[index]);
    }

    expect(harness.catalog.status).toBe('complete');
    expect(selectedId(harness.view)).toBe('song-013');
  });

  it('drops a pending random pick when the filter changes', async () => {
    const harness = await openHarness(songs, 4, () => 0.99);

    harness.controller.selectRandomSong();
    harness.controller.selectFilter('cover');
    for (let index = 0; index < harness.server.calls.length; index += 1) {
      await settle(harness.server.calls[index]);
    }

    expect(harness.view.state.filter).toBe('cover');
    expect(selectedId(harness.view)).toBe(coverIds[0]);
  });

  it('requests the failed feed again from the RETRY button and Enter', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    await settle(harness.server.calls[0], 'reject');

    harness.controller.pointerOver('retry');
    harness.controller.pointerDown('retry');
    harness.controller.pointerUp('retry');
    expect(harness.server.calls).toHaveLength(2);

    await settle(harness.server.calls[1], 'reject');
    harness.controller.play();
    expect(harness.server.calls).toHaveLength(3);
  });

  it('does not keep the hidden RETRY hovered when the next attempt fails again', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    await settle(harness.server.calls[0], 'reject');

    harness.controller.pointerOver('retry');
    harness.controller.pointerDown('retry');
    harness.controller.pointerUp('retry');
    await settle(harness.server.calls[1], 'reject');

    expect(harness.view.notice).toBe('loadFailed');
    expect(getRetryButtonView(harness.view).isPointerOver).toBe(false);
  });

  it('does not retry a failed empty feed', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    await settle(harness.server.calls[0], 'reject');
    const renderCount = harness.renders.length;

    harness.controller.selectRandomSong();

    expect(harness.server.calls).toHaveLength(1);
    expect(harness.created[0]?.status).toBe('failed');
    expect(harness.renders).toHaveLength(renderCount);
  });
});

describe('SongSelectController ranking', () => {
  it('opens the ranking of the selected chart with one click from the button or L', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerDown('ranking');
    harness.controller.pointerUp('ranking');
    harness.controller.openRanking();

    const opened = {
      chart: {
        song: songs[0],
        laneCount: 4,
        difficulty: 'easy',
        chartId: 'easy-0',
        level: 1,
      },
      restore: {
        feed: harness.catalog,
        index: 0,
        topIndex: 0,
        songId: 'song-000',
        difficulty: 'easy',
        tabPositions: new Map(),
      },
    };
    expect(harness.rankingOpens).toEqual([opened, opened]);
    expect(harness.clickSounds).toBe(2);
  });

  it('ignores the button and L without a chart', async () => {
    const harness = await openHarness([
      makeSong(0, 'original', {
        5: {
          easy: {
            id: 'easy-5k',
            level: 1,
          },
        },
      }),
    ]);

    harness.controller.pointerDown('ranking');
    harness.controller.pointerUp('ranking');
    harness.controller.openRanking();

    expect(harness.rankingOpens).toEqual([]);
    expect(harness.clickSounds).toBe(0);
  });
});

describe('SongSelectController TOP ranks', () => {
  function rankedChart(chartId: string, rank: number): ChartTopRank {
    return {
      chartId,
      rank,
    };
  }

  function topRanksOf(view: SongSelectView): (number | null)[] {
    return windowRows(view).map((row) => (row.kind === 'song' ? row.topRank : null));
  }

  async function signedInHarness() {
    const harness = await createHarness(songs, 4, () => 0, 0.5, true);
    harness.open();
    return harness;
  }

  it('does not request my rankings when signed out', async () => {
    const harness = await openHarness(songs);

    expect(harness.myRankingRequests).toEqual([]);
  });

  it('shows TOP on the rows of the current lane count and difficulty only', async () => {
    const harness = await signedInHarness();
    expect(harness.myRankingRequests).toHaveLength(1);

    requireDefined(harness.myRankingRequests[0], 'Missing request').resolve([
      rankedChart('easy-1', 3),
      rankedChart('hard-0', 1),
    ]);
    await flush();
    expect(topRanksOf(harness.view)).toEqual([null, 3, null]);

    harness.controller.moveDifficulty('next');
    expect(topRanksOf(harness.view)).toEqual([1, null, null]);
    expect(harness.myRankingRequests).toHaveLength(1);
  });

  it('shows no TOP and warns when my rankings fail', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const harness = await signedInHarness();
    const renderCount = harness.renders.length;

    requireDefined(harness.myRankingRequests[0], 'Missing request').reject(new Error('failed'));
    await flush();

    expect(harness.renders).toHaveLength(renderCount);
    expect(topRanksOf(harness.view)).toEqual([null, null, null]);
    expect(warn).toHaveBeenCalledWith('Failed to load my top ranks', expect.any(Error));
    warn.mockRestore();
  });

  it('ignores my rankings that arrive after close', async () => {
    const harness = await signedInHarness();
    const renderCount = harness.renders.length;
    harness.controller.close();

    requireDefined(harness.myRankingRequests[0], 'Missing request').resolve([
      rankedChart('easy-0', 1),
    ]);
    await flush();

    expect(harness.renders).toHaveLength(renderCount);
  });

  it('ignores a rankings failure that arrives after close', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const harness = await signedInHarness();
    const renderCount = harness.renders.length;
    harness.controller.close();

    requireDefined(harness.myRankingRequests[0], 'Missing request').reject(new Error('failed'));
    await flush();

    expect(harness.renders).toHaveLength(renderCount);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('SongSelectController records', () => {
  const selectedRecord: MyChartRecord = {
    songId: 'song-000',
    laneCount: 4,
    difficulty: 'easy',
    score: 800000,
    accuracy: 0.9,
    maxCombo: 100,
  };

  async function signedInHarness() {
    const harness = await createHarness(songs, 4, () => 0, 0.5, true);
    harness.open();
    return harness;
  }

  function requireRequest(harness: ReturnType<typeof createEmptyCatalogHarness>, index = 0) {
    return requireDefined(harness.myRecordRequests[index], 'Missing request', index);
  }

  function retryRecords(harness: ReturnType<typeof createEmptyCatalogHarness>) {
    harness.controller.pointerOver('recordsRetry');
    harness.controller.pointerDown('recordsRetry');
    harness.controller.pointerUp('recordsRetry');
  }

  it('shows the local records from the first render when signed out', async () => {
    const harness = await openHarness(songs);

    expect(harness.localRecordReads).toBe(1);
    expect(harness.myRecordRequests).toEqual([]);
    expect(
      getSelectedRecordView(requireDefined(harness.renders[0], 'No render').view.state),
    ).toMatchObject({
      kind: 'record',
      score: 900000,
      accuracy: 0.95,
    });
  });

  it('loads my records and TOP ranks once signed in from the guest account button', async () => {
    const user: AuthUser = {
      id: 'user1',
      email: 'player@example.com',
      nickname: requireDefined(parseNickname('Star'), 'Invalid test nickname', 'Star'),
      isEditor: false,
      featuredAchievement: null,
    };
    const harness = await createHarness(
      songs,
      4,
      () => 0,
      0.5,
      false,
      () => Promise.resolve(user),
    );
    harness.open();

    harness.controller.pointerOver('accountSignIn');
    harness.controller.pointerDown('accountSignIn');
    harness.controller.pointerUp('accountSignIn');
    expect(harness.clickSounds).toBe(1);
    await flush();

    expect(harness.accountRenders).toBe(1);
    expect(harness.view.state.records).toEqual({ kind: 'loading' });
    expect(harness.view.state.hover).toBeNull();
    expect(harness.myRankingRequests).toHaveLength(1);
    expect(harness.myRecordRequests).toHaveLength(1);
  });

  it('keeps the local records when sign-in is cancelled', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerDown('accountSignIn');
    harness.controller.pointerUp('accountSignIn');
    await flush();

    expect(harness.accountRenders).toBe(0);
    expect(harness.view.state.records.kind).toBe('ready');
    expect(harness.myRecordRequests).toEqual([]);
  });

  it('renders without waiting and shows my records once they arrive when signed in', async () => {
    const harness = await signedInHarness();

    expect(harness.localRecordReads).toBe(0);
    expect(harness.myRecordRequests).toHaveLength(1);
    expect(harness.view.state.records).toEqual({ kind: 'loading' });
    expect(getSelectedRecordView(harness.view.state)).toEqual({ kind: 'hidden' });

    requireRequest(harness).resolve([selectedRecord]);
    await flush();

    expect(harness.view.state.records.kind).toBe('ready');
    expect(getSelectedRecordView(harness.view.state)).toMatchObject({
      kind: 'record',
      score: 800000,
      accuracy: 0.9,
    });
  });

  it('has no record for a chart the server does not answer when signed in', async () => {
    const harness = await signedInHarness();

    requireRequest(harness).resolve([]);
    await flush();

    expect(getSelectedRecordView(harness.view.state)).toEqual({ kind: 'none' });
  });

  it('fails, and RETRY asks again without leaving its hover behind', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const harness = await signedInHarness();

    requireRequest(harness).reject(new Error('failed'));
    await flush();
    expect(harness.view.state.records).toEqual({ kind: 'failed' });
    expect(getSelectedRecordView(harness.view.state)).toEqual({ kind: 'failed' });
    expect(warn).toHaveBeenCalledWith('Failed to load my records', expect.any(Error));

    retryRecords(harness);
    expect(harness.clickSounds).toBe(1);
    expect(harness.view.state.records).toEqual({ kind: 'loading' });
    expect(harness.view.state.hover).toBeNull();
    expect(harness.myRecordRequests).toHaveLength(2);

    requireRequest(harness, 1).resolve([selectedRecord]);
    await flush();
    expect(getSelectedRecordView(harness.view.state)).toMatchObject({ kind: 'record' });
    warn.mockRestore();
  });

  it.each([
    ['records', (request: { resolve: (items: []) => void }) => request.resolve([])],
    [
      'a failure',
      (request: { reject: (error: unknown) => void }) => request.reject(new Error('x')),
    ],
  ])('ignores %s that arrive after close', async (_case, settleRequest) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const harness = await signedInHarness();
    const renderCount = harness.renders.length;
    harness.controller.close();

    settleRequest(requireRequest(harness));
    await flush();

    expect(harness.renders).toHaveLength(renderCount);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('repaints only the rows whose record changed and the song info when records arrive', async () => {
    const harness = await signedInHarness();

    requireRequest(harness).resolve([
      {
        ...selectedRecord,
        songId: 'song-001',
      },
    ]);
    await flush();

    const { previous, view } = requireDefined(harness.renders.at(-1), 'No render');
    const regions = getChangedRegions(previous, view);
    expect(regions).toEqual(expect.arrayContaining(['rows', 'songInfo']));
    (['jacket', 'filterTabs', 'notice', 'actions'] as const).forEach((region) =>
      expect(regions).not.toContain(region),
    );
    expect(getChangedRowIndices(previous, view)).toEqual([1]);
  });

  it('keeps the records when the filter changes', async () => {
    const harness = await signedInHarness();
    requireRequest(harness).resolve([selectedRecord]);
    await flush();
    const { records } = harness.view.state;

    harness.controller.selectFilter('cover');

    expect(harness.view.state.filter).toBe('cover');
    expect(harness.view.state.records).toBe(records);
    expect(harness.myRecordRequests).toHaveLength(1);
  });
});

describe('SongSelectController close', () => {
  it('ignores responses after closing', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    const renderCount = harness.renders.length;

    harness.controller.close();
    await settle(harness.server.calls[0]);

    expect(harness.renders).toHaveLength(renderCount);
  });
});

/** 곡 선택을 닫고 받은 복원 정보로 새 컨트롤러를 열어, 그 사이 요청 수를 돌려준다. */
function reopen(harness: ReturnType<typeof createEmptyCatalogHarness>, restore: SongSelectRestore) {
  harness.controller.close();
  const callCount = harness.server.calls.length;
  const createdCount = harness.created.length;
  const renderCount = harness.renders.length;
  const controller = harness.open(restore);
  return {
    controller,
    requestCount: harness.server.calls.length - callCount,
    createdCount: harness.created.length - createdCount,
    renderCount: harness.renders.length - renderCount,
  };
}

function requireRestore(restore: SongSelectRestore | undefined): SongSelectRestore {
  return requireDefined(restore, 'Missing restore');
}

describe('SongSelectController restore', () => {
  it('restores the song, difficulty and window after moving down the list without requests', async () => {
    const harness = await openHarness(songs);
    wheelSongs(harness, 4);
    await settle(harness.server.calls[0]);
    wheelSongs(harness, 3);
    harness.controller.moveDifficulty('next');

    harness.controller.play();

    const restore = requireRestore(harness.plays[0]?.restore);
    expect(restore).toEqual({
      feed: harness.catalog,
      index: 7,
      topIndex: 5,
      songId: 'song-007',
      difficulty: 'hard',
      tabPositions: new Map(),
    });

    const reopened = reopen(harness, restore);

    expect(reopened.requestCount).toBe(0);
    expect(reopened.createdCount).toBe(0);
    expect(reopened.renderCount).toBe(1);
    expect(harness.renders.at(-1)?.previous).toBeNull();
    expect(harness.view.state.filter).toBe('all');
    expect(harness.view.state.songs).toBe(harness.catalog.songs);
    expect(selectedId(harness.view)).toBe('song-007');
    expect(difficultyOf(harness.view)).toBe('hard');
    expect(harness.view.state.topIndex).toBe(5);
  });

  it('restores the COVER feed and its category from settings', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    await settle(harness.server.calls[0]);
    await settle(harness.server.calls[1]);
    wheelSongs(harness, 2);

    harness.controller.openSettings();

    const restore = requireRestore(harness.settings[0]);
    const coverFeed = harness.created[0];
    expect(restore).toEqual({
      feed: coverFeed,
      index: 2,
      topIndex: 1,
      songId: coverIds[2],
      difficulty: 'easy',
      tabPositions: new Map([
        [
          'all',
          {
            index: 0,
            topIndex: 0,
            songId: 'song-000',
          },
        ],
      ]),
    });

    const reopened = reopen(harness, restore);

    expect(reopened.requestCount).toBe(0);
    expect(reopened.createdCount).toBe(0);
    expect(harness.view.state.filter).toBe('cover');
    expect(songIds(harness.view)).toEqual(coverIds.slice(0, 4));
    expect(selectedId(harness.view)).toBe(coverIds[2]);
  });

  it('selects the song at the nearest position when the restored song is not in the feed', async () => {
    const harness = await openHarness(songs);

    reopen(harness, {
      feed: harness.catalog,
      index: 99,
      topIndex: 0,
      songId: 'missing',
      difficulty: 'hard',
      tabPositions: new Map(),
    });

    expect(selectedId(harness.view)).toBe('song-005');
    expect(difficultyOf(harness.view)).toBe('hard');
  });

  it('opens settings with no song from an empty list and shows its notice on restore', async () => {
    const harness = await openHarness(songs);
    harness.controller.moveDifficulty('next');
    harness.controller.selectFilter('original');
    await settle(harness.server.calls[0], 'resolve', {
      songs: [],
      next: null,
    });

    harness.controller.openSettings();

    const restore = requireRestore(harness.settings[0]);
    expect(restore).toEqual({
      feed: harness.created[0],
      index: 0,
      topIndex: 0,
      songId: null,
      difficulty: 'hard',
      tabPositions: new Map([
        [
          'all',
          {
            index: 0,
            topIndex: 0,
            songId: 'song-000',
          },
        ],
      ]),
    });

    const reopened = reopen(harness, restore);

    expect(reopened.requestCount).toBe(0);
    expect(harness.view.state.filter).toBe('original');
    expect(harness.view.state.current).toEqual({
      kind: 'none',
      difficulty: 'hard',
    });
    expect(harness.view.notice).toBe('noSongs');
  });

  it('shows the failure of a restored failed feed and retries on user input', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    await settle(harness.server.calls[0], 'reject');
    harness.controller.openSettings();

    const reopened = reopen(harness, requireRestore(harness.settings[0]));

    expect(reopened.requestCount).toBe(0);
    expect(harness.view.notice).toBe('loadFailed');

    const callCount = harness.server.calls.length;
    wheelSongs(reopened, 1);
    expect(harness.server.calls).toHaveLength(callCount + 1);
    await settle(harness.server.calls.at(-1));
    expect(songIds(harness.view)).toEqual(coverIds.slice(0, 2));
  });

  it('restores the difficulty the result screen replaced', async () => {
    const harness = await openHarness(songs);
    wheelSongs(harness, 1);
    harness.controller.play();
    const restore = requireRestore(harness.plays[0]?.restore);

    reopen(harness, {
      ...restore,
      difficulty: 'hard',
    });

    expect(selectedId(harness.view)).toBe('song-001');
    expect(difficultyOf(harness.view)).toBe('hard');
  });

  it('opens without a restore at ALL and the first song', async () => {
    const harness = await openHarness(songs);
    harness.controller.selectFilter('cover');
    harness.controller.close();

    harness.open();

    expect(harness.view.state.filter).toBe('all');
    expect(selectedId(harness.view)).toBe('song-000');
  });
});

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

const previewSongs = songs.map((song, index): Song => ({
  ...song,
  youtubeVideoId: `video-${index}`,
  gameStartMs: 5000,
  gameEndMs: 60000,
}));

function tickAt(harness: ReturnType<typeof createEmptyCatalogHarness>, nowMs: number) {
  harness.preview.clock.nowMs = nowMs;
  harness.controller.tick();
}

function requirePlayer(
  harness: ReturnType<typeof createEmptyCatalogHarness>,
  index: number,
): FakePlayer {
  return requireDefined(harness.preview.players[index], 'Missing player');
}

/** 지금 포커스 곡의 시도를 nowMs 에 시작해 플레이어 준비까지 진행한다. */
async function readyPreview(harness: ReturnType<typeof createEmptyCatalogHarness>, nowMs: number) {
  tickAt(harness, nowMs);
  requireDefined(harness.preview.loads.at(-1), 'Missing load').resolve();
  await flush();
  const player = requireDefined(harness.preview.players.at(-1), 'Missing player');
  player.handlers.onReady();
  return player;
}

describe('SongSelectController preview timing', () => {
  it('creates one player for the focused song only after it stays 100ms', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();

    tickAt(harness, 99);
    expect(harness.preview.loads).toHaveLength(0);

    tickAt(harness, 100);
    expect(harness.preview.loads).toHaveLength(1);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();
    tickAt(harness, 1000);

    expect(harness.preview.loads).toHaveLength(1);
    expect(harness.preview.players.map((player) => player.videoId)).toEqual(['video-0']);
  });

  it('creates a player only for the song it stops at while moving quickly', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();

    harness.preview.clock.nowMs = 50;
    wheelSongs(harness, 1);
    tickAt(harness, 120);
    wheelSongs(harness, 1);
    tickAt(harness, 219);
    expect(harness.preview.loads).toHaveLength(0);

    tickAt(harness, 220);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();

    expect(harness.preview.players.map((player) => player.videoId)).toEqual(['video-2']);
  });

  it('pauses the player at once on a focus change and loads the next song into it after 100ms', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);

    harness.preview.clock.nowMs = 2000;
    wheelSongs(harness, 1);

    expect(player.pauseCount).toBe(1);
    expect(player.isDestroyed).toBe(false);
    tickAt(harness, 2099);
    expect(player.videoLoads).toHaveLength(1);

    tickAt(harness, 2100);

    expect(player.videoLoads).toEqual([
      {
        videoId: 'video-0',
        fromSec: 5,
      },
      {
        videoId: 'video-1',
        fromSec: 5,
      },
    ]);
    expect(harness.preview.players).toHaveLength(1);
    expect(harness.preview.loads).toHaveLength(1);
  });

  it('plays the last focused song when the player gets ready after a focus change while creating', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    tickAt(harness, 400);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();
    const player = requirePlayer(harness, 0);

    wheelSongs(harness, 1);
    tickAt(harness, 500);
    player.handlers.onReady();

    expect(player.videoLoads).toEqual([
      {
        videoId: 'video-1',
        fromSec: 5,
      },
    ]);
    expect(harness.preview.players).toHaveLength(1);
  });

  it('plays the last focused song when the player gets ready after a focus change while loading the API', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    tickAt(harness, 400);

    wheelSongs(harness, 1);
    tickAt(harness, 500);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();
    const player = requirePlayer(harness, 0);
    player.handlers.onReady();

    expect(harness.preview.loads).toHaveLength(1);
    expect(harness.preview.players).toHaveLength(1);
    expect(player.videoLoads).toEqual([
      {
        videoId: 'video-1',
        fromSec: 5,
      },
    ]);
  });

  it('ignores late playing and error events of the previous video', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);
    player.handlers.onStateChange('playing', 'video-0');
    harness.preview.clock.nowMs = 1000;
    wheelSongs(harness, 1);
    tickAt(harness, 1100);

    player.handlers.onStateChange('playing', 'video-0');
    player.handlers.onError('videoNotFound', 100, 'video-0');
    tickAt(harness, 1500);
    expect(player.volumes).toEqual([0, 0]);

    player.handlers.onStateChange('playing', 'video-1');
    tickAt(harness, 1650);

    expect(player.volumes).toEqual([0, 0, 0.25]);
  });
});

describe('SongSelectController preview loop', () => {
  it('starts muted at the chart start and fades in to the target volume over 300ms', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);

    expect(player.videoLoads).toEqual([
      {
        videoId: 'video-0',
        fromSec: 5,
      },
    ]);
    expect(player.playsSec).toEqual([]);
    expect(player.volumes).toEqual([0]);

    harness.preview.clock.nowMs = 1000;
    player.handlers.onStateChange('playing', 'video-0');
    tickAt(harness, 1150);
    tickAt(harness, 1300);
    tickAt(harness, 1500);

    expect(player.volumes).toEqual([0, 0.25, 0.5]);
  });

  it('fades out before the 20 second span ends and replays from the chart start', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 0;
    player.handlers.onStateChange('playing', 'video-0');

    tickAt(harness, 19250);
    expect(player.volumes.at(-1)).toBe(0.25);
    tickAt(harness, 19999);
    expect(player.playsSec).toEqual([]);

    tickAt(harness, 20000);
    expect(player.playsSec).toEqual([5]);
    expect(player.volumes.at(-1)).toBe(0);

    tickAt(harness, 20150);
    expect(player.volumes.at(-1)).toBe(0.25);
  });

  it('replays at the span end from position reports while frames are stopped', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 0;
    player.handlers.onStateChange('playing', 'video-0');

    harness.preview.clock.nowMs = 19999;
    player.handlers.onPositionReport?.(24.999, 'video-0');
    expect(player.playsSec).toEqual([]);

    harness.preview.clock.nowMs = 20000;
    player.handlers.onPositionReport?.(25, 'video-0');
    expect(player.playsSec).toEqual([5]);
    expect(player.volumes.at(-1)).toBe(0);

    harness.preview.clock.nowMs = 39999;
    player.handlers.onPositionReport?.(24.999, 'video-0');
    expect(player.playsSec).toEqual([5]);
    harness.preview.clock.nowMs = 40000;
    player.handlers.onPositionReport?.(25, 'video-0');
    expect(player.playsSec).toEqual([5, 5]);
  });

  it('replays a song shorter than 20 seconds after the full 20 second span', async () => {
    const short = previewSongs.map((song) => ({
      ...song,
      gameEndMs: 11000,
    }));
    const harness = await createHarness(short);
    harness.open();
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 0;
    player.handlers.onStateChange('playing', 'video-0');

    tickAt(harness, 6000);
    tickAt(harness, 19999);
    expect(player.playsSec).toEqual([]);

    tickAt(harness, 20000);
    expect(player.playsSec).toEqual([5]);
  });

  it('plays from the preview start for 20 seconds past the game end', async () => {
    const chorus = previewSongs.map((song) => ({
      ...song,
      previewStartMs: 50000,
    }));
    const harness = await createHarness(chorus);
    harness.open();
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 0;
    player.handlers.onStateChange('playing', 'video-0');
    expect(player.videoLoads).toEqual([
      {
        videoId: 'video-0',
        fromSec: 50,
      },
    ]);

    tickAt(harness, 10000);
    tickAt(harness, 19999);
    expect(player.playsSec).toEqual([]);

    tickAt(harness, 20000);
    expect(player.playsSec).toEqual([50]);
  });

  it('does not count time while buffering', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 0;
    player.handlers.onStateChange('playing', 'video-0');
    harness.preview.clock.nowMs = 3000;
    player.handlers.onStateChange('buffering', 'video-0');

    tickAt(harness, 20000);
    expect(player.playsSec).toEqual([]);

    player.handlers.onStateChange('playing', 'video-0');
    tickAt(harness, 36999);
    expect(player.playsSec).toEqual([]);
    tickAt(harness, 37000);
    expect(player.playsSec).toEqual([5]);
  });

  it('replays at once when the video ends', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 0;
    player.handlers.onStateChange('playing', 'video-0');
    tickAt(harness, 5000);

    player.handlers.onStateChange('ended', 'video-0');

    expect(player.playsSec).toEqual([5]);
    expect(player.volumes.at(-1)).toBe(0);
  });

  it('plays muted when the target volume is zero', async () => {
    const harness = await createHarness(previewSongs, 4, () => 0, 0);
    harness.open();
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 0;
    player.handlers.onStateChange('playing', 'video-0');
    tickAt(harness, 5000);

    expect(player.videoLoads).toHaveLength(1);
    expect(player.volumes).toEqual([0]);
  });
});

describe('SongSelectController preview focus', () => {
  it('creates no player without a focused song', async () => {
    const harness = await createHarness([]);
    harness.open();

    tickAt(harness, 1000);

    expect(harness.preview.loads).toHaveLength(0);
  });

  it('creates no player while the feed has failed', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();

    harness.controller.selectFilter('cover');
    await settle(harness.server.calls[0], 'reject');
    tickAt(harness, 5000);

    expect(harness.view.notice).toBe('loadFailed');
    expect(harness.preview.loads).toHaveLength(0);
    expect(harness.preview.players).toHaveLength(0);
  });

  it('pauses the player without destroying it when the focused song disappears', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);

    harness.controller.selectFilter('cover');
    tickAt(harness, 5000);

    expect(harness.view.notice).toBe('loading');
    expect(player.pauseCount).toBe(1);
    expect(player.isDestroyed).toBe(false);
    expect(player.videoLoads).toHaveLength(1);
    expect(harness.preview.loads).toHaveLength(1);
  });

  it('keeps playing the same song across a difficulty change and a feed response', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    wheelSongs(harness, 3);
    const player = await readyPreview(harness, 400);
    const renderCount = harness.renders.length;

    harness.controller.moveDifficulty('next');
    await settle(harness.server.calls[0]);
    tickAt(harness, 5000);

    expect(harness.renders.length).toBeGreaterThan(renderCount + 1);
    expect(selectedId(harness.view)).toBe('song-003');
    expect(player.pauseCount).toBe(0);
    expect(player.videoLoads).toHaveLength(1);
    expect(harness.preview.loads).toHaveLength(1);
  });
});

describe('SongSelectController preview close', () => {
  it('destroys the player on close', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);

    harness.controller.close();

    expect(player.isDestroyed).toBe(true);
  });

  it('ignores a late API load and ticks after close', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    tickAt(harness, 400);

    harness.controller.close();
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();
    tickAt(harness, 5000);

    expect(harness.preview.players).toHaveLength(0);
    expect(harness.preview.loads).toHaveLength(1);
  });

  it('ignores reports of the player after close', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    tickAt(harness, 400);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();
    const player = requirePlayer(harness, 0);

    harness.controller.close();
    player.handlers.onReady();
    player.handlers.onStateChange('playing', 'video-0');
    tickAt(harness, 5000);

    expect(player.isDestroyed).toBe(true);
    expect(player.videoLoads).toEqual([]);
    expect(player.playsSec).toEqual([]);
  });

  it('plays the restored song 100ms after reopening', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    wheelSongs(harness, 2);
    harness.controller.play();
    harness.controller.close();
    const restore = requireDefined(harness.plays[0], 'Missing play').restore;

    harness.preview.clock.nowMs = 1000;
    harness.open(restore);
    tickAt(harness, 1099);
    expect(harness.preview.loads).toHaveLength(0);

    tickAt(harness, 1100);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();

    expect(harness.preview.players.map((player) => player.videoId)).toEqual(['video-2']);
  });
});

describe('SongSelectController preview failures', () => {
  it('does not retry a failed API load for the same focus but tries the next song', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    tickAt(harness, 400);
    requireDefined(harness.preview.loads[0], 'Missing load').reject();
    await flush();
    tickAt(harness, 5000);

    expect(harness.preview.players).toHaveLength(0);
    expect(harness.preview.loads).toHaveLength(1);

    harness.controller.play();
    expect(harness.plays).toHaveLength(1);

    wheelSongs(harness, 1);
    tickAt(harness, 5400);
    expect(harness.preview.loads).toHaveLength(2);
  });

  it('does not retry when creating the player throws', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    harness.preview.control.isCreateFailing = true;
    tickAt(harness, 400);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();
    tickAt(harness, 5000);

    expect(harness.preview.players).toHaveLength(0);
    expect(harness.preview.loads).toHaveLength(1);
  });

  it('destroys a player that fails before ready and creates a new one for the next song', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    tickAt(harness, 400);
    requireDefined(harness.preview.loads[0], 'Missing load').resolve();
    await flush();
    const player = requirePlayer(harness, 0);

    player.handlers.onError('videoNotFound', 100, 'video-0');
    player.handlers.onReady();
    tickAt(harness, 5000);

    expect(player.isDestroyed).toBe(true);
    expect(player.videoLoads).toEqual([]);
    expect(harness.preview.loads).toHaveLength(1);

    wheelSongs(harness, 1);
    tickAt(harness, 5400);
    expect(harness.preview.loads).toHaveLength(2);
  });

  it('keeps the player on a video error, does not retry the same focus, and plays the next song with it', async () => {
    const harness = await createHarness(previewSongs);
    harness.open();
    const player = await readyPreview(harness, 400);

    player.handlers.onError('videoNotFound', 100, 'video-0');
    tickAt(harness, 5000);

    expect(player.isDestroyed).toBe(false);
    expect(player.videoLoads).toHaveLength(1);

    wheelSongs(harness, 1);
    tickAt(harness, 5400);

    expect(player.videoLoads).toEqual([
      {
        videoId: 'video-0',
        fromSec: 5,
      },
      {
        videoId: 'video-1',
        fromSec: 5,
      },
    ]);
    expect(harness.preview.players).toHaveLength(1);
    expect(harness.preview.loads).toHaveLength(1);
  });
});

describe('SongSelectController maintenance', () => {
  const maintenance: MaintenanceWindow = {
    startsAtMs: Date.UTC(2026, 11, 3, 2, 0),
    endsAtMs: Date.UTC(2026, 11, 3, 2, 30),
  };

  async function loadMaintenance(
    harness: Awaited<ReturnType<typeof openHarness>>,
    loaded: MaintenanceWindow | null,
  ) {
    requireDefined(harness.maintenanceLoads[0], 'Missing maintenance load')(loaded);
    await flush();
  }

  it('loads the maintenance window once on entry and keeps it in the state', async () => {
    const harness = await openHarness(songs);

    expect(harness.maintenanceLoads).toHaveLength(1);
    expect(harness.view.state.maintenance).toBeNull();
    await loadMaintenance(harness, maintenance);

    expect(harness.maintenanceLoads).toHaveLength(1);
    expect(harness.view.state.maintenance).toEqual(maintenance);
  });

  it('keeps no maintenance when none is loaded', async () => {
    const harness = await openHarness(songs);
    const renderCount = harness.renders.length;

    await loadMaintenance(harness, null);

    expect(harness.renders).toHaveLength(renderCount);
    expect(harness.view.state.maintenance).toBeNull();
  });

  it('ignores a maintenance window loaded after close', async () => {
    const harness = await openHarness(songs);
    const renderCount = harness.renders.length;

    harness.controller.close();
    await loadMaintenance(harness, maintenance);

    expect(harness.renders).toHaveLength(renderCount);
  });
});

describe('SongSelectController view', () => {
  it('passes the previously rendered view', async () => {
    const harness = await openHarness(songs);
    const first = harness.view;

    wheelSongs(harness, 1);

    expect(harness.renders.at(-1)?.previous).toBe(first);
  });
});

describe('SongSelectController maintenance confirm', () => {
  const maintenance: MaintenanceWindow = {
    startsAtMs: Date.UTC(2026, 11, 3, 2, 0),
    endsAtMs: Date.UTC(2026, 11, 3, 2, 30),
  };
  const song = requireDefined(songs[0], 'Missing song');
  const playDurationMs = getPlayDurationMs(song.gameStartMs, song.gameEndMs);
  const overlappingNowMs = maintenance.startsAtMs - playDurationMs + 1;
  const enterKey = {
    code: 'Enter',
    repeat: false,
  };

  async function openAt(
    nowMs: number,
    loaded: MaintenanceWindow | null = maintenance,
    mode: PlayMode = 'standard',
  ) {
    const harness = await createHarness(songs);
    harness.wallClock.nowMs = nowMs;
    harness.open(undefined, 'fake', mode);
    requireDefined(harness.maintenanceLoads[0], 'Missing maintenance load')(loaded);
    await flush();
    return harness;
  }

  async function openConfirm() {
    const harness = await openAt(overlappingNowMs);
    harness.controller.play();
    return harness;
  }

  it.each([
    ['the maintenance starts before the song ends', overlappingNowMs],
    ['the maintenance is running', maintenance.startsAtMs],
    ['the maintenance is about to end', maintenance.endsAtMs - 1],
  ])('opens the confirm instead of playing when %s', async (_label, nowMs) => {
    const harness = await openAt(nowMs);

    harness.controller.play();

    expect(harness.plays).toEqual([]);
    expect(harness.view.state.maintenanceConfirm.kind).toBe('open');
  });

  it.each([
    ['the song ends exactly when the maintenance starts', maintenance.startsAtMs - playDurationMs],
    ['the maintenance has ended', maintenance.endsAtMs],
  ])('plays at once when %s', async (_label, nowMs) => {
    const harness = await openAt(nowMs);

    harness.controller.play();

    expect(harness.plays).toHaveLength(1);
    expect(harness.view.state.maintenanceConfirm.kind).toBe('closed');
  });

  it('plays at once without a maintenance', async () => {
    const harness = await openAt(overlappingNowMs, null);

    harness.controller.play();

    expect(harness.plays).toHaveLength(1);
  });

  it('plays at once in practice', async () => {
    const harness = await openAt(overlappingNowMs, maintenance, 'practice');

    harness.controller.play();

    expect(harness.plays).toHaveLength(1);
  });

  it('plays the selected chart and closes on the play button', async () => {
    const harness = await openConfirm();

    harness.controller.pointerOver('maintenancePlay');
    harness.controller.pointerDown('maintenancePlay');
    harness.controller.pointerUp('maintenancePlay');

    expect(harness.plays.map(({ chart }) => chart.song.id)).toEqual([song.id]);
    expect(harness.view.state.maintenanceConfirm.kind).toBe('closed');
    expect(harness.view.state.hover).toBeNull();
  });

  it('plays and closes on the confirm key', async () => {
    const harness = await openConfirm();

    expect(harness.controller.captureKey(enterKey)).toBe(true);

    expect(harness.plays).toHaveLength(1);
    expect(harness.view.state.maintenanceConfirm.kind).toBe('closed');
  });

  it('closes without playing on the cancel button', async () => {
    const harness = await openConfirm();

    harness.controller.pointerOver('maintenanceCancel');
    harness.controller.pointerDown('maintenanceCancel');
    harness.controller.pointerUp('maintenanceCancel');

    expect(harness.plays).toEqual([]);
    expect(harness.view.state.maintenanceConfirm.kind).toBe('closed');
    expect(harness.closeSounds).toBe(1);
  });

  it('closes without playing on the back key', async () => {
    const harness = await openConfirm();

    expect(
      harness.controller.captureKey({
        code: 'Escape',
        repeat: false,
      }),
    ).toBe(true);

    expect(harness.plays).toEqual([]);
    expect(harness.view.state.maintenanceConfirm.kind).toBe('closed');
  });

  it.each([
    [
      'a repeated confirm key',
      {
        code: 'Enter',
        repeat: true,
      },
    ],
    [
      'another key',
      {
        code: 'ArrowDown',
        repeat: false,
      },
    ],
  ])('consumes %s while open without playing', async (_label, key) => {
    const harness = await openConfirm();

    expect(harness.controller.captureKey(key)).toBe(true);

    expect(harness.plays).toEqual([]);
    expect(harness.view.state.maintenanceConfirm.kind).toBe('open');
  });

  it('does not move the list with the wheel while open', async () => {
    const harness = await openConfirm();

    harness.controller.scrollByWheel(WHEEL_STEP_PX, 0);

    expect(selectedId(harness.view)).toBe(song.id);
  });
});

describe('SongSelectController wheel', () => {
  it('moves one song with a focus sound for a wheel of one step', async () => {
    const harness = await openHarness(songs);

    harness.controller.scrollByWheel(WHEEL_STEP_PX, 0);

    expect(selectedId(harness.view)).toBe('song-001');
    expect(harness.focusSounds).toBe(1);
  });

  it('ignores a wheel smaller than the start ratio', async () => {
    const harness = await openHarness(songs);
    const renderCount = harness.renders.length;

    harness.controller.scrollByWheel(20, 0);

    expect(harness.renders).toHaveLength(renderCount);
    expect(harness.focusSounds).toBe(0);
  });

  it('accumulates wheels within the gesture gap', async () => {
    const harness = await openHarness(songs);

    harness.controller.scrollByWheel(20, 0);
    harness.controller.scrollByWheel(10, 100);

    expect(selectedId(harness.view)).toBe('song-001');
  });

  it('moves one song per full row of small trackpad deltas after the first', async () => {
    const harness = await openHarness(songs);

    const selected = [0, 16, 32, 48, 64, 80, 96, 112].map((atMs) => {
      harness.controller.scrollByWheel(30, atMs);
      return selectedId(harness.view);
    });

    expect(selected).toEqual([
      'song-001',
      'song-001',
      'song-001',
      'song-001',
      'song-002',
      'song-002',
      'song-002',
      'song-003',
    ]);
  });

  it('moves several songs for a large wheel', async () => {
    const harness = await openHarness(songs);

    harness.controller.scrollByWheel(225, 0);

    expect(selectedId(harness.view)).toBe('song-003');
  });

  it('drops the accumulated wheel after a pause', async () => {
    const harness = await openHarness(songs);

    harness.controller.scrollByWheel(20, 0);
    harness.controller.scrollByWheel(20, 200);

    expect(selectedId(harness.view)).toBe('song-000');
  });

  it('drops the accumulated wheel when the direction flips', async () => {
    const harness = await openHarness(songs);
    harness.controller.scrollByWheel(WHEEL_STEP_PX, 0);

    harness.controller.scrollByWheel(20, 1000);
    harness.controller.scrollByWheel(-20, 1016);
    expect(selectedId(harness.view)).toBe('song-001');
    harness.controller.scrollByWheel(-20, 1032);

    expect(selectedId(harness.view)).toBe('song-000');
  });
});

const H_KEY = {
  code: 'KeyH',
  repeat: false,
};
const ESCAPE_KEY = {
  code: 'Escape',
  repeat: false,
};
const DOWN_KEY = {
  code: 'ArrowDown',
  repeat: false,
};

describe('SongSelectController controls', () => {
  it('plays the click sound when H opens the controls', async () => {
    const harness = await openHarness(songs);

    harness.controller.handleControlsKey(H_KEY);

    expect(harness.clickSounds).toBe(1);
  });
  it('opens with H, closes with H and Esc, and blocks other keys while open', async () => {
    const harness = await openHarness(songs);

    expect(harness.controller.handleControlsKey(ESCAPE_KEY)).toBe(false);
    expect(harness.controller.handleControlsKey(H_KEY)).toBe(true);
    expect(harness.view.state.controls).toBe('open');
    expect(harness.controller.handleControlsKey(DOWN_KEY)).toBe(true);
    expect(harness.controller.handleControlsKey(H_KEY)).toBe(true);
    expect(harness.view.state.controls).toBe('closed');
    harness.controller.handleControlsKey(H_KEY);
    expect(harness.controller.handleControlsKey(ESCAPE_KEY)).toBe(true);
    expect(harness.view.state.controls).toBe('closed');
  });

  it('shows the help card on (?) hover, pins it on click and hides it on the next click until the pointer comes back', async () => {
    const harness = await openHarness(songs);
    harness.controller.handleControlsKey(H_KEY);
    const isShown = (): boolean => isControlsHelpShown(harness.view.state);
    const click = (): void => {
      harness.controller.pointerDown('controlsHelp');
      harness.controller.pointerUp('controlsHelp');
    };

    harness.controller.pointerOver('controlsHelp');
    expect(isShown()).toBe(true);
    click();
    expect(harness.clickSounds).toBe(2);
    harness.controller.pointerOut('controlsHelp');
    expect(isShown()).toBe(true);
    harness.controller.pointerOver('controlsHelp');
    click();
    expect(isShown()).toBe(false);
    harness.controller.pointerOut('controlsHelp');
    harness.controller.pointerOver('controlsHelp');
    expect(isShown()).toBe(true);
  });

  it('drops the help pin and card on close and opens unpinned next time', async () => {
    const harness = await openHarness(songs);
    harness.controller.handleControlsKey(H_KEY);
    harness.controller.pointerOver('controlsHelp');
    harness.controller.pointerDown('controlsHelp');
    harness.controller.pointerUp('controlsHelp');

    harness.controller.handleControlsKey(ESCAPE_KEY);

    expect(harness.view.state.controls).toBe('closed');
    expect(isControlsHelpShown(harness.view.state)).toBe(false);
    harness.controller.handleControlsKey(H_KEY);
    expect(harness.view.state.controls).toBe('open');
    expect(isControlsHelpShown(harness.view.state)).toBe(false);
  });

  it('ignores wheels while the controls are open', async () => {
    const harness = await openHarness(songs);
    harness.controller.handleControlsKey(H_KEY);
    const renderCount = harness.renders.length;

    harness.controller.scrollByWheel(WHEEL_STEP_PX, 0);

    expect(harness.renders).toHaveLength(renderCount);
    expect(selectedId(harness.view)).toBe('song-000');
  });
});

describe('SongSelectController button pointer', () => {
  it('opens the settings once for over, down and up on SETTINGS', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerOver('settings');
    harness.controller.pointerDown('settings');
    harness.controller.pointerUp('settings');
    harness.controller.pointerUp('settings');

    expect(harness.settings).toHaveLength(1);
  });

  it('does not open the settings for an up that was pressed elsewhere', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerOver('settings');
    harness.controller.pointerUp('settings');

    expect(harness.settings).toHaveLength(0);
  });

  it('releases the press when the pointer leaves the button', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerOver('settings');
    harness.controller.pointerDown('settings');
    harness.controller.pointerOut('settings');
    harness.controller.pointerOver('settings');
    harness.controller.pointerUp('settings');

    expect(harness.settings).toHaveLength(0);
  });

  it('opens with the entry and closes with the close button and the backdrop', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerDown('controlsEntry');
    harness.controller.pointerUp('controlsEntry');
    expect(harness.view.state.controls).toBe('open');

    harness.controller.pointerDown('controlsClose');
    harness.controller.pointerUp('controlsClose');
    expect(harness.view.state.controls).toBe('closed');

    harness.controller.handleControlsKey(H_KEY);
    harness.controller.pointerDown('controlsBackdrop');
    harness.controller.pointerUp('controlsBackdrop');
    expect(harness.view.state.controls).toBe('closed');
  });

  it('releases the hover of the close button when the controls close', async () => {
    const harness = await openHarness(songs);
    harness.controller.handleControlsKey(H_KEY);
    harness.controller.pointerOver('controlsClose');

    harness.controller.handleControlsKey(ESCAPE_KEY);

    expect(harness.view.state.hover).toBeNull();
  });

  it('opens the profile from the account panel', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerDown('accountProfile');
    harness.controller.pointerUp('accountProfile');
    expect(harness.profileOpens).toBe(1);

    expect(harness.mainExits).toBe(0);
  });
});

const leveledSongs = [
  makeSong(0, 'original', {
    4: {
      easy: {
        id: 'easy-0',
        level: 1,
      },
      hard: {
        id: 'hard-0',
        level: 3,
      },
    },
  }),
  makeSong(1, 'cover', {
    4: {
      easy: {
        id: 'easy-1',
        level: 2,
      },
      hard: {
        id: 'hard-1',
        level: 4,
      },
    },
  }),
  makeSong(2, 'original', {
    4: {
      easy: {
        id: 'easy-2',
        level: 1.5,
      },
    },
    6: {
      easy: {
        id: 'easy-6k-2',
        level: 4,
      },
    },
  }),
  makeSong(3, 'cover', {
    4: {
      easy: {
        id: 'easy-3',
        level: 1,
      },
      hard: {
        id: 'hard-3',
        level: 5,
      },
    },
  }),
  makeSong(4, 'original', {
    4: {
      easy: {
        id: 'easy-4',
        level: 3,
      },
    },
  }),
  makeSong(5, 'cover'),
];

function sliderOf(view: SongSelectView) {
  return view.state.levelSlider;
}

function rangeOf(view: SongSelectView) {
  const { min, max } = view.state.levelSlider.range;
  return [min, max];
}

describe('SongSelectController level slider', () => {
  it('focuses the low handle with up only from the first song', async () => {
    const harness = await openHarness(leveledSongs);

    expect(harness.controller.handleLevelSliderKey('up')).toBe(true);
    expect(sliderOf(harness.view).input).toEqual({
      kind: 'focused',
      handle: 'min',
    });
    expect(harness.focusSounds).toBe(1);

    harness.controller.handleLevelSliderKey('down');
    wheelSongs(harness, 1);

    expect(harness.controller.handleLevelSliderKey('up')).toBe(false);
    expect(harness.controller.handleLevelSliderKey('down')).toBe(false);
    expect(sliderOf(harness.view).input).toEqual({ kind: 'idle' });
    expect(selectedId(harness.view)).toBe('song-001');
  });

  it('moves the focused handle by half levels past the other end and swaps handles with Enter', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.handleLevelSliderKey('up');

    for (let step = 0; step < 4; step += 1) {
      harness.controller.handleLevelSliderKey('right');
    }
    expect(rangeOf(harness.view)).toEqual([3, 5]);
    expect(harness.controller.handleLevelSliderKey('confirm')).toBe(true);
    expect(harness.plays).toHaveLength(0);
    expect(sliderOf(harness.view).input).toEqual({
      kind: 'focused',
      handle: 'max',
    });
    for (let step = 0; step < 4; step += 1) {
      expect(harness.controller.handleLevelSliderKey('left')).toBe(true);
    }
    expect(rangeOf(harness.view)).toEqual([3, 3]);
    expect(sliderOf(harness.view).input).toEqual({
      kind: 'focused',
      handle: 'max',
    });

    // 반대쪽 끝을 넘으면 끌기처럼 두 끝이 바뀌고 레일 끝에서만 멈춘다.
    for (let step = 0; step < 5; step += 1) {
      harness.controller.handleLevelSliderKey('left');
    }
    expect(rangeOf(harness.view)).toEqual([1, 3]);
    expect(sliderOf(harness.view).input).toEqual({
      kind: 'focused',
      handle: 'min',
    });
    expect(harness.clickSounds).toBe(12);
    expect(harness.focusSounds).toBe(2);

    expect(harness.controller.handleLevelSliderKey('up')).toBe(true);
    expect(harness.controller.handleLevelSliderKey('previousTab')).toBe(false);
    expect(harness.controller.handleLevelSliderKey(null)).toBe(false);
    expect(harness.controller.handleLevelSliderKey('back')).toBe(true);
    expect(sliderOf(harness.view).input).toEqual({ kind: 'idle' });
    expect(harness.mainExits).toBe(0);
    expect(selectedId(harness.view)).toBe('song-000');
  });

  it('requests one list 300ms after the last key move', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.handleLevelSliderKey('up');

    tickAt(harness, 0);
    harness.controller.handleLevelSliderKey('right');
    tickAt(harness, 100);
    harness.controller.handleLevelSliderKey('right');
    tickAt(harness, 399);

    expect(harness.created).toHaveLength(0);
    expect(harness.server.calls).toHaveLength(0);

    tickAt(harness, 400);
    tickAt(harness, 800);

    expect(harness.created.map((feed) => feed.query)).toEqual([
      {
        category: 'all',
        title: '',
        level: {
          laneCount: 4,
          min: 2,
          max: 5,
        },
      },
    ]);
    expect(harness.server.calls).toHaveLength(1);
  });

  it('requests a list on release only, swaps the ends past the anchor and skips an unchanged range', async () => {
    const harness = await openHarness(leveledSongs);

    harness.controller.pressLevelSlider(4);
    expect(rangeOf(harness.view)).toEqual([1, 4]);
    expect(harness.created).toHaveLength(0);
    harness.controller.releaseLevelSlider();

    expect(harness.created.map((feed) => feed.query.level)).toEqual([
      {
        laneCount: 4,
        min: 1,
        max: 4,
      },
    ]);
    expect(sliderOf(harness.view).input).toEqual({
      kind: 'focused',
      handle: 'max',
    });
    expect(harness.clickSounds).toBe(1);

    harness.controller.pressLevelSlider(2);
    expect(rangeOf(harness.view)).toEqual([2, 4]);
    harness.controller.dragLevelSlider(4.5);
    expect(rangeOf(harness.view)).toEqual([4, 4.5]);
    expect(sliderOf(harness.view).input).toEqual({
      kind: 'dragging',
      handle: 'max',
      anchor: 4,
    });
    expect(harness.created).toHaveLength(1);
    harness.controller.releaseLevelSlider();

    expect(harness.created.at(-1)?.query.level).toEqual({
      laneCount: 4,
      min: 4,
      max: 4.5,
    });

    harness.controller.pressLevelSlider(4.5);
    harness.controller.releaseLevelSlider();

    expect(harness.created).toHaveLength(2);
    expect(harness.clickSounds).toBe(2);
  });

  it('goes back to the catalog without a level when the full range is released', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.pressLevelSlider(4);
    harness.controller.releaseLevelSlider();
    await settle(harness.server.calls[0]);

    harness.controller.pressLevelSlider(5);
    harness.controller.releaseLevelSlider();

    expect(harness.created).toHaveLength(1);
    expect(harness.view.state.levelRange).toBeNull();
    expect(songIds(harness.view)).toEqual(harness.catalog.songs.map((song) => song.id));
  });

  it('resets the range from the reset button or Backspace and releases the hidden button hover', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.pressLevelSlider(4);
    harness.controller.releaseLevelSlider();
    await settle(harness.server.calls[0]);
    expect(harness.view.state.levelRange).toEqual({
      min: 1,
      max: 4,
    });

    harness.controller.pointerOver('levelReset');
    harness.controller.pointerDown('levelReset');
    harness.controller.pointerUp('levelReset');

    expect(rangeOf(harness.view)).toEqual([1, 5]);
    expect(harness.view.state.levelRange).toBeNull();
    expect(harness.view.state.hover).toBeNull();
    expect(songIds(harness.view)).toEqual(harness.catalog.songs.map((song) => song.id));
    expect(harness.created).toHaveLength(1);

    harness.controller.handleLevelSliderKey('down');
    harness.controller.handleLevelSliderKey('up');
    harness.controller.handleLevelSliderKey('right');
    expect(rangeOf(harness.view)).toEqual([1.5, 5]);
    harness.controller.resetLevelFilter();
    tickAt(harness, 1000);

    expect(rangeOf(harness.view)).toEqual([1, 5]);
    expect(sliderOf(harness.view).input).toEqual({
      kind: 'focused',
      handle: 'min',
    });
    expect(harness.created).toHaveLength(1);
  });

  it('keeps the range when the category changes', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.pressLevelSlider(4);
    harness.controller.releaseLevelSlider();

    harness.controller.selectFilter('cover');

    expect(harness.created.at(-1)?.query).toEqual({
      category: 'cover',
      title: '',
      level: {
        laneCount: 4,
        min: 1,
        max: 4,
      },
    });
    expect(harness.view.state.levelRange).toEqual({
      min: 1,
      max: 4,
    });
  });

  it('selects a chart in the range and shows its level on the rows', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.pressLevelSlider(3);
    harness.controller.releaseLevelSlider();
    await settle(harness.server.calls[0]);

    expect(songIds(harness.view)).toEqual(['song-000', 'song-001']);
    expect(difficultyOf(harness.view)).toBe('hard');
    expect(windowRows(harness.view).map((row) => (row.kind === 'song' ? row.level : null))).toEqual(
      [3, 4, null],
    );

    wheelSongs(harness, 1);

    expect(difficultyOf(harness.view)).toBe('hard');
  });

  it('picks the lowest difficulty in the range when the previous one is out of it', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.selectDifficulty('hard');
    harness.controller.pressLevelSlider(4);
    harness.controller.dragLevelSlider(2);
    harness.controller.releaseLevelSlider();
    await settle(harness.server.calls[0]);

    expect(rangeOf(harness.view)).toEqual([1, 2]);
    expect(songIds(harness.view)).toEqual(['song-000', 'song-001']);
    expect(difficultyOf(harness.view)).toBe('easy');
    expect(windowRows(harness.view).map((row) => (row.kind === 'song' ? row.level : null))).toEqual(
      [1, 2, null],
    );
  });

  it('drops the focus on a row click, a wheel and RANDOM', async () => {
    const harness = await openHarness(leveledSongs);

    harness.controller.handleLevelSliderKey('up');
    harness.controller.selectRow(0);
    expect(sliderOf(harness.view).input).toEqual({ kind: 'idle' });

    harness.controller.handleLevelSliderKey('up');
    harness.controller.scrollByWheel(WHEEL_STEP_PX, 0);
    expect(sliderOf(harness.view).input).toEqual({ kind: 'idle' });

    wheelSongs(harness, -1);
    harness.controller.handleLevelSliderKey('up');
    harness.controller.selectRandomSong();
    expect(sliderOf(harness.view).input).toEqual({ kind: 'idle' });
  });

  it('asks again with the same range for the new lane count after the lane mode changed', async () => {
    const harness = await openHarness(leveledSongs);
    harness.controller.pressLevelSlider(4);
    harness.controller.releaseLevelSlider();
    await settle(harness.server.calls[0]);
    harness.controller.openSettings();
    harness.controller.close();

    const sixLanes = await createHarness(leveledSongs, 6);
    sixLanes.open(requireRestore(harness.settings[0]));

    expect(sixLanes.created.map((feed) => feed.query)).toEqual([
      {
        category: 'all',
        title: '',
        level: {
          laneCount: 6,
          min: 1,
          max: 4,
        },
      },
    ]);
    expect(sixLanes.server.calls).toHaveLength(1);
    expect(sixLanes.view.state.levelRange).toEqual({
      min: 1,
      max: 4,
    });
    await settle(sixLanes.server.calls[0]);
    expect(songIds(sixLanes.view)).toEqual(['song-002']);
  });
});

async function openShared(restore?: SongSelectRestore) {
  const harness = await createHarness(songs);
  harness.open(restore, 'shared');
  await settleAll(harness);
  return harness;
}

async function settleAll(harness: ReturnType<typeof createEmptyCatalogHarness>) {
  const { calls } = harness.server;
  for (let index = 0; index < calls.length; index += 1) {
    await settle(calls[index]);
  }
}

async function selectTab(
  harness: ReturnType<typeof createEmptyCatalogHarness>,
  filter: SongFilter,
) {
  harness.controller.selectFilter(filter);
  await settleAll(harness);
}

async function moveTo(harness: ReturnType<typeof createEmptyCatalogHarness>, delta: number) {
  wheelSongs(harness, delta);
  await settleAll(harness);
}

const originalIds = songs.filter((song) => song.category === 'original').map((song) => song.id);

describe('SongSelectController tab positions', () => {
  it('restores the song and window row of each tab on its own', async () => {
    const harness = await openShared();
    await moveTo(harness, 4);
    await selectTab(harness, 'original');
    await moveTo(harness, 1);

    await selectTab(harness, 'all');

    expect(selectedId(harness.view)).toBe('song-004');
    expect(harness.view.state.topIndex).toBe(3);

    await selectTab(harness, 'original');

    expect(selectedId(harness.view)).toBe(originalIds[1]);
    expect(harness.view.state.topIndex).toBe(0);
  });

  it('starts a tab it has not visited on the first song with the previous difficulty', async () => {
    const harness = await openShared();
    await moveTo(harness, 4);
    harness.controller.moveDifficulty('next');

    await selectTab(harness, 'cover');

    expect(selectedId(harness.view)).toBe(coverIds[0]);
    expect(difficultyOf(harness.view)).toBe('hard');
  });

  it('forgets every tab after the level range changes', async () => {
    const harness = await openShared();
    await moveTo(harness, 4);
    await selectTab(harness, 'original');
    await moveTo(harness, 1);
    await selectTab(harness, 'all');

    harness.controller.pressLevelSlider(4);
    harness.controller.releaseLevelSlider();
    await settleAll(harness);

    expect(selectedId(harness.view)).toBe('song-000');

    await selectTab(harness, 'original');

    expect(selectedId(harness.view)).toBe(originalIds[0]);
  });

  it('forgets every tab including the one it leaves when the tab changes before the range is applied', async () => {
    const harness = await openShared();
    await moveTo(harness, 4);
    await selectTab(harness, 'original');
    await moveTo(harness, 1);

    harness.controller.pressLevelSlider(4);
    await selectTab(harness, 'all');

    expect(selectedId(harness.view)).toBe('song-000');

    await selectTab(harness, 'original');

    expect(selectedId(harness.view)).toBe(originalIds[0]);
  });

  it('restores the tabs of a level range without requesting their lists again', async () => {
    const harness = await openShared();
    harness.controller.pressLevelSlider(4);
    harness.controller.releaseLevelSlider();
    await settleAll(harness);
    await moveTo(harness, 1);
    await selectTab(harness, 'original');
    await moveTo(harness, 1);
    const callCount = harness.server.calls.length;

    await selectTab(harness, 'all');

    expect(selectedId(harness.view)).toBe('song-001');

    await selectTab(harness, 'original');

    expect(selectedId(harness.view)).toBe(originalIds[1]);
    expect(harness.server.calls).toHaveLength(callCount);
  });

  it('restores the shown tab and the other tabs after coming back from a play', async () => {
    const harness = await openShared();
    await moveTo(harness, 4);
    await selectTab(harness, 'original');
    await moveTo(harness, 1);

    harness.controller.play();

    const restore = requireRestore(harness.plays[0]?.restore);
    expect(restore.tabPositions).toEqual(
      new Map([
        [
          'all',
          {
            index: 4,
            topIndex: 3,
            songId: 'song-004',
          },
        ],
      ]),
    );

    harness.controller.close();
    harness.open(restore, 'shared');

    expect(harness.view.state.filter).toBe('original');
    expect(selectedId(harness.view)).toBe(originalIds[1]);

    await selectTab(harness, 'all');

    expect(selectedId(harness.view)).toBe('song-004');
  });
});

describe('SongSelectController sign-in failure', () => {
  const enterKey = {
    code: 'Enter',
    repeat: false,
  };

  async function signInHarness() {
    const rejects: ((error: unknown) => void)[] = [];
    const harness = await createHarness(
      songs,
      4,
      () => 0,
      0.5,
      false,
      () =>
        new Promise<AuthUser | null>((_resolve, reject) => {
          rejects.push(reject);
        }),
    );
    harness.open();
    return {
      harness,
      clickSignIn: () => {
        harness.controller.pointerDown('accountSignIn');
        harness.controller.pointerUp('accountSignIn');
      },
      reject: (index: number, error: unknown) =>
        requireDefined(rejects[index], 'Missing sign-in', index)(error),
    };
  }

  async function failedHarness() {
    const signIn = await signInHarness();
    signIn.clickSignIn();
    signIn.reject(0, new Error('popup closed'));
    await flush();
    return signIn.harness;
  }

  it.each([
    ['an error', new Error('popup closed'), 'failed'],
    [
      'a deleted account',
      new AccountRejoinBlockedError(new Error('account_rejoin_blocked')),
      'rejoinBlocked',
    ],
  ] as const)(
    'opens the popup when the sign-in is rejected with %s',
    async (_name, error, kind) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { harness, clickSignIn, reject } = await signInHarness();
      clickSignIn();

      reject(0, error);
      await flush();

      expect(harness.view.state.signInFailure).toBe(kind);
      expect(consoleError).toHaveBeenCalledOnce();
      consoleError.mockRestore();
    },
  );

  it('opens no popup when the sign-in is cancelled', async () => {
    const harness = await openHarness(songs);

    harness.controller.pointerDown('accountSignIn');
    harness.controller.pointerUp('accountSignIn');
    await flush();

    expect(harness.view.state.signInFailure).toBe('none');
  });

  it('closes with its button, releases its hover and plays the close sound', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = await failedHarness();
    const closeSounds = harness.closeSounds;

    harness.controller.pointerOver('signInFailureClose');
    harness.controller.pointerDown('signInFailureClose');
    harness.controller.pointerUp('signInFailureClose');

    expect(harness.view.state.signInFailure).toBe('none');
    expect(harness.view.state.hover).toBeNull();
    expect(harness.closeSounds).toBe(closeSounds + 1);
    consoleError.mockRestore();
  });

  it.each([
    ['Enter', enterKey],
    ['Esc', ESCAPE_KEY],
  ] as const)('closes with %s without playing or leaving', async (_name, key) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = await failedHarness();

    expect(harness.controller.captureKey(key)).toBe(true);
    expect(harness.view.state.signInFailure).toBe('none');
    expect(harness.plays).toEqual([]);
    expect(harness.mainExits).toBe(0);
    expect(harness.controller.captureKey(key)).toBe(false);
    consoleError.mockRestore();
  });

  it('blocks other keys and wheels without changing the state', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = await failedHarness();
    const renderCount = harness.renders.length;

    expect(harness.controller.captureKey(DOWN_KEY)).toBe(true);
    expect(harness.controller.captureKey(H_KEY)).toBe(true);
    harness.controller.scrollByWheel(WHEEL_STEP_PX, 0);

    expect(harness.renders).toHaveLength(renderCount);
    expect(selectedId(harness.view)).toBe('song-000');
    consoleError.mockRestore();
  });

  it('ignores a rejection that arrives after closing', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { harness, clickSignIn, reject } = await signInHarness();
    clickSignIn();
    harness.controller.close();
    const renderCount = harness.renders.length;

    reject(0, new Error('popup closed'));
    await flush();

    expect(harness.renders).toHaveLength(renderCount);
    consoleError.mockRestore();
  });

  it('ignores a late rejection of an earlier attempt', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { harness, clickSignIn, reject } = await signInHarness();
    clickSignIn();
    clickSignIn();

    reject(0, new Error('popup closed'));
    await flush();

    expect(harness.view.state.signInFailure).toBe('none');

    reject(1, new Error('popup closed'));
    await flush();

    expect(harness.view.state.signInFailure).toBe('failed');
    consoleError.mockRestore();
  });
});

describe('SongSelectController song list keys', () => {
  const longSongs = Array.from({ length: 200 }, (_, index): Song => ({
    ...makeSong(index),
    youtubeVideoId: `video-${index}`,
    gameStartMs: 5000,
    gameEndMs: 60000,
  }));

  async function openLong(loadedCount: number) {
    const harness = createEmptyCatalogHarness(longSongs);
    const request = harness.catalog.requestMore();
    const loaded = longSongs.slice(0, loadedCount);
    await settle(harness.server.calls[0], 'resolve', {
      songs: loaded,
      next: harness.server.cursorOf(requireDefined(loaded.at(-1), 'Missing loaded song')),
    });
    await request;
    harness.server.calls.length = 0;
    harness.open();
    return harness;
  }

  function press(
    harness: ReturnType<typeof createEmptyCatalogHarness>,
    code: string,
    isRepeat = false,
  ): boolean {
    const event = {
      code,
      repeat: isRepeat,
    };
    return harness.controller.handleSongListKey(readMenuAction(event), event);
  }

  function selectedIndex(harness: ReturnType<typeof createEmptyCatalogHarness>): number {
    const { current } = harness.view.state;
    return current.kind === 'song' ? current.index : -1;
  }

  function loadedVideos(player: FakePlayer): string[] {
    return player.videoLoads.map(({ videoId }) => videoId);
  }

  it('moves one row, a window of rows or to the loaded ends and stops there', async () => {
    const harness = await openLong(30);
    const moves: [string, number][] = [
      ['PageUp', 0],
      ['ArrowDown', 1],
      ['PageDown', 1 + VISIBLE_ROW_COUNT],
      ['PageDown', 1 + VISIBLE_ROW_COUNT * 2],
      ['PageUp', 1 + VISIBLE_ROW_COUNT],
      ['Home', 0],
      ['Home', 0],
      ['End', 29],
      ['PageDown', 29],
      ['End', 29],
    ];
    const shown = moves.map(([code]) => {
      const before = harness.focusSounds;
      expect(press(harness, code)).toBe(true);
      harness.controller.releaseSongListKey(code);
      return [selectedIndex(harness), harness.focusSounds - before];
    });

    expect(shown).toEqual(
      moves.map(([, index], position) => [
        index,
        index === (position === 0 ? 0 : moves[position - 1]?.[1]) ? 0 : 1,
      ]),
    );
    expect(harness.server.calls).toHaveLength(1);
  });

  it('requests more songs when End reaches the loaded end', async () => {
    const harness = await openLong(30);

    press(harness, 'End');

    expect(selectedIndex(harness)).toBe(29);
    expect(harness.server.calls).toHaveLength(1);
  });

  it('switches the preview for a single press exactly as a single move', async () => {
    const harness = await openLong(30);
    const player = await readyPreview(harness, 400);

    harness.preview.clock.nowMs = 2000;
    press(harness, 'ArrowDown');
    expect(player.pauseCount).toBe(1);
    tickAt(harness, 2050);
    harness.controller.releaseSongListKey('ArrowDown');
    tickAt(harness, 2099);
    expect(loadedVideos(player)).toEqual(['video-0']);

    tickAt(harness, 2100);

    expect(loadedVideos(player)).toEqual(['video-0', 'video-1']);
    expect(harness.preview.players).toHaveLength(1);
  });

  it('asks for more songs at the keyup of a single press near the loaded end, not at its keydown', async () => {
    const harness = await openLong(30);
    wheelSongs(harness, 25);
    expect(harness.server.calls).toHaveLength(0);

    press(harness, 'KeyS');
    expect(selectedIndex(harness)).toBe(26);
    expect(harness.server.calls).toHaveLength(0);
    const sounds = harness.focusSounds;

    harness.controller.releaseSongListKey('KeyS');

    expect(harness.server.calls).toHaveLength(1);
    expect(selectedIndex(harness)).toBe(26);
    expect(harness.focusSounds).toBe(sounds);
  });

  it('speeds up while held, ignores OS repeats, spaces the focus sound and previews only the resting song', async () => {
    const harness = await openLong(200);
    const player = await readyPreview(harness, 400);
    const startMs = 1000;
    harness.preview.clock.nowMs = startMs;
    press(harness, 'ArrowDown');
    expect(selectedIndex(harness)).toBe(1);
    expect(player.pauseCount).toBe(1);
    const indexAt = new Map<number, number>();
    const soundAtMs: number[] = [startMs];
    for (let heldMs = 10; heldMs <= 3000; heldMs += 10) {
      const sounds = harness.focusSounds;
      tickAt(harness, startMs + heldMs);
      if (heldMs === 1000) {
        expect(press(harness, 'ArrowDown', true)).toBe(true);
      }
      if (harness.focusSounds > sounds) {
        soundAtMs.push(startMs + heldMs);
      }
      indexAt.set(heldMs, selectedIndex(harness));
    }

    expect(indexAt.get(340)).toBe(1);
    expect(indexAt.get(350)).toBe(2);
    expect(indexAt.get(850)).toBe(7);
    expect(indexAt.get(1350)).toBe(17);
    expect(indexAt.get(1850)).toBe(30);
    expect(indexAt.get(2850)).toBe(60);
    const soundGapsMs = soundAtMs
      .slice(1)
      .map((atMs, index) => atMs - requireDefined(soundAtMs[index], 'Missing sound', index));
    expect(Math.min(...soundGapsMs)).toBeGreaterThanOrEqual(90);
    expect(loadedVideos(player)).toEqual(['video-0']);
    expect(harness.server.calls).toHaveLength(0);
    const resting = selectedIndex(harness);

    harness.controller.releaseSongListKey('ArrowDown');
    tickAt(harness, startMs + 3099);
    expect(loadedVideos(player)).toEqual(['video-0']);
    tickAt(harness, startMs + 3100);

    expect(loadedVideos(player)).toEqual(['video-0', `video-${resting}`]);
    expect(harness.preview.players).toHaveLength(1);
    expect(harness.server.calls).toHaveLength(0);
  });

  it('loads the song of a short hold at its release and not before', async () => {
    const harness = await openLong(30);
    const player = await readyPreview(harness, 400);
    harness.preview.clock.nowMs = 1000;
    press(harness, 'ArrowDown');
    tickAt(harness, 1150);
    tickAt(harness, 1200);
    expect(loadedVideos(player)).toEqual(['video-0']);

    harness.controller.releaseSongListKey('ArrowDown');
    tickAt(harness, 1200);

    expect(selectedIndex(harness)).toBe(1);
    expect(loadedVideos(player)).toEqual(['video-0', 'video-1']);
  });

  it('asks for more songs once at keyup for a hold that passes a batch delivered on the way', async () => {
    const harness = await openLong(30);
    wheelSongs(harness, 20);
    harness.preview.clock.nowMs = 1000;
    press(harness, 'ArrowDown');
    tickAt(harness, 1400);
    const delivered = harness.catalog.requestMore();
    const batch = longSongs.slice(30, 40);
    await settle(harness.server.calls[0], 'resolve', {
      songs: batch,
      next: harness.server.cursorOf(requireDefined(batch.at(-1), 'Missing batch song')),
    });
    await delivered;
    harness.server.calls.length = 0;
    for (let atMs = 1410; atMs <= 4000; atMs += 10) {
      tickAt(harness, atMs);
    }
    expect(selectedIndex(harness)).toBe(39);
    expect(harness.server.calls).toHaveLength(0);

    harness.controller.releaseSongListKey('ArrowDown');

    expect(harness.server.calls).toHaveLength(1);
  });

  it('selects the first song once when Up is held from the second song and ignores its repeats', async () => {
    const harness = await openLong(30);
    wheelSongs(harness, 1);
    const sounds = harness.focusSounds;
    harness.preview.clock.nowMs = 1000;

    press(harness, 'ArrowUp');
    for (let atMs = 1010; atMs <= 1500; atMs += 10) {
      tickAt(harness, atMs);
      expect(press(harness, 'ArrowUp', true)).toBe(true);
    }

    expect(selectedIndex(harness)).toBe(0);
    expect(harness.view.state.levelSlider.input.kind).toBe('idle');
    expect(harness.focusSounds).toBe(sounds + 1);
  });
});
