import {
  CHART_LEVELS,
  FULL_CHART_LEVEL_RANGE,
  findChart,
  getAvailableCharts,
  getAvailableDifficulties,
  stepChart,
} from '../../../data/songs.js';
import type { MaintenanceWindow } from '../../../maintenance.js';
import type { ChartTopRank, MyChartRecord } from '../../../data/ranking.js';
import type {
  ChartLevel,
  ChartLevelRange,
  ChartRef,
  Song,
  SongFilter,
  SongQuery,
} from '../../../data/songs.js';
import { getPlayDurationMs } from '../../../rhythm/playTiming.js';
import { getRank } from '../../../rhythm/rank.js';
import type { Difficulty, LaneCount, Rank } from '../../../rhythm/types.js';
import { getChartRecord, recordKey } from '../../../storage/chartRecords.js';
import type { ChartRecord, ChartRecords } from '../../../storage/chartRecords.js';
import { filterChangedRegions } from '../../../changedRegions.js';
import {
  getButtonView,
  hoverButton,
  isButtonHovered,
  isButtonPressed,
  pressButton,
  releaseButton,
  unhoverButton,
} from '../../ui/state/buttonPointer.js';
import type { ButtonHover, ButtonView } from '../../ui/state/buttonPointer.js';
import {
  getControlsHelpButtonView,
  isControlsHelpShown,
  isControlsPanelOpen,
  leaveControlsButton,
} from '../../app/controlsGuide.js';
import {
  completeAccountSignIn,
  getAccountPanelPointerKey,
} from '../../ui/state/accountIdentity.js';
import type { AccountPanelButton, SignInFailureButton } from '../../ui/state/accountIdentity.js';
import type { SignInFailure } from '../../app/accountState.js';
import type { ControlsButton, ControlsPanel } from '../../app/controlsGuide.js';
import type { CelestialStaticId } from '../../celestial/state/celestialCatalog.js';
import { getDifficultyAppearance } from '../../ui/state/difficultyAppearance.js';
import type { TabAppearance } from '../../ui/state/tabAppearance.js';
import { requireDefined } from '../../../invariant.js';
import {
  clamp,
  getDistance,
  getFraction,
  getProgress,
  isInRange,
  lerp,
  stepItem,
} from '../../../range.js';
import { isShallowEqual } from '../../../shallowEqual.js';
import type { SongFeed, SongFeedStatus } from '../../app/SongFeed.js';
import type { SongSelectPosition, SongSelectRestore } from '../../app/sceneRoutes.js';
import { readMenuAction } from '../../ui/state/menuAction.js';
import type { MenuAction } from '../../ui/state/menuAction.js';
import type { PlayMode } from '../../app/sceneRoutes.js';
import type { ListDirection } from '../../../range.js';
import { hasElapsed, msToSec } from '../../../time.js';

export type SongSelection =
  | { readonly kind: 'none'; readonly difficulty: Difficulty | null }
  | {
      readonly kind: 'song';
      readonly index: number;
      readonly song: Song;
      readonly chart: ChartRef | null;
    };

export const SONG_SELECT_ACTIONS = ['random', 'play'] as const;
export type SongSelectAction = (typeof SONG_SELECT_ACTIONS)[number];

export type SongSelectButton =
  | 'settings'
  | 'back'
  | 'ranking'
  | 'retry'
  | 'recordsRetry'
  | 'levelReset'
  | ControlsButton
  | AccountPanelButton
  | SignInFailureButton
  | MaintenanceConfirmButton;

export type MaintenanceConfirm =
  { readonly kind: 'closed' } | { readonly kind: 'open'; readonly startsAtMs: number };

const MAINTENANCE_CONFIRM_CLOSED: MaintenanceConfirm = { kind: 'closed' };

export type MaintenanceConfirmButton = 'maintenanceCancel' | 'maintenancePlay';

export type SongSelectHover =
  | { readonly kind: 'filter'; readonly filter: SongFilter }
  | { readonly kind: 'row'; readonly slot: number }
  | { readonly kind: 'action'; readonly action: SongSelectAction }
  | { readonly kind: 'difficulty'; readonly difficulty: Difficulty }
  | ButtonHover<SongSelectButton>;

export type SongRecords =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly records: ChartRecords }
  | { readonly kind: 'failed' };

export type LevelHandle = 'min' | 'max';

export type LevelSliderInput =
  | { readonly kind: 'idle' }
  | { readonly kind: 'focused'; readonly handle: LevelHandle }
  | { readonly kind: 'dragging'; readonly handle: LevelHandle; readonly anchor: ChartLevel };

export interface LevelSlider {
  readonly range: ChartLevelRange;
  readonly input: LevelSliderInput;
}

export interface SongSelectState {
  readonly filter: SongFilter;
  /** 지금 목록이 걸러진 범위. 끄는 중이나 키 반영 대기 중에는 슬라이더 범위와 다르다. */
  readonly levelRange: ChartLevelRange | null;
  readonly levelSlider: LevelSlider;
  readonly songs: readonly Song[];
  readonly laneCount: LaneCount;
  readonly current: SongSelection;
  readonly hover: SongSelectHover | null;
  readonly controls: ControlsPanel;
  /** 로그인 사용자가 20위 안인 채보의 순위. 채보 id 로 찾는다. */
  readonly topRanks: ReadonlyMap<string, number>;
  readonly records: SongRecords;
  readonly signInFailure: SignInFailure | 'none';
  readonly tabPositions: ReadonlyMap<SongFilter, SongSelectPosition>;
  readonly topIndex: number;
  readonly visibleRowCount: number;
  readonly maintenance: MaintenanceWindow | null;
  readonly maintenanceConfirm: MaintenanceConfirm;
}

interface ChartPreference {
  readonly difficulty: Difficulty | null;
  readonly levelRange: ChartLevelRange | null;
}

export type SongRowAppearance = 'selected' | 'hovered' | 'idle';

export type SongRowView =
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'song';
      readonly song: Song;
      readonly appearance: SongRowAppearance;
      readonly nodeId: SongRowNodeId;
      readonly topRank: number | null;
      readonly level: ChartLevel | null;
    };

export type SongSelectNotice = 'loading' | 'loadFailed' | 'noSongs';

export interface SongSelectView {
  readonly state: SongSelectState;
  readonly notice: SongSelectNotice | null;
  readonly isLoadingMore: boolean;
}

const NO_TOP_RANKS: ReadonlyMap<string, number> = new Map();
const NO_CHART_PREFERENCE: ChartPreference = {
  difficulty: null,
  levelRange: null,
};
const NO_TAB_POSITIONS: ReadonlyMap<SongFilter, SongSelectPosition> = new Map();
const IDLE_LEVEL_SLIDER: LevelSlider = {
  range: FULL_CHART_LEVEL_RANGE,
  input: { kind: 'idle' },
};

type SongSelectTarget = Pick<SongSelectRestore, 'index' | 'topIndex' | 'songId' | 'difficulty'>;

function createSongSelectState({
  songs,
  filter,
  laneCount,
  visibleRowCount,
  target,
}: {
  readonly songs: readonly Song[];
  readonly filter: SongFilter;
  readonly laneCount: LaneCount;
  readonly visibleRowCount: number;
  readonly target?: SongSelectTarget;
}): SongSelectState {
  if (target === undefined) {
    return {
      filter,
      levelRange: null,
      levelSlider: IDLE_LEVEL_SLIDER,
      songs,
      laneCount,
      current: selectAt(songs, laneCount, 0, NO_CHART_PREFERENCE),
      hover: null,
      controls: 'closed',
      topRanks: NO_TOP_RANKS,
      records: { kind: 'loading' },
      signInFailure: 'none',
      tabPositions: NO_TAB_POSITIONS,
      topIndex: 0,
      visibleRowCount,
      maintenance: null,
      maintenanceConfirm: MAINTENANCE_CONFIRM_CLOSED,
    };
  }
  const current = selectAt(songs, laneCount, findPositionIndex(songs, target), {
    difficulty: target.difficulty,
    levelRange: null,
  });
  return {
    filter,
    levelRange: null,
    levelSlider: IDLE_LEVEL_SLIDER,
    songs,
    laneCount,
    current,
    hover: null,
    controls: 'closed',
    topRanks: NO_TOP_RANKS,
    records: { kind: 'loading' },
    signInFailure: 'none',
    tabPositions: NO_TAB_POSITIONS,
    topIndex: fitKeptRow(current, songs.length, visibleRowCount, target),
    visibleRowCount,
    maintenance: null,
    maintenanceConfirm: MAINTENANCE_CONFIRM_CLOSED,
  };
}

export function receiveSongSelectMaintenance(
  state: SongSelectState,
  loaded: MaintenanceWindow | null,
): SongSelectState {
  return isShallowEqual(loaded, state.maintenance)
    ? state
    : {
        ...state,
        maintenance: loaded,
      };
}

export function withTopRanks(
  state: SongSelectState,
  ranked: readonly ChartTopRank[],
): SongSelectState {
  if (ranked.length === 0 && state.topRanks.size === 0) {
    return state;
  }
  return {
    ...state,
    topRanks: new Map(ranked.map(({ chartId, rank }) => [chartId, rank])),
  };
}

export function withLocalRecords(state: SongSelectState, records: ChartRecords): SongSelectState {
  return {
    ...state,
    records: {
      kind: 'ready',
      records,
    },
  };
}

export function withMyRecords(
  state: SongSelectState,
  items: readonly MyChartRecord[],
): SongSelectState {
  return withLocalRecords(
    state,
    new Map(
      items.map(({ songId, laneCount, difficulty, ...record }) => [
        recordKey(songId, laneCount, difficulty),
        record,
      ]),
    ),
  );
}

export function failRecords(state: SongSelectState): SongSelectState {
  return {
    ...state,
    records: { kind: 'failed' },
  };
}

/** 기록과 TOP 표시는 로그인한 계정의 것으로 다시 받는다. */
export function completeSongSelectSignIn(state: SongSelectState): SongSelectState {
  return {
    ...completeAccountSignIn(state),
    records: { kind: 'loading' },
  };
}

// 다시 받는 동안 RETRY 가 숨어 Phaser 가 POINTER_OUT 을 보내지 않으므로 hover 를 여기서 푼다.
export function retryRecords(state: SongSelectState): SongSelectState {
  return {
    ...state,
    records: { kind: 'loading' },
    hover: unhoverButton(state.hover, 'recordsRetry'),
  };
}

export function openSongSelect(
  catalog: SongFeed,
  laneCount: LaneCount,
  visibleRowCount: number,
  restore: SongSelectRestore | undefined,
): { readonly feed: SongFeed; readonly state: SongSelectState } {
  if (restore === undefined) {
    return {
      feed: catalog,
      state: createSongSelectState({
        songs: catalog.songs,
        filter: 'all',
        laneCount,
        visibleRowCount,
      }),
    };
  }
  const { feed } = restore;
  const state: SongSelectState = {
    ...createSongSelectState({
      songs: feed.songs,
      filter: feed.query.category,
      laneCount,
      visibleRowCount,
      target: restore,
    }),
    tabPositions: restore.tabPositions,
  };
  const { level } = feed.query;
  if (level === null) {
    return {
      feed,
      state,
    };
  }
  const range: ChartLevelRange = {
    min: level.min,
    max: level.max,
  };
  return {
    feed,
    state: {
      ...state,
      levelRange: range,
      levelSlider: {
        range,
        input: { kind: 'idle' },
      },
    },
  };
}

export function getSongSelectRestore(state: SongSelectState, feed: SongFeed): SongSelectRestore {
  const { current } = state;
  if (current.kind === 'none') {
    return {
      feed,
      index: 0,
      topIndex: 0,
      songId: null,
      difficulty: current.difficulty,
      tabPositions: state.tabPositions,
    };
  }
  return {
    feed,
    index: current.index,
    topIndex: state.topIndex,
    songId: current.song.id,
    difficulty: current.chart?.difficulty ?? null,
    tabPositions: state.tabPositions,
  };
}

export function getSongSelectNotice(
  songCount: number,
  status: SongFeedStatus,
): SongSelectNotice | null {
  if (songCount > 0) {
    return null;
  }
  switch (status) {
    case 'hasMore':
    case 'loading':
      return 'loading';
    case 'failed':
      return 'loadFailed';
    case 'complete':
      return 'noSongs';
  }
}

// 빈 목록의 로딩은 notice 가 알리고, 곡이 보이는 동안 다음 배치를 받을 때만 목록 아래에 따로 알린다.
export function isLoadingMoreSongs(loadedCount: number, status: SongFeedStatus): boolean {
  return loadedCount > 0 && status === 'loading';
}

export function isMoreSongsExpected(status: SongFeedStatus): boolean {
  return status === 'hasMore' || status === 'loading';
}

/** 곡이 없어 실패 안내만 보이는 동안 PLAY 와 RANKING 은 다시 불러오기로 받는다. */
export function isFeedRetryInput(state: SongSelectState, status: SongFeedStatus): boolean {
  return getSongSelectNotice(state.songs.length, status) === 'loadFailed';
}

export function getPlayableSelection(state: SongSelectState): ChartRef | null {
  return state.current.kind === 'song' ? state.current.chart : null;
}

export function getSelectedLevel(state: SongSelectState): ChartLevel | null {
  return getPlayableSelection(state)?.level ?? null;
}

function getSelectedRecord(state: SongSelectState): ChartRecord | null {
  const selection = getPlayableSelection(state);
  return selection === null || state.records.kind !== 'ready'
    ? null
    : getChartRecord(
        state.records.records,
        selection.song.id,
        selection.laneCount,
        selection.difficulty,
      );
}

export type SelectedRecordView =
  | { readonly kind: 'hidden' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'none' }
  | {
      readonly kind: 'record';
      readonly score: number;
      readonly accuracy: number;
      readonly grade: Rank;
    };

export function getSelectedRecordView(state: SongSelectState): SelectedRecordView {
  switch (state.records.kind) {
    case 'loading':
      return { kind: 'hidden' };
    case 'failed':
      return { kind: 'failed' };
    case 'ready': {
      const record = getSelectedRecord(state);
      return record === null
        ? { kind: 'none' }
        : {
            kind: 'record',
            score: record.score,
            accuracy: record.accuracy,
            grade: getRank(record.accuracy),
          };
    }
  }
}

export function getDifficultyAccent(state: SongSelectState): number | null {
  return state.current.kind === 'song' ? state.current.song.accentColor : null;
}

export function getNoticeKind(notice: SongSelectNotice): 'loading' | 'text' {
  return notice === 'loading' ? 'loading' : 'text';
}

export const SONG_ROW_NODE_IDS = [
  'R15',
  'R16',
  'R17',
  'R18',
] as const satisfies readonly CelestialStaticId[];

type SongRowNodeId = (typeof SONG_ROW_NODE_IDS)[number];

function getSongRowNodeId(
  appearance: SongRowAppearance,
  record: ChartRecord | null,
): SongRowNodeId {
  switch (appearance) {
    case 'selected':
      return 'R17';
    case 'hovered':
      return 'R16';
    case 'idle':
      return record === null ? 'R15' : 'R18';
  }
}

export interface JacketRange {
  readonly visible: readonly Song[];
  readonly adjacent: readonly Song[];
}

export function getJacketRange(state: SongSelectState): JacketRange {
  const { songs, topIndex, visibleRowCount } = state;
  const endIndex = topIndex + visibleRowCount;
  return {
    visible: songs.slice(topIndex, endIndex),
    adjacent: [
      ...songs.slice(Math.max(topIndex - visibleRowCount, 0), topIndex),
      ...songs.slice(endIndex, endIndex + visibleRowCount),
    ],
  };
}

export function getSongRow(state: SongSelectState, index: number): SongRowView {
  const song = state.songs[index];
  if (song === undefined) {
    return { kind: 'empty' };
  }
  const difficulty = getSelectedDifficulty(state.current);
  const appearance = getSongRowAppearance(state, index);
  // 레벨 범위 필터가 켜져 있으면 곡 목록 줄에 지금 난이도의 채보 대신, 그 곡을 골랐을 때 실제로 선택될 범위 안 채보(pickChart)를 보인다.
  // 지금 난이도가 범위 밖인 곡도 줄에 보이는 레벨과 고른 뒤 레벨이 같아야 하기 때문이다.
  const exactChart =
    difficulty === null ? null : (findChart(song, state.laneCount, difficulty) ?? null);
  const recordChart =
    state.levelRange === null
      ? exactChart
      : pickChart(song, state.laneCount, difficulty, state.levelRange);
  return {
    kind: 'song',
    song,
    appearance,
    nodeId: getSongRowNodeId(
      appearance,
      recordChart === null || state.records.kind !== 'ready'
        ? null
        : getChartRecord(
            state.records.records,
            song.id,
            recordChart.laneCount,
            recordChart.difficulty,
          ),
    ),
    topRank: recordChart === null ? null : (state.topRanks.get(recordChart.chartId) ?? null),
    level: recordChart?.level ?? null,
  };
}

export type LoadingMoreAnchor =
  | { readonly kind: 'row'; readonly slot: number }
  | { readonly kind: 'listEnd' }
  | { readonly kind: 'below' };

export function getLoadingMoreAnchor(state: SongSelectState): LoadingMoreAnchor {
  const filledCount = state.songs.length - state.topIndex;
  if (filledCount < state.visibleRowCount) {
    return {
      kind: 'row',
      slot: filledCount,
    };
  }
  return filledCount === state.visibleRowCount ? { kind: 'listEnd' } : { kind: 'below' };
}

export function isNearLoadedEnd(state: SongSelectState): boolean {
  const { songs, topIndex, visibleRowCount } = state;
  return songs.length - (topIndex + visibleRowCount) < visibleRowCount;
}

function getSongRowAppearance(state: SongSelectState, index: number): SongRowAppearance {
  if (index === getSelectedIndex(state)) {
    return 'selected';
  }
  return isSameHover(state.hover, {
    kind: 'row',
    slot: index - state.topIndex,
  })
    ? 'hovered'
    : 'idle';
}

export function getSongDifficultyAppearance(
  state: SongSelectState,
  difficulty: Difficulty,
): TabAppearance {
  const { current, hover } = state;
  return getDifficultyAppearance(difficulty, {
    selected: current.kind === 'song' ? (current.chart?.difficulty ?? null) : null,
    hovered: hover?.kind === 'difficulty' ? hover.difficulty : null,
    available:
      current.kind === 'song' ? getAvailableDifficulties(current.song, state.laneCount) : [],
  });
}

/** 고른 필터는 hover 보다 먼저 본다. */
export function getFilterAppearance(state: SongSelectState, filter: SongFilter): TabAppearance {
  if (state.filter === filter) {
    return 'selected';
  }
  return isSameHover(state.hover, {
    kind: 'filter',
    filter,
  })
    ? 'emphasized'
    : 'normal';
}

export function moveSong(state: SongSelectState, delta: number): SongSelectState {
  const index = state.current.kind === 'song' ? state.current.index : 0;
  return selectSong(state, clamp(index + delta, 0, state.songs.length - 1));
}

export function selectSong(state: SongSelectState, index: number): SongSelectState {
  const blurred = blurLevelSlider(state);
  const { current } = blurred;
  if (state.songs[index] === undefined || (current.kind === 'song' && index === current.index)) {
    return blurred;
  }
  const next = selectAt(state.songs, state.laneCount, index, {
    difficulty: getSelectedDifficulty(current),
    levelRange: state.levelRange,
  });
  return {
    ...blurred,
    current: next,
    topIndex: fitTopIndex(next, state.songs.length, state.visibleRowCount, state.topIndex),
  };
}

export type SongActionAppearance = 'disabled' | 'hovered' | 'idle';

export function getActionAppearance(
  state: SongSelectState,
  action: SongSelectAction,
): SongActionAppearance {
  if (!isActionEnabled(state, action)) {
    return 'disabled';
  }
  return isSameHover(state.hover, {
    kind: 'action',
    action,
  })
    ? 'hovered'
    : 'idle';
}

export function isActionEnabled(state: SongSelectState, action: SongSelectAction): boolean {
  return action === 'random'
    ? getRandomCandidates(state).length > 0
    : getPlayableSelection(state) !== null;
}

export function selectRandomSong(state: SongSelectState, random: () => number): SongSelectState {
  const candidates = getRandomCandidates(state);
  if (candidates.length === 0) {
    return state;
  }
  return selectSong(
    state,
    requireDefined(
      candidates[Math.floor(random() * candidates.length)],
      'Random value must be in [0, 1)',
    ),
  );
}

export function moveDifficulty(state: SongSelectState, direction: ListDirection): SongSelectState {
  const { current } = state;
  if (current.kind === 'none' || current.chart === null) {
    return state;
  }
  const chart = stepChart(current.chart, direction);
  return chart === current.chart ? state : withChart(state, current, chart);
}

export function selectDifficulty(state: SongSelectState, difficulty: Difficulty): SongSelectState {
  const { current } = state;
  if (current.kind === 'none' || difficulty === current.chart?.difficulty) {
    return state;
  }
  const chart = findChart(current.song, state.laneCount, difficulty);
  return chart === undefined ? state : withChart(state, current, chart);
}

export function withFilter(
  state: SongSelectState,
  filter: SongFilter,
  songs: readonly Song[],
): SongSelectState {
  const levelRange = getSliderLevelRange(state);
  const { current, laneCount, visibleRowCount } = state;
  const difficulty = getSelectedDifficulty(current);
  const next = {
    filter,
    levelRange,
    levelSlider: state.levelSlider,
    songs,
    laneCount,
    hover: state.hover,
    controls: state.controls,
    topRanks: state.topRanks,
    records: state.records,
    signInFailure: state.signInFailure,
    visibleRowCount,
    maintenance: state.maintenance,
    maintenanceConfirm: state.maintenanceConfirm,
  };
  if (!isShallowEqual(levelRange, state.levelRange)) {
    return {
      ...next,
      current: selectAt(songs, laneCount, 0, {
        difficulty,
        levelRange,
      }),
      tabPositions: NO_TAB_POSITIONS,
      topIndex: 0,
    };
  }
  const tabPositions = new Map(state.tabPositions);
  if (current.kind === 'song') {
    tabPositions.set(state.filter, {
      index: current.index,
      topIndex: state.topIndex,
      songId: current.song.id,
    });
  }
  const position = tabPositions.get(filter);
  tabPositions.delete(filter);
  const selected = selectAt(
    songs,
    laneCount,
    position === undefined ? 0 : findPositionIndex(songs, position),
    {
      difficulty,
      levelRange,
    },
  );
  return {
    ...next,
    current: selected,
    tabPositions,
    topIndex:
      position === undefined ? 0 : fitKeptRow(selected, songs.length, visibleRowCount, position),
  };
}

export function withSongs(state: SongSelectState, songs: readonly Song[]): SongSelectState {
  if (songs === state.songs) {
    return state;
  }
  const { current } = state;
  const next = selectAt(songs, state.laneCount, current.kind === 'song' ? current.index : 0, {
    difficulty: getSelectedDifficulty(current),
    levelRange: state.levelRange,
  });
  return {
    ...state,
    songs,
    current: next,
    topIndex: fitTopIndex(next, songs.length, state.visibleRowCount, state.topIndex),
  };
}

export function withLevelRange(
  state: SongSelectState,
  levelRange: ChartLevelRange | null,
  songs: readonly Song[],
): SongSelectState {
  return {
    ...state,
    levelRange,
    songs,
    current: selectAt(songs, state.laneCount, 0, {
      difficulty: getSelectedDifficulty(state.current),
      levelRange,
    }),
    tabPositions: NO_TAB_POSITIONS,
    topIndex: 0,
  };
}

export function getSliderLevelRange(state: SongSelectState): ChartLevelRange | null {
  const { range } = state.levelSlider;
  return isShallowEqual(range, FULL_CHART_LEVEL_RANGE) ? null : range;
}

export function getSongSelectQuery(state: SongSelectState, filter: SongFilter): SongQuery {
  const range = getSliderLevelRange(state);
  return {
    category: filter,
    title: '',
    level:
      range === null
        ? null
        : {
            laneCount: state.laneCount,
            min: range.min,
            max: range.max,
          },
  };
}

export function isSameSongQuery(a: SongQuery, b: SongQuery): boolean {
  if (!isShallowEqual(a, b, ['level'])) {
    return false;
  }
  return isShallowEqual(a.level, b.level);
}

export function getLevelSliderFocus(state: SongSelectState): LevelHandle | null {
  const { input } = state.levelSlider;
  return input.kind === 'idle' ? null : input.handle;
}

export type LevelSliderKey =
  | { readonly kind: 'pass' }
  | { readonly kind: 'block' }
  | { readonly kind: 'focus' }
  | { readonly kind: 'move'; readonly direction: ListDirection }
  | { readonly kind: 'switchHandle' }
  | { readonly kind: 'blur' };

export function readLevelSliderKey(
  state: SongSelectState,
  action: MenuAction | null,
): LevelSliderKey {
  switch (state.levelSlider.input.kind) {
    case 'idle': {
      const { current } = state;
      return action === 'up' && (current.kind === 'none' || current.index === 0)
        ? { kind: 'focus' }
        : { kind: 'pass' };
    }
    case 'focused':
      switch (action) {
        case 'left':
          return {
            kind: 'move',
            direction: 'previous',
          };
        case 'right':
          return {
            kind: 'move',
            direction: 'next',
          };
        case 'confirm':
          return { kind: 'switchHandle' };
        case 'down':
        case 'back':
          return { kind: 'blur' };
        case 'up':
          return { kind: 'block' };
        case 'previousTab':
        case 'nextTab':
        case null:
          return { kind: 'pass' };
      }
      break;
    case 'dragging':
      return action === null || action === 'previousTab' || action === 'nextTab'
        ? { kind: 'pass' }
        : { kind: 'block' };
  }
}

function withLevelSlider(state: SongSelectState, levelSlider: LevelSlider): SongSelectState {
  return {
    ...state,
    levelSlider,
  };
}

export function focusLevelSlider(state: SongSelectState): SongSelectState {
  const { levelSlider } = state;
  return levelSlider.input.kind === 'idle'
    ? withLevelSlider(state, {
        range: levelSlider.range,
        input: {
          kind: 'focused',
          handle: 'min',
        },
      })
    : state;
}

export function blurLevelSlider(state: SongSelectState): SongSelectState {
  const { levelSlider } = state;
  return levelSlider.input.kind === 'focused'
    ? withLevelSlider(state, {
        range: levelSlider.range,
        input: { kind: 'idle' },
      })
    : state;
}

export function switchLevelHandle(state: SongSelectState): SongSelectState {
  const { levelSlider } = state;
  const { input } = levelSlider;
  return input.kind === 'focused'
    ? withLevelSlider(state, {
        range: levelSlider.range,
        input: {
          kind: 'focused',
          handle: input.handle === 'min' ? 'max' : 'min',
        },
      })
    : state;
}

export function resetLevelSlider(state: SongSelectState): SongSelectState {
  const { levelSlider } = state;
  return isShallowEqual(levelSlider.range, FULL_CHART_LEVEL_RANGE)
    ? state
    : withLevelSlider(state, {
        range: FULL_CHART_LEVEL_RANGE,
        input: levelSlider.input,
      });
}

export function moveLevelHandle(state: SongSelectState, direction: ListDirection): SongSelectState {
  const { levelSlider } = state;
  const { input, range } = levelSlider;
  if (input.kind !== 'focused') {
    return state;
  }
  const next = spanLevels(
    input.handle === 'min' ? range.max : range.min,
    stepItem(CHART_LEVELS, range[input.handle], direction),
    input.handle,
  );
  return isShallowEqual(next.range, range) && next.handle === input.handle
    ? state
    : withLevelSlider(state, {
        range: next.range,
        input: {
          kind: 'focused',
          handle: next.handle,
        },
      });
}

export function pressLevelSlider(state: SongSelectState, level: ChartLevel): SongSelectState {
  const { range } = state.levelSlider;
  const isMaxNearer = getDistance(level, range.min) > getDistance(level, range.max);
  return dragTo(state, isMaxNearer ? range.min : range.max, level, isMaxNearer ? 'max' : 'min');
}

export function dragLevelSlider(state: SongSelectState, level: ChartLevel): SongSelectState {
  const { input } = state.levelSlider;
  return input.kind === 'dragging' ? dragTo(state, input.anchor, level, input.handle) : state;
}

export function releaseLevelSlider(state: SongSelectState): SongSelectState {
  const { levelSlider } = state;
  const { input } = levelSlider;
  return input.kind === 'dragging'
    ? withLevelSlider(state, {
        range: levelSlider.range,
        input: {
          kind: 'focused',
          handle: input.handle,
        },
      })
    : state;
}

function spanLevels(
  anchor: ChartLevel,
  level: ChartLevel,
  movingHandle: LevelHandle,
): { readonly range: ChartLevelRange; readonly handle: LevelHandle } {
  let handle = movingHandle;
  if (level < anchor) {
    handle = 'min';
  } else if (level > anchor) {
    handle = 'max';
  }
  return {
    range: {
      min: level < anchor ? level : anchor,
      max: level > anchor ? level : anchor,
    },
    handle,
  };
}

function dragTo(
  state: SongSelectState,
  anchor: ChartLevel,
  level: ChartLevel,
  draggedHandle: LevelHandle,
): SongSelectState {
  const { range, handle } = spanLevels(anchor, level, draggedHandle);
  const next: LevelSlider = {
    range,
    input: {
      kind: 'dragging',
      handle,
      anchor,
    },
  };
  const { levelSlider } = state;
  return isShallowEqual(next.range, levelSlider.range) &&
    isShallowEqual(next.input, levelSlider.input)
    ? state
    : withLevelSlider(state, next);
}

export const LEVEL_SLIDER_LAYOUT = {
  labelXPx: 566,
  railLeftXPx: 628,
  railRightXPx: 814,
} as const;

const LAST_LEVEL_INDEX = CHART_LEVELS.length - 1;

export function getLevelSliderLevel(xPx: number): ChartLevel {
  const { railLeftXPx, railRightXPx } = LEVEL_SLIDER_LAYOUT;
  const index = Math.round(getProgress(xPx, railLeftXPx, railRightXPx) * LAST_LEVEL_INDEX);
  return requireDefined(CHART_LEVELS[index], 'Level slider index outside the rail', index);
}

export function getLevelSliderXPx(level: ChartLevel): number {
  const { railLeftXPx, railRightXPx } = LEVEL_SLIDER_LAYOUT;
  return lerp(
    railLeftXPx,
    railRightXPx,
    getFraction(CHART_LEVELS.indexOf(level), 0, LAST_LEVEL_INDEX),
  );
}

export type LevelHandleSpacing = 'single' | 'adjacent' | 'apart';

// 한 칸 차이면 두 별 위의 레벨 숫자가 맞닿아 서로 비켜 놓아야 한다.
export function getLevelHandleSpacing(min: ChartLevel, max: ChartLevel): LevelHandleSpacing {
  const steps = CHART_LEVELS.indexOf(max) - CHART_LEVELS.indexOf(min);
  if (steps === 0) {
    return 'single';
  }
  return steps === 1 ? 'adjacent' : 'apart';
}

export function setHover(state: SongSelectState, target: SongSelectHover): SongSelectState {
  return isSameHover(state.hover, target)
    ? state
    : {
        ...state,
        hover: target,
      };
}

export function clearHover(state: SongSelectState, target: SongSelectHover): SongSelectState {
  return isSameHover(state.hover, target)
    ? {
        ...state,
        hover: null,
      }
    : state;
}

// 빈 줄, 누를 수 없게 된 RANDOM 과 PLAY, 전체 범위로 돌아가 숨은 레벨 초기화는 씬이 입력을 꺼
// Phaser 가 POINTER_OUT 을 보내지 않으므로 hover 를 여기서 푼다.
export function releaseHover(state: SongSelectState): SongSelectState {
  const { hover } = state;
  if (hover === null) {
    return state;
  }
  switch (hover.kind) {
    case 'filter':
    case 'difficulty':
      return state;
    case 'button':
      return hover.button === 'levelReset' && !isSongSelectButtonEnabled(state, 'levelReset')
        ? {
            ...state,
            hover: null,
          }
        : state;
    case 'row':
      return state.topIndex + hover.slot >= state.songs.length
        ? {
            ...state,
            hover: null,
          }
        : state;
    case 'action':
      return isActionEnabled(state, hover.action)
        ? state
        : {
            ...state,
            hover: null,
          };
  }
}

// RETRY 는 실패 안내와 함께 숨어 Phaser 가 POINTER_OUT 을 보내지 않으므로 hover 를 여기서 푼다.
export function releaseRetryHover(state: SongSelectState, status: SongFeedStatus): SongSelectState {
  return isFeedRetryInput(state, status)
    ? state
    : withHover(state, unhoverButton(state.hover, 'retry'));
}

function withHover(state: SongSelectState, hover: SongSelectHover | null): SongSelectState {
  return hover === state.hover
    ? state
    : {
        ...state,
        hover,
      };
}

export function hoverSongSelectButton(
  state: SongSelectState,
  button: SongSelectButton,
): SongSelectState {
  return withHover(state, hoverButton(state.hover, button));
}

export function unhoverSongSelectButton(
  state: SongSelectState,
  button: SongSelectButton,
): SongSelectState {
  return leaveControlsButton(withHover(state, unhoverButton(state.hover, button)), button);
}

export function pressSongSelectButton(
  state: SongSelectState,
  button: SongSelectButton,
): SongSelectState {
  return withHover(
    state,
    pressButton(state.hover, button, isSongSelectButtonEnabled(state, button)),
  );
}

function isSongSelectButtonEnabled(state: SongSelectState, button: SongSelectButton): boolean {
  switch (button) {
    case 'ranking':
      return getPlayableSelection(state) !== null;
    case 'levelReset':
      return getSliderLevelRange(state) !== null;
    case 'settings':
    case 'back':
    case 'retry':
    case 'recordsRetry':
    case 'controlsEntry':
    case 'controlsClose':
    case 'controlsBackdrop':
    case 'controlsHelp':
    case 'accountProfile':
    case 'accountSignIn':
    case 'signInFailureClose':
    case 'maintenanceCancel':
    case 'maintenancePlay':
      return true;
  }
}

// 휠은 팝업 배경을 거치지 않으므로 조작 안내나 로그인 실패 팝업이 열린 동안 목록을 움직이지 않는다.
export function isSongSelectWheelBlocked(state: SongSelectState): boolean {
  return (
    isControlsPanelOpen(state) ||
    state.signInFailure !== 'none' ||
    state.maintenanceConfirm.kind === 'open'
  );
}

export function findPlayMaintenance(
  { maintenance }: SongSelectState,
  chart: ChartRef,
  mode: PlayMode,
  nowMs: number,
): MaintenanceWindow | undefined {
  const isInterrupted =
    mode === 'standard' &&
    maintenance !== null &&
    nowMs < maintenance.endsAtMs &&
    !hasElapsed(
      nowMs,
      maintenance.startsAtMs,
      getPlayDurationMs(chart.song.gameStartMs, chart.song.gameEndMs),
    );
  return isInterrupted ? maintenance : undefined;
}

export function openMaintenanceConfirm(
  state: SongSelectState,
  { startsAtMs }: MaintenanceWindow,
): SongSelectState {
  return {
    ...state,
    maintenanceConfirm: {
      kind: 'open',
      startsAtMs,
    },
  };
}

export function closeMaintenanceConfirm(state: SongSelectState): SongSelectState {
  const hover = unhoverButton(unhoverButton(state.hover, 'maintenanceCancel'), 'maintenancePlay');
  if (state.maintenanceConfirm.kind === 'closed' && hover === state.hover) {
    return state;
  }
  return {
    ...state,
    maintenanceConfirm: MAINTENANCE_CONFIRM_CLOSED,
    hover,
  };
}

export function readMaintenanceConfirmKey(
  state: SongSelectState,
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): 'play' | 'cancel' | 'block' | 'pass' {
  if (state.maintenanceConfirm.kind === 'closed') {
    return 'pass';
  }
  switch (readMenuAction(event)) {
    case 'confirm':
      return 'play';
    case 'back':
      return 'cancel';
    default:
      return 'block';
  }
}

export function getMaintenanceConfirmButtonView(
  state: SongSelectState,
  button: MaintenanceConfirmButton,
): ButtonView {
  return getButtonView(state.hover, button, true, button === 'maintenancePlay');
}

export function releaseSongSelectButton(
  state: SongSelectState,
  button: SongSelectButton,
): SongSelectState {
  return withHover(state, releaseButton(state.hover, button));
}

export function getBackButtonView(view: SongSelectView): ButtonView {
  return getButtonView(view.state.hover, 'back', true, false);
}

export function getSettingsButtonView(view: SongSelectView): ButtonView {
  return getButtonView(view.state.hover, 'settings', true, false);
}

export function getRetryButtonView(view: SongSelectView): ButtonView {
  return getButtonView(view.state.hover, 'retry', true, false);
}

export function getRecordsRetryButtonView(view: SongSelectView): ButtonView {
  return getButtonView(view.state.hover, 'recordsRetry', true, false);
}

export function getRankingButtonView(view: SongSelectView): ButtonView {
  return getButtonView(
    view.state.hover,
    'ranking',
    isSongSelectButtonEnabled(view.state, 'ranking'),
    false,
  );
}

export function getLevelResetButtonView(view: SongSelectView): ButtonView {
  return getButtonView(
    view.state.hover,
    'levelReset',
    isSongSelectButtonEnabled(view.state, 'levelReset'),
    false,
  );
}

export type SongSelectShortcut =
  'openSettings' | 'selectRandomSong' | 'openRanking' | 'resetLevelFilter';

export function readSongSelectShortcut(
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): SongSelectShortcut | null {
  if (event.repeat) {
    return null;
  }
  switch (event.code) {
    case 'Tab':
      return 'openSettings';
    case 'KeyR':
      return 'selectRandomSong';
    case 'KeyL':
      return 'openRanking';
    case 'Backspace':
      return 'resetLevelFilter';
    default:
      return null;
  }
}

export type SongListKey =
  | { readonly kind: 'pass' }
  | { readonly kind: 'drop' }
  | { readonly kind: 'hold'; readonly delta: number }
  | { readonly kind: 'jump'; readonly delta: number };

export function readSongListKey(
  state: SongSelectState,
  action: MenuAction | null,
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): SongListKey {
  if (action === 'up' || action === 'down') {
    if (event.repeat) {
      return { kind: 'drop' };
    }
    return readLevelSliderKey(state, action).kind === 'pass'
      ? {
          kind: 'hold',
          delta: action === 'up' ? -1 : 1,
        }
      : { kind: 'pass' };
  }
  switch (event.code) {
    case 'PageUp':
      return {
        kind: 'jump',
        delta: -state.visibleRowCount,
      };
    case 'PageDown':
      return {
        kind: 'jump',
        delta: state.visibleRowCount,
      };
    case 'Home':
      return {
        kind: 'jump',
        delta: -state.songs.length,
      };
    case 'End':
      return {
        kind: 'jump',
        delta: state.songs.length,
      };
    default:
      return { kind: 'pass' };
  }
}

const HOLD_REPEAT_DELAY_MS = 350;
const HOLD_RAMP_MS = 1500;
const HOLD_START_ROWS_PER_SECOND = 8;
const HOLD_MAX_ROWS_PER_SECOND = 30;
const HOLD_FOCUS_SOUND_GAP_MS = 90;

export interface SongListHold {
  readonly code: string;
  readonly delta: number;
  readonly startedAtMs: number;
  readonly repeatRows: number;
  readonly focusSoundAtMs: number | null;
}

export function repeatSongListHold(
  state: SongSelectState,
  hold: SongListHold,
  atMs: number,
): { state: SongSelectState; hold: SongListHold; isFocusSoundDue: boolean } {
  const repeatRows = getHeldRepeatRows(atMs - hold.startedAtMs);
  if (repeatRows === hold.repeatRows) {
    return {
      state,
      hold,
      isFocusSoundDue: false,
    };
  }
  const next = moveSong(state, (repeatRows - hold.repeatRows) * hold.delta);
  const isFocusSoundDue =
    next !== state &&
    (hold.focusSoundAtMs === null ||
      hasElapsed(hold.focusSoundAtMs, atMs, HOLD_FOCUS_SOUND_GAP_MS));
  return {
    state: next,
    hold: {
      ...hold,
      repeatRows,
      focusSoundAtMs: isFocusSoundDue ? atMs : hold.focusSoundAtMs,
    },
    isFocusSoundDue,
  };
}

function getHeldRepeatRows(heldMs: number): number {
  if (heldMs < HOLD_REPEAT_DELAY_MS) {
    return 0;
  }
  const repeatingSec = msToSec(heldMs - HOLD_REPEAT_DELAY_MS);
  const rampSec = Math.min(repeatingSec, msToSec(HOLD_RAMP_MS));
  const accelerationPerSecond =
    (HOLD_MAX_ROWS_PER_SECOND - HOLD_START_ROWS_PER_SECOND) / msToSec(HOLD_RAMP_MS);
  const rampRows =
    HOLD_START_ROWS_PER_SECOND * rampSec + (accelerationPerSecond * rampSec ** 2) / 2;
  const steadyRows = HOLD_MAX_ROWS_PER_SECOND * (repeatingSec - rampSec);
  return 1 + Math.floor(rampRows + steadyRows);
}

function withChart(
  state: SongSelectState,
  current: Extract<SongSelection, { kind: 'song' }>,
  chart: ChartRef,
): SongSelectState {
  return {
    ...state,
    current: {
      ...current,
      chart,
    },
  };
}

const SELECTION_EDGE_ROWS = 1;

function fitTopIndex(
  current: SongSelection,
  songCount: number,
  visibleRowCount: number,
  topIndex: number,
): number {
  if (current.kind === 'none') {
    return 0;
  }
  const { index } = current;
  return clamp(
    clamp(topIndex, index - visibleRowCount + 1 + SELECTION_EDGE_ROWS, index - SELECTION_EDGE_ROWS),
    0,
    Math.max(0, songCount - visibleRowCount),
  );
}

function fitKeptRow(
  current: SongSelection,
  songCount: number,
  visibleRowCount: number,
  position: Pick<SongSelectPosition, 'index' | 'topIndex'>,
): number {
  const index = current.kind === 'song' ? current.index : 0;
  return fitTopIndex(
    current,
    songCount,
    visibleRowCount,
    index - (position.index - position.topIndex),
  );
}

function findPositionIndex(
  songs: readonly Song[],
  position: Pick<SongSelectTarget, 'index' | 'songId'>,
): number {
  const found = songs.findIndex((song) => song.id === position.songId);
  return found === -1 ? clamp(position.index, 0, songs.length - 1) : found;
}

function selectAt(
  songs: readonly Song[],
  laneCount: LaneCount,
  index: number,
  { difficulty, levelRange }: ChartPreference,
): SongSelection {
  const song = songs[index];
  if (song === undefined) {
    return {
      kind: 'none',
      difficulty,
    };
  }
  return {
    kind: 'song',
    index,
    song,
    chart: pickChart(song, laneCount, difficulty, levelRange),
  };
}

// 범위 안 채보가 없으면(저장 직후 등) 범위 없이 고른다.
function pickChart(
  song: Song,
  laneCount: LaneCount,
  previous: Difficulty | null,
  levelRange: ChartLevelRange | null,
): ChartRef | null {
  const charts = getAvailableCharts(song, laneCount);
  const inRange =
    levelRange === null
      ? charts
      : charts.filter(({ level }) => isInRange(level, levelRange.min, levelRange.max));
  const candidates = inRange.length > 0 ? inRange : charts;
  return candidates.find((chart) => chart.difficulty === previous) ?? candidates[0] ?? null;
}

function getRandomCandidates(state: SongSelectState): number[] {
  const playable = state.songs.flatMap((song, index) =>
    getAvailableCharts(song, state.laneCount).length > 0 ? [index] : [],
  );
  if (playable.length <= 1) {
    return [];
  }
  const { current } = state;
  return playable.filter((index) => current.kind !== 'song' || index !== current.index);
}

function isSameHover(hover: SongSelectHover | null, target: SongSelectHover): boolean {
  if (hover === null) {
    return false;
  }
  switch (hover.kind) {
    case 'filter':
      return target.kind === 'filter' && target.filter === hover.filter;
    case 'row':
      return target.kind === 'row' && target.slot === hover.slot;
    case 'action':
      return target.kind === 'action' && target.action === hover.action;
    case 'difficulty':
      return target.kind === 'difficulty' && target.difficulty === hover.difficulty;
    case 'button':
      return target.kind === 'button' && target.button === hover.button;
  }
}

function getSelectedIndex(state: SongSelectState): number | null {
  return state.current.kind === 'song' ? state.current.index : null;
}

function getSelectedDifficulty(current: SongSelection): Difficulty | null {
  return current.kind === 'song' ? (current.chart?.difficulty ?? null) : current.difficulty;
}

export type SongSelectRegion =
  | 'filterTabs'
  | 'levelSlider'
  | 'rows'
  | 'selectedHalo'
  | 'notice'
  | 'loadingMore'
  | 'jacket'
  | 'songInfo'
  | 'difficultyTabs'
  | 'actions'
  | 'jacketLoads'
  | 'controls'
  | 'settingsButton'
  | 'backButton'
  | 'rankingButton'
  | 'levelResetButton'
  | 'retryButton'
  | 'recordsRetryButton'
  | 'controlsEntry'
  | 'accountButton'
  | 'controlsClose'
  | 'controlsHelpCard'
  | 'controlsHelpButton'
  | 'signInFailure'
  | 'signInFailureButtons'
  | 'maintenanceLine'
  | 'maintenanceConfirm'
  | 'maintenanceConfirmButtons'
  | 'jacketGlint';

type SongSelectReader = (view: SongSelectView) => unknown;

const readFilter: SongSelectReader = (view) => view.state.filter;
const readHoveredFilter: SongSelectReader = (view) =>
  view.state.hover?.kind === 'filter' ? view.state.hover.filter : null;
const readHoveredSlot: SongSelectReader = (view) =>
  view.state.hover?.kind === 'row' ? view.state.hover.slot : null;
const readHoveredDifficulty: SongSelectReader = (view) =>
  view.state.hover?.kind === 'difficulty' ? view.state.hover.difficulty : null;
const readSongs: SongSelectReader = (view) => view.state.songs;
const readLevelRange: SongSelectReader = (view) => view.state.levelRange;
const readLaneCount: SongSelectReader = (view) => view.state.laneCount;
const readCurrent: SongSelectReader = (view) => view.state.current;
const readCurrentSong: SongSelectReader = (view) =>
  view.state.current.kind === 'song' ? view.state.current.song : null;
const readRecords: SongSelectReader = (view) => view.state.records;
const readRecordsKind: SongSelectReader = (view) => view.state.records.kind;
const readSelectedRecord: SongSelectReader = (view) => getSelectedRecord(view.state);
const readSelectedLevel: SongSelectReader = (view) => getSelectedLevel(view.state);
const readTopIndex: SongSelectReader = (view) => view.state.topIndex;
const readSelectedIndex: SongSelectReader = (view) => getSelectedIndex(view.state);
const readNotice: SongSelectReader = (view) => view.notice;
const readIsLoadingMore: SongSelectReader = (view) => view.isLoadingMore;
const readLoadingMoreKind: SongSelectReader = (view) => getLoadingMoreAnchor(view.state).kind;
const readLoadingMoreSlot: SongSelectReader = (view) => {
  const anchor = getLoadingMoreAnchor(view.state);
  return anchor.kind === 'row' ? anchor.slot : null;
};
const readRandomAppearance: SongSelectReader = (view) => getActionAppearance(view.state, 'random');
const readPlayAppearance: SongSelectReader = (view) => getActionAppearance(view.state, 'play');
const readControlsOpen: SongSelectReader = (view) => isControlsPanelOpen(view.state);
const readSettingsHovered: SongSelectReader = (view) =>
  isButtonHovered(view.state.hover, 'settings');
const readSettingsPressed: SongSelectReader = (view) =>
  isButtonPressed(view.state.hover, 'settings');
const readTopRanks: SongSelectReader = (view) => view.state.topRanks;
const readRankingEnabled: SongSelectReader = (view) =>
  isSongSelectButtonEnabled(view.state, 'ranking');
const readRankingHovered: SongSelectReader = (view) => isButtonHovered(view.state.hover, 'ranking');
const readRankingPressed: SongSelectReader = (view) => isButtonPressed(view.state.hover, 'ranking');
const readEntryHovered: SongSelectReader = (view) =>
  isButtonHovered(view.state.hover, 'controlsEntry');
const readCloseHovered: SongSelectReader = (view) =>
  isButtonHovered(view.state.hover, 'controlsClose');
const readClosePressed: SongSelectReader = (view) =>
  isButtonPressed(view.state.hover, 'controlsClose');

const REGION_SOURCES: Readonly<
  Record<Exclude<SongSelectRegion, 'jacketGlint'>, readonly SongSelectReader[]>
> = {
  filterTabs: [readFilter, readHoveredFilter],
  levelSlider: [
    (view) => view.state.levelSlider.range.min,
    (view) => view.state.levelSlider.range.max,
    (view) => getLevelSliderFocus(view.state),
  ],
  rows: [
    readSongs,
    readFilter,
    readTopIndex,
    readHoveredSlot,
    readCurrent,
    readLaneCount,
    readLevelRange,
    readRecords,
    readTopRanks,
  ],
  selectedHalo: [readSelectedIndex],
  notice: [readNotice],
  loadingMore: [readIsLoadingMore, readLoadingMoreKind, readLoadingMoreSlot],
  jacket: [readCurrentSong],
  // 고른 채보에 기록이 없어도 받는 중, 없음, 실패는 다르게 그리므로 기록 상태 종류도 읽는다.
  songInfo: [
    readCurrentSong,
    readLaneCount,
    readSelectedRecord,
    readRecordsKind,
    readSelectedLevel,
  ],
  difficultyTabs: [readCurrent, readLaneCount, readHoveredDifficulty],
  actions: [readRandomAppearance, readPlayAppearance],
  jacketLoads: [readSongs, readTopIndex],
  controls: [readControlsOpen],
  settingsButton: [readSettingsHovered, readSettingsPressed],
  backButton: [
    (view) => isButtonHovered(view.state.hover, 'back'),
    (view) => isButtonPressed(view.state.hover, 'back'),
  ],
  rankingButton: [readRankingEnabled, readRankingHovered, readRankingPressed],
  levelResetButton: [
    (view) => isSongSelectButtonEnabled(view.state, 'levelReset'),
    (view) => isButtonHovered(view.state.hover, 'levelReset'),
    (view) => isButtonPressed(view.state.hover, 'levelReset'),
  ],
  retryButton: [
    (view) => isButtonHovered(view.state.hover, 'retry'),
    (view) => isButtonPressed(view.state.hover, 'retry'),
  ],
  recordsRetryButton: [
    (view) => isButtonHovered(view.state.hover, 'recordsRetry'),
    (view) => isButtonPressed(view.state.hover, 'recordsRetry'),
  ],
  controlsEntry: [readEntryHovered],
  accountButton: [(view) => getAccountPanelPointerKey(view.state.hover)],
  controlsClose: [readCloseHovered, readClosePressed],
  controlsHelpCard: [(view) => isControlsHelpShown(view.state)],
  controlsHelpButton: [(view) => getControlsHelpButtonView(view.state).appearance],
  signInFailure: [(view) => view.state.signInFailure],
  signInFailureButtons: [
    (view) => isButtonHovered(view.state.hover, 'signInFailureClose'),
    (view) => isButtonPressed(view.state.hover, 'signInFailureClose'),
  ],
  maintenanceLine: [(view) => view.state.maintenance],
  maintenanceConfirm: [(view) => view.state.maintenanceConfirm],
  maintenanceConfirmButtons: [
    (view) => isButtonHovered(view.state.hover, 'maintenanceCancel'),
    (view) => isButtonPressed(view.state.hover, 'maintenanceCancel'),
    (view) => isButtonHovered(view.state.hover, 'maintenancePlay'),
    (view) => isButtonPressed(view.state.hover, 'maintenancePlay'),
  ],
};

export function getChangedRegions(
  previous: SongSelectView | null,
  next: SongSelectView,
): readonly SongSelectRegion[] {
  const regions: SongSelectRegion[] = [...filterChangedRegions(REGION_SOURCES, previous, next)];
  if (previous !== null && hasNewCurrentSong(previous.state, next.state)) {
    regions.push('jacketGlint');
  }
  return regions;
}

export function isListScrolled(previous: SongSelectView | null, next: SongSelectView): boolean {
  return (
    previous?.state.topIndex !== next.state.topIndex || !isSameList(previous.state, next.state)
  );
}

export type ListMotion = 'slide' | 'jump';

export function getListMotion(previous: SongSelectView | null, next: SongSelectView): ListMotion {
  if (previous === null || !isSameList(previous.state, next.state)) {
    return 'jump';
  }
  return getDistance(previous.state.topIndex, next.state.topIndex) < next.state.visibleRowCount
    ? 'slide'
    : 'jump';
}

function isSameList(previous: SongSelectState, next: SongSelectState): boolean {
  if (previous.filter !== next.filter) {
    return false;
  }
  return isShallowEqual(previous.levelRange, next.levelRange);
}

export function getChangedRowIndices(
  previous: SongSelectView | null,
  next: SongSelectView,
): readonly number[] {
  const { startIndex, endIndex } = getRowRange(next.state);
  const indices = Array.from({ length: endIndex - startIndex }, (_, step) => startIndex + step);
  if (previous === null) {
    return indices;
  }
  const before = getRowRange(previous.state);
  return indices.filter(
    (index) =>
      !isInRange(index, before.startIndex, before.endIndex - 1) ||
      !isShallowEqual(getSongRow(previous.state, index), getSongRow(next.state, index)),
  );
}

export function getShiftedRowIndices(
  previous: SongSelectView | null,
  next: SongSelectView,
): readonly number[] {
  const after = getSelectedIndex(next.state);
  const before = previous === null ? null : getSelectedIndex(previous.state);
  if (after === before) {
    return [];
  }
  return [before, after].filter((index) => index !== null);
}

function getRowRange(state: SongSelectState): {
  readonly startIndex: number;
  readonly endIndex: number;
} {
  const { songs, topIndex, visibleRowCount } = state;
  return {
    startIndex: Math.max(topIndex - visibleRowCount, 0),
    endIndex: Math.min(topIndex + visibleRowCount * 2, songs.length),
  };
}

function hasNewCurrentSong(previous: SongSelectState, next: SongSelectState): boolean {
  return (
    next.current.kind === 'song' &&
    (previous.current.kind === 'none' || previous.current.song !== next.current.song)
  );
}
