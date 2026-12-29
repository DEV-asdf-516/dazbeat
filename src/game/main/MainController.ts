import type { FeedbackKind } from '../../data/feedback.js';
import type { MaintenanceWindow } from '../../maintenance.js';
import type { Notice, NoticeCursor, NoticePage } from '../../data/notices.js';
import {
  cancelSignIn,
  completeRefresh,
  completeSignIn,
  createAccountState,
  failSignIn,
  startSignIn,
} from '../app/accountState.js';
import type { AccountAuth, AccountState } from '../app/accountState.js';
import {
  clickControlsHelp,
  isControlsPanelOpen,
  readControlsKey,
  withControlsOpen,
} from '../app/controlsGuide.js';
import { createAccelerationNotice } from './state/accelerationNotice.js';
import type { BrowserIdentity } from './state/accelerationNotice.js';
import {
  FEEDBACK_KIND_OF_BUTTON,
  cancelFeedbackPanel,
  changeMainFeedbackBody,
  closeAccelerationNotice,
  closeMainSignInFailure,
  closeNoticeBoard,
  completeMainFeedbackSend,
  createMainState,
  failMainFeedbackSend,
  expireNoticeLinkCopy,
  getNoticeIds,
  getNoticeLinkText,
  hoverMainButton,
  isCurrentAccountAttempt,
  markNoticeLinkCopied,
  moveMainFocus,
  openFeedbackPanel,
  openNoticeBoard,
  pickMainFeedbackKind,
  pressMainButton,
  readMainConfirm,
  readMainPopupKey,
  receiveMaintenanceWindow,
  receiveNotices,
  releaseMainButton,
  scrollNoticeBoard,
  getStartedNoticeRequest,
  getAppendedNotices,
  receiveMoreNotices,
  failNoticeRequest,
  startMainFeedbackSend,
  unhoverMainButton,
  withAccount,
} from './state/mainMenu.js';
import type { MainButton, MainFocus, MainKeyEvent, MainState } from './state/mainMenu.js';
import {
  NOTICE_LINK_COPIED_MS,
  NOTICE_SCROLL_STEP_PX,
  hasUnseenNotice,
  isNoticeLinkButton,
} from './state/noticeBoard.js';
import type { NoticeLayout, NoticeLinkCopy, NoticeRequest } from './state/noticeBoard.js';
import type { SoundEffect } from '../ui/state/soundEffect.js';
import { DIRECTION_STEPS } from '../../range.js';
import type { ListDirection } from '../../range.js';

export interface MainScreen {
  render(previous: MainState | null, next: MainState): void;
  playSound(sound: SoundEffect): void;
  activate(item: Exclude<MainFocus, 'notice' | 'feedback'>): void;
  isLeaving(): boolean;
  /** 공지 창 안에 글을 배치하고 내용 높이를 돌려준다. */
  layoutNotices(items: readonly Notice[]): NoticeLayout;
}

export interface AccelerationNoticePorts {
  /** 부팅에서 소프트웨어 렌더링이 감지됐으면 처음 부를 때만 true 다. */
  takeBootSoftwareRendering(): boolean;
  isDismissed(): boolean;
  dismiss(): void;
  readonly browser: BrowserIdentity;
}

export interface NoticePorts {
  /** 부팅 때 시작한 불러오기. 실패는 빈 목록으로 끝나 거절하지 않는다. */
  readonly published: Promise<NoticePage>;
  loadMore(after: NoticeCursor): Promise<NoticePage>;
  /** 이번 부팅에 아직 자동으로 열지 않았으면 처음 부를 때만 true 다. */
  takeAutoOpen(): boolean;
  loadDismissedIds(): ReadonlySet<string>;
  dismiss(ids: readonly string[]): void;
  copyText(text: string): Promise<void>;
  wait(delayMs: number): Promise<void>;
  loadMaintenanceWindow(): Promise<MaintenanceWindow | null>;
}

export interface FeedbackPorts {
  send(kind: FeedbackKind, body: string): Promise<void>;
}

// 닫힌 뒤에는 입력과 늦은 로그인·갱신 결과를 받지 않는다.
type ControllerState = MainState | { readonly kind: 'closed' };

export class MainController {
  private state: ControllerState;

  constructor(
    private readonly auth: AccountAuth,
    private readonly screen: MainScreen,
    private readonly accelerationNotice: AccelerationNoticePorts,
    private readonly notices: NoticePorts,
    private readonly feedback: FeedbackPorts,
  ) {
    const account = createAccountState(this.auth.getCurrentUser());
    const notice = createAccelerationNotice({
      isSoftwareRendering: accelerationNotice.takeBootSoftwareRendering(),
      isDismissed: accelerationNotice.isDismissed(),
      browser: accelerationNotice.browser,
    });
    this.state = createMainState(account, notice);
  }

  // 씬의 render 가 생성자 뒤에 만드는 위젯을 그리므로 생성자가 아니라 생성 뒤에 시작한다.
  start(): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.screen.render(null, state);
    if (state.account.kind === 'signedIn') {
      this.refresh(state.account);
    }
    void this.notices.published.then((page) => {
      const current = this.state;
      if (current.kind === 'closed' || page.notices.length === 0) {
        return;
      }
      const layout = this.screen.layoutNotices(page.notices);
      // 열 수 없을 때 차례를 쓰지 않도록 takeAutoOpen 을 맨 뒤에 부른다.
      const isAutoOpenDue =
        !this.screen.isLeaving() &&
        hasUnseenNotice(page.notices, this.notices.loadDismissedIds()) &&
        this.notices.takeAutoOpen();
      this.apply(receiveNotices(current, page, layout, isAutoOpenDue));
    });
    void this.notices.loadMaintenanceWindow().then((maintenance) => {
      const current = this.state;
      if (current.kind === 'closed') {
        return;
      }
      this.apply(receiveMaintenanceWindow(current, maintenance));
    });
  }

  moveFocus(direction: ListDirection): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    const next = moveMainFocus(state, direction);
    if (next === state) {
      return;
    }
    this.apply(next);
    this.screen.playSound('menuFocus');
  }

  pointerOver(button: MainButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(hoverMainButton(state, button));
  }

  pointerOut(button: MainButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(unhoverMainButton(state, button));
  }

  pointerDown(button: MainButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(pressMainButton(state, button));
  }

  /** popup 이 사용자 입력에 이어지도록 계정 버튼의 signIn 호출 앞에 await 를 두지 않는다. */
  pointerUp(button: MainButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    const released = releaseMainButton(state, button);
    // 눌린 그 버튼이었을 때만 눌림이 풀려 state 가 바뀐다.
    if (released === state) {
      return;
    }
    switch (button) {
      case 'controlsEntry':
        this.apply(withControlsOpen(released, true));
        this.screen.playSound('click');
        return;
      case 'controlsClose':
      case 'controlsBackdrop':
        this.apply(withControlsOpen(released, false));
        this.screen.playSound('close');
        return;
      case 'controlsHelp':
        this.apply(clickControlsHelp(released));
        this.screen.playSound('click');
        return;
      case 'accelerationNoticeAccept':
        this.apply(closeAccelerationNotice(released));
        this.screen.playSound('close');
        return;
      case 'accelerationNoticeDismiss':
        // 저장에 실패해도 이번 부팅의 안내는 닫는다. 다음 부팅은 실제로 저장된 값을 따른다.
        try {
          this.accelerationNotice.dismiss();
        } catch (error) {
          console.error('Failed to save acceleration notice dismissal', error);
        }
        this.apply(closeAccelerationNotice(released));
        this.screen.playSound('close');
        return;
      case 'signInFailureClose':
        this.apply(closeMainSignInFailure(released));
        this.screen.playSound('close');
        return;
      case 'notice':
        this.apply(openNoticeBoard(released));
        this.screen.playSound('click');
        return;
      case 'noticeBoardClose':
      case 'noticeBoardCloseIcon':
        this.apply(closeNoticeBoard(released));
        this.screen.playSound('close');
        return;
      case 'noticeBoardDismiss':
        // 저장에 실패해도 창은 닫는다. 다음 부팅은 실제로 저장된 기록을 따른다.
        try {
          this.notices.dismiss(getNoticeIds(released));
        } catch (error) {
          console.error('Failed to save notice dismissal', error);
        }
        this.apply(closeNoticeBoard(released));
        this.screen.playSound('close');
        return;
      case 'feedback':
        this.apply(openFeedbackPanel(released));
        this.screen.playSound('click');
        return;
      case 'feedbackKind:bug':
      case 'feedbackKind:improvement':
      case 'feedbackKind:other':
        this.apply(pickMainFeedbackKind(released, FEEDBACK_KIND_OF_BUTTON[button]));
        this.screen.playSound('click');
        return;
      case 'feedbackCancel':
      case 'feedbackBackdrop': {
        const cancelled = cancelFeedbackPanel(released);
        this.apply(cancelled);
        if (cancelled !== released) {
          this.screen.playSound('close');
        }
        return;
      }
      case 'feedbackSend': {
        const started = startMainFeedbackSend(released);
        if (started.sending === null) {
          this.apply(released);
          return;
        }
        this.apply(started.state);
        this.screen.playSound('click');
        void this.feedback.send(started.sending.kind, started.sending.body).then(
          () => {
            const current = this.state;
            if (current.kind === 'open') {
              this.apply(completeMainFeedbackSend(current));
            }
          },
          (error: unknown) => {
            const current = this.state;
            if (current.kind === 'open') {
              console.warn('Failed to send feedback', error);
              this.apply(failMainFeedbackSend(current));
            }
          },
        );
        return;
      }
      case 'account':
        this.screen.playSound('click');
        // 씬 전환 중에는 계정 로그인·로그아웃도 시작하지 않는다.
        if (this.screen.isLeaving()) {
          this.apply(released);
          return;
        }
        switch (released.account.kind) {
          case 'guest': {
            const attempt = startSignIn();
            const signInResult = this.auth.signIn();
            this.apply(withAccount(released, attempt));
            void signInResult.then(
              (user) => {
                const current = this.state;
                if (current.kind === 'closed') {
                  return;
                }
                this.apply(
                  withAccount(
                    current,
                    user === null
                      ? cancelSignIn(current.account, attempt)
                      : completeSignIn(current.account, attempt, user),
                  ),
                );
              },
              (error: unknown) => {
                console.error('Failed to sign in with Google', error);
                const current = this.state;
                if (current.kind === 'closed') {
                  return;
                }
                this.apply(withAccount(current, failSignIn(current.account, attempt, error)));
              },
            );
            return;
          }
          case 'signingIn':
            this.auth.cancelSignIn();
            this.apply(withAccount(released, createAccountState(null)));
            return;
          case 'signedIn':
            this.apply(released);
            return;
        }
        return;
      default: {
        this.apply(released);
        this.screen.playSound('click');
        if (!isNoticeLinkButton(button)) {
          this.screen.activate(button);
          return;
        }
        const text = getNoticeLinkText(released, button);
        const copy: NoticeLinkCopy = { link: button };
        this.notices.copyText(text).then(
          () => {
            const copied = this.state;
            if (copied.kind === 'closed') {
              return;
            }
            this.apply(markNoticeLinkCopied(copied, copy));
            void this.notices.wait(NOTICE_LINK_COPIED_MS).then(() => {
              const current = this.state;
              if (current.kind === 'open') {
                this.apply(expireNoticeLinkCopy(current, copy));
              }
            });
          },
          (error: unknown) => {
            console.warn('Failed to copy notice link', error);
          },
        );
        return;
      }
    }
  }

  handleControlsKey(event: Pick<KeyboardEvent, 'code' | 'repeat'>): boolean {
    const { state } = this;
    if (state.kind === 'closed') {
      return false;
    }
    switch (readControlsKey(isControlsPanelOpen(state), event)) {
      case 'open':
        this.apply(withControlsOpen(state, true));
        this.screen.playSound('click');
        return true;
      case 'close':
        this.apply(withControlsOpen(state, false));
        this.screen.playSound('close');
        return true;
      case 'block':
        return true;
      case 'pass':
        return false;
    }
  }

  captureKey(event: MainKeyEvent): boolean {
    const { state } = this;
    if (state.kind === 'closed') {
      return false;
    }
    const key = readMainPopupKey(state, event);
    switch (key.kind) {
      case 'closeSignInFailure':
        this.apply(closeMainSignInFailure(state));
        this.screen.playSound('close');
        return true;
      case 'closeNoticeBoard':
        this.apply(closeNoticeBoard(state));
        this.screen.playSound('close');
        return true;
      case 'scrollNoticeBoard':
        this.apply(
          scrollNoticeBoard(state, DIRECTION_STEPS[key.direction] * NOTICE_SCROLL_STEP_PX),
        );
        return true;
      case 'closeAccelerationNotice':
        this.apply(closeAccelerationNotice(state));
        this.screen.playSound('close');
        return true;
      case 'cancelFeedbackPanel':
        this.apply(cancelFeedbackPanel(state));
        this.screen.playSound('close');
        return true;
      case 'block':
        return true;
      case 'pass':
        return false;
    }
  }

  scrollNoticeBoard(deltaYPx: number): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(scrollNoticeBoard(state, deltaYPx));
  }

  confirm(): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    const confirmed = readMainConfirm(state);
    switch (confirmed.kind) {
      case 'openNoticeBoard':
      case 'openFeedbackPanel':
        this.apply(confirmed.state);
        this.screen.playSound('click');
        return;
      case 'activate':
        this.screen.playSound('click');
        this.screen.activate(confirmed.item);
        return;
    }
  }

  changeFeedbackBody(text: string): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(changeMainFeedbackBody(state, text));
  }

  close(): void {
    if (this.state.kind === 'open' && this.state.account.kind === 'signingIn') {
      this.auth.cancelSignIn();
    }
    this.state = { kind: 'closed' };
  }

  // 갱신 실패는 서버가 세션을 거절한 것이 아니므로 저장된 로그인 상태를 그대로 둔다.
  private refresh(attempt: AccountState): void {
    void this.auth.refresh().then(
      (user) => {
        const current = this.state;
        if (current.kind === 'closed') {
          return;
        }
        this.apply(withAccount(current, completeRefresh(current.account, attempt, user)));
      },
      (error: unknown) => {
        const current = this.state;
        if (current.kind === 'open' && isCurrentAccountAttempt(current, attempt)) {
          console.warn('Failed to refresh signed-in user', error);
        }
      },
    );
  }

  private apply(next: MainState): void {
    const previous = this.state;
    if (previous.kind === 'closed' || next === previous) {
      return;
    }
    this.state = next;
    this.screen.render(previous, next);
    const request = getStartedNoticeRequest(previous, next);
    if (request !== null) {
      this.loadMoreNotices(request);
    }
  }

  private loadMoreNotices(request: NoticeRequest): void {
    void this.notices.loadMore(request.after).then(
      (page) => {
        const current = this.state;
        if (current.kind === 'closed') {
          return;
        }
        const items = getAppendedNotices(request, page);
        this.apply(receiveMoreNotices(current, items, this.screen.layoutNotices(items), page.next));
      },
      (error: unknown) => {
        console.warn('Failed to load more notices', error);
        const current = this.state;
        if (current.kind === 'open') {
          this.apply(failNoticeRequest(current, request));
        }
      },
    );
  }
}
