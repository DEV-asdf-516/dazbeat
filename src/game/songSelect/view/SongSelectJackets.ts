import type { Song } from '../../../data/songs.js';
import type { JacketRange } from '../state/songSelectState.js';

export interface JacketTextures {
  loadedSongIds(): readonly string[];
  queue(songs: readonly Song[], onError: (song: Song) => void): void;
  start(): void;
  remove(songIds: readonly string[]): void;
}

type Lifecycle =
  | { readonly kind: 'unranged' }
  | { readonly kind: 'idle'; readonly range: JacketRange }
  | { readonly kind: 'loading'; readonly range: JacketRange }
  | { readonly kind: 'closed' };

function isSameSongs(next: readonly Song[], previous: readonly Song[]): boolean {
  return next.length === previous.length && next.every((song, index) => song === previous[index]);
}

export class SongSelectJackets {
  private state: Lifecycle = { kind: 'unranged' };
  private readonly failedSongIds = new Set<string>();

  constructor(private readonly textures: JacketTextures) {}

  preload(range: JacketRange): void {
    this.textures.queue(this.findUnready(range.visible), this.recordFailure);
  }

  show(range: JacketRange, inUse: readonly string[]): void {
    const state = this.state;
    if (state.kind === 'closed') {
      return;
    }
    if (
      state.kind !== 'unranged' &&
      isSameSongs(range.visible, state.range.visible) &&
      isSameSongs(range.adjacent, state.range.adjacent)
    ) {
      return;
    }
    if (state.kind !== 'unranged') {
      this.failedSongIds.clear();
    }
    this.removeOutside(range, inUse);
    if (state.kind === 'loading') {
      this.state = {
        kind: 'loading',
        range,
      };
      return;
    }
    this.state = {
      kind: 'idle',
      range,
    };
    const batch = this.findNextBatch(range);
    if (batch.length === 0) {
      return;
    }
    this.state = {
      kind: 'loading',
      range,
    };
    this.textures.queue(batch, this.recordFailure);
    this.textures.start();
  }

  complete(inUse: readonly string[]): void {
    const state = this.state;
    if (state.kind === 'closed' || state.kind === 'unranged') {
      return;
    }
    this.state = {
      kind: 'idle',
      range: state.range,
    };
    this.removeOutside(state.range, inUse);
    const batch = this.findNextBatch(state.range);
    if (batch.length === 0) {
      return;
    }
    this.state = {
      kind: 'loading',
      range: state.range,
    };
    this.textures.queue(batch, this.recordFailure);
    this.textures.start();
  }

  close(): void {
    this.state = { kind: 'closed' };
  }

  private readonly recordFailure = (song: Song): void => {
    if (this.state.kind !== 'closed') {
      this.failedSongIds.add(song.id);
    }
  };

  private findUnready(songs: readonly Song[]): Song[] {
    const loaded = new Set(this.textures.loadedSongIds());
    return songs.filter((song) => !loaded.has(song.id) && !this.failedSongIds.has(song.id));
  }

  private removeOutside(range: JacketRange, inUse: readonly string[]): void {
    const keep = new Set([
      ...[...range.visible, ...range.adjacent].map((song) => song.id),
      ...inUse,
    ]);
    this.textures.remove(this.textures.loadedSongIds().filter((songId) => !keep.has(songId)));
  }

  // 보이는 곡을 먼저 불러오고, 다 불러왔으면 앞뒤 쪽 곡을 불러온다.
  private findNextBatch(range: JacketRange): Song[] {
    const visible = this.findUnready(range.visible);
    return visible.length > 0 ? visible : this.findUnready(range.adjacent);
  }
}
