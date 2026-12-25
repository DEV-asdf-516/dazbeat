import { type ChartLevel } from '../../../src/data/songs.js';
import type { Chart, Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { SeedLevels, SeedSong } from '../seedManifest.js';
import { type ArrangementComparison } from './arrangementComparison.js';
import { type ChartTimeline } from './beatGrid.js';
import { type ChartWarning, type NoteConflict } from './chartReview.js';
import { type LaneComparison } from './laneComparison.js';
import { type DroppedNote, type ReplanCounts } from './laneSearch.js';
import { type DifficultyPlan, type ExclusionReason, type SongPlans } from './noteSelection.js';
import type { ModelChart, ModelConversion } from './onsetScores.js';
import type { FullComparison } from './fullChart.js';
import { type Performance } from './performance.js';
import { type PhrasePlan } from './phrasePlan.js';
import { type SustainComparison } from './sustain.js';
import { type VariantName } from './variantSelection.js';

export interface VariantMetrics {
  readonly droppedCoreCount: number;
  readonly lineKeep: number;
  readonly fastSameHandCount: number;
  readonly quickJackCount: number;
  readonly maxHandNotesPerSecond: number;
  readonly holdCount: number;
  readonly heldMs: number;
  readonly doubleHeldMs: number;
  readonly bothHandsHeldMs: number;
  readonly lineRestCount: number;
  readonly brokenLineRestCount: number;
}

export interface VariantDiagnostic {
  readonly precision: number;
  readonly recall: number;
  readonly f: number;
}

export interface ModelTrace {
  readonly conversion: ModelConversion | null;
  readonly raw: {
    readonly noteCount: number;
    readonly hitCount: number;
    readonly holdCount: number;
    readonly outsideGameCount: number;
    readonly conflicts: Readonly<Record<NoteConflict['kind'], number>>;
  };
  readonly aligned: {
    readonly matchedCount: number;
    readonly recoveredCount: number;
    readonly unsupportedMs: readonly number[];
  };
  readonly planned: ModelUse;
  readonly adopted: ModelUse;
}

export interface ModelUse {
  readonly hitCount: number;
  readonly holdCount: number;
  readonly modelPhraseCount: number;
  readonly replacedPhraseBars: readonly number[];
}

export type VariantReport =
  | { readonly name: VariantName; readonly status: 'absent'; readonly reason: string }
  | { readonly name: VariantName; readonly status: 'rejected'; readonly reason: string }
  | {
      readonly name: VariantName;
      readonly status: 'valid';
      readonly reason: null;
      readonly metrics: VariantMetrics;
      readonly diagnostic: VariantDiagnostic;
    };

export interface GeneratedChart {
  readonly comparison?: LaneComparison;
  readonly arrangement?: ArrangementComparison;
  readonly performance?: Performance;
  readonly sustain?: SustainComparison;
  readonly full?: FullComparison;
  readonly laneCount: LaneCount;
  readonly difficulty: Difficulty;
  readonly fileUrl: URL;
  readonly chosen: VariantName;
  readonly chart: Chart;
  readonly level: ChartLevel;
  readonly warnings: readonly ChartWarning[] | null;
  readonly holdCount: number;
  readonly chordCount: number;
  readonly plannedChordCount: number | null;
  readonly replanned: ReplanCounts | null;
  readonly dropped: readonly DroppedNote[];
  readonly modelTrace: ModelTrace | null;
  readonly variantCharts: readonly {
    readonly name: VariantName;
    readonly chart: Chart;
    readonly plan: DifficultyPlan | null;
    readonly replacement: PhraseReplacement | null;
  }[];
  readonly variants: readonly VariantReport[];
  readonly model: ModelChart | null;
}

export interface TimelineAudit {
  readonly wavSha256: string;
  readonly durationMs: number;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly audioToVideoOffsetMs: number;
  readonly chartOffsetsMs: readonly {
    readonly laneCount: LaneCount;
    readonly difficulty: Difficulty;
    readonly offsetMs: number;
  }[];
  readonly transform: string;
}

export interface SongCharts {
  readonly song: SeedSong;
  readonly audit: TimelineAudit;
  readonly timeline: ChartTimeline;
  readonly phrasePlan: PhrasePlan;
  readonly plans: SongPlans;
  readonly modelPlans: ReadonlyMap<LaneCount, Readonly<Record<'hybrid' | 'model', SongPlans>>>;
  readonly charts: readonly GeneratedChart[];
  readonly levels: SeedLevels;
}

export interface PhraseReplacement {
  readonly lostCores: readonly {
    readonly timeMs: number;
    readonly lostIn: 'laneSearch' | ExclusionReason;
  }[];
  readonly replacedPhraseBars: readonly number[];
  readonly skippedPhraseBars: readonly number[];
  readonly boundaryExclusions: readonly { readonly timeMs: number; readonly blockedByMs: number }[];
  readonly shortenedHolds: readonly {
    readonly timeMs: number;
    readonly endTimeMs: number | null;
  }[];
}

export type VariantOutcome =
  | { readonly kind: 'absent'; readonly reason: string }
  | { readonly kind: 'rejected'; readonly reason: string }
  | {
      readonly kind: 'valid';
      readonly chart: Chart;
      readonly planned: {
        readonly plan: DifficultyPlan;
        readonly notes: readonly Note[];
        readonly replanned: ReplanCounts;
        readonly dropped: readonly DroppedNote[];
        readonly replacement: PhraseReplacement | null;
      } | null;
    };

export interface SpliceRules {
  readonly minGapMs: number;
  readonly toleranceMs: number;
  readonly releaseGapMs: number;
  readonly minHoldMs: number;
}

export interface PlannedOutcome {
  readonly plan: DifficultyPlan;
  readonly notes: readonly Note[];
  readonly dropped: readonly DroppedNote[];
}
