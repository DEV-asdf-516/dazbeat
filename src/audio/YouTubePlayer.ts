import { parseJson } from '../json.js';
import { isFiniteNumber, isRecord, isString } from '../typeGuards.js';

export type YouTubePlayerState =
  'unstarted' | 'ended' | 'playing' | 'paused' | 'buffering' | 'cued';

// https://developers.google.com/youtube/iframe_api_reference#onStateChange
const PLAYER_STATES: ReadonlyMap<number, YouTubePlayerState> = new Map([
  [-1, 'unstarted'],
  [0, 'ended'],
  [1, 'playing'],
  [2, 'paused'],
  [3, 'buffering'],
  [5, 'cued'],
]);

export type YouTubeErrorKind =
  'invalidParameter' | 'html5PlayerError' | 'videoNotFound' | 'embeddingNotAllowed' | 'unknown';

// https://developers.google.com/youtube/iframe_api_reference#onError
const ERROR_KINDS: ReadonlyMap<number, YouTubeErrorKind> = new Map([
  [2, 'invalidParameter'],
  [5, 'html5PlayerError'],
  [100, 'videoNotFound'],
  [101, 'embeddingNotAllowed'],
  [150, 'embeddingNotAllowed'],
]);

const UNKNOWN_ERROR_CODE = -1;

export interface YouTubePlayerHandlers {
  onReady(): void;
  onStateChange(state: YouTubePlayerState, videoId?: string): void;
  onError(kind: YouTubeErrorKind, code: number, videoId?: string): void;
  onPositionReport?(positionSec: number, videoId?: string): void;
  onAutoplayBlocked?(): void;
}

interface YTPlayerEvent {
  readonly data: unknown;
}

interface YTPlayerOptions {
  videoId: string;
  playerVars: Record<string, number>;
  events: {
    onReady(): void;
    onStateChange(event: YTPlayerEvent): void;
    onError(event: YTPlayerEvent): void;
    onAutoplayBlocked(): void;
  };
}

interface YTPlayer {
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  loadVideoById(options: { videoId: string; startSeconds: number }): void;
  getVideoData(): { readonly video_id: string } | undefined;
  playVideo(): void;
  pauseVideo(): void;
  getCurrentTime(): number;
  getVideoLoadedFraction(): number;
  getDuration(): number;
  setVolume(volume: number): void;
  getIframe(): HTMLIFrameElement;
  destroy(): void;
}

declare global {
  interface Window {
    YT?: { Player?: new (element: HTMLElement, options: YTPlayerOptions) => YTPlayer };
    onYouTubeIframeAPIReady?: () => void;
  }
}

const IFRAME_API_URL = 'https://www.youtube.com/iframe_api';
// 스크립트 요청이 응답 없이 멈추면 load·error 가 오지 않아, 기다리지 않고 로드 실패로 끝낸다.
const IFRAME_API_TIMEOUT_MS = 10_000;

let pendingLoad: Promise<void> | null = null;

export function loadYouTubeIframeApi(): Promise<void> {
  if (typeof window.YT?.Player === 'function') {
    return Promise.resolve();
  }
  if (pendingLoad !== null) {
    return pendingLoad;
  }
  pendingLoad = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = (message: string) => {
      clearTimeout(timeoutId);
      pendingLoad = null;
      script.remove();
      reject(new Error(message));
    };
    const timeoutId = setTimeout(
      () => fail('Timed out loading YouTube IFrame API'),
      IFRAME_API_TIMEOUT_MS,
    );
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timeoutId);
      resolve();
    };
    script.src = IFRAME_API_URL;
    script.addEventListener('error', () => fail('Failed to load YouTube IFrame API'));
    document.head.append(script);
  });
  return pendingLoad;
}

export type PlaybackPlayer = Pick<
  YouTubePlayer,
  'requestPlay' | 'pause' | 'resume' | 'setVolume' | 'getBufferedEndSec' | 'destroy'
>;

export interface PlaybackPlayerFactory {
  loadApi(): Promise<void>;
  create(videoId: string, handlers: YouTubePlayerHandlers): PlaybackPlayer;
}

export class YouTubePlayer {
  private readonly placeholder: HTMLDivElement;
  private readonly player: YTPlayer;
  private readonly handlers: YouTubePlayerHandlers;
  private readonly createdVideoId: string;
  private isReady = false;
  private isDestroyed = false;

  constructor(container: HTMLElement, videoId: string, handlers: YouTubePlayerHandlers) {
    const Player = window.YT?.Player;
    if (typeof Player !== 'function') {
      throw new Error('YouTube IFrame API is not loaded');
    }
    this.placeholder = document.createElement('div');
    container.append(this.placeholder);
    this.handlers = handlers;
    this.createdVideoId = videoId;
    this.player = new Player(this.placeholder, {
      videoId,
      playerVars: {
        controls: 0,
        disablekb: 1,
        fs: 0,
        rel: 0,
        iv_load_policy: 3,
        playsinline: 1,
      },
      events: {
        onReady: () => {
          this.isReady = true;
          handlers.onReady();
        },
        onStateChange: (event) => {
          if (!this.isReady) {
            return;
          }
          const state = isFiniteNumber(event.data) ? PLAYER_STATES.get(event.data) : undefined;
          if (state !== undefined) {
            handlers.onStateChange(state, this.getEventVideoId());
          }
        },
        onError: (event) => {
          const code = isFiniteNumber(event.data) ? event.data : UNKNOWN_ERROR_CODE;
          handlers.onError(ERROR_KINDS.get(code) ?? 'unknown', code, this.getEventVideoId());
        },
        onAutoplayBlocked: () => handlers.onAutoplayBlocked?.(),
      },
    });
    window.addEventListener('message', this.handleMessage);
  }

  load(videoId: string, fromSec: number): void {
    this.player.loadVideoById({
      videoId,
      startSeconds: fromSec,
    });
  }

  requestPlay(fromSec: number): void {
    this.player.seekTo(fromSec, true);
    this.player.playVideo();
  }

  resume(): void {
    this.player.playVideo();
  }

  pause(): void {
    this.player.pauseVideo();
  }

  getCurrentTime(): number {
    return this.player.getCurrentTime();
  }

  getBufferedEndSec(): number {
    return this.player.getVideoLoadedFraction() * this.player.getDuration();
  }

  setVolume(volume: number): void {
    this.player.setVolume(Math.round(volume * 100));
  }

  destroy(): void {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    window.removeEventListener('message', this.handleMessage);
    this.player.destroy();
    this.placeholder.remove();
  }

  private readonly handleMessage = (event: MessageEvent): void => {
    if (event.source !== this.player.getIframe().contentWindow) {
      return;
    }
    const data: unknown = event.data;
    if (!isString(data)) {
      return;
    }
    const message = parseJson(data);
    // 같은 창의 다른 iframe·확장 프로그램 메시지일 수 있어 JSON 이 아니어도 경고하지 않는다.
    if (!isRecord(message) || message.event !== 'infoDelivery') {
      return;
    }
    const info = message.info;
    if (!isRecord(info)) {
      return;
    }
    const positionSec = info.currentTime;
    if (isFiniteNumber(positionSec)) {
      this.handlers.onPositionReport?.(positionSec, this.getEventVideoId());
    }
  };

  private getEventVideoId(): string | undefined {
    return this.isReady ? this.player.getVideoData()?.video_id : this.createdVideoId;
  }
}
