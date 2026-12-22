import { isString } from '../../src/typeGuards.js';

export const MAX_CURSOR_LENGTH = 64;

export interface CursorValues {
  readonly value: string;
  readonly id: string;
}

function isCursorValue(value: unknown): value is string {
  return isString(value) && value !== '' && value.length <= MAX_CURSOR_LENGTH;
}

export function parseCursorValues(value: unknown, id: unknown): CursorValues | null | undefined {
  if (value === undefined && id === undefined) {
    return null;
  }
  return isCursorValue(value) && isCursorValue(id)
    ? {
        value,
        id,
      }
    : undefined;
}
