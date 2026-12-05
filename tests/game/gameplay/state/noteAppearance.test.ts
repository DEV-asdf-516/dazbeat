import { describe, expect, it } from 'vitest';
import { getSettlingHeadYPx } from '../../../../src/game/gameplay/state/noteAppearance.js';
import { requireDefined } from '../../../../src/invariant.js';

describe('getSettlingHeadYPx', () => {
  it('starts where the late hold head was and rests on the judge line', () => {
    expect(getSettlingHeadYPx(960, 900, 0)).toBe(960);
    expect(getSettlingHeadYPx(960, 900, 90)).toBe(900);
    expect(getSettlingHeadYPx(960, 900, 500)).toBe(900);
  });

  it('only moves up toward the judge line while settling', () => {
    const positions = [0, 15, 30, 45, 60, 75, 90].map((elapsedMs) =>
      getSettlingHeadYPx(960, 900, elapsedMs),
    );

    for (const [index, yPx] of positions.slice(1).entries()) {
      expect(yPx).toBeLessThanOrEqual(requireDefined(positions[index], 'Missing position', index));
      expect(yPx).toBeGreaterThanOrEqual(900);
    }
  });
});
