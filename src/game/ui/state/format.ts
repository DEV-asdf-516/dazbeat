import type { MaintenanceWindow } from '../../../maintenance.js';
import type { Language } from '../../../i18n/language.js';
import type { LaneCount } from '../../../rhythm/types.js';
import { msToSec } from '../../../time.js';

const SECONDS_PER_MINUTE = 60;
const SCORE_FORMAT = new Intl.NumberFormat('en-US');

export function formatScore(score: number): string {
  return SCORE_FORMAT.format(score);
}

export function formatAccuracy(accuracy: number): string {
  return `${(accuracy * 100).toFixed(2)}%`;
}

export function formatClockTime(timeMs: number): string {
  const totalSeconds = Math.floor(msToSec(timeMs));
  const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
  const seconds = totalSeconds % SECONDS_PER_MINUTE;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatDate(atMs: number): string {
  const date = new Date(atMs);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}.${month}.${day}`;
}

export function formatLaneCount(laneCount: LaneCount): string {
  return `${laneCount}K`;
}

export function formatKeyCode(code: string): string {
  const match = /^(?:Key([A-Z])|Digit([0-9]))$/.exec(code);
  if (match !== null) {
    return match[1] ?? match[2] ?? code;
  }
  return code === 'Space' ? 'SPACE' : code;
}

function formatMaintenanceDate(atMs: number, language: Language): string {
  return new Intl.DateTimeFormat(language, {
    month: 'long',
    day: 'numeric',
    weekday: 'short',
  }).format(atMs);
}

export function formatMaintenanceTime(atMs: number, language: Language): string {
  return new Intl.DateTimeFormat(language, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(atMs);
}

export function formatMaintenanceEnd(endsAtMs: number, language: Language): string {
  return new Intl.DateTimeFormat(language, {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(endsAtMs);
}

export function formatMaintenanceRange(maintenance: MaintenanceWindow, language: Language): string {
  const startDate = formatMaintenanceDate(maintenance.startsAtMs, language);
  const endDate = formatMaintenanceDate(maintenance.endsAtMs, language);
  const start = `${startDate} ${formatMaintenanceTime(maintenance.startsAtMs, language)}`;
  const end = formatMaintenanceTime(maintenance.endsAtMs, language);
  return startDate === endDate ? `${start} ~ ${end}` : `${start} ~ ${endDate} ${end}`;
}
