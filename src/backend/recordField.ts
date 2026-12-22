import { isString } from '../typeGuards.js';

export class InvalidRecordError extends Error {}

export interface RecordFields {
  readonly id?: string;
  readonly [field: string]: unknown;
}

export function readRecordField<T>(
  record: RecordFields,
  collection: string,
  field: string,
  guard: (value: unknown) => value is T,
): T {
  const value: unknown = record[field];
  if (!guard(value)) {
    throw new InvalidRecordError(`Invalid ${collection} record ${record.id}: ${field}`);
  }
  return value;
}

// PocketBase 는 날짜와 시각 사이를 공백으로 보내는데, 이 형식의 Date 해석은 브라우저마다 다르다.
export function readRecordDateMs(record: RecordFields, collection: string, field: string): number {
  const atMs = Date.parse(readRecordField(record, collection, field, isString).replace(' ', 'T'));
  if (Number.isNaN(atMs)) {
    throw new InvalidRecordError(`Invalid ${collection} record ${record.id}: ${field}`);
  }
  return atMs;
}
