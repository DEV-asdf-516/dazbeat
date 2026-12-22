import { z } from 'zod';
import { toParseIssue } from '../../../src/data/parseIssue.js';
import type { Difficulty, LaneCount } from '../../../src/rhythm/types.js';

const MODEL_CHART_VERSION = 3;

export interface ModelChartNote {
  readonly timeMs: number;
  readonly lane: number;
  readonly endTimeMs: number | null;
}

export interface ModelConversion {
  readonly hitObjects: number;
  readonly outsideRange: number;
  readonly holds: number;
  readonly zeroLengthHolds: number;
  readonly reversedHolds: number;
}

export interface ModelChart {
  readonly songKey: string;
  readonly generatorVersion: string;
  readonly model: string;
  readonly revision: string;
  readonly license: string;
  readonly files: readonly { readonly path: string; readonly sha256: string }[];
  readonly keyCount: LaneCount;
  readonly difficulty: Difficulty;
  readonly seed: number;
  readonly wavSha256: string;
  readonly analysisSha256: string;
  readonly calibrationSha256: string;
  readonly audioToVideoOffsetMs: number;
  readonly device: string | null;
  readonly precision: string | null;
  readonly status: 'ok' | 'failed';
  readonly reason: string | null;
  readonly fallback: readonly { readonly model: string; readonly reason: string }[] | null;
  readonly resources: Readonly<Record<string, unknown>> | null;
  readonly conversion: ModelConversion | null;
  readonly notes: readonly ModelChartNote[];
}

const MODEL_CHART_INPUT_KEYS = [
  'songKey',
  'wavSha256',
  'audioToVideoOffsetMs',
  'analysisSha256',
  'calibrationSha256',
] as const;

export type ModelChartInputs = Pick<ModelChart, (typeof MODEL_CHART_INPUT_KEYS)[number]>;

export class InvalidModelChartError extends Error {
  override readonly name = 'InvalidModelChartError';
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Invalid model chart: ${path} ${reason}`);
    this.path = path;
  }
}

const modelChartSchema = z
  .object({
    modelChartVersion: z.literal(MODEL_CHART_VERSION),
    generatorVersion: z.string(),
    songKey: z.string().min(1),
    model: z.string().min(1),
    revision: z.string(),
    license: z.string(),
    files: z.array(
      z.object({
        path: z.string(),
        sha256: z.string(),
      }),
    ),
    keyCount: z.union([z.literal(4), z.literal(5), z.literal(6)]),
    difficulty: z.enum(['easy', 'normal', 'hard', 'expert']),
    seed: z.number().int(),
    wavSha256: z.string(),
    analysisSha256: z.string(),
    calibrationSha256: z.string(),
    audioToVideoOffsetMs: z.number(),
    device: z.string().nullable(),
    precision: z.string().nullable(),
    status: z.enum(['ok', 'failed']),
    reason: z.string().nullable(),
    fallback: z
      .array(
        z.object({
          model: z.string(),
          reason: z.string(),
        }),
      )
      .nullable(),
    resources: z.record(z.string(), z.unknown()).nullable(),
    conversion: z
      .object({
        hitObjects: z.int().min(0),
        outsideRange: z.int().min(0),
        holds: z.int().min(0),
        zeroLengthHolds: z.int().min(0),
        reversedHolds: z.int().min(0),
      })
      .nullable(),
    notes: z.array(
      z
        .object({
          timeMs: z.number(),
          lane: z.int().min(0),
          endTimeMs: z.number().nullable(),
        })
        .refine((note) => note.endTimeMs === null || note.endTimeMs > note.timeMs, {
          path: ['endTimeMs'],
          message: 'must be greater than timeMs',
        }),
    ),
  })
  .superRefine((chart, ctx) => {
    if (chart.status === 'ok' && chart.notes.length === 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['notes'],
        message: 'must not be empty for an ok chart',
      });
    }
    for (const [index, note] of chart.notes.entries()) {
      if (note.lane >= chart.keyCount) {
        ctx.addIssue({
          code: 'custom',
          path: ['notes', index, 'lane'],
          message: `must be below keyCount ${chart.keyCount}`,
        });
      }
    }
  });

export function parseModelChart(input: unknown, expected: ModelChartInputs): ModelChart {
  const result = modelChartSchema
    .superRefine((chart, ctx) => {
      MODEL_CHART_INPUT_KEYS.filter((key) => chart[key] !== expected[key]).forEach((key) =>
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: 'names another input than this run',
        }),
      );
    })
    .safeParse(input);
  if (!result.success) {
    const { path, reason } = toParseIssue(result.error, 'modelChart');
    throw new InvalidModelChartError(path, reason);
  }
  const {
    songKey,
    generatorVersion,
    model,
    revision,
    license,
    files,
    keyCount,
    difficulty,
    seed,
    wavSha256,
    analysisSha256,
    calibrationSha256,
    audioToVideoOffsetMs,
    device,
    precision,
    status,
    reason,
    fallback,
    resources,
    conversion,
    notes,
  } = result.data;
  return {
    songKey,
    generatorVersion,
    model,
    revision,
    license,
    files,
    keyCount,
    difficulty,
    seed,
    wavSha256,
    analysisSha256,
    calibrationSha256,
    audioToVideoOffsetMs,
    device,
    precision,
    status,
    reason,
    fallback,
    resources,
    conversion,
    notes,
  };
}
