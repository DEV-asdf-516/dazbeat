import { z } from 'zod';
import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance, getProgress } from '../../../src/range.js';
import type { EventAttack } from './beatGrid.js';
import type { StageMusic, Sound } from './stageSound.js';

const bandLevel = z.number().min(0).max(1);
const frame = z.tuple([
  bandLevel,
  bandLevel,
  bandLevel,
  bandLevel,
  bandLevel,
  z.number().min(-1).max(1),
]);
const direction = z.object({
  fromMs: z.number().int(),
  part: z.enum(['vocal', 'melody', 'bass', 'drums']),
  shape: z.enum(['legato', 'contour', 'pulse', 'response', 'swell', 'swing']),
});
type Direction = z.infer<typeof direction>;
const rests = z
  .array(z.tuple([z.number().int(), z.number().int()]))
  .refine((spans) =>
    spans.every(([start, end], i) => start < end && start >= (spans[i - 1]?.[1] ?? -Infinity)),
  );
const texture = z.object({
  rests: z
    .object({
      vocal: rests,
      melody: rests,
      bass: rests,
    })
    .optional(),
  startMs: z.number(),
  hopMs: z.number().positive(),
  frames: z.array(frame).min(1),
  directions: z
    .array(direction)
    .refine((list) => list.every((x, i) => x.fromMs > (list[i - 1]?.fromMs ?? -Infinity)))
    .optional(),
});
const input = z.object({ stageExpression: z.object({ texture: texture.optional() }).optional() });
export type Texture = z.infer<typeof texture>;
type Frame = z.infer<typeof frame>;
type Part = 'vocal' | 'melody' | 'bass' | 'drums';
const sections: Part[] = ['vocal', 'melody', 'bass', 'drums'];

export interface Touch {
  readonly part: Part;
  readonly shape: Direction['shape'];
  readonly isDirected: boolean;
  readonly line: 'voice' | 'accompaniment' | null;
  readonly linePitch: number | null;
  readonly layer: Part;
  readonly point: number;
  readonly level: number;
  readonly rise: number;
  readonly isEntrance: boolean;
  readonly interval: number | null;
  readonly isPeak: boolean;
  readonly isBacking: boolean;
  readonly singing: number;
  readonly drums: number;
  readonly bass: number;
  readonly melody: number;
  readonly front: number;
  readonly spread: number;
  readonly register: number | null;
  readonly isBoundary: boolean;
}

export function readTexture(raw: unknown) {
  return input.parse(raw).stageExpression?.texture;
}

export function beforeRest(data: Texture | undefined, offsetMs: number) {
  return (part: string, onset: number, end: number) => {
    if (!data?.rests || (part !== 'vocal' && part !== 'melody' && part !== 'bass')) return end;
    for (const [a, b] of data.rests[part]) {
      if (b + offsetMs <= onset + 40) continue;
      return clamp(a + offsetMs, onset, end);
    }
    return end;
  };
}

export function sectionOf(a: EventAttack): Part {
  if (a.voice === 'vocal' || a.voice === 'melody' || a.voice === 'bass') return a.voice;
  return 'drums';
}

function readPitches(rows: readonly Sound[]) {
  const pitches = new Map<Part, number[]>();
  for (const s of rows) {
    for (const a of s.attacks) {
      if (a.pitchMidi === null || a.confidence < 0.4 || a.audibilityDb < -20) continue;
      const part = sectionOf(a);
      const notes = pitches.get(part) ?? [];
      notes.push(a.pitchMidi);
      pitches.set(part, notes);
    }
  }
  pitches.forEach((p) => p.sort((a, b) => a - b));
  return (event: EventAttack) => {
    const set = pitches.get(sectionOf(event));
    if (!set || event.pitchMidi === null) return null;
    const first = set[Math.floor(0.08 * set.length)] ?? 0;
    const last = set[Math.floor(0.92 * set.length)] ?? first;
    return first === last ? 0.5 : getProgress(event.pitchMidi, first, last);
  };
}

function mixFrame(data: Texture, ms: number, lo: number, hi: number): Frame {
  const s = Math.max(0, Math.round((ms + lo - data.startMs) / data.hopMs));
  const e = Math.min(data.frames.length, Math.round((ms + hi - data.startMs) / data.hopMs) + 1);
  const result: Frame = [0, 0, 0, 0, 0, 0];
  if (s >= e) return result;
  for (let i = s; i < e; i++) {
    const row = requireDefined(data.frames[i], 'Missing band frame');
    row.forEach((v, j) => (result[j] = (result[j] ?? 0) + v / (e - s)));
  }
  return result;
}

function playStyle(
  s: Sound,
  surrounding: readonly Sound[],
  data: Texture,
  offsetMs: number,
  register: ReturnType<typeof readPitches>,
  isBoundary: boolean,
): Touch {
  const now = s.timeMs - offsetMs;
  const beat = clamp(s.event.beatIntervalMs ?? 480, 300, 720);
  const [singing, melody, bass, drums, level, rise] = mixFrame(data, now, 0, 100);
  const before = mixFrame(data, now, -beat * 2, -beat * 0.48);
  const phrase = mixFrame(data, now, -beat * 1.6, beat * 1.7);
  const notes = [singing, melody, bass, drums];
  const sound = s.attacks.filter(
    (a) =>
      a.voice !== 'mix' &&
      a.confidence >= 0.32 &&
      a.audibilityDb >= -24 &&
      getDistance(a.timeMs, s.timeMs) <= 40,
  );
  const voice = (part: Part) => sound.find((a) => sectionOf(a) === part);
  const cue = data.directions?.findLast((x) => x.fromMs <= s.timeMs);
  const isDirected = cue !== undefined && (phrase[sections.indexOf(cue.part)] ?? 0) > 0.185;
  const strength = (p: Part) => {
    const i = sections.indexOf(p);
    const a = voice(p);
    const lift = (notes[i] ?? 0) - (before[i] ?? 0);
    return (
      0.85 * (phrase[i] ?? 0) +
      0.45 * (notes[i] ?? 0) +
      0.52 * Math.max(0, lift) +
      Number(!!a) * 0.08 +
      Number(p === 'vocal') * 0.075 +
      Number(isDirected && cue.part === p) * 0.75
    );
  };
  const part = sections.reduce((a, b) => (strength(b) > strength(a) ? b : a));
  const index = sections.indexOf(part);
  const score = (a: EventAttack) => {
    const name = sectionOf(a);
    return (
      strength(name) +
      a.confidence * 0.45 +
      Number(a.isAccent) * 0.2 +
      Number(a.corroboratedBy === 'vocalEnergy' && a.isAccent) * 0.85 +
      getProgress(a.audibilityDb, -24, -4) * 0.34
    );
  };
  const main = sound.toSorted((a, b) => score(b) - score(a))[0];
  const layer = main ? sectionOf(main) : part;
  const mainPitch = [voice(part), voice('vocal'), voice('melody'), voice('bass')].find(
    (a) => a && a.pitchMidi !== null,
  );
  const pitch = mainPitch ? register(mainPitch) : null;
  const pitches = sound.flatMap((a) =>
    a.pitchMidi !== null && a.audibilityDb >= -18 && a.confidence >= 0.4 ? [a.pitchMidi] : [],
  );
  const interval = pitches.length > 1 ? Math.max(...pitches) - Math.min(...pitches) : null;
  const isEntrance =
    !!voice(part) &&
    ((notes[index] ?? 0) - (before[index] ?? 0) > 0.27 ||
      sound.some((a) => a.corroboratedBy === 'vocalEnergy' && a.isAccent));
  const isPeak = surrounding.every(
    (q) => q.power <= s.power || getDistance(q.timeMs, s.timeMs) > 0.92 * beat,
  );
  const isBacking =
    (part === 'vocal' && layer !== 'vocal') ||
    (singing > 0.6 && !!voice('melody') && !voice('vocal'));
  const front = notes[sections.indexOf(layer)] ?? 0;
  let point = pitch ?? 0.5;
  if (layer === 'drums') point = sound.some((a) => a.voice === 'kick') ? 0.12 : 0.88;
  else if (layer === 'bass') point = 0.13;
  else if (pitch === null) point = layer === 'vocal' ? 0.72 : 0.34;
  let shape: Direction['shape'] = 'contour';
  if (isDirected) shape = cue.shape;
  else if (level > 0.75 && Math.min(bass, drums) > 0.33 && melody + singing > 0.65) shape = 'swell';
  else if (part === 'bass' || part === 'drums') shape = 'pulse';
  else if (
    sound.some((a) => a.sustainMs >= beat * 1.3 && a.pitchMidi !== null && sectionOf(a) === part)
  )
    shape = 'legato';
  else if (
    s.event.position.kind === 'grid' &&
    ['third', 'sixth'].includes(s.event.position.division)
  )
    shape = 'swing';
  else if (singing > 0.39 && melody > 0.5) shape = 'response';
  if (shape === 'response') {
    if (layer === 'vocal') point = 0.53 + point * 0.47;
    else if (layer === 'melody') point *= 0.49;
  }
  const spread = getProgress(
    (interval !== null ? getProgress(interval, 2, 17) : 0.32) * 0.53 +
      0.33 * getProgress(level, 0.38, 0.88) +
      0.24 * getProgress(rise, -0.1, 0.34) +
      0.19 * Number(isPeak) +
      0.14 * Number(bass > 0.53 && drums > 0.5) -
      0.16 * Number(isBacking),
    0,
    1,
  );
  const clearPitch = (name: Part) =>
    sound.find(
      (a) =>
        sectionOf(a) === name &&
        a.pitchMidi !== null &&
        a.audibilityDb >= -18 &&
        a.confidence >= 0.46,
    )?.pitchMidi ?? null;
  const vocal = clearPitch('vocal');
  const melodyPitch = clearPitch('melody');
  let line: Touch['line'] = null;
  if (vocal !== null && melodyPitch === null) line = 'voice';
  if (melodyPitch !== null && vocal === null) line = 'accompaniment';
  return {
    part,
    shape,
    line,
    linePitch: line ? (vocal ?? melodyPitch) : null,
    isDirected,
    layer,
    point,
    level,
    rise,
    isEntrance,
    interval,
    isPeak,
    isBacking,
    singing,
    drums,
    bass,
    melody,
    front,
    spread,
    register: pitch,
    isBoundary,
  };
}

export function hearTexture(
  music: StageMusic,
  data: Texture | undefined,
  offsetMs: number,
): StageMusic {
  if (!data) return music;
  const register = readPitches(music.scenes.flatMap((s) => s.sounds));
  return {
    ...music,
    scenes: music.scenes.map((scene) => {
      const sounds = scene.sounds.map((s, i) => {
        const before = scene.sounds[i - 1],
          after = scene.sounds[i + 1];
        const beat = s.event.beatIntervalMs ?? 480;
        const isBoundary =
          !before ||
          !after ||
          s.timeMs - before.timeMs > beat * 1.28 ||
          after.timeMs - s.timeMs > beat * 1.28;
        return {
          ...s,
          touch: playStyle(s, scene.sounds, data, offsetMs, register, isBoundary),
        };
      });
      return {
        ...scene,
        sounds,
      };
    }),
  };
}

export function isSameAttack(
  a: readonly EventAttack[],
  b: readonly EventAttack[],
  t: number,
  u: number,
) {
  const strength = (x: EventAttack, timeMs: number) =>
    x.confidence >= 0.48 && x.audibilityDb >= -16 && getDistance(x.timeMs, timeMs) <= 40;
  for (const part of ['vocal', 'melody', 'bass', 'kick', 'snare']) {
    const left = a.find((x) => x.voice === part && strength(x, t));
    const right = b.find((x) => x.voice === part && strength(x, u));
    if (!left || !right) continue;
    if (part === 'snare' || part === 'kick')
      return left.confidence >= 0.61 && right.confidence >= 0.61;
    if (left.pitchMidi === null || right.pitchMidi === null) continue;
    if (getDistance(left.pitchMidi, right.pitchMidi) > 0.49) return false;
    return (
      left.timeMs + left.sustainMs < u + 40 &&
      (left.isAccent || right.isAccent || left.confidence + right.confidence >= 1.08)
    );
  }
  return false;
}

export function isExchange(a: Touch | undefined, b: Touch | undefined, gap: number) {
  return (
    !!a?.line &&
    !!b?.line &&
    a.line !== b.line &&
    gap <= 980 &&
    (a.shape === 'response' || b.shape === 'response' || Math.min(a.drums, b.drums) < 0.48)
  );
}

export function replyDirection(
  first: Touch | undefined,
  middle: Touch | undefined,
  last: Touch | undefined,
  spanMs: number,
) {
  if (
    !first?.line ||
    !middle?.line ||
    first.line === middle.line ||
    last?.line !== first.line ||
    spanMs > 1550
  )
    return null;
  if (
    first.linePitch === null ||
    last.linePitch === null ||
    getDistance(first.linePitch, last.linePitch) > 12
  )
    return null;
  return Math.sign(last.linePitch - first.linePitch);
}

export function replyScore(
  direction: number,
  from: number,
  between: number,
  to: number,
  count: number,
) {
  const center = (count - 1) / 2;
  const isSeparated =
    (from - center) * (between - center) < 0 && (to - center) * (between - center) < 0;
  let value = isSeparated ? 7.6 : 0;
  if (direction === 0) return value + (from === to ? 14 : -4);
  if (Math.sign(to - from) === direction) value += 12.5;
  else value -= from === to ? 5 : 8.5;
  return value;
}

export function handoff(a: Touch | undefined, b: Touch | undefined, gapMs: number) {
  if (
    !a?.line ||
    !b?.line ||
    a.line === b.line ||
    a.linePitch === null ||
    b.linePitch === null ||
    gapMs > 900
  )
    return null;
  const steps = b.linePitch - a.linePitch;
  if (
    getDistance(steps, 0) > 4 ||
    (b.isEntrance && b.rise > 0.19) ||
    Math.min(a.drums, b.drums) > 0.56
  )
    return null;
  return Math.sign(steps);
}

export function handoffScore(step: number, from: number, to: number, k: number) {
  const distance = getDistance(to, from);
  const center = (k - 1) / 2;
  const side = (to - center) * (from - center);
  let value = distance === 1 ? 10 : -2.6 * distance;
  if (side >= 0 && distance === 1) value += 5;
  if (step && Math.sign(to - from) === step) value += 6;
  return value;
}
