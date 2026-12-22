import { dateToMs, META } from 'pb-query';
import type { JsvmCollectionsApp, JsvmApp as PbQueryJsvmApp } from 'pb-query/jsvm';
import { requireDefined } from '../../src/invariant.js';
import { USERS } from '../../src/pbSchema.js';

// PocketBase JSVM(goja)이 훅에 넘기는 Go 객체 중 서버 로직이 쓰는 부분만 적은 타입이다.

export interface JsvmAuth {
  readonly id: string;
  collection(): { readonly name: string };
}

export interface JsvmSecurity {
  hs256(text: string, secret: string): string;
  sha256(text: string): string;
}

export interface JsvmApp extends PbQueryJsvmApp, JsvmCollectionsApp {}

export interface TransactionalApp extends JsvmApp {
  runInTransaction(run: (tx: JsvmApp) => void): void;
}

// select 필드 값은 스키마가 보장하므로, 벗어나면 개발 오류다.
export function parseOneOf<T>(values: readonly T[], message: string, value: unknown): T {
  return requireDefined(
    values.find((candidate) => candidate === value),
    message,
    String(value),
  );
}

// PocketBase 는 날짜를 공백으로 가른 UTC 문자열로 저장한다.
export function formatDbDate(timeMs: number): string {
  return new Date(timeMs).toISOString().replace('T', ' ');
}

export function parseDbDate(value: string): number {
  return requireDefined(dateToMs(value) ?? undefined, 'Empty date value');
}

export function getAuthUserId(auth: JsvmAuth | null): string | null {
  return auth !== null && auth.collection().name === USERS[META].name ? auth.id : null;
}
