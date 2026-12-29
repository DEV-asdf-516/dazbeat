import type { Language } from '../../../i18n/language.js';
import type { Lane } from '../../../rhythm/types.js';
import { DEFAULT_SETTINGS, SETTINGS_LIMITS, getAudibleVolume } from '../../../storage/settings.js';
import type { Settings, VolumeField } from '../../../storage/settings.js';
import { adjustSetting, assignKey, canAdjust, toggleMute } from './settingsAdjust.js';
import type { SettingsRow } from './settingsAdjust.js';
import { filterChangedRegions } from '../../../changedRegions.js';
import type { StateReader } from '../../../changedRegions.js';
import { requireDefined } from '../../../invariant.js';
import { cycleItem, getFraction } from '../../../range.js';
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
} from '../../app/controlsGuide.js';
import { getAccountPanelPointerKey } from '../../ui/state/accountIdentity.js';
import type { AccountPanelButton, SignInFailureButton } from '../../ui/state/accountIdentity.js';
import type { SignInFailure } from '../../app/accountState.js';
import type { ControlsButton, ControlsPanel } from '../../app/controlsGuide.js';
import { readMenuAction } from '../../ui/state/menuAction.js';
import { readKeyCapture } from './keyCapture.js';
import { formatRowValue } from './settingsRowView.js';
import type { SoundEffect } from '../../ui/state/soundEffect.js';

export type SettingsMode =
  | { readonly kind: 'browsing' }
  | { readonly kind: 'waitingKey'; readonly lane: Lane }
  | { readonly kind: 'confirmingReset' };

export type SettingsButton =
  | 'back'
  | 'resetEntry'
  | 'resetCancel'
  | 'resetAccept'
  | 'inputOffsetHelp'
  | 'mvModeHelp'
  | 'systemHelp'
  | ControlsButton
  | AccountPanelButton
  | SignInFailureButton
  | `keyBox:${number}`
  | `step:${number}:${ListDirection}`
  | `mute:${number}`;

export type SpeedSliderDrag =
  { readonly kind: 'idle' } | { readonly kind: 'dragging'; readonly pxPerSecond: number };

export type SettingsHover =
  { readonly kind: 'row'; readonly index: number } | ButtonHover<SettingsButton>;

export type PreviewRow = 'scrollSpeed' | 'inputOffset';

export type SettingsPreview =
  | { readonly kind: 'closed' }
  | { readonly kind: 'open'; readonly row: PreviewRow; readonly isPressedOutside: boolean };

export interface SettingsEditorState {
  readonly kind: 'open';
  readonly rows: readonly SettingsRow[];
  readonly settings: Settings;
  readonly rowIndex: number;
  readonly mode: SettingsMode;
  readonly hover: SettingsHover | null;
  readonly displayedLanguage: Language;
  readonly controls: ControlsPanel;
  readonly signInFailure: SignInFailure | 'none';
  readonly speedSlider: SpeedSliderDrag;
  readonly preview: SettingsPreview;
}

const BROWSING: SettingsMode = { kind: 'browsing' };
const SPEED_SLIDER_IDLE: SpeedSliderDrag = { kind: 'idle' };
const PREVIEW_CLOSED: SettingsPreview = { kind: 'closed' };
const STEP_DIRECTIONS: readonly ListDirection[] = ['previous', 'next'];

type RowButton =
  | { readonly kind: 'keyBox'; readonly index: number }
  | { readonly kind: 'step'; readonly index: number; readonly direction: ListDirection }
  | { readonly kind: 'mute'; readonly index: number };

export function getKeyBoxButton(index: number): SettingsButton {
  return `keyBox:${index}`;
}

export function getStepButton(index: number, direction: ListDirection): SettingsButton {
  return `step:${index}:${direction}`;
}

export function getMuteButton(index: number): SettingsButton {
  return `mute:${index}`;
}

export function createSettingsEditorState(
  rows: readonly SettingsRow[],
  settings: Settings,
  displayedLanguage: Language,
  focusedRow: SettingsRow['kind'] | null,
): SettingsEditorState {
  return {
    kind: 'open',
    rows,
    settings,
    rowIndex: focusedRow === null ? 0 : rows.findIndex(({ kind }) => kind === focusedRow),
    mode: BROWSING,
    hover: null,
    displayedLanguage,
    controls: 'closed',
    signInFailure: 'none',
    speedSlider: SPEED_SLIDER_IDLE,
    preview: PREVIEW_CLOSED,
  };
}

function isRowShown(row: SettingsRow, settings: Settings): boolean {
  return row.kind !== 'key' || row.lane < settings.laneMode;
}

export function isSpeedSliderShown(settings: Settings): boolean {
  return settings.scrollSpeedUnit === 'multiplier';
}

export type SettingsRowAppearance = 'selected' | 'emphasized' | 'normal';

export function getRowAppearance(state: SettingsEditorState, index: number): SettingsRowAppearance {
  if (index === state.rowIndex) {
    return 'selected';
  }
  return index === getHoveredRowIndex(state) ? 'emphasized' : 'normal';
}

function focusRow(state: SettingsEditorState, index: number): SettingsEditorState {
  getShownRow(state, index);
  return index === state.rowIndex
    ? state
    : withPreview(state, {
        ...state,
        rowIndex: index,
      });
}

export function hoverRow(state: SettingsEditorState, index: number): SettingsEditorState {
  return index === getHoveredRowIndex(state)
    ? state
    : {
        ...state,
        hover: {
          kind: 'row',
          index,
        },
      };
}

export function unhoverRow(state: SettingsEditorState, index: number): SettingsEditorState {
  return index === getHoveredRowIndex(state)
    ? {
        ...state,
        hover: null,
      }
    : state;
}

export function hoverSettingsButton(
  state: SettingsEditorState,
  button: SettingsButton,
): SettingsEditorState {
  return withHover(state, hoverButton(state.hover, button));
}

export function unhoverSettingsButton(
  state: SettingsEditorState,
  button: SettingsButton,
): SettingsEditorState {
  return leaveControlsButton(withHover(state, unhoverButton(state.hover, button)), button);
}

export function pressSettingsButton(
  state: SettingsEditorState,
  button: SettingsButton,
): SettingsEditorState {
  return withHover(state, pressButton(state.hover, button, isSettingsButtonEnabled(state, button)));
}

export function releaseSettingsButton(
  state: SettingsEditorState,
  button: SettingsButton,
): SettingsEditorState {
  return withHover(state, releaseButton(state.hover, button));
}

export function pointRowButton(
  state: SettingsEditorState,
  button: SettingsButton,
): SettingsEditorState {
  const rowButton = requireDefined(
    findRowButton(state, button),
    'Not a settings row button',
    button,
  );
  switch (rowButton.kind) {
    case 'keyBox':
      return startWaiting(state, rowButton.index);
    case 'step':
      return adjustRow(state, rowButton.index, rowButton.direction);
    case 'mute':
      return toggleRowMute(state, rowButton.index);
  }
}

export function moveFocus(
  state: SettingsEditorState,
  direction: ListDirection,
): SettingsEditorState {
  const shownIndexes = state.rows.flatMap((row, index) =>
    isRowShown(row, state.settings) ? [index] : [],
  );
  return focusRow(state, cycleItem(shownIndexes, state.rowIndex, direction));
}

export function adjustRow(
  state: SettingsEditorState,
  index: number,
  direction: ListDirection,
): SettingsEditorState {
  const settings = adjustSetting(
    state.settings,
    getShownRow(state, index),
    direction,
    state.displayedLanguage,
  );
  if (settings === state.settings && index === state.rowIndex) {
    return state;
  }
  return withPreview(
    state,
    settleHover({
      ...state,
      rowIndex: index,
      settings,
    }),
  );
}

export function pressSpeedSlider(
  state: SettingsEditorState,
  index: number,
  progress: number,
): SettingsEditorState {
  getShownRow(state, index);
  return showRowPreview({
    ...state,
    rowIndex: index,
    speedSlider: {
      kind: 'dragging',
      pxPerSecond: getSliderPxPerSecond(progress),
    },
  });
}

export function dragSpeedSlider(state: SettingsEditorState, progress: number): SettingsEditorState {
  if (state.speedSlider.kind !== 'dragging') {
    return state;
  }
  const pxPerSecond = getSliderPxPerSecond(progress);
  return pxPerSecond === state.speedSlider.pxPerSecond
    ? state
    : withPreview(state, {
        ...state,
        speedSlider: {
          kind: 'dragging',
          pxPerSecond,
        },
      });
}

export function releaseSpeedSlider(state: SettingsEditorState): SettingsEditorState {
  if (state.speedSlider.kind !== 'dragging') {
    return state;
  }
  return settleHover({
    ...state,
    speedSlider: SPEED_SLIDER_IDLE,
    settings: getShownSettings(state),
  });
}

function getSliderPxPerSecond(progress: number): number {
  const { min, max, step } = SETTINGS_LIMITS.scrollSpeedPxPerSecond;
  return min + Math.round((progress * (max - min)) / step) * step;
}

export function getShownSettings(state: SettingsEditorState): Settings {
  const { speedSlider, settings } = state;
  return speedSlider.kind === 'dragging' &&
    speedSlider.pxPerSecond !== settings.scrollSpeedPxPerSecond
    ? {
        ...settings,
        scrollSpeedPxPerSecond: speedSlider.pxPerSecond,
      }
    : settings;
}

function toggleRowMute(state: SettingsEditorState, index: number): SettingsEditorState {
  const row = getShownRow(state, index);
  if (row.kind !== 'volume') {
    throw new Error(`Only volume rows can be muted: ${row.kind}`);
  }
  return withPreview(
    state,
    settleHover({
      ...state,
      rowIndex: index,
      settings: toggleMute(state.settings, row.field),
    }),
  );
}

function startWaiting(state: SettingsEditorState, index: number): SettingsEditorState {
  const row = getShownRow(state, index);
  if (row.kind !== 'key') {
    return focusRow(state, index);
  }
  return withPreview(state, {
    ...state,
    rowIndex: index,
    mode: {
      kind: 'waitingKey',
      lane: row.lane,
    },
  });
}

function closePreview(state: SettingsEditorState): SettingsEditorState {
  return state.preview.kind === 'closed'
    ? state
    : {
        ...state,
        preview: PREVIEW_CLOSED,
      };
}

export function pressAroundPreview(
  state: SettingsEditorState,
  isPressedOutside: boolean,
): SettingsEditorState {
  return state.preview.kind === 'closed' || state.preview.isPressedOutside === isPressedOutside
    ? state
    : {
        ...state,
        preview: {
          ...state.preview,
          isPressedOutside,
        },
      };
}

export function releaseAroundPreview(
  state: SettingsEditorState,
  isReleasedOutside: boolean,
): SettingsEditorState {
  return state.preview.kind === 'open' && state.preview.isPressedOutside && isReleasedOutside
    ? closePreview(state)
    : pressAroundPreview(state, false);
}

export type OpenLanePreviewView =
  | {
      readonly kind: 'speed';
      readonly pxPerSecond: number;
    }
  | {
      readonly kind: 'offset';
      readonly pxPerSecond: number;
      readonly offsetMs: number;
    };

export type LanePreviewView = { readonly kind: 'closed' } | OpenLanePreviewView;

export function getLanePreviewView(state: SettingsEditorState): LanePreviewView {
  const { preview } = state;
  if (preview.kind === 'closed') {
    return preview;
  }
  const { scrollSpeedPxPerSecond: pxPerSecond, inputOffsetMs: offsetMs } = getShownSettings(state);
  return preview.row === 'scrollSpeed'
    ? {
        kind: 'speed',
        pxPerSecond,
      }
    : {
        kind: 'offset',
        pxPerSecond,
        offsetMs,
      };
}

function readPreviewValue(state: SettingsEditorState, row: PreviewRow): number {
  const shown = getShownSettings(state);
  return row === 'scrollSpeed' ? shown.scrollSpeedPxPerSecond : shown.inputOffsetMs;
}

function showRowPreview(state: SettingsEditorState): SettingsEditorState {
  const { kind } = getRow(state, state.rowIndex);
  return kind === 'scrollSpeed' || kind === 'inputOffset'
    ? {
        ...state,
        preview: {
          kind: 'open',
          row: kind,
          isPressedOutside: false,
        },
      }
    : closePreview(state);
}

function withPreview(
  previous: SettingsEditorState,
  next: SettingsEditorState,
): SettingsEditorState {
  const { kind } = getRow(next, next.rowIndex);
  if (
    (kind === 'scrollSpeed' || kind === 'inputOffset') &&
    readPreviewValue(previous, kind) !== readPreviewValue(next, kind)
  ) {
    return showRowPreview(next);
  }
  return next.rowIndex === previous.rowIndex ? next : closePreview(next);
}

export function requestReset(state: SettingsEditorState): SettingsEditorState {
  return {
    ...state,
    mode: { kind: 'confirmingReset' },
  };
}

function bindWaitingKey(state: SettingsEditorState, code: string): SettingsEditorState {
  const { mode } = state;
  if (mode.kind !== 'waitingKey') {
    throw new Error('No lane is waiting for a key');
  }
  const { lane } = mode;
  // 플레이 중 Tab 은 항상 MV 모드 전환이어야 하므로 레인 키로 받지 않는다.
  if (code === 'Tab') {
    return state;
  }
  const { keyBindings, laneMode } = state.settings;
  const keys = keyBindings[laneMode];
  if (code === 'Escape' || keys[lane] === code) {
    return {
      ...state,
      mode: BROWSING,
    };
  }
  return settleHover({
    ...state,
    mode: BROWSING,
    settings: {
      ...state.settings,
      keyBindings: {
        ...keyBindings,
        [laneMode]: assignKey(keys, lane, code),
      },
    },
  });
}

// 언어까지 기본값(브라우저 언어)으로 돌리면 읽지 못하는 언어로 바뀔 수 있어 언어는 남긴다.
export function confirmReset(state: SettingsEditorState): SettingsEditorState {
  if (state.mode.kind !== 'confirmingReset') {
    throw new Error('Reset is not being confirmed');
  }
  return settleHover({
    ...state,
    mode: BROWSING,
    hover: releaseResetDialogHover(state.hover),
    settings: {
      ...DEFAULT_SETTINGS,
      language: state.settings.language,
    },
  });
}

export function cancelPrompt(state: SettingsEditorState): SettingsEditorState {
  return {
    ...state,
    mode: BROWSING,
    hover: releaseResetDialogHover(state.hover),
  };
}

export type SettingsKeyResult =
  { readonly kind: 'pass' } | { readonly kind: 'state'; readonly state: SettingsEditorState };

export function readSettingsKey(
  state: SettingsEditorState,
  event: Pick<KeyboardEvent, 'code' | 'repeat'>,
): SettingsKeyResult {
  switch (state.mode.kind) {
    case 'waitingKey': {
      const code = readKeyCapture(event);
      return {
        kind: 'state',
        state: code === null ? state : bindWaitingKey(state, code),
      };
    }
    case 'confirmingReset':
      switch (readMenuAction(event)) {
        case 'confirm':
          return {
            kind: 'state',
            state: confirmReset(state),
          };
        case 'back':
          return {
            kind: 'state',
            state: cancelPrompt(state),
          };
        default:
          return {
            kind: 'state',
            state,
          };
      }
    case 'browsing':
      return { kind: 'pass' };
  }
}

export type RowOutcome =
  | { readonly kind: 'stay'; readonly state: SettingsEditorState }
  | { readonly kind: 'calibrate'; readonly state: SettingsEditorState };

export function enterRow(state: SettingsEditorState, index: number): RowOutcome {
  switch (getShownRow(state, index).kind) {
    case 'calibrate':
      return {
        kind: 'calibrate',
        state: focusRow(state, index),
      };
    case 'volume':
      return {
        kind: 'stay',
        state: toggleRowMute(state, index),
      };
    default:
      return {
        kind: 'stay',
        state: startWaiting(state, index),
      };
  }
}

export function pointRow(state: SettingsEditorState, index: number): RowOutcome {
  return state.mode.kind === 'browsing' && getShownRow(state, index).kind === 'calibrate'
    ? {
        kind: 'calibrate',
        state: focusRow(state, index),
      }
    : {
        kind: 'stay',
        state: applyPointer(state, (current) => showRowPreview(focusRow(current, index))),
      };
}

export type BackOutcome = { kind: 'leave' } | { kind: 'stay'; state: SettingsEditorState };

export function pressBack(state: SettingsEditorState): BackOutcome {
  return state.mode.kind === 'browsing'
    ? { kind: 'leave' }
    : {
        kind: 'stay',
        state: cancelPrompt(state),
      };
}

export function applyPointer(
  state: SettingsEditorState,
  transition: (state: SettingsEditorState) => SettingsEditorState,
): SettingsEditorState {
  return state.mode.kind === 'browsing' ? transition(state) : cancelPrompt(state);
}

export function withDisplayedLanguage(
  state: SettingsEditorState,
  language: Language,
): SettingsEditorState {
  return language === state.displayedLanguage
    ? state
    : settleHover({
        ...state,
        displayedLanguage: language,
      });
}

export type SettingsEffect =
  | { readonly kind: 'save'; readonly settings: Settings }
  | { readonly kind: 'backgroundVolume'; readonly settings: Settings }
  | { readonly kind: 'changeLanguage'; readonly language: Language }
  | { readonly kind: 'sound'; readonly sound: SoundEffect; readonly settings: Settings };

export function getSettingsEffects(
  previous: SettingsEditorState,
  next: SettingsEditorState,
): readonly SettingsEffect[] {
  const effects: SettingsEffect[] = [];
  if (next.settings !== previous.settings) {
    effects.push({
      kind: 'save',
      settings: next.settings,
    });
    // 이 화면에서도 메뉴 음악이 흐르므로 배경음 볼륨이 바뀌면 바로 반영한다.
    if (
      getAudibleVolume(next.settings, 'backgroundVolume') !==
      getAudibleVolume(previous.settings, 'backgroundVolume')
    ) {
      effects.push({
        kind: 'backgroundVolume',
        settings: next.settings,
      });
    }
    const { language } = next.settings;
    if (language !== null && language !== next.displayedLanguage) {
      effects.push({
        kind: 'changeLanguage',
        language,
      });
    }
  }
  // 키 이동과 클릭 모두 줄 포커스가 바뀌면 같은 효과음을 낸다.
  if (next.rowIndex !== previous.rowIndex) {
    effects.push({
      kind: 'sound',
      sound: 'menuFocus',
      settings: next.settings,
    });
  }
  const sound = getActionSound(previous, next);
  if (sound !== null) {
    effects.push({
      kind: 'sound',
      sound,
      settings: next.settings,
    });
  }
  return effects;
}

function getActionSound(
  previous: SettingsEditorState,
  next: SettingsEditorState,
): SoundEffect | null {
  if (next.settings !== previous.settings) {
    return 'click';
  }
  if (next.mode.kind !== previous.mode.kind) {
    return next.mode.kind === 'browsing' ? 'close' : 'click';
  }
  const isControlsOpen = isControlsPanelOpen(next);
  if (isControlsOpen !== isControlsPanelOpen(previous)) {
    return isControlsOpen ? 'click' : 'close';
  }
  if (
    next.controls !== previous.controls &&
    (next.controls === 'helpPinned' || previous.controls === 'helpPinned')
  ) {
    return 'click';
  }
  return null;
}

export function getWaitingLane(state: SettingsEditorState): Lane | null {
  return state.mode.kind === 'waitingKey' ? state.mode.lane : null;
}

export function isRowShownAt(state: SettingsEditorState, index: number): boolean {
  return isRowShown(getRow(state, index), state.settings);
}

export function getRowValue(state: SettingsEditorState, index: number): string {
  return formatRowValue(
    getRow(state, index),
    getShownSettings(state),
    state.displayedLanguage,
    getWaitingLane(state),
  );
}

export function getKeyBoxView(state: SettingsEditorState, index: number): ButtonView {
  return getButtonView(state.hover, getKeyBoxButton(index), true, index === state.rowIndex);
}

export function getStepView(
  state: SettingsEditorState,
  index: number,
  direction: ListDirection,
): ButtonView {
  return getButtonView(
    state.hover,
    getStepButton(index, direction),
    canAdjust(state.settings, getRow(state, index), direction, state.displayedLanguage),
    index === state.rowIndex,
  );
}

export type MuteToggleTone = 'focused' | 'audible' | 'muted';

export interface MuteToggleView {
  readonly isMuted: boolean;
  readonly tone: MuteToggleTone;
}

export function getMuteToggleView(state: SettingsEditorState, index: number): MuteToggleView {
  const isMuted = state.settings.mutedVolumes.includes(getVolumeField(state, index));
  if (index === state.rowIndex || isButtonHovered(state.hover, getMuteButton(index))) {
    return {
      isMuted,
      tone: 'focused',
    };
  }
  return {
    isMuted,
    tone: isMuted ? 'muted' : 'audible',
  };
}

export interface VolumeMeterView {
  readonly level: number;
  readonly levelCount: number;
  readonly isMuted: boolean;
}

export function getVolumeMeterView(state: SettingsEditorState, index: number): VolumeMeterView {
  const field = getVolumeField(state, index);
  const { min, max, step } = SETTINGS_LIMITS.volume;
  const levelCount = Math.round((max - min) / step);
  return {
    level: Math.round(getFraction(state.settings[field], min, max) * levelCount),
    levelCount,
    isMuted: state.settings.mutedVolumes.includes(field),
  };
}

export function getBackButtonView(state: SettingsEditorState): ButtonView {
  return getButtonView(state.hover, 'back', true, false);
}

export function getResetDialogButtonViews(state: SettingsEditorState): {
  readonly cancel: ButtonView;
  readonly accept: ButtonView;
} {
  const isConfirming = state.mode.kind === 'confirmingReset';
  return {
    cancel: getButtonView(state.hover, 'resetCancel', isConfirming, false),
    accept: getButtonView(state.hover, 'resetAccept', isConfirming, false),
  };
}

export function isResetEntryHovered(state: SettingsEditorState): boolean {
  return isButtonHovered(state.hover, 'resetEntry');
}

export type SettingsRegion =
  | 'title'
  | 'groups'
  | 'rowLabels'
  | 'rowControls'
  | 'selectedHalo'
  | 'waitingText'
  | 'controlsEntry'
  | 'accountButton'
  | 'resetDialog'
  | 'controls'
  | 'rowButtons'
  | 'backButton'
  | 'resetEntry'
  | 'resetButtons'
  | 'controlsClose'
  | 'controlsHelpCard'
  | 'controlsHelpButton'
  | 'inputOffsetHelp'
  | 'mvModeHelp'
  | 'systemHelp'
  | 'lanePreview'
  | 'signInFailure'
  | 'signInFailureButtons';

type SettingsReader = StateReader<SettingsEditorState>;

const readSettings: SettingsReader = (state) => state.settings;
const readRowIndex: SettingsReader = (state) => state.rowIndex;
const readHoveredRowIndex: SettingsReader = getHoveredRowIndex;
// hover 는 state 안 참조라 행 버튼 hover 가 바뀔 때만 다른 값이 된다.
const readRowButtonHover: SettingsReader = (state) =>
  state.hover?.kind === 'button' && findRowButton(state, state.hover.button) !== undefined
    ? state.hover
    : null;
const readBackHovered: SettingsReader = (state) => isButtonHovered(state.hover, 'back');
const readBackPressed: SettingsReader = (state) => isButtonPressed(state.hover, 'back');
const readResetEntryHovered: SettingsReader = (state) => isButtonHovered(state.hover, 'resetEntry');
const readCancelHovered: SettingsReader = (state) => isButtonHovered(state.hover, 'resetCancel');
const readCancelPressed: SettingsReader = (state) => isButtonPressed(state.hover, 'resetCancel');
const readAcceptHovered: SettingsReader = (state) => isButtonHovered(state.hover, 'resetAccept');
const readAcceptPressed: SettingsReader = (state) => isButtonPressed(state.hover, 'resetAccept');
const readEntryHovered: SettingsReader = (state) => isButtonHovered(state.hover, 'controlsEntry');
const readCloseHovered: SettingsReader = (state) => isButtonHovered(state.hover, 'controlsClose');
const readClosePressed: SettingsReader = (state) => isButtonPressed(state.hover, 'controlsClose');
const readMode: SettingsReader = (state) => state.mode;
const readSpeedSlider: SettingsReader = (state) => state.speedSlider;
const readDisplayedLanguage: SettingsReader = (state) => state.displayedLanguage;
const readIsConfirmingReset: SettingsReader = (state) => state.mode.kind === 'confirmingReset';

const REGION_SOURCES: Readonly<Record<SettingsRegion, readonly SettingsReader[]>> = {
  title: [readDisplayedLanguage],
  groups: [readDisplayedLanguage],
  rowLabels: [readSettings, readRowIndex, readHoveredRowIndex, readDisplayedLanguage],
  rowControls: [readSettings, readDisplayedLanguage, readMode, readSpeedSlider],
  selectedHalo: [readRowIndex],
  waitingText: [readMode, readDisplayedLanguage],
  controlsEntry: [readMode, readEntryHovered],
  accountButton: [(state) => getAccountPanelPointerKey(state.hover)],
  // 열림이 바뀔 때만 골라져야 확인 창 페이드가 열고 닫을 때만 돈다. 문구는 칠할 때의 언어로 번역한다.
  resetDialog: [readIsConfirmingReset],
  controls: [isControlsPanelOpen],
  // 조정 버튼의 활성은 설정과 표시 언어로, 테두리는 포커스 행으로 정해진다.
  rowButtons: [readRowButtonHover, readSettings, readDisplayedLanguage, readRowIndex],
  backButton: [readBackHovered, readBackPressed],
  resetEntry: [readResetEntryHovered],
  resetButtons: [readCancelHovered, readCancelPressed, readAcceptHovered, readAcceptPressed],
  controlsClose: [readCloseHovered, readClosePressed],
  controlsHelpCard: [isControlsHelpShown],
  controlsHelpButton: [(state) => getControlsHelpButtonView(state).appearance],
  // 이름 너비와 줄 자리는 rowLabels 가 칠하므로 도움말 hover 만 바뀌면 다른 줄 이름을 다시 그리지 않는다.
  inputOffsetHelp: [
    (state) => isButtonHovered(state.hover, 'inputOffsetHelp'),
    readDisplayedLanguage,
  ],
  mvModeHelp: [(state) => isButtonHovered(state.hover, 'mvModeHelp'), readDisplayedLanguage],
  systemHelp: [(state) => isButtonHovered(state.hover, 'systemHelp'), readDisplayedLanguage],
  lanePreview: [(state) => (state.preview.kind === 'open' ? state.preview.row : null)],
  signInFailure: [(state) => state.signInFailure],
  signInFailureButtons: [
    (state) => isButtonHovered(state.hover, 'signInFailureClose'),
    (state) => isButtonPressed(state.hover, 'signInFailureClose'),
  ],
};

export function getChangedRegions(
  previous: SettingsEditorState | null,
  next: SettingsEditorState,
): readonly SettingsRegion[] {
  return filterChangedRegions(REGION_SOURCES, previous, next);
}

// 숨긴 행은 POINTER_OUT 을 받지 못하므로 설정을 바꾸는 전이에서 그 행과 행 버튼의 hover 를 직접 해제한다.
// 설정이 바뀌어 비활성이 된 조정 버튼의 눌림도 함께 푼다.
function settleHover(state: SettingsEditorState): SettingsEditorState {
  const { hover } = state;
  if (hover === null) {
    return state;
  }
  if (hover.kind === 'row') {
    return isRowShownAt(state, hover.index) ? state : withHover(state, null);
  }
  const rowButton = findRowButton(state, hover.button);
  if (rowButton === undefined) {
    return state;
  }
  if (!isRowShownAt(state, rowButton.index)) {
    return withHover(state, null);
  }
  if (rowButton.kind !== 'step') {
    return state;
  }
  const row = getRow(state, rowButton.index);
  if (row.kind === 'scrollSpeed' && isSpeedSliderShown(state.settings)) {
    return withHover(state, null);
  }
  const canStep = canAdjust(state.settings, row, rowButton.direction, state.displayedLanguage);
  return canStep ? state : withHover(state, releaseButton(hover, hover.button));
}

// Phaser 는 숨긴 대상에 POINTER_OUT 을 보내지 않으므로 확인 창을 닫을 때 그 안 버튼의 hover 를 푼다.
function releaseResetDialogHover(hover: SettingsHover | null): SettingsHover | null {
  return unhoverButton(unhoverButton(hover, 'resetCancel'), 'resetAccept');
}

function withHover(state: SettingsEditorState, hover: SettingsHover | null): SettingsEditorState {
  return hover === state.hover
    ? state
    : {
        ...state,
        hover,
      };
}

function getHoveredRowIndex(state: SettingsEditorState): number | null {
  return state.hover?.kind === 'row' ? state.hover.index : null;
}

function findRowButton(state: SettingsEditorState, button: SettingsButton): RowButton | undefined {
  for (const index of state.rows.keys()) {
    if (button === getKeyBoxButton(index)) {
      return {
        kind: 'keyBox',
        index,
      };
    }
    if (button === getMuteButton(index)) {
      return {
        kind: 'mute',
        index,
      };
    }
    for (const direction of STEP_DIRECTIONS) {
      if (button !== getStepButton(index, direction)) {
        continue;
      }
      return {
        kind: 'step',
        index,
        direction,
      };
    }
  }
  return undefined;
}

function isSettingsButtonEnabled(state: SettingsEditorState, button: SettingsButton): boolean {
  switch (button) {
    case 'back':
    case 'resetEntry':
    case 'resetCancel':
    case 'resetAccept':
    case 'inputOffsetHelp':
    case 'mvModeHelp':
    case 'systemHelp':
    case 'controlsEntry':
    case 'controlsClose':
    case 'controlsBackdrop':
    case 'controlsHelp':
    case 'accountProfile':
    case 'accountSignIn':
    case 'signInFailureClose':
      return true;
  }
  const rowButton = requireDefined(findRowButton(state, button), 'Not a settings button', button);
  switch (rowButton.kind) {
    case 'keyBox':
    case 'mute':
      return true;
    case 'step':
      return canAdjust(
        state.settings,
        getRow(state, rowButton.index),
        rowButton.direction,
        state.displayedLanguage,
      );
  }
}

function getVolumeField(state: SettingsEditorState, index: number): VolumeField {
  const row = getRow(state, index);
  if (row.kind !== 'volume') {
    throw new Error(`Not a volume settings row: ${index}`);
  }
  return row.field;
}

function getRow(state: SettingsEditorState, index: number): SettingsRow {
  return requireDefined(state.rows[index], 'Invalid settings row index', index);
}

function getShownRow(state: SettingsEditorState, index: number): SettingsRow {
  const row = getRow(state, index);
  if (!isRowShown(row, state.settings)) {
    throw new Error(`Invalid settings row index: ${index} is hidden`);
  }
  return row;
}
