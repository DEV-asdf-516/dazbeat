import { z } from 'zod';
import { toParseIssue } from '../../../src/data/parseIssue.js';
import { isRecord } from '../../../src/typeGuards.js';

export type SoundLayer =
  'kick' | 'snare' | 'hat' | 'tom' | 'cymbal' | 'bass' | 'vocal' | 'melody' | 'mix';

export const SOUND_LAYERS: readonly SoundLayer[] = [
  'kick',
  'snare',
  'hat',
  'tom',
  'cymbal',
  'bass',
  'vocal',
  'melody',
  'mix',
];

export type EventSource = 'stemOnset' | 'basicPitch' | 'adtof' | 'ddcRecovered' | 'modelRecovered';

export type AttackWitness = 'mixAttack' | 'ddcOnset' | 'stemOnset';

const ATTACK_WITNESSES: readonly AttackWitness[] = ['mixAttack', 'ddcOnset', 'stemOnset'];

const ANALYSIS_EVENT_SOURCES: readonly EventSource[] = [
  'stemOnset',
  'basicPitch',
  'adtof',
  'ddcRecovered',
];
const ANALYZER_VERSION = 3;

export interface TempoSegment {
  readonly startMs: number;
  readonly endMs: number;
  readonly kind: 'gridded' | 'free';
  readonly beatsMs: readonly number[];
  readonly downbeatsMs: readonly number[];
  readonly trackerBeatIntervalMs: number | null;
}

export interface FeatureEvent {
  readonly voice: SoundLayer;
  readonly source: EventSource;
  readonly corroboratedBy: AttackWitness | null;
  readonly attackMs: number;
  readonly confidence: number;
  readonly groupId: number;
  readonly audibilityDb: number;
  readonly isAccent: boolean;
  readonly pitchMidi: number | null;
  readonly sustainEndMs: number | null;
  readonly sustainConfidence: number | null;
}

export interface AnalysisModel {
  readonly name: string;
  readonly version: string;
  readonly revision: string;
  readonly files: readonly { readonly path: string; readonly sha256: string | null }[];
  readonly license: string;
  readonly status: 'used' | 'fallback' | 'failed';
}

export interface ChartFeatures {
  readonly songKey: string;
  readonly analyzerVersion: number;
  readonly models: readonly AnalysisModel[];
  readonly generatorVersion: string;
  readonly audio: { readonly sha256: string; readonly durationMs: number };
  readonly audioToVideoOffsetMs: number;
  readonly rangeMs: { readonly startMs: number; readonly endMs: number };
  readonly sigmaMs: number | null;
  readonly frameMs: Readonly<Record<string, number>>;
  readonly mixAttacks: readonly { readonly timeMs: number; readonly strength: number }[];
  readonly tempoSegments: readonly TempoSegment[];
  readonly events: readonly FeatureEvent[];
}

export class InvalidChartFeaturesError extends Error {
  override readonly name = 'InvalidChartFeaturesError';
  readonly path: string;

  constructor(path: string, reason: string) {
    super(`Invalid chart features: ${path} ${reason}`);
    this.path = path;
  }
}

function timeOrdered<T>(timeOf: (item: T) => number) {
  return (items: readonly T[], ctx: z.RefinementCtx): void => {
    for (const [index, item] of items.entries()) {
      const previous = items[index - 1];
      if (previous !== undefined && timeOf(item) < timeOf(previous)) {
        ctx.addIssue({
          code: 'custom',
          path: [index],
          message: 'is not in time order',
        });
      }
    }
  };
}

export interface AnalyzedSong {
  readonly key: string;
  readonly youtubeVideoId: string;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
}

function featuresSchema(song: AnalyzedSong) {
  const times = z.array(z.number()).superRefine(timeOrdered((timeMs: number) => timeMs));
  return z
    .object({
      analyzerVersion: z.literal(ANALYZER_VERSION),
      generatorVersion: z.string(),
      cacheKey: z.record(z.string(), z.unknown()),
      songKey: z.literal(song.key),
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
      models: z.array(
        z.object({
          name: z.string(),
          version: z.string(),
          revision: z.string(),
          files: z.array(
            z.object({
              path: z.string(),
              sha256: z.string().nullable(),
            }),
          ),
          license: z.string(),
          attribution: z.string().nullable(),
          status: z.enum(['used', 'fallback', 'failed']),
          reason: z.string().nullable(),
        }),
      ),
      timing: z.object({
        sigmaMs: z.number().min(0).nullable(),
        frameMs: z.record(z.string(), z.number()),
        simultaneityFallback: z.boolean(),
      }),
      tempoMap: z.object({
        segments: z
          .array(
            z.object({
              startMs: z.number(),
              endMs: z.number(),
              kind: z.enum(['gridded', 'free']),
              trackerBeatIntervalMs: z.number().positive().nullable().default(null),
              beatsMs: times,
              downbeatsMs: times,
              beatsPerBar: z.number().nullable(),
              hypothesis: z.enum(['x0.5', 'x1', 'x2']),
              corrected: z.boolean(),
              confidence: z.number(),
              evidence: z.object({
                scores: z.record(z.string(), z.number()),
                drumShare: z.number(),
                activationMean: z.number(),
              }),
            }),
          )
          .superRefine(timeOrdered((segment: { startMs: number }) => segment.startMs)),
      }),
      mixAttacks: z
        .array(
          z.object({
            timeMs: z.number(),
            strength: z.number(),
          }),
        )
        .superRefine(timeOrdered((attack: { timeMs: number }) => attack.timeMs)),
      events: z
        .array(
          z.object({
            id: z.number().int(),
            voice: z.enum(SOUND_LAYERS),
            source: z.enum(ANALYSIS_EVENT_SOURCES),
            corroboratedBy: z.enum(ATTACK_WITNESSES).nullable(),
            attackMs: z.number(),
            confidence: z.number().min(0).max(1),
            groupId: z.number().int(),
            mixAttackStrength: z.number(),
            ddcSalience: z.number().nullable(),
            audibilityDb: z.number(),
            accent: z.boolean(),
            pitchMidi: z.number().nullable(),
            sustainEndMs: z.number().nullable(),
            sustainConfidence: z.number().nullable(),
            beat: z
              .object({
                segment: z.number().int(),
                index: z.number().int(),
                fraction: z.number(),
              })
              .nullable(),
          }),
        )
        .superRefine(timeOrdered((event: { attackMs: number }) => event.attackMs)),
    })
    .superRefine(({ audio, audioToVideoOffsetMs, rangeMs }, ctx) => {
      if (audio.fileName !== `${song.youtubeVideoId}.wav`) {
        ctx.addIssue({
          code: 'custom',
          path: ['audio', 'fileName'],
          message: `names another video than ${song.youtubeVideoId}`,
        });
      }
      if (
        rangeMs.startMs > song.gameStartMs - audioToVideoOffsetMs ||
        rangeMs.endMs < song.gameEndMs - audioToVideoOffsetMs
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['rangeMs'],
          message: 'does not cover the game range of the song',
        });
      }
    });
}

export function parseChartFeatures(input: unknown, song: AnalyzedSong): ChartFeatures {
  const songKey = song.key;
  const version = isRecord(input) ? input['analyzerVersion'] : undefined;
  if (version !== ANALYZER_VERSION) {
    throw new InvalidChartFeaturesError(
      songKey,
      `has analyzerVersion ${String(version)}, expected ${ANALYZER_VERSION}`,
    );
  }
  const result = featuresSchema(song).safeParse(input);
  if (!result.success) {
    const { path, reason } = toParseIssue(result.error, songKey);
    throw new InvalidChartFeaturesError(path, reason);
  }
  const {
    generatorVersion,
    audio,
    audioToVideoOffsetMs,
    rangeMs,
    models,
    timing,
    tempoMap,
    mixAttacks,
    events,
  } = result.data;
  return {
    songKey,
    analyzerVersion: ANALYZER_VERSION,
    models: models.map(({ name, version, revision, files, license, status }) => ({
      name,
      version,
      revision,
      files,
      license,
      status,
    })),
    generatorVersion,
    audio: {
      sha256: audio.sha256,
      durationMs: audio.durationMs,
    },
    audioToVideoOffsetMs,
    rangeMs,
    sigmaMs: timing.sigmaMs,
    frameMs: timing.frameMs,
    mixAttacks,
    tempoSegments: tempoMap.segments.map(
      ({ startMs, endMs, kind, beatsMs, downbeatsMs, trackerBeatIntervalMs }) => ({
        startMs,
        endMs,
        kind,
        beatsMs,
        downbeatsMs,
        trackerBeatIntervalMs,
      }),
    ),
    events: events.map(
      ({
        voice,
        source,
        corroboratedBy,
        attackMs,
        confidence,
        groupId,
        audibilityDb,
        accent,
        pitchMidi,
        sustainEndMs,
        sustainConfidence,
      }) => ({
        voice,
        source,
        corroboratedBy,
        attackMs,
        confidence,
        groupId,
        audibilityDb,
        isAccent: accent,
        pitchMidi,
        sustainEndMs,
        sustainConfidence,
      }),
    ),
  };
}
