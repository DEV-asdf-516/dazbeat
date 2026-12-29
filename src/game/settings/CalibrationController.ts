import { LeadInPlayback, getPreRollStartMs } from '../../audio/LeadInPlayback.js';
import type { PlaybackChange } from '../../audio/LeadInPlayback.js';
import { RhythmClock } from '../../audio/RhythmClock.js';
import { VideoPreload } from '../../audio/VideoPreload.js';
import type {
  PlaybackPlayer,
  PlaybackPlayerFactory,
  YouTubePlayerHandlers,
} from '../../audio/YouTubePlayer.js';
import { getPlaybackStartMs } from '../../rhythm/playTiming.js';
import type { GameplaySession } from '../../rhythm/GameplaySession.js';
import type { Lane } from '../../rhythm/types.js';
import type { LocalSave } from '../../storage/LocalSave.js';
import { getAudibleVolume } from '../../storage/settings.js';
import type { Settings } from '../../storage/settings.js';
import { getNoteTrailMs } from '../ui/state/noteAppearance.js';
import type { SoundEffect } from '../ui/state/soundEffect.js';
import {
  CALIBRATION_TRACK,
  addCalibrationTap,
  advanceCalibration,
  failCalibration,
  getFirstNoteEntryMs,
  isBeatTapped,
  isCalibrationAdvancing,
  moveCalibrationFocus,
  withCalibrationStatus,
} from './state/calibration.js';
import type { CalibrationButton } from './state/calibration.js';
import {
  INITIAL_CALIBRATION_SCREEN,
  chooseCalibrationButton,
  findHitBeatIndex,
  getCalibrationEffects,
  hoverCalibrationButton,
  pressCalibrationButton,
  readCalibrationKey,
  releaseCalibrationButton,
  unhoverCalibrationButton,
  updateCalibrationPhase,
} from './state/calibrationScreen.js';
import type { CalibrationChoice, CalibrationScreenState } from './state/calibrationScreen.js';

export type CalibrationNotes = Pick<GameplaySession, 'getNoteStatus'>;

export interface CalibrationScreen {
  render(previous: CalibrationScreenState | null, next: CalibrationScreenState): void;
  placeNotes(notes: CalibrationNotes, songTimeMs: number, trailMs: number): void;
  clearNotes(): void;
  pressLane(lane: Lane): void;
  hitNote(beatIndex: number): void;
  playBeat(delayMs: number): void;
  playSound(sound: SoundEffect): void;
  leave(): void;
}

export interface CalibrationPorts {
  readonly save: Pick<LocalSave, 'saveSettings'>;
  readonly players: PlaybackPlayerFactory;
  readonly now: () => number;
}

type CalibrationStage =
  | { readonly kind: 'loading' }
  | { readonly kind: 'created'; readonly player: PlaybackPlayer }
  | {
      readonly kind: 'preloading';
      readonly player: PlaybackPlayer;
      readonly preload: VideoPreload;
    }
  | {
      readonly kind: 'playing';
      readonly player: PlaybackPlayer;
      readonly playback: LeadInPlayback;
      readonly clock: RhythmClock;
    }
  | { readonly kind: 'loadFailed'; readonly cause: unknown }
  | {
      readonly kind: 'playFailed';
      readonly player: PlaybackPlayer;
      readonly cause: unknown;
    };

interface MeasuringRun {
  readonly kind: 'measuring';
  stage: CalibrationStage;
  shownSongTimeMs: number | null;
}

type CalibrationRun = { readonly kind: 'idle' } | MeasuringRun;

type ControllerState = CalibrationScreenState | { readonly kind: 'closed' };

const PLAYBACK_START_MS = getPlaybackStartMs(0);

const IDLE_RUN: CalibrationRun = { kind: 'idle' };

function failRun(run: MeasuringRun, cause: unknown): void {
  const { stage } = run;
  switch (stage.kind) {
    case 'loadFailed':
    case 'playFailed':
      return;
    case 'loading':
      run.stage = {
        kind: 'loadFailed',
        cause,
      };
      return;
    case 'created':
    case 'preloading':
    case 'playing':
      run.stage = {
        kind: 'playFailed',
        player: stage.player,
        cause,
      };
      return;
  }
}

function recordPlaybackChange(run: MeasuringRun, change: PlaybackChange): void {
  switch (change.kind) {
    case 'none':
    case 'status':
      return;
    case 'failed':
    case 'resyncFailed':
      failRun(run, `Calibration playback ${change.kind}`);
      return;
  }
}

export class CalibrationController {
  private state: ControllerState = INITIAL_CALIBRATION_SCREEN;
  private run: CalibrationRun = IDLE_RUN;
  private readonly laneKeys: readonly string[];
  private readonly notes: CalibrationNotes = {
    getNoteStatus: (beatIndex) => {
      const { state } = this;
      return state.kind === 'open' && isBeatTapped(state.phase, beatIndex) ? 'hit' : 'pending';
    },
  };

  constructor(
    private readonly ports: CalibrationPorts,
    private readonly screen: CalibrationScreen,
    private readonly settings: Settings,
  ) {
    this.laneKeys = settings.keyBindings[settings.laneMode];
  }

  start(): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.screen.render(null, state);
    this.startMeasuring();
  }

  keyDown(event: Pick<KeyboardEvent, 'code' | 'repeat' | 'timeStamp'>): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    const key = readCalibrationKey(state.phase, this.laneKeys, event);
    switch (key.kind) {
      case 'block':
        return;
      case 'tap': {
        const { run } = this;
        if (run.kind === 'idle') {
          return;
        }
        const { stage } = run;
        if (stage.kind !== 'playing') {
          return;
        }
        this.screen.pressLane(key.lane);
        const phase = addCalibrationTap(
          state.phase,
          stage.clock.getJudgmentTimeMs(event.timeStamp),
        );
        const hitBeatIndex = findHitBeatIndex(state.phase, phase);
        if (hitBeatIndex !== undefined) {
          this.screen.hitNote(hitBeatIndex);
        }
        this.apply(updateCalibrationPhase(state, phase));
        return;
      }
      case 'focus':
        this.apply(updateCalibrationPhase(state, moveCalibrationFocus(state.phase, key.direction)));
        return;
      case 'press': {
        const choice = chooseCalibrationButton(state, key.button);
        this.apply(choice.state);
        this.runChoice(choice);
        return;
      }
    }
  }

  pointerOver(button: CalibrationButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(hoverCalibrationButton(state, button));
  }

  pointerOut(button: CalibrationButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(unhoverCalibrationButton(state, button));
  }

  pointerDown(button: CalibrationButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    this.apply(pressCalibrationButton(state, button));
  }

  pointerUp(button: CalibrationButton): void {
    const { state } = this;
    if (state.kind === 'closed') {
      return;
    }
    const released = releaseCalibrationButton(state, button);
    if (released === state) {
      return;
    }
    const choice = chooseCalibrationButton(released, button);
    this.apply(choice.state);
    this.runChoice(choice);
  }

  tick(): void {
    const { run } = this;
    const { state } = this;
    if (run.kind === 'idle' || state.kind === 'closed') {
      return;
    }
    const { stage } = run;
    switch (stage.kind) {
      case 'loading':
      case 'created':
        return;
      case 'preloading':
        switch (stage.preload.tick()) {
          case 'ready': {
            const playback = new LeadInPlayback(stage.player, this.ports.now, {
              playbackStartMs: PLAYBACK_START_MS,
              preRollStartMs: getPreRollStartMs(
                PLAYBACK_START_MS,
                getFirstNoteEntryMs(this.settings),
              ),
              volume: getAudibleVolume(this.settings, 'musicVolume'),
            });
            run.stage = {
              kind: 'playing',
              player: stage.player,
              playback,
              clock: new RhythmClock(
                playback,
                {
                  judgmentMs: 0,
                  renderMs: this.settings.inputOffsetMs,
                },
                0,
                {
                  audioStartTimeSec: 0,
                  songStartMs: 0,
                },
              ),
            };
            return;
          }
          case 'timedOut':
            failRun(run, 'Calibration video preload timed out');
            return;
          case 'waiting':
            return;
        }
        return;
      case 'playing': {
        recordPlaybackChange(run, stage.playback.tick());
        if (run.stage.kind === 'playFailed') {
          return;
        }
        const { status } = stage.playback;
        const nowMs = this.ports.now();
        this.apply(
          updateCalibrationPhase(
            state,
            advanceCalibration(
              withCalibrationStatus(state.phase, status),
              stage.clock.getJudgmentTimeMs(nowMs),
            ),
          ),
        );
        if (this.run === run && isCalibrationAdvancing(status)) {
          const songTimeMs = stage.clock.getRenderTimeMs(nowMs);
          this.screen.placeNotes(
            this.notes,
            songTimeMs,
            getNoteTrailMs(run.shownSongTimeMs, songTimeMs),
          );
          run.shownSongTimeMs = songTimeMs;
        }
        return;
      }
      case 'loadFailed':
      case 'playFailed':
        console.error('Calibration playback failed', stage.cause);
        this.apply(updateCalibrationPhase(state, failCalibration(state.phase)));
        return;
    }
  }

  close(): void {
    this.stopMeasuring();
    this.state = { kind: 'closed' };
  }

  private runChoice(choice: CalibrationChoice): void {
    this.screen.playSound(choice.kind === 'cancel' ? 'close' : 'click');
    if (choice.kind === 'restart') {
      return;
    }
    if (choice.kind === 'apply') {
      try {
        this.ports.save.saveSettings({
          ...this.settings,
          inputOffsetMs: choice.offsetMs,
        });
      } catch (error) {
        console.error('Failed to save settings', error);
      }
    }
    this.screen.leave();
  }

  private startMeasuring(): void {
    const run: MeasuringRun = {
      kind: 'measuring',
      stage: { kind: 'loading' },
      shownSongTimeMs: null,
    };
    this.run = run;
    void this.ports.players.loadApi().then(
      () => {
        if (this.run !== run) {
          return;
        }
        try {
          run.stage = {
            kind: 'created',
            player: this.ports.players.create(
              CALIBRATION_TRACK.videoId,
              this.getPlayerHandlers(run),
            ),
          };
        } catch (error) {
          failRun(run, error);
        }
      },
      (error: unknown) => failRun(run, error),
    );
  }

  private getPlayerHandlers(run: MeasuringRun): YouTubePlayerHandlers {
    return {
      onReady: () => {
        const { stage } = run;
        if (stage.kind !== 'created') {
          return;
        }
        run.stage = {
          kind: 'preloading',
          player: stage.player,
          preload: new VideoPreload(stage.player, this.ports.now, {
            playbackStartMs: PLAYBACK_START_MS,
            preloadEndMs: CALIBRATION_TRACK.windowEndTimeMs,
          }),
        };
      },
      onStateChange: (playerState) => {
        if (playerState === 'ended') {
          failRun(run, 'Calibration video ended before measuring finished');
          return;
        }
        const { stage } = run;
        switch (stage.kind) {
          case 'preloading':
            stage.preload.handleStateChange(playerState);
            return;
          case 'playing':
            recordPlaybackChange(run, stage.playback.handleStateChange(playerState));
            return;
          default:
            return;
        }
      },
      onPositionReport: (positionSec) => {
        const { stage } = run;
        if (stage.kind === 'playing') {
          recordPlaybackChange(run, stage.playback.handlePositionReport(positionSec));
        }
      },
      onAutoplayBlocked: () => failRun(run, 'Calibration video autoplay was blocked'),
      onError: (kind, code) => failRun(run, `Calibration video error: ${kind} (${code})`),
    };
  }

  private stopMeasuring(): void {
    const { run } = this;
    if (run.kind === 'idle') {
      return;
    }
    this.run = IDLE_RUN;
    const { stage } = run;
    if (stage.kind === 'loading' || stage.kind === 'loadFailed') {
      return;
    }
    stage.player.destroy();
  }

  private apply(next: CalibrationScreenState): void {
    const previous = this.state;
    if (previous.kind === 'closed' || next === previous) {
      return;
    }
    this.state = next;
    for (const effect of getCalibrationEffects(previous.phase, next.phase)) {
      switch (effect.kind) {
        case 'stopMeasuring':
          this.stopMeasuring();
          this.screen.clearNotes();
          break;
        case 'startMeasuring':
          this.startMeasuring();
          break;
        case 'beat':
          this.screen.playBeat(effect.delayMs);
          break;
      }
    }
    this.screen.render(previous, next);
  }
}
