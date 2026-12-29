import type Phaser from 'phaser';
import type { ButtonView } from '../../ui/state/buttonPointer.js';
import { Button, QUIET_PADDING_PX } from '../../ui/view/widgets/Button.js';
import { createRetryIconButton } from './retryIcon.js';
import {
  CONFIRM_ACCEPT_BUTTON,
  CONFIRM_BUTTON_PADDING_X_PX,
  CONFIRM_CANCEL_BUTTON,
} from '../../ui/view/widgets/ConfirmDialog.js';
import { ModalFrame } from '../../ui/view/widgets/ModalFrame.js';
import type { PointerActions } from '../../ui/view/input/hoverTarget.js';
import { CELESTIAL_COLORS, typeStyle } from '../../ui/view/theme.js';
import { clamp } from '../../../range.js';
import { INPUT_OFFSET_RANGE_MS } from '../../../rhythm/playTiming.js';
import { CALIBRATION_TAP_COUNT } from '../state/calibration.js';
import type { CalibrationButton } from '../state/calibration.js';

export type CalibrationPanelBody =
  | {
      readonly kind: 'result';
      readonly recommendedValue: string;
      readonly currentMs: number;
      readonly currentValue: string;
      readonly differencesMs: readonly number[];
      readonly meanDifferenceMs: number;
    }
  | { readonly kind: 'message'; readonly message: string };

export interface CalibrationPanelContent {
  readonly body: CalibrationPanelBody;
  readonly buttons: readonly CalibrationButton[];
  readonly labels: Readonly<Record<Exclude<CalibrationButton, 'retry'>, string>>;
}

const PANEL_WIDTH_PX = 800;
const PADDING = {
  topPx: 38,
  sidePx: 44,
  bottomPx: 34,
} as const;
const CONTENT_WIDTH_PX = PANEL_WIDTH_PX - PADDING.sidePx * 2;
const CENTER_X_PX = PANEL_WIDTH_PX / 2;
const TITLE = 'CALIBRATE';
const RESULT_LABEL = 'OFFSET';
const FAST_LABEL = 'FAST';
const SLOW_LABEL = 'SLOW';
const TITLE_TYPE = {
  sizePx: 26,
  weight: 700,
} as const;
const HEADER_SEPARATOR_GAP_PX = 22;
const CONTENT_GAP_PX = 30;
const CAPTION_TYPE = {
  sizePx: 14,
  weight: 600,
} as const;
const CAPTION_LETTER_SPACING_PX = 2;
const VALUE_TYPE = {
  sizePx: 36,
  weight: 700,
} as const;
const CURRENT_TYPE = {
  sizePx: 15,
  weight: 600,
} as const;
const VALUE_GAP_PX = 6;
const STRIP_GAP_PX = 40;
const CURRENT_GAP_PX = 10;
const STRIP_HEIGHT_PX = 58;
const STRIP_LABEL_GAP_PX = 10;
const STRIP_LABEL_TYPE = {
  sizePx: 13,
  weight: 500,
} as const;
const STRIP_AXIS_ALPHA = 0.6;
const TAP_MARK = {
  widthPx: 2,
  heightPx: 26,
  alpha: 0.7,
} as const;
const MEAN_MARK = {
  widthPx: 3,
  heightPx: 46,
} as const;
const MAX_STRIP_MARK_COUNT = CALIBRATION_TAP_COUNT;
const AVERAGE_GAP_PX = 24;
const AVERAGE_TYPE = {
  sizePx: 15,
  weight: 500,
} as const;
const MESSAGE_TYPE = {
  sizePx: 18,
  weight: 500,
} as const;
const BUTTONS_GAP_PX = 30;
const BUTTON_GAP_PX = 18;
const SEPARATOR_ALPHA = 0.5;

type ShownObject = Phaser.GameObjects.GameObject & Phaser.GameObjects.Components.Visible;

export class CalibrationPanel {
  private readonly frame: ModalFrame;
  private readonly title: Phaser.GameObjects.Text;
  private readonly headerSeparator: Phaser.GameObjects.Rectangle;
  private readonly result: {
    readonly objects: readonly ShownObject[];
    readonly label: Phaser.GameObjects.Text;
    readonly value: Phaser.GameObjects.Text;
    readonly current: Phaser.GameObjects.Text;
    readonly axis: Phaser.GameObjects.Rectangle;
    readonly currentTick: Phaser.GameObjects.Rectangle;
    readonly marks: readonly Phaser.GameObjects.Rectangle[];
    readonly mean: Phaser.GameObjects.Rectangle;
    readonly fast: Phaser.GameObjects.Text;
    readonly slow: Phaser.GameObjects.Text;
    readonly average: Phaser.GameObjects.Text;
  };
  private readonly message: Phaser.GameObjects.Text;
  private readonly buttons: Readonly<Record<CalibrationButton, Button>>;

  constructor(scene: Phaser.Scene, pointers: Readonly<Record<CalibrationButton, PointerActions>>) {
    this.frame = new ModalFrame(scene, null);
    this.title = scene.add
      .text(PADDING.sidePx, 0, TITLE, typeStyle(TITLE_TYPE, CELESTIAL_COLORS.textPrimary))
      .setOrigin(0, 1);
    this.headerSeparator = scene.add
      .rectangle(PADDING.sidePx, 0, CONTENT_WIDTH_PX, 1, CELESTIAL_COLORS.border, SEPARATOR_ALPHA)
      .setOrigin(0, 0);

    const captionStyle = {
      ...typeStyle(CAPTION_TYPE, CELESTIAL_COLORS.textSecondary),
      letterSpacing: CAPTION_LETTER_SPACING_PX,
    };
    const label = scene.add.text(CENTER_X_PX, 0, RESULT_LABEL, captionStyle).setOrigin(0.5, 0);
    const value = scene.add
      .text(CENTER_X_PX, 0, '', typeStyle(VALUE_TYPE, CELESTIAL_COLORS.textPrimary))
      .setOrigin(0.5, 0);
    const current = scene.add
      .text(0, 0, '', typeStyle(CURRENT_TYPE, CELESTIAL_COLORS.textSecondary))
      .setOrigin(0.5, 0);
    const axis = scene.add
      .rectangle(PADDING.sidePx, 0, CONTENT_WIDTH_PX, 1, CELESTIAL_COLORS.border, STRIP_AXIS_ALPHA)
      .setOrigin(0, 0.5);
    const currentTick = scene.add
      .rectangle(0, 0, 1, STRIP_HEIGHT_PX, CELESTIAL_COLORS.border, STRIP_AXIS_ALPHA)
      .setOrigin(0.5, 0);
    const marks = Array.from({ length: MAX_STRIP_MARK_COUNT }, () =>
      scene.add
        .rectangle(
          0,
          0,
          TAP_MARK.widthPx,
          TAP_MARK.heightPx,
          CELESTIAL_COLORS.textSecondary,
          TAP_MARK.alpha,
        )
        .setOrigin(0.5, 0.5),
    );
    const mean = scene.add
      .rectangle(0, 0, MEAN_MARK.widthPx, MEAN_MARK.heightPx, CELESTIAL_COLORS.highlight)
      .setOrigin(0.5, 0.5);
    const fast = scene.add
      .text(
        PADDING.sidePx,
        0,
        FAST_LABEL,
        typeStyle(STRIP_LABEL_TYPE, CELESTIAL_COLORS.textSecondary),
      )
      .setOrigin(0, 1);
    const slow = scene.add
      .text(
        PADDING.sidePx + CONTENT_WIDTH_PX,
        0,
        SLOW_LABEL,
        typeStyle(STRIP_LABEL_TYPE, CELESTIAL_COLORS.textSecondary),
      )
      .setOrigin(1, 1);
    const average = scene.add
      .text(CENTER_X_PX, 0, '', typeStyle(AVERAGE_TYPE, CELESTIAL_COLORS.textSecondary))
      .setOrigin(0.5, 0);
    this.result = {
      objects: [label, value, current, axis, currentTick, ...marks, mean, fast, slow, average],
      label,
      value,
      current,
      axis,
      currentTick,
      marks,
      mean,
      fast,
      slow,
      average,
    };
    this.message = scene.add
      .text(PADDING.sidePx, 0, '', typeStyle(MESSAGE_TYPE, CELESTIAL_COLORS.textPrimary))
      .setOrigin(0, 0);

    const createButton = (button: Exclude<CalibrationButton, 'retry'>): Button =>
      new Button(scene, 0, 0, {
        ...(button === 'apply' ? CONFIRM_ACCEPT_BUTTON : CONFIRM_CANCEL_BUTTON),
        label: '',
        pointer: pointers[button],
      });
    this.buttons = {
      retry: createRetryIconButton(scene, pointers.retry),
      cancel: createButton('cancel'),
      apply: createButton('apply'),
    };
    this.frame.container.add([
      this.title,
      this.headerSeparator,
      ...this.result.objects,
      this.message,
      this.buttons.retry,
      this.buttons.cancel,
      this.buttons.apply,
    ]);
  }

  render(content: CalibrationPanelContent | null): void {
    if (content === null) {
      this.frame.render(false);
      return;
    }
    const titleBottomYPx = PADDING.topPx + this.title.height;
    this.title.setY(titleBottomYPx);
    const separatorYPx = titleBottomYPx + HEADER_SEPARATOR_GAP_PX;
    this.headerSeparator.setY(separatorYPx);
    this.buttons.retry
      .setVisible(content.buttons.includes('retry'))
      .setPosition(
        PADDING.sidePx + CONTENT_WIDTH_PX + QUIET_PADDING_PX.xPx - this.buttons.retry.width,
        titleBottomYPx - (this.title.height + this.buttons.retry.height) / 2,
      );
    const contentTopYPx = separatorYPx + CONTENT_GAP_PX;
    const { body } = content;
    this.result.objects.forEach((object) => object.setVisible(body.kind === 'result'));
    this.message.setVisible(body.kind === 'message');
    let bodyBottomYPx: number;
    if (body.kind === 'result') {
      bodyBottomYPx = this.renderResult(body, contentTopYPx);
    } else {
      this.message.setText(body.message).setY(contentTopYPx);
      bodyBottomYPx = contentTopYPx + this.message.height;
    }
    const buttonsTopYPx = bodyBottomYPx + BUTTONS_GAP_PX;
    const lastButtonOverhangPx = content.buttons.includes('apply')
      ? 0
      : CONFIRM_BUTTON_PADDING_X_PX;
    let rightXPx = PADDING.sidePx + CONTENT_WIDTH_PX + lastButtonOverhangPx;
    let buttonsHeightPx = 0;
    for (const key of ['apply', 'cancel'] as const) {
      const button = this.buttons[key];
      const isShown = content.buttons.includes(key);
      button.setVisible(isShown);
      if (!isShown) {
        continue;
      }
      button.setContent({
        kind: 'label',
        label: content.labels[key],
      });
      button.setPosition(rightXPx - button.width, buttonsTopYPx);
      rightXPx -= button.width + BUTTON_GAP_PX;
      buttonsHeightPx = Math.max(buttonsHeightPx, button.height);
    }
    const panelHeightPx = buttonsTopYPx + buttonsHeightPx + PADDING.bottomPx;
    this.frame.panel.setSize(PANEL_WIDTH_PX, panelHeightPx);
    this.frame.placePanel(PANEL_WIDTH_PX, panelHeightPx);
    if (!this.frame.container.visible) {
      this.frame.render(true);
    }
  }

  renderButtons(views: Readonly<Record<CalibrationButton, ButtonView>>): void {
    this.buttons.retry.render(views.retry);
    this.buttons.cancel.render(views.cancel);
    this.buttons.apply.render(views.apply);
  }

  private renderResult(
    body: Extract<CalibrationPanelBody, { kind: 'result' }>,
    topYPx: number,
  ): number {
    const { label, value, current, axis, currentTick, marks, mean, fast, slow, average } =
      this.result;
    label.setY(topYPx);
    value.setText(body.recommendedValue).setY(topYPx + label.height + VALUE_GAP_PX);
    const currentTopYPx = value.y + value.height + STRIP_GAP_PX;
    current.setText(body.currentValue);
    const stripTopYPx = currentTopYPx + current.height + CURRENT_GAP_PX;
    const stripCenterYPx = stripTopYPx + STRIP_HEIGHT_PX / 2;
    axis.setY(stripCenterYPx);
    const getMarkXPx = (differenceMs: number): number =>
      CENTER_X_PX +
      (clamp(differenceMs, INPUT_OFFSET_RANGE_MS.min, INPUT_OFFSET_RANGE_MS.max) /
        INPUT_OFFSET_RANGE_MS.max) *
        (CONTENT_WIDTH_PX / 2);
    for (const [index, mark] of marks.entries()) {
      const differenceMs = body.differencesMs[index];
      mark.setVisible(differenceMs !== undefined);
      if (differenceMs !== undefined) {
        mark.setPosition(getMarkXPx(differenceMs), stripCenterYPx);
      }
    }
    mean.setPosition(getMarkXPx(body.meanDifferenceMs), stripCenterYPx);
    const currentXPx = getMarkXPx(-body.currentMs);
    currentTick.setPosition(currentXPx, stripTopYPx);
    current.setPosition(
      clamp(
        currentXPx,
        PADDING.sidePx + current.width / 2,
        PADDING.sidePx + CONTENT_WIDTH_PX - current.width / 2,
      ),
      currentTopYPx,
    );
    fast.setY(stripCenterYPx - STRIP_LABEL_GAP_PX);
    slow.setY(stripCenterYPx - STRIP_LABEL_GAP_PX);
    const averageMs = Math.round(Math.abs(body.meanDifferenceMs));
    const averageSide = body.meanDifferenceMs < 0 ? FAST_LABEL : SLOW_LABEL;
    average
      .setText(`AVG ${averageMs}ms ${averageSide}`)
      .setY(stripTopYPx + STRIP_HEIGHT_PX + AVERAGE_GAP_PX);
    return average.y + average.height;
  }
}
