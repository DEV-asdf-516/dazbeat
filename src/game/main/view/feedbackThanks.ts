import type Phaser from 'phaser';
import { playRiseAndFade } from './riseAndFade.js';
import type { CelestialAtlasPresentation } from '../../celestial/state/celestialCatalog.js';
import { addCelestialSprite } from '../../celestial/view/celestialSprites.js';
import { QUIET_PADDING_PX } from '../../ui/view/widgets/Button.js';
import type { Button } from '../../ui/view/widgets/Button.js';
import { CELESTIAL_COLORS, typeStyle } from '../../ui/view/theme.js';

const STARS = [
  {
    delayMs: 0,
    offsetXPx: -12,
    offsetYPx: -16,
    scale: 0.3,
  },
  {
    delayMs: 150,
    offsetXPx: 14,
    offsetYPx: -26,
    scale: 0.22,
  },
  {
    delayMs: 300,
    offsetXPx: 0,
    offsetYPx: -38,
    scale: 0.15,
  },
] as const;
const MESSAGE = {
  delayMs: 300,
  offsetYPx: -60,
} as const;
const MESSAGE_TYPE = {
  sizePx: 16,
  weight: 600,
} as const;

export function playFeedbackThanks(
  scene: Phaser.Scene,
  button: Button,
  star: CelestialAtlasPresentation,
  message: string,
): void {
  const centerXPx = button.x + button.width / 2;
  const topYPx = button.y + QUIET_PADDING_PX.yPx;
  for (const { delayMs, offsetXPx, offsetYPx, scale } of STARS) {
    const sprite = addCelestialSprite(scene, star, centerXPx + offsetXPx, topYPx + offsetYPx);
    playRiseAndFade(scene, sprite, {
      delayMs,
      scale: sprite.scaleX * scale,
      alpha: sprite.alpha,
    });
  }
  const text = scene.add
    .text(
      centerXPx,
      topYPx + MESSAGE.offsetYPx,
      message,
      typeStyle(MESSAGE_TYPE, CELESTIAL_COLORS.textPrimary),
    )
    .setOrigin(0.5, 0.5);
  playRiseAndFade(scene, text, {
    delayMs: MESSAGE.delayMs,
    scale: 1,
    alpha: 1,
  });
}
