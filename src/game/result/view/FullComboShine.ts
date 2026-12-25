import Phaser from 'phaser';
import { lerp } from '../../../range.js';
import type { CelestialCatalog } from '../../celestial/state/celestialCatalog.js';
import { addCelestialSprite } from '../../celestial/view/celestialSprites.js';
import { GRADE_FILLS, cssColor, isReducedMotionPreferred } from '../../ui/view/theme.js';
import { TOP_RANK_GLINT_ID } from '../../ui/view/widgets/TopRankBadge.js';
import {
  GLINT_DELAY_MS,
  addSheenBandStops,
  playGlint,
  playSheenSweep,
} from '../../ui/view/widgets/sheen.js';

const GLOW_BLUR_PX = 14;
const GLOW_PADDING_PX = GLOW_BLUR_PX * 2;
const BAND_HALF_WIDTH_PX = 36;
const START_GLINT = {
  sizePx: 22,
  insetYPx: 4,
  delayMs: GLINT_DELAY_MS.start,
} as const;
const END_GLINT = {
  sizePx: 30,
  insetYPx: 6,
  delayMs: GLINT_DELAY_MS.end,
} as const;

interface ShineLayer {
  readonly letter: Phaser.GameObjects.Text;
  readonly sheen: Phaser.GameObjects.Text;
  readonly offsetXPx: number;
}

export class FullComboShine {
  readonly texts: readonly Phaser.GameObjects.Text[];
  private readonly layers: readonly ShineLayer[];
  private readonly widthPx: number;
  private readonly glints: readonly {
    readonly sprite: Phaser.GameObjects.Sprite;
    readonly delayMs: number;
  }[];

  constructor(
    private readonly scene: Phaser.Scene,
    celestial: CelestialCatalog,
    label: Phaser.GameObjects.Text,
    value: Phaser.GameObjects.Text,
    glowColor: number,
  ) {
    const labelBounds = label.getBounds();
    const valueBounds = value.getBounds();
    this.widthPx = valueBounds.right - labelBounds.left;
    this.layers = [label, value].map((letter) => {
      const { left, top } = letter.getBounds();
      const offsetXPx = left - labelBounds.left;
      letter
        .setOrigin(0)
        .setPadding(GLOW_PADDING_PX)
        .setPosition(left - GLOW_PADDING_PX, top - GLOW_PADDING_PX);
      const sheen = scene.add
        .text(letter.x, letter.y, letter.text, letter.style.toJSON())
        .setPadding(GLOW_PADDING_PX)
        .setBlendMode(Phaser.BlendModes.ADD);
      const gradient = letter.context.createLinearGradient(
        -offsetXPx,
        0,
        this.widthPx - offsetXPx,
        0,
      );
      GRADE_FILLS.S.stops.forEach(([offset, color]) =>
        gradient.addColorStop(offset, cssColor(color)),
      );
      letter.setFill(gradient).setShadow(0, 0, cssColor(glowColor), GLOW_BLUR_PX, false, true);
      return {
        letter,
        sheen,
        offsetXPx,
      };
    });
    this.texts = this.layers.flatMap(({ letter, sheen }) => [letter, sheen]);
    const addGlint = (
      xPx: number,
      yPx: number,
      { sizePx, delayMs }: { readonly sizePx: number; readonly delayMs: number },
    ): (typeof this.glints)[number] => ({
      sprite: addCelestialSprite(scene, celestial.atlasPresentations[TOP_RANK_GLINT_ID], xPx, yPx)
        .setDisplaySize(sizePx, sizePx)
        .setAlpha(0),
      delayMs,
    });
    this.glints = [
      addGlint(labelBounds.left, labelBounds.bottom - START_GLINT.insetYPx, START_GLINT),
      addGlint(valueBounds.right, valueBounds.top + END_GLINT.insetYPx, END_GLINT),
    ];
    this.fillBand(0);
  }

  playSheen(): void {
    if (isReducedMotionPreferred()) {
      return;
    }
    playSheenSweep(this.scene, (progress) => this.fillBand(progress));
    this.glints.forEach(({ sprite, delayMs }) => playGlint(this.scene, sprite, delayMs));
  }

  private fillBand(progress: number): void {
    const middleXPx = lerp(-BAND_HALF_WIDTH_PX, this.widthPx + BAND_HALF_WIDTH_PX, progress);
    for (const { sheen, offsetXPx } of this.layers) {
      const band = sheen.context.createLinearGradient(
        middleXPx - BAND_HALF_WIDTH_PX - offsetXPx,
        0,
        middleXPx + BAND_HALF_WIDTH_PX - offsetXPx,
        0,
      );
      addSheenBandStops(band);
      sheen.setFill(band);
    }
  }
}
