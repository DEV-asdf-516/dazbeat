import { describe, expect, it } from 'vitest';
import { ALL_SONGS_QUERY } from '../../../../src/data/songs.js';
import type { Song, SongFilter } from '../../../../src/data/songs.js';
import { SongFeed } from '../../../../src/game/app/SongFeed.js';
import type { SongSelectRestore } from '../../../../src/game/app/sceneRoutes.js';
import type { Difficulty, LaneCount } from '../../../../src/rhythm/types.js';
import { recordKey } from '../../../../src/storage/chartRecords.js';
import type { ChartRecord, ChartRecords } from '../../../../src/storage/chartRecords.js';
import {
  clickControlsHelp,
  isControlsHelpShown,
  withControlsOpen,
} from '../../../../src/game/app/controlsGuide.js';
import {
  isActionEnabled,
  getActionAppearance,
  focusLevelSlider,
  getChangedRegions,
  getChangedRowIndices,
  getJacketRange,
  getListMotion,
  getLoadingMoreAnchor,
  getSelectedLevel,
  getSelectedRecordView,
  getShiftedRowIndices,
  isListScrolled,
  getPlayableSelection,
  getSongRow,
  getSongDifficultyAppearance,
  getSongSelectNotice,
  getSongSelectRestore,
  hoverSongSelectButton,
  pressSongSelectButton,
  unhoverSongSelectButton,
  isNearLoadedEnd,
  moveDifficulty,
  moveLevelHandle,
  moveSong,
  openSongSelect,
  readSongSelectShortcut,
  releaseHover,
  selectDifficulty,
  selectRandomSong,
  selectSong,
  setHover,
  withFilter,
  withLevelRange,
  withLocalRecords,
  withSongs,
} from '../../../../src/game/songSelect/state/songSelectState.js';
import type {
  SongRowView,
  SongSelectState,
  SongSelectView,
} from '../../../../src/game/songSelect/state/songSelectState.js';

function makeSong(id: string, category: Song['category'], charts: Song['charts']): Song {
  return {
    id,
    title: id,
    category,
    youtubeVideoId: 'aaaaaaaaaaa',
    jacketUrl: `http://pb.test/api/files/songs/${id}/jacket.png`,
    accentColor: 0xffffff,
    constellation: 'gemini',
    gameStartMs: 0,
    gameEndMs: 30000,
    charts,
  };
}

const ROW_COUNT = 3;

function createState(
  songs: readonly Song[],
  filter: SongFilter,
  laneCount: LaneCount,
  visibleRowCount = ROW_COUNT,
): SongSelectState {
  const catalog = new SongFeed(ALL_SONGS_QUERY, () => Promise.reject(new Error('Not used')));
  const { state } = openSongSelect(catalog, laneCount, visibleRowCount, undefined);
  return withFilter(state, filter, songs);
}

async function restoreState(
  songs: readonly Song[],
  filter: SongFilter,
  laneCount: LaneCount,
  target: Omit<SongSelectRestore, 'feed' | 'tabPositions'>,
  visibleRowCount = ROW_COUNT,
): Promise<SongSelectState> {
  const feed = new SongFeed(
    {
      ...ALL_SONGS_QUERY,
      category: filter,
    },
    () =>
      Promise.resolve({
        songs,
        next: null,
      }),
  );
  await feed.requestRemaining();
  return openSongSelect(feed, laneCount, visibleRowCount, {
    ...target,
    feed,
    tabPositions: new Map(),
  }).state;
}

function makeSongs(count: number): readonly Song[] {
  return Array.from({ length: count }, (_, index) =>
    makeSong(`song-${index}`, 'original', FULL_SONG.charts),
  );
}

function windowRows(state: SongSelectState): SongRowView[] {
  return Array.from({ length: state.visibleRowCount }, (_, slot) =>
    getSongRow(state, state.topIndex + slot),
  );
}

function songOf(state: SongSelectState): Song | undefined {
  return state.current.kind === 'song' ? state.current.song : undefined;
}

function indexOf(state: SongSelectState): number | null {
  return state.current.kind === 'song' ? state.current.index : null;
}

function difficultyOf(state: SongSelectState): Difficulty | null {
  return getPlayableSelection(state)?.difficulty ?? null;
}

const FULL_SONG = makeSong('full', 'original', {
  4: {
    easy: {
      id: 'easy.json',
      level: 1,
    },
    normal: {
      id: 'normal.json',
      level: 1,
    },
    hard: {
      id: 'hard.json',
      level: 1,
    },
    expert: {
      id: 'expert.json',
      level: 1,
    },
  },
});
const EASY_HARD_SONG = makeSong('easy-hard', 'original', {
  4: {
    easy: {
      id: 'easy.json',
      level: 1,
    },
    hard: {
      id: 'hard.json',
      level: 1,
    },
  },
});
const COVER_SONG = makeSong('cover', 'cover', {
  4: {
    normal: {
      id: 'normal.json',
      level: 1,
    },
    hard: {
      id: 'hard.json',
      level: 1,
    },
  },
});
const NO_CHART_SONG = makeSong('no-chart', 'original', {});
const SONGS: readonly Song[] = [FULL_SONG, EASY_HARD_SONG, COVER_SONG];
const ORIGINAL_SONGS: readonly Song[] = [FULL_SONG, EASY_HARD_SONG];
const PLAYED: ChartRecord = {
  score: 500000,
  accuracy: 0.8,
  maxCombo: 40,
};
const CLEARED: ChartRecord = {
  score: 900000,
  accuracy: 0.95,
  maxCombo: 120,
};

function nodeIds(rows: readonly SongRowView[]): (string | null)[] {
  return rows.map((row) => (row.kind === 'song' ? row.nodeId : null));
}

function viewOf(
  state: SongSelectState,
  overrides: Partial<Omit<SongSelectView, 'state'>> = {},
): SongSelectView {
  return {
    state,
    notice: null,
    isLoadingMore: false,
    ...overrides,
  };
}

describe('opening the song list', () => {
  it('starts on the given filter with the first song and its first available difficulty', () => {
    const state = createState([EASY_HARD_SONG, FULL_SONG], 'original', 4);

    expect(state.filter).toBe('original');
    expect(indexOf(state)).toBe(0);
    expect(difficultyOf(state)).toBe('easy');
    expect(songOf(state)).toBe(EASY_HARD_SONG);
  });

  it('has no song or difficulty when there are no songs', () => {
    const state = createState([], 'all', 4);

    expect(state.current).toEqual({
      kind: 'none',
      difficulty: null,
    });
  });
});

describe('moveSong', () => {
  it('stops at the top and bottom of the list', () => {
    const initial = createState(SONGS, 'all', 4);

    expect(indexOf(moveSong(initial, -1))).toBe(0);
    const last = moveSong(moveSong(initial, 1), 1);
    expect(indexOf(last)).toBe(2);
    expect(indexOf(moveSong(last, 1))).toBe(2);
  });

  it('keeps the current difficulty when the new song has it', () => {
    const onHard = selectDifficulty(createState(SONGS, 'all', 4), 'hard');

    expect(difficultyOf(moveSong(onHard, 1))).toBe('hard');
  });

  it('switches to the first available difficulty when the new song lacks the current one', () => {
    const onNormal = selectDifficulty(createState(SONGS, 'all', 4), 'normal');

    expect(difficultyOf(moveSong(onNormal, 1))).toBe('easy');
  });
});

describe('selectSong', () => {
  it('ignores out-of-range indexes', () => {
    const initial = createState(SONGS, 'all', 4);

    expect(selectSong(initial, -1)).toEqual(initial);
    expect(selectSong(initial, SONGS.length)).toEqual(initial);
  });

  it('selects the song and applies the difficulty rule', () => {
    const onExpert = selectDifficulty(createState(SONGS, 'all', 4), 'expert');
    const state = selectSong(onExpert, 2);

    expect(songOf(state)).toBe(COVER_SONG);
    expect(difficultyOf(state)).toBe('normal');
  });
});

describe('selectRandomSong', () => {
  it('never picks the current song', () => {
    const state = createState(SONGS, 'all', 4);

    [0, 0.5, 0.99].forEach((value) =>
      expect(songOf(selectRandomSong(state, () => value))).not.toBe(FULL_SONG),
    );
  });

  it('picks the candidate the random value points at in list order', () => {
    const state = moveSong(createState(SONGS, 'all', 4), 1);

    expect(songOf(selectRandomSong(state, () => 0))).toBe(FULL_SONG);
    expect(songOf(selectRandomSong(state, () => 0.5))).toBe(COVER_SONG);
  });

  it('does not pick a song without charts', () => {
    const state = createState([FULL_SONG, NO_CHART_SONG, COVER_SONG], 'all', 4);

    expect(songOf(selectRandomSong(state, () => 0))).toBe(COVER_SONG);
    expect(songOf(selectRandomSong(state, () => 0.99))).toBe(COVER_SONG);
  });

  it('keeps the current difficulty when the picked song has it', () => {
    const state = selectDifficulty(createState(SONGS, 'all', 4), 'hard');

    expect(difficultyOf(selectRandomSong(state, () => 0))).toBe('hard');
  });

  it('switches to the first available difficulty when the picked song lacks the current one', () => {
    const state = selectDifficulty(createState(SONGS, 'all', 4), 'normal');

    const next = selectRandomSong(state, () => 0);

    expect(songOf(next)).toBe(EASY_HARD_SONG);
    expect(difficultyOf(next)).toBe('easy');
  });

  it('is disabled and keeps the state with one playable song or less', () => {
    const state = createState([FULL_SONG, NO_CHART_SONG], 'all', 4);

    expect(isActionEnabled(state, 'random')).toBe(false);
    expect(selectRandomSong(state, () => 0)).toBe(state);
    expect(isActionEnabled(createState(SONGS, 'all', 4), 'random')).toBe(true);
  });

  it('is disabled for an empty list', () => {
    const state = createState([], 'all', 4);

    expect(isActionEnabled(state, 'random')).toBe(false);
    expect(selectRandomSong(state, () => 0)).toBe(state);
  });

  it('picks only songs with charts of the state lane count', () => {
    const fiveLaneSong = makeSong('five-lane', 'original', {
      5: {
        easy: {
          id: 'easy-5k.json',
          level: 1,
        },
      },
    });
    const state = createState([FULL_SONG, fiveLaneSong, COVER_SONG], 'all', 4);

    expect(songOf(selectRandomSong(state, () => 0))).toBe(COVER_SONG);
    expect(songOf(selectRandomSong(state, () => 0.99))).toBe(COVER_SONG);
    expect(isActionEnabled(createState([FULL_SONG, fiveLaneSong], 'all', 4), 'random')).toBe(false);
  });

  it('picks from every candidate when the current song has no charts', () => {
    const state = createState([NO_CHART_SONG, FULL_SONG, COVER_SONG], 'all', 4);

    expect(songOf(selectRandomSong(state, () => 0))).toBe(FULL_SONG);
    expect(songOf(selectRandomSong(state, () => 0.5))).toBe(COVER_SONG);
  });
});

describe('moveDifficulty', () => {
  it('skips difficulties without a chart and stops at the ends', () => {
    const state = selectSong(createState(SONGS, 'all', 4), 1);

    expect(difficultyOf(state)).toBe('easy');
    expect(difficultyOf(moveDifficulty(state, 'previous'))).toBe('easy');
    const hard = moveDifficulty(state, 'next');
    expect(difficultyOf(hard)).toBe('hard');
    expect(difficultyOf(moveDifficulty(hard, 'next'))).toBe('hard');
  });
});

describe('song without charts', () => {
  it('is selected without a chart and ignores difficulty changes', () => {
    const state = createState([NO_CHART_SONG, FULL_SONG], 'all', 4);

    expect(state.current).toEqual({
      kind: 'song',
      index: 0,
      song: NO_CHART_SONG,
      chart: null,
    });
    expect(getPlayableSelection(state)).toBeNull();
    expect(moveDifficulty(state, 'next')).toBe(state);
    expect(selectDifficulty(state, 'easy')).toBe(state);
    expect(
      getSongDifficultyAppearance(
        setHover(state, {
          kind: 'difficulty',
          difficulty: 'easy',
        }),
        'easy',
      ),
    ).toBe('disabled');
  });

  it('picks the first chart of the next song after passing a song without charts', () => {
    const onExpert = selectDifficulty(createState([FULL_SONG, NO_CHART_SONG], 'all', 4), 'expert');
    const noChart = moveSong(onExpert, 1);

    expect(difficultyOf(noChart)).toBeNull();
    expect(difficultyOf(moveSong(noChart, -1))).toBe('easy');
  });
});

describe('selectDifficulty', () => {
  it('keeps the state for a difficulty without a chart', () => {
    const state = selectSong(createState(SONGS, 'all', 4), 1);

    expect(selectDifficulty(state, 'normal')).toEqual(state);
  });

  it('selects an available difficulty', () => {
    const state = selectSong(createState(SONGS, 'all', 4), 1);

    expect(difficultyOf(selectDifficulty(state, 'hard'))).toBe('hard');
  });
});

describe('withFilter', () => {
  it('selects the first song of the new list and keeps the selected difficulty', () => {
    const onHard = selectDifficulty(moveSong(createState(SONGS, 'all', 4), 1), 'hard');
    const cover = withFilter(onHard, 'cover', [COVER_SONG]);

    expect(cover.filter).toBe('cover');
    expect(cover.songs).toEqual([COVER_SONG]);
    expect(indexOf(cover)).toBe(0);
    expect(difficultyOf(cover)).toBe('hard');
  });

  it('switches to the first available difficulty when the first song lacks the selected one', () => {
    const onEasy = createState(ORIGINAL_SONGS, 'original', 4);

    expect(difficultyOf(withFilter(onEasy, 'cover', [COVER_SONG]))).toBe('normal');
  });

  it('remembers the difficulty through an empty list until songs arrive', () => {
    const onHard = selectDifficulty(createState(ORIGINAL_SONGS, 'all', 4), 'hard');
    const empty = withFilter(onHard, 'cover', []);

    expect(empty.current).toEqual({
      kind: 'none',
      difficulty: 'hard',
    });
    const loaded = withSongs(empty, [COVER_SONG]);
    expect(songOf(loaded)).toBe(COVER_SONG);
    expect(difficultyOf(loaded)).toBe('hard');
    expect(difficultyOf(withFilter(empty, 'original', ORIGINAL_SONGS))).toBe('hard');
  });

  it('keeps the row of the song when coming back to a tab even if the song moved', () => {
    const list = makeSongs(10);
    const scrolled = selectSong(createState(list, 'all', 4, 4), 6);
    const cover = withFilter(scrolled, 'cover', [COVER_SONG]);
    const back = withFilter(cover, 'all', [FULL_SONG, EASY_HARD_SONG, ...list]);

    expect(scrolled.topIndex).toBe(4);
    expect(cover.topIndex).toBe(0);
    expect(indexOf(back)).toBe(8);
    expect(back.topIndex).toBe(6);
  });

  it('fits the kept row to the end of the list', () => {
    const list = makeSongs(10);
    const scrolled = selectSong(createState(list, 'all', 4, 4), 6);
    const back = withFilter(withFilter(scrolled, 'cover', [COVER_SONG]), 'all', list.slice(0, 7));

    expect(indexOf(back)).toBe(6);
    expect(back.topIndex).toBe(3);
  });

  it('starts at the top of a list with another level range', () => {
    const scrolled = selectSong(createState(makeSongs(10), 'all', 4, 4), 6);
    const ranged = moveLevelHandle(focusLevelSlider(scrolled), 'next');

    expect(withFilter(ranged, 'cover', [COVER_SONG]).topIndex).toBe(0);
    expect(withFilter(ranged, 'all', makeSongs(10)).topIndex).toBe(0);
    expect(withLevelRange(scrolled, null, makeSongs(10)).topIndex).toBe(0);
  });
});

describe('opening the song list with a restore target', () => {
  const restored = (
    songs: readonly Song[],
    target: Parameters<typeof restoreState>[3],
    visibleRowCount = ROW_COUNT,
  ): Promise<SongSelectState> => restoreState(songs, 'cover', 4, target, visibleRowCount);

  it('finds the song by id even when its position changed', async () => {
    const state = await restored(SONGS, {
      index: 0,
      topIndex: 0,
      songId: COVER_SONG.id,
      difficulty: 'hard',
    });

    expect(songOf(state)).toBe(COVER_SONG);
    expect(indexOf(state)).toBe(2);
    expect(difficultyOf(state)).toBe('hard');
  });

  it('uses the index clamped to the list when the song id is null or missing', async () => {
    expect(
      indexOf(
        await restored(SONGS, {
          index: 1,
          topIndex: 0,
          songId: null,
          difficulty: null,
        }),
      ),
    ).toBe(1);
    expect(
      indexOf(
        await restored(SONGS, {
          index: 99,
          topIndex: 0,
          songId: 'missing',
          difficulty: null,
        }),
      ),
    ).toBe(2);
    expect(
      indexOf(
        await restored(SONGS, {
          index: -3,
          topIndex: 0,
          songId: 'missing',
          difficulty: null,
        }),
      ),
    ).toBe(0);
  });

  it('falls back to the first difficulty of a song without the restored one', async () => {
    const state = await restored(SONGS, {
      index: 0,
      topIndex: 0,
      songId: COVER_SONG.id,
      difficulty: 'easy',
    });

    expect(difficultyOf(state)).toBe('normal');
  });

  it('has no song, no window offset and remembers the restored difficulty for an empty list', async () => {
    const state = await restored([], {
      index: 4,
      topIndex: 2,
      songId: COVER_SONG.id,
      difficulty: 'expert',
    });

    expect(state.filter).toBe('cover');
    expect(state.topIndex).toBe(0);
    expect(state.current).toEqual({
      kind: 'none',
      difficulty: 'expert',
    });
  });

  it('keeps the row the song was on even when the song is found at another index', async () => {
    const state = await restored(
      makeSongs(20),
      {
        index: 6,
        topIndex: 3,
        songId: 'song-9',
        difficulty: 'normal',
      },
      5,
    );

    expect(indexOf(state)).toBe(9);
    expect(state.topIndex).toBe(6);
    expect(difficultyOf(state)).toBe('normal');
  });

  it('fits the kept row to the ends of the list', async () => {
    const near = async (songId: string) => {
      const state = await restored(
        makeSongs(20),
        {
          index: 6,
          topIndex: 3,
          songId,
          difficulty: null,
        },
        5,
      );
      return state.topIndex;
    };

    expect(await near('song-1')).toBe(0);
    expect(await near('song-19')).toBe(15);
  });
});

describe('getSongSelectRestore', () => {
  const feed = new SongFeed(ALL_SONGS_QUERY, () => Promise.reject(new Error('Not used')));

  it('returns the feed with the position, song id and difficulty of the selected chart', () => {
    const state = selectDifficulty(moveSong(createState(SONGS, 'all', 4), 1), 'hard');

    expect(getSongSelectRestore(state, feed)).toEqual({
      feed,
      index: 1,
      topIndex: 0,
      songId: EASY_HARD_SONG.id,
      difficulty: 'hard',
      tabPositions: new Map(),
    });
  });

  it('returns the window position with the selected song', () => {
    const state = selectSong(createState(makeSongs(10), 'all', 4, 4), 5);

    expect(getSongSelectRestore(state, feed)).toMatchObject({
      index: 5,
      topIndex: 3,
      songId: 'song-5',
    });
  });

  it('has no difficulty for a song without charts', () => {
    const state = moveSong(createState([FULL_SONG, NO_CHART_SONG], 'all', 4), 1);

    expect(getSongSelectRestore(state, feed)).toEqual({
      feed,
      index: 1,
      topIndex: 0,
      songId: NO_CHART_SONG.id,
      difficulty: null,
      tabPositions: new Map(),
    });
  });

  it('returns the remembered difficulty without a song', () => {
    const onHard = selectDifficulty(createState(ORIGINAL_SONGS, 'all', 4), 'hard');

    expect(getSongSelectRestore(withFilter(onHard, 'cover', []), feed)).toEqual({
      feed,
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
            songId: FULL_SONG.id,
          },
        ],
      ]),
    });
  });
});

describe('immutability', () => {
  it('does not modify the input state', () => {
    const initial = createState(SONGS, 'all', 4);
    const snapshot = structuredClone(initial);

    moveSong(initial, 1);
    selectSong(initial, 2);
    moveDifficulty(initial, 'next');
    selectDifficulty(initial, 'hard');
    withFilter(initial, 'cover', [COVER_SONG]);
    withSongs(initial, [...SONGS, NO_CHART_SONG]);

    expect(initial).toEqual(snapshot);
  });
});

describe('getPlayableSelection', () => {
  it('returns the current song and difficulty', () => {
    expect(getPlayableSelection(createState(SONGS, 'all', 4))).toEqual({
      song: FULL_SONG,
      laneCount: 4,
      difficulty: 'easy',
      chartId: 'easy.json',
      level: 1,
    });
  });

  it('returns null without songs', () => {
    expect(getPlayableSelection(createState([], 'all', 4))).toBeNull();
  });

  it('returns null for a song without charts', () => {
    const noCharts = makeSong('none', 'original', {});
    expect(getPlayableSelection(createState([noCharts], 'all', 4))).toBeNull();
  });
});

describe('getSongRow', () => {
  const songAndSelection = (rows: readonly SongRowView[]) =>
    rows.map((row) => (row.kind === 'song' ? [row.song, row.appearance] : null));

  it('is all empty rows when there are no songs', () => {
    expect(windowRows(createState([], 'all', 4))).toEqual([
      { kind: 'empty' },
      { kind: 'empty' },
      { kind: 'empty' },
    ]);
  });

  it('selects the first row and fills the rest of a short list with empty rows', () => {
    expect(windowRows(createState([FULL_SONG, EASY_HARD_SONG], 'all', 4))).toEqual([
      {
        kind: 'song',
        song: FULL_SONG,
        appearance: 'selected',
        nodeId: 'R17',
        topRank: null,
        level: 1,
      },
      {
        kind: 'song',
        song: EASY_HARD_SONG,
        appearance: 'idle',
        nodeId: 'R15',
        topRank: null,
        level: 1,
      },
      { kind: 'empty' },
    ]);
  });

  it('moves the window so the next song stays visible below the selected row', () => {
    const list = makeSongs(4);

    expect(songAndSelection(windowRows(selectSong(createState(list, 'all', 4), 2)))).toEqual([
      [list[1], 'idle'],
      [list[2], 'selected'],
      [list[3], 'idle'],
    ]);
  });

  it('puts the last song on the last row at the end of the list', () => {
    const list = makeSongs(4);

    expect(songAndSelection(windowRows(selectSong(createState(list, 'all', 4), 3)))).toEqual([
      [list[1], 'idle'],
      [list[2], 'idle'],
      [list[3], 'selected'],
    ]);
  });

  it('shows the hovered row as hovered and keeps the selected row selected under hover', () => {
    const state = createState(makeSongs(3), 'all', 4);

    expect(
      songAndSelection(
        windowRows(
          setHover(state, {
            kind: 'row',
            slot: 1,
          }),
        ),
      ).map((row) => row?.[1]),
    ).toEqual(['selected', 'hovered', 'idle']);
    expect(
      songAndSelection(
        windowRows(
          setHover(state, {
            kind: 'row',
            slot: 0,
          }),
        ),
      ).map((row) => row?.[1]),
    ).toEqual(['selected', 'idle', 'idle']);
  });

  it('hovers the song in the hovered slot of the window', () => {
    const state = setHover(selectSong(createState(makeSongs(10), 'all', 4, 4), 5), {
      kind: 'row',
      slot: 1,
    });

    expect(state.topIndex).toBe(3);
    expect(songAndSelection(windowRows(state))).toEqual([
      [state.songs[3], 'idle'],
      [state.songs[4], 'hovered'],
      [state.songs[5], 'selected'],
      [state.songs[6], 'idle'],
    ]);
  });

  it('reads the record of the selected difficulty chart of each row song', () => {
    const onNormal = selectDifficulty(createState(SONGS, 'all', 4), 'normal');
    const records: ChartRecords = new Map([
      [recordKey(EASY_HARD_SONG.id, 4, 'easy'), CLEARED],
      [recordKey(COVER_SONG.id, 4, 'normal'), PLAYED],
    ]);

    expect(nodeIds(windowRows(withLocalRecords(onNormal, records)))).toEqual(['R17', 'R15', 'R18']);
  });

  it('shows the selection over the hover and the hover over the record', () => {
    const state = withLocalRecords(
      createState(SONGS, 'all', 4),
      new Map([
        [recordKey(FULL_SONG.id, 4, 'easy'), CLEARED],
        [recordKey(EASY_HARD_SONG.id, 4, 'easy'), CLEARED],
      ]),
    );
    const hoverAt = (slot: number) =>
      setHover(state, {
        kind: 'row',
        slot,
      });

    expect(nodeIds(windowRows(state))).toEqual(['R17', 'R18', 'R15']);
    expect(nodeIds(windowRows(hoverAt(0)))).toEqual(['R17', 'R18', 'R15']);
    expect(nodeIds(windowRows(hoverAt(1)))).toEqual(['R17', 'R16', 'R15']);
    expect(nodeIds(windowRows(hoverAt(2)))).toEqual(['R17', 'R18', 'R16']);
  });

  it('has no record chart in any row while a song without charts is selected', () => {
    expect(windowRows(createState([NO_CHART_SONG, FULL_SONG], 'all', 4))).toEqual([
      {
        kind: 'song',
        song: NO_CHART_SONG,
        appearance: 'selected',
        nodeId: 'R17',
        topRank: null,
        level: null,
      },
      {
        kind: 'song',
        song: FULL_SONG,
        appearance: 'idle',
        nodeId: 'R15',
        topRank: null,
        level: null,
      },
      { kind: 'empty' },
    ]);
  });
});

describe('chart levels', () => {
  const leveledSong = makeSong('leveled', 'original', {
    4: {
      easy: {
        id: 'leveled-easy',
        level: 2,
      },
      hard: {
        id: 'leveled-hard',
        level: 4.5,
      },
      expert: {
        id: 'leveled-expert',
        level: 1,
      },
    },
    5: {
      easy: {
        id: 'leveled-easy-5k',
        level: 1.5,
      },
    },
  });
  const otherLeveledSong = makeSong('other-leveled', 'cover', {
    4: {
      hard: {
        id: 'other-hard',
        level: 3,
      },
    },
  });
  const levels = (state: SongSelectState) =>
    windowRows(state).map((row) => (row.kind === 'song' ? row.level : undefined));

  it('is the level of the lane count and selected difficulty chart in each row and the detail', () => {
    const state = createState([leveledSong, otherLeveledSong], 'all', 4);

    expect(levels(state)).toEqual([2, null, undefined]);
    expect(getSelectedLevel(state)).toBe(2);
    expect(levels(createState([leveledSong, otherLeveledSong], 'all', 5))).toEqual([
      1.5,
      null,
      undefined,
    ]);
    expect(getSelectedLevel(createState([leveledSong], 'all', 5))).toBe(1.5);
  });

  it('follows the difficulty and the song the selection moves to', () => {
    const state = createState([leveledSong, otherLeveledSong], 'all', 4);
    const onHard = selectDifficulty(state, 'hard');

    expect(levels(onHard)).toEqual([4.5, 3, undefined]);
    expect(getSelectedLevel(onHard)).toBe(4.5);
    expect(getSelectedLevel(moveSong(onHard, 1))).toBe(3);
    expect(getSelectedLevel(moveDifficulty(onHard, 'next'))).toBe(1);
  });

  it('is null without a chart or a song', () => {
    expect(getSelectedLevel(createState([NO_CHART_SONG], 'all', 4))).toBeNull();
    expect(getSelectedLevel(createState([], 'all', 4))).toBeNull();
  });

  it('redraws the song info when only the selected level changes', () => {
    const state = createState([leveledSong, otherLeveledSong], 'all', 4);

    expect(getChangedRegions(viewOf(state), viewOf(selectDifficulty(state, 'hard')))).toContain(
      'songInfo',
    );
  });
});

describe('getActionAppearance', () => {
  it('disables RANDOM when there is only one song to pick', () => {
    expect(getActionAppearance(createState([FULL_SONG], 'all', 4), 'random')).toBe('disabled');
  });

  it('disables PLAY on a song without charts even when hovered', () => {
    const state = setHover(createState([NO_CHART_SONG, FULL_SONG], 'all', 4), {
      kind: 'action',
      action: 'play',
    });

    expect(getActionAppearance(state, 'play')).toBe('disabled');
  });

  it('shows the hovered action as hovered and the other as idle', () => {
    const state = setHover(createState(SONGS, 'all', 4), {
      kind: 'action',
      action: 'random',
    });

    expect(getActionAppearance(state, 'random')).toBe('hovered');
    expect(getActionAppearance(state, 'play')).toBe('idle');
  });
});

describe('list window', () => {
  const list = makeSongs(12);
  const walk = (state: SongSelectState, delta: number, steps: number): SongSelectState[] =>
    Array.from({ length: steps }).reduce<SongSelectState[]>(
      (states) => [...states, moveSong(states[states.length - 1] ?? state, delta)],
      [],
    );

  it('moves one row at a time once the selection reaches the second row from the bottom', () => {
    const states = walk(createState(list, 'all', 4, 5), 1, 11);

    expect(states.map((state) => state.topIndex)).toEqual([0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 7]);
    expect(states.map((state) => (indexOf(state) ?? 0) - state.topIndex)).toEqual([
      1, 2, 3, 3, 3, 3, 3, 3, 3, 3, 4,
    ]);
  });

  it('moves one row at a time once the selection reaches the second row from the top', () => {
    const last = selectSong(createState(list, 'all', 4, 5), 11);
    const states = walk(last, -1, 11);

    expect(last.topIndex).toBe(7);
    expect(states.map((state) => state.topIndex)).toEqual([7, 7, 7, 6, 5, 4, 3, 2, 1, 0, 0]);
    expect(states.map((state) => (indexOf(state) ?? 0) - state.topIndex)).toEqual([
      3, 2, 1, 1, 1, 1, 1, 1, 1, 1, 0,
    ]);
  });

  it('stays at the top when every song fits in the window', () => {
    const state = createState(makeSongs(3), 'all', 4, 5);

    expect(selectSong(state, 2).topIndex).toBe(0);
    expect(createState([], 'all', 4, 5).topIndex).toBe(0);
  });

  it('follows wheel moves of several rows, clicks and random picks with the same rule', () => {
    const state = createState(list, 'all', 4, 5);

    expect(moveSong(state, 6).topIndex).toBe(3);
    expect(selectSong(state, 4).topIndex).toBe(1);
    expect(selectRandomSong(state, () => 0.99).topIndex).toBe(7);
    expect(moveSong(selectSong(state, 11), -6).topIndex).toBe(4);
  });

  it('keeps the window and the state for transitions that keep the selected song', () => {
    const scrolled = selectSong(createState(list, 'all', 4, 5), 8);

    expect(selectSong(scrolled, 8)).toBe(scrolled);
    expect(withSongs(scrolled, scrolled.songs)).toBe(scrolled);
    expect(selectDifficulty(scrolled, 'hard').topIndex).toBe(scrolled.topIndex);
    expect(
      setHover(scrolled, {
        kind: 'row',
        slot: 0,
      }).topIndex,
    ).toBe(scrolled.topIndex);
  });
});

describe('getSongDifficultyAppearance', () => {
  it('is disabled when there is no song', () => {
    expect(
      getSongDifficultyAppearance(
        setHover(createState([], 'all', 4), {
          kind: 'difficulty',
          difficulty: 'easy',
        }),
        'easy',
      ),
    ).toBe('disabled');
  });

  it('reads selection and chart availability from the current song', () => {
    const state = createState([EASY_HARD_SONG], 'all', 4);

    expect(
      getSongDifficultyAppearance(
        setHover(state, {
          kind: 'difficulty',
          difficulty: 'normal',
        }),
        'normal',
      ),
    ).toBe('disabled');
    expect(getSongDifficultyAppearance(state, 'easy')).toBe('selected');
    expect(
      getSongDifficultyAppearance(
        setHover(state, {
          kind: 'difficulty',
          difficulty: 'hard',
        }),
        'hard',
      ),
    ).toBe('emphasized');
  });
});

describe('withSongs', () => {
  it('keeps the selected song, position and difficulty when songs are appended', () => {
    const before = selectDifficulty(selectSong(createState(SONGS, 'all', 4), 1), 'hard');
    const state = withSongs(before, [...SONGS, NO_CHART_SONG]);

    expect(state.songs).toEqual([...SONGS, NO_CHART_SONG]);
    expect(indexOf(state)).toBe(1);
    expect(songOf(state)).toBe(EASY_HARD_SONG);
    expect(difficultyOf(state)).toBe('hard');
  });

  it('uses the given songs as they are without filtering them by the current filter', () => {
    const before = createState([COVER_SONG], 'cover', 4);
    const state = withSongs(before, [COVER_SONG, FULL_SONG]);

    expect(state.filter).toBe('cover');
    expect(state.songs).toEqual([COVER_SONG, FULL_SONG]);
  });

  it('selects the first song when the list was empty', () => {
    const before = withFilter(createState(ORIGINAL_SONGS, 'all', 4), 'cover', []);
    const state = withSongs(before, [COVER_SONG]);

    expect(indexOf(state)).toBe(0);
    expect(songOf(state)).toBe(COVER_SONG);
    expect(difficultyOf(state)).toBe('normal');
  });

  it('returns the same state for the same song list', () => {
    const state = createState(SONGS, 'all', 4);

    expect(withSongs(state, SONGS)).toBe(state);
  });

  it('moves the window one row to show the next song when standing on the last song', () => {
    const list = makeSongs(10);
    const onLast = selectSong(createState(list.slice(0, 6), 'all', 4, 4), 5);
    const inMiddle = selectSong(createState(list.slice(0, 6), 'all', 4, 4), 3);

    expect(onLast.topIndex).toBe(2);
    expect(withSongs(onLast, list).topIndex).toBe(3);
    expect(inMiddle.topIndex).toBe(1);
    expect(withSongs(inMiddle, list).topIndex).toBe(1);
  });
});

describe('isNearLoadedEnd', () => {
  it('is true when fewer songs than a window are left below the window', () => {
    expect(isNearLoadedEnd(createState(makeSongs(5), 'all', 4))).toBe(true);
    expect(isNearLoadedEnd(selectSong(createState(makeSongs(9), 'all', 4), 5))).toBe(true);
  });

  it('is false when a window of songs is left below the window', () => {
    expect(isNearLoadedEnd(createState(makeSongs(6), 'all', 4))).toBe(false);
    expect(isNearLoadedEnd(selectSong(createState(makeSongs(9), 'all', 4), 4))).toBe(false);
  });

  it('is true when the list is empty', () => {
    expect(isNearLoadedEnd(createState([], 'all', 4))).toBe(true);
  });
});

describe('getJacketRange', () => {
  const songs: readonly Song[] = Array.from({ length: 20 }, (_, index) =>
    makeSong(`song-${index}`, index % 2 === 0 ? 'original' : 'cover', FULL_SONG.charts),
  );

  it('loads the window after the visible window as adjacent at the top', () => {
    expect(getJacketRange(createState(songs, 'all', 4, 9))).toEqual({
      visible: songs.slice(0, 9),
      adjacent: songs.slice(9, 18),
    });
  });

  it('loads the window before then the window after as adjacent in the middle', () => {
    expect(getJacketRange(selectSong(createState(songs, 'all', 4, 9), 10))).toEqual({
      visible: songs.slice(3, 12),
      adjacent: [...songs.slice(0, 3), ...songs.slice(12, 20)],
    });
  });

  it('loads only the window before as adjacent at the end', () => {
    expect(getJacketRange(selectSong(createState(songs, 'all', 4, 9), 19))).toEqual({
      visible: songs.slice(11, 20),
      adjacent: songs.slice(2, 11),
    });
  });

  it('has no adjacent songs when the list fits in the window', () => {
    expect(getJacketRange(createState(songs.slice(0, 5), 'all', 4, 9))).toEqual({
      visible: songs.slice(0, 5),
      adjacent: [],
    });
  });

  it('uses the songs of the current list', () => {
    const originals = songs.filter((song) => song.category === 'original');

    expect(getJacketRange(createState(originals, 'original', 4, 9))).toEqual({
      visible: originals.slice(0, 9),
      adjacent: originals.slice(9),
    });
  });

  it('is empty for an empty list', () => {
    expect(getJacketRange(createState([], 'all', 4, 9))).toEqual({
      visible: [],
      adjacent: [],
    });
  });
});

describe('getSongSelectNotice', () => {
  it('shows nothing while there are songs', () => {
    expect(getSongSelectNotice(1, 'loading')).toBeNull();
    expect(getSongSelectNotice(1, 'failed')).toBeNull();
    expect(getSongSelectNotice(1, 'complete')).toBeNull();
  });

  it('is loading for an empty list waiting for or loading a batch', () => {
    expect(getSongSelectNotice(0, 'hasMore')).toBe('loading');
    expect(getSongSelectNotice(0, 'loading')).toBe('loading');
  });

  it('is loadFailed for an empty failed list', () => {
    expect(getSongSelectNotice(0, 'failed')).toBe('loadFailed');
  });

  it('is noSongs for an empty complete list', () => {
    expect(getSongSelectNotice(0, 'complete')).toBe('noSongs');
  });
});

describe('lane count', () => {
  const mixedSong = makeSong('mixed', 'original', {
    4: {
      easy: {
        id: 'easy-4k.json',
        level: 1,
      },
      hard: {
        id: 'hard-4k.json',
        level: 1,
      },
    },
    5: {
      normal: {
        id: 'normal-5k.json',
        level: 1,
      },
      expert: {
        id: 'expert-5k.json',
        level: 1,
      },
    },
  });

  it('selects, steps and offers only the charts of the state lane count', () => {
    const state = createState([mixedSong], 'all', 5);

    expect(getPlayableSelection(state)).toEqual({
      song: mixedSong,
      laneCount: 5,
      difficulty: 'normal',
      chartId: 'normal-5k.json',
      level: 1,
    });
    expect(getPlayableSelection(moveDifficulty(state, 'next'))).toEqual({
      song: mixedSong,
      laneCount: 5,
      difficulty: 'expert',
      chartId: 'expert-5k.json',
      level: 1,
    });
    expect(selectDifficulty(state, 'easy')).toBe(state);
    expect(getSongDifficultyAppearance(state, 'easy')).toBe('disabled');
    expect(getSongDifficultyAppearance(state, 'expert')).toBe('normal');
  });

  it('keeps a song without charts of the lane count in the list but not playable', () => {
    const state = createState([mixedSong, FULL_SONG], 'all', 6);

    expect(state.songs).toEqual([mixedSong, FULL_SONG]);
    expect(songOf(state)).toBe(mixedSong);
    expect(getPlayableSelection(state)).toBeNull();
    expect(getPlayableSelection(moveSong(state, 1))).toBeNull();
  });

  it('restores the same difficulty only when the lane count has it', async () => {
    const restored = (laneCount: LaneCount) =>
      restoreState([mixedSong], 'all', laneCount, {
        index: 0,
        topIndex: 0,
        songId: mixedSong.id,
        difficulty: 'hard',
      });

    expect(difficultyOf(await restored(4))).toBe('hard');
    expect(difficultyOf(await restored(5))).toBe('normal');
  });

  it('keeps the lane count through filter and song list changes', () => {
    const state = createState([mixedSong], 'all', 5);

    expect(withFilter(state, 'original', [FULL_SONG, mixedSong]).laneCount).toBe(5);
    expect(getPlayableSelection(withSongs(state, [FULL_SONG, mixedSong]))).toBeNull();
  });

  it('reads the record of the state lane count in each row', () => {
    const records: ChartRecords = new Map([
      [recordKey(FULL_SONG.id, 4, 'easy'), CLEARED],
      [recordKey(FULL_SONG.id, 5, 'easy'), CLEARED],
    ]);

    expect(
      nodeIds(windowRows(withLocalRecords(createState([mixedSong, FULL_SONG], 'all', 4), records))),
    ).toEqual(['R17', 'R18', null]);
    expect(
      nodeIds(windowRows(withLocalRecords(createState([mixedSong, FULL_SONG], 'all', 5), records))),
    ).toEqual(['R17', 'R15', null]);
  });
});

describe('getSelectedRecordView', () => {
  it('reads the record of the playable selection', () => {
    const state = withLocalRecords(
      createState(SONGS, 'all', 4),
      new Map([[recordKey(FULL_SONG.id, 4, 'easy'), PLAYED]]),
    );

    expect(getSelectedRecordView(state)).toEqual({
      kind: 'record',
      score: PLAYED.score,
      accuracy: PLAYED.accuracy,
      grade: 'C',
    });
    expect(getSelectedRecordView(moveSong(state, 1))).toEqual({ kind: 'none' });
  });
});

describe('getLoadingMoreAnchor', () => {
  it('anchors to the row below the last song when that row is in the window', () => {
    expect(getLoadingMoreAnchor(createState(makeSongs(2), 'all', 4))).toEqual({
      kind: 'row',
      slot: 2,
    });
  });

  it('anchors to the end of the line under the list when the last song is on the last row', () => {
    expect(getLoadingMoreAnchor(createState(makeSongs(3), 'all', 4))).toEqual({
      kind: 'listEnd',
    });
    expect(getLoadingMoreAnchor(selectSong(createState(makeSongs(4), 'all', 4), 3))).toEqual({
      kind: 'listEnd',
    });
  });

  it('is below the window when the last song is under the window', () => {
    expect(getLoadingMoreAnchor(createState(makeSongs(4), 'all', 4))).toEqual({
      kind: 'below',
    });
  });
});

describe('releaseHover', () => {
  it('releases the hover of a slot without a song and keeps the hover of a slot with one', () => {
    const state = createState(makeSongs(2), 'all', 4, 4);
    const onSong = setHover(state, {
      kind: 'row',
      slot: 1,
    });

    expect(
      releaseHover(
        setHover(state, {
          kind: 'row',
          slot: 2,
        }),
      ).hover,
    ).toBeNull();
    expect(releaseHover(onSong)).toBe(onSong);
  });
});

describe('getChangedRegions', () => {
  const state = createState(SONGS, 'all', 4);

  it('draws every region and shifts the selected row on the first render', () => {
    expect(getChangedRegions(null, viewOf(state))).toEqual([
      'filterTabs',
      'levelSlider',
      'rows',
      'selectedHalo',
      'notice',
      'loadingMore',
      'jacket',
      'songInfo',
      'difficultyTabs',
      'actions',
      'jacketLoads',
      'controls',
      'settingsButton',
      'backButton',
      'rankingButton',
      'levelResetButton',
      'retryButton',
      'recordsRetryButton',
      'controlsEntry',
      'accountButton',
      'controlsClose',
      'controlsHelpCard',
      'controlsHelpButton',
      'signInFailure',
      'signInFailureButtons',
      'maintenanceLine',
      'maintenanceConfirm',
      'maintenanceConfirmButtons',
    ]);
  });

  it('redraws only the controls when only the controls open', () => {
    expect(getChangedRegions(viewOf(state), viewOf(withControlsOpen(state, true)))).toEqual([
      'controls',
    ]);
  });

  it('redraws only the hovered button when the button hover changes', () => {
    const hovered = hoverSongSelectButton(state, 'settings');

    expect(getChangedRegions(viewOf(state), viewOf(hovered))).toEqual(['settingsButton']);
    expect(
      getChangedRegions(viewOf(hovered), viewOf(pressSongSelectButton(hovered, 'settings'))),
    ).toEqual(['settingsButton']);
    expect(
      getChangedRegions(viewOf(hovered), viewOf(hoverSongSelectButton(hovered, 'controlsEntry'))),
    ).toEqual(['settingsButton', 'controlsEntry']);
  });

  it('redraws only the region that reads the hover', () => {
    const view = viewOf(state);

    expect(
      getChangedRegions(
        view,
        viewOf(
          setHover(state, {
            kind: 'filter',
            filter: 'cover',
          }),
        ),
      ),
    ).toEqual(['filterTabs']);
    expect(
      getChangedRegions(
        view,
        viewOf(
          setHover(state, {
            kind: 'row',
            slot: 1,
          }),
        ),
      ),
    ).toEqual(['rows']);
    expect(
      getChangedRegions(
        view,
        viewOf(
          setHover(state, {
            kind: 'action',
            action: 'play',
          }),
        ),
      ),
    ).toEqual(['actions']);
    expect(
      getChangedRegions(
        view,
        viewOf(
          setHover(state, {
            kind: 'difficulty',
            difficulty: 'hard',
          }),
        ),
      ),
    ).toEqual(['difficultyTabs']);
  });

  it('plays the jacket glint when the current song changes', () => {
    expect(getChangedRegions(viewOf(state), viewOf(moveSong(state, 1)))).toContain('jacketGlint');
  });

  it('does not play the jacket glint when only the difficulty changes', () => {
    expect(getChangedRegions(viewOf(state), viewOf(selectDifficulty(state, 'hard')))).not.toContain(
      'jacketGlint',
    );
  });

  it('does not play the jacket glint when the list loses its song', () => {
    expect(getChangedRegions(viewOf(state), viewOf(withFilter(state, 'cover', [])))).not.toContain(
      'jacketGlint',
    );
  });

  it('plays the jacket glint when a song appears after having none', () => {
    const empty = withFilter(state, 'cover', []);

    expect(
      getChangedRegions(viewOf(empty), viewOf(withFilter(empty, 'all', ORIGINAL_SONGS))),
    ).toContain('jacketGlint');
  });
});

describe('controls help', () => {
  const open = withControlsOpen(createState(SONGS, 'all', 4), true);
  const hover = (state: SongSelectState) => hoverSongSelectButton(state, 'controlsHelp');
  const leave = (state: SongSelectState) => unhoverSongSelectButton(state, 'controlsHelp');

  it('shows the card on (?) hover and keeps it pinned after the pointer leaves', () => {
    const hovered = hover(open);
    const pinned = clickControlsHelp(hovered);

    expect(isControlsHelpShown(hovered)).toBe(true);
    expect(getChangedRegions(viewOf(open), viewOf(hovered))).toEqual([
      'controlsHelpCard',
      'controlsHelpButton',
    ]);
    expect(getChangedRegions(viewOf(hovered), viewOf(pinned))).not.toContain('controls');
    expect(isControlsHelpShown(leave(pinned))).toBe(true);
  });

  it('hides a pinned card on the next click under the pointer until the pointer comes back', () => {
    const dismissed = clickControlsHelp(hover(leave(clickControlsHelp(hover(open)))));

    expect(isControlsHelpShown(dismissed)).toBe(false);
    expect(leave(dismissed).controls).toBe('open');
    expect(isControlsHelpShown(hover(leave(dismissed)))).toBe(true);
  });

  it('closes with the pin and the (?) hover dropped and reopens unpinned', () => {
    const closed = withControlsOpen(clickControlsHelp(hover(open)), false);

    expect(closed.controls).toBe('closed');
    expect(closed.hover).toBeNull();
    expect(isControlsHelpShown(closed)).toBe(false);
    expect(withControlsOpen(closed, true).controls).toBe('open');
  });
});

describe('getChangedRowIndices', () => {
  const state = createState(makeSongs(20), 'all', 4, 4);

  it('is every song from a window above to a window below the window on the first render', () => {
    expect(getChangedRowIndices(null, viewOf(state))).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('is the two rows a hover moves between', () => {
    const hovered = setHover(state, {
      kind: 'row',
      slot: 1,
    });
    const next = setHover(hovered, {
      kind: 'row',
      slot: 2,
    });

    expect(getChangedRowIndices(viewOf(hovered), viewOf(next))).toEqual([1, 2]);
  });

  it('is the song coming into range and the rows whose selection changed when the window moves one row', () => {
    const previous = selectSong(state, 2);
    const next = moveSong(previous, 1);

    expect(previous.topIndex).toBe(0);
    expect(next.topIndex).toBe(1);
    expect(getChangedRowIndices(viewOf(previous), viewOf(next))).toEqual([2, 3, 8]);
  });

  it('is empty when no row changes', () => {
    expect(getChangedRowIndices(viewOf(state), viewOf(withControlsOpen(state, true)))).toEqual([]);
  });
});

describe('list motion', () => {
  const state = createState(makeSongs(20), 'all', 4, 4);
  const range = {
    min: 1,
    max: 3,
  } as const;

  it('jumps on the first render and to another list', () => {
    expect(getListMotion(null, viewOf(state))).toBe('jump');
    expect(getListMotion(viewOf(state), viewOf(withFilter(state, 'cover', makeSongs(20))))).toBe(
      'jump',
    );
    expect(getListMotion(viewOf(state), viewOf(withLevelRange(state, range, makeSongs(20))))).toBe(
      'jump',
    );
  });

  it('slides within the same list when the window moves less than a window', () => {
    const near = selectSong(state, 5);
    const far = selectSong(state, 6);

    expect(near.topIndex).toBe(3);
    expect(getListMotion(viewOf(state), viewOf(near))).toBe('slide');
    expect(far.topIndex).toBe(4);
    expect(getListMotion(viewOf(state), viewOf(far))).toBe('jump');
  });

  it('plays the list scroll on the first render, a window move and a list change', () => {
    expect(isListScrolled(null, viewOf(state))).toBe(true);
    expect(isListScrolled(viewOf(state), viewOf(selectSong(state, 5)))).toBe(true);
    expect(isListScrolled(viewOf(state), viewOf(withFilter(state, 'cover', makeSongs(20))))).toBe(
      true,
    );
    expect(isListScrolled(viewOf(state), viewOf(withLevelRange(state, range, makeSongs(20))))).toBe(
      true,
    );
  });

  it('does not play the list scroll while the window stays on the same list', () => {
    expect(isListScrolled(viewOf(state), viewOf(selectSong(state, 1)))).toBe(false);
    expect(
      isListScrolled(
        viewOf(state),
        viewOf(
          setHover(state, {
            kind: 'row',
            slot: 2,
          }),
        ),
      ),
    ).toBe(false);
  });
});

describe('getShiftedRowIndices', () => {
  const state = createState(makeSongs(20), 'all', 4, 4);

  it('is the selected song on the first render', () => {
    expect(getShiftedRowIndices(null, viewOf(state))).toEqual([0]);
  });

  it('is the songs whose selection changed', () => {
    expect(getShiftedRowIndices(viewOf(state), viewOf(selectSong(state, 2)))).toEqual([0, 2]);
    expect(getShiftedRowIndices(viewOf(state), viewOf(selectSong(state, 15)))).toEqual([0, 15]);
  });

  it('is empty when the selected song stays', () => {
    expect(getShiftedRowIndices(viewOf(state), viewOf(selectDifficulty(state, 'hard')))).toEqual(
      [],
    );
  });
});

describe('readSongSelectShortcut', () => {
  const key = (code: string, isRepeat = false) => ({
    code,
    repeat: isRepeat,
  });

  it('selects a random song on R but not on a repeat', () => {
    expect(readSongSelectShortcut(key('KeyR'))).toBe('selectRandomSong');
    expect(readSongSelectShortcut(key('KeyR', true))).toBeNull();
  });

  it('opens the ranking on L but not on a repeat', () => {
    expect(readSongSelectShortcut(key('KeyL'))).toBe('openRanking');
    expect(readSongSelectShortcut(key('KeyL', true))).toBeNull();
  });

  it('opens settings on Tab but not on a repeat', () => {
    expect(readSongSelectShortcut(key('Tab'))).toBe('openSettings');
    expect(readSongSelectShortcut(key('Tab', true))).toBeNull();
  });

  it('ignores other keys', () => {
    expect(readSongSelectShortcut(key('KeyX'))).toBeNull();
  });
});
