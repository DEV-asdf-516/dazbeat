import type Phaser from 'phaser';
import { rgba } from '../textures/lightTextures.js';

const SWEEP_MS = 1400;
const REST_MS = 700;
const BAND_ALPHA = 0.35;
const BAND_COLOR = 0xffffff;
const GLINT_TWINKLE_MS = 180;
const GLINT_MIN_SCALE_RATIO = 0.3;

export const GLINT_DELAY_MS = {
  start: 350,
  end: 735,
} as const;

export function playSheenSweep(scene: Phaser.Scene, fillBand: (progress: number) => void): void {
  scene.tweens.addCounter({
    from: 0,
    to: 1,
    duration: SWEEP_MS,
    repeat: -1,
    repeatDelay: REST_MS,
    ease: 'Sine.easeInOut',
    onUpdate: (tween) => fillBand(tween.getValue() ?? 0),
  });
}

export function addSheenBandStops(gradient: CanvasGradient): void {
  gradient.addColorStop(0, rgba(BAND_COLOR, 0));
  gradient.addColorStop(0.5, rgba(BAND_COLOR, BAND_ALPHA));
  gradient.addColorStop(1, rgba(BAND_COLOR, 0));
}

export function playGlint(
  scene: Phaser.Scene,
  sprite: Phaser.GameObjects.Sprite,
  delayMs: number,
): void {
  scene.tweens.add({
    targets: sprite,
    alpha: {
      from: 0,
      to: 1,
    },
    scale: {
      from: sprite.scale * GLINT_MIN_SCALE_RATIO,
      to: sprite.scale,
    },
    duration: GLINT_TWINKLE_MS,
    delay: delayMs,
    yoyo: true,
    repeat: -1,
    repeatDelay: SWEEP_MS + REST_MS - GLINT_TWINKLE_MS * 2,
    ease: 'Sine.easeInOut',
  });
}
