import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { YouTubePlayerHandlers } from '../../../src/audio/YouTubePlayer.js';
import type { AchievementId, NamedAchievementDefinition } from '../../../src/data/achievements.js';
import type {
  PreparedChart,
  RankingSession,
  RankingSubmission,
} from '../../../src/data/playSession.js';
import { parsePlaySubmission } from '../../../src/data/playSubmission.js';
import type { PlaySubmission } from '../../../src/data/playSubmission.js';
import { ALL_SONGS_QUERY } from '../../../src/data/songs.js';
import type { ChartRef, Song } from '../../../src/data/songs.js';
import { SongFeed } from '../../../src/game/app/SongFeed.js';
import { GameplayController } from '../../../src/game/gameplay/GameplayController.js';
import type { GameplayFrame } from '../../../src/game/gameplay/state/gameplayHud.js';
import {
  getChangedGameplayRegions,
  getFrame,
  getLoadError,
} from '../../../src/game/gameplay/state/gameplayScreen.js';
import type { GameplayScreenState } from '../../../src/game/gameplay/state/gameplayScreen.js';
import { getEnteredNoteRange } from '../../../src/game/gameplay/state/gameplayHud.js';
import { getLoadErrorText } from '../../../src/game/gameplay/state/gameplayStatus.js';
import type {
  GameplayButtons,
  GameplayLoadError,
  GameplayStatus,
} from '../../../src/game/gameplay/state/gameplayStatus.js';
import type {
  GameplaySceneData,
  PlayOrigin,
  ResultRanking,
  ResultSceneData,
  SceneRequest,
} from '../../../src/game/app/sceneRoutes.js';
import { requireDefined } from '../../../src/invariant.js';
import { calculateAccuracy } from '../../../src/rhythm/accuracy.js';
import { replayGameplay } from '../../../src/rhythm/replay.js';
import type { Chart, Difficulty, GameplayResult, LaneCount } from '../../../src/rhythm/types.js';
import { DEFAULT_SETTINGS } from '../../../src/storage/settings.js';
import type { Settings } from '../../../src/storage/settings.js';
import { msToSec, secToMs } from '../../../src/time.js';
import type { SoundEffect } from '../../../src/game/ui/state/soundEffect.js';

const song: Song = {
  id: 'test-song',
  title: 'Test Song',
  category: 'original',
  youtubeVideoId: 'aaaaaaaaaaa',
  jacketUrl: 'http://pb.test/api/files/songs/s1/jacket.png',
  accentColor: 0xffffff,
  constellation: 'gemini',
  gameStartMs: 3000,
  gameEndMs: 10000,
  charts: {
    4: {
      normal: {
        id: 'chart_normal',
        level: 1,
      },
    },
  },
};

const chart: Chart = {
  songId: song.id,
  difficulty: 'normal',
  laneCount: 4,
  offsetMs: 0,
  notes: [
    {
      type: 'tap',
      timeMs: 4000,
      lane: 0,
    },
  ],
};

const HOLD_CHART: Chart = {
  ...chart,
  notes: [
    {
      type: 'hold',
      timeMs: 4000,
      endTimeMs: 5000,
      lane: 1,
    },
  ],
};

// miss 하나에 HP 5 가 줄어 스무 개를 모두 놓치면 HP 가 0 이 된다.
const FAIL_CHART: Chart = {
  ...chart,
  notes: Array.from({ length: 20 }, (_, index) => ({
    type: 'tap' as const,
    timeMs: 4000 + index * 10,
    lane: 0 as const,
  })),
};

const FIVE_LANE_CHART: Chart = {
  ...chart,
  laneCount: 5,
  notes: [
    {
      type: 'tap',
      timeMs: 4000,
      lane: 2,
    },
    {
      type: 'tap',
      timeMs: 4000,
      lane: 4,
    },
  ],
};

const SIX_LANE_CHART: Chart = {
  ...chart,
  laneCount: 6,
  notes: [
    {
      type: 'tap',
      timeMs: 4000,
      lane: 5,
    },
  ],
};

// 4000ms 의 두 노트로 콤보 2(목표 0.2), 7000ms 노트를 놓쳐 콤보가 0 이 된다. 판정 셋이라 임계 콤보는 최소값 10 이다.
const ACTIVATION_CHART: Chart = {
  ...chart,
  notes: [
    {
      type: 'tap',
      timeMs: 4000,
      lane: 0,
    },
    {
      type: 'tap',
      timeMs: 4000,
      lane: 1,
    },
    {
      type: 'tap',
      timeMs: 7000,
      lane: 0,
    },
  ],
};

// 열 개를 모두 치면 임계 콤보 10 에 닿는다.
const FULL_ACTIVATION_CHART: Chart = {
  ...chart,
  notes: Array.from({ length: 10 }, (_, index) => ({
    type: 'tap' as const,
    timeMs: 4000 + index * 100,
    lane: 0 as const,
  })),
};

const GUEST_SESSION: RankingSession = {
  kind: 'signedOut',
  chartRevision: 'rev-1',
};
const SETTINGS: Settings = {
  ...DEFAULT_SETTINGS,
  musicVolume: 0.5,
  mvMode: 'dim',
};

// gameStartMs 3000 의 재생 시작 위치 S(초).
const START_SEC = 1;
const APPROACH_MS = 1000;
// 첫 노트(4000ms)가 판정선까지 1000ms 걸리므로 프리롤은 최소 길이(S − 3초)다.
const PRE_ROLL_START_MS = -2000;
const REPORT_INTERVAL_MS = 265;
const SEEK_DELAY_MS = 250;

interface Pending<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

type Call = readonly [string, ...unknown[]];

const STANDARD_ORIGIN: PlayOrigin = {
  kind: 'songSelect',
  mode: 'standard',
  quitKey: 'confirm',
  start: { kind: 'whole' },
};
const PRACTICE_ORIGIN: PlayOrigin = {
  kind: 'songSelect',
  mode: 'practice',
  quitKey: 'confirm',
  start: { kind: 'whole' },
};
const EDITOR_START_MS = song.gameStartMs;
const EDITOR_LIST = new SongFeed(ALL_SONGS_QUERY, () => Promise.reject(new Error('Not used')));
const EDITOR_ORIGIN: PlayOrigin = {
  kind: 'chartEditor',
  mode: 'practice',
  quitKey: 'leave',
  start: {
    kind: 'from',
    timeMs: EDITOR_START_MS,
  },
  list: EDITOR_LIST,
};
const BACK_TO_SONG_SELECT: SceneRequest = {
  key: 'songSelect',
  data: { mode: 'standard' },
};

interface Harness {
  readonly controller: GameplayController;
  readonly route: GameplaySceneData;
  readonly screenCalls: Call[];
  readonly sounds: SoundEffect[];
  readonly callOrder: string[];
  readonly playerCalls: string[];
  readonly preparedCharts: (Pending<PreparedChart> & { readonly ref: ChartRef })[];
  readonly practiceCharts: (Pending<Chart> & { readonly ref: ChartRef })[];
  readonly testCharts: (Pending<Chart> & { readonly ref: ChartRef })[];
  readonly apiLoads: Pending<void>[];
  readonly createdPlayers: { readonly videoId: string; readonly handlers: YouTubePlayerHandlers }[];
  readonly savedSettings: Settings[];
  readonly savedResults: (readonly [string, LaneCount, Difficulty, GameplayResult])[];
  readonly submissions: (Pending<RankingSubmission> & {
    readonly sessionId: string;
    readonly submission: PlaySubmission;
  })[];
  readonly reportedPlayers: (readonly [string, string])[];
  readonly guestPlayerReports: Map<string, string>;
  readonly effectDones: (() => void)[];
  readonly shownResults: ResultSceneData[];
  readonly chart: Chart;
  // 프레임마다 그린 곡 시간.
  readonly songTimes: number[];
  readonly frames: { readonly previous: GameplayFrame | null; readonly next: GameplayFrame }[];
  readonly statuses: {
    readonly previous: GameplayStatus | null;
    readonly next: GameplayStatus;
  }[];
  readonly renders: {
    readonly previous: GameplayScreenState | null;
    readonly next: GameplayScreenState;
  }[];
  readonly buttonRenders: {
    readonly previous: GameplayButtons | null;
    readonly next: GameplayButtons;
  }[];
  // 이 시각까지의 노트를 화면에 들어온 것으로 본다.
  enteredUntilMs: number;
  ranking: RankingSession;
  isCreateThrowing: boolean;
  isSaveSettingsThrowing: boolean;
  isSaveResultThrowing: boolean;
  reportGuestPlayerError: Error | null;
  nowMs: number;
  bufferedEndSec: number;
  approachMs: number;
  // 게임 시계가 0초인 벽시계 시각. 프리롤이 시작될 때 정한다.
  clockOriginMs: number;
}

function createHarness(
  origin: PlayOrigin = STANDARD_ORIGIN,
  playedChart: Chart = chart,
  settings: Settings = SETTINGS,
): Harness {
  const route: GameplaySceneData = {
    song,
    laneCount: playedChart.laneCount,
    difficulty: 'normal',
    chartId: 'chart_normal',
    level: 1,
    origin,
  };
  const harness: Omit<Harness, 'controller'> = {
    route,
    screenCalls: [],
    sounds: [],
    callOrder: [],
    playerCalls: [],
    preparedCharts: [],
    practiceCharts: [],
    testCharts: [],
    apiLoads: [],
    createdPlayers: [],
    savedSettings: [],
    savedResults: [],
    submissions: [],
    reportedPlayers: [],
    guestPlayerReports: new Map(),
    effectDones: [],
    shownResults: [],
    chart: playedChart,
    songTimes: [],
    frames: [],
    statuses: [],
    renders: [],
    buttonRenders: [],
    enteredUntilMs: Number.NEGATIVE_INFINITY,
    ranking: {
      kind: 'issued',
      sessionId: 'session-1',
    },
    isCreateThrowing: false,
    isSaveSettingsThrowing: false,
    isSaveResultThrowing: false,
    reportGuestPlayerError: null,
    nowMs: 1000,
    bufferedEndSec: 0,
    approachMs: APPROACH_MS,
    clockOriginMs: Number.NaN,
  };
  const record = (...call: Call): void => {
    harness.screenCalls.push(call);
  };
  const controller = new GameplayController(
    {
      save: {
        saveSettings: (settings) => {
          if (harness.isSaveSettingsThrowing) {
            throw new Error('storage full');
          }
          harness.savedSettings.push(settings);
        },
        saveResult: (songId, laneCount, difficulty, result) => {
          if (harness.isSaveResultThrowing) {
            throw new Error('storage full');
          }
          harness.callOrder.push('saveResult');
          harness.savedResults.push([songId, laneCount, difficulty, result]);
        },
        isGuestPlayerReported: (chartId, chartRevision) =>
          harness.guestPlayerReports.get(chartId) === chartRevision,
        saveGuestPlayerReport: (chartId, chartRevision) => {
          harness.guestPlayerReports.set(chartId, chartRevision);
        },
      },
      prepareChart: (ref) =>
        new Promise((resolve, reject) =>
          harness.preparedCharts.push({
            ref,
            resolve,
            reject,
          }),
        ),
      loadChart: (ref, isFresh) =>
        new Promise((resolve, reject) =>
          (isFresh ? harness.testCharts : harness.practiceCharts).push({
            ref,
            resolve,
            reject,
          }),
        ),
      rankedPlay: {
        submit: (sessionId, submission) =>
          new Promise((resolve, reject) => {
            harness.callOrder.push('submit');
            harness.submissions.push({
              sessionId,
              submission,
              resolve,
              reject,
            });
          }),
        reportGuestPlayer: (chartId, chartRevision) => {
          harness.reportedPlayers.push([chartId, chartRevision]);
          return harness.reportGuestPlayerError === null
            ? Promise.resolve()
            : Promise.reject(harness.reportGuestPlayerError);
        },
      },
      players: {
        loadApi: () =>
          new Promise((resolve, reject) =>
            harness.apiLoads.push({
              resolve,
              reject,
            }),
          ),
        create: (videoId, handlers) => {
          if (harness.isCreateThrowing) {
            throw new Error('iframe failed');
          }
          harness.createdPlayers.push({
            videoId,
            handlers,
          });
          return {
            requestPlay: (fromSec) => harness.playerCalls.push(`requestPlay(${fromSec})`),
            pause: () => harness.playerCalls.push('pause'),
            resume: () => harness.playerCalls.push('resume'),
            setVolume: (volume) => harness.playerCalls.push(`setVolume(${volume})`),
            getBufferedEndSec: () => harness.bufferedEndSec,
            destroy: () => harness.playerCalls.push('destroy'),
          };
        },
      },
      now: () => harness.nowMs,
      frameNow: () => harness.nowMs,
    },
    {
      // 그린 state 에서 바뀐 부분을 화면 동작 이름으로 남긴다. 오류는 안내·확인 창 정리를 함께 그린다.
      render: (previous, next) => {
        harness.renders.push({
          previous,
          next,
        });
        if (previous?.buttons !== next.buttons) {
          harness.buttonRenders.push({
            previous: previous?.buttons ?? null,
            next: next.buttons,
          });
        }
        const loadError = getLoadError(next);
        if (loadError !== null && (previous === null || getLoadError(previous) !== loadError)) {
          record('showLoadError', loadError);
          return;
        }
        const isQuitConfirmChanged =
          previous !== null && previous.buttons.quitConfirm !== next.buttons.quitConfirm;
        if (isQuitConfirmChanged && next.buttons.quitConfirm.kind === 'closed') {
          record('closeQuitConfirm');
        }
        if (previous?.status !== next.status) {
          record('showStatus', next.status);
          harness.statuses.push({
            previous: previous?.status ?? null,
            next: next.status,
          });
        }
        if (previous !== null && previous.isMvVisible !== next.isMvVisible) {
          record('setMvVisible', next.isMvVisible);
        }
        if (previous !== null && previous.mvMode !== next.mvMode) {
          record('showMvMode', next.mvMode);
        }
        if (isQuitConfirmChanged && next.buttons.quitConfirm.kind === 'open') {
          record('openQuitConfirm', next.buttons.quitConfirm.reason);
        }
        const nextFrame = getFrame(next);
        const previousFrame = previous === null ? null : getFrame(previous);
        if (nextFrame !== null && previousFrame?.activation !== nextFrame.activation) {
          record('drawFrame');
          harness.songTimes.push(nextFrame.songTimeMs);
          harness.frames.push({
            previous: previousFrame,
            next: nextFrame,
          });
        }
        if (previous !== null && previous.isIntroVisible && !next.isIntroVisible) {
          record('hideIntro');
        }
      },
      playSound: (sound) => harness.sounds.push(sound),
      beginPlay: (played) => {
        record('beginPlay', played);
        return {
          approachMs: harness.approachMs,
          hasNoteEntered: (noteTimeMs) => noteTimeMs <= harness.enteredUntilMs,
          pressLane: (lane) => record('pressLane', lane),
          showJudgments: (events) => record('showJudgments', events),
          playFullCombo: (onDone) => {
            record('playFullCombo');
            harness.effectDones.push(onDone);
          },
          playFailure: (onDone) => {
            record('playFailure');
            harness.effectDones.push(onDone);
          },
          playClear: (onDone) => {
            record('playClear');
            harness.effectDones.push(onDone);
          },
        };
      },
      showResult: (data) => {
        harness.callOrder.push('showResult');
        harness.shownResults.push(data);
        record('showResult', data);
      },
      leave: (request) => record('leave', request),
    },
    route,
    settings,
  );
  return Object.assign(harness, { controller });
}

function achievementOf(id: AchievementId): NamedAchievementDefinition {
  return {
    id,
    set: 'rhythm',
    category: 'play',
    rule: {
      kind: 'plays',
      target: 1,
    },
    isRetired: false,
    names: {
      ko: id,
      ja: id,
      en: id,
    },
  };
}

function getShownRanking(harness: Harness): ResultRanking {
  return requireDefined(harness.shownResults[0], 'result was not shown').ranking;
}

function getShownSubmission(harness: Harness): Promise<RankingSubmission> {
  const ranking = getShownRanking(harness);
  if (ranking.kind !== 'submitted') {
    throw new Error(`expected a submitted ranking, got ${ranking.kind}`);
  }
  return ranking.submission;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function getHandlers(harness: Harness): YouTubePlayerHandlers {
  return requireDefined(harness.createdPlayers[0], 'player was not created').handlers;
}

function resolveChart(harness: Harness): void {
  if (harness.route.origin.kind === 'chartEditor') {
    requireDefined(harness.testCharts[0], 'test chart was not requested').resolve(harness.chart);
  } else if (harness.route.origin.mode === 'standard') {
    requireDefined(harness.preparedCharts[0], 'prepared chart was not requested').resolve({
      chart: harness.chart,
      ranking: harness.ranking,
    });
  } else {
    requireDefined(harness.practiceCharts[0], 'practice chart was not requested').resolve(
      harness.chart,
    );
  }
}

async function startLoaded(harness: Harness): Promise<void> {
  void harness.controller.start();
  resolveChart(harness);
  await flush();
  requireDefined(harness.apiLoads[0], 'API load was not requested').resolve();
  await flush();
}

// 플레이어가 준비되자마자 시작을 요청한 상태.
async function startRequested(harness: Harness): Promise<void> {
  await startLoaded(harness);
  getHandlers(harness).onReady();
}

// 시작 요청 뒤 예열을 지나 선버퍼링 중인 상태.
async function startPreloading(harness: Harness): Promise<void> {
  await startRequested(harness);
  getHandlers(harness).onStateChange('playing');
  getHandlers(harness).onStateChange('paused');
}

// 선버퍼링이 끝나 재생 객체가 예열을 시작한 상태.
async function startWarming(harness: Harness): Promise<void> {
  await startPreloading(harness);
  harness.bufferedEndSec = 10;
  harness.controller.tick();
}

function report(harness: Harness, positionSec: number): void {
  const handlers = getHandlers(harness);
  if (handlers.onPositionReport === undefined) {
    throw new Error('position reports are not handled');
  }
  handlers.onPositionReport(positionSec);
}

// 영상이 positionSec 에서 1배속으로 흐르는 보고 세 개. 재생 객체는 이어지는 두 구간이 모두 정상 속도여야 믿는다.
function reportSteadyFrom(harness: Harness, positionSec: number): void {
  report(harness, positionSec);
  harness.nowMs += REPORT_INTERVAL_MS;
  report(harness, positionSec + msToSec(REPORT_INTERVAL_MS));
  harness.nowMs += REPORT_INTERVAL_MS;
  report(harness, positionSec + msToSec(REPORT_INTERVAL_MS * 2));
}

// 예열이 흐르고 보정 seek 가 250ms 뒤 S 에서 흐른다고 보고해 프리롤 카운트다운이 시작된 상태.
async function startCountdown(
  harness: Harness,
  preRollStartMs: number = PRE_ROLL_START_MS,
): Promise<void> {
  await startWarming(harness);
  reportSteadyFrom(harness, START_SEC);
  harness.nowMs += SEEK_DELAY_MS;
  reportSteadyFrom(harness, START_SEC);
  harness.clockOriginMs = harness.nowMs - preRollStartMs;
}

function moveClock(harness: Harness, clockSec: number): void {
  harness.nowMs = harness.clockOriginMs + secToMs(clockSec);
}

// 게임 시계가 S − 250ms 에 곡 시작 seek 를 보내고, 그 seek 가 250ms 뒤 S 에서 흘러 검증을 통과한 상태.
async function startVideo(harness: Harness): Promise<void> {
  await startCountdown(harness);
  moveClock(harness, START_SEC - msToSec(SEEK_DELAY_MS));
  harness.controller.tick();
  harness.nowMs += SEEK_DELAY_MS;
  reportSteadyFrom(harness, START_SEC);
  harness.controller.tick();
}

function runEffectDone(harness: Harness): void {
  requireDefined(harness.effectDones[0], 'no effect was played')();
}

function resetCalls(harness: Harness): void {
  harness.screenCalls.length = 0;
  harness.playerCalls.length = 0;
}

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('GameplayController start', () => {
  it('prepares the standard chart, loads the API, creates the player and waits for start on ready', async () => {
    const harness = createHarness(STANDARD_ORIGIN);
    void harness.controller.start();

    expect(harness.screenCalls).toEqual([['showStatus', { kind: 'loading' }]]);
    expect(harness.preparedCharts.map(({ ref }) => ref)).toEqual([harness.route]);
    expect(harness.practiceCharts).toEqual([]);
    expect(harness.apiLoads).toHaveLength(0);

    resolveChart(harness);
    await flush();
    expect(harness.apiLoads).toHaveLength(1);
    expect(harness.createdPlayers).toHaveLength(0);

    requireDefined(harness.apiLoads[0], 'API load was not requested').resolve();
    await flush();
    expect(harness.createdPlayers.map(({ videoId }) => videoId)).toEqual([song.youtubeVideoId]);

    getHandlers(harness).onReady();
    expect(harness.playerCalls).toEqual(['setVolume(0)', 'requestPlay(1)']);
    expect(harness.screenCalls.slice(-1)).toEqual([['showStatus', { kind: 'loading' }]]);
  });

  it('loads the practice chart for practice mode', async () => {
    const harness = createHarness(PRACTICE_ORIGIN);
    void harness.controller.start();

    expect(harness.practiceCharts.map(({ ref }) => ref)).toEqual([harness.route]);
    expect(harness.preparedCharts).toEqual([]);

    requireDefined(harness.practiceCharts[0], 'practice chart was not requested').resolve(chart);
    await flush();
    requireDefined(harness.apiLoads[0], 'API load was not requested').resolve();
    await flush();
    expect(harness.createdPlayers).toHaveLength(1);
  });
});

describe('GameplayController origin', () => {
  const backToEditor: SceneRequest = {
    key: 'chartEditor',
    data: {
      songId: song.id,
      list: EDITOR_LIST,
      chart: {
        laneCount: 4,
        difficulty: 'normal',
      },
      resumeTimeMs: EDITOR_START_MS,
    },
  };

  it('loads only the test chart when started from the editor', () => {
    const harness = createHarness(EDITOR_ORIGIN);
    void harness.controller.start();

    expect(harness.testCharts.map(({ ref }) => ref)).toEqual([harness.route]);
    expect(harness.practiceCharts).toEqual([]);
    expect(harness.preparedCharts).toEqual([]);
  });

  it('neither saves nor submits a play from the editor and keeps its origin', async () => {
    const harness = createHarness(EDITOR_ORIGIN);
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.savedResults).toEqual([]);
    expect(harness.submissions).toEqual([]);
    const shown = requireDefined(harness.shownResults[0], 'result was not shown');
    expect(shown.origin).toBe(EDITOR_ORIGIN);
    expect(shown.ranking).toEqual({ kind: 'none' });
  });

  it('leaves on Esc without a confirm and keeps the time it stopped at', async () => {
    const harness = createHarness(EDITOR_ORIGIN);
    await startVideo(harness);
    moveClock(harness, msToSec(EDITOR_START_MS + 1500));
    resetCalls(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([
      [
        'leave',
        {
          ...backToEditor,
          data: {
            ...backToEditor.data,
            resumeTimeMs: EDITOR_START_MS + 1500 + SETTINGS.inputOffsetMs + chart.offsetMs,
          },
        },
      ],
    ]);
  });

  it('keeps the start time when Esc comes before the song reaches it', async () => {
    const harness = createHarness(EDITOR_ORIGIN);
    await startCountdown(harness);
    resetCalls(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);

    expect(harness.screenCalls.at(-1)).toEqual(['leave', backToEditor]);
  });

  it('plays only the notes from the start time and starts the video before it', async () => {
    const harness = createHarness(
      {
        ...EDITOR_ORIGIN,
        start: {
          kind: 'from',
          timeMs: 5000,
        },
      },
      {
        ...chart,
        offsetMs: 100,
        notes: [
          {
            type: 'tap',
            lane: 0,
            timeMs: 4999,
          },
          {
            type: 'tap',
            lane: 1,
            timeMs: 5000,
          },
        ],
      },
    );
    await startWarming(harness);

    expect(harness.playerCalls).toContain('requestPlay(2.9)');
    expect(harness.screenCalls.find(([name]) => name === 'beginPlay')?.[1]).toMatchObject({
      notes: [{ timeMs: 5000 }],
    });
  });

  it('reports a section from the editor and a graded run from song select', async () => {
    const editor = createHarness(EDITOR_ORIGIN);
    await startVideo(editor);
    moveClock(editor, 10);
    editor.controller.tick();
    runEffectDone(editor);
    expect(requireDefined(editor.shownResults[0], 'result was not shown').report).toEqual({
      kind: 'section',
      startTimeMs: EDITOR_START_MS,
      endTimeMs: song.gameEndMs,
      noteCount: chart.notes.filter((note) => note.timeMs >= EDITOR_START_MS).length,
      totalNoteCount: chart.notes.length,
    });

    const standard = createHarness(PRACTICE_ORIGIN);
    await startVideo(standard);
    moveClock(standard, 10);
    standard.controller.tick();
    runEffectDone(standard);
    expect(requireDefined(standard.shownResults[0], 'result was not shown').report).toEqual({
      kind: 'graded',
    });
  });

  it('goes back to the chart it played in the editor on Escape', () => {
    const harness = createHarness(EDITOR_ORIGIN);
    resetCalls(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([['leave', backToEditor]]);
  });

  it('goes back to the editor after the test chart fails to load', async () => {
    const harness = createHarness(EDITOR_ORIGIN);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    void harness.controller.start();
    requireDefined(harness.testCharts[0], 'test chart was not requested').reject(
      new Error('network'),
    );
    await flush();
    resetCalls(harness);

    harness.controller.pointerDown('back');
    harness.controller.pointerUp('back');

    expect(harness.screenCalls).toEqual([['leave', backToEditor]]);
  });

  it('restores song select on the played difficulty and keeps the origin for the result', async () => {
    const restore = {
      feed: EDITOR_LIST,
      index: 2,
      topIndex: 0,
      songId: song.id,
      difficulty: 'easy',
      tabPositions: new Map(),
    } as const;
    const origin: PlayOrigin = {
      kind: 'songSelect',
      mode: 'standard',
      quitKey: 'confirm',
      start: { kind: 'whole' },
      restore,
    };
    const leaving = createHarness(origin);
    resetCalls(leaving);

    leaving.controller.keyDown('Escape', false, leaving.nowMs);

    expect(leaving.screenCalls).toEqual([
      [
        'leave',
        {
          key: 'songSelect',
          data: {
            mode: 'standard',
            restore: {
              ...restore,
              difficulty: 'normal',
            },
          },
        },
      ],
    ]);

    const finishing = createHarness(origin);
    await startVideo(finishing);
    moveClock(finishing, 10);
    finishing.controller.tick();
    runEffectDone(finishing);

    expect(requireDefined(finishing.shownResults[0], 'result was not shown').origin).toBe(origin);
    expect(finishing.savedResults).toHaveLength(1);
    expect(finishing.submissions).toHaveLength(1);
  });
});

describe('GameplayController load errors', () => {
  it('shows chartLoadFailed without loading the API when the chart fails', async () => {
    const harness = createHarness();
    void harness.controller.start();
    requireDefined(harness.preparedCharts[0], 'prepared chart was not requested').reject(
      new Error('network'),
    );
    await flush();

    expect(harness.screenCalls.at(-1)).toEqual(['showLoadError', { kind: 'chartLoadFailed' }]);
    expect(harness.apiLoads).toHaveLength(0);
  });

  it('shows playerLoadFailed without creating the player when the API fails', async () => {
    const harness = createHarness();
    void harness.controller.start();
    resolveChart(harness);
    await flush();
    requireDefined(harness.apiLoads[0], 'API load was not requested').reject(
      new Error('script blocked'),
    );
    await flush();

    expect(harness.screenCalls.at(-1)).toEqual(['showLoadError', { kind: 'playerLoadFailed' }]);
    expect(harness.createdPlayers).toHaveLength(0);
  });

  it('shows playerLoadFailed when creating the player throws', async () => {
    const harness = createHarness();
    harness.isCreateThrowing = true;
    await startLoaded(harness);

    expect(harness.screenCalls.at(-1)).toEqual(['showLoadError', { kind: 'playerLoadFailed' }]);
  });
});

describe('GameplayController player errors', () => {
  it('destroys the player and shows the video error', async () => {
    const harness = createHarness();
    await startRequested(harness);
    resetCalls(harness);

    getHandlers(harness).onError('embeddingNotAllowed', 150);

    expect(harness.playerCalls).toEqual(['destroy']);
    const error: GameplayLoadError = {
      kind: 'videoError',
      errorKind: 'embeddingNotAllowed',
      code: 150,
    };
    expect(harness.screenCalls).toEqual([['showLoadError', error]]);
  });

  it.each([
    ['embeddingNotAllowed', 150, true],
    ['videoNotFound', 100, false],
  ] as const)('shows a hint for %s (%i): %s', async (errorKind, code, hasHint) => {
    const harness = createHarness();
    await startRequested(harness);

    getHandlers(harness).onError(errorKind, code);

    const error = requireDefined(
      getLoadError(requireDefined(harness.renders.at(-1), 'nothing rendered').next) ?? undefined,
      'no load error',
    );
    expect(getLoadErrorText(error).hasHint).toBe(hasHint);
  });

  it('ignores player errors in the error phase', async () => {
    const harness = createHarness();
    await startRequested(harness);
    getHandlers(harness).onError('videoNotFound', 100);
    resetCalls(harness);

    getHandlers(harness).onError('unknown', -1);

    expect(harness.playerCalls).toEqual([]);
    expect(harness.screenCalls).toEqual([]);
  });

  it.each(['Enter', 'Escape'])(
    'goes back to song select on %s in the error screen',
    async (code) => {
      const harness = createHarness();
      await startRequested(harness);
      getHandlers(harness).onError('videoNotFound', 100);
      resetCalls(harness);

      harness.controller.keyDown(code, false, harness.nowMs);

      expect(harness.screenCalls).toEqual([['leave', BACK_TO_SONG_SELECT]]);
    },
  );
});

describe('GameplayController late results', () => {
  it('drops a chart that resolves after close', async () => {
    const harness = createHarness();
    void harness.controller.start();
    harness.controller.close();
    resetCalls(harness);

    resolveChart(harness);
    await flush();

    expect(harness.apiLoads).toHaveLength(0);
    expect(harness.screenCalls).toEqual([]);
  });

  it('drops an API load that resolves after close', async () => {
    const harness = createHarness();
    void harness.controller.start();
    resolveChart(harness);
    await flush();
    harness.controller.close();
    resetCalls(harness);

    requireDefined(harness.apiLoads[0], 'API load was not requested').resolve();
    await flush();

    expect(harness.createdPlayers).toHaveLength(0);
    expect(harness.screenCalls).toEqual([]);
  });

  it('drops a chart failure that arrives after close', async () => {
    const harness = createHarness();
    void harness.controller.start();
    harness.controller.close();
    resetCalls(harness);

    requireDefined(harness.preparedCharts[0], 'prepared chart was not requested').reject(
      new Error('network'),
    );
    await flush();

    expect(harness.screenCalls).toEqual([]);
  });

  it('does not create the player for a chart that resolves after leaving', async () => {
    const harness = createHarness();
    void harness.controller.start();
    harness.controller.keyDown('Escape', false, harness.nowMs);
    resetCalls(harness);

    resolveChart(harness);
    await flush();

    expect(harness.apiLoads).toHaveLength(0);
    expect(harness.createdPlayers).toHaveLength(0);
    expect(harness.screenCalls).toEqual([]);
  });

  it('does not create the player for an API load that resolves after leaving', async () => {
    const harness = createHarness();
    void harness.controller.start();
    resolveChart(harness);
    await flush();
    harness.controller.keyDown('Escape', false, harness.nowMs);
    resetCalls(harness);

    requireDefined(harness.apiLoads[0], 'API load was not requested').resolve();
    await flush();

    expect(harness.createdPlayers).toHaveLength(0);
    expect(harness.screenCalls).toEqual([]);
  });

  it('destroys the player on close and ignores later player events', async () => {
    const harness = createHarness();
    await startLoaded(harness);
    resetCalls(harness);

    harness.controller.close();
    expect(harness.playerCalls).toEqual(['destroy']);

    const handlers = getHandlers(harness);
    handlers.onReady();
    handlers.onStateChange('playing');
    handlers.onError('videoNotFound', 100);
    expect(harness.screenCalls).toEqual([]);
    expect(harness.playerCalls).toEqual(['destroy']);
  });
});

describe('GameplayController start request', () => {
  it('requests a muted warm-up from the lead-in start and shows loading with the MV still hidden once the player is ready', async () => {
    const harness = createHarness();
    await startLoaded(harness);
    resetCalls(harness);

    getHandlers(harness).onReady();

    expect(harness.playerCalls).toEqual(['setVolume(0)', 'requestPlay(1)']);
    expect(harness.screenCalls).toEqual([['showStatus', { kind: 'loading' }]]);
  });

  it('ignores Enter while loading', async () => {
    const harness = createHarness();
    await startLoaded(harness);
    resetCalls(harness);

    harness.controller.keyDown('Enter', false, harness.nowMs);

    expect(harness.playerCalls).toEqual([]);
    expect(harness.screenCalls).toEqual([]);
  });

  it('ignores Enter while starting', async () => {
    const harness = createHarness();
    await startRequested(harness);
    resetCalls(harness);

    harness.controller.keyDown('Enter', false, harness.nowMs);

    expect(harness.playerCalls).toEqual([]);
    expect(harness.screenCalls).toEqual([]);
  });

  it('begins play with the warm-up on the tick that ends preloading', async () => {
    const harness = createHarness();
    await startPreloading(harness);
    resetCalls(harness);

    harness.bufferedEndSec = 9.999;
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([]);

    harness.bufferedEndSec = 10;
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([
      ['beginPlay', chart],
      ['showStatus', { kind: 'loading' }],
    ]);
    expect(harness.playerCalls).toEqual(['setVolume(0.01)', 'resume']);
  });
});

describe('GameplayController start failures', () => {
  function blockAutoplay(harness: Harness): void {
    const handlers = getHandlers(harness);
    if (handlers.onAutoplayBlocked === undefined) {
      throw new Error('autoplay blocking is not handled');
    }
    handlers.onAutoplayBlocked();
  }

  it('destroys the player and shows playbackStartFailed when the warm-up takes 10000ms', async () => {
    const harness = createHarness();
    await startRequested(harness);
    resetCalls(harness);

    harness.nowMs += 9999;
    harness.controller.tick();
    expect(harness.playerCalls).toEqual([]);
    expect(harness.screenCalls).toEqual([]);

    harness.nowMs += 1;
    harness.controller.tick();
    expect(harness.playerCalls).toEqual(['destroy']);
    expect(harness.screenCalls).toEqual([['showLoadError', { kind: 'playbackStartFailed' }]]);
  });

  it('does not begin play on late player reports and ticks after the warm-up timed out', async () => {
    const harness = createHarness();
    await startRequested(harness);
    harness.nowMs += 10000;
    harness.controller.tick();
    resetCalls(harness);

    getHandlers(harness).onStateChange('playing');
    getHandlers(harness).onStateChange('paused');
    harness.bufferedEndSec = 10;
    harness.controller.tick();

    expect(harness.playerCalls).toEqual([]);
    expect(harness.screenCalls).toEqual([]);
  });

  it('destroys the player and shows playbackStartFailed when autoplay is blocked while starting', async () => {
    const harness = createHarness();
    await startRequested(harness);
    resetCalls(harness);

    blockAutoplay(harness);

    expect(harness.playerCalls).toEqual(['destroy']);
    expect(harness.screenCalls).toEqual([['showLoadError', { kind: 'playbackStartFailed' }]]);
  });

  it('ignores autoplay blocking while loading', async () => {
    const harness = createHarness();
    await startLoaded(harness);
    resetCalls(harness);

    blockAutoplay(harness);

    expect(harness.playerCalls).toEqual([]);
    expect(harness.screenCalls).toEqual([]);
  });
});

describe('GameplayController start sequence', () => {
  it('calibrates from position reports and starts the countdown', async () => {
    const harness = createHarness();
    await startWarming(harness);
    resetCalls(harness);

    reportSteadyFrom(harness, START_SEC);
    expect(harness.playerCalls).toEqual(['requestPlay(1)']);
    expect(harness.screenCalls).toEqual([]);

    harness.nowMs += SEEK_DELAY_MS;
    reportSteadyFrom(harness, START_SEC);
    expect(harness.screenCalls).toEqual([
      [
        'showStatus',
        {
          kind: 'countdown',
          digit: 3,
        },
      ],
    ]);
  });

  it('starts the pre-roll where the first note enters the top of the screen', async () => {
    const harness = createHarness(
      STANDARD_ORIGIN,
      {
        ...chart,
        offsetMs: 100,
      },
      {
        ...SETTINGS,
        inputOffsetMs: 50,
      },
    );
    harness.approachMs = 6500;
    await startCountdown(harness, 4000 - 6500 - 50 - 100);
    resetCalls(harness);

    harness.controller.tick();

    expect(harness.songTimes).toEqual([4000 - 6500]);
  });

  it('shows the MV once when the clock reaches S and not on countdown digit changes', async () => {
    const harness = createHarness();
    await startCountdown(harness);
    resetCalls(harness);

    moveClock(harness, -0.5);
    harness.controller.tick();
    moveClock(harness, START_SEC - msToSec(SEEK_DELAY_MS));
    harness.controller.tick();
    expect(harness.screenCalls.filter(([name]) => name === 'setMvVisible')).toEqual([]);

    moveClock(harness, START_SEC);
    harness.controller.tick();
    moveClock(harness, START_SEC + 0.5);
    harness.controller.tick();
    expect(harness.screenCalls.filter(([name]) => name !== 'drawFrame')).toEqual([
      [
        'showStatus',
        {
          kind: 'countdown',
          digit: 2,
        },
      ],
      [
        'showStatus',
        {
          kind: 'countdown',
          digit: 1,
        },
      ],
      ['showStatus', { kind: 'none' }],
      ['setMvVisible', true],
    ]);
  });

  it('ignores position reports outside the playing phase', async () => {
    const harness = createHarness();
    await startRequested(harness);
    report(harness, START_SEC);
    resetCalls(harness);

    reportSteadyFrom(harness, START_SEC);

    expect(harness.screenCalls).toEqual([]);
    expect(harness.playerCalls).toEqual([]);
  });
});

describe('GameplayController playback failures', () => {
  it('destroys the player and shows playbackStartFailed without drawing that tick', async () => {
    const harness = createHarness();
    await startWarming(harness);
    resetCalls(harness);

    harness.nowMs += 10001;
    harness.controller.tick();

    expect(harness.playerCalls).toEqual(['destroy']);
    expect(harness.screenCalls).toEqual([['showLoadError', { kind: 'playbackStartFailed' }]]);
  });

  it('recovers from a sustained drift without the error screen or destroying the player', async () => {
    const harness = createHarness();
    await startVideo(harness);
    resetCalls(harness);

    for (const clockSec of [START_SEC + 0.5, START_SEC + 1.499]) {
      moveClock(harness, clockSec);
      report(harness, clockSec + 1);
    }
    expect(harness.playerCalls).toEqual([]);

    moveClock(harness, START_SEC + 1.5);
    report(harness, START_SEC + 2.5);

    expect(harness.playerCalls).toEqual(['setVolume(0.01)']);
    expect(harness.screenCalls).toEqual([
      ['showStatus', { kind: 'resuming' }],
      ['setMvVisible', false],
    ]);
  });
});

describe('GameplayController MV mode', () => {
  it('saves and shows the next MV mode on Tab', () => {
    const harness = createHarness();
    void harness.controller.start();
    resetCalls(harness);

    harness.controller.keyDown('Tab', false, harness.nowMs);
    harness.controller.keyDown('Tab', false, harness.nowMs);

    expect(harness.savedSettings.map(({ mvMode }) => mvMode)).toEqual(['blur', 'normal']);
    expect(harness.savedSettings[0]).toEqual({
      ...SETTINGS,
      mvMode: 'blur',
    });
    expect(SETTINGS.mvMode).toBe('dim');
    expect(harness.screenCalls).toEqual([
      ['showMvMode', 'blur'],
      ['showMvMode', 'normal'],
    ]);
  });

  it('shows the next MV mode even when saving settings throws', async () => {
    const harness = createHarness();
    await startRequested(harness);
    harness.isSaveSettingsThrowing = true;
    resetCalls(harness);

    harness.controller.keyDown('Tab', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([['showMvMode', 'blur']]);
  });

  it('ignores a repeated Tab while loading', () => {
    const harness = createHarness();
    void harness.controller.start();
    resetCalls(harness);

    harness.controller.keyDown('Tab', true, harness.nowMs);

    expect(harness.savedSettings).toEqual([]);
    expect(harness.screenCalls).toEqual([]);
  });
});

describe('GameplayController leaving', () => {
  it('goes back to song select once on Escape and ignores later keys', () => {
    const harness = createHarness();
    void harness.controller.start();
    resetCalls(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Tab', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([['leave', BACK_TO_SONG_SELECT]]);
    expect(harness.savedSettings).toEqual([]);
  });

  it('goes back to song select once on Escape while the video starts', async () => {
    const harness = createHarness();
    await startRequested(harness);
    resetCalls(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Escape', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([['leave', BACK_TO_SONG_SELECT]]);
    expect(harness.playerCalls).toEqual([]);
  });
});

describe('GameplayController countdown', () => {
  it('shows the countdown digit only on the tick it changes', async () => {
    const harness = createHarness();
    await startCountdown(harness);
    resetCalls(harness);

    harness.nowMs += 999;
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([['drawFrame']]);

    harness.nowMs += 1;
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([
      ['drawFrame'],
      [
        'showStatus',
        {
          kind: 'countdown',
          digit: 2,
        },
      ],
      ['drawFrame'],
    ]);
  });

  it('ignores lane keys and their keyup during the countdown', async () => {
    const harness = createHarness();
    await startCountdown(harness);
    resetCalls(harness);

    harness.controller.keyDown('KeyD', false, harness.nowMs);
    harness.controller.keyUp('KeyD', harness.nowMs);

    expect(harness.screenCalls).toEqual([]);
    expect(harness.playerCalls).toEqual([]);
  });
});

describe('GameplayController playing', () => {
  it('presses the lane and shows the judgment on a lane key', async () => {
    const harness = createHarness();
    await startVideo(harness);
    moveClock(harness, 4);
    harness.controller.tick();
    resetCalls(harness);

    harness.controller.keyDown('KeyD', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([
      ['pressLane', 0],
      ['showJudgments', [expect.objectContaining({ judgment: 'perfect' })]],
    ]);
  });

  it('judges a lane key at the time it was pressed', async () => {
    const harness = createHarness();
    await startVideo(harness);
    moveClock(harness, 3.5);
    harness.controller.tick();
    const pressedAtMs = harness.clockOriginMs + secToMs(4);
    harness.nowMs = pressedAtMs + 100;
    resetCalls(harness);

    harness.controller.keyDown('KeyD', false, pressedAtMs);

    expect(harness.screenCalls).toEqual([
      ['pressLane', 0],
      ['showJudgments', [expect.objectContaining({ judgment: 'perfect' })]],
    ]);
  });

  it('judges a lane keyup at the time it was released', async () => {
    const harness = createHarness(STANDARD_ORIGIN, HOLD_CHART);
    await startVideo(harness);
    moveClock(harness, 4);
    harness.controller.tick();
    harness.controller.keyDown('KeyF', false, harness.nowMs);
    moveClock(harness, 4.5);
    harness.controller.tick();
    const releasedAtMs = harness.clockOriginMs + secToMs(5);
    harness.nowMs = releasedAtMs + 100;
    resetCalls(harness);

    harness.controller.keyUp('KeyF', releasedAtMs);

    expect(harness.screenCalls).toEqual([
      [
        'showJudgments',
        [
          expect.objectContaining({
            kind: 'holdEnd',
            judgment: 'perfect',
          }),
        ],
      ],
    ]);
  });

  it('draws every playing tick and shows judgments only when there are some', async () => {
    const harness = createHarness();
    await startVideo(harness);
    moveClock(harness, 3);
    harness.controller.tick();
    resetCalls(harness);

    moveClock(harness, 4.13);
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([['drawFrame']]);

    moveClock(harness, 4.131);
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([
      ['drawFrame'],
      ['showJudgments', [expect.objectContaining({ judgment: 'miss' })]],
      ['drawFrame'],
    ]);
  });

  it('judges keyup only for a pressed lane', async () => {
    const harness = createHarness(STANDARD_ORIGIN, HOLD_CHART);
    await startVideo(harness);
    moveClock(harness, 4);
    harness.controller.tick();
    harness.controller.keyUp('KeyF', harness.nowMs);
    harness.controller.keyDown('KeyF', false, harness.nowMs);
    moveClock(harness, 4.5);
    resetCalls(harness);

    harness.controller.keyUp('KeyJ', harness.nowMs);
    expect(harness.screenCalls).toEqual([]);

    harness.controller.keyUp('KeyF', harness.nowMs);
    expect(harness.screenCalls).toEqual([
      ['showJudgments', [expect.objectContaining({ judgment: 'miss' })]],
    ]);
  });

  it('hides the intro once on the tick the playback reaches the game start', async () => {
    const harness = createHarness();
    await startVideo(harness);

    moveClock(harness, 2.999);
    harness.controller.tick();
    moveClock(harness, 3);
    harness.controller.tick();
    moveClock(harness, 3.5);
    harness.controller.tick();

    const hideIntroTicks = harness.screenCalls
      .filter(([name]) => name === 'drawFrame' || name === 'hideIntro')
      .slice(-4)
      .map(([name]) => name);
    expect(hideIntroTicks).toEqual(['drawFrame', 'drawFrame', 'hideIntro', 'drawFrame']);
  });
});

describe('GameplayController lane modes', () => {
  it('reads lane keys from the 5K bindings and saves the run under 5 lanes', async () => {
    const harness = createHarness(STANDARD_ORIGIN, FIVE_LANE_CHART);
    await startVideo(harness);
    moveClock(harness, 4);
    harness.controller.tick();
    resetCalls(harness);

    harness.controller.keyDown('Space', false, harness.nowMs);
    harness.controller.keyDown('KeyK', false, harness.nowMs);
    harness.controller.keyDown('KeyL', false, harness.nowMs);
    harness.controller.keyUp('KeyL', harness.nowMs);
    harness.controller.keyUp('Space', harness.nowMs);
    harness.controller.keyUp('KeyK', harness.nowMs);

    expect(harness.screenCalls).toEqual([
      ['pressLane', 2],
      [
        'showJudgments',
        [
          expect.objectContaining({
            lane: 2,
            judgment: 'perfect',
          }),
        ],
      ],
      ['pressLane', 4],
      [
        'showJudgments',
        [
          expect.objectContaining({
            lane: 4,
            judgment: 'perfect',
          }),
        ],
      ],
    ]);

    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.savedResults).toMatchObject([[song.id, 5, 'normal', { outcome: 'finished' }]]);
    expect(harness.submissions.map(({ submission }) => submission.events)).toEqual([
      [
        {
          lane: 2,
          kind: 'press',
          songTimeMs: 4000,
        },
        {
          lane: 4,
          kind: 'press',
          songTimeMs: 4000,
        },
        {
          lane: 2,
          kind: 'release',
          songTimeMs: 4000,
        },
        {
          lane: 4,
          kind: 'release',
          songTimeMs: 4000,
        },
      ],
    ]);
  });

  it('reads KeyL as the last lane in 6K', async () => {
    const harness = createHarness(STANDARD_ORIGIN, SIX_LANE_CHART);
    await startVideo(harness);
    moveClock(harness, 4);
    harness.controller.tick();
    resetCalls(harness);

    harness.controller.keyDown('KeyL', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([
      ['pressLane', 5],
      [
        'showJudgments',
        [
          expect.objectContaining({
            lane: 5,
            judgment: 'perfect',
          }),
        ],
      ],
    ]);
  });
});

describe('GameplayController quit confirm', () => {
  it('pauses on Escape and resumes on the next Escape, ignoring repeats', async () => {
    const harness = createHarness();
    await startVideo(harness);
    resetCalls(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);
    const pausedCalls = [
      ['showStatus', { kind: 'paused' }],
      ['openQuitConfirm', 'userPaused'],
    ];
    expect(harness.screenCalls).toEqual(pausedCalls);
    expect(harness.playerCalls).toEqual(['pause']);

    harness.controller.keyDown('Escape', true, harness.nowMs);
    expect(harness.screenCalls).toEqual(pausedCalls);

    harness.controller.keyDown('Escape', false, harness.nowMs);
    expect(harness.screenCalls).toEqual([
      ...pausedCalls,
      ['closeQuitConfirm'],
      ['showStatus', { kind: 'resuming' }],
      ['setMvVisible', false],
    ]);
    expect(harness.playerCalls).toEqual(['pause', 'setVolume(0.01)', 'resume']);
  });

  it('goes back to song select on Enter while the quit confirm is open', async () => {
    const harness = createHarness();
    await startVideo(harness);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    resetCalls(harness);

    harness.controller.keyDown('Enter', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([['leave', BACK_TO_SONG_SELECT]]);
  });

  it('plays the click sound on opening, and the close sound on cancelling and quitting', async () => {
    const harness = createHarness();
    await startVideo(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Enter', false, harness.nowMs);

    expect(harness.sounds).toEqual(['click', 'close', 'click', 'close']);
  });

  it('does nothing on Enter while paused, resuming or counting down to the resume', async () => {
    const harness = createHarness();
    await startVideo(harness);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    resetCalls(harness);

    harness.controller.keyDown('Enter', false, harness.nowMs);
    expect(harness.screenCalls).toEqual([]);
    expect(harness.playerCalls).toEqual([]);

    harness.nowMs += 300;
    reportSteadyFrom(harness, 5);
    expect(harness.playerCalls).toEqual(['requestPlay(0)']);
    harness.nowMs += SEEK_DELAY_MS;
    reportSteadyFrom(harness, 0);
    expect(harness.screenCalls).toEqual([
      [
        'showStatus',
        {
          kind: 'countdown',
          digit: 3,
        },
      ],
    ]);
    resetCalls(harness);

    harness.controller.keyDown('Enter', false, harness.nowMs);
    expect(harness.screenCalls).toEqual([]);
    expect(harness.playerCalls).toEqual([]);
  });
});

describe('GameplayController resync failure', () => {
  // 재개 요청 뒤 안정 진행이 10000ms 넘게 오지 않아 재동기화에 실패한 상태.
  async function startResyncFailed(harness: Harness): Promise<void> {
    await startVideo(harness);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    resetCalls(harness);
    harness.nowMs += 10001;
    harness.controller.tick();
  }

  it('opens the quit confirm as a resync failure without the error screen', async () => {
    const harness = createHarness();
    await startResyncFailed(harness);

    expect(harness.playerCalls).toEqual(['pause']);
    expect(harness.screenCalls.filter(([name]) => name !== 'drawFrame')).toEqual([
      ['showStatus', { kind: 'paused' }],
      ['setMvVisible', true],
      ['openQuitConfirm', 'resyncFailed'],
    ]);
  });

  it('resumes on Escape from the resync failure confirm', async () => {
    const harness = createHarness();
    await startResyncFailed(harness);
    resetCalls(harness);

    harness.controller.keyDown('Escape', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([
      ['closeQuitConfirm'],
      ['showStatus', { kind: 'resuming' }],
      ['setMvVisible', false],
    ]);
    expect(harness.playerCalls).toEqual(['setVolume(0.01)', 'resume']);
  });

  it('goes back to song select on Enter from the resync failure confirm', async () => {
    const harness = createHarness();
    await startResyncFailed(harness);
    resetCalls(harness);

    harness.controller.keyDown('Enter', false, harness.nowMs);

    expect(harness.screenCalls).toEqual([['leave', BACK_TO_SONG_SELECT]]);
    expect(harness.playerCalls).toEqual([]);
  });

  it('hides the MV when the playback starts resuming by itself', async () => {
    const harness = createHarness();
    await startVideo(harness);
    resetCalls(harness);

    getHandlers(harness).onStateChange('buffering');

    expect(harness.screenCalls).toEqual([
      ['showStatus', { kind: 'resuming' }],
      ['setMvVisible', false],
    ]);
  });
});

describe('GameplayController failure', () => {
  it('plays the failure once, pauses the video and then ignores keys and ticks', async () => {
    const harness = createHarness(STANDARD_ORIGIN, FAIL_CHART);
    await startVideo(harness);
    resetCalls(harness);

    moveClock(harness, 5);
    harness.controller.tick();
    expect(harness.screenCalls.map(([name]) => name)).toEqual(['showJudgments', 'playFailure']);
    expect(harness.playerCalls).toEqual(['pause']);

    resetCalls(harness);
    harness.controller.keyDown('KeyD', false, harness.nowMs);
    harness.controller.keyUp('KeyD', harness.nowMs);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([]);
    expect(harness.playerCalls).toEqual([]);
  });

  it('shows the failed result after the failure effect without saving or submitting', async () => {
    const harness = createHarness(STANDARD_ORIGIN, FAIL_CHART);
    await startVideo(harness);
    moveClock(harness, 5);
    harness.controller.tick();
    resetCalls(harness);

    runEffectDone(harness);

    expect(harness.screenCalls).toMatchObject([
      [
        'showResult',
        {
          song,
          difficulty: 'normal',
          chartId: 'chart_normal',
          origin: STANDARD_ORIGIN,
          result: { outcome: 'failed' },
        },
      ],
    ]);
    expect(harness.savedResults).toEqual([]);
    expect(harness.submissions).toEqual([]);
    expect(getShownRanking(harness)).toEqual({ kind: 'none' });
  });

  it('does not fail in practice for the same misses', async () => {
    const harness = createHarness(PRACTICE_ORIGIN, FAIL_CHART);
    await startVideo(harness);
    moveClock(harness, 3);
    harness.controller.tick();
    resetCalls(harness);

    moveClock(harness, 5);
    harness.controller.tick();

    expect(harness.screenCalls.map(([name]) => name)).toEqual(['showJudgments', 'drawFrame']);
    expect(harness.playerCalls).toEqual([]);
  });
});

describe('GameplayController run end', () => {
  // 노트를 perfect 로 쳐 풀콤보가 된 상태.
  async function startFullCombo(harness: Harness): Promise<void> {
    await startVideo(harness);
    moveClock(harness, 4);
    harness.controller.tick();
    harness.controller.keyDown('KeyD', false, harness.nowMs);
  }

  it('pauses the video and plays the full combo on the tick that reaches the game end', async () => {
    const harness = createHarness();
    await startFullCombo(harness);
    resetCalls(harness);

    moveClock(harness, 9.999);
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([['drawFrame']]);
    expect(harness.playerCalls).toEqual([]);

    moveClock(harness, 10);
    harness.controller.tick();
    expect(harness.screenCalls).toEqual([['drawFrame'], ['drawFrame'], ['playFullCombo']]);
    expect(harness.playerCalls).toEqual(['pause']);
  });

  it('saves, submits and shows the result after the full combo effect', async () => {
    const harness = createHarness();
    await startFullCombo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    resetCalls(harness);

    runEffectDone(harness);

    const result = {
      outcome: 'finished',
      maxCombo: 1,
    };
    expect(harness.savedResults).toMatchObject([[song.id, 4, 'normal', result]]);
    expect(harness.submissions.map(({ sessionId, submission }) => [sessionId, submission])).toEqual(
      [
        [
          'session-1',
          {
            inputOffsetMs: SETTINGS.inputOffsetMs,
            events: [
              {
                lane: 0,
                kind: 'press',
                songTimeMs: 4000,
              },
            ],
          },
        ],
      ],
    );
    expect(harness.screenCalls).toMatchObject([
      [
        'showResult',
        {
          song,
          laneCount: 4,
          difficulty: 'normal',
          chartId: 'chart_normal',
          origin: STANDARD_ORIGIN,
          result,
        },
      ],
    ]);
    expect(harness.callOrder).toEqual(['saveResult', 'submit', 'showResult']);
  });

  it('plays the clear effect and then shows the result when the run is not a full combo', async () => {
    const harness = createHarness();
    await startVideo(harness);
    moveClock(harness, 5);
    harness.controller.tick();
    resetCalls(harness);

    moveClock(harness, 10);
    harness.controller.tick();

    expect(harness.screenCalls.map(([name]) => name)).toEqual(['drawFrame', 'playClear']);
    expect(harness.savedResults).toEqual([]);

    runEffectDone(harness);

    expect(harness.screenCalls.map(([name]) => name)).toEqual([
      'drawFrame',
      'playClear',
      'showResult',
    ]);
    expect(harness.savedResults).toHaveLength(1);
    expect(harness.submissions).toHaveLength(1);
  });

  it('does not submit without a ranked session', async () => {
    const harness = createHarness();
    harness.ranking = GUEST_SESSION;
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.savedResults).toHaveLength(1);
    expect(harness.submissions).toEqual([]);
    expect(harness.callOrder).toEqual(['saveResult', 'showResult']);
  });

  it('shows the result even when saving the result throws or the submission is rejected', async () => {
    const harness = createHarness();
    harness.isSaveResultThrowing = true;
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.screenCalls.at(-1)?.[0]).toBe('showResult');
    requireDefined(harness.submissions[0], 'submission was not requested').reject(
      new Error('network'),
    );
    await flush();
    expect(console.warn).toHaveBeenCalledWith('Failed to submit ranked play', expect.any(Error));
  });

  it('passes the submission result as the submitted ranking', async () => {
    const submitted: RankingSubmission = {
      kind: 'saved',
      play: {
        score: 0,
        accuracy: 0,
        maxCombo: 0,
        review: {
          kind: 'approved',
          ranking: null,
        },
        newAchievements: [achievementOf('FIRST_FINISH'), achievementOf('FIRST_CLEAR')],
      },
    };
    const harness = createHarness();
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    requireDefined(harness.submissions[0], 'submission was not requested').resolve(submitted);

    await expect(getShownSubmission(harness)).resolves.toBe(submitted);
  });

  it('passes an unknown submission when submitting throws', async () => {
    const harness = createHarness();
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    const error = new Error('network');
    requireDefined(harness.submissions[0], 'submission was not requested').reject(error);

    await expect(getShownSubmission(harness)).resolves.toEqual({ kind: 'unknown' });
    expect(console.warn).toHaveBeenCalledWith('Failed to submit ranked play', error);
  });

  it('passes the local ranking of a signed-out run and reports the guest player', async () => {
    const harness = createHarness();
    harness.ranking = GUEST_SESSION;
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.submissions).toEqual([]);
    expect(getShownRanking(harness)).toEqual({ kind: 'local' });
    expect(harness.reportedPlayers).toEqual([['chart_normal', 'rev-1']]);
    await Promise.resolve();
    expect(harness.guestPlayerReports).toEqual(new Map([['chart_normal', 'rev-1']]));
  });

  it('passes a claimable guest ranking of a guest session run and reports the guest player', async () => {
    const harness = createHarness();
    harness.ranking = {
      kind: 'guest',
      sessionId: 'guest-1',
      chartRevision: 'rev-1',
    };
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.submissions).toEqual([]);
    expect(getShownRanking(harness)).toEqual({
      kind: 'guest',
      claim: {
        sessionId: 'guest-1',
        submission: {
          inputOffsetMs: SETTINGS.inputOffsetMs,
          events: [],
        },
      },
    });
    expect(harness.reportedPlayers).toEqual([['chart_normal', 'rev-1']]);
  });

  it('passes the ranking of a failed session issue without submitting or reporting', async () => {
    const harness = createHarness();
    harness.ranking = {
      kind: 'issueFailed',
      chartRevision: 'rev-1',
    };
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.submissions).toEqual([]);
    expect(getShownRanking(harness)).toEqual({ kind: 'issueFailed' });
    expect(harness.reportedPlayers).toEqual([]);
  });

  it('reports a guest player only once per chart revision in this browser', async () => {
    const harness = createHarness();
    harness.ranking = GUEST_SESSION;
    harness.guestPlayerReports.set('chart_normal', 'rev-1');
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.reportedPlayers).toEqual([]);
    expect(getShownRanking(harness)).toEqual({ kind: 'local' });
  });

  it('reports again after a new chart revision', async () => {
    const harness = createHarness();
    harness.ranking = GUEST_SESSION;
    harness.guestPlayerReports.set('chart_normal', 'rev-0');
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.reportedPlayers).toEqual([['chart_normal', 'rev-1']]);
  });

  it('keeps the result and leaves the player unreported when reporting fails', async () => {
    const harness = createHarness();
    harness.ranking = GUEST_SESSION;
    const error = new Error('network');
    harness.reportGuestPlayerError = error;
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);
    await Promise.resolve();
    await Promise.resolve();

    expect(getShownRanking(harness)).toEqual({ kind: 'local' });
    expect(harness.guestPlayerReports).toEqual(new Map());
    expect(console.warn).toHaveBeenCalledWith('Failed to report guest player', error);
  });

  it('passes no ranking for a signed-out run when saving the result throws', async () => {
    const harness = createHarness();
    harness.ranking = GUEST_SESSION;
    harness.isSaveResultThrowing = true;
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(getShownRanking(harness)).toEqual({ kind: 'none' });
  });

  it('passes no ranking in practice', async () => {
    const harness = createHarness(PRACTICE_ORIGIN);
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(getShownRanking(harness)).toEqual({ kind: 'none' });
  });

  it('neither saves nor submits in practice', async () => {
    const harness = createHarness(PRACTICE_ORIGIN);
    await startVideo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(harness.savedResults).toEqual([]);
    expect(harness.submissions).toEqual([]);
    expect(harness.reportedPlayers).toEqual([]);
    expect(harness.screenCalls.at(-1)).toEqual([
      'showResult',
      expect.objectContaining({ origin: PRACTICE_ORIGIN }),
    ]);
  });

  it('ignores player errors while the full combo effect plays', async () => {
    const harness = createHarness();
    await startFullCombo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    resetCalls(harness);

    getHandlers(harness).onError('unknown', -1);

    expect(harness.playerCalls).toEqual([]);
    expect(harness.screenCalls).toEqual([]);
  });

  it('does not show the result when the effect finishes after close', async () => {
    const harness = createHarness();
    await startFullCombo(harness);
    moveClock(harness, 10);
    harness.controller.tick();
    harness.controller.close();
    resetCalls(harness);

    runEffectDone(harness);

    expect(harness.screenCalls).toEqual([]);
    expect(harness.savedResults).toEqual([]);
    expect(harness.submissions).toEqual([]);
  });
});

describe('GameplayController frames', () => {
  it('draws the first frame without a previous frame and then with the last drawn one', async () => {
    const harness = createHarness(STANDARD_ORIGIN, FAIL_CHART);
    await startVideo(harness);

    moveClock(harness, 3);
    harness.controller.tick();
    moveClock(harness, 3.1);
    harness.controller.tick();

    const [first, second] = harness.frames;
    expect(first?.previous).toBeNull();
    // 사이에 상태 안내가 바뀌어도 직전 state 는 마지막으로 그린 프레임 값을 그대로 지닌다.
    expect(second?.previous).toMatchObject({
      songTimeMs: first?.next.songTimeMs,
      state: first?.next.state,
      progress: first?.next.progress,
      activation: first?.next.activation,
      enteredNoteCount: first?.next.enteredNoteCount,
    });
  });

  it('counts the notes the screen reports as entered and never counts down', async () => {
    const harness = createHarness(STANDARD_ORIGIN, FAIL_CHART);
    await startVideo(harness);
    const counts = (): number[] => harness.frames.map(({ next }) => next.enteredNoteCount);

    moveClock(harness, 3);
    harness.controller.tick();
    harness.enteredUntilMs = 4020;
    moveClock(harness, 3.1);
    harness.controller.tick();
    harness.enteredUntilMs = 4050;
    moveClock(harness, 3.2);
    harness.controller.tick();
    harness.enteredUntilMs = Number.NEGATIVE_INFINITY;
    moveClock(harness, 3.3);
    harness.controller.tick();

    expect(counts().slice(-4)).toEqual([0, 3, 6, 6]);
    expect(
      harness.frames.slice(-3).map(({ previous, next }) => getEnteredNoteRange(previous, next)),
    ).toEqual([
      {
        fromIndex: 0,
        toIndex: 3,
      },
      {
        fromIndex: 3,
        toIndex: 6,
      },
      {
        fromIndex: 6,
        toIndex: 6,
      },
    ]);
  });
});

describe('GameplayController status', () => {
  it('shows the first status without a previous one and then with the last shown one', async () => {
    const harness = createHarness();
    await startRequested(harness);

    expect(harness.statuses.slice(0, 2)).toEqual([
      {
        previous: null,
        next: { kind: 'loading' },
      },
      {
        previous: { kind: 'loading' },
        next: { kind: 'loading' },
      },
    ]);
  });
});

// 뒤로 버튼은 불러오기에 실패했을 때만 보인다.
async function startFailed(harness: Harness): Promise<void> {
  void harness.controller.start();
  requireDefined(harness.preparedCharts[0], 'prepared chart was not requested').reject(
    new Error('network'),
  );
  await flush();
  resetCalls(harness);
}

function lastButtons(harness: Harness): GameplayButtons {
  return requireDefined(harness.buttonRenders.at(-1), 'buttons were not rendered').next;
}

describe('GameplayController button pointer', () => {
  it('paints every button once at the start', () => {
    const harness = createHarness();
    void harness.controller.start();

    expect(harness.buttonRenders).toEqual([
      {
        previous: null,
        next: {
          hover: null,
          quitConfirm: { kind: 'closed' },
        },
      },
    ]);
  });

  it('goes back once for over, down and up on the back button', async () => {
    const harness = createHarness();
    await startFailed(harness);

    harness.controller.pointerOver('back');
    harness.controller.pointerDown('back');
    harness.controller.pointerUp('back');
    harness.controller.pointerUp('back');

    expect(harness.screenCalls).toEqual([['leave', BACK_TO_SONG_SELECT]]);
  });

  it('does not go back for an up that was pressed elsewhere', async () => {
    const harness = createHarness();
    await startFailed(harness);

    harness.controller.pointerOver('back');
    harness.controller.pointerUp('back');

    expect(harness.screenCalls).toEqual([]);
  });

  it('releases the press when the pointer leaves the button', async () => {
    const harness = createHarness();
    await startFailed(harness);

    harness.controller.pointerOver('back');
    harness.controller.pointerDown('back');
    harness.controller.pointerOut('back');
    harness.controller.pointerOver('back');
    harness.controller.pointerUp('back');

    expect(harness.screenCalls).toEqual([]);
    expect(lastButtons(harness).hover).toEqual({
      kind: 'button',
      button: 'back',
      isPressed: false,
    });
  });

  it('resumes with the cancel button and leaves with the accept button', async () => {
    const harness = createHarness();
    await startVideo(harness);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    resetCalls(harness);

    harness.controller.pointerDown('quitCancel');
    harness.controller.pointerUp('quitCancel');
    expect(harness.screenCalls[0]).toEqual(['closeQuitConfirm']);
    expect(lastButtons(harness).quitConfirm.kind).toBe('closed');

    harness.controller.keyDown('Escape', false, harness.nowMs);
    resetCalls(harness);
    harness.controller.pointerDown('quitAccept');
    harness.controller.pointerUp('quitAccept');
    expect(harness.screenCalls).toEqual([['leave', BACK_TO_SONG_SELECT]]);
  });

  it('releases the hover of the confirm buttons when the quit confirm closes', async () => {
    const harness = createHarness();
    await startVideo(harness);
    harness.controller.keyDown('Escape', false, harness.nowMs);
    harness.controller.pointerOver('quitAccept');

    harness.controller.keyDown('Escape', false, harness.nowMs);

    expect(lastButtons(harness)).toEqual({
      hover: null,
      quitConfirm: { kind: 'closed' },
    });
  });
});

describe('GameplayController world activation', () => {
  const tickIntervalsMs = [1000 / 60, 100, 200];

  function lastFrame(harness: Harness): GameplayFrame {
    return requireDefined(harness.frames.at(-1), 'no frame was drawn').next;
  }

  function tickAt(harness: Harness, songTimeMs: number): GameplayFrame {
    harness.nowMs = harness.clockOriginMs + songTimeMs;
    harness.controller.tick();
    return lastFrame(harness);
  }

  // 4000ms 에서 두 노트를 쳐 콤보 2 를 만든 상태. 이 tick 까지 콤보가 0 이라 level 은 0 이다.
  async function startCombo(): Promise<Harness> {
    const harness = createHarness(STANDARD_ORIGIN, ACTIVATION_CHART);
    await startVideo(harness);
    tickAt(harness, 4000);
    harness.controller.keyDown('KeyD', false, harness.nowMs);
    harness.controller.keyDown('KeyF', false, harness.nowMs);
    return harness;
  }

  function tickEvery(
    harness: Harness,
    fromSongTimeMs: number,
    spanMs: number,
    intervalMs: number,
  ): GameplayFrame {
    const count = Math.round(spanMs / intervalMs);
    for (let index = 1; index < count; index += 1) {
      tickAt(harness, fromSongTimeMs + index * intervalMs);
    }
    return tickAt(harness, fromSongTimeMs + spanMs);
  }

  it.each(tickIntervalsMs)(
    'rises by the same amount over 200ms of song time with %fms ticks',
    async (intervalMs) => {
      const harness = await startCombo();
      const before = lastFrame(harness).activation.level;

      const frame = tickEvery(harness, 4000, 200, intervalMs);

      expect(frame.songTimeMs).toBeCloseTo(4200);
      expect(frame.activation.level).toBeCloseTo(before + 0.1);
    },
  );

  it.each(tickIntervalsMs)(
    'falls by the same amount over 200ms of song time with %fms ticks after a miss',
    async (intervalMs) => {
      const harness = await startCombo();
      tickEvery(harness, 4000, 3000, 100);
      const missed = tickAt(harness, 7200);
      expect(missed.state.combo).toBe(0);

      const frame = tickEvery(harness, 7200, 200, intervalMs);

      expect(frame.activation.level).toBeGreaterThan(0);
      expect(frame.activation.level).toBeCloseTo(missed.activation.level - 0.04);
    },
  );

  it('advances 250ms gaps fully and longer gaps by 100ms', async () => {
    const harness = await startCombo();

    const afterExactGap = tickAt(harness, 4250);
    const afterLongGap = tickAt(harness, 5250);

    expect(afterExactGap.activation.level).toBeCloseTo(0.125);
    expect(afterLongGap.activation.level).toBeCloseTo(afterExactGap.activation.level + 0.05);
  });

  it('keeps the level when the song time goes back', async () => {
    const harness = await startCombo();
    const before = tickAt(harness, 4100);

    const after = tickAt(harness, 4050);

    expect(after.songTimeMs).toBeLessThan(before.songTimeMs);
    expect(after.activation.level).toBe(before.activation.level);
  });

  it('reports reaching full activation only on the frame the combo reaches it', async () => {
    const harness = createHarness(STANDARD_ORIGIN, FULL_ACTIVATION_CHART);
    await startVideo(harness);
    for (const note of FULL_ACTIVATION_CHART.notes) {
      tickAt(harness, note.timeMs);
      harness.controller.keyDown('KeyD', false, harness.nowMs);
    }
    const reachedAt = harness.frames.length;

    tickAt(harness, 4950);
    tickAt(harness, 4970);
    tickAt(harness, 6000);

    const reached = harness.frames.map(({ next }) => next.activation.hasReachedFull);
    expect(reached.slice(reachedAt)).toEqual([true, false, false]);
    expect(reached.slice(0, reachedAt)).not.toContain(true);
  });
});

describe('GameplayController input offset', () => {
  const offsetChart: Chart = {
    ...chart,
    notes: [
      {
        type: 'tap',
        timeMs: 4000,
        lane: 0,
      },
      {
        type: 'tap',
        timeMs: 5000,
        lane: 1,
      },
    ],
  };
  const pressPlaybackMs = 4062.5;
  const releasePlaybackMs = 4125;
  const missedNoteMissMs = 5000 + 130;
  const offsetCases = [
    {
      inputOffsetMs: 40,
      judgment: 'bad',
      maxCombo: 0,
    },
    {
      inputOffsetMs: 0,
      judgment: 'great',
      maxCombo: 1,
    },
    {
      inputOffsetMs: -40,
      judgment: 'perfect',
      maxCombo: 1,
    },
  ] as const;

  function moveToPlayback(harness: Harness, playbackMs: number): void {
    harness.nowMs = harness.clockOriginMs + playbackMs;
  }

  it.each(offsetCases)(
    'starts the pre-roll where the first note enters with input offset $inputOffsetMs',
    async ({ inputOffsetMs }) => {
      const harness = createHarness(STANDARD_ORIGIN, offsetChart, {
        ...SETTINGS,
        inputOffsetMs,
      });
      harness.approachMs = 6500;
      await startCountdown(harness, 4000 - 6500 - inputOffsetMs);
      resetCalls(harness);

      harness.controller.tick();

      expect(harness.songTimes).toEqual([4000 - 6500]);
    },
  );

  it.each(offsetCases)(
    'judges, draws and leaves at playback + input offset $inputOffsetMs',
    async ({ inputOffsetMs, judgment }) => {
      const harness = createHarness(EDITOR_ORIGIN, offsetChart, {
        ...SETTINGS,
        inputOffsetMs,
      });
      await startVideo(harness);
      moveToPlayback(harness, song.gameStartMs);
      harness.controller.tick();
      moveToPlayback(harness, pressPlaybackMs);
      resetCalls(harness);
      harness.songTimes.length = 0;

      harness.controller.tick();
      harness.controller.keyDown('KeyD', false, harness.nowMs);
      harness.controller.keyDown('Escape', false, harness.nowMs);

      expect(harness.songTimes).toEqual([pressPlaybackMs + inputOffsetMs]);
      expect(harness.screenCalls).toMatchObject([
        ['drawFrame'],
        ['pressLane', 0],
        [
          'showJudgments',
          [
            {
              noteIndex: 0,
              judgment,
            },
          ],
        ],
        [
          'leave',
          {
            key: 'chartEditor',
            data: { resumeTimeMs: pressPlaybackMs + inputOffsetMs },
          },
        ],
      ]);
    },
  );

  it.each(offsetCases)(
    'misses, scores and submits a full run on the judgment clock with input offset $inputOffsetMs',
    async ({ inputOffsetMs, judgment, maxCombo }) => {
      const harness = createHarness(STANDARD_ORIGIN, offsetChart, {
        ...SETTINGS,
        inputOffsetMs,
      });
      await startVideo(harness);
      moveToPlayback(harness, pressPlaybackMs);
      harness.controller.tick();
      harness.controller.keyDown('KeyD', false, harness.nowMs);
      moveToPlayback(harness, releasePlaybackMs);
      harness.controller.tick();
      harness.controller.keyUp('KeyD', harness.nowMs);
      resetCalls(harness);

      moveToPlayback(harness, missedNoteMissMs - 1 - inputOffsetMs);
      harness.controller.tick();
      expect(harness.screenCalls).toEqual([['drawFrame']]);

      moveToPlayback(harness, missedNoteMissMs + 1 - inputOffsetMs);
      harness.controller.tick();
      expect(harness.screenCalls).toEqual([
        ['drawFrame'],
        [
          'showJudgments',
          [
            expect.objectContaining({
              noteIndex: 1,
              judgment: 'miss',
            }),
          ],
        ],
        ['drawFrame'],
      ]);

      moveClock(harness, 10);
      harness.controller.tick();
      runEffectDone(harness);

      const { submission } = requireDefined(harness.submissions[0], 'run was not submitted');
      expect(submission).toEqual({
        inputOffsetMs,
        events: [
          {
            lane: 0,
            kind: 'press',
            songTimeMs: pressPlaybackMs + inputOffsetMs,
          },
          {
            lane: 0,
            kind: 'release',
            songTimeMs: releasePlaybackMs + inputOffsetMs,
          },
        ],
      });
      expect(parsePlaySubmission(submission, song, offsetChart)).toEqual(submission);
      const shown = requireDefined(harness.shownResults[0], 'result was not shown').result;
      expect(shown).toMatchObject({
        outcome: 'finished',
        maxCombo,
        counts: {
          [judgment]: 1,
          miss: 1,
        },
      });
      expect(replayGameplay(offsetChart, submission.events).result).toEqual(shown);
    },
  );
});

describe('GameplayController accuracy', () => {
  const noCounts = {
    perfect: 0,
    great: 0,
    good: 0,
    bad: 0,
    miss: 0,
  };
  const accuracyChart: Chart = {
    ...chart,
    notes: [
      {
        type: 'tap',
        timeMs: 4000,
        lane: 0,
      },
      {
        type: 'tap',
        timeMs: 5000,
        lane: 1,
      },
    ],
  };
  const badPressChart: Chart = {
    ...chart,
    notes: [
      ...Array.from({ length: 19 }, (_, index) => ({
        type: 'tap' as const,
        timeMs: 4000 + index * 10,
        lane: 0 as const,
      })),
      ...[6000, 6500, 7000].map((timeMs) => ({
        type: 'tap' as const,
        timeMs,
        lane: 1 as const,
      })),
    ],
  };
  const badPressLateMs = 110;

  function lastRender(harness: Harness): {
    readonly previous: GameplayScreenState | null;
    readonly next: GameplayScreenState;
  } {
    return requireDefined(harness.renders.at(-1), 'nothing was rendered');
  }

  function lastFrame(harness: Harness): GameplayFrame {
    return requireDefined(getFrame(lastRender(harness).next) ?? undefined, 'no frame rendered');
  }

  function tickAt(harness: Harness, playbackMs: number): void {
    harness.nowMs = harness.clockOriginMs + playbackMs;
    harness.controller.tick();
  }

  function shownAccuracy(harness: Harness): number {
    return requireDefined(harness.shownResults[0], 'result was not shown').result.accuracy;
  }

  function expectAccuracyRedrawn(harness: Harness): void {
    const { previous, next } = lastRender(harness);
    expect(getChangedGameplayRegions(previous, next)).toContain('accuracy');
  }

  it('redraws the counts after each judgment and ends on the result accuracy', async () => {
    const harness = createHarness(STANDARD_ORIGIN, accuracyChart);
    await startVideo(harness);
    tickAt(harness, 4000);
    harness.controller.keyDown('KeyD', false, harness.nowMs);

    tickAt(harness, 4100);
    const hitCounts = {
      ...noCounts,
      perfect: 1,
    };
    expect(lastFrame(harness).state.counts).toEqual(hitCounts);
    expectAccuracyRedrawn(harness);
    expect(calculateAccuracy(lastFrame(harness).state.counts)).toBe(1);

    tickAt(harness, 5200);
    const missCounts = {
      ...hitCounts,
      miss: 1,
    };
    expect(lastFrame(harness).state.counts).toEqual(missCounts);
    expectAccuracyRedrawn(harness);
    expect(calculateAccuracy(lastFrame(harness).state.counts)).toBe(calculateAccuracy(missCounts));

    moveClock(harness, 10);
    harness.controller.tick();
    runEffectDone(harness);

    expect(calculateAccuracy(lastFrame(harness).state.counts)).toBe(shownAccuracy(harness));
  });

  it('shows the result accuracy when a tick fails after earlier misses were drawn', async () => {
    const harness = createHarness(STANDARD_ORIGIN, FAIL_CHART);
    await startVideo(harness);
    tickAt(harness, 4200);
    const beforeFatal = lastFrame(harness);
    expect(beforeFatal.state.counts.miss).toBe(7);

    tickAt(harness, 5000);
    runEffectDone(harness);

    const final = lastFrame(harness);
    expect(lastRender(harness).next.kind).toBe('ending');
    expect(final.state.counts).toEqual({
      ...noCounts,
      miss: 20,
    });
    expectAccuracyRedrawn(harness);
    expect(calculateAccuracy(final.state.counts)).toBe(shownAccuracy(harness));
    expect(final.state.score).toBe(beforeFatal.state.score);
    expect(final.state.combo).toBe(beforeFatal.state.combo);
    expect(final.state.hp).toBe(beforeFatal.state.hp);
    expect(final.songTimeMs).toBe(beforeFatal.songTimeMs);
  });

  it('shows the result accuracy when a BAD press between ticks fails the run', async () => {
    const harness = createHarness(STANDARD_ORIGIN, badPressChart);
    await startVideo(harness);
    tickAt(harness, 5000);
    for (const noteTimeMs of [6000, 6500]) {
      harness.nowMs = harness.clockOriginMs + noteTimeMs + badPressLateMs;
      harness.controller.keyDown('KeyF', false, harness.nowMs);
      harness.controller.keyUp('KeyF', harness.nowMs);
      tickAt(harness, noteTimeMs + 200);
    }
    const beforeFatal = lastFrame(harness);
    expect(beforeFatal.state.counts).toEqual({
      ...noCounts,
      bad: 2,
      miss: 19,
    });
    resetCalls(harness);

    harness.nowMs = harness.clockOriginMs + 7000 + badPressLateMs;
    harness.controller.keyDown('KeyF', false, harness.nowMs);
    expect(harness.screenCalls.map(([name]) => name)).toEqual([
      'pressLane',
      'showJudgments',
      'playFailure',
    ]);
    runEffectDone(harness);

    const final = lastFrame(harness);
    expect(final.state.counts).toEqual({
      ...noCounts,
      bad: 3,
      miss: 19,
    });
    expectAccuracyRedrawn(harness);
    expect(calculateAccuracy(final.state.counts)).toBe(shownAccuracy(harness));
    expect(final.state.score).toBe(beforeFatal.state.score);
    expect(final.state.combo).toBe(beforeFatal.state.combo);
    expect(final.state.hp).toBe(beforeFatal.state.hp);
    expect(final.songTimeMs).toBe(beforeFatal.songTimeMs);
  });

  it('renders the counts of the same misses in practice without failing', async () => {
    const harness = createHarness(PRACTICE_ORIGIN, FAIL_CHART);
    await startVideo(harness);
    tickAt(harness, 5000);

    expect(lastRender(harness).next.kind).toBe('playing');
    expect(lastFrame(harness).state.counts).toEqual({
      ...noCounts,
      miss: 20,
    });
    expect(
      getChangedGameplayRegions(lastRender(harness).previous, lastRender(harness).next),
    ).toEqual(expect.arrayContaining(['accuracy', 'missCount']));
  });
});
