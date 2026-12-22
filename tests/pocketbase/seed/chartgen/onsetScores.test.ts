import { describe, expect, it } from 'vitest';
import {
  InvalidModelChartError,
  parseModelChart,
} from '../../../../pocketbase/seed/chartgen/onsetScores.js';

const INPUTS = {
  songKey: 'song',
  wavSha256: 'wav',
  audioToVideoOffsetMs: 0,
  analysisSha256: 'analysis',
  calibrationSha256: 'calibration',
};

function modelChartJson(status: 'ok' | 'failed', notes: readonly unknown[]) {
  return {
    modelChartVersion: 3,
    generatorVersion: 'test',
    model: 'v32',
    revision: 'r',
    license: 'l',
    files: [],
    keyCount: 4,
    difficulty: 'easy',
    seed: 0,
    ...INPUTS,
    device: null,
    precision: null,
    status,
    reason: null,
    fallback: null,
    resources: null,
    conversion: null,
    notes,
  };
}

describe('parseModelChart', () => {
  it('sets aside an ok chart without notes and keeps a failed one', () => {
    expect(() => parseModelChart(modelChartJson('ok', []), INPUTS)).toThrow(InvalidModelChartError);
    expect(parseModelChart(modelChartJson('failed', []), INPUTS).notes).toEqual([]);
    expect(
      parseModelChart(
        modelChartJson('ok', [
          {
            timeMs: 1000,
            lane: 0,
            endTimeMs: null,
          },
        ]),
        INPUTS,
      ).notes,
    ).toHaveLength(1);
  });
});
