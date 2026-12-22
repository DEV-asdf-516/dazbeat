import type Phaser from 'phaser';
import { FEEDBACK_BODY_MAX_LENGTH, FEEDBACK_KINDS } from '../../../data/feedback.js';
import type { FeedbackKind } from '../../../data/feedback.js';
import { GAME_HEIGHT, GAME_WIDTH } from '../../app/config.js';
import type { ButtonView } from '../../ui/state/buttonPointer.js';
import { HOVER_CURSOR } from '../../ui/view/input/cursor.js';
import { bindPointer } from '../../ui/view/input/hoverTarget.js';
import type { PointerActions } from '../../ui/view/input/hoverTarget.js';
import { getBrushRectTexture } from '../../ui/view/textures/brushRect.js';
import { ensurePanelTailTexture } from '../../ui/view/textures/panelTail.js';
import { Button } from '../../ui/view/widgets/Button.js';
import {
  CONFIRM_ACCEPT_BUTTON,
  CONFIRM_CANCEL_BUTTON,
} from '../../ui/view/widgets/ConfirmDialog.js';
import { PANEL_TITLE_TEXT_STYLE } from '../../ui/view/widgets/ControlsOverlay.js';
import { ModalPanel } from '../../ui/view/widgets/ModalPanel.js';
import { TextInput } from '../../ui/view/widgets/TextInput.js';
import {
  CELESTIAL_COLORS,
  MODAL,
  SCREEN_LAYOUT,
  STATUS_COLORS,
  setTextColor,
  typeStyle,
} from '../../ui/view/theme.js';
import type { FeedbackPhase } from '../state/feedbackPanel.js';

export interface FeedbackPanelLabels {
  readonly kinds: Readonly<Record<FeedbackKind, string>>;
  readonly placeholder: string;
  readonly cancel: string;
  readonly send: string;
  readonly failed: string;
}

interface KindPill {
  readonly background: Phaser.GameObjects.Image;
  readonly label: Phaser.GameObjects.Text;
  readonly selectedTexture: string;
  readonly idleTexture: string;
}

const PANEL_WIDTH_PX = 540;
const PADDING_PX = 28;
const CONTENT_WIDTH_PX = PANEL_WIDTH_PX - PADDING_PX * 2;
const ICON_GAP_PX = 22;
const TITLE_PILLS_GAP_PX = 16;
const PILL = {
  heightPx: 34,
  paddingXPx: 16,
  gapPx: 8,
  borderWidthPx: 1,
  selectedBorderAlpha: 0.9,
  selectedFillAlpha: 0.16,
  idleBorderAlpha: 0.7,
  idleFillAlpha: 0.6,
} as const;
const PILL_TYPE = {
  sizePx: 15,
  weight: 600,
} as const;
const PILLS_INPUT_GAP_PX = 16;
const INPUT_HEIGHT_PX = 150;
const INPUT_TYPE = {
  sizePx: 16,
  weight: 500,
} as const;
const INPUT_FAILURE_GAP_PX = 6;
const FAILURE_ACTIONS_GAP_PX = 10;
const STATUS_TYPE = {
  sizePx: 14,
  weight: 500,
} as const;
const BUTTON_GAP_PX = 12;
const TAIL_ANGLE_DEG = -90;

export class FeedbackPanel {
  readonly input: TextInput;
  private readonly blocker: Phaser.GameObjects.Rectangle;
  private readonly container: Phaser.GameObjects.Container;
  private readonly pills: Readonly<Record<FeedbackKind, KindPill>>;
  private readonly count: Phaser.GameObjects.Text;
  private readonly failure: Phaser.GameObjects.Text;
  private readonly cancel: Button;
  private readonly send: Button;

  constructor(
    scene: Phaser.Scene,
    icon: { readonly centerXPx: number; readonly topYPx: number },
    labels: FeedbackPanelLabels,
    pointer: {
      readonly cancel: PointerActions;
      readonly backdrop: PointerActions;
      readonly send: PointerActions;
      readonly kind: (kind: FeedbackKind) => PointerActions;
    },
  ) {
    this.blocker = scene.add
      .rectangle(0, 0, GAME_WIDTH, GAME_HEIGHT, CELESTIAL_COLORS.background, 0)
      .setOrigin(0, 0)
      .setInteractive()
      .setDepth(MODAL.depth)
      .setVisible(false);
    bindPointer(this.blocker, pointer.backdrop);
    const panel = new ModalPanel(scene);
    const title = scene.add.text(PADDING_PX, PADDING_PX, 'FEEDBACK', PANEL_TITLE_TEXT_STYLE);
    const pillsTopYPx = title.y + title.height + TITLE_PILLS_GAP_PX;
    let pillXPx = PADDING_PX;
    const pillObjects: Phaser.GameObjects.GameObject[] = [];
    const createPill = (kind: FeedbackKind): KindPill => {
      const label = scene.add
        .text(0, pillsTopYPx + PILL.heightPx / 2, labels.kinds[kind], typeStyle(PILL_TYPE, 0))
        .setOrigin(0.5, 0.5);
      const widthPx = Math.ceil(label.width) + PILL.paddingXPx * 2;
      const pillTexture = (look: {
        readonly fillColor: number;
        readonly fillAlpha: number;
        readonly borderColor: number;
        readonly borderAlpha: number;
      }): string =>
        getBrushRectTexture(scene, {
          widthPx,
          heightPx: PILL.heightPx,
          radiusPx: PILL.heightPx / 2,
          fillColor: look.fillColor,
          fillAlpha: look.fillAlpha,
          border: {
            color: look.borderColor,
            alpha: look.borderAlpha,
            widthPx: PILL.borderWidthPx,
          },
        });
      const selectedTexture = pillTexture({
        fillColor: CELESTIAL_COLORS.selected,
        fillAlpha: PILL.selectedFillAlpha,
        borderColor: CELESTIAL_COLORS.selected,
        borderAlpha: PILL.selectedBorderAlpha,
      });
      const idleTexture = pillTexture({
        fillColor: CELESTIAL_COLORS.surface,
        fillAlpha: PILL.idleFillAlpha,
        borderColor: CELESTIAL_COLORS.border,
        borderAlpha: PILL.idleBorderAlpha,
      });
      const background = scene.add
        .image(pillXPx, pillsTopYPx, idleTexture)
        .setOrigin(0, 0)
        .setInteractive({ cursor: HOVER_CURSOR });
      bindPointer(background, pointer.kind(kind));
      label.setX(pillXPx + widthPx / 2);
      pillXPx += widthPx + PILL.gapPx;
      pillObjects.push(background, label);
      return {
        background,
        label,
        selectedTexture,
        idleTexture,
      };
    };
    this.pills = {
      bug: createPill('bug'),
      improvement: createPill('improvement'),
      other: createPill('other'),
    };
    const inputTopYPx = pillsTopYPx + PILL.heightPx + PILLS_INPUT_GAP_PX;
    const inputBottomYPx = inputTopYPx + INPUT_HEIGHT_PX;
    this.failure = scene.add
      .text(
        PADDING_PX,
        inputBottomYPx + INPUT_FAILURE_GAP_PX,
        labels.failed,
        typeStyle(STATUS_TYPE, STATUS_COLORS.danger),
      )
      .setVisible(false);
    const actionsTopYPx = this.failure.y + this.failure.height + FAILURE_ACTIONS_GAP_PX;
    this.send = new Button(scene, 0, actionsTopYPx, {
      ...CONFIRM_ACCEPT_BUTTON,
      label: labels.send,
      pointer: pointer.send,
    });
    this.cancel = new Button(scene, 0, actionsTopYPx, {
      ...CONFIRM_CANCEL_BUTTON,
      label: labels.cancel,
      pointer: pointer.cancel,
    });
    const sendXPx = PANEL_WIDTH_PX - PADDING_PX - this.send.width;
    this.send.setX(sendXPx);
    this.cancel.setX(sendXPx - BUTTON_GAP_PX - this.cancel.width);
    this.count = scene.add
      .text(
        PADDING_PX,
        actionsTopYPx + this.send.height / 2,
        '',
        typeStyle(STATUS_TYPE, CELESTIAL_COLORS.textSecondary),
      )
      .setOrigin(0, 0.5);
    const panelHeightPx = actionsTopYPx + this.send.height + PADDING_PX;
    panel.setSize(PANEL_WIDTH_PX, panelHeightPx);
    const leftXPx = SCREEN_LAYOUT.rightXPx - PANEL_WIDTH_PX;
    const topYPx = icon.topYPx - ICON_GAP_PX - panelHeightPx;
    const tail = scene.add
      .image(icon.centerXPx - leftXPx, panelHeightPx, ensurePanelTailTexture(scene))
      .setOrigin(1, 0.5)
      .setAngle(TAIL_ANGLE_DEG);
    this.container = scene.add
      .container(leftXPx, topYPx, [
        ...panel.objects,
        tail,
        title,
        ...pillObjects,
        this.failure,
        this.count,
        this.cancel,
        this.send,
      ])
      .setDepth(MODAL.depth)
      .setVisible(false);
    this.input = new TextInput(
      scene,
      {
        leftPx: leftXPx + PADDING_PX,
        topYPx: topYPx + inputTopYPx,
        widthPx: CONTENT_WIDTH_PX,
        heightPx: INPUT_HEIGHT_PX,
      },
      {
        label: labels.placeholder,
        maxLength: FEEDBACK_BODY_MAX_LENGTH,
        type: INPUT_TYPE,
        enterKeyHint: 'enter',
        isMultiline: true,
      },
    );
    this.input.setVisible(false);
  }

  render(
    view: {
      readonly body: string;
      readonly charCount: number;
      readonly phase: FeedbackPhase;
      readonly isInputCovered: boolean;
    } | null,
  ): void {
    if (view === null) {
      this.input.blur();
      this.input.setVisible(false);
      this.container.setVisible(false);
      this.blocker.setVisible(false);
      return;
    }
    if (!this.container.visible) {
      this.blocker.setVisible(true);
      this.container.setVisible(true);
      this.input.setText(view.body);
    }
    this.count.setText(`${view.charCount} / ${FEEDBACK_BODY_MAX_LENGTH}`);
    this.failure.setVisible(view.phase === 'failed');
    this.input.setEnabled(view.phase !== 'sending');
    if (view.isInputCovered) {
      this.input.blur();
      this.input.setVisible(false);
    } else if (!this.input.isVisible) {
      this.input.setVisible(true);
      this.input.focus();
    }
  }

  renderButtons(cancel: ButtonView, send: ButtonView, selectedKind: FeedbackKind | null): void {
    this.cancel.render(cancel);
    this.send.render(send);
    for (const kind of FEEDBACK_KINDS) {
      const { background, label, selectedTexture, idleTexture } = this.pills[kind];
      const isSelected = kind === selectedKind;
      background.setTexture(isSelected ? selectedTexture : idleTexture);
      setTextColor(
        label,
        isSelected ? CELESTIAL_COLORS.textPrimary : CELESTIAL_COLORS.textSecondary,
      );
    }
  }
}
