import type { Difficulty, Lane, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { DifficultyLimits } from './calibration.js';

export interface LaneCosts {
  readonly coreLoss: number;
  readonly noteLoss: number;
  readonly lostEvidence: number;
  readonly replan: number;
  readonly moved: number;
  readonly balanced: number;
  readonly preference: number;
  readonly travel: number;
}

export type MotifTransform = 'same' | 'mirror';

export type ReplanKind = 'reducedChord' | 'shortenedHold' | 'tappedHold' | 'droppedNote';

export type ReplanCounts = Readonly<Record<ReplanKind, number>>;

export type PlacementKind = 'planned' | ReplanKind;

export type LaneBlock = 'sameLaneGap' | 'heldHand' | 'fastSameHand' | 'yielded';

export interface DroppedNote {
  readonly timeMs: number;
  readonly isCore: boolean;
  readonly blockedLanes: readonly { readonly lane: Lane; readonly block: LaneBlock }[];
}

interface PlacedSingle {
  readonly lane: Lane;
  readonly timeMs: number;
}

export interface PlacementOption {
  readonly placement: readonly Lane[];
  readonly kind: PlacementKind;
  readonly lastEndsMs: readonly number[];
  readonly holdEndsMs: readonly (number | null)[];
}

export interface SearchState {
  readonly counts: readonly number[];
  readonly placements: readonly (readonly Lane[])[];
  readonly holdEndsMs: readonly (number | null)[];
  readonly lastEndsMs: readonly number[];
  readonly lastSingle: PlacedSingle | null;
  readonly fastSameHandCount: number;
  readonly transform: { readonly phraseIndex: number; readonly kind: MotifTransform } | null;
  readonly replanned: ReplanCounts;
  readonly dropped: readonly DroppedNote[];
  readonly costs: LaneCosts;
}

export interface LaneScope {
  readonly difficulty: Difficulty;
  readonly laneCount: LaneCount;
  readonly offsetMs: number;
  readonly fastSameHandCap: number | null;
  readonly limits: DifficultyLimits;
}

export interface LaneSearchResult {
  readonly notes: readonly Note[];
  readonly replanned: ReplanCounts;
  readonly dropped: readonly DroppedNote[];
}
