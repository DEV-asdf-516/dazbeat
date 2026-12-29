import type Phaser from 'phaser';
import { createCanvasTexture } from '../../ui/view/textures/canvasTexture.js';
import { white } from '../../ui/view/textures/lightTextures.js';
import { COLORS, cssColor } from '../../ui/view/theme.js';

// 채움 꼬리가 너무 꺼지면 짧은 채움(위험 단계)이 읽히지 않으므로 절반 남짓만 물린다.
const STARLIGHT_FILL_TAIL_ALPHA = 0.55;
// 가는 초승달이 16px 에서도 뭉개지지 않는 두께다.
const CRESCENT_CUT_OFFSET = {
  x: 0.45,
  y: -0.2,
} as const;
const CRESCENT_CUT_RADIUS = 0.85;

// scaleX 로 길이를 바꾸므로 그러데이션은 늘 채움 끝에서 가장 밝다.
export function ensureStarlightFillTexture(
  scene: Phaser.Scene,
  widthPx: number,
  heightPx: number,
): string {
  const key = `light:starlightFill:${widthPx}x${heightPx}`;
  createCanvasTexture(
    scene,
    {
      key,
      widthPx,
      heightPx,
    },
    (context) => {
      const gradient = context.createLinearGradient(0, 0, widthPx, 0);
      gradient.addColorStop(0, white(STARLIGHT_FILL_TAIL_ALPHA));
      gradient.addColorStop(1, white(1));
      context.fillStyle = gradient;
      context.beginPath();
      context.roundRect(0, 0, widthPx, heightPx, heightPx / 2);
      context.fill();
    },
  );
  return key;
}

export function ensureCrescentTexture(scene: Phaser.Scene, sizePx: number): string {
  const key = `light:crescent:${sizePx}`;
  createCanvasTexture(
    scene,
    {
      key,
      widthPx: sizePx,
      heightPx: sizePx,
    },
    (context) => {
      const radiusPx = sizePx / 2;
      context.fillStyle = cssColor(COLORS.note);
      context.beginPath();
      context.arc(radiusPx, radiusPx, radiusPx, 0, Math.PI * 2);
      context.fill();
      context.globalCompositeOperation = 'destination-out';
      context.beginPath();
      context.arc(
        radiusPx + radiusPx * CRESCENT_CUT_OFFSET.x,
        radiusPx + radiusPx * CRESCENT_CUT_OFFSET.y,
        radiusPx * CRESCENT_CUT_RADIUS,
        0,
        Math.PI * 2,
      );
      context.fill();
    },
  );
  return key;
}
