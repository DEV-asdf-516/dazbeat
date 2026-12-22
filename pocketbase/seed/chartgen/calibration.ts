import { z } from 'zod';
import { isInRange } from '../../../src/range.js';
import { toParseIssue } from '../../../src/data/parseIssue.js';
import type { Difficulty } from '../../../src/rhythm/types.js';

const CALIBRATION_VERSION = 2;

export interface DifficultyLimits {
  readonly maxNotesPerSecond: number;
  readonly minGapMs: number;
  readonly comfortLaneGapMs: number;
  readonly minHoldMs: number;
  readonly minHoldSpanBeats: number;
  readonly minReleaseGapMs: number;
}

export interface Calibration {
  readonly tempoCorrectionMargin: number;
  readonly limits: Readonly<Record<Difficulty, DifficultyLimits>>;
  readonly starTargets: Readonly<Record<Difficulty, number>>;
  readonly holdRatioTargets: Readonly<Record<Difficulty, number>>;
}

export class InvalidCalibrationError extends Error {
  override readonly name = 'InvalidCalibrationError';
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Invalid calibration: ${path} ${reason}`);
    this.path = path;
  }
}

const perDifficulty = (value: z.ZodNumber) =>
  z.object({
    easy: value,
    normal: value,
    hard: value,
    expert: value,
  });

const fallingToExpert = perDifficulty(z.number().min(0)).refine(
  ({ easy, normal, hard, expert }) =>
    isInRange(normal, hard, easy) && isInRange(hard, expert, normal),
  'must not increase from easy to expert',
);

const calibrationSchema = z.object({
  calibrationVersion: z.literal(CALIBRATION_VERSION),
  tempoCorrectionMargin: z.number().min(0),
  maxNotesPerSecond: perDifficulty(z.number().positive()).refine(
    ({ easy, normal, hard, expert }) =>
      isInRange(normal, easy, hard) && isInRange(hard, normal, expert),
    'must not decrease from easy to expert',
  ),
  minGapMs: fallingToExpert,
  comfortLaneGapMs: fallingToExpert,
  minHoldMs: fallingToExpert,
  minHoldSpanBeats: fallingToExpert,
  minReleaseGapMs: fallingToExpert,
  starTargets: perDifficulty(z.number().min(0)),
  holdRatioTargets: perDifficulty(z.number().min(0).max(1)),
  sources: z.record(
    z.string(),
    z.object({
      statistic: z.string(),
      data: z.unknown(),
    }),
  ),
});

export function parseCalibration(input: unknown): Calibration {
  const result = calibrationSchema.safeParse(input);
  if (!result.success) {
    const { path, reason } = toParseIssue(result.error, 'calibration');
    throw new InvalidCalibrationError(path, reason);
  }
  const {
    tempoCorrectionMargin,
    maxNotesPerSecond,
    minGapMs,
    comfortLaneGapMs,
    minHoldMs,
    minHoldSpanBeats,
    minReleaseGapMs,
    starTargets,
    holdRatioTargets,
  } = result.data;
  const limitsOf = (difficulty: Difficulty): DifficultyLimits => ({
    maxNotesPerSecond: maxNotesPerSecond[difficulty],
    minGapMs: minGapMs[difficulty],
    comfortLaneGapMs: comfortLaneGapMs[difficulty],
    minHoldMs: minHoldMs[difficulty],
    minHoldSpanBeats: minHoldSpanBeats[difficulty],
    minReleaseGapMs: minReleaseGapMs[difficulty],
  });
  return {
    tempoCorrectionMargin,
    limits: {
      easy: limitsOf('easy'),
      normal: limitsOf('normal'),
      hard: limitsOf('hard'),
      expert: limitsOf('expert'),
    },
    starTargets,
    holdRatioTargets,
  };
}
