import type { Lane, LaneCount } from '../../../src/rhythm/types.js';

export type Hand = 'left' | 'right' | 'center';

export function findHand(laneCount: LaneCount, lane: Lane): Hand {
  if (lane < Math.floor(laneCount / 2)) {
    return 'left';
  }
  return lane >= Math.ceil(laneCount / 2) ? 'right' : 'center';
}

export function mirrorLane(laneCount: LaneCount, lane: Lane): Lane {
  return laneCount - 1 - lane;
}
