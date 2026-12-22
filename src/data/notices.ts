import type { Language } from '../i18n/language.js';

export interface Notice {
  readonly id: string;
  readonly createdAtMs: number;
  readonly title: Readonly<Record<Language, string>>;
  readonly body: Readonly<Record<Language, string>>;
}

export interface NoticeCursor {
  readonly created: string;
  readonly recordId: string;
}

export interface NoticePage {
  readonly notices: readonly Notice[];
  readonly next: NoticeCursor | null;
}
