import type { Lane, LaneCount } from '../../../rhythm/types.js';

export const DEMO_NOTE_LANES: Readonly<Record<LaneCount, readonly Lane[]>> = {
  4: [0, 2, 1, 3, 1, 2, 0, 3],
  5: [0, 3, 1, 4, 2, 3, 0, 4, 1, 2],
  6: [0, 3, 1, 4, 2, 5, 1, 3, 0, 5, 2, 4],
};
