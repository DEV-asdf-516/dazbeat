import Phaser from 'phaser';
import { requireDefined } from '../../../../invariant.js';
import { lerp } from '../../../../range.js';
import type { JudgmentEvent, Lane } from '../../../../rhythm/types.js';
import type { CelestialCatalog } from '../../../celestial/state/celestialCatalog.js';
import { getPlayfieldTrapezoid } from '../../state/playfieldLayout.js';
import type { Trapezoid } from '../../state/playfieldLayout.js';
import type { PlayfieldLayout } from '../../state/playfieldGeometry.js';
import { getJudgmentEffect, getLaneEffectIds } from '../../state/judgmentEffects.js';
import type { LaneEffectId } from '../../state/judgmentEffects.js';
import { addCelestialSprite, playCelestialOnce } from '../../../celestial/view/celestialSprites.js';
import { ensureJudgeLineTexture } from '../textures/noteTextures.js';
import { ensureLaneColumnTexture } from '../textures/laneTextures.js';
import { LIGHT_TEXTURES, addLight } from '../textures/lightTextures.js';
import {
  FULL_FADE_ROWS,
  createStripIndices,
  createStripVertices,
  getStripRowVertex,
  writeStripRow,
} from '../textures/meshGeometry.js';
import { COLORS, GAMEPLAY_DEPTH } from '../theme.js';
import { MOTION } from '../../state/motion.js';
import { HIT_BLOOM } from '../../state/noteLook.js';
import type { HitBloomLayer } from '../../state/noteLook.js';

// 상시 halo 가 노트보다 먼저 보이지 않게 낮게 둔다.
const JUDGE_CORE_HEIGHT_PX = 3;
const JUDGE_CORE_ALPHA = 0.75;
const JUDGE_CORE_ACTIVE_ALPHA = 1;
const JUDGE_GLOW_EXTRA_WIDTH_PX = 40;
const JUDGE_GLOW_HEIGHT_PX = 18;
const JUDGE_GLOW_ALPHA = 0.2;
const JUDGE_GLOW_ACTIVE_ALPHA = 0.42;
const ANCHOR_WIDTH_RATIO = 112 / 120;
const ANCHOR_HEIGHT_PX = 24;
const ANCHOR_IDLE_ALPHA = 0.1;
const ANCHOR_PRESS_SCALE = 1.4;
const COLUMN_HEIGHT_PX = 240;
// 기둥 좌우 끝에서 이 비율 구간이 바깥 0 → 안쪽 1 로 감쇠한다.
const COLUMN_EDGE_FADE_RATIO = 0.3;
const PULSE_ALPHA = 0.28;
const MISS_SHADE_ALPHA = 0.3;
const MISS_SHADE_FADE_MS = 260;
const NOTE_TRAIL_ID: LaneEffectId = 'R33';

// 위로 갈수록 사라지는 기둥이라 다가오는 노트를 가리지 않는다. 원근 레인을 따라 기울고 좁아진다.
const HIT_PILLAR = {
  widthLaneRatio: {
    from: 0.9,
    to: 1.25,
  },
  heightPx: {
    from: 200,
    to: 460,
  },
  alpha: 0.5,
  durationMs: 440,
} as const;
const PILLAR_ROWS = FULL_FADE_ROWS;

interface LaneFxView {
  xPx: number;
  anchor: Phaser.GameObjects.Image;
  pulse: Phaser.GameObjects.Mesh2D;
  missShade: Phaser.GameObjects.Mesh2D;
  effects: Record<LaneEffectId, Phaser.GameObjects.Sprite>;
  bloom: Record<HitBloomLayer, Phaser.GameObjects.Image>;
  pillar: Phaser.GameObjects.Mesh2D;
}

export class LaneFx {
  private readonly judgeGlow: Phaser.GameObjects.Image;
  private readonly judgeCore: Phaser.GameObjects.Image;
  private readonly lanes: readonly LaneFxView[];
  private readonly anchorWidthPx: number;

  constructor(
    private readonly scene: Phaser.Scene,
    celestial: CelestialCatalog,
    private readonly playfield: PlayfieldLayout,
  ) {
    const { centerXPx, widthPx, laneWidthPx, judgeLineYPx } = playfield;
    this.anchorWidthPx = laneWidthPx * ANCHOR_WIDTH_RATIO;
    this.judgeGlow = addLight(scene, LIGHT_TEXTURES.glow, centerXPx, judgeLineYPx)
      .setDisplaySize(widthPx + JUDGE_GLOW_EXTRA_WIDTH_PX, JUDGE_GLOW_HEIGHT_PX)
      .setTint(COLORS.holdRibbon)
      .setAlpha(JUDGE_GLOW_ALPHA)
      .setDepth(GAMEPLAY_DEPTH.judgeLine);
    this.judgeCore = scene.add
      .image(centerXPx, judgeLineYPx, ensureJudgeLineTexture(scene))
      .setDisplaySize(widthPx, JUDGE_CORE_HEIGHT_PX)
      .setAlpha(JUDGE_CORE_ALPHA)
      .setDepth(GAMEPLAY_DEPTH.judgeLine);

    this.lanes = playfield.laneCenterXPx.map((xPx): LaneFxView => {
      const anchor = addLight(scene, LIGHT_TEXTURES.glow, xPx, judgeLineYPx)
        .setDisplaySize(this.anchorWidthPx, ANCHOR_HEIGHT_PX)
        .setTint(COLORS.holdRibbon)
        .setAlpha(ANCHOR_IDLE_ALPHA)
        .setDepth(GAMEPLAY_DEPTH.anchor);
      const addColumn = (color: number): Phaser.GameObjects.Mesh2D =>
        scene.add
          .mesh2d(
            xPx,
            judgeLineYPx,
            ensureLaneColumnTexture(scene, COLUMN_EDGE_FADE_RATIO, color),
            createStripVertices(PILLAR_ROWS),
            createStripIndices(1, PILLAR_ROWS),
          )
          .buildOrderedIndices(1, true)
          .setAlpha(0)
          .setDepth(GAMEPLAY_DEPTH.lanePulse);
      // 모양이 바뀌지 않으므로 꼭짓점은 여기서 한 번만 놓는다.
      const columnBand = getPlayfieldTrapezoid(
        playfield,
        xPx - laneWidthPx / 2,
        xPx + laneWidthPx / 2,
        judgeLineYPx - COLUMN_HEIGHT_PX,
        judgeLineYPx,
      );
      const pulse = addColumn(COLORS.note).setBlendMode(Phaser.BlendModes.SCREEN);
      placeColumnVertices(pulse.vertices, columnBand, xPx, judgeLineYPx);
      // 빛이 아니라 어둡게 덮는 그림자라 SCREEN 합성을 쓰지 않는다.
      const missShade = addColumn(COLORS.background);
      placeColumnVertices(missShade.vertices, columnBand, xPx, judgeLineYPx);
      // 같은 depth 의 note trail 이 anchor 위에 그려지도록 anchor 다음에 만든다.
      // role anchor 를 그대로 써서 flare core·trail head 가 판정선에 오게 한다.
      const addEffect = (id: LaneEffectId): Phaser.GameObjects.Sprite => {
        const depth = id === NOTE_TRAIL_ID ? GAMEPLAY_DEPTH.anchor : GAMEPLAY_DEPTH.hitFx;
        const presentation = celestial.atlasPresentations[id];
        return addCelestialSprite(scene, presentation, xPx, judgeLineYPx).setDepth(depth);
      };
      // 속성 순서대로 sprite 를 만들므로 같은 depth 의 겹침 순서가 이 순서를 따른다.
      const effects: LaneFxView['effects'] = {
        R34: addEffect('R34'),
        R35: addEffect('R35'),
        R36: addEffect('R36'),
        R32: addEffect('R32'),
        R33: addEffect('R33'),
      };
      const pillar = addColumn(COLORS.note).setBlendMode(Phaser.BlendModes.SCREEN);
      const addBloom = () =>
        addLight(scene, LIGHT_TEXTURES.glow, xPx, judgeLineYPx)
          .setTint(COLORS.note)
          .setAlpha(0)
          .setDepth(GAMEPLAY_DEPTH.hitFx);
      const bloom = {
        haze: addBloom(),
        streak: addBloom(),
        core: addBloom(),
      };
      return {
        xPx,
        anchor,
        pulse,
        missShade,
        effects,
        bloom,
        pillar,
      };
    });
  }

  press(lane: Lane): void {
    const { anchor, pulse } = this.getLane(lane);
    this.scene.tweens.killTweensOf([anchor, pulse]);
    anchor
      .setDisplaySize(
        this.anchorWidthPx * ANCHOR_PRESS_SCALE,
        ANCHOR_HEIGHT_PX * ANCHOR_PRESS_SCALE,
      )
      .setAlpha(1);
    this.scene.tweens.add({
      targets: anchor,
      alpha: ANCHOR_IDLE_ALPHA,
      displayWidth: this.anchorWidthPx,
      displayHeight: ANCHOR_HEIGHT_PX,
      duration: MOTION.fastMs,
    });
    pulse.setAlpha(PULSE_ALPHA);
    this.scene.tweens.add({
      targets: pulse,
      alpha: 0,
      duration: MOTION.fastMs,
    });
  }

  fadeOut(durationMs: number, sinkPx: number): void {
    const targets = [
      this.judgeGlow,
      this.judgeCore,
      ...this.lanes.flatMap(({ anchor, pulse, missShade, effects, bloom, pillar }) => [
        anchor,
        pulse,
        missShade,
        ...Object.values(effects),
        ...Object.values(bloom),
        pillar,
      ]),
    ];
    this.scene.tweens.killTweensOf(targets);
    this.scene.tweens.add({
      targets,
      alpha: 0,
      y: `+=${sinkPx}`,
      duration: durationMs,
      ease: 'Cubic.Out',
    });
  }

  setActivation(level: number): void {
    this.judgeGlow.setAlpha(lerp(JUDGE_GLOW_ALPHA, JUDGE_GLOW_ACTIVE_ALPHA, level));
    this.judgeCore.setAlpha(lerp(JUDGE_CORE_ALPHA, JUDGE_CORE_ACTIVE_ALPHA, level));
  }

  judge(event: JudgmentEvent): void {
    const view = this.getLane(event.lane);
    const { anchorFlash, hasMissShade, hasHitBloom, intensity } = getJudgmentEffect(event.judgment);
    if (anchorFlash !== null) {
      this.flashAnchor(view.anchor, anchorFlash.alpha, anchorFlash.recoverMs);
    }
    if (hasMissShade) {
      this.scene.tweens.killTweensOf(view.missShade);
      view.missShade.setAlpha(MISS_SHADE_ALPHA);
      this.scene.tweens.add({
        targets: view.missShade,
        alpha: 0,
        duration: MISS_SHADE_FADE_MS,
      });
    }
    if (hasHitBloom) {
      this.playBloom(view.bloom, intensity);
      // 사다리꼴은 크기를 tween 할 수 없으므로 alpha tween 의 진행률로 매 프레임 꼭짓점만 옮긴다.
      const { pillar, xPx } = view;
      const { judgeLineYPx } = this.playfield;
      this.scene.tweens.killTweensOf(pillar);
      placeColumnVertices(pillar.vertices, this.getPillarBand(xPx, 0), xPx, judgeLineYPx);
      pillar.setAlpha(HIT_PILLAR.alpha * intensity);
      this.scene.tweens.add({
        targets: pillar,
        alpha: 0,
        duration: HIT_PILLAR.durationMs,
        ease: 'Cubic.Out',
        onUpdate: (tween) =>
          placeColumnVertices(
            pillar.vertices,
            this.getPillarBand(xPx, Phaser.Math.Easing.Cubic.Out(tween.progress)),
            xPx,
            judgeLineYPx,
          ),
      });
    }
    getLaneEffectIds(event).forEach((id) => playCelestialOnce(view.effects[id]));
  }

  private getLane(lane: Lane): LaneFxView {
    return requireDefined(this.lanes[lane], 'Unknown lane', lane);
  }

  private playBloom(bloom: LaneFxView['bloom'], intensity: number): void {
    for (const layer of Object.keys(HIT_BLOOM) as HitBloomLayer[]) {
      const { widthPx, heightPx, alpha, durationMs } = HIT_BLOOM[layer];
      const image = bloom[layer];
      this.scene.tweens.killTweensOf(image);
      // 시작 순간에 최고 밝기로 켜고(0ms) 감속하며 사라지게 해 "툭" 치고 "길게" 남긴다.
      image.setDisplaySize(widthPx.from, heightPx.from).setAlpha(alpha * intensity);
      this.scene.tweens.add({
        targets: image,
        displayWidth: widthPx.to,
        displayHeight: heightPx.to,
        alpha: 0,
        duration: durationMs,
        ease: 'Cubic.Out',
      });
    }
  }

  private getPillarBand(xPx: number, progress: number): Trapezoid {
    const { widthLaneRatio, heightPx } = HIT_PILLAR;
    const { judgeLineYPx, laneWidthPx } = this.playfield;
    const widthPx = laneWidthPx * lerp(widthLaneRatio.from, widthLaneRatio.to, progress);
    return getPlayfieldTrapezoid(
      this.playfield,
      xPx - widthPx / 2,
      xPx + widthPx / 2,
      judgeLineYPx - lerp(heightPx.from, heightPx.to, progress),
      judgeLineYPx,
    );
  }

  // press 의 scale pulse 를 끊으므로 idle 크기로 되돌린 뒤 판정 flash 를 건다.
  private flashAnchor(anchor: Phaser.GameObjects.Image, alpha: number, recoverMs: number): void {
    this.scene.tweens.killTweensOf(anchor);
    anchor.setDisplaySize(this.anchorWidthPx, ANCHOR_HEIGHT_PX).setAlpha(alpha);
    this.scene.tweens.add({
      targets: anchor,
      alpha: ANCHOR_IDLE_ALPHA,
      duration: recoverMs,
    });
  }
}

// 꼭짓점은 메시 위치 기준이라 곡 끝에 메시를 옮겨 가라앉혀도 기둥이 함께 움직인다.
function placeColumnVertices(
  vertices: number[],
  band: Trapezoid,
  xPx: number,
  judgeLineYPx: number,
): void {
  for (let row = 0; row <= PILLAR_ROWS; row += 1) {
    const t = row / PILLAR_ROWS;
    writeStripRow(
      vertices,
      getStripRowVertex(PILLAR_ROWS, 0, row),
      lerp(band.topLeftXPx, band.bottomLeftXPx, t) - xPx,
      lerp(band.topRightXPx, band.bottomRightXPx, t) - xPx,
      lerp(band.topYPx, band.bottomYPx, t) - judgeLineYPx,
    );
  }
}
