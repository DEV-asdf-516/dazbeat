import type { i18n as I18n } from 'i18next';
import type { NamedAchievementDefinition } from '../../../data/achievements.js';
import { getLanguage } from '../../../i18n/language.js';

export function getAchievementName(i18n: I18n, definition: NamedAchievementDefinition): string {
  return definition.names[getLanguage(i18n)];
}
