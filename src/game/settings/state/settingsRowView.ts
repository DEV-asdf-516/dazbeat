import { LANGUAGE_NAMES } from '../../../i18n/language.js';
import type { Language } from '../../../i18n/language.js';
import type { Lane } from '../../../rhythm/types.js';
import type { Settings } from '../../../storage/settings.js';
import { formatKeyCode, formatLaneCount } from '../../ui/state/format.js';
import { requireDefined } from '../../../invariant.js';
import type { SettingsRow } from './settingsAdjust.js';

export const SCROLL_SPEED_MULTIPLIER_BASE_PX_PER_SECOND = 500;

export function formatSignedOffset(offsetMs: number): string {
  return `${offsetMs > 0 ? '+' : ''}${offsetMs}ms`;
}

export function isChoiceRow(row: SettingsRow): boolean {
  return (
    row.kind === 'scrollSpeedUnit' ||
    row.kind === 'laneMode' ||
    row.kind === 'mvMode' ||
    row.kind === 'accuracyDisplay' ||
    row.kind === 'language'
  );
}

export function formatRowValue(
  row: SettingsRow,
  settings: Settings,
  language: Language,
  waitingLane: Lane | null,
): string {
  switch (row.kind) {
    case 'volume':
      throw new Error(`Volume rows have no value text: ${row.field}`);
    case 'calibrate':
      throw new Error('The calibrate row has no value text');
    case 'inputOffset':
      return `${settings.inputOffsetMs}ms`;
    case 'scrollSpeedUnit':
      throw new Error('Scroll speed unit rows have translated value text');
    case 'scrollSpeed':
      return settings.scrollSpeedUnit === 'pixel'
        ? `${settings.scrollSpeedPxPerSecond}px/s`
        : `x${(settings.scrollSpeedPxPerSecond / SCROLL_SPEED_MULTIPLIER_BASE_PX_PER_SECOND).toFixed(1)}`;
    case 'laneMode':
      return formatLaneCount(settings.laneMode);
    case 'mvMode':
      return settings.mvMode.toUpperCase();
    case 'accuracyDisplay':
      return settings.isAccuracyShown ? 'ON' : 'OFF';
    case 'language':
      return LANGUAGE_NAMES[language];
    case 'key':
      return waitingLane === row.lane
        ? ''
        : formatKeyCode(
            requireDefined(
              settings.keyBindings[settings.laneMode][row.lane],
              'No key for the settings lane',
              row.lane,
            ),
          );
  }
}
