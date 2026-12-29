import { describe, expect, it } from 'vitest';
import type { SettingsRow } from '../../../../src/game/settings/state/settingsAdjust.js';
import type { SettingsEditorState } from '../../../../src/game/settings/state/settingsEditorState.js';
import {
  adjustRow,
  cancelPrompt,
  confirmReset,
  createSettingsEditorState,
  enterRow,
  pressAroundPreview,
  releaseAroundPreview,
  dragSpeedSlider,
  pressSpeedSlider,
  releaseSpeedSlider,
  getChangedRegions,
  getKeyBoxButton,
  getRowAppearance,
  getRowValue,
  getSettingsEffects,
  hoverRow,
  hoverSettingsButton,
  moveFocus,
  pointRow,
  pressBack,
  pressSettingsButton,
  readSettingsKey,
  requestReset,
  unhoverRow,
  unhoverSettingsButton,
  withDisplayedLanguage,
} from '../../../../src/game/settings/state/settingsEditorState.js';
import { getLanes } from '../../../../src/rhythm/lanes.js';
import { DEFAULT_SETTINGS } from '../../../../src/storage/settings.js';

const ROWS: readonly SettingsRow[] = [
  {
    kind: 'volume',
    field: 'backgroundVolume',
  },
  {
    kind: 'key',
    lane: 0,
  },
  {
    kind: 'key',
    lane: 1,
  },
];

// 0: 레인 모드, 1~6: 키 lane 0~5, 7: 노트 속도
const LANE_MODE_ROWS: readonly SettingsRow[] = [
  { kind: 'laneMode' },
  ...getLanes(6).map((lane): SettingsRow => ({
    kind: 'key',
    lane,
  })),
  { kind: 'scrollSpeed' },
];
const LANE_MODE_INDEX = 0;
const SCROLL_SPEED_INDEX = 7;

function initial() {
  return createSettingsEditorState(ROWS, DEFAULT_SETTINGS, 'ko', null);
}

function laneModeInitial() {
  return createSettingsEditorState(LANE_MODE_ROWS, DEFAULT_SETTINGS, 'ko', null);
}

function focusAt(state: SettingsEditorState, index: number): SettingsEditorState {
  return pointRow(state, index).state;
}

function waitAt(state: SettingsEditorState, index: number): SettingsEditorState {
  return enterRow(focusAt(state, index), index).state;
}

function pressKey(state: SettingsEditorState, code: string, isRepeat = false): SettingsEditorState {
  const result = readSettingsKey(state, {
    code,
    repeat: isRepeat,
  });
  if (result.kind !== 'state') {
    throw new Error('expected a state');
  }
  return result.state;
}

function keyRowIndex(lane: number): number {
  return lane + 1;
}

function toSixLanes(state: SettingsEditorState): SettingsEditorState {
  return adjustRow(adjustRow(state, LANE_MODE_INDEX, 'next'), LANE_MODE_INDEX, 'next');
}

function toFourLanes(state: SettingsEditorState): SettingsEditorState {
  return adjustRow(adjustRow(state, LANE_MODE_INDEX, 'previous'), LANE_MODE_INDEX, 'previous');
}

describe('moveFocus', () => {
  it('moves between rows', () => {
    expect(moveFocus(initial(), 'next').rowIndex).toBe(1);
  });

  it('wraps around at both ends', () => {
    const first = initial();
    const last = focusAt(first, ROWS.length - 1);
    expect(moveFocus(first, 'previous').rowIndex).toBe(ROWS.length - 1);
    expect(moveFocus(last, 'next').rowIndex).toBe(0);
  });
});

describe('pointRow', () => {
  it('returns the same state when the row is already focused', () => {
    const state = initial();
    expect(focusAt(state, 0)).toBe(state);
  });
});

describe('adjustRow', () => {
  it('focuses the adjusted row and changes its setting', () => {
    const state = adjustRow(focusAt(initial(), 1), 0, 'previous');
    expect(state.rowIndex).toBe(0);
    expect(state.settings.backgroundVolume).toBe(0.9);
  });

  it('returns the same state when nothing can change', () => {
    const state = initial();
    expect(adjustRow(state, 0, 'next')).toBe(state);
  });

  it('only moves focus on a key row', () => {
    const state = adjustRow(initial(), 1, 'next');
    expect(state.rowIndex).toBe(1);
    expect(state.settings).toBe(DEFAULT_SETTINGS);
  });
});

describe('enterRow', () => {
  it('waits for the lane of a key row', () => {
    const state = waitAt(initial(), 2);
    expect(state.mode).toEqual({
      kind: 'waitingKey',
      lane: 1,
    });
    expect(state.mode.kind).toBe('waitingKey');
  });

  it('only focuses a non-key row', () => {
    const state = focusAt(languageInitial(), LANGUAGE_INDEX);
    expect(enterRow(state, LANGUAGE_INDEX).state).toBe(state);
  });
});

describe('readSettingsKey', () => {
  it('binds a new key to the waiting lane and goes back to browsing', () => {
    const state = pressKey(waitAt(initial(), 1), 'KeyA');
    expect(state.settings.keyBindings[4]).toEqual(['KeyA', 'KeyF', 'KeyJ', 'KeyK']);
    expect(state.mode).toEqual({ kind: 'browsing' });
  });

  it('swaps with the lane that already uses the key', () => {
    const state = pressKey(waitAt(initial(), 1), 'KeyF');
    expect(state.settings.keyBindings[4]).toEqual(['KeyF', 'KeyD', 'KeyJ', 'KeyK']);
  });

  it('keeps the settings and stops waiting for the key the lane already uses', () => {
    const state = pressKey(waitAt(initial(), 1), 'KeyD');
    expect(state.settings).toBe(DEFAULT_SETTINGS);
    expect(state.mode).toEqual({ kind: 'browsing' });
  });

  it('takes a repeated key while waiting without changing the state', () => {
    const waiting = waitAt(initial(), 1);
    expect(pressKey(waiting, 'KeyA', true)).toBe(waiting);
  });

  it('stops waiting on Escape without binding', () => {
    const state = pressKey(waitAt(initial(), 1), 'Escape');
    expect(state.settings).toBe(DEFAULT_SETTINGS);
    expect(state.mode).toEqual({ kind: 'browsing' });
  });

  it('takes Tab while waiting without changing the state', () => {
    const waiting = waitAt(initial(), 1);
    expect(pressKey(waiting, 'Tab')).toBe(waiting);
  });

  it('resets to the defaults but keeps the language on Enter while confirming', () => {
    const changed = pressKey(waitAt(adjustRow(initial(), 0, 'previous'), 1), 'KeyA');
    const confirming = requestReset({
      ...changed,
      settings: {
        ...changed.settings,
        language: 'ja',
      },
    });
    const state = pressKey(confirming, 'Enter');
    expect(state.settings).toEqual({
      ...DEFAULT_SETTINGS,
      language: 'ja',
    });
    expect(state.mode).toEqual({ kind: 'browsing' });
  });

  it('keeps the settings on Escape while confirming', () => {
    const confirming = requestReset(adjustRow(initial(), 0, 'previous'));
    const state = pressKey(confirming, 'Escape');
    expect(state.settings).toBe(confirming.settings);
    expect(state.mode).toEqual({ kind: 'browsing' });
  });

  it('takes other keys while confirming without changing the state', () => {
    const confirming = requestReset(initial());
    expect(pressKey(confirming, 'KeyA')).toBe(confirming);
  });

  it('passes keys while browsing', () => {
    expect(
      readSettingsKey(initial(), {
        code: 'Enter',
        repeat: false,
      }),
    ).toEqual({ kind: 'pass' });
  });
});

describe('getRowAppearance', () => {
  it('selects the focused row and emphasizes the hovered row only', () => {
    const state = hoverRow(focusAt(initial(), 1), 2);
    expect(getRowAppearance(state, 1)).toBe('selected');
    expect(getRowAppearance(state, 2)).toBe('emphasized');
    expect(getRowAppearance(state, 0)).toBe('normal');
  });
});

describe('pointRow while a key is awaited', () => {
  it('only cancels waiting instead of moving the focus', () => {
    const state = pointRow(waitAt(initial(), 1), 2).state;
    expect(state.mode.kind).not.toBe('waitingKey');
    expect(state.rowIndex).toBe(1);
  });
});

describe('pressBack', () => {
  it('leaves when not waiting', () => {
    expect(pressBack(initial())).toEqual({ kind: 'leave' });
  });

  it('stays and only cancels waiting while waiting for a key', () => {
    const waiting = waitAt(initial(), 1);
    const outcome = pressBack(waiting);
    if (outcome.kind !== 'stay') {
      throw new Error('expected to stay');
    }
    expect(outcome.state.mode.kind).not.toBe('waitingKey');
    expect(outcome.state.rowIndex).toBe(1);
    expect(outcome.state.settings).toBe(waiting.settings);
  });
});

describe('reset', () => {
  const changed = () => pressKey(waitAt(adjustRow(initial(), 0, 'previous'), 1), 'KeyA');

  it('asks for confirmation without changing settings', () => {
    const state = changed();
    const confirming = requestReset(state);
    expect(confirming.mode).toEqual({ kind: 'confirmingReset' });
    expect(confirming.settings).toBe(state.settings);
  });

  it('restores the defaults but keeps the language when confirmed', () => {
    const state = {
      ...changed(),
      settings: {
        ...changed().settings,
        language: 'ja' as const,
      },
    };
    const reset = confirmReset(requestReset(state));
    expect(reset.settings).toEqual({
      ...DEFAULT_SETTINGS,
      language: 'ja',
    });
    expect(reset.mode).toEqual({ kind: 'browsing' });
  });

  it.each([
    ['cancel', cancelPrompt],
    [
      'back',
      (state: SettingsEditorState) => {
        const outcome = pressBack(state);
        if (outcome.kind !== 'stay') {
          throw new Error('expected to stay');
        }
        return outcome.state;
      },
    ],
  ])('keeps the settings on %s', (_, close) => {
    const state = changed();
    const closed = close(requestReset(state));
    expect(closed.settings).toBe(state.settings);
    expect(closed.mode).toEqual({ kind: 'browsing' });
  });
});

describe('lane mode', () => {
  it('steps the lane mode from 4 to 6 and stops at 6', () => {
    const five = adjustRow(laneModeInitial(), LANE_MODE_INDEX, 'next');
    expect(five.settings.laneMode).toBe(5);
    const six = adjustRow(five, LANE_MODE_INDEX, 'next');
    expect(six.settings.laneMode).toBe(6);
    expect(adjustRow(six, LANE_MODE_INDEX, 'next')).toBe(six);
  });

  it.each([
    [4, 0],
    [5, 1],
    [6, 2],
  ])('shows %s key rows', (laneCount, steps) => {
    let state = laneModeInitial();
    for (let step = 0; step < steps; step += 1) {
      state = adjustRow(state, LANE_MODE_INDEX, 'next');
    }
    const keyRows = new Set<number>();
    for (
      let focused = moveFocus(state, 'next');
      focused.rowIndex !== SCROLL_SPEED_INDEX;
      focused = moveFocus(focused, 'next')
    ) {
      keyRows.add(focused.rowIndex);
    }
    expect(keyRows.size).toBe(laneCount);
  });

  it('keeps focus on the lane mode row when the mode changes', () => {
    expect(toSixLanes(laneModeInitial()).rowIndex).toBe(LANE_MODE_INDEX);
  });

  it('skips hidden key rows when moving focus', () => {
    const lastKey = focusAt(laneModeInitial(), keyRowIndex(3));
    const next = moveFocus(lastKey, 'next');
    expect(next.rowIndex).toBe(SCROLL_SPEED_INDEX);
    expect(moveFocus(next, 'previous').rowIndex).toBe(keyRowIndex(3));
  });

  it('wraps past hidden rows to the first row when only hidden rows follow', () => {
    const rows: readonly SettingsRow[] = LANE_MODE_ROWS.slice(0, SCROLL_SPEED_INDEX);
    const lastKey = focusAt(
      createSettingsEditorState(rows, DEFAULT_SETTINGS, 'ko', null),
      keyRowIndex(3),
    );
    expect(moveFocus(lastKey, 'next').rowIndex).toBe(0);
  });

  it('binds the sixth lane key in 6K and keeps the other modes', () => {
    const six = toSixLanes(laneModeInitial());
    const state = pressKey(waitAt(six, keyRowIndex(5)), 'KeyA');
    expect(state.settings.keyBindings[6]).toEqual(['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyA']);
    expect(state.settings.keyBindings[4]).toBe(DEFAULT_SETTINGS.keyBindings[4]);
    expect(state.settings.keyBindings[5]).toBe(DEFAULT_SETTINGS.keyBindings[5]);
  });

  it('swaps with the lane that already uses the key within the mode', () => {
    const six = toSixLanes(laneModeInitial());
    const state = pressKey(waitAt(six, keyRowIndex(5)), 'KeyS');
    expect(state.settings.keyBindings[6]).toEqual(['KeyL', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyS']);
  });

  it('accepts a key used by another mode without swapping', () => {
    const six = toSixLanes(laneModeInitial());
    const state = pressKey(waitAt(six, keyRowIndex(0)), 'Space');
    expect(state.settings.keyBindings[6]).toEqual([
      'Space',
      'KeyD',
      'KeyF',
      'KeyJ',
      'KeyK',
      'KeyL',
    ]);
  });

  it('keeps the keys of each mode after switching 4K to 6K and back', () => {
    const four = pressKey(waitAt(laneModeInitial(), keyRowIndex(0)), 'KeyQ');
    const six = pressKey(waitAt(toSixLanes(four), keyRowIndex(5)), 'KeyP');
    const back = toFourLanes(six);
    expect(back.settings.laneMode).toBe(4);
    expect(back.settings.keyBindings[4]).toEqual(['KeyQ', 'KeyF', 'KeyJ', 'KeyK']);
    expect(back.settings.keyBindings[6]).toEqual(['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyP']);
  });

  it('cancels with Escape and ignores Tab in 6K', () => {
    const waiting = waitAt(toSixLanes(laneModeInitial()), keyRowIndex(5));
    expect(pressKey(waiting, 'Tab')).toBe(waiting);
    const cancelled = pressKey(waiting, 'Escape');
    expect(cancelled.mode.kind).not.toBe('waitingKey');
    expect(cancelled.settings).toBe(waiting.settings);
  });
});

describe('hover', () => {
  it('hovers a row without changing focus or mode', () => {
    const waiting = waitAt(initial(), 1);
    const state = hoverRow(waiting, 2);
    expect(state.hover).toEqual({
      kind: 'row',
      index: 2,
    });
    expect(state.rowIndex).toBe(1);
    expect(state.mode).toBe(waiting.mode);
  });

  it('returns the same state for the hovered row and for unhovering another row', () => {
    const state = hoverRow(initial(), 2);
    expect(hoverRow(state, 2)).toBe(state);
    expect(unhoverRow(state, 1)).toBe(state);
    expect(unhoverRow(state, 2).hover).toBeNull();
  });

  it('releases the hover of a key row hidden by fewer lanes', () => {
    const six = hoverRow(toSixLanes(laneModeInitial()), keyRowIndex(5));
    const five = adjustRow(six, LANE_MODE_INDEX, 'previous');
    expect(five.settings.laneMode).toBe(5);
    expect(five.hover).toBeNull();
  });

  it('releases the hover of the key box of a row hidden by fewer lanes', () => {
    const six = hoverSettingsButton(toSixLanes(laneModeInitial()), getKeyBoxButton(keyRowIndex(5)));
    expect(adjustRow(six, LANE_MODE_INDEX, 'previous').hover).toBeNull();
  });

  it('keeps the hover of a row that stays shown', () => {
    const six = hoverRow(toSixLanes(laneModeInitial()), keyRowIndex(4));
    expect(adjustRow(six, LANE_MODE_INDEX, 'previous').hover).toBe(six.hover);
  });
});

// 0: 배경음 볼륨, 1: 언어
const LANGUAGE_ROWS: readonly SettingsRow[] = [
  {
    kind: 'volume',
    field: 'backgroundVolume',
  },
  { kind: 'language' },
];
const LANGUAGE_INDEX = 1;

function languageInitial() {
  return createSettingsEditorState(LANGUAGE_ROWS, DEFAULT_SETTINGS, 'ko', null);
}

describe('getSettingsEffects', () => {
  it('has no effects when only the hover changes', () => {
    const state = initial();
    expect(getSettingsEffects(state, hoverRow(state, 1))).toEqual([]);
  });

  it('saves, applies the background volume and then plays the focus sound when another row is adjusted', () => {
    const state = focusAt(initial(), 1);
    const next = adjustRow(state, 0, 'previous');
    expect(getSettingsEffects(state, next)).toEqual([
      {
        kind: 'save',
        settings: next.settings,
      },
      {
        kind: 'backgroundVolume',
        settings: next.settings,
      },
      {
        kind: 'sound',
        sound: 'menuFocus',
        settings: next.settings,
      },
      {
        kind: 'sound',
        sound: 'click',
        settings: next.settings,
      },
    ]);
  });

  it('saves and changes the language when the language changes', () => {
    const state = focusAt(languageInitial(), LANGUAGE_INDEX);
    const next = adjustRow(state, LANGUAGE_INDEX, 'next');
    expect(getSettingsEffects(state, next)).toEqual([
      {
        kind: 'save',
        settings: next.settings,
      },
      {
        kind: 'changeLanguage',
        language: 'ja',
      },
      {
        kind: 'sound',
        sound: 'click',
        settings: next.settings,
      },
    ]);
  });

  it('does not change the language that is already displayed', () => {
    const state = focusAt(languageInitial(), LANGUAGE_INDEX);
    const next = withDisplayedLanguage(adjustRow(state, LANGUAGE_INDEX, 'next'), 'ja');
    expect(getSettingsEffects(state, next).map(({ kind }) => kind)).toEqual(['save', 'sound']);
  });
});

describe('getChangedRegions', () => {
  it('redraws every region for the first render', () => {
    expect(getChangedRegions(null, initial())).toEqual([
      'title',
      'groups',
      'rowLabels',
      'rowControls',
      'selectedHalo',
      'waitingText',
      'controlsEntry',
      'accountButton',
      'resetDialog',
      'controls',
      'rowButtons',
      'backButton',
      'resetEntry',
      'resetButtons',
      'controlsClose',
      'controlsHelpCard',
      'controlsHelpButton',
      'inputOffsetHelp',
      'mvModeHelp',
      'systemHelp',
      'lanePreview',
      'signInFailure',
      'signInFailureButtons',
    ]);
  });

  it('redraws only the controls when only the controls open', () => {
    const state = initial();
    expect(
      getChangedRegions(state, {
        ...state,
        controls: 'open',
      }),
    ).toEqual(['controls']);
  });

  it('redraws only the row labels when the hover changes', () => {
    const state = initial();
    expect(getChangedRegions(state, hoverRow(state, 1))).toEqual(['rowLabels']);
  });

  it('redraws the rows, and the focus star only when the adjusted row was not focused', () => {
    expect(getChangedRegions(initial(), adjustRow(initial(), 0, 'previous'))).toEqual([
      'rowLabels',
      'rowControls',
      'rowButtons',
    ]);
    const state = focusAt(initial(), 1);
    expect(getChangedRegions(state, adjustRow(state, 0, 'previous'))).toEqual([
      'rowLabels',
      'rowControls',
      'selectedHalo',
      'rowButtons',
    ]);
  });

  it('redraws the speakers with the rows when a volume is muted', () => {
    expect(getChangedRegions(initial(), enterRow(initial(), 0).state)).toEqual([
      'rowLabels',
      'rowControls',
      'rowButtons',
    ]);
  });

  it('redraws the controls and the waiting text while waiting for a key', () => {
    const state = focusAt(initial(), 1);
    expect(getChangedRegions(state, enterRow(state, 1).state)).toEqual([
      'rowControls',
      'waitingText',
      'controlsEntry',
    ]);
  });

  it('redraws every text region but the reset dialog when the displayed language changes', () => {
    const state = initial();
    expect(getChangedRegions(state, withDisplayedLanguage(state, 'ja'))).toEqual([
      'title',
      'groups',
      'rowLabels',
      'rowControls',
      'waitingText',
      'rowButtons',
      'inputOffsetHelp',
      'mvModeHelp',
      'systemHelp',
    ]);
  });

  it('redraws only the input offset help when its hover changes', () => {
    const state = initial();
    const hovered = hoverSettingsButton(state, 'inputOffsetHelp');

    expect(getChangedRegions(state, hovered)).toEqual(['inputOffsetHelp']);
    expect(getChangedRegions(hovered, unhoverSettingsButton(hovered, 'inputOffsetHelp'))).toEqual([
      'inputOffsetHelp',
    ]);
    const back = hoverSettingsButton(state, 'back');
    expect(getChangedRegions(state, back)).not.toContain('inputOffsetHelp');
    expect(getChangedRegions(state, back)).not.toContain('rowLabels');
  });

  it('redraws only the MV mode help when its hover changes', () => {
    const state = initial();
    const hovered = hoverSettingsButton(state, 'mvModeHelp');

    expect(getChangedRegions(state, hovered)).toEqual(['mvModeHelp']);
    expect(getChangedRegions(hovered, unhoverSettingsButton(hovered, 'mvModeHelp'))).toEqual([
      'mvModeHelp',
    ]);
    const inputOffsetHovered = hoverSettingsButton(state, 'inputOffsetHelp');
    expect(getChangedRegions(state, inputOffsetHovered)).not.toContain('mvModeHelp');
  });

  it('redraws only the hovered button when the hover changes between buttons', () => {
    const state = hoverSettingsButton(initial(), 'back');
    expect(getChangedRegions(initial(), state)).toEqual(['backButton']);
    expect(getChangedRegions(state, hoverSettingsButton(state, getKeyBoxButton(1)))).toEqual([
      'rowButtons',
      'backButton',
    ]);
    expect(getChangedRegions(state, pressSettingsButton(state, 'back'))).toEqual(['backButton']);
  });

  it('redraws the reset dialog when it opens and closes', () => {
    const state = initial();
    const confirming = requestReset(state);
    expect(getChangedRegions(state, confirming)).toContain('resetDialog');
    expect(getChangedRegions(confirming, cancelPrompt(confirming))).toContain('resetDialog');
  });

  it('does not redraw the reset dialog when only the displayed language changes while confirming', () => {
    const confirming = requestReset(initial());
    expect(getChangedRegions(confirming, withDisplayedLanguage(confirming, 'ja'))).not.toContain(
      'resetDialog',
    );
  });
});

describe('accuracy display row', () => {
  function accuracyInitial() {
    return createSettingsEditorState([{ kind: 'accuracyDisplay' }], DEFAULT_SETTINGS, 'ko', null);
  }

  it('starts off and shows OFF', () => {
    const state = accuracyInitial();
    expect(state.settings.isAccuracyShown).toBe(false);
    expect(getRowValue(state, 0)).toBe('OFF');
  });

  it('turns on with next, saves and shows ON, and stays on for another next', () => {
    const state = accuracyInitial();
    const on = adjustRow(state, 0, 'next');
    expect(on.settings.isAccuracyShown).toBe(true);
    expect(getRowValue(on, 0)).toBe('ON');
    expect(getSettingsEffects(state, on)).toContainEqual({
      kind: 'save',
      settings: on.settings,
    });
    expect(adjustRow(on, 0, 'next')).toBe(on);
  });

  it('turns off with previous and stays off for another previous', () => {
    const on = adjustRow(accuracyInitial(), 0, 'next');
    const off = adjustRow(on, 0, 'previous');
    expect(off.settings.isAccuracyShown).toBe(false);
    expect(getRowValue(off, 0)).toBe('OFF');
    expect(adjustRow(off, 0, 'previous')).toBe(off);
  });

  it('turns off on reset', () => {
    const on = adjustRow(accuracyInitial(), 0, 'next');
    expect(confirmReset(requestReset(on)).settings.isAccuracyShown).toBe(false);
  });
});

describe('lane preview', () => {
  const previewRows: readonly SettingsRow[] = [
    { kind: 'scrollSpeed' },
    { kind: 'inputOffset' },
    {
      kind: 'volume',
      field: 'backgroundVolume',
    },
  ];

  function previewInitial() {
    return createSettingsEditorState(previewRows, DEFAULT_SETTINGS, 'ko', null);
  }

  it('starts closed and opens for the row whose shown value an adjust changed', () => {
    const state = previewInitial();
    expect(state.preview).toEqual({ kind: 'closed' });

    const speed = adjustRow(state, 0, 'next');
    expect(speed.preview).toMatchObject({
      kind: 'open',
      row: 'scrollSpeed',
    });
    expect(getChangedRegions(state, speed)).toContain('lanePreview');
    expect(adjustRow(speed, 1, 'previous').preview).toMatchObject({
      kind: 'open',
      row: 'inputOffset',
    });
  });

  it('keeps the preview through a drag and its release and closes it on another row or an outside click', () => {
    const pressed = pressSpeedSlider(previewInitial(), 0, 1 / 3);
    expect(pressed.preview.kind).toBe('open');
    const dragged = dragSpeedSlider(pressed, 1);
    expect(dragged.preview.kind).toBe('open');
    const released = releaseSpeedSlider(dragged);
    expect(released.preview.kind).toBe('open');
    expect(moveFocus(released, 'next').preview).toEqual({ kind: 'closed' });
    expect(adjustRow(released, 2, 'previous').preview).toEqual({ kind: 'closed' });
    expect(releaseAroundPreview(pressAroundPreview(released, true), true).preview).toEqual({
      kind: 'closed',
    });
    const closed = releaseAroundPreview(pressAroundPreview(released, true), true);
    expect(releaseAroundPreview(pressAroundPreview(closed, true), true)).toBe(closed);
  });

  it('does not open for a reset inside the confirm dialog', () => {
    const adjusted = releaseAroundPreview(
      pressAroundPreview(adjustRow(previewInitial(), 0, 'next'), true),
      true,
    );

    expect(confirmReset(requestReset(adjusted)).preview).toEqual({ kind: 'closed' });
  });

  it('keeps an open preview under a help tip hover', () => {
    const open = adjustRow(previewInitial(), 0, 'next');

    const hovered = hoverSettingsButton(open, 'inputOffsetHelp');

    expect(hovered.preview).toBe(open.preview);
    expect(unhoverSettingsButton(hovered, 'inputOffsetHelp').preview).toBe(open.preview);
  });
});

const CALIBRATE_ROWS: readonly SettingsRow[] = [
  { kind: 'mvMode' },
  { kind: 'accuracyDisplay' },
  { kind: 'language' },
  { kind: 'calibrate' },
  { kind: 'inputOffset' },
  { kind: 'laneMode' },
];
const CALIBRATE_LANGUAGE_INDEX = 2;
const CALIBRATE_INDEX = 3;
const CALIBRATE_OFFSET_INDEX = 4;

describe('calibrate row', () => {
  const atLanguage = focusAt(
    createSettingsEditorState(CALIBRATE_ROWS, DEFAULT_SETTINGS, 'ko', null),
    CALIBRATE_LANGUAGE_INDEX,
  );

  it('stops focus between the language and input offset rows', () => {
    const atCalibrate = moveFocus(atLanguage, 'next');
    expect(atCalibrate.rowIndex).toBe(CALIBRATE_INDEX);
    expect(moveFocus(atCalibrate, 'next').rowIndex).toBe(CALIBRATE_OFFSET_INDEX);
    expect(moveFocus(atCalibrate, 'previous').rowIndex).toBe(CALIBRATE_LANGUAGE_INDEX);
  });

  it('changes nothing on left or right', () => {
    const atCalibrate = moveFocus(atLanguage, 'next');
    expect(adjustRow(atCalibrate, CALIBRATE_INDEX, 'previous')).toBe(atCalibrate);
    expect(adjustRow(atCalibrate, CALIBRATE_INDEX, 'next')).toBe(atCalibrate);
  });
});
