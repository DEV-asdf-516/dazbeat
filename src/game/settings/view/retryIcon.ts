import type Phaser from 'phaser';
import type { PointerActions } from '../../ui/view/input/hoverTarget.js';
import { createCanvasTexture } from '../../ui/view/textures/canvasTexture.js';
import { COLORS, cssColor } from '../../ui/view/theme.js';
import { AUXILIARY_BUTTON } from '../../ui/view/widgets/auxiliaryButton.js';
import { Button } from '../../ui/view/widgets/Button.js';

const TEXTURE_KEY = 'settings:retryIcon';
const ICON_SIZE_PX = 24;
const TEXTURE_SCALE = 2;
const CENTER = 12;
const RADIUS = 7;
const LINE_WIDTH = 2;
const START_RAD = -Math.PI * 0.25;
const SWEEP_RAD = Math.PI * 1.6;
const HEAD_HALF_WIDTH = 4;
const HEAD_LENGTH = 6;

export function createRetryIconButton(scene: Phaser.Scene, pointer: PointerActions): Button {
  const texturePx = ICON_SIZE_PX * TEXTURE_SCALE;
  createCanvasTexture(
    scene,
    {
      key: TEXTURE_KEY,
      widthPx: texturePx,
      heightPx: texturePx,
    },
    (context) => {
      context.scale(TEXTURE_SCALE, TEXTURE_SCALE);
      context.translate(CENTER, CENTER);
      context.strokeStyle = cssColor(COLORS.textPrimary);
      context.fillStyle = cssColor(COLORS.textPrimary);
      context.lineWidth = LINE_WIDTH;
      context.beginPath();
      context.arc(0, 0, RADIUS, START_RAD - SWEEP_RAD, START_RAD);
      context.stroke();
      context.rotate(START_RAD);
      context.beginPath();
      context.moveTo(RADIUS - HEAD_HALF_WIDTH, 0);
      context.lineTo(RADIUS + HEAD_HALF_WIDTH, 0);
      context.lineTo(RADIUS, HEAD_LENGTH);
      context.closePath();
      context.fill();
    },
  );
  return new Button(scene, 0, 0, {
    ...AUXILIARY_BUTTON,
    label: '',
    pointer,
  }).setContent({
    kind: 'icon',
    textureKey: TEXTURE_KEY,
    sizePx: ICON_SIZE_PX,
  });
}
