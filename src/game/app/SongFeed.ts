import { ALL_SONGS_QUERY, withSavedChart } from '../../data/songs.js';
import { isShallowEqual } from '../../shallowEqual.js';
import type {
  Song,
  SongBatch,
  SongBatchCursor,
  SongCategory,
  SongChart,
  SongFilter,
  SongLevelQuery,
  SongQuery,
} from '../../data/songs.js';
import type { Difficulty, LaneCount } from '../../rhythm/types.js';

export type SongBatchLoader = (
  query: SongQuery,
  after: SongBatchCursor | null,
) => Promise<SongBatch>;

// after 의 null 은 처음부터 받는다는 뜻이다.
type FeedProgress =
  | { readonly kind: 'hasMore'; readonly after: SongBatchCursor | null }
  | {
      readonly kind: 'loading';
      readonly after: SongBatchCursor | null;
      readonly request: Promise<void>;
    }
  | { readonly kind: 'failed'; readonly after: SongBatchCursor | null }
  | { readonly kind: 'complete' };

export type SongFeedStatus = FeedProgress['kind'];

export class SongFeed {
  private loaded: readonly Song[] = [];
  private progress: FeedProgress = {
    kind: 'hasMore',
    after: null,
  };
  private readonly listeners = new Set<() => void>();

  constructor(
    readonly query: SongQuery,
    private readonly loadBatch: SongBatchLoader,
  ) {}

  get songs(): readonly Song[] {
    return this.loaded;
  }

  get status(): SongFeedStatus {
    return this.progress.kind;
  }

  async requestMore(): Promise<void> {
    if (this.progress.kind === 'failed') {
      return;
    }
    return this.requestNext();
  }

  // 실패 뒤 다시 받기는 사용자 입력으로만 일어나야 실패 알림이 요청을 부르는 루프가 생기지 않는다.
  async requestMoreFromUser(): Promise<void> {
    return this.requestNext();
  }

  async requestRemaining(): Promise<void> {
    do {
      await this.requestNext();
    } while (this.progress.kind === 'hasMore' || this.progress.kind === 'loading');
  }

  applySavedChart(
    songId: string,
    laneCount: LaneCount,
    difficulty: Difficulty,
    chart: SongChart,
  ): Song | undefined {
    if (!this.loaded.some((song) => song.id === songId)) {
      return undefined;
    }
    const { songs, saved } = withSavedChart(this.loaded, songId, laneCount, difficulty, chart);
    if (songs !== this.loaded) {
      this.loaded = songs;
      this.notify();
    }
    return saved;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async requestNext(): Promise<void> {
    switch (this.progress.kind) {
      case 'complete':
        return;
      case 'loading':
        return this.progress.request;
      case 'hasMore':
      case 'failed': {
        const { after } = this.progress;
        const request = this.loadNext(after);
        this.progress = {
          kind: 'loading',
          after,
          request,
        };
        this.notify();
        return request;
      }
    }
  }

  private async loadNext(after: SongBatchCursor | null): Promise<void> {
    try {
      const batch = await this.loadBatch(this.query, after);
      if (batch.songs.length > 0) {
        this.loaded = [...this.loaded, ...batch.songs];
      }
      this.progress = toProgress(batch.next);
    } catch (error) {
      console.warn('Failed to load song batch', error);
      this.progress = {
        kind: 'failed',
        after,
      };
    }
    this.notify();
  }

  private notify(): void {
    this.listeners.forEach((listener) => listener());
  }
}

function toProgress(next: SongBatchCursor | null): FeedProgress {
  return next === null
    ? { kind: 'complete' }
    : {
        kind: 'hasMore',
        after: next,
      };
}

export interface SongFeeds {
  readonly catalog: SongFeed;
  create(query: SongQuery): SongFeed;
}

export class SharedSongFeeds implements SongFeeds {
  readonly catalog: SongFeed;
  private readonly categories = new Map<SongCategory, SongFeed>();
  private levelFeeds: {
    readonly level: SongLevelQuery;
    readonly feeds: Map<SongFilter, SongFeed>;
  } | null = null;

  constructor(private readonly loadBatch: SongBatchLoader) {
    this.catalog = new SongFeed(ALL_SONGS_QUERY, loadBatch);
  }

  create(query: SongQuery): SongFeed {
    if (query.title !== '') {
      return new SongFeed(query, this.loadBatch);
    }
    const { level } = query;
    if (level !== null) {
      if (this.levelFeeds === null || !isShallowEqual(this.levelFeeds.level, level)) {
        this.levelFeeds = {
          level,
          feeds: new Map(),
        };
      }
      const kept = this.levelFeeds.feeds.get(query.category);
      if (kept !== undefined) {
        return kept;
      }
      const feed = new SongFeed(query, this.loadBatch);
      this.levelFeeds.feeds.set(query.category, feed);
      return feed;
    }
    if (query.category === 'all') {
      return this.catalog;
    }
    const cached = this.categories.get(query.category);
    if (cached !== undefined) {
      return cached;
    }
    const feed = new SongFeed(query, this.loadBatch);
    this.categories.set(query.category, feed);
    return feed;
  }

  // 저장한 채보가 어느 탭으로 돌아가도 보이도록 받아 둔 목록 모두에 반영한다.
  applySavedChart(
    songId: string,
    laneCount: LaneCount,
    difficulty: Difficulty,
    chart: SongChart,
  ): void {
    [this.catalog, ...this.categories.values(), ...(this.levelFeeds?.feeds.values() ?? [])].forEach(
      (feed) => feed.applySavedChart(songId, laneCount, difficulty, chart),
    );
  }
}
