import { isString } from '../typeGuards.js';

export class InvalidRecordError extends Error {}

export interface RecordFields {
  readonly id?: string;
  readonly [field: string]: unknown;
}

interface RecordField {
  readonly node: { readonly table: string; readonly name: string };
}

export function readRecordField<T>(
  record: RecordFields,
  { node: { table, name } }: RecordField,
  guard: (value: unknown) => value is T,
): T {
  const value: unknown = record[name];
  if (!guard(value)) {
    throw new InvalidRecordError(`Invalid ${table} record ${record.id}: ${name}`);
  }
  return value;
}

// PocketBase 는 날짜와 시각 사이를 공백으로 보내는데, 이 형식의 Date 해석은 브라우저마다 다르다.
export function readRecordDateMs(record: RecordFields, field: RecordField): number {
  const atMs = Date.parse(readRecordField(record, field, isString).replace(' ', 'T'));
  if (Number.isNaN(atMs)) {
    throw new InvalidRecordError(
      `Invalid ${field.node.table} record ${record.id}: ${field.node.name}`,
    );
  }
  return atMs;
}
