import { parseLanguage } from '../i18n/language.js';
import type { Language } from '../i18n/language.js';
import { LANE_COUNTS } from '../rhythm/lanes.js';
import { INPUT_OFFSET_RANGE_MS } from '../rhythm/playTiming.js';
import type { LaneCount } from '../rhythm/types.js';
import { isBoolean, isFiniteNumber, isOneOf, isRecord, isString } from '../typeGuards.js';
import { isInRange } from '../range.js';

export type MvMode = 'normal' | 'dim' | 'blur';

export const MV_MODES: readonly MvMode[] = ['normal', 'dim', 'blur'];

export type ScrollSpeedUnit = 'pixel' | 'multiplier';

export const SCROLL_SPEED_UNITS: readonly ScrollSpeedUnit[] = ['multiplier', 'pixel'];

export type KeyBindings = Readonly<Record<LaneCount, readonly string[]>>;

export type VolumeField = 'backgroundVolume' | 'musicVolume' | 'effectVolume';

const VOLUME_FIELDS: readonly VolumeField[] = ['backgroundVolume', 'musicVolume', 'effectVolume'];

export interface Settings {
  backgroundVolume: number;
  musicVolume: number;
  effectVolume: number;
  // 볼륨 값은 그대로 두어 음소거를 풀면 이전 크기로 돌아간다.
  mutedVolumes: readonly VolumeField[];
  inputOffsetMs: number;
  scrollSpeedPxPerSecond: number;
  scrollSpeedUnit: ScrollSpeedUnit;
  laneMode: LaneCount;
  keyBindings: KeyBindings;
  mvMode: MvMode;
  isAccuracyShown: boolean;
  language: Language | null;
}

export const DEFAULT_SETTINGS: Settings = {
  backgroundVolume: 1,
  musicVolume: 1,
  effectVolume: 1,
  mutedVolumes: [],
  inputOffsetMs: 0,
  scrollSpeedPxPerSecond: 800,
  scrollSpeedUnit: 'multiplier',
  laneMode: 4,
  keyBindings: {
    4: ['KeyD', 'KeyF', 'KeyJ', 'KeyK'],
    5: ['KeyD', 'KeyF', 'Space', 'KeyJ', 'KeyK'],
    6: ['KeyS', 'KeyD', 'KeyF', 'KeyJ', 'KeyK', 'KeyL'],
  },
  mvMode: 'dim',
  isAccuracyShown: false,
  language: null,
};

export const SETTINGS_LIMITS = {
  volume: {
    min: 0,
    max: 1,
    step: 0.1,
  },
  inputOffsetMs: {
    ...INPUT_OFFSET_RANGE_MS,
    step: 5,
  },
  scrollSpeedPxPerSecond: {
    min: 200,
    max: 2000,
    step: 50,
  },
} as const;

export function getAudibleVolume<F extends VolumeField>(
  settings: Pick<Settings, F | 'mutedVolumes'>,
  field: F,
): number {
  return settings.mutedVolumes.includes(field) ? 0 : settings[field];
}

interface Range {
  min: number;
  max: number;
}

function parseInRange(value: unknown, { min, max }: Range): number | undefined {
  return isFiniteNumber(value) && isInRange(value, min, max) ? value : undefined;
}

const isLaneCount = isOneOf(LANE_COUNTS);
const isVolumeField = isOneOf(VOLUME_FIELDS);

function parseMutedVolumes(value: unknown): readonly VolumeField[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const fields: unknown[] = value;
  return fields.every(isVolumeField) && new Set(fields).size === fields.length ? fields : undefined;
}

function isKeyCode(value: unknown): value is string {
  return isString(value) && value !== '';
}

function parseLaneKeys(value: unknown, laneCount: LaneCount): readonly string[] | undefined {
  if (!Array.isArray(value) || value.length !== laneCount) {
    return undefined;
  }
  const keys: unknown[] = value;
  if (!keys.every(isKeyCode) || new Set(keys).size !== keys.length || keys.includes('Tab')) {
    return undefined;
  }
  return keys;
}

// 모드 사이에는 같은 키를 써도 되므로 중복은 모드 안에서만 본다.
function parseKeyBindings(value: unknown): KeyBindings | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  // 기본값은 타입을 채우는 시작값일 뿐이고, 레인 수마다 저장된 키로 덮어쓰거나 실패한다.
  let bindings = DEFAULT_SETTINGS.keyBindings;
  for (const laneCount of LANE_COUNTS) {
    const keys = parseLaneKeys(value[laneCount], laneCount);
    if (keys === undefined) {
      return undefined;
    }
    bindings = {
      ...bindings,
      [laneCount]: keys,
    };
  }
  return bindings;
}

export const SETTINGS_PARSERS: {
  readonly [K in keyof Settings]: (value: unknown) => Settings[K] | undefined;
} = {
  backgroundVolume: (value) => parseInRange(value, SETTINGS_LIMITS.volume),
  musicVolume: (value) => parseInRange(value, SETTINGS_LIMITS.volume),
  effectVolume: (value) => parseInRange(value, SETTINGS_LIMITS.volume),
  mutedVolumes: parseMutedVolumes,
  inputOffsetMs: (value) => parseInRange(value, SETTINGS_LIMITS.inputOffsetMs),
  scrollSpeedPxPerSecond: (value) => parseInRange(value, SETTINGS_LIMITS.scrollSpeedPxPerSecond),
  scrollSpeedUnit: (value) => SCROLL_SPEED_UNITS.find((unit) => unit === value),
  laneMode: (value) => (isLaneCount(value) ? value : undefined),
  keyBindings: parseKeyBindings,
  mvMode: (value) => MV_MODES.find((mode) => mode === value),
  isAccuracyShown: (value) => (isBoolean(value) ? value : undefined),
  // 언어를 고른 적이 없으면 저장하지 않고 부팅 때마다 브라우저 언어를 따른다.
  language: (value) => (value === null ? null : parseLanguage(value)),
};
