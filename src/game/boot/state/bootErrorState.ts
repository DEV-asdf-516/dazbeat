import { filterChangedRegions } from '../../../changedRegions.js';
import type { StateReader } from '../../../changedRegions.js';
import type { MaintenanceWindow } from '../../../maintenance.js';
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

export type BootErrorButton = 'retry';

export type BootFailure =
  { readonly kind: 'loadFailed' } | { readonly kind: 'maintenance'; readonly endsAtMs: number };

export interface BootErrorState {
  readonly kind: 'open';
  readonly failure: BootFailure;
  readonly hover: ButtonHover<BootErrorButton> | null;
}

export function getBootFailure(maintenance: MaintenanceWindow | null, nowMs: number): BootFailure {
  return maintenance !== null && maintenance.startsAtMs <= nowMs && nowMs < maintenance.endsAtMs
    ? {
        kind: 'maintenance',
        endsAtMs: maintenance.endsAtMs,
      }
    : { kind: 'loadFailed' };
}

export function createBootErrorState(failure: BootFailure): BootErrorState {
  return {
    kind: 'open',
    failure,
    hover: null,
  };
}

function withHover(state: BootErrorState, hover: BootErrorState['hover']): BootErrorState {
  return hover === state.hover
    ? state
    : {
        ...state,
        hover,
      };
}

export function hoverBootErrorButton(
  state: BootErrorState,
  button: BootErrorButton,
): BootErrorState {
  return withHover(state, hoverButton(state.hover, button));
}

export function unhoverBootErrorButton(
  state: BootErrorState,
  button: BootErrorButton,
): BootErrorState {
  return withHover(state, unhoverButton(state.hover, button));
}

export function pressBootErrorButton(
  state: BootErrorState,
  button: BootErrorButton,
): BootErrorState {
  return withHover(state, pressButton(state.hover, button, true));
}

export function releaseBootErrorButton(
  state: BootErrorState,
  button: BootErrorButton,
): BootErrorState {
  return withHover(state, releaseButton(state.hover, button));
}

export function getRetryButtonView(state: BootErrorState): ButtonView {
  return getButtonView(state.hover, 'retry', true, false);
}

export type BootErrorRegion = 'failure' | 'retryButton';

type BootErrorReader = StateReader<BootErrorState>;

const readRetryHovered: BootErrorReader = (state) => isButtonHovered(state.hover, 'retry');
const readRetryPressed: BootErrorReader = (state) => isButtonPressed(state.hover, 'retry');

const REGION_SOURCES: Readonly<Record<BootErrorRegion, readonly BootErrorReader[]>> = {
  failure: [(state) => state.failure],
  retryButton: [readRetryHovered, readRetryPressed],
};

export function getChangedRegions(
  previous: BootErrorState | null,
  next: BootErrorState,
): readonly BootErrorRegion[] {
  return filterChangedRegions(REGION_SOURCES, previous, next);
}
