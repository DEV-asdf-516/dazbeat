import type { NamedAchievementDefinition } from '../../../data/achievements.js';
import type { RankingSubmission } from '../../../data/playSession.js';
import type { PlayReview } from '../../../data/ranking.js';
import { findChart, getAvailableDifficulties, stepChart } from '../../../data/songs.js';
import type { ChartRef } from '../../../data/songs.js';
import type { Difficulty } from '../../../rhythm/types.js';
import { filterChangedRegions } from '../../../changedRegions.js';
import type { StateReader } from '../../../changedRegions.js';
import { cycleItem } from '../../../range.js';
import type { ListDirection } from '../../../range.js';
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
  readControlsKey,
  withControlsOpen,
} from '../../app/controlsGuide.js';
import {
  completeAccountSignIn,
  getAccountPanelPointerKey,
} from '../../ui/state/accountIdentity.js';
import type { AccountPanelButton, SignInFailureButton } from '../../ui/state/accountIdentity.js';
import type { SignInFailure } from '../../app/accountState.js';
import type { ControlsButton, ControlsKeyAction, ControlsPanel } from '../../app/controlsGuide.js';
import { getDifficultyAppearance } from '../../ui/state/difficultyAppearance.js';
import { getTopRankTier } from '../../ui/state/topRank.js';
import { getPlayOriginRequest } from '../../app/sceneRoutes.js';
import type {
  PlayOrigin,
  ResultRanking,
  ResultReport,
  SceneRequest,
} from '../../app/sceneRoutes.js';
import type { TabAppearance } from '../../ui/state/tabAppearance.js';

export type ResultMenuItem = 'retry' | 'songSelect';

export type ResultButton =
  | ResultMenuItem
  | ControlsButton
  | AccountPanelButton
  | 'noticeClose'
  | GuestNoticeButton
  | SignInFailureButton;

export type GuestNoticeButton = 'guestNoticeLater' | 'guestNoticeSignIn';

export type RankingNotice = 'issueFailed' | 'rejected' | 'unknown';

export type RecordStatus = 'checking' | 'none';

export type GuestPlay = 'claimable' | 'unclaimable' | 'transferring' | 'none';

export type ResultHover =
  | { readonly kind: 'difficulty'; readonly difficulty: Difficulty }
  | { readonly kind: 'toast'; readonly toastId: number }
  | { readonly kind: 'toastClose'; readonly toastId: number }
  | ButtonHover<ResultButton>;

export type ToastContent =
  | { readonly kind: 'achievement'; readonly achievement: NamedAchievementDefinition }
  | { readonly kind: 'ranking'; readonly rank: number }
  | { readonly kind: 'rankingPending' };

export interface ShownToast {
  readonly id: number;
  readonly content: ToastContent;
  readonly slot: number;
  readonly phase: 'shown' | 'leaving';
}

export interface ToastQueue {
  readonly shown: readonly ShownToast[];
  readonly waiting: readonly ToastContent[];
  readonly nextId: number;
}

export interface ResultState {
  readonly retryChart: ChartRef;
  readonly hover: ResultHover | null;
  readonly focus: ResultMenuItem;
  readonly toasts: ToastQueue;
  readonly controls: ControlsPanel;
  readonly rankingNotice: RankingNotice | null;
  readonly isGuestNoticeOpen: boolean;
  readonly recordStatus: RecordStatus;
  readonly guestPlay: GuestPlay;
  readonly isRetryChartFixed: boolean;
  /** 순위 알림·게스트 안내와 따로 두고, 함께 열리면 실패 팝업이 위다. */
  readonly signInFailure: SignInFailure | 'none';
}

const MENU_ITEMS: readonly ResultMenuItem[] = ['retry', 'songSelect'];
const MAX_VISIBLE_TOASTS = 3;

export function createResultState(
  retryChart: ChartRef,
  ranking: ResultRanking,
  isGuestNoticeShown: boolean,
  report: ResultReport = { kind: 'graded' },
): ResultState {
  return {
    retryChart,
    hover: null,
    focus: 'retry',
    controls: 'closed',
    rankingNotice: ranking.kind === 'issueFailed' ? 'issueFailed' : null,
    // 게스트 기록이 이 브라우저에 처음 저장된 판에서 한 번만 로그인을 권한다.
    isGuestNoticeOpen:
      (ranking.kind === 'local' || ranking.kind === 'guest') && !isGuestNoticeShown,
    recordStatus: getInitialRecordStatus(ranking),
    guestPlay: getInitialGuestPlay(ranking),
    isRetryChartFixed: report.kind === 'section',
    signInFailure: 'none',
    toasts: {
      shown: [],
      waiting: [],
      nextId: 0,
    },
  };
}

function getInitialGuestPlay(ranking: ResultRanking): GuestPlay {
  switch (ranking.kind) {
    case 'guest':
      return 'claimable';
    case 'local':
      return 'unclaimable';
    case 'none':
    case 'issueFailed':
    case 'submitted':
      return 'none';
  }
}

function getInitialRecordStatus(ranking: ResultRanking): RecordStatus {
  switch (ranking.kind) {
    case 'submitted':
      return 'checking';
    case 'guest':
    case 'local':
    case 'none':
    case 'issueFailed':
      return 'none';
  }
}

// 이미 보여 준 알림과 토스트는 다시 띄우지 않으므로 응답을 받은 제출은 none 으로 넘긴다.
export function getProfileReturnRanking(state: ResultState, ranking: ResultRanking): ResultRanking {
  switch (ranking.kind) {
    case 'local':
      return ranking;
    case 'submitted':
      return state.recordStatus === 'checking' ? ranking : { kind: 'none' };
    case 'guest':
    case 'none':
    case 'issueFailed':
      return { kind: 'none' };
  }
}

export function selectRetryDifficulty(state: ResultState, difficulty: Difficulty): ResultState {
  const { retryChart } = state;
  if (difficulty === retryChart.difficulty) {
    return state;
  }
  // 채보가 없는 난이도 탭은 비활성이라 눌러도 바뀌지 않는다.
  const chart = findChart(retryChart.song, retryChart.laneCount, difficulty);
  return chart === undefined
    ? state
    : {
        ...state,
        retryChart: chart,
      };
}

export function stepRetryChart(state: ResultState, direction: ListDirection): ResultState {
  if (state.isRetryChartFixed) {
    return state;
  }
  const retryChart = stepChart(state.retryChart, direction);
  return retryChart === state.retryChart
    ? state
    : {
        ...state,
        retryChart,
      };
}

export function hoverDifficulty(state: ResultState, difficulty: Difficulty): ResultState {
  return getHoveredDifficulty(state) === difficulty
    ? state
    : {
        ...state,
        hover: {
          kind: 'difficulty',
          difficulty,
        },
      };
}

export function unhoverDifficulty(state: ResultState, difficulty: Difficulty): ResultState {
  return getHoveredDifficulty(state) === difficulty
    ? {
        ...state,
        hover: null,
      }
    : state;
}

export function hoverToastClose(state: ResultState, toastId: number): ResultState {
  return getHoveredToastId(state) === toastId
    ? state
    : {
        ...state,
        hover: {
          kind: 'toastClose',
          toastId,
        },
      };
}

export function unhoverToastClose(state: ResultState, toastId: number): ResultState {
  return getHoveredToastId(state) === toastId
    ? {
        ...state,
        hover: null,
      }
    : state;
}

export function getHoveredToastId(state: ResultState): number | null {
  return state.hover?.kind === 'toastClose' ? state.hover.toastId : null;
}

export function hoverToast(state: ResultState, toastId: number): ResultState {
  return state.hover?.kind === 'toast' && state.hover.toastId === toastId
    ? state
    : {
        ...state,
        hover: {
          kind: 'toast',
          toastId,
        },
      };
}

export function unhoverToast(state: ResultState, toastId: number): ResultState {
  return state.hover?.kind === 'toast' && state.hover.toastId === toastId
    ? {
        ...state,
        hover: null,
      }
    : state;
}

export function getHeldToastId(state: ResultState): number | null {
  const { hover } = state;
  return hover?.kind === 'toast' || hover?.kind === 'toastClose' ? hover.toastId : null;
}

export function getRetryTabAppearance(state: ResultState, difficulty: Difficulty): TabAppearance {
  const { retryChart } = state;
  return getDifficultyAppearance(difficulty, {
    selected: retryChart.difficulty,
    hovered: getHoveredDifficulty(state),
    available: getAvailableDifficulties(retryChart.song, retryChart.laneCount),
  });
}

export function moveResultFocus(state: ResultState, direction: ListDirection): ResultState {
  return {
    ...state,
    focus: cycleItem(MENU_ITEMS, state.focus, direction),
  };
}

export function isResultFocused(state: ResultState, item: ResultMenuItem): boolean {
  return state.focus === item;
}

function isNoticeOpen(state: ResultState): boolean {
  return state.rankingNotice !== null || state.isGuestNoticeOpen;
}

// 알림이 떠 있는 동안 뒤 화면의 메뉴·난이도·조작 안내 입력은 받지 않는다.
export function applyMenuInput(
  state: ResultState,
  transition: (state: ResultState) => ResultState,
): ResultState {
  return isNoticeOpen(state) ? state : transition(state);
}

// 알림 중에는 Enter·Esc 가 메뉴 키로 넘어가 알림을 닫아야 하므로 조작 안내 키로 소비하지 않는다.
export function readResultControlsKey(
  state: ResultState,
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): ControlsKeyAction {
  return isNoticeOpen(state) ? 'pass' : readControlsKey(isControlsPanelOpen(state), event);
}

export type ResultMenuOutcome =
  | { readonly kind: 'leave'; readonly item: ResultMenuItem }
  | { readonly kind: 'stay'; readonly state: ResultState };

// 알림이 떠 있으면 나가지 않고 알림만 닫는다.
export function pressResultMenu(state: ResultState, item: ResultMenuItem): ResultMenuOutcome {
  return state.rankingNotice === null
    ? {
        kind: 'leave',
        item,
      }
    : {
        kind: 'stay',
        state: closeRankingNotice(state),
      };
}

// 로그인 권유가 떠 있으면 Enter 는 로그인, Esc 는 나중에로 받는다.
export function readGuestNoticeKey(
  state: ResultState,
  key: 'confirm' | 'back',
): GuestNoticeButton | null {
  if (!state.isGuestNoticeOpen) {
    return null;
  }
  return key === 'confirm' ? 'guestNoticeSignIn' : 'guestNoticeLater';
}

function withHover(state: ResultState, hover: ResultState['hover']): ResultState {
  return hover === state.hover
    ? state
    : {
        ...state,
        hover,
      };
}

export function hoverResultButton(state: ResultState, button: ResultButton): ResultState {
  return withHover(state, hoverButton(state.hover, button));
}

export function unhoverResultButton(state: ResultState, button: ResultButton): ResultState {
  return leaveControlsButton(withHover(state, unhoverButton(state.hover, button)), button);
}

export function pressResultButton(state: ResultState, button: ResultButton): ResultState {
  return withHover(state, pressButton(state.hover, button, true));
}

export function releaseResultButton(state: ResultState, button: ResultButton): ResultState {
  return withHover(state, releaseButton(state.hover, button));
}

export function getMenuButtonView(state: ResultState, item: ResultMenuItem): ButtonView {
  return getButtonView(state.hover, item, true, isResultFocused(state, item));
}

export function getRankingNoticeCloseView(state: ResultState): ButtonView {
  return getButtonView(state.hover, 'noticeClose', true, false);
}

// 로그인 버튼에 포커스를 두어 Enter 가 로그인, Esc 가 나중에로 이어진다.
export function getGuestNoticeButtonView(
  state: ResultState,
  button: GuestNoticeButton,
): ButtonView {
  return getButtonView(state.hover, button, true, button === 'guestNoticeSignIn');
}

export function getResultExitRequest(
  state: ResultState,
  item: ResultMenuItem,
  origin: PlayOrigin,
  played: ChartRef,
): SceneRequest {
  const { retryChart } = state;
  // eslint-disable-next-line dazbeat/two-way-switch -- 결과 메뉴 항목은 늘어난다.
  switch (item) {
    case 'retry':
      return {
        key: 'gameplay',
        data: {
          ...retryChart,
          origin,
        },
      };
    case 'songSelect':
      return getPlayOriginRequest(origin, played, retryChart);
  }
}

export function queueToasts(state: ResultState, contents: readonly ToastContent[]): ResultState {
  return {
    ...state,
    toasts: admitWaiting({
      ...state.toasts,
      waiting: [...state.toasts.waiting, ...contents],
    }),
  };
}

/** 이번 판으로 최고 기록이 바뀌어 TOP 안에 들었을 때만 순위를 알린다. */
function getReviewToast(review: PlayReview): ToastContent | null {
  // eslint-disable-next-line dazbeat/two-way-switch -- 심사 결과는 거절 등으로 늘어난다.
  switch (review.kind) {
    case 'pending':
      return { kind: 'rankingPending' };
    case 'approved': {
      const { ranking } = review;
      return ranking !== null && ranking.isNewBest && getTopRankTier(ranking.rank) !== 'none'
        ? {
            kind: 'ranking',
            rank: ranking.rank,
          }
        : null;
    }
  }
}

export function applyRankingSubmission(
  state: ResultState,
  submission: RankingSubmission,
): ResultState {
  const answered: ResultState = {
    ...state,
    recordStatus: 'none',
  };
  switch (submission.kind) {
    case 'saved': {
      const reviewToast = getReviewToast(submission.play.review);
      const contents: ToastContent[] = [
        ...(reviewToast === null ? [] : [reviewToast]),
        ...submission.play.newAchievements.map((achievement): ToastContent => ({
          kind: 'achievement',
          achievement,
        })),
      ];
      return contents.length === 0 ? answered : queueToasts(answered, contents);
    }
    case 'rejected':
    case 'unknown':
      return {
        ...withControlsOpen(answered, false),
        rankingNotice: submission.kind,
      };
  }
}

export function completeResultSignIn(state: ResultState): ResultState {
  const signedIn = completeAccountSignIn(state);
  switch (state.guestPlay) {
    case 'claimable':
      return {
        ...signedIn,
        guestPlay: 'transferring',
        recordStatus: 'checking',
      };
    case 'unclaimable':
      return {
        ...withControlsOpen(signedIn, false),
        guestPlay: 'none',
        rankingNotice: 'issueFailed',
      };
    case 'transferring':
    case 'none':
      return signedIn;
  }
}

export function closeGuestNotice(state: ResultState): ResultState {
  return {
    ...state,
    isGuestNoticeOpen: false,
    // Phaser 는 숨긴 버튼에 POINTER_OUT 을 보내지 않으므로 닫을 때 그 hover 를 푼다.
    hover: unhoverButton(unhoverButton(state.hover, 'guestNoticeLater'), 'guestNoticeSignIn'),
  };
}

export function closeRankingNotice(state: ResultState): ResultState {
  return {
    ...state,
    rankingNotice: null,
    // Phaser 는 숨긴 버튼에 POINTER_OUT 을 보내지 않으므로 닫을 때 그 hover 를 푼다.
    hover: unhoverButton(state.hover, 'noticeClose'),
  };
}

// 이미 나가는 중이거나 없는 알림이면 같은 참조라, 늦은 시간 만료나 두 번 닫기로 두 번 나가지 않는다.
export function dismissToast(state: ResultState, toastId: number): ResultState {
  const { shown } = state.toasts;
  if (!shown.some((toast) => toast.id === toastId && toast.phase === 'shown')) {
    return state;
  }
  return {
    ...state,
    hover: getHeldToastId(state) === toastId ? null : state.hover,
    toasts: {
      ...state.toasts,
      shown: shown.map((toast) =>
        toast.id === toastId
          ? {
              ...toast,
              phase: 'leaving',
            }
          : toast,
      ),
    },
  };
}

export function removeToast(state: ResultState, toastId: number): ResultState {
  return {
    ...state,
    // 사라진 알림은 POINTER_OUT 을 보내지 못하므로 그 닫기 hover 를 여기서 푼다.
    hover: getHeldToastId(state) === toastId ? null : state.hover,
    toasts: admitWaiting({
      ...state.toasts,
      shown: state.toasts.shown.filter((toast) => toast.id !== toastId),
    }),
  };
}

/** 새 알림이 맨 아래 칸이고 먼저 온 알림일수록 위 칸이다. 들인 것이 없으면 다음 등장 전까지 칸을 지킨다. */
function admitWaiting(queue: ToastQueue): ToastQueue {
  const shown = [...queue.shown];
  const waiting = [...queue.waiting];
  let { nextId } = queue;
  while (shown.length < MAX_VISIBLE_TOASTS) {
    const content = waiting.shift();
    if (content === undefined) {
      break;
    }
    shown.push({
      id: nextId,
      content,
      slot: 0,
      phase: 'shown',
    });
    nextId += 1;
  }
  if (nextId === queue.nextId) {
    return queue;
  }
  return {
    shown: shown.map((toast, index) => ({
      ...toast,
      slot: shown.length - 1 - index,
    })),
    waiting,
    nextId,
  };
}

export interface ToastChanges {
  readonly entered: readonly ShownToast[];
  readonly moved: readonly ShownToast[];
  readonly leaving: readonly number[];
}

export function getToastChanges(previous: ResultState | null, next: ResultState): ToastChanges {
  const before = previous?.toasts.shown ?? [];
  const after = next.toasts.shown;
  const findBefore = (id: number): ShownToast | undefined =>
    before.find((toast) => toast.id === id);
  return {
    entered: after.filter((toast) => findBefore(toast.id) === undefined),
    moved: after.filter((toast) => {
      const old = findBefore(toast.id);
      return old !== undefined && old.slot !== toast.slot;
    }),
    leaving: after
      .filter((toast) => toast.phase === 'leaving' && findBefore(toast.id)?.phase === 'shown')
      .map(({ id }) => id),
  };
}

export type ResultRegion =
  | 'tabs'
  | 'retryButton'
  | 'songSelectButton'
  | 'toasts'
  | 'toastClose'
  | 'controls'
  | 'controlsEntry'
  | 'accountButton'
  | 'controlsClose'
  | 'controlsHelpCard'
  | 'controlsHelpButton'
  | 'rankingNotice'
  | 'rankingNoticeButtons'
  | 'guestNotice'
  | 'guestNoticeButtons'
  | 'recordStatus'
  | 'signInFailure'
  | 'signInFailureButtons'
  | 'menuFocusMotion';

type ResultReader = StateReader<ResultState>;

const readRetryChart: ResultReader = (state) => state.retryChart;
const readHoveredDifficulty: ResultReader = (state) => getHoveredDifficulty(state);
const readHoveredToastId: ResultReader = (state) => getHoveredToastId(state);
const readHeldToastId: ResultReader = (state) => getHeldToastId(state);
const readFocus: ResultReader = (state) => state.focus;
const readShownToasts: ResultReader = (state) => state.toasts.shown;
const readControlsOpen: ResultReader = (state) => isControlsPanelOpen(state);
const readRetryHovered: ResultReader = (state) => isButtonHovered(state.hover, 'retry');
const readRetryPressed: ResultReader = (state) => isButtonPressed(state.hover, 'retry');
const readSongSelectHovered: ResultReader = (state) => isButtonHovered(state.hover, 'songSelect');
const readSongSelectPressed: ResultReader = (state) => isButtonPressed(state.hover, 'songSelect');
const readEntryHovered: ResultReader = (state) => isButtonHovered(state.hover, 'controlsEntry');
const readCloseHovered: ResultReader = (state) => isButtonHovered(state.hover, 'controlsClose');
const readClosePressed: ResultReader = (state) => isButtonPressed(state.hover, 'controlsClose');
const readRankingNotice: ResultReader = (state) => state.rankingNotice;
const readNoticeCloseHovered: ResultReader = (state) => isButtonHovered(state.hover, 'noticeClose');
const readNoticeClosePressed: ResultReader = (state) => isButtonPressed(state.hover, 'noticeClose');

const REGION_SOURCES: Readonly<
  Record<Exclude<ResultRegion, 'menuFocusMotion'>, readonly ResultReader[]>
> = {
  tabs: [readRetryChart, readHoveredDifficulty],
  retryButton: [readRetryHovered, readRetryPressed, readFocus],
  songSelectButton: [readSongSelectHovered, readSongSelectPressed, readFocus],
  toasts: [readShownToasts],
  toastClose: [readHoveredToastId, readHeldToastId, readShownToasts],
  controls: [readControlsOpen],
  controlsEntry: [readEntryHovered],
  accountButton: [(state) => getAccountPanelPointerKey(state.hover)],
  controlsClose: [readCloseHovered, readClosePressed],
  controlsHelpCard: [isControlsHelpShown],
  controlsHelpButton: [(state) => getControlsHelpButtonView(state).appearance],
  // 열림이 바뀔 때만 골라져야 알림 창 페이드가 열고 닫을 때만 돈다.
  rankingNotice: [readRankingNotice],
  rankingNoticeButtons: [readNoticeCloseHovered, readNoticeClosePressed],
  guestNotice: [(state) => state.isGuestNoticeOpen],
  guestNoticeButtons: [
    (state) => getGuestNoticeButtonView(state, 'guestNoticeLater').appearance,
    (state) => getGuestNoticeButtonView(state, 'guestNoticeSignIn').appearance,
  ],
  recordStatus: [(state) => state.recordStatus],
  signInFailure: [(state) => state.signInFailure],
  signInFailureButtons: [
    (state) => isButtonHovered(state.hover, 'signInFailureClose'),
    (state) => isButtonPressed(state.hover, 'signInFailureClose'),
  ],
};

export function getChangedRegions(
  previous: ResultState | null,
  next: ResultState,
): readonly ResultRegion[] {
  const regions = filterChangedRegions(REGION_SOURCES, previous, next);
  const hasFocusMotion = previous?.focus !== next.focus;
  return hasFocusMotion ? [...regions, 'menuFocusMotion'] : regions;
}

function getHoveredDifficulty(state: ResultState): Difficulty | null {
  return state.hover?.kind === 'difficulty' ? state.hover.difficulty : null;
}
