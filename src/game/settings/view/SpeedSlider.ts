import type Phaser from 'phaser';
import { getFraction, lerp } from '../../../range.js';
import { SETTINGS_LIMITS } from '../../../storage/settings.js';
import type { CelestialAtlasPresentation } from '../../celestial/state/celestialCatalog.js';
import { addCelestialSprite } from '../../celestial/view/celestialSprites.js';
import {
  STAR_RAIL_BRIGHT,
  STAR_RAIL_BRIGHT_COLOR,
  STAR_RAIL_DIM,
  STAR_RAIL_PADDING_PX,
  ensureStarRailTexture,
} from '../../ui/view/widgets/starRail.js';
import type { StarRailDot } from '../../ui/view/widgets/starRail.js';
import { CELESTIAL_COLORS, typeStyle } from '../../ui/view/theme.js';
import { SCROLL_SPEED_MULTIPLIER_BASE_PX_PER_SECOND } from '../state/settingsRowView.js';

const HANDLE_SCALE = 0.26;
const VALUE_TYPE = {
  sizePx: 18,
  weight: 600,
} as const;
const VALUE_GAP_PX = 14;
const DOT_MULTIPLIER_STEP = 0.5;
const MAX_DOT_MULTIPLIER =
  SETTINGS_LIMITS.scrollSpeedPxPerSecond.max / SCROLL_SPEED_MULTIPLIER_BASE_PX_PER_SECOND;
const RAIL_TEXTURE_KEYS = {
  dim: 'speedSlider:dimRail',
  bright: 'speedSlider:brightRail',
} as const;

export interface SpeedSliderLayout {
  readonly leftXPx: number;
  readonly rightXPx: number;
  readonly centerYPx: number;
}

export class SpeedSlider {
  private readonly dimRail: Phaser.GameObjects.Image;
  private readonly brightRail: Phaser.GameObjects.Image;
  private readonly handle: Phaser.GameObjects.Sprite;
  private readonly value: Phaser.GameObjects.Text;

  constructor(
    scene: Phaser.Scene,
    handlePresentation: CelestialAtlasPresentation,
    private readonly layout: SpeedSliderLayout,
  ) {
    const { leftXPx, rightXPx, centerYPx } = layout;
    const railWidthPx = rightXPx - leftXPx;
    const dotCount = MAX_DOT_MULTIPLIER / DOT_MULTIPLIER_STEP;
    const dotMultipliers = Array.from(
      { length: dotCount },
      (_, index) => (index + 1) * DOT_MULTIPLIER_STEP,
    );
    const getDots = (color: number): readonly StarRailDot[] =>
      dotMultipliers.map((multiplier) => ({
        xPx: this.getRailOffsetXPx(multiplier * SCROLL_SPEED_MULTIPLIER_BASE_PX_PER_SECOND),
        isInteger: Number.isInteger(multiplier),
        color,
      }));
    ensureStarRailTexture(scene, RAIL_TEXTURE_KEYS.dim, STAR_RAIL_DIM, {
      railWidthPx,
      dots: getDots(CELESTIAL_COLORS.textNeutral),
    });
    ensureStarRailTexture(scene, RAIL_TEXTURE_KEYS.bright, STAR_RAIL_BRIGHT, {
      railWidthPx,
      dots: getDots(STAR_RAIL_BRIGHT_COLOR),
    });
    const railXPx = leftXPx - STAR_RAIL_PADDING_PX;
    this.dimRail = scene.add.image(railXPx, centerYPx, RAIL_TEXTURE_KEYS.dim).setOrigin(0, 0.5);
    this.brightRail = scene.add
      .image(railXPx, centerYPx, RAIL_TEXTURE_KEYS.bright)
      .setOrigin(0, 0.5);
    this.handle = addCelestialSprite(scene, handlePresentation, leftXPx, centerYPx).setScale(
      HANDLE_SCALE,
    );
    this.value = scene.add
      .text(
        leftXPx,
        centerYPx - VALUE_GAP_PX,
        '',
        typeStyle(VALUE_TYPE, CELESTIAL_COLORS.textPrimary),
      )
      .setOrigin(0.5, 1);
  }

  render(pxPerSecond: number, label: string): void {
    const offsetXPx = this.getRailOffsetXPx(pxPerSecond);
    this.brightRail.setCrop(STAR_RAIL_PADDING_PX, 0, offsetXPx, this.brightRail.height);
    const xPx = this.layout.leftXPx + offsetXPx;
    this.handle.setX(xPx);
    this.value.setText(label).setX(xPx);
  }

  setVisible(isVisible: boolean): void {
    this.dimRail.setVisible(isVisible);
    this.brightRail.setVisible(isVisible);
    this.handle.setVisible(isVisible);
    this.value.setVisible(isVisible);
  }

  private getRailOffsetXPx(pxPerSecond: number): number {
    const { min, max } = SETTINGS_LIMITS.scrollSpeedPxPerSecond;
    return lerp(0, this.layout.rightXPx - this.layout.leftXPx, getFraction(pxPerSecond, min, max));
  }
}
