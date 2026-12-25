import type { Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import { type ChartMetrics, type VideoRange } from './chartMetrics.js';
import { type Phrase } from './phrasePlan.js';

export type Comparison =
  { readonly kind: 'policy' } | { readonly kind: 'matched'; readonly against: string };

export type SongGroup = 'tuned' | 'holdout';

export interface MeasuredRow {
  readonly songKey: string;
  readonly title: string;
  readonly phrases: readonly Phrase[];
  readonly variant: string;
  readonly comparison: Comparison;
  readonly group: SongGroup;
  readonly laneCount: LaneCount;
  readonly difficulty: Difficulty;
  readonly range: VideoRange;
  readonly metrics: ChartMetrics;
  readonly lowerSharedShare: number | null;
}

export const METRIC_DECIMALS = 3;

export const SHARE_DECIMALS = 2;

export const PERCENT = 100;

export function formatOptional(value: number | null): string {
  return value === null ? '' : value.toFixed(METRIC_DECIMALS);
}

export function describeComparison(comparison: Comparison): string {
  return comparison.kind === 'policy' ? 'policy' : `matched:${comparison.against}`;
}
