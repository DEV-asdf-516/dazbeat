import { describe, expect, it, vi } from 'vitest';
import type { YouTubePlayerHandlers } from '../../../src/audio/YouTubePlayer.js';
import { CalibrationController } from '../../../src/game/settings/CalibrationController.js';
import type { CalibrationNotes } from '../../../src/game/settings/CalibrationController.js';
import {
  CALIBRATION_TRACK,
  getCalibrationButtons,
} from '../../../src/game/settings/state/calibration.js';
import type {
  CalibrationButton,
  CalibrationPhase,
} from '../../../src/game/settings/state/calibration.js';
import type { CalibrationScreenState } from '../../../src/game/settings/state/calibrationScreen.js';
import { requireDefined } from '../../../src/invariant.js';
import { LANE_COUNTS, getLanes } from '../../../src/rhythm/lanes.js';
import type { Lane } from '../../../src/rhythm/types.js';
import { DEFAULT_SETTINGS, SETTINGS_LIMITS } from '../../../src/storage/settings.js';
import type { Settings } from '../../../src/storage/settings.js';
import { msToSec, secToMs } from '../../../src/time.js';

const ESCAPE_KEY = {
  code: 'Escape',
  repeat: false,
  timeStamp: 0,
};
const ENTER_KEY = {
  code: 'Enter',
  repeat: false,
  timeStamp: 0,
};

interface PendingLoad {
  resolve(): void;
  reject(error: unknown): void;
}

interface FakePlayer {
  readonly videoId: string;
  readonly handlers: YouTubePlayerHandlers;
  readonly calls: string[];
}

interface Harness {
  readonly controller: CalibrationController;
  readonly apiLoads: PendingLoad[];
  readonly players: FakePlayer[];
  readonly saves: Settings[];
  readonly beats: number[];
  readonly pressedLanes: Lane[];
  readonly hitBeats: number[];
  readonly frames: { readonly notes: CalibrationNotes; readonly songTimeMs: number }[];
  readonly clock: { nowMs: number; bufferedEndSec: number };
  clockOriginMs: number;
  leaveCount(): number;
  lastRender(): CalibrationScreenState;
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function createHarness(settings: Settings = DEFAULT_SETTINGS): Harness {
  const apiLoads: PendingLoad[] = [];
  const players: FakePlayer[] = [];
  const saves: Settings[] = [];
  const beats: number[] = [];
  const pressedLanes: Lane[] = [];
  const hitBeats: number[] = [];
  const frames: { notes: CalibrationNotes; songTimeMs: number }[] = [];
  const renders: CalibrationScreenState[] = [];
  let leaveCount = 0;
  const clock = {
    nowMs: 1000,
    bufferedEndSec: 0,
  };
  const controller = new CalibrationController(
    {
      save: { saveSettings: (saved) => saves.push(saved) },
      players: {
        loadApi: () =>
          new Promise<void>((resolve, reject) => {
            apiLoads.push({
              resolve,
              reject,
            });
          }),
        create: (videoId, handlers) => {
          const calls: string[] = [];
          players.push({
            videoId,
            handlers,
            calls,
          });
          return {
            requestPlay: (fromSec) => calls.push(`requestPlay(${fromSec})`),
            pause: () => calls.push('pause'),
            resume: () => calls.push('resume'),
            setVolume: (volume) => calls.push(`setVolume(${volume})`),
            getBufferedEndSec: () => clock.bufferedEndSec,
            destroy: () => calls.push('destroy'),
          };
        },
      },
      now: () => clock.nowMs,
    },
    {
      render: (_previous, next) => renders.push(next),
      placeNotes: (notes, songTimeMs) =>
        frames.push({
          notes,
          songTimeMs,
        }),
      clearNotes: () => undefined,
      pressLane: (lane) => pressedLanes.push(lane),
      hitNote: (beatIndex) => hitBeats.push(beatIndex),
      playBeat: (delayMs) => beats.push(clock.nowMs + delayMs),
      playSound: () => undefined,
      leave: () => {
        leaveCount += 1;
        controller.close();
      },
    },
    settings,
  );
  controller.start();
  return {
    controller,
    apiLoads,
    players,
    saves,
    beats,
    pressedLanes,
    hitBeats,
    frames,
    clock,
    clockOriginMs: Number.NaN,
    leaveCount: () => leaveCount,
    lastRender: () => requireDefined(renders.at(-1), 'Missing render', renders.length),
  };
}

function click(harness: Harness, button: CalibrationButton): void {
  harness.controller.pointerDown(button);
  harness.controller.pointerUp(button);
}

const REPORT_INTERVAL_MS = 265;
const SEEK_DELAY_MS = 250;
const CALIBRATION_PRE_ROLL_START_MS = -3000;
const WARM_UP_DIFFERENCE_MS = 150;

function lastPlayer(harness: Harness): FakePlayer {
  return requireDefined(harness.players.at(-1), 'No player was created', harness.players.length);
}

function getPhase(harness: Harness): CalibrationPhase {
  return harness.lastRender().phase;
}

async function loadCalibration(harness: Harness): Promise<void> {
  requireDefined(harness.apiLoads.at(-1), 'API load was not requested', 0).resolve();
  await flush();
}

function reportSteadyFrom(harness: Harness, positionSec: number): void {
  const { handlers } = lastPlayer(harness);
  const report = (reportedSec: number): void => {
    if (handlers.onPositionReport === undefined) {
      throw new Error('Position reports are not handled');
    }
    handlers.onPositionReport(reportedSec);
  };
  report(positionSec);
  harness.clock.nowMs += REPORT_INTERVAL_MS;
  report(positionSec + msToSec(REPORT_INTERVAL_MS));
  harness.clock.nowMs += REPORT_INTERVAL_MS;
  report(positionSec + msToSec(REPORT_INTERVAL_MS * 2));
}

function moveClock(harness: Harness, songTimeMs: number): void {
  harness.clock.nowMs = harness.clockOriginMs + songTimeMs;
}

async function startCountdown(harness: Harness): Promise<void> {
  await loadCalibration(harness);
  const { handlers } = lastPlayer(harness);
  handlers.onReady();
  handlers.onStateChange('playing');
  handlers.onStateChange('paused');
  harness.clock.bufferedEndSec = msToSec(CALIBRATION_TRACK.windowEndTimeMs) + 1;
  harness.controller.tick();
  reportSteadyFrom(harness, 0);
  harness.clock.nowMs += SEEK_DELAY_MS;
  reportSteadyFrom(harness, 0);
  harness.clockOriginMs = harness.clock.nowMs - CALIBRATION_PRE_ROLL_START_MS;
}

async function startMeasuring(harness: Harness): Promise<void> {
  await startCountdown(harness);
  moveClock(harness, -SEEK_DELAY_MS);
  harness.controller.tick();
  harness.clock.nowMs += SEEK_DELAY_MS;
  reportSteadyFrom(harness, 0);
  harness.controller.tick();
}

async function openMeasuring(settings: Settings = DEFAULT_SETTINGS): Promise<Harness> {
  const harness = createHarness(settings);
  await startMeasuring(harness);
  return harness;
}

function getBeatTimeMs(beat: number): number {
  return CALIBRATION_TRACK.firstBeatTimeMs + beat * CALIBRATION_TRACK.beatPeriodMs;
}

function tap(harness: Harness, songTimeMs: number, isRepeat = false, code = 'KeyF'): void {
  harness.controller.keyDown({
    code,
    repeat: isRepeat,
    timeStamp: harness.clockOriginMs + songTimeMs,
  });
}

function tapBeats(harness: Harness, differencesMs: readonly number[]): void {
  [...Array<number>(4).fill(WARM_UP_DIFFERENCE_MS), ...differencesMs].forEach(
    (differenceMs, beat) => tap(harness, getBeatTimeMs(beat) + differenceMs),
  );
}

async function openTapping(): Promise<Harness> {
  const harness = await openMeasuring();
  moveClock(harness, getBeatTimeMs(0) - 200);
  harness.controller.tick();
  return harness;
}

function finishWindow(harness: Harness): void {
  moveClock(harness, CALIBRATION_TRACK.windowEndTimeMs);
  harness.controller.tick();
}

function getRecommendation(harness: Harness): number {
  const phase = getPhase(harness);
  if (phase.kind !== 'result') {
    throw new Error(`No recommendation: ${phase.kind}`);
  }
  return phase.recommendedMs;
}

function savedOffsets(harness: Harness): number[] {
  return harness.saves.map(({ inputOffsetMs }) => inputOffsetMs);
}

async function finishedHarness(): Promise<Harness> {
  const harness = await openTapping();
  tapBeats(harness, Array<number>(12).fill(60));
  return harness;
}

describe('CalibrationController measuring', () => {
  it('stays silent until the first beat, then beeps on every beat whatever the frame timing, and stops on close', async () => {
    const harness = createHarness();
    await startCountdown(harness);
    const beatCount = 20;
    let reportedAtMs = 0;

    for (
      let songTimeMs = CALIBRATION_PRE_ROLL_START_MS;
      songTimeMs < getBeatTimeMs(beatCount - 1);
      songTimeMs += 17
    ) {
      moveClock(harness, songTimeMs);
      harness.controller.tick();
      if (songTimeMs >= reportedAtMs + REPORT_INTERVAL_MS) {
        reportedAtMs = songTimeMs;
        lastPlayer(harness).handlers.onPositionReport?.(msToSec(songTimeMs));
      }
    }
    const heardAtMs = harness.beats.map((heardAtMs) => heardAtMs - harness.clockOriginMs);
    expect(heardAtMs).toHaveLength(beatCount);
    heardAtMs.forEach((beatMs, beat) => expect(beatMs).toBeCloseTo(getBeatTimeMs(beat), 3));

    harness.controller.keyDown(ESCAPE_KEY);
    moveClock(harness, getBeatTimeMs(beatCount) - 1);
    harness.controller.tick();
    expect(harness.beats).toHaveLength(heardAtMs.length);
  });

  it.each([
    ['late taps', Array<number>(12).fill(60), -60],
    ['early taps', Array<number>(12).fill(-40), 40],
    ['two outliers', [...Array<number>(10).fill(60), 250, 250], -60],
  ] as const)('recommends the negated mean for %s', async (_name, differencesMs, expectedMs) => {
    const harness = await openTapping();

    tapBeats(harness, differencesMs);

    expect(getRecommendation(harness)).toBe(expectedMs);
    expect(lastPlayer(harness).calls).toContain('destroy');
  });

  it('reports too few taps with only Retry and Cancel when the window ends', async () => {
    const harness = await openTapping();
    tapBeats(harness, Array<number>(6).fill(60));
    expect(getPhase(harness).kind).toBe('measuring');

    finishWindow(harness);

    const phase = getPhase(harness);
    expect(phase.kind).toBe('tooFew');
    expect(getCalibrationButtons(phase)).toEqual(['retry', 'cancel']);
  });

  it('adds no tap for a repeated key and ignores taps outside the window', async () => {
    const harness = await openTapping();

    tap(harness, getBeatTimeMs(0), true);
    tap(harness, CALIBRATION_TRACK.firstBeatTimeMs - 400);
    tap(harness, CALIBRATION_TRACK.windowEndTimeMs + 1);

    expect(getPhase(harness)).toMatchObject({ step: { taps: [] } });
    tap(harness, getBeatTimeMs(2) + 30);
    expect(getPhase(harness)).toMatchObject({
      step: {
        taps: [
          {
            beatIndex: 2,
            differenceMs: expect.closeTo(30, 3) as number,
          },
        ],
      },
    });
  });

  it('ignores taps before the track starts running', async () => {
    const harness = createHarness();
    await loadCalibration(harness);
    lastPlayer(harness).handlers.onReady();

    harness.controller.keyDown({
      code: 'KeyF',
      repeat: false,
      timeStamp: harness.clock.nowMs,
    });

    expect(getPhase(harness)).toMatchObject({ step: { kind: 'loading' } });
  });
});

describe('CalibrationController lane input', () => {
  it('counts a tap on any lane key, hits the note of that beat and lights the pressed lane', async () => {
    const harness = await openTapping();

    tap(harness, getBeatTimeMs(1) + 10, false, 'KeyD');

    expect(getPhase(harness)).toMatchObject({
      kind: 'measuring',
      step: { taps: [{ beatIndex: 1 }] },
    });
    expect(harness.pressedLanes).toEqual([0]);
    expect(harness.hitBeats).toEqual([1]);
    harness.controller.tick();
    const notes = requireDefined(harness.frames.at(-1), 'Missing frame', 0).notes;
    expect(notes.getNoteStatus(1)).toBe('hit');
    expect(notes.getNoteStatus(2)).toBe('pending');
  });

  it('ignores keys that belong to no lane while measuring', async () => {
    const harness = await openTapping();

    ['Space', 'ArrowRight', 'Enter'].forEach((code) => tap(harness, getBeatTimeMs(1), false, code));

    expect(getPhase(harness)).toMatchObject({ step: { taps: [] } });
    expect(harness.pressedLanes).toEqual([]);
    expect(harness.leaveCount()).toBe(0);
  });

  it.each(LANE_COUNTS)('uses the %sK lane keys of the settings', async (laneMode) => {
    const harness = await openMeasuring({
      ...DEFAULT_SETTINGS,
      laneMode,
    });
    moveClock(harness, getBeatTimeMs(0) - 200);
    harness.controller.tick();

    DEFAULT_SETTINGS.keyBindings[laneMode].forEach((code, beat) =>
      tap(harness, getBeatTimeMs(beat), false, code),
    );

    expect(harness.pressedLanes).toEqual(getLanes(laneMode));
  });

  it('draws notes with the saved offset but measures taps without it', async () => {
    const harness = await openMeasuring({
      ...DEFAULT_SETTINGS,
      inputOffsetMs: -60,
    });
    const songTimeMs = getBeatTimeMs(0) - 200;
    moveClock(harness, songTimeMs);
    harness.controller.tick();

    expect(requireDefined(harness.frames.at(-1), 'Missing frame', 0).songTimeMs).toBeCloseTo(
      songTimeMs - 60,
      3,
    );
    tapBeats(harness, Array<number>(12).fill(60));
    expect(getRecommendation(harness)).toBe(-60);
  });

  it('shows the first note from the top of the screen at the slowest speed', async () => {
    const harness = createHarness({
      ...DEFAULT_SETTINGS,
      scrollSpeedPxPerSecond: SETTINGS_LIMITS.scrollSpeedPxPerSecond.min,
    });
    await startCountdown(harness);

    harness.controller.tick();

    const { songTimeMs } = requireDefined(harness.frames[0], 'Missing frame', 0);
    expect(getBeatTimeMs(0) - songTimeMs).toBeGreaterThanOrEqual(secToMs(920 / 200) - 1);
  });
});

describe('CalibrationController result', () => {
  it('saves the recommendation only on Apply and leaves', async () => {
    const harness = await finishedHarness();
    expect(savedOffsets(harness)).toEqual([]);

    harness.controller.keyDown(ENTER_KEY);

    expect(savedOffsets(harness)).toEqual([-60]);
    expect(harness.leaveCount()).toBe(1);
  });

  it('keeps the offset on Cancel, Esc and Retry', async () => {
    const byCancel = await finishedHarness();
    click(byCancel, 'cancel');
    expect(byCancel.leaveCount()).toBe(1);

    const byEscape = await finishedHarness();
    byEscape.controller.keyDown(ESCAPE_KEY);
    expect(byEscape.leaveCount()).toBe(1);

    const byRetry = await finishedHarness();
    click(byRetry, 'retry');
    expect(getPhase(byRetry)).toMatchObject({
      kind: 'measuring',
      step: { kind: 'loading' },
    });
    expect(byRetry.apiLoads).toHaveLength(2);
    await loadCalibration(byRetry);
    expect(byRetry.players).toHaveLength(2);

    [byCancel, byEscape, byRetry].forEach((harness) => expect(savedOffsets(harness)).toEqual([]));
  });

  it('restarts the track from Retry while tapping', async () => {
    const harness = await openTapping();
    tapBeats(harness, [0, 0]);
    const firstPlayer = lastPlayer(harness);

    click(harness, 'retry');

    expect(firstPlayer.calls).toContain('destroy');
    expect(getPhase(harness)).toMatchObject({ step: { kind: 'loading' } });
    expect(harness.lastRender().hover).toBeNull();
    expect(harness.apiLoads).toHaveLength(2);

    await startMeasuring(harness);
    expect(harness.players).toHaveLength(2);
  });

  it('closes on Esc while measuring, destroys the player and leaves', async () => {
    const harness = await openTapping();

    harness.controller.keyDown(ESCAPE_KEY);

    expect(harness.leaveCount()).toBe(1);
    expect(lastPlayer(harness).calls).toContain('destroy');
  });

  it('moves the button focus with left and right and runs the focused button on Enter', async () => {
    const harness = await finishedHarness();

    harness.controller.keyDown({
      code: 'ArrowLeft',
      repeat: false,
      timeStamp: 0,
    });
    harness.controller.keyDown(ENTER_KEY);

    expect(harness.leaveCount()).toBe(1);
    expect(savedOffsets(harness)).toEqual([]);
  });
});

describe('CalibrationController failure', () => {
  const failures: readonly (readonly [string, (harness: Harness) => void])[] = [
    [
      'the player reports an error',
      (harness) => lastPlayer(harness).handlers.onError('unknown', 5),
    ],
    ['the player reports ended', (harness) => lastPlayer(harness).handlers.onStateChange('ended')],
    [
      'the playback stops running',
      (harness) => lastPlayer(harness).handlers.onStateChange('buffering'),
    ],
  ];

  it.each(failures)('discards the measurement when %s', async (_name, fail) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = await openTapping();
    tapBeats(harness, Array<number>(6).fill(60));

    fail(harness);
    harness.controller.tick();

    const phase = getPhase(harness);
    expect(phase.kind).toBe('failed');
    expect(getCalibrationButtons(phase)).toEqual(['retry', 'cancel']);
    expect(lastPlayer(harness).calls).toContain('destroy');
    tapBeats(harness, Array<number>(12).fill(60));
    finishWindow(harness);
    expect(getPhase(harness).kind).toBe('failed');
    click(harness, 'cancel');
    expect(savedOffsets(harness)).toEqual([]);
    vi.restoreAllMocks();
  });

  const preloadStates: readonly (readonly [string, readonly ('playing' | 'paused')[]])[] = [
    ['before the warm-up plays', []],
    ['while the warm-up is pausing', ['playing']],
    ['while the video buffers', ['playing', 'paused']],
  ];

  it.each(preloadStates)('fails when the player reports ended %s', async (_name, states) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = createHarness();
    await loadCalibration(harness);
    const { handlers, calls } = lastPlayer(harness);
    handlers.onReady();
    states.forEach((state) => handlers.onStateChange(state));

    handlers.onStateChange('ended');
    harness.controller.tick();

    const phase = getPhase(harness);
    expect(phase.kind).toBe('failed');
    expect(getCalibrationButtons(phase)).toEqual(['retry', 'cancel']);
    expect(calls).toContain('destroy');
    harness.clock.bufferedEndSec = msToSec(CALIBRATION_TRACK.windowEndTimeMs) + 1;
    harness.controller.tick();
    expect(getPhase(harness).kind).toBe('failed');
    expect(savedOffsets(harness)).toEqual([]);
    vi.restoreAllMocks();
  });

  it('fails when the preload times out', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = createHarness();
    await loadCalibration(harness);
    lastPlayer(harness).handlers.onReady();

    harness.clock.nowMs += secToMs(10) + 1;
    harness.controller.tick();
    harness.controller.tick();

    expect(getPhase(harness).kind).toBe('failed');
    expect(lastPlayer(harness).calls).toContain('destroy');
    vi.restoreAllMocks();
  });

  it('fails when the player API does not load and ignores a late load after closing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = createHarness();
    requireDefined(harness.apiLoads[0], 'API load was not requested', 0).reject(
      new Error('blocked'),
    );
    await flush();
    harness.controller.tick();
    expect(getPhase(harness).kind).toBe('failed');

    click(harness, 'retry');
    harness.controller.keyDown(ESCAPE_KEY);
    await loadCalibration(harness);

    expect(harness.players).toEqual([]);
    expect(savedOffsets(harness)).toEqual([]);
    vi.restoreAllMocks();
  });
});
