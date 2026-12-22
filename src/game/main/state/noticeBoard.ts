import type { Notice, NoticeCursor } from '../../../data/notices.js';
import type { PageMore } from '../../ui/state/pageMore.js';

/** 'none' 은 불러오는 중, 실패, 게시 공지 0개를 함께 뜻한다. 셋 다 아이콘과 창이 없다. */
export type NoticeFeed =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'ready';
      readonly items: readonly Notice[];
      readonly contentHeightPx: number;
      readonly links: readonly string[];
      readonly more: PageMore<NoticeCursor>;
    };

export type ReadyNoticeFeed = Extract<NoticeFeed, { readonly kind: 'ready' }>;

export interface NoticeRequest {
  readonly feed: ReadyNoticeFeed;
  readonly after: NoticeCursor;
}

export interface NoticeLayout {
  readonly contentHeightPx: number;
  readonly links: readonly string[];
}

const NOTICE_LINK_PREFIX = 'noticeLink:';

export type NoticeLinkButton = `${typeof NOTICE_LINK_PREFIX}${number}`;

export interface NoticeLinkCopy {
  readonly link: NoticeLinkButton;
}

/** 'due' 는 자동으로 열 차례인데 가속 안내가 열려 있어 그 안내가 닫히기를 기다리는 중이다. */
export type NoticeBoard =
  | { readonly kind: 'closed' }
  | { readonly kind: 'due' }
  | {
      readonly kind: 'open';
      readonly scrollPx: number;
      readonly copied: NoticeLinkCopy | null;
    };

export type NoticeBodyPart =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'link'; readonly text: string };

export type NoticeLinkAppearance = 'idle' | 'hovered' | 'copied';

export const NOTICE_VIEWPORT_HEIGHT_PX = 504;
export const NOTICE_SCROLL_STEP_PX = 96;
export const NOTICE_LINK_COPIED_MS = 1500;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_PATTERN = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i;

export function hasUnseenNotice(
  items: readonly Notice[],
  dismissedIds: ReadonlySet<string>,
): boolean {
  return items.some((notice) => !dismissedIds.has(notice.id));
}

export function getNoticeLinkButton(index: number): NoticeLinkButton {
  return `${NOTICE_LINK_PREFIX}${index}`;
}

export function isNoticeLinkButton(button: string): button is NoticeLinkButton {
  return button.startsWith(NOTICE_LINK_PREFIX);
}

export function splitNoticeBody(body: string): readonly NoticeBodyPart[] {
  const parts: NoticeBodyPart[] = [];
  let textLines: string[] = [];
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (!EMAIL_PATTERN.test(trimmed) && !URL_PATTERN.test(trimmed)) {
      textLines.push(line);
      continue;
    }
    if (textLines.length > 0) {
      parts.push({
        kind: 'text',
        text: textLines.join('\n'),
      });
      textLines = [];
    }
    parts.push({
      kind: 'link',
      text: trimmed,
    });
  }
  if (textLines.length > 0) {
    parts.push({
      kind: 'text',
      text: textLines.join('\n'),
    });
  }
  return parts;
}
