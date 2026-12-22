import type { i18n as I18n } from 'i18next';
import { getLanguage } from '../../../i18n/language.js';
import { formatMaintenanceEnd } from '../../ui/state/format.js';
import type { BootFailure } from '../state/bootErrorState.js';

export function getBootFailureLines(
  i18n: I18n,
  failure: BootFailure,
): readonly [message: string, hint: string] {
  return failure.kind === 'maintenance'
    ? [
        i18n.t('boot.maintenance'),
        i18n.t('boot.maintenanceEnds', {
          time: formatMaintenanceEnd(failure.endsAtMs, getLanguage(i18n)),
        }),
      ]
    : [i18n.t('boot.loadFailed'), i18n.t('boot.checkConnection')];
}
