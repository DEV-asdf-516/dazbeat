import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import { isFiniteNumber, isRecord } from '../../../src/typeGuards.js';
import { type OnsetEnvelope } from './metricContext.js';

const ONSET_SEARCH_MS = 35;

export const WEAK_ONSET_LEVEL = 0.1;

export const RESIDUAL_QUANTILES = {
  low: 0.1,
  median: 0.5,
  high: 0.9,
};

export function parseOnsetEnvelope(
  input: unknown,
  songKey: string,
  wavSha256: string,
): OnsetEnvelope {
  if (
    !isRecord(input) ||
    input['songKey'] !== songKey ||
    !isFiniteNumber(input['startMs']) ||
    !isFiniteNumber(input['hopMs']) ||
    !Array.isArray(input['values']) ||
    !input['values'].every((value) => isFiniteNumber(value))
  ) {
    throw new Error(`Invalid onset envelope: ${songKey}`);
  }
  if (input['audioSha256'] !== wavSha256) {
    throw new Error(`Onset envelope names another WAV hash than the analysis: ${songKey}`);
  }
  return {
    startMs: input['startMs'],
    hopMs: input['hopMs'],
    values: input['values'].filter((value) => isFiniteNumber(value)),
  };
}

export function matchOnsets(
  chartTimesMs: readonly number[],
  targetTimesMs: readonly number[],
): { readonly precision: number; readonly recall: number; readonly f: number } {
  let matchedCount = 0;
  let chartIndex = 0;
  let targetIndex = 0;
  while (chartIndex < chartTimesMs.length && targetIndex < targetTimesMs.length) {
    const chartMs = requireDefined(chartTimesMs[chartIndex], 'Missing chart time', chartIndex);
    const targetMs = requireDefined(targetTimesMs[targetIndex], 'Missing target time', targetIndex);
    if (getDistance(chartMs, targetMs) <= ONSET_SEARCH_MS) {
      matchedCount += 1;
      chartIndex += 1;
      targetIndex += 1;
    } else if (chartMs < targetMs) {
      chartIndex += 1;
    } else {
      targetIndex += 1;
    }
  }
  const precision = chartTimesMs.length === 0 ? 0 : matchedCount / chartTimesMs.length;
  const recall = targetTimesMs.length === 0 ? 0 : matchedCount / targetTimesMs.length;
  return {
    precision,
    recall,
    f: precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall),
  };
}

export function measureOnset(
  timeMs: number,
  envelope: OnsetEnvelope,
  audioToVideoOffsetMs: number,
): number {
  const audioMs = timeMs - audioToVideoOffsetMs - envelope.startMs;
  const first = Math.max(0, Math.floor((audioMs - ONSET_SEARCH_MS) / envelope.hopMs));
  const last = Math.ceil((audioMs + ONSET_SEARCH_MS) / envelope.hopMs);
  return Math.max(0, ...envelope.values.slice(first, Math.max(first, last + 1)));
}
