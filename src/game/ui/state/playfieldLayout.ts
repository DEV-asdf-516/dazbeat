import { getPlayfieldXAtY } from './playfieldGeometry.js';
import type { PlayfieldLayout } from './playfieldGeometry.js';

export interface Trapezoid {
  readonly topYPx: number;
  readonly bottomYPx: number;
  readonly topLeftXPx: number;
  readonly topRightXPx: number;
  readonly bottomLeftXPx: number;
  readonly bottomRightXPx: number;
}

export interface LaneBand {
  readonly centerXPx: number;
  readonly leftXPx: number;
  readonly rightXPx: number;
}

// 레인 가운데 기준으로 laneWidthPx 의 widthRatio 만큼 차지하는 판정선 위 가로 범위. 레인마다 한 번만 구한다.
export function getLaneBands(layout: PlayfieldLayout, widthRatio: number): readonly LaneBand[] {
  const halfWidthPx = (layout.laneWidthPx * widthRatio) / 2;
  return layout.laneCenterXPx.map((centerXPx) => ({
    centerXPx,
    leftXPx: centerXPx - halfWidthPx,
    rightXPx: centerXPx + halfWidthPx,
  }));
}

export function getPlayfieldTrapezoid(
  layout: PlayfieldLayout,
  leftXPx: number,
  rightXPx: number,
  topYPx: number,
  bottomYPx: number,
): Trapezoid {
  return {
    topYPx,
    bottomYPx,
    topLeftXPx: getPlayfieldXAtY(layout, leftXPx, topYPx),
    topRightXPx: getPlayfieldXAtY(layout, rightXPx, topYPx),
    bottomLeftXPx: getPlayfieldXAtY(layout, leftXPx, bottomYPx),
    bottomRightXPx: getPlayfieldXAtY(layout, rightXPx, bottomYPx),
  };
}
