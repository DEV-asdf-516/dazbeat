import { shapeDynamics, featureWeight } from './stageDynamics.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import { findHand } from './laneAssignment.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getProgress, isInRange } from '../../../src/range.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import type { Chart, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { EventAttack } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { scoreAccents, playVoicings, addTutti, carveAccents } from './stageAccents.js';
import { isLow, isMelodic, onBeat, type Scene, type Sound, type StageMusic } from './stageSound.js';
import type { StageHit } from './stageTypes.js';
import { canExpand, hasRoom, PERFORMANCE_LIMITS, type Upper } from './stageWindow.js';

export interface Stroke {
  readonly timeMs: number;
  readonly beat: number;
  readonly scene: Scene;
  readonly sound: Sound;
  readonly layers: readonly EventAttack[];
  readonly lead: EventAttack;
  readonly emphasis: number;
  readonly notes: readonly Note[];
  readonly original: number;
  readonly isLocked: boolean;
  readonly isDownbeat: boolean;
  width: number;
  run: number;
  position: number;
  exchange: number;
  readonly isAnswer: boolean;
  readonly register: number | null;
}

function layered(sound: Sound, k: LaneCount, voice: EventAttack | undefined) {
  const weight = (a: EventAttack): number =>
    a.confidence +
    getProgress(a.audibilityDb, -24, -4) +
    Number(a.isAccent) * 0.28 +
    Number(voice === a) * 0.35 +
    Number(
      (k === 4 && (a.voice === 'kick' || a.voice === 'snare')) ||
        (k === 5 && isLow(a)) ||
        (k === 6 && isMelodic(a)),
    ) *
      0.34;
  const byVoice = new Map<string, EventAttack>();
  for (const a of sound.attacks) {
    if (
      a.voice === 'mix' ||
      a.confidence < 0.32 ||
      a.audibilityDb < -24 ||
      getDistance(a.timeMs, sound.timeMs) > JUDGMENT_WINDOWS.perfectMs
    )
      continue;
    const other = byVoice.get(a.voice);
    if (!other || weight(a) > weight(other)) byVoice.set(a.voice, a);
  }
  return Array.from(byVoice.values()).toSorted((a, b) => weight(b) - weight(a));
}

function instrumentWeight(layers: readonly EventAttack[], k: LaneCount): number {
  const hasBass = layers.some((a) => a.voice === 'bass');
  const hasDrum = layers.some(
    (a) => a.voice === 'snare' || a.voice === 'tom' || a.voice === 'kick',
  );
  const hasLine = layers.some((a) => isMelodic(a) && a.pitchMidi !== null);
  switch (k) {
    case 4:
      return hasDrum ? 0.23 : -0.12;
    case 5:
      if (hasBass) return 0.48;
      return hasDrum ? 0 : -0.14;
    case 6:
      return hasLine ? 0.4 : -0.16;
  }
}

function makeStroke(
  sound: Sound,
  scene: Scene,
  k: LaneCount,
  hit: StageHit | undefined,
  notes: Note[],
  isLocked: boolean,
  middle: number,
): Stroke {
  const { timeMs, event, power } = sound;
  const layers = layered(sound, k, hit?.attack);
  const lead = layers[0] ?? hit?.attack ?? requireDefined(sound.attacks[0], 'Missing sound');
  const melody = layers.find((a) => isMelodic(a) && a.pitchMidi !== null);
  const pitch = melody?.pitchMidi ?? null;
  const isDownbeat = event.position.kind === 'grid' && event.position.division === 'downbeat';
  const intensity = event.intensity ?? scene.energy;
  const strength =
    0.77 * Math.min(1.7, power) +
    0.26 * sound.alignment +
    0.35 * Number(event.isAccent) +
    0.35 * Number(isDownbeat) +
    0.18 * Number(onBeat(event)) +
    0.48 * intensity +
    0.23 * scene.energy;
  return {
    timeMs,
    beat: event.beatIntervalMs ?? 480,
    sound,
    scene,
    notes,
    layers,
    lead,
    isLocked,
    isDownbeat,
    register: pitch === null ? null : pitch - middle,
    original: notes.reduce((mask, n) => mask | (1 << n.lane), 0),
    width: Math.max(1, notes.length),
    run: 1,
    position: 0,
    exchange: -1,
    isAnswer: false,
    emphasis:
      strength +
      instrumentWeight(layers, k) +
      0.17 * Math.min(4, layers.length) +
      0.27 * Number(layers.some((a) => a.voice === 'snare' || a.voice === 'kick')),
  };
}

function fillLines(strokes: Stroke[], d: Upper, limits: DifficultyLimits): Stroke[] {
  const played = strokes.filter((s) => s.notes.length > 0);
  const times = played.flatMap((s) => s.notes.map((n) => n.timeMs));
  const offers: { note: Stroke; priority: number }[] = [];
  let cursor = 0;
  const minimum = PERFORMANCE_LIMITS[d].minimumMs;
  for (const [index, note] of strokes.entries()) {
    if (note.notes.length || note.isLocked || !note.layers.length) continue;
    const { timeMs, beat, sound, scene } = note;
    while (cursor < played.length && (played[cursor]?.timeMs ?? Infinity) < timeMs) cursor++;
    const prev = played[cursor - 1],
      next = played[cursor];
    const a = timeMs - (prev?.timeMs ?? -Infinity);
    const b = (next?.timeMs ?? Infinity) - timeMs;
    const near = Math.min(a, b);
    if (near < minimum) continue;
    const isAligned = sound.event.position.kind === 'grid' && sound.event.position.denominator <= 4;
    const isLink = getDistance(a, b) <= Math.max(20, near * 0.18) && near <= 0.57 * beat;
    const isReturn = sound.recurrence > 1 && !!sound.hook;
    const hasPulse = note.layers.some(
      (x) => isMelodic(x) || isLow(x) || x.voice === 'snare' || x.voice === 'tom',
    );
    const isMain =
      hasPulse && (sound.event.isAccent || sound.alignment >= 0.68 || sound.power >= 1.1);
    const isDense = near < limits.minGapMs;
    const energy = (scene.energy + (sound.event.intensity ?? scene.energy)) / 2;
    if (isDense && (!(isAligned || isLink) || !hasPulse || energy < 0.46 || sound.power < 0.47))
      continue;
    if (!hasPulse && (!isLink || sound.power < 0.7)) continue;
    if (!isAligned && !isLink && !isMain) continue;
    if (sound.power < (isLink ? 0.31 : 0.45) && !(isMain && sound.event.isAccent)) continue;
    const isSolo =
      note.layers.length === 1 &&
      (isMelodic(note.lead) || note.lead.voice === 'bass') &&
      note.lead.confidence >= 0.5 &&
      note.lead.audibilityDb >= -12 &&
      sound.power >= 0.7;
    const isEcho =
      note.layers.length === 1 &&
      isMelodic(note.lead) &&
      note.lead.pitchMidi !== null &&
      note.lead.confidence >= 0.45 &&
      note.lead.audibilityDb >= -15 &&
      sound.power >= 1.45 &&
      sound.alignment >= 0.65 &&
      [strokes[index - 1], strokes[index + 1]].some(
        (r) =>
          r &&
          r.sound.power >= 1.45 &&
          r.lead.voice === note.lead.voice &&
          r.lead.pitchMidi === note.lead.pitchMidi &&
          isInRange(getDistance(r.timeMs, timeMs), 200, beat * 0.55),
      );
    const priority =
      note.emphasis +
      Number(isEcho) * 1.4 +
      Number(isLink) * 0.92 +
      Number(isAligned) * 0.34 +
      Number(isMain) * 0.34 +
      Number(isReturn) * 0.33 +
      Number(isSolo) * 0.53;
    const isDetail = d === 'expert' && energy > 0.62 && hasPulse && sound.alignment > 0.35;
    if (
      priority + (sound.touch ? (featureWeight(scene, sound) - 1.8) * 0.32 : 0) <
      (d === 'hard' ? 3.0 : 2.1) - (energy - 0.5) * 1.4 - Number(isDetail) * 0.28
    )
      continue;
    offers.push({
      note,
      priority,
    });
  }
  const accepted = new Set<Stroke>();
  for (const { note } of offers.toSorted((a, b) => b.priority - a.priority)) {
    const t = note.timeMs;
    if (times.some((x) => getDistance(t, x) < minimum) || !canExpand(times, t, d)) continue;
    accepted.add(note);
    times.push(t);
  }
  return strokes.filter((s) => s.notes.length > 0 || accepted.has(s));
}

function answerHeldLine(pool: Stroke[], chart: Chart, d: Upper): void {
  const held = chart.notes.filter((n) => n.type === 'hold');
  const times = chart.notes.map((n) => n.timeMs);
  const used = [...chart.notes];
  const hands = getLanes(chart.laneCount).map((k) => findHand(chart.laneCount, k));
  const byTime = new Map(pool.map((s) => [s.timeMs, s]));
  for (const [i, s] of pool.entries()) {
    const t = s.timeMs;
    if (!s.isLocked || s.notes.length > 1 || s.notes.some((n) => n.type === 'hold')) continue;
    const active = held.filter((n) => n.timeMs < t && t < n.endTimeMs);
    const lead = active[0];
    if (!lead || active.length !== 1 || hands[lead.lane] === 'center' || lead.endTimeMs - t < 100)
      continue;
    const other = hands[lead.lane] === 'left' ? 'right' : 'left';
    const onset = byTime.get(lead.timeMs);
    if (!onset) continue;
    const length = lead.endTimeMs - lead.timeMs;
    const voices = onset.layers
      .filter((a) => a.sustainMs >= length - JUDGMENT_WINDOWS.perfectMs)
      .map((a) => a.voice);
    const reply = s.layers.find((a) => !voices.includes(a.voice) && a.voice !== 'hat');
    if (!reply || !canExpand(times, t, d)) continue;
    const isDouble = s.notes.length !== 0;
    if (
      isDouble &&
      ((s.layers.length < 2 &&
        !(s.sound.hasHarmony && s.layers.some((a) => a.voice === 'melody'))) ||
        s.emphasis < (d === 'hard' ? 3.0 : 2.65))
    )
      continue;
    if (!isDouble && (s.sound.power < 0.45 || s.emphasis < (d === 'hard' ? 2.26 : 1.95))) continue;
    const near = used.filter((n) => getDistance(n.timeMs, t) < 1000);
    if (near.some((n) => n.timeMs !== t && getDistance(n.timeMs, t) < (d === 'hard' ? 170 : 138)))
      continue;
    if (
      near.some(
        (n) => n.type === 'hold' && n !== lead && n.timeMs <= t + 200 && n.endTimeMs + 200 > t,
      )
    )
      continue;
    const supporting = near.filter((n) => hands[n.lane] === other).map((n) => n.timeMs);
    if (!hasRoom(supporting, t, PERFORMANCE_LIMITS[d].perHand, 1000)) continue;
    const available = getLanes(chart.laneCount).filter(
      (k) =>
        hands[k] === other &&
        !used.some(
          (n) =>
            n.lane === k &&
            n.timeMs < t + 245 &&
            (n.type === 'hold' ? n.endTimeMs : n.timeMs) > t - 260,
        ),
    );
    const lane = isLow(reply) ? available[0] : available.at(-1);
    if (lane === undefined) continue;
    const note: Note = {
      type: 'tap',
      lane,
      timeMs: t,
    };
    const notes = [...s.notes, note].toSorted((a, b) => a.lane - b.lane);
    times.push(t);
    used.push(note);
    pool[i] = {
      ...s,
      notes,
      original: s.original | (1 << lane),
      width: notes.length,
      isAnswer: true,
    };
  }
}

export function scoreParts(
  chart: Chart,
  hits: readonly StageHit[],
  music: StageMusic,
  limits: DifficultyLimits,
  d: Upper,
): Stroke[] {
  const byTime = new Map<number, Note[]>();
  chart.notes.forEach((n) => byTime.set(n.timeMs, [...(byTime.get(n.timeMs) ?? []), n]));
  const chosen = new Map(hits.map((h) => [h.timeMs, h]));
  const held = chart.notes.filter((n) => n.type === 'hold');
  const pitches = hits
    .flatMap((h) =>
      h.event.attacks
        .filter(isMelodic)
        .map((a) => a.pitchMidi)
        .filter((p) => p !== null),
    )
    .sort((a, b) => a - b);
  const middle = pitches[Math.floor(pitches.length / 2)] ?? 0;
  const pool = music.scenes
    .flatMap((scene) =>
      scene.sounds.map((s) => {
        const t = s.timeMs;
        const isLocked = held.some(
          (n) => n.timeMs - PERFORMANCE_LIMITS[d].minKeyMs <= t && t < n.endTimeMs + 260,
        );
        return makeStroke(
          s,
          scene,
          chart.laneCount,
          chosen.get(t),
          byTime.get(t) ?? [],
          isLocked,
          middle,
        );
      }),
    )
    .toSorted((a, b) => a.timeMs - b.timeMs);
  answerHeldLine(pool, chart, d);
  const rows = fillLines(pool, d, limits);
  scoreAccents(rows, d);
  playVoicings(rows, chart.laneCount, d);
  addTutti(rows, d);
  carveAccents(rows, d);
  shapeDynamics(rows, d, chart.laneCount);
  return rows;
}
