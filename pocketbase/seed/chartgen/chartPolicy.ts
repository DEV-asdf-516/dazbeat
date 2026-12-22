import type { ChartLevel } from '../../../src/data/songs.js';
import type { Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import type { GridDivision } from './beatGrid.js';
import type { SoundLayer } from './chartFeatures.js';

export type PositionKey = GridDivision | 'offGrid' | 'ungridded';

export interface BeatScaledMs {
  readonly beats: number;
  readonly minMs: number;
}

export type ChordPolicy =
  | { readonly kind: 'none' }
  | {
      readonly kind: 'firstPerBars';
      readonly positions: readonly PositionKey[];
      readonly barWindow: number;
      readonly maxPerWindow: number;
    }
  | {
      readonly kind: 'strongestPerBeats';
      readonly positions: readonly PositionKey[];
      readonly beatWindow: number;
      readonly maxPerWindow: number;
    };

export type LinePart = 'vocal' | 'melody' | 'drums' | 'bass';

export type ArrangementStage = 'lead' | 'answer' | 'detail';

export interface DifficultyPolicy {
  readonly stages: readonly ArrangementStage[];
  readonly holdOverlap: 'none' | 'otherPart';
  readonly maxEventsPerWindow: number;
  readonly duringHold: 'none' | 'otherHand';
  readonly chord: ChordPolicy;
  readonly minSameLaneGapMs: number;
}

export const DIFFICULTY_POLICY: Readonly<Record<Difficulty, DifficultyPolicy>> = {
  easy: {
    stages: ['lead'],
    holdOverlap: 'none',
    maxEventsPerWindow: 4,
    duringHold: 'none',
    chord: { kind: 'none' },
    minSameLaneGapMs: 500,
  },
  normal: {
    stages: ['lead'],
    holdOverlap: 'none',
    maxEventsPerWindow: 6,
    duringHold: 'none',
    chord: {
      kind: 'firstPerBars',
      positions: ['downbeat'],
      barWindow: 4,
      maxPerWindow: 1,
    },
    minSameLaneGapMs: 400,
  },
  hard: {
    stages: ['lead', 'answer'],
    holdOverlap: 'none',
    maxEventsPerWindow: 10,
    duringHold: 'otherHand',
    chord: {
      kind: 'strongestPerBeats',
      positions: ['downbeat', 'beat', 'half'],
      beatWindow: 4,
      maxPerWindow: 1,
    },
    minSameLaneGapMs: 200,
  },
  expert: {
    stages: ['lead', 'answer', 'detail'],
    holdOverlap: 'otherPart',
    maxEventsPerWindow: 14,
    duringHold: 'otherHand',
    chord: {
      kind: 'strongestPerBeats',
      positions: ['downbeat', 'beat', 'half', 'quarter', 'third', 'sixth', 'offGrid', 'ungridded'],
      beatWindow: 4,
      maxPerWindow: 2,
    },
    minSameLaneGapMs: 180,
  },
};

export const LAYER_WEIGHTS: Readonly<Record<SoundLayer, number>> = {
  kick: 1,
  snare: 1,
  vocal: 1,
  melody: 0.8,
  bass: 0.6,
  hat: 0.4,
  tom: 0.6,
  cymbal: 0.4,
  mix: 0.6,
};

export type LayerGroup = 'pitched' | 'drums' | 'bass';

export const LAYER_GROUPS: Readonly<Record<SoundLayer, LayerGroup>> = {
  kick: 'drums',
  snare: 'drums',
  hat: 'drums',
  tom: 'drums',
  cymbal: 'drums',
  mix: 'drums',
  bass: 'bass',
  vocal: 'pitched',
  melody: 'pitched',
};

export const LINE_PARTS: readonly LinePart[] = ['vocal', 'melody', 'drums', 'bass'];

export const PART_OF_LAYER: Readonly<Record<SoundLayer, LinePart | null>> = {
  vocal: 'vocal',
  melody: 'melody',
  kick: 'drums',
  snare: 'drums',
  tom: 'drums',
  bass: 'bass',
  hat: null,
  cymbal: null,
  mix: null,
};

export const PHRASE_SEGMENTATION = {
  noveltyWindowBars: 2,
  boundaryQuantile: 0.75,
  minBars: 2,
  maxBars: 8,
};

export const VOCAL_LEAD = {
  minHitsPerBar: 2,
  minBarShare: 0.5,
};

export const PHRASE_MOTIF = {
  minSimilarity: 0.8,
};

export const LEAD_REST: BeatScaledMs = {
  beats: 1 / 2,
  minMs: 150,
};

export const LINE_OPENING_REST: BeatScaledMs = {
  beats: 1,
  minMs: 300,
};

export const LINE_BORROW_REACH: BeatScaledMs = {
  beats: 1 / 8,
  minMs: 60,
};

export const CORE_PATTERN_SHARE = 0.5;

export const CORE_DIVISIONS: readonly GridDivision[] = ['downbeat', 'beat'];

export const PATTERN_LEVEL_ORDER: readonly PositionKey[] = [
  'offGrid',
  'eighth',
  'sixth',
  'quarter',
  'third',
  'half',
  'beat',
  'downbeat',
  'ungridded',
];

export const SLOT_DENOMINATORS: Readonly<Record<GridDivision, number>> = {
  downbeat: 1,
  beat: 1,
  half: 2,
  third: 3,
  quarter: 4,
  sixth: 6,
  eighth: 8,
};

export const PRIMARY_LAYER_ORDER: readonly SoundLayer[] = [
  'vocal',
  'kick',
  'snare',
  'melody',
  'bass',
  'tom',
  'hat',
  'cymbal',
  'mix',
];

export const POSITION_WEIGHTS: Readonly<Record<PositionKey, number>> = {
  downbeat: 1,
  beat: 0.9,
  half: 0.75,
  quarter: 0.6,
  third: 0.6,
  sixth: 0.5,
  eighth: 0.5,
  offGrid: 0.5,
  ungridded: 0.8,
};

export const MULTI_LAYER_BONUS = {
  perLayer: 0.15,
  minStrength: 0.5,
};

export const GRID_DIVISORS: readonly number[] = [1, 2, 4, 3, 6, 8];

export const DIVISION_SIMPLICITY: Readonly<Record<GridDivision, number>> = {
  downbeat: 0,
  beat: 0,
  half: 1,
  quarter: 2,
  third: 3,
  sixth: 4,
  eighth: 5,
};

export const SNAP_SIGMA_SPREAD = 3;

export const SNAP_FALLBACK_SPREAD_MS = 35;

export const DENSITY_WINDOW_MS = 2000;

export const HOLD_MIN_SUSTAIN_CONFIDENCE = 0.3;

export const CHORD_LAYERS: readonly SoundLayer[] = ['kick', 'snare', 'vocal', 'melody'];

export const CHORD_MIN_LAYER_COUNT = 2;

export const LANE_SEARCH = {
  beamWidth: 16,
};

export const LANE_MOTION = {
  leapSemitones: 5,
  leapLanes: 2,
  minRegisterSemitones: 2,
};

export const PITCHED_LAYERS: readonly SoundLayer[] = ['vocal', 'melody'];

export const QUICK_REPEAT: BeatScaledMs = {
  beats: 1,
  minMs: 300,
};

export const CROWDED_GAP: BeatScaledMs = {
  beats: 1 / 2,
  minMs: 180,
};

export const REVIEW = {
  densityGroupBars: 4,
  densityJumpRatio: 2.5,
  densityJumpMinNotes: 8,
  staircaseMinNotes: 5,
  repeatedStaircaseMinNotes: 3,
  fastJackMs: 200,
  clusterWindowMs: 1000,
  clusterRatio: 0.75,
  tierGapRatio: 1.1,
  sparseNotes: 20,
};

export const LEVEL_FORMULA = {
  windowMs: 2000,
  windowStepMs: 250,
  topShare: 0.1,
  npsWeight: 0.5,
  topWeight: 0.5,
  tierStep: 0.5,
};

export const LEVEL_LANE_FACTORS: Readonly<Record<LaneCount, number>> = {
  4: 1,
  5: 1.02,
  6: 1.04,
};

export const LEVEL_BOUNDARIES: readonly {
  readonly belowScore: number;
  readonly level: ChartLevel;
}[] = [
  {
    belowScore: 1.8,
    level: 1,
  },
  {
    belowScore: 2.4,
    level: 1.5,
  },
  {
    belowScore: 3,
    level: 2,
  },
  {
    belowScore: 3.7,
    level: 2.5,
  },
  {
    belowScore: 4.5,
    level: 3,
  },
  {
    belowScore: 5.4,
    level: 3.5,
  },
  {
    belowScore: 6.4,
    level: 4,
  },
  {
    belowScore: 7.4,
    level: 4.5,
  },
];

export const MAX_CHART_LEVEL: ChartLevel = 5;
