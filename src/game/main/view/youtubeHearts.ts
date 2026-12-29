import type Phaser from 'phaser';
import { publicAssetUrl } from '../../../publicAsset.js';
import { QUIET_PADDING_PX } from '../../ui/view/widgets/Button.js';
import { playRiseAndFade } from './riseAndFade.js';
import type { Button } from '../../ui/view/widgets/Button.js';

export const YOUTUBE_HEART_IMAGE = {
  key: 'ui:youtube-heart',
  url: publicAssetUrl('/assets/ui/main/youtube-heart.png'),
} as const;

// 큰 하트·작은 하트가 차례로 뿅, 뿅 떠오르도록 시작 시각과 위치를 엇갈린다.
const HEARTS = [
  {
    delayMs: 0,
    offsetXPx: -14,
    widthPx: 26,
  },
  {
    delayMs: 180,
    offsetXPx: 16,
    widthPx: 18,
  },
] as const;
const HEART_GAP_Y_PX = 14;

export function playYoutubeHearts(scene: Phaser.Scene, button: Button): void {
  // 하트는 선택 리소스라 로드에 실패했으면 띄우지 않는다.
  if (!scene.textures.exists(YOUTUBE_HEART_IMAGE.key)) {
    return;
  }
  const centerXPx = button.x + button.width / 2;
  const yPx = button.y + QUIET_PADDING_PX.yPx - HEART_GAP_Y_PX;
  for (const { delayMs, offsetXPx, widthPx } of HEARTS) {
    const heart = scene.add.image(centerXPx + offsetXPx, yPx, YOUTUBE_HEART_IMAGE.key);
    playRiseAndFade(scene, heart, {
      delayMs,
      scale: widthPx / heart.width,
      alpha: 1,
    });
  }
}
