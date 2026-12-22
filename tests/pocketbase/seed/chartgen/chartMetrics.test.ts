import { describe, expect, it } from 'vitest';
import { matchOnsets } from '../../../../pocketbase/seed/chartgen/chartMetrics.js';

describe('matchOnsets', () => {
  it('lets one chart time match only one attack', () => {
    expect(matchOnsets([1030], [1000, 1060])).toEqual({
      precision: 1,
      recall: 0.5,
      f: 2 / 3,
    });
  });

  it('lets one attack match only one chart time', () => {
    expect(matchOnsets([1000, 1060], [1030])).toEqual({
      precision: 0.5,
      recall: 1,
      f: 2 / 3,
    });
  });
});
