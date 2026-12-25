import { type ModelChart } from './onsetScores.js';

export interface GenerateChartsOptions {
  readonly dataDir: URL;
  readonly baselineDir?: URL;
  readonly featuresDir: URL;
  readonly reportsDir: URL;
  readonly isWriting: boolean;
  readonly isResuming?: boolean;
  readonly isComparingLanes?: boolean;
  readonly isComparingArrangement?: boolean;
  readonly isComparingPerformance?: boolean;
  readonly isComparingSustain?: boolean;
  readonly isComparingFull?: boolean;
  readonly runId?: string;
  readonly calibrationUrl: URL;
  readonly envelopesDir: URL;
  readonly modelChartsDir?: URL;
  readonly realSeedDir?: URL;
  readonly canWriteRealSeed?: boolean;
  readonly songKeys: readonly string[];
}

export interface GenerateChartsSummary {
  readonly generatedSongKeys: readonly string[];
  readonly skippedSongKeys: readonly string[];
  readonly failedSongKeys: readonly string[];
  readonly resumedSongKeys: readonly string[];
}

export interface ModelChartSet {
  readonly usable: readonly ModelChart[];
  readonly quarantined: readonly { readonly fileName: string; readonly reason: string }[];
}

export type SongRun =
  | {
      readonly kind: 'generated';
      readonly inputHash: string;
      readonly outputs: Readonly<Record<string, string>>;
      readonly levels: Readonly<Record<string, number>>;
    }
  | { readonly kind: 'skipped'; readonly reason: string }
  | { readonly kind: 'failed'; readonly inputHash: string; readonly reason: string };

export const CHARTGEN_VERSION = 'rhythm-11';

export const VARIANTS_DIR_NAME = 'variants';
