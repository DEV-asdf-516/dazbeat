import type Phaser from 'phaser';
import { truncateUnicodeCodePoints } from '../../../../codePoints.js';
import { CELESTIAL_COLORS, FONT_FAMILY, RADIUS, cssColor } from '../theme.js';
import { MOTION } from '../../state/motion.js';

const PADDING_X_PX = 16;
const UTF16_UNITS_PER_CODE_POINT_MAX = 2;

export interface TextInputOptions {
  readonly label: string;
  readonly maxLength: number;
  readonly type: { readonly sizePx: number; readonly weight: number };
  readonly enterKeyHint: string;
  /** 테두리와 바탕을 씬이 캔버스에 그려, 입력 전후로 같은 칸을 보여 줄 때 쓴다. */
  readonly isBare?: boolean;
  readonly align?: 'left' | 'center';
  readonly isMultiline?: boolean;
}

/** IME 조합·캐럿·선택을 캔버스로 다시 만들 수 없으므로 실제 HTML input 을 캔버스 위에 띄운다. */
export class TextInput {
  private readonly input: HTMLInputElement | HTMLTextAreaElement;
  private readonly element: Phaser.GameObjects.DOMElement;

  constructor(
    scene: Phaser.Scene,
    frame: { leftPx: number; topYPx: number; widthPx: number; heightPx: number },
    options: TextInputOptions,
  ) {
    const isMultiline = options.isMultiline === true;
    const input = isMultiline
      ? document.createElement('textarea')
      : document.createElement('input');
    input.maxLength = options.maxLength;
    input.placeholder = options.label;
    input.setAttribute('aria-label', options.label);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.autocapitalize = 'off';
    input.setAttribute('autocorrect', 'off');
    input.enterKeyHint = options.enterKeyHint;
    input.className = options.isBare === true ? 'text-input text-input--bare' : 'text-input';
    input.style.textAlign = options.align ?? 'left';
    // :hover·:focus·::placeholder·::selection 은 inline style 로 쓸 수 없어 style.css 가 이 값으로 그린다.
    const properties: Record<string, string> = {
      '--text-input-width': `${frame.widthPx}px`,
      '--text-input-height': `${frame.heightPx}px`,
      '--text-input-padding-x': `${PADDING_X_PX}px`,
      '--text-input-radius': `${RADIUS.mediumPx}px`,
      '--text-input-font-family': FONT_FAMILY,
      '--text-input-font-size': `${options.type.sizePx}px`,
      '--text-input-font-weight': `${options.type.weight}`,
      '--text-input-transition': `${MOTION.fastMs}ms`,
      '--text-input-surface': cssColor(CELESTIAL_COLORS.surface),
      '--text-input-border': cssColor(CELESTIAL_COLORS.border),
      '--text-input-border-hover': cssColor(CELESTIAL_COLORS.textSecondary),
      '--text-input-selected': cssColor(CELESTIAL_COLORS.selected),
      '--text-input-text': cssColor(CELESTIAL_COLORS.textPrimary),
      '--text-input-placeholder': cssColor(CELESTIAL_COLORS.border),
      '--text-input-selection': cssColor(CELESTIAL_COLORS.surfaceHover),
    };
    Object.entries(properties).forEach(([name, value]) => input.style.setProperty(name, value));
    if (isMultiline) {
      input.maxLength = options.maxLength * UTF16_UNITS_PER_CODE_POINT_MAX;
      input.classList.add('text-input--multiline');
      input.addEventListener('input', () => {
        const truncated = truncateUnicodeCodePoints(input.value, options.maxLength);
        if (truncated !== input.value) {
          input.value = truncated;
        }
      });
    }
    this.element = scene.add.dom(frame.leftPx, frame.topYPx, input).setOrigin(0, 0);
    this.input = input;
  }

  get isFocused(): boolean {
    return document.activeElement === this.input;
  }

  get isVisible(): boolean {
    return this.element.visible;
  }

  get text(): string {
    return this.input.value;
  }

  setText(text: string): void {
    this.input.value = text;
  }

  onInput(listener: (text: string) => void): void {
    this.input.addEventListener('input', () => listener(this.input.value));
  }

  onBlur(listener: () => void): void {
    this.input.addEventListener('blur', () => listener());
  }

  focus(): void {
    if (this.isFocused) {
      return;
    }
    // 보여 준 직후에는 Phaser 가 아직 자리를 잡아 주기 전이라 브라우저가 그 자리로 스크롤하지 않게 한다.
    this.input.focus({ preventScroll: true });
    const end = this.input.value.length;
    this.input.setSelectionRange(end, end);
  }

  blur(): void {
    this.input.blur();
  }

  setEnabled(isEnabled: boolean): void {
    this.input.disabled = !isEnabled;
  }

  setVisible(isVisible: boolean): void {
    this.element.setVisible(isVisible);
    // Phaser 는 다음 렌더에서야 display 를 바꾸는데, display:none 인 input 은 focus 를 받지 못한다.
    this.input.style.display = isVisible ? 'block' : 'none';
  }

  destroy(): void {
    this.element.destroy();
  }
}
