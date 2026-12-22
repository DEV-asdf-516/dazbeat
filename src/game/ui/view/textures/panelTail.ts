import type Phaser from 'phaser';
import { PANEL_GRAIN_ALPHA } from '../widgets/ModalPanel.js';
import { CELESTIAL_COLORS, MODAL, cssColor } from '../theme.js';
import { createCanvasTexture } from './canvasTexture.js';
import { rgba } from './lightTextures.js';

const TAIL = {
  widthPx: 18,
  halfHeightPx: 14,
} as const;
const PANEL_TAIL_TEXTURE_KEY = 'panelTail';

export function ensurePanelTailTexture(scene: Phaser.Scene): string {
  // 꼬리를 판 쪽 가장자리에 붙여 (?) 를 가리킨다. 맨 판 색이면 입자 결을 얹은 판보다 어두워 배경에 묻히므로 결 밝기를 한 번 더 칠한다.
  createCanvasTexture(
    scene,
    {
      key: PANEL_TAIL_TEXTURE_KEY,
      widthPx: TAIL.widthPx,
      heightPx: TAIL.halfHeightPx * 2,
    },
    (context) => {
      context.beginPath();
      context.moveTo(TAIL.widthPx, 0);
      context.lineTo(0, TAIL.halfHeightPx);
      context.lineTo(TAIL.widthPx, TAIL.halfHeightPx * 2);
      context.closePath();
      context.fillStyle = cssColor(MODAL.panelColor);
      context.fill();
      context.fillStyle = rgba(CELESTIAL_COLORS.highlight, PANEL_GRAIN_ALPHA);
      context.fill();
    },
  );
  return PANEL_TAIL_TEXTURE_KEY;
}
