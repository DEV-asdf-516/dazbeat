import { z } from 'zod';
import { getDistance, clamp, isInRange } from '../../../src/range.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { countAtOrBefore, isEligibleAttack, type EventAttack } from './beatGrid.js';
import { sectionOf } from './stageTexture.js';
import type { Sound, StageMusic } from './stageSound.js';

const fraction = z.number().min(0).max(1);
const peaks = z
  .array(
    z.object({
      atMs: z.number(),
      power: fraction,
      presence: fraction,
    }),
  )
  .refine((points) => points.every((p, i) => p.atMs > (points[i - 1]?.atMs ?? -Infinity)));
const schema = z.object({
  version: z.literal('stem-windows-3'),
  originalMs: z
    .array(z.number())
    .min(1)
    .refine((values) => values.every((p, i) => p > (values[i - 1] ?? -Infinity)))
    .optional(),
  frontsMs: z
    .array(z.number())
    .refine((values) => values.every((p, i) => p > (values[i - 1] ?? -Infinity))),
  joints: z
    .array(
      z.object({
        atMs: z.number(),
        power: fraction,
      }),
    )
    .refine((values) => values.every((p, i) => p.atMs > (values[i - 1]?.atMs ?? -Infinity))),
  entries: z
    .array(
      z.object({
        atMs: z.number(),
        stem: z.enum(['drums', 'bass', 'other', 'vocals']),
      }),
    )
    .refine((values) => values.every((p, i) => p.atMs >= (values[i - 1]?.atMs ?? -Infinity))),
  songKey: z.string(),
  sha256: z.string(),
  rangeMs: z.object({
    startMs: z.number(),
    endMs: z.number(),
  }),
  audioToVideoOffsetMs: z.number(),
  parts: z.object({
    vocals: peaks,
    other: peaks,
    bass: peaks,
    drums: peaks,
  }),
});
const stems = {
  vocal: 'vocals',
  melody: 'other',
  bass: 'bass',
  drums: 'drums',
} as const;
type Part = keyof typeof stems;
const sections: Part[] = ['vocal', 'melody', 'bass', 'drums'];
type Point = z.infer<typeof peaks>[number];
const tolerance = JUDGMENT_WINDOWS.perfectMs;

export interface Anchor {
  readonly sound: Sound;
  readonly originalMs: readonly number[];
  readonly beatMs: number;
  readonly deltaMs: number;
  readonly earlyMs: number;
  readonly lateMs: number;
  readonly strength: number;
  readonly attack: number;
  readonly frontMs: number | null;
  readonly isEntry: boolean;
  readonly entrance: Part | null;
  readonly voice: number;
  readonly backing: number;
  readonly chord: number;
  readonly isHarmony: boolean;
  readonly isDuet: boolean;
  readonly part: Part | null;
  readonly parts: readonly EventAttack[];
}

interface Evidence {
  readonly part: Part;
  readonly offsetMs: number;
  readonly power: number;
  readonly pitch: number | null;
  readonly confidence: number;
  readonly isClear: boolean;
}

function peakReader(track: readonly Point[], offsetMs: number) {
  const times = track.map((p) => p.atMs + offsetMs);
  return (sound: Sound, part: Part, attacks: readonly EventAttack[], beatMs: number) => {
    const t = sound.timeMs;
    const first = countAtOrBefore(times, t);
    const spanMs = clamp(beatMs * 0.105, 30, 46);
    const same = attacks.filter((a) => sectionOf(a) === part);
    const preferred = same.toSorted(
      (a, b) => b.confidence - a.confidence || b.audibilityDb - a.audibilityDb,
    )[0];
    let match: Evidence | null = null;
    for (const i of [first - 1, first]) {
      const hit = track[i],
        at = times[i];
      if (!hit || at === undefined || getDistance(at, t) > spanMs || hit.presence < 0.018) continue;
      const displacementMs = at - t;
      const error = Math.min(...same.map((a) => getDistance(a.timeMs, at)));
      const isClear =
        !!preferred &&
        error <= tolerance &&
        preferred.confidence >= 0.4 &&
        preferred.audibilityDb >= -20;
      if (!isClear && (hit.power < 0.45 || (error > tolerance && getDistance(t, at) > 26)))
        continue;
      const strength = hit.power * (0.7 + 0.3 * Math.min(1, hit.presence / 0.22));
      const character = {
        drums: 1.18,
        bass: 0.82,
        melody: 0.94,
        vocal: 1.02,
      }[part];
      const isEntrance =
        part === 'vocal' &&
        same.some((a) => a.isEntrance || (a.corroboratedBy === 'vocalEnergy' && a.isAccent));
      const confidence =
        strength *
        character *
        (isClear ? 1 : 0.59) *
        (isEntrance ? 1.38 : 1) *
        (1 - 0.32 * (displacementMs / spanMs) ** 2);
      if (!match || match.confidence < confidence)
        match = {
          part,
          offsetMs: displacementMs,
          power: strength,
          confidence,
          isClear,
          pitch: preferred?.pitchMidi ?? null,
        };
    }
    return match;
  };
}

function consensus(data: z.infer<typeof schema>) {
  const fronts = data.frontsMs.map((t) => t + data.audioToVideoOffsetMs);
  const drums = data.parts.drums
    .filter((p) => p.presence >= 0.11 && p.power >= 0.43)
    .map((p) => p.atMs + data.audioToVideoOffsetMs);
  const times = data.joints.map((p) => p.atMs + data.audioToVideoOffsetMs);
  const entries = data.entries.map((p) => p.atMs + data.audioToVideoOffsetMs);
  return (t: number, beatMs: number, center: number, leader: Evidence | undefined) => {
    const at = countAtOrBefore(times, t);
    const spanMs = clamp(beatMs * 0.128, 38, 57);
    const joint = [at - 1, at]
      .flatMap((i) => {
        const p = data.joints[i],
          atMs = times[i];
        if (!p || atMs === undefined || getDistance(t, atMs) > spanMs) return [];
        const deltaMs = atMs - t;
        const weight =
          p.power -
          (0.29 * getDistance(deltaMs, center)) / spanMs -
          (0.24 * Math.abs(deltaMs)) / spanMs;
        return [
          {
            deltaMs,
            power: p.power,
            weight,
          },
        ];
      })
      .sort((a, b) => b.weight - a.weight)[0];
    const index = countAtOrBefore(entries, t - 64);
    let best = -Infinity;
    let low = -Infinity,
      high = Infinity;
    let entry: number | undefined;
    let entrance: Part | null = null;
    for (let i = index; i < entries.length; i++) {
      const stamp = entries[i];
      if (stamp === undefined || stamp > t + 64) break;
      const dt = stamp - t;
      const stem = data.entries[i]?.stem;
      const isPitched = stem !== 'drums';
      const grade =
        Number(!!leader && stems[leader.part] === stem) +
        Number(isPitched) * 0.38 -
        Math.abs(dt) / 60;
      if (Math.abs(dt) <= tolerance + 6) {
        low = Math.max(low, dt - 26);
        high = Math.min(high, dt + 26);
      }
      if (grade > best) {
        best = grade;
        entry = dt;
        entrance = Math.abs(dt) <= 28 ? (sections.find((p) => stems[p] === stem) ?? null) : null;
      }
    }
    let preferred = center;
    const strength = joint?.power ?? 0;
    if (joint) {
      const difference = getDistance(joint.deltaMs, center);
      let weight = 0.23;
      if (difference <= 19) weight = 0.78;
      else if (!leader?.isClear || strength >= 0.77) weight = 0.86;
      else if (strength + 0.09 >= leader.confidence) weight = 0.66;
      preferred = joint.deltaMs * weight + center * (1 - weight);
      if (getDistance(joint.deltaMs, 0) <= tolerance) {
        low = Math.max(low, joint.deltaMs - 31);
        high = Math.min(high, joint.deltaMs + 31);
      }
    }
    if (
      entry !== undefined &&
      Math.abs(entry) <= spanMs &&
      (!joint || getDistance(entry, joint.deltaMs) < 28)
    ) {
      preferred = entry * 0.68 + preferred * 0.32;
    }
    const right = countAtOrBefore(fronts, t);
    const frontMs =
      fronts
        .slice(Math.max(0, right - 1), right + 1)
        .map((v) => v - t)
        .sort((a, b) => Math.abs(a) - Math.abs(b))[0] ?? null;
    if (frontMs !== null && Math.abs(frontMs) <= 58) {
      const difference = getDistance(frontMs, preferred);
      if (difference <= 18) preferred = 0.58 * frontMs + 0.42 * preferred;
      else if (Math.abs(frontMs) <= 16) preferred = 0.84 * frontMs;
      else if (difference > 28 && Math.abs(frontMs) <= 45) preferred *= 0.32;
      if (Math.abs(frontMs) <= 45) {
        low = clamp(frontMs * 1.52, Math.min(0, low), 0);
        high = clamp(frontMs * 1.52, 0, Math.max(0, high));
      }
    }
    const beats = beatMs * 3;
    const isSparse = countAtOrBefore(drums, t + beats) - countAtOrBefore(drums, t - beats) < 2;
    const isSoft = isSparse && !entrance && leader?.part !== 'drums';
    if (isSoft) {
      const gap = Math.abs(frontMs ?? Infinity);
      let cap = 18;
      if (!leader?.isClear || gap > 25 || getDistance(center, preferred) > 12) cap = 6;
      if (gap > 30 && (!leader?.isClear || leader.power < 0.7)) cap = 2;
      low = Math.max(-cap, low);
      high = Math.min(cap, high);
    }
    return {
      originalMs: data.originalMs ?? [],
      frontMs,
      targetMs: clamp(preferred, Math.min(0, low), Math.max(0, high)),
      minimumMs: isSoft || entry !== undefined ? Math.min(0, Math.ceil(low)) : -Infinity,
      maximumMs: isSoft || entry !== undefined ? Math.max(0, Math.floor(high)) : Infinity,
      attack: strength,
      isEntry: entry !== undefined,
      entrance,
    };
  };
}

function combine(
  sound: Sound,
  attacks: EventAttack[],
  beatMs: number,
  hits: Evidence[],
  estimate: ReturnType<typeof consensus>,
): Anchor {
  const primary = hits[0];
  const cluster = hits.filter(
    (x) => primary && getDistance(x.offsetMs, primary.offsetMs) <= clamp(beatMs * 0.047, 13, 23),
  );
  const backing = Math.max(
    0,
    ...cluster.filter((x) => x.part !== 'vocal' && x.isClear).map((x) => x.power),
  );
  const voice = cluster.find((x) => x.part === 'vocal' && x.isClear)?.power ?? 0;
  const clear = cluster.filter((x) => x.isClear && x.power >= 0.32);
  const isDuet = voice >= 0.38 && backing >= 0.38;
  const isHarmonic = clear.some(
    (x, i) =>
      x.pitch !== null &&
      clear.slice(i + 1).some((y) => {
        if (y.pitch === null || x.pitch === null || getDistance(x.offsetMs, y.offsetMs) > 18)
          return false;
        const interval = getDistance(x.pitch, y.pitch) % 12;
        return isInRange(interval, 1.5, 10.5);
      }),
  );
  const melody = clear.find((x) => x.part === 'melody');
  const isHarmony =
    isHarmonic || !!(melody && (sound.hasHarmony || (sound.tones && voice >= 0.38)));
  const strength = Math.min(1, (primary?.confidence ?? 0) + 0.25 * (cluster[1]?.confidence ?? 0));
  const weight = cluster.reduce((sum, q) => sum + q.confidence ** 2, 0);
  const center = weight
    ? cluster.reduce((sum, q) => sum + q.confidence ** 2 * q.offsetMs, 0) / weight
    : 0;
  const { targetMs, attack, isEntry, entrance, frontMs, minimumMs, maximumMs, originalMs } =
    estimate(sound.timeMs, beatMs, center, primary);
  const range = clamp(beatMs * 0.093, 24, 34);
  const earlyMs = Math.ceil(
    Math.max(minimumMs, -range, ...attacks.map((a) => a.timeMs - sound.timeMs - tolerance)),
  );
  const lateMs = Math.floor(
    Math.min(maximumMs, range, ...attacks.map((a) => a.timeMs - sound.timeMs + tolerance)),
  );
  const isUsable =
    !!attacks.length && (attack >= 0.2 || isEntry || (strength >= 0.32 && !!primary?.isClear));
  const deltaMs = isUsable
    ? clamp(
        Math.round(targetMs * clamp(0.74 + Math.max(strength, attack) * 0.34, 0.74, 1)),
        earlyMs,
        lateMs,
      )
    : 0;
  const chord =
    0.9 * Number(isHarmony) +
    0.7 * Number(isDuet) +
    0.38 * Math.min(3, clear.length) +
    0.72 * Math.min(voice, backing) +
    0.36 * strength +
    0.22 * (clear[1]?.power ?? 0);
  return {
    sound,
    originalMs,
    beatMs,
    deltaMs,
    earlyMs,
    lateMs,
    strength,
    attack,
    frontMs,
    isEntry,
    entrance,
    voice,
    backing,
    chord,
    isHarmony,
    isDuet,
    part: primary?.part ?? null,
    parts: attacks,
  };
}

export function readStemWindows(
  raw: unknown,
  band: StageMusic,
  identity: {
    songKey: string;
    sha256: string;
    audioToVideoOffsetMs: number;
    rangeMs: { readonly startMs: number; readonly endMs: number };
  },
) {
  const data = schema.parse(raw);
  if (
    data.songKey !== identity.songKey ||
    data.sha256 !== identity.sha256 ||
    data.audioToVideoOffsetMs !== identity.audioToVideoOffsetMs ||
    data.rangeMs.startMs !== identity.rangeMs.startMs ||
    data.rangeMs.endMs !== identity.rangeMs.endMs
  )
    throw new Error('Stem windows do not match ' + identity.songKey);
  const readers = sections.map((part) => ({
    part,
    read: peakReader(data.parts[stems[part]], data.audioToVideoOffsetMs),
  }));
  const anchors = new Map<number, Anchor>();
  const estimate = consensus(data);
  for (const scene of band.scenes)
    for (const sound of scene.sounds) {
      const t = sound.timeMs;
      const beatMs = clamp(sound.event.beatIntervalMs ?? 480, 250, 1000);
      const attacks = sound.attacks.filter(
        (a) =>
          a.voice !== 'mix' &&
          isEligibleAttack(a) &&
          a.confidence >= 0.32 &&
          a.audibilityDb >= -24 &&
          getDistance(a.timeMs, t) <= tolerance,
      );
      const hits = readers
        .flatMap(({ part, read }) => {
          const hit = read(sound, part, attacks, beatMs);
          return hit ? [hit] : [];
        })
        .sort((a, b) => b.confidence - a.confidence);
      anchors.set(t, combine(sound, attacks, beatMs, hits, estimate));
    }
  return anchors;
}

export function nearestOriginal(times: readonly number[], t: number) {
  const i = countAtOrBefore(times, t);
  const before = (times[i - 1] ?? -Infinity) - t;
  const after = (times[i] ?? Infinity) - t;
  return Math.abs(before) <= after ? before : after;
}
