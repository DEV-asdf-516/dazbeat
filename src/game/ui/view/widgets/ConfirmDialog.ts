import type Phaser from 'phaser';
import type { ButtonView } from '../../state/buttonPointer.js';
import { Button } from './Button.js';
import type { ButtonOptions, QuietButtonColors, SecondaryButtonColors } from './Button.js';
import type { PointerActions } from '../input/hoverTarget.js';
import { ModalFrame } from './ModalFrame.js';
import { CELESTIAL_COLORS, STATUS_COLORS, typeStyle } from '../theme.js';

export type ConfirmTone = 'default' | 'danger';

export interface ConfirmDialogContent {
  title: string;
  body: string;
  /** 본문 아래에 본문보다 밝고 굵게 보인다. */
  emphasis?: string;
  /** null 이면 취소 버튼 없이 수락 버튼 하나만 보인다. */
  cancelLabel: string | null;
  acceptLabel: string;
  acceptTone: ConfirmTone;
}

const PANEL_WIDTH_PX = 480;
const PADDING_PX = 32;
const CONTENT_WIDTH_PX = PANEL_WIDTH_PX - PADDING_PX * 2;
const BODY_GAP_PX = 12;
const ACTIONS_GAP_PX = 28;
const BUTTON_GAP_PX = 12;
const BUTTON_HEIGHT_PX = 44;
export const CONFIRM_BUTTON_PADDING_X_PX = 20;
const BUTTON_BORDER_PX = 1;
const BUTTON_HOVER_FILL = 0x1a2740;
const TITLE_TYPE = {
  sizePx: 22,
  weight: 600,
} as const;
const BODY_TYPE = {
  sizePx: 15,
  weight: 400,
} as const;
const EMPHASIS_TYPE = {
  ...BODY_TYPE,
  weight: 600,
} as const;
const EMPHASIS_GAP_PX = 24;
const BUTTON_LABEL_TYPE = {
  sizePx: 16,
  weight: 500,
} as const;
// Phaser 기본 줄 높이(글자 크기의 약 1.2배)에 더해 제목 약 1.35, 본문 약 1.55 의 줄높이로 맞춘다.
const TITLE_LINE_SPACING_PX = 4;
const BODY_LINE_SPACING_PX = 6;

const CANCEL_BUTTON_COLORS: Partial<QuietButtonColors> = {
  label: CELESTIAL_COLORS.textSecondary,
  emphasizedLabel: CELESTIAL_COLORS.textPrimary,
  hoverFill: BUTTON_HOVER_FILL,
  disabledLabel: CELESTIAL_COLORS.border,
};
const ACCEPT_BUTTON_COLORS: Partial<SecondaryButtonColors> = {
  fill: null,
  disabledLabel: CELESTIAL_COLORS.border,
  disabledBorder: CELESTIAL_COLORS.border,
};
const ACCEPT_TONE_COLORS: Record<ConfirmTone, number> = {
  default: CELESTIAL_COLORS.selected,
  danger: STATUS_COLORS.danger,
};
const ACCEPT_TONE_FILLS: Record<ConfirmTone, { hover: number; pressed: number }> = {
  default: {
    hover: BUTTON_HOVER_FILL,
    pressed: CELESTIAL_COLORS.surfaceHover,
  },
  danger: {
    hover: 0x4a2230,
    pressed: 0x5e2a3a,
  },
};

type ButtonStyle<V extends ButtonOptions['kind']> = Omit<
  Extract<ButtonOptions, { kind: V }>,
  'label' | 'pointer'
>;

function createAcceptStyle(tone: ConfirmTone): ButtonStyle<'secondary'> {
  const toneColor = ACCEPT_TONE_COLORS[tone];
  return {
    kind: 'secondary',
    heightPx: BUTTON_HEIGHT_PX,
    paddingXPx: CONFIRM_BUTTON_PADDING_X_PX,
    labelType: BUTTON_LABEL_TYPE,
    borderWidthPx: BUTTON_BORDER_PX,
    focus: 'glow',
    colors: {
      ...ACCEPT_BUTTON_COLORS,
      border: toneColor,
      hoverBorder: toneColor,
      label: toneColor,
      hoverFill: ACCEPT_TONE_FILLS[tone].hover,
      pressedFill: ACCEPT_TONE_FILLS[tone].pressed,
    },
  };
}

const ACCEPT_STYLES: Readonly<Record<ConfirmTone, ButtonStyle<'secondary'>>> = {
  default: createAcceptStyle('default'),
  danger: createAcceptStyle('danger'),
};

// 다른 창도 확인 창과 같은 버튼을 쓰도록 생성 옵션을 이곳 하나에서 정한다.
export const CONFIRM_CANCEL_BUTTON: ButtonStyle<'quiet'> = {
  kind: 'quiet',
  heightPx: BUTTON_HEIGHT_PX,
  paddingXPx: CONFIRM_BUTTON_PADDING_X_PX,
  focus: 'slide',
  colors: CANCEL_BUTTON_COLORS,
  labelType: BUTTON_LABEL_TYPE,
};
export const CONFIRM_ACCEPT_BUTTON: ButtonStyle<'secondary'> = ACCEPT_STYLES.default;

export class ConfirmDialog {
  private readonly frame: ModalFrame;
  private readonly title: Phaser.GameObjects.Text;
  private readonly body: Phaser.GameObjects.Text;
  private readonly emphasis: Phaser.GameObjects.Text;
  private readonly cancel: Button;
  // 색 묶음을 바꾸는 가변 필드를 두지 않도록 톤마다 수락 버튼을 하나씩 두고 내용의 톤인 것만 보인다.
  private readonly accepts: Readonly<Record<ConfirmTone, Button>>;

  constructor(scene: Phaser.Scene, pointer: { cancel: PointerActions; accept: PointerActions }) {
    this.frame = new ModalFrame(scene, null);
    this.title = scene.add.text(PADDING_PX, 0, '', {
      ...typeStyle(TITLE_TYPE, CELESTIAL_COLORS.textPrimary),
      lineSpacing: TITLE_LINE_SPACING_PX,
      wordWrap: {
        width: CONTENT_WIDTH_PX,
        useAdvancedWrap: true,
      },
    });
    this.body = scene.add.text(PADDING_PX, 0, '', {
      ...typeStyle(BODY_TYPE, CELESTIAL_COLORS.textSecondary),
      lineSpacing: BODY_LINE_SPACING_PX,
      wordWrap: {
        width: CONTENT_WIDTH_PX,
        useAdvancedWrap: true,
      },
    });
    this.emphasis = scene.add.text(PADDING_PX, 0, '', {
      ...typeStyle(EMPHASIS_TYPE, CELESTIAL_COLORS.textPrimary),
      lineSpacing: BODY_LINE_SPACING_PX,
      wordWrap: {
        width: CONTENT_WIDTH_PX,
        useAdvancedWrap: true,
      },
    });
    this.cancel = new Button(scene, 0, 0, {
      ...CONFIRM_CANCEL_BUTTON,
      label: '',
      pointer: pointer.cancel,
    });
    const createAccept = (tone: ConfirmTone): Button =>
      new Button(scene, 0, 0, {
        ...ACCEPT_STYLES[tone],
        label: '',
        pointer: pointer.accept,
      });
    this.accepts = {
      default: createAccept('default'),
      danger: createAccept('danger'),
    };
    this.frame.container.add([
      this.title,
      this.body,
      this.emphasis,
      this.cancel,
      this.accepts.default,
      this.accepts.danger,
    ]);
  }

  /** null 이면 닫는다. 열린 채 다시 부르면 내용과 배치만 바꾸고 열림 페이드는 다시 걸지 않는다. */
  render(content: ConfirmDialogContent | null): void {
    if (content === null) {
      this.frame.render(false);
      return;
    }
    this.title.setText(content.title).setY(PADDING_PX);
    this.body.setText(content.body).setY(this.title.y + this.title.height + BODY_GAP_PX);
    let contentBottomYPx = this.body.y + this.body.height;
    this.emphasis.setVisible(content.emphasis !== undefined);
    if (content.emphasis !== undefined) {
      this.emphasis.setText(content.emphasis).setY(contentBottomYPx + EMPHASIS_GAP_PX);
      contentBottomYPx = this.emphasis.y + this.emphasis.height;
    }
    const accept = this.accepts[content.acceptTone];
    this.accepts.default.setVisible(content.acceptTone === 'default');
    this.accepts.danger.setVisible(content.acceptTone === 'danger');
    // 버튼 폭은 라벨에 맞춰지므로 라벨을 먼저 정한다.
    accept.setContent({
      kind: 'label',
      label: content.acceptLabel,
    });
    const actionsTopYPx = contentBottomYPx + ACTIONS_GAP_PX;
    const acceptXPx = PANEL_WIDTH_PX - PADDING_PX - accept.width;
    accept.setPosition(acceptXPx, actionsTopYPx);
    this.cancel.setVisible(content.cancelLabel !== null);
    if (content.cancelLabel !== null) {
      this.cancel.setContent({
        kind: 'label',
        label: content.cancelLabel,
      });
      this.cancel.setPosition(acceptXPx - BUTTON_GAP_PX - this.cancel.width, actionsTopYPx);
    }
    const panelHeightPx = actionsTopYPx + BUTTON_HEIGHT_PX + PADDING_PX;
    this.frame.panel.setSize(PANEL_WIDTH_PX, panelHeightPx);
    this.frame.placePanel(PANEL_WIDTH_PX, panelHeightPx);
    if (!this.frame.container.visible) {
      this.frame.render(true);
    }
  }

  renderButtons(cancel: ButtonView, accept: ButtonView): void {
    this.cancel.render(cancel);
    this.accepts.default.render(accept);
    this.accepts.danger.render(accept);
  }
}
