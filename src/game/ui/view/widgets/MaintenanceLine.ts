import type Phaser from 'phaser';
import { CELESTIAL_COLORS, STATUS_COLORS, typeStyle } from '../theme.js';
import { IDENTITY_TEXT_SHADOW_BLUR_PX, IDENTITY_TEXT_SHADOW_COLOR } from './accountCard.js';

export type MaintenanceLineAnchor = 'middle' | 'bottom';

const KEYWORD = 'MAINTENANCE';
const KEYWORD_TYPE = {
  sizePx: 22,
  weight: 700,
} as const;
const KEYWORD_LETTER_SPACING_PX = 2;
const VALUE_TYPE = {
  sizePx: 22,
  weight: 500,
} as const;
const VALUE_GAP_PX = 16;
const ORIGIN_Y: Record<MaintenanceLineAnchor, number> = {
  middle: 0.5,
  bottom: 1,
};

export class MaintenanceLine {
  private readonly keyword: Phaser.GameObjects.Text;
  private readonly value: Phaser.GameObjects.Text;

  constructor(
    scene: Phaser.Scene,
    options: { readonly xPx: number; readonly yPx: number; readonly anchor: MaintenanceLineAnchor },
  ) {
    const originY = ORIGIN_Y[options.anchor];
    this.keyword = scene.add
      .text(options.xPx, options.yPx, KEYWORD, {
        ...typeStyle(KEYWORD_TYPE, STATUS_COLORS.caution),
        letterSpacing: KEYWORD_LETTER_SPACING_PX,
      })
      .setOrigin(0, originY)
      .setShadow(0, 1, IDENTITY_TEXT_SHADOW_COLOR, IDENTITY_TEXT_SHADOW_BLUR_PX, false, true)
      .setVisible(false);
    this.value = scene.add
      .text(
        options.xPx + this.keyword.width + VALUE_GAP_PX,
        options.yPx,
        '',
        typeStyle(VALUE_TYPE, CELESTIAL_COLORS.textPrimary),
      )
      .setOrigin(0, originY)
      .setShadow(0, 1, IDENTITY_TEXT_SHADOW_COLOR, IDENTITY_TEXT_SHADOW_BLUR_PX, false, true)
      .setVisible(false);
  }

  render(text: string | null): void {
    this.keyword.setVisible(text !== null);
    this.value.setText(text ?? '').setVisible(text !== null);
  }
}
