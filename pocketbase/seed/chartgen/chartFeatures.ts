import { z } from 'zod';
import { toParseIssue } from '../../../src/data/parseIssue.js';
import { isInRange } from '../../../src/range.js';

export type SoundLayer = 'kick' | 'snare' | 'hat' | 'bass' | 'vocal' | 'melody';

export const SOUND_LAYERS: readonly SoundLayer[] = [
  'kick',
  'snare',
  'hat',
  'bass',
  'vocal',
  'melody',
];

const PITCHED_LAYERS: readonly SoundLayer[] = ['vocal', 'melody'];
const ANALYZER_VERSION = 2;
const MAX_STRENGTH = 2;
const BEAT_RANGE_MARGIN_MS = 3000;
const ONSET_RANGE_MARGIN_MS = 1000;

export interface FeatureBeat {
  readonly timeMs: number;
  readonly isDownbeat: boolean;
}

export interface FeatureOnset {
  readonly layer: SoundLayer;
  readonly timeMs: number;
  readonly strength: number;
  readonly pitchMidi: number | null;
  readonly sustainMs: number;
}

export interface ChartFeatures {
  readonly songKey: string;
  readonly audioToVideoOffsetMs: number;
  readonly rangeMs: { readonly startMs: number; readonly endMs: number };
  readonly beats: readonly FeatureBeat[];
  readonly onsets: readonly FeatureOnset[];
}

export class InvalidChartFeaturesError extends Error {
  override readonly name = 'InvalidChartFeaturesError';
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Invalid chart features: ${path} ${reason}`);
    this.path = path;
  }
}

function featuresSchema(songKey: string) {
  return z
    .object({
      analyzerVersion: z.literal(ANALYZER_VERSION),
      songKey: z.literal(songKey),
      audio: z.object({
        fileName: z.string(),
        sha256: z.string(),
        durationMs: z.number(),
      }),
      audioToVideoOffsetMs: z.number(),
      rangeMs: z.object({
        startMs: z.number(),
        endMs: z.number(),
      }),
      beats: z
        .array(
          z.object({
            timeMs: z.number(),
            isDownbeat: z.boolean(),
          }),
        )
        .superRefine((beats, ctx) => {
          for (const [index, beat] of beats.entries()) {
            const previous = beats[index - 1];
            if (previous !== undefined && beat.timeMs < previous.timeMs) {
              ctx.addIssue({
                code: 'custom',
                path: [index, 'timeMs'],
                message: 'is not in timeMs order',
              });
            }
          }
        }),
      onsets: z
        .array(
          z
            .object({
              layer: z.enum(SOUND_LAYERS),
              timeMs: z.number(),
              strength: z.number().min(0).max(MAX_STRENGTH),
              pitchMidi: z.number().nullable(),
              sustainMs: z.number().min(0),
            })
            .superRefine((onset, ctx) => {
              if (PITCHED_LAYERS.includes(onset.layer)) {
                return;
              }
              if (onset.pitchMidi !== null) {
                ctx.addIssue({
                  code: 'custom',
                  path: ['pitchMidi'],
                  message: `must be null for layer ${onset.layer}`,
                });
              }
              if (onset.sustainMs !== 0) {
                ctx.addIssue({
                  code: 'custom',
                  path: ['sustainMs'],
                  message: `must be 0 for layer ${onset.layer}`,
                });
              }
            }),
        )
        .superRefine((onsets, ctx) => {
          for (const [index, onset] of onsets.entries()) {
            const previous = onsets[index - 1];
            if (
              previous !== undefined &&
              (onset.timeMs < previous.timeMs ||
                (onset.timeMs === previous.timeMs && onset.layer < previous.layer))
            ) {
              ctx.addIssue({
                code: 'custom',
                path: [index],
                message: 'is not in timeMs then layer order',
              });
            }
          }
        }),
    })
    .superRefine(({ rangeMs, beats, onsets }, ctx) => {
      const checkInRange = (
        field: 'beats' | 'onsets',
        timesMs: readonly number[],
        marginMs: number,
      ): void => {
        for (const [index, timeMs] of timesMs.entries()) {
          if (!isInRange(timeMs, rangeMs.startMs - marginMs, rangeMs.endMs + marginMs)) {
            ctx.addIssue({
              code: 'custom',
              path: [field, index, 'timeMs'],
              message: `is outside rangeMs by more than ${marginMs}ms`,
            });
          }
        }
      };
      checkInRange(
        'beats',
        beats.map(({ timeMs }) => timeMs),
        BEAT_RANGE_MARGIN_MS,
      );
      checkInRange(
        'onsets',
        onsets.map(({ timeMs }) => timeMs),
        ONSET_RANGE_MARGIN_MS,
      );
    });
}

export function parseChartFeatures(input: unknown, songKey: string): ChartFeatures {
  const result = featuresSchema(songKey).safeParse(input);
  if (!result.success) {
    const { path, reason } = toParseIssue(result.error, songKey);
    throw new InvalidChartFeaturesError(path, reason);
  }
  const { audioToVideoOffsetMs, rangeMs, beats, onsets } = result.data;
  return {
    songKey,
    audioToVideoOffsetMs,
    rangeMs,
    beats,
    onsets,
  };
}
