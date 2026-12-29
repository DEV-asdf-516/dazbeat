import type { PlaybackStatus } from '../../../audio/LeadInPlayback.js';
import { requireDefined } from '../../../invariant.js';
import { clamp, getDistance, isInRange, stepItem } from '../../../range.js';
import type { ListDirection } from '../../../range.js';
import { JUDGMENT_WINDOWS } from '../../../rhythm/judgment.js';
import { getNoteEntryPlaybackMs, getNoteTimeAtY } from '../../../rhythm/notePosition.js';
import type { LaneCount, TapNote } from '../../../rhythm/types.js';
import { SETTINGS_LIMITS } from '../../../storage/settings.js';
import type { Settings } from '../../../storage/settings.js';
import { DEMO_NOTE_LANES } from './demoNoteLanes.js';
import { JUDGE_LINE_Y_PX } from '../../ui/state/playfieldGeometry.js';

export const CALIBRATION_TRACK = {
  videoId: 'om1yJx9gJG0',
  beatPeriodMs: 628.256,
  firstBeatTimeMs: 1284.95,
  windowEndTimeMs: 23900,
} as const;
const REFERENCE_BEAT_COUNT = 36;
const BEAT_LOOKAHEAD_MS = 300;
const TAPPING_START_TIME_MS =
  CALIBRATION_TRACK.firstBeatTimeMs - CALIBRATION_TRACK.beatPeriodMs / 2;
export const CALIBRATION_TAP_COUNT = 16;
const WARM_UP_TAP_COUNT = 4;
const MIN_COUNTED_TAP_COUNT = 8;

export type CalibrationButton = 'retry' | 'cancel' | 'apply';

export interface CalibrationBeat {
  readonly index: number;
  readonly delayMs: number;
}

export interface CalibrationTap {
  readonly beatIndex: number;
  readonly differenceMs: number;
}

export type CalibrationStep =
  | { readonly kind: 'loading' }
  | {
      readonly kind: 'leadIn';
      readonly beat: CalibrationBeat | null;
    }
  | {
      readonly kind: 'tapping';
      readonly beat: CalibrationBeat | null;
      readonly taps: readonly CalibrationTap[];
    };

export type CalibrationPhase =
  | {
      readonly kind: 'measuring';
      readonly step: CalibrationStep;
    }
  | {
      readonly kind: 'result';
      readonly tapCount: number;
      readonly recommendedMs: number;
      readonly countedDifferencesMs: readonly number[];
      readonly meanDifferenceMs: number;
      readonly focus: CalibrationButton;
    }
  | { readonly kind: 'tooFew'; readonly focus: CalibrationButton }
  | { readonly kind: 'failed'; readonly focus: CalibrationButton };

export const CALIBRATION_START: CalibrationPhase = {
  kind: 'measuring',
  step: { kind: 'loading' },
};

const LOADING_BUTTONS: readonly CalibrationButton[] = ['cancel'];
const RESULT_BUTTONS: readonly CalibrationButton[] = ['retry', 'cancel', 'apply'];
const RETRY_BUTTONS: readonly CalibrationButton[] = ['retry', 'cancel'];
const NO_TAPS: readonly CalibrationTap[] = [];
const FAILED: CalibrationPhase = {
  kind: 'failed',
  focus: 'retry',
};
const TOO_FEW: CalibrationPhase = {
  kind: 'tooFew',
  focus: 'retry',
};

function getCalibrationBeatTimeMs(index: number): number {
  return CALIBRATION_TRACK.firstBeatTimeMs + index * CALIBRATION_TRACK.beatPeriodMs;
}

function getNextCalibrationBeatIndex(songTimeMs: number): number {
  const { firstBeatTimeMs, beatPeriodMs } = CALIBRATION_TRACK;
  return Math.max(0, Math.ceil((songTimeMs - firstBeatTimeMs) / beatPeriodMs));
}

export function getCalibrationNotes(laneCount: LaneCount): readonly TapNote[] {
  const pattern = DEMO_NOTE_LANES[laneCount];
  return Array.from({ length: REFERENCE_BEAT_COUNT }, (_, beatIndex) => ({
    type: 'tap',
    lane: requireDefined(pattern[beatIndex % pattern.length], 'Missing note lane', beatIndex),
    timeMs: getCalibrationBeatTimeMs(beatIndex),
  }));
}

export function getFirstNoteEntryMs({
  scrollSpeedPxPerSecond,
  inputOffsetMs,
}: Pick<Settings, 'scrollSpeedPxPerSecond' | 'inputOffsetMs'>): number {
  return getNoteEntryPlaybackMs(
    getCalibrationBeatTimeMs(0),
    getNoteTimeAtY(0, 0, JUDGE_LINE_Y_PX, scrollSpeedPxPerSecond),
    {
      renderMs: inputOffsetMs,
      chartMs: 0,
    },
  );
}

export function getCalibrationTaps(phase: CalibrationPhase): readonly CalibrationTap[] {
  return phase.kind === 'measuring' && phase.step.kind === 'tapping' ? phase.step.taps : NO_TAPS;
}

export function getShownTapCount(phase: CalibrationPhase): number | null {
  switch (phase.kind) {
    case 'measuring':
      return getCalibrationTaps(phase).length;
    case 'result':
      return phase.tapCount;
    case 'tooFew':
    case 'failed':
      return null;
  }
}

export function isBeatTapped(phase: CalibrationPhase, beatIndex: number): boolean {
  return getCalibrationTaps(phase).some((tap) => tap.beatIndex === beatIndex);
}

export function isCalibrationAdvancing(status: PlaybackStatus): boolean {
  return status.kind === 'countdown' || status.kind === 'running';
}

export function getCalibrationButtons(phase: CalibrationPhase): readonly CalibrationButton[] {
  switch (phase.kind) {
    case 'measuring':
      return phase.step.kind === 'loading' ? LOADING_BUTTONS : RETRY_BUTTONS;
    case 'result':
      return RESULT_BUTTONS;
    case 'tooFew':
    case 'failed':
      return RETRY_BUTTONS;
  }
}

export function moveCalibrationFocus(
  phase: CalibrationPhase,
  direction: ListDirection,
): CalibrationPhase {
  if (phase.kind === 'measuring') {
    return phase;
  }
  const focus = stepItem(getCalibrationButtons(phase), phase.focus, direction);
  return focus === phase.focus
    ? phase
    : {
        ...phase,
        focus,
      };
}

export function withCalibrationStatus(
  phase: CalibrationPhase,
  status: PlaybackStatus,
): CalibrationPhase {
  if (phase.kind !== 'measuring') {
    return phase;
  }
  switch (phase.step.kind) {
    case 'loading':
      return isCalibrationAdvancing(status)
        ? {
            ...phase,
            step: {
              kind: 'leadIn',
              beat: null,
            },
          }
        : phase;
    case 'leadIn':
      return phase;
    case 'tapping':
      return status.kind === 'running' ? phase : FAILED;
  }
}

export function failCalibration(phase: CalibrationPhase): CalibrationPhase {
  return phase.kind === 'measuring' ? FAILED : phase;
}

export function addCalibrationTap(phase: CalibrationPhase, songTimeMs: number): CalibrationPhase {
  const { firstBeatTimeMs, beatPeriodMs, windowEndTimeMs } = CALIBRATION_TRACK;
  if (
    phase.kind !== 'measuring' ||
    phase.step.kind !== 'tapping' ||
    !isInRange(songTimeMs, TAPPING_START_TIME_MS, windowEndTimeMs)
  ) {
    return phase;
  }
  const beatIndex = clamp(
    Math.round((songTimeMs - firstBeatTimeMs) / beatPeriodMs),
    0,
    REFERENCE_BEAT_COUNT - 1,
  );
  const taps = [
    ...phase.step.taps,
    {
      beatIndex,
      differenceMs: songTimeMs - getCalibrationBeatTimeMs(beatIndex),
    },
  ];
  return taps.length >= CALIBRATION_TAP_COUNT
    ? finishMeasuring(taps)
    : {
        ...phase,
        step: {
          ...phase.step,
          taps,
        },
      };
}

export function advanceCalibration(phase: CalibrationPhase, songTimeMs: number): CalibrationPhase {
  if (phase.kind !== 'measuring') {
    return phase;
  }
  const { step } = phase;
  switch (step.kind) {
    case 'loading':
      return phase;
    case 'leadIn': {
      const beat = getNextBeat(step.beat, songTimeMs);
      if (songTimeMs >= TAPPING_START_TIME_MS) {
        return {
          ...phase,
          step: {
            kind: 'tapping',
            beat,
            taps: [],
          },
        };
      }
      return withBeat(phase, step, beat);
    }
    case 'tapping': {
      if (songTimeMs >= CALIBRATION_TRACK.windowEndTimeMs) {
        return finishMeasuring(step.taps);
      }
      return withBeat(phase, step, getNextBeat(step.beat, songTimeMs));
    }
  }
}

function withBeat(
  phase: CalibrationPhase,
  step: Exclude<CalibrationStep, { readonly kind: 'loading' }>,
  beat: CalibrationBeat | null,
): CalibrationPhase {
  return beat === step.beat
    ? phase
    : {
        kind: 'measuring',
        step: {
          ...step,
          beat,
        },
      };
}

function getNextBeat(
  scheduled: CalibrationBeat | null,
  songTimeMs: number,
): CalibrationBeat | null {
  const index = getNextCalibrationBeatIndex(songTimeMs);
  const delayMs = getCalibrationBeatTimeMs(index) - songTimeMs;
  return index === scheduled?.index || index >= REFERENCE_BEAT_COUNT || delayMs > BEAT_LOOKAHEAD_MS
    ? scheduled
    : {
        index,
        delayMs,
      };
}

export function getCalibrationBeat(phase: CalibrationPhase): CalibrationBeat | null {
  return phase.kind === 'measuring' && phase.step.kind !== 'loading' ? phase.step.beat : null;
}

function finishMeasuring(taps: readonly CalibrationTap[]): CalibrationPhase {
  const warmedMs = taps.slice(WARM_UP_TAP_COUNT).map(({ differenceMs }) => differenceMs);
  if (warmedMs.length < MIN_COUNTED_TAP_COUNT) {
    return TOO_FEW;
  }
  const sortedMs = [...warmedMs].sort((a, b) => a - b);
  const middle = Math.floor(sortedMs.length / 2);
  const upperMs = requireDefined(sortedMs[middle], 'Missing median tap', middle);
  const medianMs =
    sortedMs.length % 2 === 1
      ? upperMs
      : (requireDefined(sortedMs[middle - 1], 'Missing median tap', middle - 1) + upperMs) / 2;
  const countedDifferencesMs = warmedMs.filter(
    (differenceMs) => getDistance(differenceMs, medianMs) <= JUDGMENT_WINDOWS.goodMs,
  );
  if (countedDifferencesMs.length < MIN_COUNTED_TAP_COUNT) {
    return TOO_FEW;
  }
  const meanDifferenceMs =
    countedDifferencesMs.reduce((sum, differenceMs) => sum + differenceMs, 0) /
    countedDifferencesMs.length;
  const { min, max, step } = SETTINGS_LIMITS.inputOffsetMs;
  const recommendedMs = clamp(Math.round(-meanDifferenceMs / step) * step, min, max) + 0;
  return {
    kind: 'result',
    tapCount: taps.length,
    recommendedMs,
    countedDifferencesMs,
    meanDifferenceMs,
    focus: 'apply',
  };
}
