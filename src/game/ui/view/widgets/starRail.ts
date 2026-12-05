import type Phaser from 'phaser';
import { createCanvasTexture } from '../textures/canvasTexture.js';
import { fillLight, rgba } from '../textures/lightTextures.js';

const LINE_WIDTH_PX = {
  halo: 5,
  core: 1.5,
} as const;
const DOT_CORE_COLOR = 0xe2f4ff;
// 점의 번짐은 반지름의 3배까지 퍼진다.
const DOT_GLOW_RATIO = 3;

export const STAR_RAIL_DIM = {
  line: {
    core: 0.22,
    halo: 0.04,
  },
  integerDot: {
    radiusPx: 1.8,
    alpha: 0.35,
  },
  halfDot: {
    radiusPx: 1.1,
    alpha: 0.22,
  },
} as const;

export const STAR_RAIL_BRIGHT = {
  line: {
    core: 0.9,
    halo: 0.16,
  },
  integerDot: {
    radiusPx: 2.3,
    alpha: 0.95,
  },
  halfDot: {
    radiusPx: 1.4,
    alpha: 0.7,
  },
} as const;

export const STAR_RAIL_BRIGHT_COLOR = DOT_CORE_COLOR;

// 가장 큰 점의 번짐이 잘리지 않을 만큼 레일 둘레를 둔다.
export const STAR_RAIL_PADDING_PX = Math.ceil(
  STAR_RAIL_BRIGHT.integerDot.radiusPx * DOT_GLOW_RATIO,
);

export type StarRailStyle = typeof STAR_RAIL_DIM | typeof STAR_RAIL_BRIGHT;

export interface StarRailDot {
  readonly xPx: number;
  readonly isInteger: boolean;
  readonly color: number;
}

export function ensureStarRailTexture(
  scene: Phaser.Scene,
  key: string,
  style: StarRailStyle,
  { railWidthPx, dots }: { readonly railWidthPx: number; readonly dots: readonly StarRailDot[] },
): void {
  createCanvasTexture(
    scene,
    {
      key,
      widthPx: Math.ceil(railWidthPx) + STAR_RAIL_PADDING_PX * 2,
      heightPx: STAR_RAIL_PADDING_PX * 2,
    },
    (context) => {
      const centerYPx = STAR_RAIL_PADDING_PX;
      const lines = [
        {
          widthPx: LINE_WIDTH_PX.halo,
          alpha: style.line.halo,
        },
        {
          widthPx: LINE_WIDTH_PX.core,
          alpha: style.line.core,
        },
      ];
      context.lineCap = 'round';
      let fromXPx = 0;
      for (const dot of dots) {
        if (fromXPx < dot.xPx) {
          for (const { widthPx, alpha } of lines) {
            context.strokeStyle = rgba(dot.color, alpha);
            context.lineWidth = widthPx;
            context.beginPath();
            context.moveTo(fromXPx + STAR_RAIL_PADDING_PX, centerYPx);
            context.lineTo(dot.xPx + STAR_RAIL_PADDING_PX, centerYPx);
            context.stroke();
          }
        }
        fromXPx = dot.xPx;
      }
      for (const { xPx, isInteger, color } of dots) {
        const { radiusPx, alpha } = isInteger ? style.integerDot : style.halfDot;
        const textureXPx = xPx + STAR_RAIL_PADDING_PX;
        fillLight(context, textureXPx, centerYPx, radiusPx * DOT_GLOW_RATIO, [
          [0, rgba(color, alpha)],
          [0.35, rgba(color, alpha * 0.35)],
          [1, rgba(color, 0)],
        ]);
        context.fillStyle = rgba(DOT_CORE_COLOR, alpha);
        context.beginPath();
        context.arc(textureXPx, centerYPx, radiusPx, 0, Math.PI * 2);
        context.fill();
      }
    },
  );
}
