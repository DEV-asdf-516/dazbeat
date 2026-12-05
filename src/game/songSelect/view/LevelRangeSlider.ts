import type Phaser from 'phaser';
import { CHART_LEVELS } from '../../../data/songs.js';
import type { ChartLevel } from '../../../data/songs.js';
import type { CelestialAtlasPresentation } from '../../celestial/state/celestialCatalog.js';
import {
  addCelestialSprite,
  setCelestialLoopActive,
} from '../../celestial/view/celestialSprites.js';
import { LEVEL_LABEL } from '../../ui/view/widgets/songDetailLayout.js';
import {
  STAR_RAIL_BRIGHT,
  STAR_RAIL_DIM,
  STAR_RAIL_PADDING_PX,
  ensureStarRailTexture,
} from '../../ui/view/widgets/starRail.js';
import type { StarRailStyle } from '../../ui/view/widgets/starRail.js';
import { CELESTIAL_COLORS, cssColor, typeStyle } from '../../ui/view/theme.js';
import {
  LEVEL_SLIDER_LAYOUT,
  getLevelHandleSpacing,
  getLevelSliderXPx,
} from '../state/songSelectState.js';
import type { LevelHandle, LevelHandleSpacing } from '../state/songSelectState.js';
import { getLevelColor } from './LevelConstellation.js';

const VALUE_TYPE = {
  sizePx: 18,
  weight: 600,
} as const;
const HANDLE_SCALE = {
  idle: 0.21,
  focused: 0.24,
} as const;
const VALUE_ORIGIN_X: Readonly<Record<LevelHandleSpacing, { min: number; max: number }>> = {
  single: {
    min: 0.5,
    max: 0.5,
  },
  adjacent: {
    min: 1,
    max: 0,
  },
  apart: {
    min: 0.5,
    max: 0.5,
  },
};
const HALO = {
  scale: 0.27,
  alpha: 0.8,
} as const;
const RAIL_TEXTURE_KEYS = {
  dim: 'levelRangeSlider:dimRail',
  bright: 'levelRangeSlider:brightRail',
} as const;

interface Handle {
  readonly star: Phaser.GameObjects.Sprite;
  readonly halo: Phaser.GameObjects.Sprite;
  readonly value: Phaser.GameObjects.Text;
}

function getRailTextureXPx(level: ChartLevel): number {
  return getLevelSliderXPx(level) - LEVEL_SLIDER_LAYOUT.railLeftXPx + STAR_RAIL_PADDING_PX;
}

function ensureRailTexture(
  scene: Phaser.Scene,
  key: string,
  style: StarRailStyle,
  getColor: (level: ChartLevel) => number,
): void {
  const { railLeftXPx, railRightXPx } = LEVEL_SLIDER_LAYOUT;
  ensureStarRailTexture(scene, key, style, {
    railWidthPx: railRightXPx - railLeftXPx,
    dots: CHART_LEVELS.map((level) => ({
      xPx: getLevelSliderXPx(level) - railLeftXPx,
      isInteger: Number.isInteger(level),
      color: getColor(level),
    })),
  });
}

export class LevelRangeSlider {
  private readonly brightRail: Phaser.GameObjects.Image;
  private readonly handles: Readonly<Record<LevelHandle, Handle>>;

  constructor(
    scene: Phaser.Scene,
    presentations: {
      readonly handle: CelestialAtlasPresentation;
      readonly halo: CelestialAtlasPresentation;
    },
    private readonly centerYPx: number,
    labelBaselineYPx: number,
  ) {
    const { labelXPx, railLeftXPx } = LEVEL_SLIDER_LAYOUT;
    const label = scene.add
      .text(labelXPx, 0, 'Lv.', typeStyle(LEVEL_LABEL.type, CELESTIAL_COLORS.textNeutral))
      .setLetterSpacing(LEVEL_LABEL.letterSpacingPx);
    label.setY(labelBaselineYPx - label.getTextMetrics().ascent);
    ensureRailTexture(
      scene,
      RAIL_TEXTURE_KEYS.dim,
      STAR_RAIL_DIM,
      () => CELESTIAL_COLORS.textNeutral,
    );
    ensureRailTexture(scene, RAIL_TEXTURE_KEYS.bright, STAR_RAIL_BRIGHT, getLevelColor);
    const railXPx = railLeftXPx - STAR_RAIL_PADDING_PX;
    scene.add.image(railXPx, centerYPx, RAIL_TEXTURE_KEYS.dim).setOrigin(0, 0.5);
    this.brightRail = scene.add
      .image(railXPx, centerYPx, RAIL_TEXTURE_KEYS.bright)
      .setOrigin(0, 0.5);
    const createHandle = (): Handle => {
      const value = scene.add
        .text(0, 0, '', typeStyle(VALUE_TYPE, CELESTIAL_COLORS.textNeutral))
        .setOrigin(0.5, 0);
      // 손잡이 위 숫자도 Lv. 와 같은 기준선에 얹는다.
      value.setY(labelBaselineYPx - value.getTextMetrics().ascent);
      return {
        halo: addCelestialSprite(scene, presentations.halo, 0, centerYPx)
          .setScale(HALO.scale)
          .setAlpha(HALO.alpha)
          .setVisible(false),
        star: addCelestialSprite(scene, presentations.handle, 0, centerYPx),
        value,
      };
    };
    this.handles = {
      min: createHandle(),
      max: createHandle(),
    };
  }

  render({
    min,
    max,
    focus,
  }: {
    readonly min: ChartLevel;
    readonly max: ChartLevel;
    readonly focus: LevelHandle | null;
  }): void {
    const spacing = getLevelHandleSpacing(min, max);
    const leftXPx = getRailTextureXPx(min);
    this.brightRail
      .setCrop(leftXPx, 0, getRailTextureXPx(max) - leftXPx, this.brightRail.height)
      .setVisible(spacing !== 'single');
    // 두 끝이 같으면 손잡이 하나가 어느 쪽 포커스든 보인다.
    this.renderHandle(
      this.handles.min,
      min,
      spacing === 'single' ? focus !== null : focus === 'min',
    );
    this.renderHandle(this.handles.max, max, focus === 'max');
    const originX = VALUE_ORIGIN_X[spacing];
    this.handles.min.value.setOrigin(originX.min, 0);
    this.handles.max.value.setOrigin(originX.max, 0);
    this.setHandleVisible(this.handles.max, spacing !== 'single');
  }

  private renderHandle(handle: Handle, level: ChartLevel, isFocused: boolean): void {
    const xPx = getLevelSliderXPx(level);
    handle.star
      .setPosition(xPx, this.centerYPx)
      .setScale(isFocused ? HANDLE_SCALE.focused : HANDLE_SCALE.idle);
    handle.halo.setPosition(xPx, this.centerYPx);
    setCelestialLoopActive(handle.halo, isFocused);
    handle.value
      .setText(String(level))
      .setX(xPx)
      .setColor(cssColor(isFocused ? CELESTIAL_COLORS.textPrimary : CELESTIAL_COLORS.textNeutral));
  }

  private setHandleVisible(handle: Handle, isVisible: boolean): void {
    handle.star.setVisible(isVisible);
    handle.value.setVisible(isVisible);
    if (!isVisible) {
      setCelestialLoopActive(handle.halo, false);
    }
  }
}
