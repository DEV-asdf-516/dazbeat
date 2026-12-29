import type Phaser from 'phaser';
import { requireDefined } from '../../../../invariant.js';
import { getLanes } from '../../../../rhythm/lanes.js';
import type { LaneCount } from '../../../../rhythm/types.js';
import { GAME_HEIGHT, GAME_WIDTH } from '../../../app/config.js';
import { addBakedImage, rebakeTexture } from './bakedTexture.js';
import { createCanvasTexture } from './canvasTexture.js';
import { fillGradient, maskHorizontally, rgba } from './lightTextures.js';
import { CELESTIAL_COLORS } from '../theme.js';
import { getPlayfieldTrapezoid } from '../../state/playfieldLayout.js';
import type { Trapezoid } from '../../state/playfieldLayout.js';
import { getLaneBoundaryXPx, getPlayfieldXAtY } from '../../state/playfieldGeometry.js';
import type { PlayfieldLayout } from '../../state/playfieldGeometry.js';
import { fillTrapezoid } from './trapezoidFill.js';

// 밝은 영상 위에서도 상단 HUD 가 읽히도록 화면 전체에 위가 짙고 아래로 사라지는 밤빛을 덮는다.
const SKY_SCRIM_PROFILE: VerticalProfile = [
  [0, 0.6],
  [0.25, 0.25],
  [1, 0],
];
const LANE_PANEL_ALPHA = 0.95;
// 세로 프로필은 [화면 높이 비율, alpha] 정지점이고 정지점 사이는 선형이다.
const LANE_PANEL_PROFILE: VerticalProfile = [
  [0, 0.5],
  [0.3, 0.85],
  [0.7, 1],
  [1, 1],
];
const LANE_LINE_PROFILE: VerticalProfile = [
  [0, 0.45],
  [0.2, 0.8],
  [0.85, 1],
  [1, 0.6],
];
const LANE_EDGE_SHADE_COLOR = 0x05080f;
const LANE_EDGE_SHADE_WIDTH_PX = 10;
const LANE_EDGE_SHADE_ALPHA = 0.85;
const LANE_EDGE_SHADOW_COLOR = 0x04060c;
const LANE_EDGE_SHADOW_WIDTH_PX = 10;
const LANE_EDGE_SHADOW_ALPHA = 0.9;
const LANE_BORDER_COLOR = 0xa9bedc;
const LANE_BORDER_WIDTH_PX = 2;
const LANE_BORDER_ALPHA = 0.75;
const LANE_DIVIDER_WIDTH_PX = 2;
const LANE_DIVIDER_ALPHA = 0.62;
const LANE_DIVIDER_SHADE_WIDTH_PX = 8;
const LANE_DIVIDER_SHADE_ALPHA = 0.8;
const LANE_STRIPE_ALPHA = 0.28;
const SKY_SCRIM_TEXTURE_KEY = 'gameplay:skyScrim';
const LANE_CHROME_TEXTURE_KEY = 'gameplay:laneChrome';
const LANE_DIVIDERS_TEXTURE_KEY = 'gameplay:laneDividers';
const LANE_COLUMN_TEXTURE_WIDTH_PX = 64;
const LANE_COLUMN_TEXTURE_HEIGHT_PX = 256;

type VerticalProfile = readonly (readonly [heightRatio: number, alpha: number])[];

// 위로 갈수록 옅어지고 양 끝 띠가 감쇠하는 기둥을 한 번 구워 메시로 늘려 쓴다.
// Mesh2D 는 타입 선언에 setTint 가 없어 색까지 텍스처에 굽는다.
export function ensureLaneColumnTexture(
  scene: Phaser.Scene,
  edgeFadeRatio: number,
  color: number,
): string {
  const key = `light:laneColumn:${edgeFadeRatio}:${color}`;
  createCanvasTexture(
    scene,
    {
      key,
      widthPx: LANE_COLUMN_TEXTURE_WIDTH_PX,
      heightPx: LANE_COLUMN_TEXTURE_HEIGHT_PX,
    },
    (context) => {
      fillGradient(
        context,
        context.createLinearGradient(0, 0, 0, LANE_COLUMN_TEXTURE_HEIGHT_PX),
        [
          [0, rgba(color, 0)],
          [1, rgba(color, 1)],
        ],
        LANE_COLUMN_TEXTURE_WIDTH_PX,
        LANE_COLUMN_TEXTURE_HEIGHT_PX,
      );
      maskHorizontally(context, LANE_COLUMN_TEXTURE_WIDTH_PX, LANE_COLUMN_TEXTURE_HEIGHT_PX, [
        [0, 0],
        [edgeFadeRatio, 1],
        [1 - edgeFadeRatio, 1],
        [1, 0],
      ]);
    },
  );
  return key;
}

export function addSkyScrim(scene: Phaser.Scene, widthPx: number): Phaser.GameObjects.Image {
  return addBakedImage(
    scene,
    {
      key: SKY_SCRIM_TEXTURE_KEY,
      widthPx,
      heightPx: GAME_HEIGHT,
    },
    makeSkyScrimGraphics(scene, widthPx),
  );
}

export function fitSkyScrim(skyScrim: Phaser.GameObjects.Image, widthPx: number): void {
  rebakeTexture(
    skyScrim.scene,
    {
      key: SKY_SCRIM_TEXTURE_KEY,
      widthPx,
      heightPx: GAME_HEIGHT,
    },
    makeSkyScrimGraphics(skyScrim.scene, widthPx),
  );
  skyScrim.setTexture(SKY_SCRIM_TEXTURE_KEY);
}

function makeSkyScrimGraphics(scene: Phaser.Scene, widthPx: number): Phaser.GameObjects.Graphics {
  const skyScrimGraphics = scene.make.graphics(undefined, false);
  fillVerticalProfile(
    skyScrimGraphics,
    SKY_SCRIM_PROFILE,
    (topYPx, bottomYPx) => ({
      topYPx,
      bottomYPx,
      topLeftXPx: 0,
      topRightXPx: widthPx,
      bottomLeftXPx: 0,
      bottomRightXPx: widthPx,
    }),
    CELESTIAL_COLORS.background,
    {
      left: 1,
      right: 1,
    },
  );
  return skyScrimGraphics;
}

export function addLaneChrome(
  scene: Phaser.Scene,
  playfield: PlayfieldLayout,
  laneCount: LaneCount,
): Phaser.GameObjects.Image {
  const laneChromeGraphics = scene.make.graphics(undefined, false);
  fillVerticalProfile(
    laneChromeGraphics,
    LANE_PANEL_PROFILE,
    (topYPx, bottomYPx) =>
      getPlayfieldTrapezoid(
        playfield,
        playfield.leftPx,
        playfield.leftPx + playfield.widthPx,
        topYPx,
        bottomYPx,
      ),
    CELESTIAL_COLORS.background,
    {
      left: LANE_PANEL_ALPHA,
      right: LANE_PANEL_ALPHA,
    },
  );
  // 어두운 테두리와 그 바깥 그림자를 경계선 아래에 깔아 레인 가장자리를 배경에서 떼어 낸다.
  const leftEdgeXPx = playfield.leftPx;
  const rightEdgeXPx = playfield.leftPx + playfield.widthPx;
  const shadeHalfPx = LANE_EDGE_SHADE_WIDTH_PX / 2;
  const shadowOuterPx = shadeHalfPx + LANE_EDGE_SHADOW_WIDTH_PX;
  [leftEdgeXPx, rightEdgeXPx].forEach((xPx) =>
    fillVerticalProfile(
      laneChromeGraphics,
      LANE_LINE_PROFILE,
      getLineBand(playfield, xPx, -shadeHalfPx, shadeHalfPx),
      LANE_EDGE_SHADE_COLOR,
      {
        left: LANE_EDGE_SHADE_ALPHA,
        right: LANE_EDGE_SHADE_ALPHA,
      },
    ),
  );
  fillVerticalProfile(
    laneChromeGraphics,
    LANE_LINE_PROFILE,
    getLineBand(playfield, leftEdgeXPx, -shadowOuterPx, -shadeHalfPx),
    LANE_EDGE_SHADOW_COLOR,
    {
      left: 0,
      right: LANE_EDGE_SHADOW_ALPHA,
    },
  );
  fillVerticalProfile(
    laneChromeGraphics,
    LANE_LINE_PROFILE,
    getLineBand(playfield, rightEdgeXPx, shadeHalfPx, shadowOuterPx),
    LANE_EDGE_SHADOW_COLOR,
    {
      left: LANE_EDGE_SHADOW_ALPHA,
      right: 0,
    },
  );
  [leftEdgeXPx, rightEdgeXPx].forEach((xPx) =>
    fillVerticalProfile(
      laneChromeGraphics,
      LANE_LINE_PROFILE,
      getLineBand(playfield, xPx, -LANE_BORDER_WIDTH_PX / 2, LANE_BORDER_WIDTH_PX / 2),
      LANE_BORDER_COLOR,
      {
        left: LANE_BORDER_ALPHA,
        right: LANE_BORDER_ALPHA,
      },
    ),
  );
  getLanes(laneCount)
    .filter((lane) => lane % 2 === 1)
    .forEach((lane) =>
      fillVerticalProfile(
        laneChromeGraphics,
        LANE_PANEL_PROFILE,
        (topYPx, bottomYPx) =>
          getPlayfieldTrapezoid(
            playfield,
            getLaneBoundaryXPx(playfield, lane),
            getLaneBoundaryXPx(playfield, lane + 1),
            topYPx,
            bottomYPx,
          ),
        CELESTIAL_COLORS.surfaceHover,
        {
          left: LANE_STRIPE_ALPHA,
          right: LANE_STRIPE_ALPHA,
        },
      ),
    );
  getLaneDividerXsPx(playfield, laneCount).forEach((xPx) =>
    fillVerticalProfile(
      laneChromeGraphics,
      LANE_LINE_PROFILE,
      getLineBand(
        playfield,
        xPx,
        -LANE_DIVIDER_SHADE_WIDTH_PX / 2,
        LANE_DIVIDER_SHADE_WIDTH_PX / 2,
      ),
      LANE_EDGE_SHADE_COLOR,
      {
        left: LANE_DIVIDER_SHADE_ALPHA,
        right: LANE_DIVIDER_SHADE_ALPHA,
      },
    ),
  );
  return addBakedImage(
    scene,
    {
      key: LANE_CHROME_TEXTURE_KEY,
      widthPx: GAME_WIDTH,
      heightPx: GAME_HEIGHT,
    },
    laneChromeGraphics,
  );
}

export function addLaneDividers(
  scene: Phaser.Scene,
  playfield: PlayfieldLayout,
  laneCount: LaneCount,
): Phaser.GameObjects.Image {
  const laneDividersGraphics = scene.make.graphics(undefined, false);
  getLaneDividerXsPx(playfield, laneCount).forEach((xPx) =>
    fillVerticalProfile(
      laneDividersGraphics,
      LANE_LINE_PROFILE,
      getLineBand(playfield, xPx, -LANE_DIVIDER_WIDTH_PX / 2, LANE_DIVIDER_WIDTH_PX / 2),
      LANE_BORDER_COLOR,
      {
        left: LANE_DIVIDER_ALPHA,
        right: LANE_DIVIDER_ALPHA,
      },
    ),
  );
  return addBakedImage(
    scene,
    {
      key: LANE_DIVIDERS_TEXTURE_KEY,
      widthPx: GAME_WIDTH,
      heightPx: GAME_HEIGHT,
    },
    laneDividersGraphics,
  );
}

function fillVerticalProfile(
  graphics: Phaser.GameObjects.Graphics,
  profile: VerticalProfile,
  getBand: (topYPx: number, bottomYPx: number) => Trapezoid,
  color: number,
  sideAlphas: { readonly left: number; readonly right: number },
): void {
  for (const [index, [bottomRatio, bottomAlpha]] of profile.slice(1).entries()) {
    const [topRatio, topAlpha] = requireDefined(profile[index], 'Missing profile stop', index);
    fillTrapezoid(graphics, getBand(topRatio * GAME_HEIGHT, bottomRatio * GAME_HEIGHT), color, {
      topLeft: topAlpha * sideAlphas.left,
      topRight: topAlpha * sideAlphas.right,
      bottomLeft: bottomAlpha * sideAlphas.left,
      bottomRight: bottomAlpha * sideAlphas.right,
    });
  }
}

// 선은 레인 폭에 비례해 가늘어지지 않고 높이와 무관하게 같은 화면 폭으로 그린다.
function getLineBand(
  playfield: PlayfieldLayout,
  boundaryXPx: number,
  leftOffsetPx: number,
  rightOffsetPx: number,
): (topYPx: number, bottomYPx: number) => Trapezoid {
  return (topYPx, bottomYPx) => {
    const topXPx = getPlayfieldXAtY(playfield, boundaryXPx, topYPx);
    const bottomXPx = getPlayfieldXAtY(playfield, boundaryXPx, bottomYPx);
    return {
      topYPx,
      bottomYPx,
      topLeftXPx: topXPx + leftOffsetPx,
      topRightXPx: topXPx + rightOffsetPx,
      bottomLeftXPx: bottomXPx + leftOffsetPx,
      bottomRightXPx: bottomXPx + rightOffsetPx,
    };
  };
}

function getLaneDividerXsPx(playfield: PlayfieldLayout, laneCount: LaneCount): readonly number[] {
  return getLanes(laneCount)
    .slice(1)
    .map((boundary) => getLaneBoundaryXPx(playfield, boundary));
}
