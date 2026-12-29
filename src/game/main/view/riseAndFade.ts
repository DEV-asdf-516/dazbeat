import type Phaser from 'phaser';

// 아트 디렉션이 반동(spring bounce)을 금지하므로 커지기만 하고 넘치지 않는다.
const POP_START_SCALE = 0.6;
const POP_MS = 200;
const RISE_PX = 28;
const RISE_MS = 900;
const FADE_MS = 700;

export function playRiseAndFade(
  scene: Phaser.Scene,
  target: Phaser.GameObjects.Image | Phaser.GameObjects.Sprite | Phaser.GameObjects.Text,
  pop: { readonly delayMs: number; readonly scale: number; readonly alpha: number },
): void {
  target.setAlpha(0).setScale(pop.scale * POP_START_SCALE);
  scene.tweens.chain({
    targets: target,
    tweens: [
      {
        scale: pop.scale,
        alpha: pop.alpha,
        delay: pop.delayMs,
        duration: POP_MS,
        ease: 'Cubic.Out',
      },
      {
        alpha: 0,
        duration: FADE_MS,
      },
    ],
    onComplete: () => target.destroy(),
  });
  scene.tweens.add({
    targets: target,
    y: target.y - RISE_PX,
    delay: pop.delayMs,
    duration: RISE_MS,
    ease: 'Cubic.Out',
  });
}
