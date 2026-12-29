import { PreviewLoop } from '../../audio/PreviewLoop.js';
import type { YouTubePlayer, YouTubePlayerHandlers } from '../../audio/YouTubePlayer.js';
import type { AuthUser } from '../../data/account.js';
import type { MaintenanceWindow } from '../../maintenance.js';
import type { ChartTopRank, MyChartRecord } from '../../data/ranking.js';
import { SONG_FILTERS } from '../../data/songs.js';
import type { ChartLevel, ChartRef, Song, SongFilter, SongQuery } from '../../data/songs.js';
import { cycleItem } from '../../range.js';
import type { ListDirection } from '../../range.js';
import { hasElapsed } from '../../time.js';
import type { Difficulty, LaneCount } from '../../rhythm/types.js';
import { isShallowEqual } from '../../shallowEqual.js';
import type { ChartRecords } from '../../storage/chartRecords.js';
import type { SongFeed, SongFeeds } from '../app/SongFeed.js';
import type { PlayMode, SongSelectRestore } from '../app/sceneRoutes.js';
import { IDLE_WHEEL } from '../ui/state/wheelRows.js';
import {
  closeSignInFailure,
  failAccountSignIn,
  readSignInFailureKey,
} from '../ui/state/accountIdentity.js';
import type { MenuAction } from '../ui/state/menuAction.js';
import {
  clickControlsHelp,
  isControlsPanelOpen,
  readControlsKey,
  readControlsWheel,
  withControlsOpen,
} from '../app/controlsGuide.js';
import {
  blurLevelSlider,
  isActionEnabled,
  clearHover,
  dragLevelSlider,
  failRecords,
  focusLevelSlider,
  closeMaintenanceConfirm,
  getPlayableSelection,
  findPlayMaintenance,
  isMoreSongsExpected,
  openMaintenanceConfirm,
  readMaintenanceConfirmKey,
  getSliderLevelRange,
  getSongSelectNotice,
  getSongSelectQuery,
  getSongSelectRestore,
  hoverSongSelectButton,
  isLoadingMoreSongs,
  isNearLoadedEnd,
  isSongSelectWheelBlocked,
  isSameSongQuery,
  moveDifficulty,
  moveLevelHandle,
  moveSong,
  openSongSelect,
  pressLevelSlider,
  pressSongSelectButton,
  isFeedRetryInput,
  readLevelSliderKey,
  readSongListKey,
  releaseHover,
  releaseLevelSlider,
  resetLevelSlider,
  releaseRetryHover,
  releaseSongSelectButton,
  repeatSongListHold,
  retryRecords,
  completeSongSelectSignIn,
  selectDifficulty,
  selectRandomSong,
  selectSong,
  setHover,
  switchLevelHandle,
  unhoverSongSelectButton,
  withFilter,
  withLevelRange,
  withLocalRecords,
  withMyRecords,
  withSongs,
  withTopRanks,
  receiveSongSelectMaintenance,
} from './state/songSelectState.js';
import type {
  SongListHold,
  SongSelectButton,
  SongSelectHover,
  SongSelectNotice,
  SongSelectState,
  SongSelectView,
} from './state/songSelectState.js';
import type { SoundEffect } from '../ui/state/soundEffect.js';

export interface SongSelectScreen {
  render(previous: SongSelectView | null, next: SongSelectView): void;
  playSound(sound: SoundEffect): void;
  play(chart: ChartRef, restore: SongSelectRestore): void;
  openSettings(restore: SongSelectRestore): void;
  openRanking(chart: ChartRef, restore: SongSelectRestore): void;
  backToMain(): void;
  openProfile(restore: SongSelectRestore): void;
  renderAccount(): void;
}

interface ControllerState {
  readonly kind: 'open';
  readonly feed: SongFeed;
  readonly state: SongSelectState;
  readonly notice: SongSelectNotice | null;
  readonly isLoadingMore: boolean;
  readonly unsubscribe: () => void;
}

// 닫힌 뒤에는 입력과 늦은 결과를 받지 않는다.
type ControllerOrClosed = ControllerState | { readonly kind: 'closed' };

export type PreviewPlayer = Pick<
  YouTubePlayer,
  'load' | 'requestPlay' | 'setVolume' | 'pause' | 'destroy'
>;

export interface PreviewPlayerFactory {
  loadApi(): Promise<void>;
  create(videoId: string, handlers: YouTubePlayerHandlers): PreviewPlayer;
}

export interface SongPreviewPorts {
  readonly players: PreviewPlayerFactory;
  readonly now: () => number;
  readonly volume: number;
}

export interface SongSelectPorts {
  readonly feeds: SongFeeds;
  readonly random: () => number;
  readonly preview: SongPreviewPorts;
  readonly rankings: {
    isSignedIn(): boolean;
    loadMyTopRanks(): Promise<readonly ChartTopRank[]>;
    loadMyRecords(): Promise<readonly MyChartRecord[]>;
  };
  loadLocalRecords(): ChartRecords;
  loadMaintenanceWindow(): Promise<MaintenanceWindow | null>;
  clock(): number;
  signIn(): Promise<AuthUser | null>;
}

type PreviewPlayerState =
  | { readonly kind: 'none' }
  | { readonly kind: 'loadingApi' }
  | { readonly kind: 'created'; readonly player: PreviewPlayer }
  | { readonly kind: 'ready'; readonly player: PreviewPlayer };

type PreviewState =
  | { readonly kind: 'none' }
  | { readonly kind: 'waiting'; readonly song: Song; readonly focusedAtMs: number }
  | { readonly kind: 'requested'; readonly song: Song }
  | { readonly kind: 'playing'; readonly song: Song; readonly loop: PreviewLoop }
  | { readonly kind: 'failed'; readonly song: Song };

const PREVIEW_DELAY_MS = 100;
// 키를 이어 누르는 동안에는 목록을 받지 않고 멈춘 뒤에 한 번 받는다.
const LEVEL_COMMIT_DELAY_MS = 300;

export class SongSelectController {
  private current: ControllerOrClosed;
  private previewState: PreviewState = { kind: 'none' };
  private previewPlayerState: PreviewPlayerState = { kind: 'none' };
  private randomRequest: object | null = null;
  private rankingsRequest: object | null = null;
  private recordsRequest: object | null = null;
  private wheel = IDLE_WHEEL;
  // 앞 시도의 늦은 실패가 뒤 시도 위에 팝업을 띄우지 않도록 마지막 시도만 기억한다.
  private signInToken: object | null = null;
  private shownView: SongSelectView | null = null;
  private levelCommitAtMs: number | null = null;
  private hold: SongListHold | null = null;
  private readonly isRestored: boolean;
  private readonly isSignedIn: boolean;

  constructor(
    private readonly ports: SongSelectPorts,
    private readonly screen: SongSelectScreen,
    visibleRowCount: number,
    laneCount: LaneCount,
    restore: SongSelectRestore | undefined,
    private readonly wheelStepPx: number,
    private readonly mode: PlayMode,
  ) {
    const { feed, state } = openSongSelect(
      ports.feeds.catalog,
      laneCount,
      visibleRowCount,
      restore,
    );
    this.isRestored = restore !== undefined;
    this.isSignedIn = ports.rankings.isSignedIn();
    this.current = this.attach(
      feed,
      this.isSignedIn ? state : withLocalRecords(state, ports.loadLocalRecords()),
    );
  }

  get view(): SongSelectView {
    if (this.shownView === null) {
      throw new Error('Song select is not rendered');
    }
    return this.shownView;
  }

  // 씬의 render 가 생성자 뒤에 만드는 위젯을 그리므로 생성자가 아니라 생성 뒤에 시작한다.
  start(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const switched = this.switchToLevelRangeFeed(current);
    const first = switched ?? current;
    this.current = first;
    const view: SongSelectView = {
      state: first.state,
      notice: first.notice,
      isLoadingMore: first.isLoadingMore,
    };
    this.screen.render(null, view);
    this.shownView = view;
    this.focusPreview(first.state);
    if (switched !== null || !this.isRestored) {
      this.requestMoreFromUser();
    }
    if (this.isSignedIn) {
      this.requestTopRanks();
      this.requestRecords();
    }
    void this.ports.loadMaintenanceWindow().then((maintenance) => {
      const { current } = this;
      if (current.kind === 'closed') {
        return;
      }
      this.apply(this.withState(current, receiveSongSelectMaintenance(current.state, maintenance)));
    });
  }

  scrollByWheel(deltaYPx: number, atMs: number): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const read = readControlsWheel(isSongSelectWheelBlocked(current.state), this.wheel, {
      deltaYPx,
      atMs,
      rowPx: this.wheelStepPx,
    });
    this.wheel = read.gesture;
    if (read.rows === 0) {
      return;
    }
    if (this.apply(this.withState(current, moveSong(current.state, read.rows)))) {
      this.screen.playSound('menuFocus');
    }
    this.requestMoreFromUser();
  }

  selectRow(slot: number): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const { state } = current;
    const next = selectSong(state, state.topIndex + slot);
    if (this.apply(this.withState(current, next))) {
      this.screen.playSound('menuFocus');
    }
    this.requestMoreFromUser();
  }

  moveDifficulty(direction: ListDirection): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    if (this.apply(this.withState(current, moveDifficulty(current.state, direction)))) {
      this.screen.playSound('click');
    }
    this.requestMoreFromUser();
  }

  selectDifficulty(difficulty: Difficulty): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    if (this.apply(this.withState(current, selectDifficulty(current.state, difficulty)))) {
      this.screen.playSound('click');
    }
    this.requestMoreFromUser();
  }

  // 비활성 RANDOM 이 실패한 feed 를 다시 부르지 않도록 고를 곡이 없으면 아무것도 요청하지 않는다.
  selectRandomSong(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const { feed, state } = current;
    if (!isActionEnabled(state, 'random')) {
      return;
    }
    this.screen.playSound('click');
    if (!isMoreSongsExpected(feed.status)) {
      // 다 받기 전에 실패했으면 받아 둔 곡에서 고르고, 실패 알림이 다시 받기를 안내한다.
      if (this.apply(this.withState(current, selectRandomSong(state, this.ports.random)))) {
        this.requestMoreFromUser();
      }
      return;
    }
    // 남은 곡을 받는 동안 방향키가 슬라이더 범위를 바꿔 이 요청을 취소하지 않도록 포커스를 먼저 푼다.
    this.apply(this.withState(current, blurLevelSlider(state)));
    // 리듬게임 관례대로 받아 둔 곡이 아니라 필터의 곡 전체에서 고르도록 남은 곡을 다 받은 뒤 고른다.
    const request = {};
    this.randomRequest = request;
    void feed.requestRemaining().then(() => {
      const picking = this.current;
      if (this.randomRequest !== request || picking.kind === 'closed') {
        return;
      }
      this.randomRequest = null;
      if (this.apply(this.withState(picking, selectRandomSong(picking.state, this.ports.random)))) {
        this.requestMoreFromUser();
      }
    });
  }

  selectFilter(filter: SongFilter): void {
    const { current } = this;
    if (current.kind === 'closed' || filter === current.state.filter) {
      return;
    }
    this.screen.playSound('click');
    this.apply(
      this.switchFeed(current, getSongSelectQuery(current.state, filter), (state, songs) =>
        withFilter(state, filter, songs),
      ),
    );
    this.requestMoreFromUser();
  }

  handleSongListKey(
    action: MenuAction | null,
    event: Pick<KeyboardEvent, 'code' | 'repeat'>,
  ): boolean {
    const { current } = this;
    if (current.kind === 'closed') {
      return false;
    }
    const key = readSongListKey(current.state, action, event);
    switch (key.kind) {
      case 'pass':
        return false;
      case 'drop':
        return true;
      case 'jump':
        if (this.apply(this.withState(current, moveSong(current.state, key.delta)))) {
          this.screen.playSound('menuFocus');
        }
        this.requestMoreFromUser();
        return true;
      case 'hold': {
        // endSongListHold 와 같은 동작이지만, 공개 메서드끼리 부르지 않는 규칙과 호출 깊이 제한(scripts/call-depth.mjs) 때문에 그대로 쓴다.
        if (this.finishHold()) {
          this.requestMoreFromUser();
        }
        const nowMs = this.ports.preview.now();
        const hasMoved = this.apply(this.withState(current, moveSong(current.state, key.delta)));
        if (hasMoved) {
          this.screen.playSound('menuFocus');
        }
        this.hold = {
          code: event.code,
          delta: key.delta,
          startedAtMs: nowMs,
          repeatRows: 0,
          focusSoundAtMs: hasMoved ? nowMs : null,
        };
        return true;
      }
    }
  }

  releaseSongListKey(code: string): void {
    if (this.hold?.code === code && this.finishHold()) {
      this.requestMoreFromUser();
    }
  }

  endSongListHold(): void {
    if (this.finishHold()) {
      this.requestMoreFromUser();
    }
  }

  handleLevelSliderKey(action: MenuAction | null): boolean {
    const { current } = this;
    if (current.kind === 'closed') {
      return false;
    }
    const key = readLevelSliderKey(current.state, action);
    switch (key.kind) {
      case 'pass':
        return false;
      case 'block':
        return true;
      case 'focus':
        if (this.apply(this.withState(current, focusLevelSlider(current.state)))) {
          this.screen.playSound('menuFocus');
        }
        return true;
      case 'switchHandle':
        if (this.apply(this.withState(current, switchLevelHandle(current.state)))) {
          this.screen.playSound('menuFocus');
        }
        return true;
      case 'move':
        if (this.apply(this.withState(current, moveLevelHandle(current.state, key.direction)))) {
          this.screen.playSound('click');
          this.levelCommitAtMs = this.ports.preview.now() + LEVEL_COMMIT_DELAY_MS;
        }
        return true;
      case 'blur':
        this.apply(this.withState(current, blurLevelSlider(current.state)));
        return true;
    }
  }

  pressLevelSlider(level: ChartLevel): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(this.withState(current, pressLevelSlider(current.state, level)));
  }

  dragLevelSlider(level: ChartLevel): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(this.withState(current, dragLevelSlider(current.state, level)));
  }

  resetLevelFilter(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const reset = this.withState(current, resetLevelSlider(current.state));
    if (reset.state === current.state) {
      return;
    }
    const switched = this.switchToLevelRangeFeed(reset);
    this.apply(switched ?? reset);
    this.screen.playSound('click');
    if (switched !== null) {
      this.requestMoreFromUser();
    }
  }

  releaseLevelSlider(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const released = this.withState(current, releaseLevelSlider(current.state));
    if (released.state === current.state) {
      return;
    }
    const switched = this.switchToLevelRangeFeed(released);
    this.apply(switched ?? released);
    if (switched !== null) {
      this.screen.playSound('click');
      this.requestMoreFromUser();
    }
  }

  handleControlsKey(event: Pick<KeyboardEvent, 'code' | 'repeat'>): boolean {
    const { current } = this;
    if (current.kind === 'closed') {
      return false;
    }
    switch (readControlsKey(isControlsPanelOpen(current.state), event)) {
      case 'open':
        this.apply(this.withState(current, withControlsOpen(current.state, true)));
        this.screen.playSound('click');
        return true;
      case 'close':
        this.apply(this.withState(current, withControlsOpen(current.state, false)));
        this.screen.playSound('close');
        return true;
      case 'block':
        return true;
      case 'pass':
        return false;
    }
  }

  hover(target: SongSelectHover): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(this.withState(current, setHover(current.state, target)));
  }

  unhover(target: SongSelectHover): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(this.withState(current, clearHover(current.state, target)));
  }

  hoverFilterTab(filter: SongFilter): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(
      this.withState(
        current,
        setHover(current.state, {
          kind: 'filter',
          filter,
        }),
      ),
    );
  }

  unhoverFilterTab(filter: SongFilter): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(
      this.withState(
        current,
        clearHover(current.state, {
          kind: 'filter',
          filter,
        }),
      ),
    );
  }

  hoverDifficultyTab(difficulty: Difficulty): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(
      this.withState(
        current,
        setHover(current.state, {
          kind: 'difficulty',
          difficulty,
        }),
      ),
    );
  }

  unhoverDifficultyTab(difficulty: Difficulty): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(
      this.withState(
        current,
        clearHover(current.state, {
          kind: 'difficulty',
          difficulty,
        }),
      ),
    );
  }

  pointerOver(button: SongSelectButton): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(this.withState(current, hoverSongSelectButton(current.state, button)));
  }

  pointerOut(button: SongSelectButton): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(this.withState(current, unhoverSongSelectButton(current.state, button)));
  }

  pointerDown(button: SongSelectButton): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.apply(this.withState(current, pressSongSelectButton(current.state, button)));
  }

  pointerUp(button: SongSelectButton): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const released = this.withState(current, releaseSongSelectButton(current.state, button));
    // 눌린 그 버튼이었을 때만 눌림이 풀려 state 가 바뀐다.
    if (released.state === current.state) {
      return;
    }
    const { feed, state } = released;
    switch (button) {
      case 'settings':
        this.apply(released);
        this.screen.playSound('click');
        this.screen.openSettings(getSongSelectRestore(state, feed));
        return;
      case 'back':
        this.apply(released);
        this.screen.playSound('close');
        this.screen.backToMain();
        return;
      case 'ranking': {
        this.apply(released);
        const chart = getPlayableSelection(state);
        if (chart !== null) {
          this.screen.playSound('click');
          this.screen.openRanking(chart, getSongSelectRestore(state, feed));
          return;
        }
        if (isFeedRetryInput(state, feed.status)) {
          this.requestMoreFromUser();
        }
        return;
      }
      case 'retry':
        this.apply(released);
        this.screen.playSound('click');
        this.requestMoreFromUser();
        return;
      case 'recordsRetry':
        this.apply(this.withState(released, retryRecords(state)));
        this.screen.playSound('click');
        this.requestRecords();
        return;
      case 'controlsEntry':
        this.apply(this.withState(released, withControlsOpen(state, true)));
        this.screen.playSound('click');
        return;
      case 'controlsClose':
      case 'controlsBackdrop':
        this.apply(this.withState(released, withControlsOpen(state, false)));
        this.screen.playSound('close');
        return;
      case 'controlsHelp':
        this.apply(this.withState(released, clickControlsHelp(state)));
        this.screen.playSound('click');
        return;
      case 'levelReset': {
        const reset = this.withState(released, resetLevelSlider(state));
        if (reset.state === state) {
          this.apply(released);
          return;
        }
        const switched = this.switchToLevelRangeFeed(reset);
        this.apply(switched ?? reset);
        this.screen.playSound('click');
        if (switched !== null) {
          this.requestMoreFromUser();
        }
        return;
      }
      case 'accountProfile':
        this.apply(released);
        this.screen.playSound('click');
        this.screen.openProfile(getSongSelectRestore(state, feed));
        return;
      case 'accountSignIn':
        this.apply(released);
        this.signIn();
        return;
      case 'signInFailureClose':
        this.apply(this.withState(released, closeSignInFailure(state)));
        this.screen.playSound('close');
        return;
      case 'maintenancePlay': {
        const closed = this.withState(released, closeMaintenanceConfirm(state));
        this.apply(closed);
        this.startPlay(closed);
        return;
      }
      case 'maintenanceCancel':
        this.apply(this.withState(released, closeMaintenanceConfirm(state)));
        this.screen.playSound('close');
        return;
    }
  }

  /** popup 이 사용자 입력에 이어지도록 signIn 호출 앞에 await 를 두지 않는다. */
  private signIn(): void {
    this.screen.playSound('click');
    const token = {};
    this.signInToken = token;
    void this.ports.signIn().then(
      (user) => {
        const { current } = this;
        if (user === null || current.kind === 'closed') {
          return;
        }
        this.screen.renderAccount();
        this.apply(this.withState(current, completeSongSelectSignIn(current.state)));
        this.requestTopRanks();
        this.requestRecords();
      },
      (error: unknown) => {
        console.error('Failed to sign in with Google', error);
        const { current } = this;
        if (current.kind === 'closed' || token !== this.signInToken) {
          return;
        }
        this.apply(this.withState(current, failAccountSignIn(current.state, error)));
      },
    );
  }

  captureKey(event: Pick<KeyboardEvent, 'code' | 'repeat'>): boolean {
    const { current } = this;
    if (current.kind === 'closed') {
      return false;
    }
    switch (readMaintenanceConfirmKey(current.state, event)) {
      case 'play': {
        const closed = this.withState(current, closeMaintenanceConfirm(current.state));
        this.apply(closed);
        this.startPlay(closed);
        return true;
      }
      case 'cancel':
        this.apply(this.withState(current, closeMaintenanceConfirm(current.state)));
        this.screen.playSound('close');
        return true;
      case 'block':
        return true;
      case 'pass':
        break;
    }
    switch (readSignInFailureKey(current.state.signInFailure, event)) {
      case 'close':
        this.apply(this.withState(current, closeSignInFailure(current.state)));
        this.screen.playSound('close');
        return true;
      case 'block':
        return true;
      case 'pass':
        return false;
    }
  }

  cycleFilter(direction: ListDirection): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const filter = cycleItem(SONG_FILTERS, current.state.filter, direction);
    if (filter === current.state.filter) {
      return;
    }
    this.screen.playSound('click');
    this.apply(
      this.switchFeed(current, getSongSelectQuery(current.state, filter), (state, songs) =>
        withFilter(state, filter, songs),
      ),
    );
    this.requestMoreFromUser();
  }

  play(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const { feed, state } = current;
    const chart = getPlayableSelection(state);
    if (chart !== null) {
      const maintenance = findPlayMaintenance(state, chart, this.mode, this.ports.clock());
      if (maintenance !== undefined) {
        this.screen.playSound('click');
        this.apply(this.withState(current, openMaintenanceConfirm(state, maintenance)));
        return;
      }
      this.startPlay(current);
      return;
    }
    if (isFeedRetryInput(state, feed.status)) {
      this.requestMoreFromUser();
    }
  }

  openRanking(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const { feed, state } = current;
    const chart = getPlayableSelection(state);
    if (chart !== null) {
      this.screen.playSound('click');
      this.screen.openRanking(chart, getSongSelectRestore(state, feed));
      return;
    }
    if (isFeedRetryInput(state, feed.status)) {
      this.requestMoreFromUser();
    }
  }

  openSettings(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const { feed, state } = current;
    this.screen.playSound('click');
    this.screen.openSettings(getSongSelectRestore(state, feed));
  }

  back(): void {
    this.screen.playSound('close');
    this.screen.backToMain();
  }

  tick(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const { hold, levelCommitAtMs } = this;
    if (hold !== null) {
      if (isSongSelectWheelBlocked(current.state)) {
        this.finishHold();
        this.requestMoreFromUser();
        return;
      }
      const repeated = repeatSongListHold(current.state, hold, this.ports.preview.now());
      this.hold = repeated.hold;
      if (repeated.state !== current.state) {
        this.apply(this.withState(current, repeated.state));
        if (repeated.isFocusSoundDue) {
          this.screen.playSound('menuFocus');
        }
        return;
      }
    }
    if (levelCommitAtMs !== null && this.ports.preview.now() >= levelCommitAtMs) {
      this.levelCommitAtMs = null;
      const switched = this.switchToLevelRangeFeed(current);
      if (switched !== null) {
        this.apply(switched);
        this.requestMoreFromUser();
      }
    }
    const { previewState } = this;
    switch (previewState.kind) {
      case 'waiting':
        if (
          this.hold === null &&
          hasElapsed(previewState.focusedAtMs, this.ports.preview.now(), PREVIEW_DELAY_MS)
        ) {
          this.requestPreview(previewState.song);
        }
        return;
      case 'playing':
        previewState.loop.tick();
        return;
      default:
        return;
    }
  }

  close(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    this.rankingsRequest = null;
    current.unsubscribe();
    if ('player' in this.previewPlayerState) {
      this.previewPlayerState.player.destroy();
    }
    this.previewPlayerState = { kind: 'none' };
    this.previewState = { kind: 'none' };
    this.current = { kind: 'closed' };
  }

  private finishHold(): boolean {
    const { hold } = this;
    if (hold === null) {
      return false;
    }
    this.hold = null;
    const { previewState } = this;
    if (hold.repeatRows > 0 && previewState.kind === 'waiting') {
      this.previewState = {
        ...previewState,
        focusedAtMs: this.ports.preview.now(),
      };
    }
    return true;
  }

  // TOP 표시는 선택 리소스라 실패해도 표시 없이 계속한다.
  private startPlay({ feed, state }: ControllerState): void {
    const chart = getPlayableSelection(state);
    if (chart === null) {
      return;
    }
    this.screen.playSound('click');
    this.screen.play(chart, getSongSelectRestore(state, feed));
  }

  private requestTopRanks(): void {
    const request = {};
    this.rankingsRequest = request;
    void this.ports.rankings.loadMyTopRanks().then(
      (ranked) => {
        const { current } = this;
        if (this.rankingsRequest === request && current.kind === 'open') {
          this.apply(this.withState(current, withTopRanks(current.state, ranked)));
        }
      },
      (error: unknown) => {
        if (this.rankingsRequest === request) {
          console.warn('Failed to load my top ranks', error);
        }
      },
    );
  }

  private requestRecords(): void {
    const request = {};
    this.recordsRequest = request;
    void this.ports.rankings.loadMyRecords().then(
      (items) => {
        const { current } = this;
        if (this.recordsRequest === request && current.kind === 'open') {
          this.apply(this.withState(current, withMyRecords(current.state, items)));
        }
      },
      (error: unknown) => {
        const { current } = this;
        if (this.recordsRequest === request && current.kind === 'open') {
          console.warn('Failed to load my records', error);
          this.apply(this.withState(current, failRecords(current.state)));
        }
      },
    );
  }

  private switchToLevelRangeFeed(current: ControllerState): ControllerState | null {
    const query = getSongSelectQuery(current.state, current.state.filter);
    if (isSameSongQuery(query, current.feed.query)) {
      return null;
    }
    return this.switchFeed(current, query, (state, songs) =>
      withLevelRange(state, getSliderLevelRange(state), songs),
    );
  }

  private switchFeed(
    current: ControllerState,
    query: SongQuery,
    transition: (state: SongSelectState, songs: readonly Song[]) => SongSelectState,
  ): ControllerState {
    this.randomRequest = null;
    this.levelCommitAtMs = null;
    current.unsubscribe();
    const feed = this.ports.feeds.create(query);
    return this.attach(
      feed,
      releaseRetryHover(releaseHover(transition(current.state, feed.songs)), feed.status),
    );
  }

  private attach(feed: SongFeed, state: SongSelectState): ControllerState {
    return {
      kind: 'open',
      feed,
      state,
      notice: getSongSelectNotice(state.songs.length, feed.status),
      isLoadingMore: isLoadingMoreSongs(state.songs.length, feed.status),
      unsubscribe: feed.subscribe(() => this.handleFeedChange()),
    };
  }

  private withState(current: ControllerState, state: SongSelectState): ControllerState {
    return {
      ...current,
      state: releaseHover(state),
    };
  }

  // 닫힌 뒤이거나 바뀐 게 없으면 아무것도 하지 않는다.
  private apply(next: ControllerState): boolean {
    const { current } = this;
    if (current.kind === 'closed' || isShallowEqual(next, current)) {
      return false;
    }
    this.current = next;
    const view: SongSelectView = {
      state: next.state,
      notice: next.notice,
      isLoadingMore: next.isLoadingMore,
    };
    this.screen.render(this.shownView, view);
    this.shownView = view;
    this.focusPreview(next.state);
    return true;
  }

  private handleFeedChange(): void {
    const { current } = this;
    if (current.kind === 'closed') {
      return;
    }
    const { feed, state } = current;
    const next = releaseRetryHover(releaseHover(withSongs(state, feed.songs)), feed.status);
    this.apply({
      ...current,
      state: next,
      notice: getSongSelectNotice(next.songs.length, feed.status),
      isLoadingMore: isLoadingMoreSongs(next.songs.length, feed.status),
    });
    if (isNearLoadedEnd(next)) {
      void feed.requestMore();
    }
  }

  private requestMoreFromUser(): void {
    const { current } = this;
    if (current.kind === 'open' && isNearLoadedEnd(current.state)) {
      void current.feed.requestNext();
    }
  }

  private focusPreview(state: SongSelectState): void {
    const { previewState, previewPlayerState } = this;
    const { current } = state;
    const song = current.kind === 'song' ? current.song : null;
    const previewSongId = previewState.kind === 'none' ? null : previewState.song.id;
    if ((song?.id ?? null) === previewSongId) {
      return;
    }
    if (previewPlayerState.kind === 'ready') {
      previewPlayerState.player.pause();
    }
    this.previewState =
      song === null
        ? { kind: 'none' }
        : {
            kind: 'waiting',
            song,
            focusedAtMs: this.ports.preview.now(),
          };
  }

  private requestPreview(song: Song): void {
    this.previewState = {
      kind: 'requested',
      song,
    };
    const { previewPlayerState } = this;
    switch (previewPlayerState.kind) {
      case 'none':
        void this.createPreviewPlayer(song);
        return;
      case 'ready':
        this.playPreview(previewPlayerState.player, song);
        return;
      default:
        return;
    }
  }

  private playPreview(player: PreviewPlayer, song: Song): void {
    const { now, volume } = this.ports.preview;
    this.previewState = {
      kind: 'playing',
      song,
      loop: new PreviewLoop(player, now, {
        videoId: song.youtubeVideoId,
        startMs: song.previewStartMs ?? song.gameStartMs,
        volume,
      }),
    };
  }

  private async createPreviewPlayer(song: Song): Promise<void> {
    const loading: PreviewPlayerState = { kind: 'loadingApi' };
    this.previewPlayerState = loading;
    const { players } = this.ports.preview;
    let player: PreviewPlayer;
    const getLoop = (videoId: string | undefined): PreviewLoop | null => {
      const { previewState } = this;
      return previewState.kind === 'playing' && previewState.song.youtubeVideoId === videoId
        ? previewState.loop
        : null;
    };
    try {
      await players.loadApi();
      if (this.previewPlayerState !== loading) {
        return;
      }
      player = players.create(song.youtubeVideoId, {
        onReady: () => {
          const { previewPlayerState, previewState } = this;
          if (previewPlayerState.kind !== 'created' || previewPlayerState.player !== player) {
            return;
          }
          this.previewPlayerState = {
            kind: 'ready',
            player,
          };
          if (previewState.kind === 'requested') {
            this.playPreview(player, previewState.song);
          }
        },
        onStateChange: (state, videoId) => getLoop(videoId)?.handleStateChange(state),
        onPositionReport: (_positionSec, videoId) => getLoop(videoId)?.handlePositionReport(),
        onError: (kind, code, videoId) => {
          const { previewPlayerState, previewState } = this;
          if (!('player' in previewPlayerState) || previewPlayerState.player !== player) {
            return;
          }
          const cause = {
            kind,
            code,
          };
          if (previewPlayerState.kind === 'created') {
            player.destroy();
            this.previewPlayerState = { kind: 'none' };
            if (previewState.kind === 'requested') {
              this.failPreview(previewState.song, cause);
            }
            return;
          }
          if (
            (previewState.kind === 'requested' || previewState.kind === 'playing') &&
            previewState.song.youtubeVideoId === videoId
          ) {
            this.failPreview(previewState.song, cause);
          }
        },
      });
    } catch (error) {
      if (this.previewPlayerState !== loading) {
        return;
      }
      this.previewPlayerState = { kind: 'none' };
      const { previewState } = this;
      if (previewState.kind === 'requested') {
        this.failPreview(previewState.song, error);
      }
      return;
    }
    this.previewPlayerState = {
      kind: 'created',
      player,
    };
  }

  private failPreview(song: Song, cause: unknown): void {
    console.warn('Song preview failed', song.id, cause);
    this.previewState = {
      kind: 'failed',
      song,
    };
  }
}
