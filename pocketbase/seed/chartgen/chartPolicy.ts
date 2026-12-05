import type { ChartLevel } from '../../../src/data/songs.js';
import type { Difficulty, Lane, LaneCount } from '../../../src/rhythm/types.js';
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
      readonly kind: 'allowed';
      readonly minStrength: number;
      readonly positions: readonly PositionKey[];
      readonly barWindow: number;
      readonly maxPerWindow: number;
    };

export type LayerGroup = 'pitched' | 'drums' | 'bass';

export interface DifficultyPolicy {
  readonly inheritance: 'all' | 'core';
  readonly order: 'score' | 'leadFirst' | 'phraseWeighted';
  readonly holdOverlap: 'none' | 'otherLayer';
  readonly divisions: readonly GridDivision[];
  readonly isOffGridAllowed: boolean;
  readonly noteLayers: readonly SoundLayer[];
  readonly minScore: number;
  readonly minGap: BeatScaledMs;
  readonly maxEventsPerWindow: number;
  readonly minHold: BeatScaledMs;
  readonly duringHold: 'none' | 'otherHand';
  readonly chord: ChordPolicy;
  readonly minSameLaneGap: BeatScaledMs;
}

export interface LaneLayout {
  readonly centerPair: readonly Lane[];
  readonly leftDrumLanes: readonly Lane[];
  readonly rightDrumLanes: readonly Lane[];
}

export const DIFFICULTY_POLICY: Readonly<Record<Difficulty, DifficultyPolicy>> = {
  easy: {
    inheritance: 'all',
    order: 'score',
    holdOverlap: 'none',
    divisions: ['downbeat', 'beat'],
    isOffGridAllowed: false,
    noteLayers: ['kick', 'snare', 'vocal', 'melody'],
    minScore: 0.45,
    minGap: {
      beats: 1,
      minMs: 400,
    },
    maxEventsPerWindow: 4,
    minHold: {
      beats: 2,
      minMs: 800,
    },
    duringHold: 'none',
    chord: { kind: 'none' },
    minSameLaneGap: {
      beats: 1,
      minMs: 500,
    },
  },
  normal: {
    inheritance: 'all',
    order: 'score',
    holdOverlap: 'none',
    divisions: ['downbeat', 'beat', 'half'],
    isOffGridAllowed: false,
    noteLayers: ['kick', 'snare', 'vocal', 'melody', 'bass'],
    minScore: 0.32,
    minGap: {
      beats: 1 / 2,
      minMs: 200,
    },
    maxEventsPerWindow: 6,
    minHold: {
      beats: 1,
      minMs: 450,
    },
    duringHold: 'none',
    chord: {
      kind: 'allowed',
      minStrength: 0.8,
      positions: ['downbeat'],
      barWindow: 4,
      maxPerWindow: 1,
    },
    minSameLaneGap: {
      beats: 1,
      minMs: 400,
    },
  },
  hard: {
    inheritance: 'core',
    order: 'phraseWeighted',
    holdOverlap: 'none',
    divisions: ['downbeat', 'beat', 'half', 'quarter', 'third'],
    isOffGridAllowed: true,
    noteLayers: ['kick', 'snare', 'vocal', 'melody', 'bass'],
    minScore: 0.2,
    minGap: {
      beats: 1 / 4,
      minMs: 110,
    },
    maxEventsPerWindow: 10,
    minHold: {
      beats: 1,
      minMs: 400,
    },
    duringHold: 'otherHand',
    chord: {
      kind: 'allowed',
      minStrength: 0.6,
      positions: ['downbeat', 'beat', 'half'],
      barWindow: 1,
      maxPerWindow: 1,
    },
    minSameLaneGap: {
      beats: 1 / 2,
      minMs: 200,
    },
  },
  expert: {
    inheritance: 'core',
    order: 'leadFirst',
    holdOverlap: 'otherLayer',
    divisions: ['downbeat', 'beat', 'half', 'quarter', 'third', 'sixth'],
    isOffGridAllowed: true,
    noteLayers: ['kick', 'snare', 'vocal', 'melody', 'bass', 'hat'],
    minScore: 0.13,
    minGap: {
      beats: 1 / 6,
      minMs: 80,
    },
    maxEventsPerWindow: 14,
    minHold: {
      beats: 1,
      minMs: 350,
    },
    duringHold: 'otherHand',
    chord: {
      kind: 'allowed',
      minStrength: 0.5,
      positions: ['downbeat', 'beat', 'half', 'quarter', 'third', 'sixth', 'offGrid', 'ungridded'],
      barWindow: 1,
      maxPerWindow: 2,
    },
    minSameLaneGap: {
      beats: 1 / 2,
      minMs: 180,
    },
  },
};

export const LAYER_WEIGHTS: Readonly<Record<SoundLayer, number>> = {
  kick: 1,
  snare: 1,
  vocal: 1,
  melody: 0.8,
  bass: 0.6,
  hat: 0.4,
};

export const LAYER_GROUPS: Readonly<Record<SoundLayer, LayerGroup>> = {
  kick: 'drums',
  snare: 'drums',
  hat: 'drums',
  bass: 'bass',
  vocal: 'pitched',
  melody: 'pitched',
};

export const LEAD_GROUP_ORDER: readonly LayerGroup[] = ['pitched', 'drums', 'bass'];

export const LEAD_WINDOW_BARS = 1;

export const CORE_DIVISIONS: readonly GridDivision[] = ['downbeat', 'beat'];

export const PRIMARY_LAYER_ORDER: readonly SoundLayer[] = [
  'vocal',
  'kick',
  'snare',
  'melody',
  'bass',
  'hat',
];

export const POSITION_WEIGHTS: Readonly<Record<PositionKey, number>> = {
  downbeat: 1,
  beat: 0.9,
  half: 0.75,
  quarter: 0.6,
  third: 0.6,
  sixth: 0.5,
  offGrid: 0.5,
  ungridded: 0.8,
};

export const MULTI_LAYER_BONUS = {
  perLayer: 0.15,
  minStrength: 0.5,
};

export const STABLE_INTERVAL = {
  minMs: 200,
  maxMs: 1500,
  tolerance: 0.12,
  neighborCount: 4,
};

export const BEAT_SMOOTHING = {
  radiusBeats: 4,
  minBeats: 5,
  maxIntervalDeviationMs: 20,
};

export const PHASE_LAYERS: readonly SoundLayer[] = ['kick', 'snare'];

export const PHASE_CORRECTION = {
  minStrength: 0.5,
  divisor: 2,
  maxDeviationMs: 100,
  minSampleCount: 16,
  maxOffsetMs: 80,
};

export const GRID_DIVISORS: readonly number[] = [1, 2, 4, 3, 6];

export const DIVISION_SIMPLICITY: Readonly<Record<GridDivision, number>> = {
  downbeat: 0,
  beat: 0,
  half: 1,
  quarter: 2,
  third: 3,
  sixth: 4,
};

export const SNAP = {
  maxDistanceMs: 35,
  simplerPreferenceMs: 8,
  tupletAdvantageMs: 10,
};

export const EVENT_MERGE_MS = 30;

export const DENSITY_WINDOW_MS = 2000;

export const HOLD_LAYERS: readonly SoundLayer[] = ['vocal', 'melody'];

export const HOLD_END_SNAP_MS = 35;

export const HOLD_RELEASE_GAP: BeatScaledMs = {
  beats: 1 / 2,
  minMs: 250,
};

export const CHORD_LAYERS: readonly SoundLayer[] = ['kick', 'snare', 'vocal', 'melody'];

export const CHORD_MIN_LAYER_COUNT = 2;

export const LANE_LAYOUTS: Readonly<Record<LaneCount, LaneLayout>> = {
  4: {
    centerPair: [1, 2],
    leftDrumLanes: [1, 0],
    rightDrumLanes: [2, 3],
  },
  5: {
    centerPair: [1, 3],
    leftDrumLanes: [1, 0],
    rightDrumLanes: [3, 4],
  },
  6: {
    centerPair: [2, 3],
    leftDrumLanes: [2, 1, 0],
    rightDrumLanes: [3, 4, 5],
  },
};

export const LANE_SEARCH = {
  beamWidth: 16,
};

export const LANE_SEARCH_SCOPE: Readonly<Record<LaneCount, readonly Difficulty[]>> = {
  4: ['hard', 'expert'],
  5: [],
  6: [],
};

export const PITCHED_LAYERS: readonly SoundLayer[] = ['vocal', 'melody'];

export const LEFT_DRUM_LAYERS: readonly SoundLayer[] = ['kick', 'bass'];

export const MIN_REPEAT_BAR_NOTES = 2;

export const PHRASE_GAP = {
  beats: 2,
  ungriddedMs: 1000,
};

export const MIN_PHRASE_PITCH_RANGE = 2;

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
