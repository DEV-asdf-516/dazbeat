import { isWithin } from '../../../src/time.js';
import { z } from 'zod';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getProgress, isInRange } from '../../../src/range.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { countAtOrBefore, placeOnTimeline, type EventAttack } from './beatGrid.js';
import { LAYER_GROUPS } from './chartPolicy.js';
import { measureOnset } from './chartMetrics.js';
import type { StageMusic, Scene, Sound, StageContext } from './stageSound.js';

const partSchema = z.object({
  atMs: z.number(),
  voice: z.enum(['kick', 'snare', 'hat', 'melody', 'vocal', 'bass']),
  pitch: z.number().nullable(),
  db: z.number(),
  confidence: z.number().min(0).max(1),
  accent: z.boolean(),
  harmony: z.boolean(),
});
const voicingSchema = z
  .object({
    firstMs: z.number(),
    lastMs: z.number(),
    width: z.union([z.literal(2), z.literal(3)]),
  })
  .refine((x) => x.lastMs >= x.firstMs && isWithin(x.firstMs, x.lastMs, 36.1));
const voicings = z.object({
  stageExpression: z.object({ voicings: z.array(voicingSchema).optional() }).optional(),
});
export type Voicing = z.infer<typeof voicingSchema>;
export function readVoicings(raw: unknown): readonly Voicing[] {
  return (voicings.parse(raw).stageExpression?.voicings ?? []).toSorted(
    (a, b) => a.firstMs - b.firstMs,
  );
}

const schema = z.object({
  stageExpression: z.object({ parts: z.array(partSchema).optional() }).optional(),
});
export type InstrumentPart = z.infer<typeof partSchema>;
export function readInstrumentParts(raw: unknown): readonly InstrumentPart[] {
  const parts = schema.parse(raw).stageExpression?.parts ?? [];
  return parts.toSorted((a, b) => a.atMs - b.atMs);
}

interface Candidate {
  scene: Scene;
  sound: Sound;
}

function attach(entry: Candidate, part: InstrumentPart, attack: EventAttack) {
  const sound = entry.sound;
  const isPresent = sound.attacks.some(
    (a) =>
      a.voice === part.voice ||
      (LAYER_GROUPS[a.voice] === 'drums' &&
        a.voice !== 'mix' &&
        LAYER_GROUPS[part.voice] === 'drums'),
  );
  const attacks = isPresent ? sound.attacks : [...sound.attacks, attack];
  entry.sound = {
    ...sound,
    attacks,
    hasHarmony: sound.hasHarmony || (part.harmony && part.voice === 'melody'),
  };
}

export function hearBand(music: StageMusic, context: StageContext): StageMusic {
  const { parts, timeline, audioToVideoOffsetMs: offsetMs, gameStartMs, gameEndMs } = context;
  if (!parts?.length && !context.voicings?.length) return music;
  const envelope = requireDefined(context.envelope ?? undefined, 'Missing onset data');
  const pool = music.scenes
    .flatMap((scene) =>
      scene.sounds.map((sound) => ({
        scene,
        sound,
      })),
    )
    .toSorted((a, b) => a.sound.timeMs - b.sound.timeMs);
  const times = pool.map((x) => x.sound.timeMs);
  const extras: Candidate[] = [];
  const tolerance = JUDGMENT_WINDOWS.perfectMs;
  const byPhrase = new Map(music.scenes.map((scene) => [scene.phrase, scene]));
  for (const part of parts ?? []) {
    const t = part.atMs + offsetMs;
    if (!isInRange(t, gameStartMs, gameEndMs)) continue;
    const attack: EventAttack = {
      voice: part.voice,
      timeMs: t,
      source: 'stemOnset',
      corroboratedBy: 'instrument',
      pitchMidi: part.pitch,
      confidence: part.confidence,
      audibilityDb: part.db,
      isAccent: part.accent,
      sustainMs: 0,
      sustainConfidence: null,
    };
    const idx = countAtOrBefore(times, t);
    const left = pool[idx - 1],
      right = pool[idx];
    let closest =
      t - (left?.sound.timeMs ?? -Infinity) < (right?.sound.timeMs ?? Infinity) - t ? left : right;
    const added = extras.at(-1);
    if (
      added &&
      getDistance(added.sound.timeMs, t) < getDistance(closest?.sound.timeMs ?? Infinity, t)
    )
      closest = added;
    if (closest && getDistance(t, closest.sound.timeMs) <= tolerance) {
      attach(closest, part, attack);
      continue;
    }
    const placed = placeOnTimeline(timeline, t);
    const timeMs = Math.round(placed.timeMs);
    const phrase = context.phrasePlan.phraseOfBar.get(placed.bar);
    const scene = phrase && byPhrase.get(phrase);
    if (!scene || !isInRange(timeMs, gameStartMs, gameEndMs) || getDistance(timeMs, t) > tolerance)
      continue;
    const power = measureOnset(timeMs, envelope, offsetMs);
    if (power < 0.37 || part.confidence < 0.43) continue;
    const mix = timeline.mixAttackTimesMs;
    const mi = countAtOrBefore(mix, timeMs);
    const distance = Math.min(timeMs - (mix[mi - 1] ?? -Infinity), (mix[mi] ?? Infinity) - timeMs);
    const original = closest?.sound.event;
    const intensity = original?.intensity ?? scene.energy;
    const event = {
      ...placed,
      measuredTimeMs: t,
      attacks: [attack],
      layers: { [attack.voice]: attack.confidence },
      isAccent: part.accent,
      primaryLayer: attack.voice,
      pitchMidi: attack.pitchMidi,
      score: attack.confidence,
      intensity,
      sustainMs: 0,
      sustainConfidence: null,
    };
    extras.push({
      scene,
      sound: {
        timeMs,
        event,
        attacks: [attack],
        power,
        alignment: getProgress(distance, tolerance, 12),
        recurrence: 1,
        hook: '',
        hasHarmony: part.harmony && part.voice === 'melody',
      },
    });
  }
  const blended = [...pool, ...extras].sort((a, b) => a.sound.timeMs - b.sound.timeMs);
  const instants = blended.map((r) => r.sound.timeMs);
  for (const { firstMs, lastMs, width } of context.voicings ?? []) {
    const lo = firstMs + offsetMs,
      hi = lastMs + offsetMs;
    const middle = (lo + hi) / 2;
    const i = countAtOrBefore(instants, middle);
    const row = blended
      .slice(Math.max(0, i - 1), i + 1)
      .filter(
        ({ sound: s }) =>
          getDistance(s.timeMs, lo) <= tolerance &&
          getDistance(s.timeMs, hi) <= tolerance &&
          s.attacks.some((a) => a.voice === 'vocal') &&
          s.attacks.some((a) => a.voice === 'melody'),
      )
      .sort((a, b) => getDistance(a.sound.timeMs, middle) - getDistance(b.sound.timeMs, middle))[0];
    if (row && width > (row.sound.tones ?? 0))
      row.sound = {
        ...row.sound,
        tones: width,
      };
  }
  const grouped = new Map<Scene, Sound[]>();
  for (const { scene, sound } of blended) {
    const list = grouped.get(scene) ?? [];
    list.push(sound);
    grouped.set(scene, list);
  }
  return {
    ...music,
    scenes: music.scenes.map((scene) => ({
      ...scene,
      sounds: requireDefined(grouped.get(scene), 'Missing phrase sounds').toSorted(
        (a, b) => a.timeMs - b.timeMs,
      ),
    })),
  };
}
