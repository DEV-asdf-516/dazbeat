import { SETTINGS_KEY } from '../../../storage/settingsKey.js';
import { detectLanguage, parseLanguage } from '../../../i18n/language.js';
import type { Language } from '../../../i18n/language.js';
import { parseJson } from '../../../json.js';
import { publicAssetUrl } from '../../../publicAsset.js';
import { isRecord } from '../../../typeGuards.js';
import { isMobileDevice } from '../state/mobileDevice.js';

declare const __BOOT_MESSAGES__: Readonly<
  Record<Language, { readonly loading: string; readonly mobileUnsupported: string }>
>;
declare const __GAME_ENTRY_URL__: string;
declare const __MOBILE_NOTICE_IMAGE__: string;

const MOBILE_NOTICE_IMAGE_SIZE_PX = 384;

function readSavedLanguage(): Language | undefined {
  let text: string | null;
  try {
    text = localStorage.getItem(SETTINGS_KEY);
  } catch {
    return undefined;
  }
  const settings = parseJson(text ?? '');
  return isRecord(settings) ? parseLanguage(settings.language) : undefined;
}

function requireElement(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing #${id} element`);
  }
  return element;
}

const language = readSavedLanguage() ?? detectLanguage(navigator.languages);
const messages = __BOOT_MESSAGES__[language];

interface BootElements {
  readonly shell: HTMLElement;
  readonly notice: HTMLElement;
  readonly stage: HTMLElement;
}

function requireBootElements(): BootElements {
  return {
    shell: requireElement('loading-shell'),
    notice: requireElement('loading-notice'),
    stage: requireElement('loading-stage'),
  };
}

function startGame({ notice, stage }: BootElements): void {
  notice.replaceChildren(messages.loading);
  stage.setAttribute('aria-label', messages.loading);
  const script = document.createElement('script');
  script.type = 'module';
  script.src = __GAME_ENTRY_URL__;
  document.head.append(script);
}

if (
  isMobileDevice({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    hasFinePointer: matchMedia('(any-pointer: fine)').matches,
  })
) {
  document.documentElement.setAttribute('data-boot-screen', 'mobile-notice');
  document.documentElement.lang = language;
  document.addEventListener('DOMContentLoaded', () => {
    const elements = requireBootElements();
    const notice = document.createElement('div');
    notice.id = 'mobile-notice';
    const image = document.createElement('img');
    image.alt = '';
    image.width = MOBILE_NOTICE_IMAGE_SIZE_PX;
    image.height = MOBILE_NOTICE_IMAGE_SIZE_PX;
    image.src = publicAssetUrl(__MOBILE_NOTICE_IMAGE__);
    const text = document.createElement('p');
    text.textContent = messages.mobileUnsupported;
    notice.append(image, text);
    elements.shell.append(notice);
    document.addEventListener(
      'keydown',
      () => {
        notice.remove();
        document.documentElement.removeAttribute('data-boot-screen');
        startGame(elements);
      },
      { once: true },
    );
  });
} else {
  const preload = document.createElement('link');
  preload.rel = 'modulepreload';
  preload.href = __GAME_ENTRY_URL__;
  document.head.append(preload);
  document.addEventListener('DOMContentLoaded', () => {
    startGame(requireBootElements());
  });
}
