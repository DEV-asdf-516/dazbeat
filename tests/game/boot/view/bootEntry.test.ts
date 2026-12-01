import { afterEach, describe, expect, it, vi } from 'vitest';
import { requireDefined } from '../../../../src/invariant.js';
import { en } from '../../../../src/i18n/messages/en.js';
import { ja } from '../../../../src/i18n/messages/ja.js';
import { ko } from '../../../../src/i18n/messages/ko.js';
import { publicAssetUrl } from '../../../../src/publicAsset.js';

const GAME_ENTRY_URL = '/bundle/game-test.js';
const MOBILE_NOTICE_IMAGE = '/assets/ui/boot/dazbee-sorry.webp';

const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID_PHONE_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ANDROID_TABLET_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const FIREFOX_ANDROID_TABLET_UA =
  'Mozilla/5.0 (Android 14; Tablet; rv:133.0) Gecko/133.0 Firefox/133.0';
const MACINTOSH_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CHROME_OS_UA =
  'Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const LINUX_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

class FakeElement {
  [property: string]: unknown;
  readonly children: FakeElement[] = [];
  readonly attributes = new Map<string, string>();
  parent: FakeElement | undefined;

  constructor(
    readonly tagName: string,
    id = '',
  ) {
    this.id = id;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) {
      node.parent = this;
      this.children.push(node);
    }
  }

  remove(): void {
    const parent = requireDefined(this.parent, 'element has no parent');
    parent.children.splice(parent.children.indexOf(this), 1);
    this.parent = undefined;
  }

  replaceChildren(text: string): void {
    this.textContent = text;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  find(id: string): FakeElement | undefined {
    if (this.id === id) {
      return this;
    }
    for (const child of this.children) {
      const found = child.find(id);
      if (found !== undefined) {
        return found;
      }
    }
    return undefined;
  }
}

interface Listener {
  readonly type: string;
  readonly callback: () => void;
  readonly isOnce: boolean;
}

interface Page {
  readonly html: FakeElement;
  readonly head: FakeElement;
  readonly body: FakeElement;
  dispatch(type: string): void;
}

interface PageOptions {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  readonly hasFinePointer: boolean;
  readonly languages?: readonly string[];
  readonly readSettings?: () => string | null;
}

const DESKTOP: PageOptions = {
  userAgent: WINDOWS_UA,
  maxTouchPoints: 0,
  hasFinePointer: true,
};
const PHONE: PageOptions = {
  userAgent: IPHONE_UA,
  maxTouchPoints: 5,
  hasFinePointer: false,
};

async function openPage(options: PageOptions): Promise<Page> {
  const html = new FakeElement('html');
  const head = new FakeElement('head');
  const body = new FakeElement('body');
  const shell = new FakeElement('div', 'loading-shell');
  const stage = new FakeElement('svg', 'loading-stage');
  stage.append(new FakeElement('text', 'loading-notice'));
  shell.append(stage);
  body.append(shell);
  let isBodyParsed = false;
  let listeners: Listener[] = [];
  vi.stubGlobal('document', {
    documentElement: html,
    head,
    getElementById: (id: string) => (isBodyParsed ? (body.find(id) ?? null) : null),
    createElement: (tagName: string) => new FakeElement(tagName),
    addEventListener: (
      type: string,
      callback: () => void,
      listenerOptions?: AddEventListenerOptions,
    ) => {
      listeners.push({
        type,
        callback,
        isOnce: listenerOptions?.once === true,
      });
    },
  });
  vi.stubGlobal('navigator', {
    userAgent: options.userAgent,
    maxTouchPoints: options.maxTouchPoints,
    languages: options.languages ?? ['ko-KR'],
  });
  vi.stubGlobal('matchMedia', (query: string) => {
    if (query !== '(any-pointer: fine)') {
      throw new Error(`unexpected media query: ${query}`);
    }
    return { matches: options.hasFinePointer };
  });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => {
      if (key !== 'dazbeat:settings:v1') {
        throw new Error(`unexpected storage key: ${key}`);
      }
      return options.readSettings === undefined ? null : options.readSettings();
    },
  });
  vi.stubGlobal('__BOOT_MESSAGES__', {
    ko: {
      loading: ko.boot.loading,
      mobileUnsupported: ko.boot.mobileUnsupported,
    },
    ja: {
      loading: ja.boot.loading,
      mobileUnsupported: ja.boot.mobileUnsupported,
    },
    en: {
      loading: en.boot.loading,
      mobileUnsupported: en.boot.mobileUnsupported,
    },
  });
  vi.stubGlobal('__GAME_ENTRY_URL__', GAME_ENTRY_URL);
  vi.stubGlobal('__MOBILE_NOTICE_IMAGE__', MOBILE_NOTICE_IMAGE);
  vi.resetModules();
  await import('../../../../src/game/boot/view/bootEntry.js');
  return {
    html,
    head,
    body,
    dispatch: (type) => {
      if (type === 'DOMContentLoaded') {
        isBodyParsed = true;
      }
      const matched = listeners.filter((listener) => listener.type === type);
      listeners = listeners.filter((listener) => !(listener.type === type && listener.isOnce));
      for (const listener of matched) {
        listener.callback();
      }
    },
  };
}

function preloadUrls(page: Page): unknown[] {
  return page.head.children
    .filter((child) => child.tagName === 'link' && child.rel === 'modulepreload')
    .map((child) => child.href);
}

function moduleScriptUrls(page: Page): unknown[] {
  return page.head.children
    .filter((child) => child.tagName === 'script' && child.type === 'module')
    .map((child) => child.src);
}

function loadingText(page: Page): unknown {
  return requireDefined(page.body.find('loading-notice'), 'missing loading notice').textContent;
}

function loadingLabel(page: Page): string | undefined {
  return requireDefined(page.body.find('loading-stage'), 'missing loading stage').attributes.get(
    'aria-label',
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bootEntry', () => {
  it.each([
    [
      'iPhone',
      {
        userAgent: IPHONE_UA,
        maxTouchPoints: 5,
        hasFinePointer: false,
      },
    ],
    [
      'Android phone with a fine pointer',
      {
        userAgent: ANDROID_PHONE_UA,
        maxTouchPoints: 5,
        hasFinePointer: true,
      },
    ],
    [
      'Android tablet without a fine pointer',
      {
        userAgent: ANDROID_TABLET_UA,
        maxTouchPoints: 10,
        hasFinePointer: false,
      },
    ],
    [
      'Firefox Android tablet',
      {
        userAgent: FIREFOX_ANDROID_TABLET_UA,
        maxTouchPoints: 10,
        hasFinePointer: false,
      },
    ],
    [
      'iPad desktop mode without a fine pointer',
      {
        userAgent: MACINTOSH_UA,
        maxTouchPoints: 5,
        hasFinePointer: false,
      },
    ],
  ])('shows the mobile notice on %s', async (_name, options: PageOptions) => {
    const page = await openPage(options);
    page.dispatch('DOMContentLoaded');

    expect(page.body.find('mobile-notice')).toBeDefined();
    expect(moduleScriptUrls(page)).toEqual([]);
  });

  it.each([
    [
      'Android tablet with a fine pointer',
      {
        userAgent: ANDROID_TABLET_UA,
        maxTouchPoints: 10,
        hasFinePointer: true,
      },
    ],
    [
      'iPad desktop mode with a fine pointer',
      {
        userAgent: MACINTOSH_UA,
        maxTouchPoints: 5,
        hasFinePointer: true,
      },
    ],
    [
      'Mac without touch',
      {
        userAgent: MACINTOSH_UA,
        maxTouchPoints: 0,
        hasFinePointer: false,
      },
    ],
    [
      'Windows touch without a fine pointer',
      {
        userAgent: WINDOWS_UA,
        maxTouchPoints: 10,
        hasFinePointer: false,
      },
    ],
    [
      'Chrome OS touch without a fine pointer',
      {
        userAgent: CHROME_OS_UA,
        maxTouchPoints: 10,
        hasFinePointer: false,
      },
    ],
    [
      'Linux touch without a fine pointer',
      {
        userAgent: LINUX_UA,
        maxTouchPoints: 10,
        hasFinePointer: false,
      },
    ],
  ])('starts the game on %s', async (_name, options: PageOptions) => {
    const page = await openPage(options);
    page.dispatch('DOMContentLoaded');

    expect(page.body.find('mobile-notice')).toBeUndefined();
    expect(moduleScriptUrls(page)).toEqual([GAME_ENTRY_URL]);
  });

  it('marks a mobile page before the body and adds the notice after it', async () => {
    const page = await openPage({
      ...PHONE,
      languages: ['ja-JP'],
    });

    expect(page.html.attributes.get('data-boot-screen')).toBe('mobile-notice');
    expect(page.html.lang).toBe('ja');
    expect(page.body.find('mobile-notice')).toBeUndefined();

    page.dispatch('DOMContentLoaded');

    const shell = requireDefined(page.body.find('loading-shell'), 'missing loading shell');
    const notice = requireDefined(shell.children.at(-1), 'missing shell child');
    expect(notice.id).toBe('mobile-notice');
    const [image, text] = notice.children;
    expect(image).toMatchObject({
      tagName: 'img',
      alt: '',
      width: 384,
      height: 384,
      src: publicAssetUrl(MOBILE_NOTICE_IMAGE),
    });
    expect(text).toMatchObject({
      tagName: 'p',
      textContent: ja.boot.mobileUnsupported,
    });
    expect(preloadUrls(page)).toEqual([]);
    expect(moduleScriptUrls(page)).toEqual([]);
  });

  it('shows the saved language on the mobile notice over the browser language', async () => {
    const page = await openPage({
      ...PHONE,
      languages: ['ko-KR'],
      readSettings: () => '{"language":"ja"}',
    });
    page.dispatch('DOMContentLoaded');

    const notice = requireDefined(page.body.find('mobile-notice'), 'missing mobile notice');
    expect(page.html.lang).toBe('ja');
    expect(notice.children[1]).toMatchObject({ textContent: ja.boot.mobileUnsupported });
  });

  it('preloads the game on desktop and starts it after the body', async () => {
    const page = await openPage(DESKTOP);

    expect(preloadUrls(page)).toEqual([GAME_ENTRY_URL]);
    expect(moduleScriptUrls(page)).toEqual([]);

    page.dispatch('DOMContentLoaded');

    expect(loadingText(page)).toBe(ko.boot.loading);
    expect(loadingLabel(page)).toBe(ko.boot.loading);
    expect(moduleScriptUrls(page)).toEqual([GAME_ENTRY_URL]);
    expect(page.body.find('mobile-notice')).toBeUndefined();
    expect(page.html.attributes.has('data-boot-screen')).toBe(false);
  });

  it('starts the game once when a key is pressed on the mobile notice', async () => {
    const page = await openPage(PHONE);
    page.dispatch('DOMContentLoaded');

    page.dispatch('keydown');

    expect(page.body.find('mobile-notice')).toBeUndefined();
    expect(page.html.attributes.has('data-boot-screen')).toBe(false);
    expect(loadingText(page)).toBe(ko.boot.loading);
    expect(loadingLabel(page)).toBe(ko.boot.loading);
    expect(moduleScriptUrls(page)).toEqual([GAME_ENTRY_URL]);

    page.dispatch('keydown');

    expect(moduleScriptUrls(page)).toEqual([GAME_ENTRY_URL]);
    expect(preloadUrls(page)).toEqual([]);
  });

  it.each([
    ['a saved language over the browser', () => '{"language":"ja"}', ['ko-KR'], ja.boot.loading],
    ['the browser language without settings', () => null, ['fr-FR', 'ko-KR'], ko.boot.loading],
    [
      'the browser language for an unsupported saved value',
      () => '{"language":"fr"}',
      ['ja-JP'],
      ja.boot.loading,
    ],
    ['the browser language for broken settings', () => 'not json', ['ja-JP'], ja.boot.loading],
    [
      'the browser language when storage throws',
      () => {
        throw new Error('storage blocked');
      },
      ['ja-JP'],
      ja.boot.loading,
    ],
    ['English without a supported language', () => null, ['fr-FR'], en.boot.loading],
  ])(
    'uses %s',
    async (_name, readSettings: () => string | null, languages: string[], expected: string) => {
      const page = await openPage({
        ...DESKTOP,
        languages,
        readSettings,
      });
      page.dispatch('DOMContentLoaded');

      expect(loadingText(page)).toBe(expected);
    },
  );
});
