import { afterEach, describe, expect, it, vi } from 'vitest';
import { ALL_SONGS_QUERY } from '../../../src/data/songs.js';
import type { Song, SongBatch, SongBatchCursor, SongQuery } from '../../../src/data/songs.js';
import { SharedSongFeeds, SongFeed } from '../../../src/game/app/SongFeed.js';

const PAGE_SIZE = 100;

interface ServerSong {
  readonly song: Song;
  readonly releasedOn: string;
  readonly recordId: string;
}

function makeSong(id: string, overrides: Partial<Song> = {}): Song {
  return {
    id,
    title: `Title ${id}`,
    category: 'original',
    youtubeVideoId: 'aaaaaaaaaaa',
    jacketUrl: `https://example.test/${id}.jpg`,
    accentColor: 0x48d6e8,
    constellation: 'gemini',
    gameStartMs: 0,
    gameEndMs: 30000,
    charts: {},
    ...overrides,
  };
}

function makeServerSongs(count: number): ServerSong[] {
  return Array.from({ length: count }, (_, index) => {
    const order = String(count - index).padStart(4, '0');
    return {
      song: makeSong(`song-${order}`),
      releasedOn: `2026-${order}`,
      recordId: `r${order}`,
    };
  });
}

function isAfter(entry: ServerSong, cursor: SongBatchCursor): boolean {
  return (
    entry.releasedOn < cursor.releasedOn ||
    (entry.releasedOn === cursor.releasedOn && entry.recordId < cursor.recordId)
  );
}

function createServer(entries: readonly ServerSong[]) {
  const calls: { query: SongQuery; after: SongBatchCursor | null }[] = [];
  const loadBatch = (query: SongQuery, after: SongBatchCursor | null): Promise<SongBatch> => {
    calls.push({
      query,
      after,
    });
    const matched = entries
      .filter((entry) => after === null || isAfter(entry, after))
      .slice(0, PAGE_SIZE);
    const last = matched.at(-1);
    const batch: SongBatch = {
      songs: matched.map((entry) => entry.song),
      next:
        matched.length === PAGE_SIZE && last !== undefined
          ? {
              releasedOn: last.releasedOn,
              recordId: last.recordId,
            }
          : null,
    };
    return Promise.resolve(batch);
  };
  return {
    calls,
    loadBatch,
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  let reject: (reason: unknown) => void = () => undefined;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return {
    promise,
    resolve,
    reject,
  };
}

async function loadFeedOf(songs: readonly Song[]): Promise<SongFeed> {
  const feed = new SongFeed(ALL_SONGS_QUERY, () =>
    Promise.resolve({
      songs,
      next: null,
    }),
  );
  await feed.requestMore();
  return feed;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SongFeed', () => {
  it.each([
    [99, 1],
    [100, 2],
    [101, 2],
    [200, 3],
  ])(
    'receives all %i songs once in server order in batches of at most 100',
    async (count, calls) => {
      const entries = makeServerSongs(count);
      const server = createServer(entries);
      const feed = new SongFeed(ALL_SONGS_QUERY, server.loadBatch);

      await feed.requestRemaining();

      expect(feed.songs).toEqual(entries.map((entry) => entry.song));
      expect(feed.status).toBe('complete');
      expect(server.calls).toHaveLength(calls);
    },
  );

  it('passes its query to the loader', async () => {
    const server = createServer([]);
    const query: SongQuery = {
      category: 'cover',
      title: 'star',
      level: null,
    };
    const feed = new SongFeed(query, server.loadBatch);

    await feed.requestMore();

    expect(feed.query).toBe(query);
    expect(server.calls).toEqual([
      {
        query,
        after: null,
      },
    ]);
  });

  it('starts empty with more to load', () => {
    const feed = new SongFeed(ALL_SONGS_QUERY, createServer([]).loadBatch);

    expect(feed.songs).toEqual([]);
    expect(feed.status).toBe('hasMore');
  });

  it('continues after a full first batch', async () => {
    const entries = makeServerSongs(150);
    const server = createServer(entries);
    const first = await server.loadBatch(ALL_SONGS_QUERY, null);
    const feed = new SongFeed(ALL_SONGS_QUERY, server.loadBatch);

    await feed.requestMore();

    expect(feed.songs).toEqual(first.songs);
    expect(feed.status).toBe('hasMore');

    server.calls.length = 0;
    await feed.requestMore();

    expect(server.calls).toEqual([
      {
        query: ALL_SONGS_QUERY,
        after: first.next,
      },
    ]);
    expect(feed.songs).toEqual(entries.map((entry) => entry.song));
  });

  it('does not request again after a last first batch', async () => {
    const server = createServer(makeServerSongs(3));
    const feed = new SongFeed(ALL_SONGS_QUERY, server.loadBatch);

    await feed.requestMore();
    const { songs } = feed;

    expect(feed.status).toBe('complete');

    server.calls.length = 0;
    await feed.requestMore();
    await feed.requestRemaining();

    expect(server.calls).toEqual([]);
    expect(feed.songs).toBe(songs);
  });

  it('becomes failed when the first request fails and receives it again when asked by the user', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const entries = makeServerSongs(3);
    const server = createServer(entries);
    let isFailing = true;
    const calls: (SongBatchCursor | null)[] = [];
    const feed = new SongFeed(ALL_SONGS_QUERY, (query, after) => {
      calls.push(after);
      return isFailing ? Promise.reject(new Error('offline')) : server.loadBatch(query, after);
    });

    await feed.requestMore();

    expect(feed.status).toBe('failed');
    expect(feed.songs).toEqual([]);

    await feed.requestMore();

    expect(calls).toEqual([null]);

    isFailing = false;
    await feed.requestMoreFromUser();

    expect(calls).toEqual([null, null]);
    expect(feed.status).toBe('complete');
    expect(feed.songs).toEqual(entries.map((entry) => entry.song));
  });

  it('shares the in-flight request instead of loading again', async () => {
    const pending = deferred<SongBatch>();
    const loadBatch = vi.fn(() => pending.promise);
    const feed = new SongFeed(ALL_SONGS_QUERY, loadBatch);

    const firstRequest = feed.requestMore();
    expect(feed.status).toBe('loading');
    const secondRequest = feed.requestMore();
    pending.resolve({
      songs: [makeSong('a')],
      next: null,
    });
    await Promise.all([firstRequest, secondRequest]);

    expect(loadBatch).toHaveBeenCalledTimes(1);
    expect(feed.songs).toEqual([makeSong('a')]);
  });

  it('keeps songs and cursor on failure and resumes from the same cursor only when asked by the user', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const entries = makeServerSongs(250);
    const server = createServer(entries);
    let isFailing = false;
    const calls: (SongBatchCursor | null)[] = [];
    const feed = new SongFeed(ALL_SONGS_QUERY, (query, after) => {
      calls.push(after);
      return isFailing ? Promise.reject(new Error('offline')) : server.loadBatch(query, after);
    });

    await feed.requestMore();
    const loaded = feed.songs;
    isFailing = true;
    await expect(feed.requestMore()).resolves.toBeUndefined();

    expect(feed.status).toBe('failed');
    expect(feed.songs).toBe(loaded);
    expect(warn).toHaveBeenCalledTimes(1);

    isFailing = false;
    await feed.requestMore();
    expect(calls).toHaveLength(2);
    await feed.requestRemaining();

    expect(calls[1]).toEqual(calls[2]);
    expect(feed.songs).toEqual(entries.map((entry) => entry.song));
  });

  it('stops requesting the remaining songs at a failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const server = createServer(makeServerSongs(300));
    let calls = 0;
    const feed = new SongFeed(ALL_SONGS_QUERY, (query, after) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error('offline')) : server.loadBatch(query, after);
    });

    await feed.requestRemaining();

    expect(calls).toBe(2);
    expect(feed.status).toBe('failed');
    expect(feed.songs).toHaveLength(PAGE_SIZE);
  });

  it('applies a saved chart id and level to its lane count and difficulty of a listed song', async () => {
    const song = makeSong('a', {
      charts: {
        4: {
          easy: {
            id: 'c1',
            level: 1,
          },
        },
        6: {
          hard: {
            id: 'c6',
            level: 1,
          },
        },
      },
    });
    const other = makeSong('b');
    const feed = await loadFeedOf([song, other]);
    const listener = vi.fn();
    feed.subscribe(listener);

    const saved = feed.applySavedChart('a', 4, 'hard', {
      id: 'c2',
      level: 3.5,
    });

    expect(saved).toEqual({
      ...song,
      charts: {
        4: {
          easy: {
            id: 'c1',
            level: 1,
          },
          hard: {
            id: 'c2',
            level: 3.5,
          },
        },
        6: {
          hard: {
            id: 'c6',
            level: 1,
          },
        },
      },
    });
    expect(saved?.charts[6]).toBe(song.charts[6]);
    expect(feed.songs).toEqual([saved, other]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the list when the saved chart id and level are already listed', async () => {
    const song = makeSong('a', {
      charts: {
        4: {
          easy: {
            id: 'c1',
            level: 2,
          },
        },
      },
    });
    const feed = await loadFeedOf([song]);
    const songs = feed.songs;
    const listener = vi.fn();
    feed.subscribe(listener);

    expect(
      feed.applySavedChart('a', 4, 'easy', {
        id: 'c1',
        level: 2,
      }),
    ).toBe(song);
    expect(feed.songs).toBe(songs);
    expect(listener).not.toHaveBeenCalled();
  });

  it('applies a saved level when only the level of a listed chart changed', async () => {
    const song = makeSong('a', {
      charts: {
        4: {
          easy: {
            id: 'c1',
            level: 2,
          },
        },
      },
    });
    const feed = await loadFeedOf([song]);
    const listener = vi.fn();
    feed.subscribe(listener);

    const saved = feed.applySavedChart('a', 4, 'easy', {
      id: 'c1',
      level: 1,
    });

    expect(saved?.charts).toEqual({
      4: {
        easy: {
          id: 'c1',
          level: 1,
        },
      },
    });
    expect(feed.songs).toEqual([saved]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('ignores a saved chart for a song it has not loaded', async () => {
    const feed = await loadFeedOf([makeSong('a')]);
    const songs = feed.songs;
    const listener = vi.fn();
    feed.subscribe(listener);

    expect(
      feed.applySavedChart('missing', 4, 'easy', {
        id: 'c1',
        level: 1,
      }),
    ).toBeUndefined();
    expect(feed.songs).toBe(songs);
    expect(listener).not.toHaveBeenCalled();
  });

  it('notifies subscribers when a request starts and ends until they unsubscribe', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const server = createServer(makeServerSongs(150));
    let isFailing = false;
    const feed = new SongFeed(ALL_SONGS_QUERY, (query, after) =>
      isFailing ? Promise.reject(new Error('offline')) : server.loadBatch(query, after),
    );
    const statuses: string[] = [];
    const unsubscribe = feed.subscribe(() => statuses.push(feed.status));

    await feed.requestMore();
    isFailing = true;
    await feed.requestMore();

    expect(statuses).toEqual(['loading', 'hasMore', 'loading', 'failed']);

    unsubscribe();
    isFailing = false;
    await feed.requestMoreFromUser();

    expect(statuses).toHaveLength(4);
    expect(feed.status).toBe('complete');
  });
});

describe('SharedSongFeeds', () => {
  const cover: SongQuery = {
    category: 'cover',
    title: '',
    level: null,
  };

  it('keeps one feed per category and the catalog for all, but a new one per title search', async () => {
    const server = createServer(makeServerSongs(3));
    const feeds = new SharedSongFeeds(server.loadBatch);

    const coverFeed = feeds.create(cover);
    await coverFeed.requestMore();

    expect(feeds.create(cover)).toBe(coverFeed);
    expect(feeds.create(ALL_SONGS_QUERY)).toBe(feeds.catalog);
    const search = {
      ...cover,
      title: 'star',
    };
    expect(feeds.create(search)).not.toBe(feeds.create(search));
    expect(server.calls).toHaveLength(1);
  });

  it('keeps one feed per category for the last level range and a new one when the range changes', async () => {
    const server = createServer(makeServerSongs(3));
    const feeds = new SharedSongFeeds(server.loadBatch);
    const coverFeed = feeds.create(cover);
    await coverFeed.requestMore();
    const level = {
      laneCount: 4,
      min: 2,
      max: 3.5,
    } as const;
    const leveled: SongQuery = {
      ...cover,
      level,
    };
    const leveledAll: SongQuery = {
      ...ALL_SONGS_QUERY,
      level,
    };

    const first = feeds.create(leveled);
    const firstAll = feeds.create(leveledAll);

    expect(first).not.toBe(coverFeed);
    expect(first.query).toBe(leveled);
    expect(firstAll).not.toBe(feeds.catalog);
    expect(
      feeds.create({
        ...cover,
        level: { ...level },
      }),
    ).toBe(first);
    expect(feeds.create(leveledAll)).toBe(firstAll);
    expect(feeds.create(cover)).toBe(coverFeed);

    const changed = feeds.create({
      ...cover,
      level: {
        ...level,
        max: 4,
      },
    });

    expect(changed).not.toBe(first);
    expect(feeds.create(leveled)).not.toBe(first);
    expect(server.calls).toHaveLength(1);
  });

  it('starts an empty catalog from the beginning', async () => {
    const server = createServer(makeServerSongs(3));
    const feeds = new SharedSongFeeds(server.loadBatch);

    expect(feeds.catalog.songs).toEqual([]);
    expect(feeds.catalog.status).toBe('hasMore');

    await feeds.catalog.requestMore();

    expect(server.calls).toEqual([
      {
        query: ALL_SONGS_QUERY,
        after: null,
      },
    ]);
    expect(feeds.catalog.songs.map((song) => song.id)).toEqual(
      makeServerSongs(3).map((entry) => entry.song.id),
    );
  });

  it('applies a saved chart to the catalog, every kept category and the kept level feeds', async () => {
    const song = makeSong('a');
    const loadBatch = (): Promise<SongBatch> =>
      Promise.resolve({
        songs: [song],
        next: null,
      });
    const feeds = new SharedSongFeeds(loadBatch);
    await feeds.catalog.requestMore();
    const coverFeed = feeds.create(cover);
    await coverFeed.requestMore();
    const leveledFeed = feeds.create({
      ...cover,
      level: {
        laneCount: 4,
        min: 1,
        max: 5,
      },
    });
    await leveledFeed.requestMore();

    feeds.applySavedChart('a', 4, 'easy', {
      id: 'c1',
      level: 4,
    });

    expect(feeds.catalog.songs[0]?.charts).toEqual({
      4: {
        easy: {
          id: 'c1',
          level: 4,
        },
      },
    });
    expect(coverFeed.songs[0]?.charts).toEqual({
      4: {
        easy: {
          id: 'c1',
          level: 4,
        },
      },
    });
    expect(leveledFeed.songs[0]?.charts).toEqual({
      4: {
        easy: {
          id: 'c1',
          level: 4,
        },
      },
    });
  });
});
