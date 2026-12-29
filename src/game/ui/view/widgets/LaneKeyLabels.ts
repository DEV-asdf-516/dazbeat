import type Phaser from 'phaser';
import { requireDefined } from '../../../../invariant.js';
import type { Lane } from '../../../../rhythm/types.js';
import { formatKeyCode } from '../../state/format.js';
import { MOTION } from '../../state/motion.js';
import { getPlayfieldXAtY } from '../../state/playfieldGeometry.js';
import type { PlayfieldLayout } from '../../state/playfieldGeometry.js';
import { COLORS, textStyle } from '../theme.js';
import { addHudText } from './hudObjects.js';

export const KEY_LABEL_Y_PX = 968;
// 흰색으로 한 번 굽고 틴트로 색을 내야 번쩍일 때 글자를 다시 굽지 않는다.
const KEY_LABEL_FILL = 0xffffff;

export class LaneKeyLabels {
  readonly texts: readonly Phaser.GameObjects.Text[];

  constructor(
    private readonly scene: Phaser.Scene,
    playfield: PlayfieldLayout,
    laneKeys: readonly string[],
  ) {
    this.texts = playfield.laneCenterXPx.map((xPx, lane) =>
      addHudText(
        scene,
        getPlayfieldXAtY(playfield, xPx, KEY_LABEL_Y_PX),
        KEY_LABEL_Y_PX,
        formatKeyCode(requireDefined(laneKeys[lane], 'Missing lane key', lane)),
        textStyle('meta', KEY_LABEL_FILL),
      ).setTint(COLORS.textMuted),
    );
  }

  flash(lane: Lane): void {
    const text = requireDefined(this.texts[lane], 'Unknown lane', lane);
    this.scene.tweens.killTweensOf(text);
    text.setTint(COLORS.textPrimary);
    // 색은 tween 대상이 아니므로 fast 길이의 빈 tween 완료 시점에 되돌린다. 연타 시 이전 tween 은 정리된다.
    this.scene.tweens.add({
      targets: text,
      alpha: 1,
      duration: MOTION.fastMs,
      onComplete: () => text.setTint(COLORS.textMuted),
    });
  }
}
