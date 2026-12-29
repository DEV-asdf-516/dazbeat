import { filterChangedRegions } from '../../../changedRegions.js';
import type { StateReader } from '../../../changedRegions.js';
import type { ListDirection } from '../../../range.js';
import type { Lane } from '../../../rhythm/types.js';
import {
  getButtonView,
  hoverButton,
  pressButton,
  releaseButton,
  unhoverButton,
} from '../../ui/state/buttonPointer.js';
import type { ButtonHover, ButtonView } from '../../ui/state/buttonPointer.js';
import { readMenuAction } from '../../ui/state/menuAction.js';
import {
  CALIBRATION_START,
  getCalibrationBeat,
  getCalibrationButtons,
  getCalibrationTaps,
  getShownTapCount,
  isBeatTapped,
} from './calibration.js';
import type { CalibrationButton, CalibrationPhase } from './calibration.js';

export interface CalibrationScreenState {
  readonly kind: 'open';
  readonly phase: CalibrationPhase;
  readonly hover: ButtonHover<CalibrationButton> | null;
}

export const INITIAL_CALIBRATION_SCREEN: CalibrationScreenState = {
  kind: 'open',
  phase: CALIBRATION_START,
  hover: null,
};

export function updateCalibrationPhase(
  state: CalibrationScreenState,
  phase: CalibrationPhase,
): CalibrationScreenState {
  if (phase === state.phase) {
    return state;
  }
  const { hover } = state;
  const isHoverKept = hover !== null && getCalibrationButtons(phase).includes(hover.button);
  return {
    kind: 'open',
    phase,
    hover: isHoverKept ? hover : null,
  };
}

function withHover(
  state: CalibrationScreenState,
  hover: CalibrationScreenState['hover'],
): CalibrationScreenState {
  return hover === state.hover
    ? state
    : {
        ...state,
        hover,
      };
}

export function hoverCalibrationButton(
  state: CalibrationScreenState,
  button: CalibrationButton,
): CalibrationScreenState {
  return withHover(state, hoverButton(state.hover, button));
}

export function unhoverCalibrationButton(
  state: CalibrationScreenState,
  button: CalibrationButton,
): CalibrationScreenState {
  return withHover(state, unhoverButton(state.hover, button));
}

export function pressCalibrationButton(
  state: CalibrationScreenState,
  button: CalibrationButton,
): CalibrationScreenState {
  return withHover(state, pressButton(state.hover, button, true));
}

export function releaseCalibrationButton(
  state: CalibrationScreenState,
  button: CalibrationButton,
): CalibrationScreenState {
  return withHover(state, releaseButton(state.hover, button));
}

export type CalibrationKey =
  | { readonly kind: 'block' }
  | { readonly kind: 'tap'; readonly lane: Lane }
  | { readonly kind: 'focus'; readonly direction: ListDirection }
  | { readonly kind: 'press'; readonly button: CalibrationButton };

export function readCalibrationKey(
  phase: CalibrationPhase,
  laneKeys: readonly string[],
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): CalibrationKey {
  const action = readMenuAction(event);
  if (action === 'back') {
    return {
      kind: 'press',
      button: 'cancel',
    };
  }
  if (phase.kind === 'measuring') {
    const lane = laneKeys.indexOf(event.code);
    return lane === -1 || event.repeat
      ? { kind: 'block' }
      : {
          kind: 'tap',
          lane,
        };
  }
  switch (action) {
    case 'left':
    case 'right':
      return {
        kind: 'focus',
        direction: action === 'left' ? 'previous' : 'next',
      };
    case 'confirm':
      return {
        kind: 'press',
        button: phase.focus,
      };
    default:
      return { kind: 'block' };
  }
}

export type CalibrationChoice = { readonly state: CalibrationScreenState } & (
  { readonly kind: 'restart' | 'cancel' } | { readonly kind: 'apply'; readonly offsetMs: number }
);

export function chooseCalibrationButton(
  state: CalibrationScreenState,
  button: CalibrationButton,
): CalibrationChoice {
  switch (button) {
    case 'retry':
      return {
        kind: 'restart',
        state: updateCalibrationPhase(state, CALIBRATION_START),
      };
    case 'cancel':
      return {
        kind: 'cancel',
        state,
      };
    case 'apply':
      if (state.phase.kind !== 'result') {
        throw new Error(`Nothing to apply: ${state.phase.kind}`);
      }
      return {
        kind: 'apply',
        state,
        offsetMs: state.phase.recommendedMs,
      };
  }
}

export function findHitBeatIndex(
  previous: CalibrationPhase,
  next: CalibrationPhase,
): number | undefined {
  const beatIndex = getCalibrationTaps(next).at(-1)?.beatIndex;
  return beatIndex === undefined || isBeatTapped(previous, beatIndex) ? undefined : beatIndex;
}

export type CalibrationEffect =
  | { readonly kind: 'stopMeasuring' }
  | { readonly kind: 'startMeasuring' }
  | { readonly kind: 'beat'; readonly delayMs: number };

export function isCalibrationLoading(phase: CalibrationPhase): boolean {
  return phase.kind === 'measuring' && phase.step.kind === 'loading';
}

export function getCalibrationEffects(
  previous: CalibrationPhase,
  next: CalibrationPhase,
): readonly CalibrationEffect[] {
  const effects: CalibrationEffect[] = [];
  const isStarting = isCalibrationLoading(next) && !isCalibrationLoading(previous);
  if (previous.kind === 'measuring' && (isStarting || next.kind !== 'measuring')) {
    effects.push({ kind: 'stopMeasuring' });
  }
  if (isStarting) {
    effects.push({ kind: 'startMeasuring' });
  }
  const beat = getCalibrationBeat(next);
  if (beat !== null && beat !== getCalibrationBeat(previous)) {
    effects.push({
      kind: 'beat',
      delayMs: beat.delayMs,
    });
  }
  return effects;
}

export type CalibrationRegion = 'phase' | 'tapCount' | 'mvVisible' | 'buttons';

const REGION_SOURCES: Readonly<
  Record<CalibrationRegion, readonly StateReader<CalibrationScreenState>[]>
> = {
  phase: [(state) => (state.phase.kind === 'measuring' ? state.phase.step.kind : state.phase.kind)],
  tapCount: [(state) => getShownTapCount(state.phase)],
  mvVisible: [(state) => isCalibrationMvVisible(state.phase)],
  buttons: [
    (state) => getCalibrationButtons(state.phase),
    (state) => (state.phase.kind === 'measuring' ? null : state.phase.focus),
    (state) => state.hover,
  ],
};

export function getChangedCalibrationRegions(
  previous: CalibrationScreenState | null,
  next: CalibrationScreenState,
): readonly CalibrationRegion[] {
  return filterChangedRegions(REGION_SOURCES, previous, next);
}

export function isCalibrationMvVisible(phase: CalibrationPhase): boolean {
  return phase.kind === 'measuring' && phase.step.kind === 'tapping';
}

export function getCalibrationButtonViews({
  phase,
  hover,
}: CalibrationScreenState): Readonly<Record<CalibrationButton, ButtonView>> {
  const shown = getCalibrationButtons(phase);
  const focus = phase.kind === 'measuring' ? null : phase.focus;
  return {
    retry: getButtonView(hover, 'retry', shown.includes('retry'), focus === 'retry'),
    cancel: getButtonView(hover, 'cancel', shown.includes('cancel'), focus === 'cancel'),
    apply: getButtonView(hover, 'apply', shown.includes('apply'), focus === 'apply'),
  };
}
