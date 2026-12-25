import type { Difficulty } from '../../../src/rhythm/types.js';
import { type ChartEvent, type ChartTimeBounds, type ChartTimeline } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { type ArrangementStage, type LinePart } from './chartPolicy.js';
import type { ModelChart } from './onsetScores.js';
import { type Phrase, type PhrasePlan } from './phrasePlan.js';
import { type LineHit, type RhythmLines } from './rhythmLine.js';

export type SelectionReason = 'core' | ArrangementStage;

export type ExclusionReason =
  'phraseRest' | 'uncorroborated' | 'stage' | 'position' | 'unmatched' | 'gap' | 'density';

export type EventDecision =
  | { readonly kind: 'selected'; readonly reason: SelectionReason }
  | {
      readonly kind: 'excluded';
      readonly reason: ExclusionReason;
      readonly blockedByMs: number | null;
      readonly isCore: boolean;
    };

export type NoteLength =
  { readonly kind: 'tap' } | { readonly kind: 'hold'; readonly endTimeMs: number };

export interface PlannedNote {
  readonly attack: LineHit['attack'];
  readonly stage: LineHit['stage'];
  readonly event: ChartEvent;
  readonly length: NoteLength;
  readonly isChord: boolean;
  readonly isCore: boolean;
  readonly part: LinePart | null;
}

export type PhraseRhythm = 'dsp' | 'hybrid' | 'model';

export interface BarSummary {
  readonly bar: number;
  readonly phrase: Phrase;
  readonly lead: LinePart | null;
  readonly rhythm: PhraseRhythm;
  readonly noteCount: number;
  readonly coreCount: number;
}

export interface ModelAlignment {
  readonly hitCount: number;
  readonly matches: ReadonlySet<ChartEvent>;
  readonly recovered: readonly ChartEvent[];
  readonly unsupportedMs: readonly number[];
}

export interface DifficultyPlan {
  readonly decisions: readonly { readonly event: ChartEvent; readonly decision: EventDecision }[];
  readonly notes: readonly PlannedNote[];
  readonly bars: readonly BarSummary[];
  readonly alignment: ModelAlignment | null;
}

export type SongPlans = Readonly<Record<Difficulty, DifficultyPlan>>;

export type RhythmSource =
  | { readonly kind: 'dsp' }
  | {
      readonly kind: 'hybrid' | 'model';
      readonly modelCharts: readonly ModelChart[];
      readonly dspPlans: SongPlans;
    };

export interface SongRhythm {
  readonly timeline: ChartTimeline;
  readonly bounds: ChartTimeBounds;
  readonly phrasePlan: PhrasePlan;
  readonly lines: RhythmLines;
  readonly limits: Readonly<Record<Difficulty, DifficultyLimits>>;
}
