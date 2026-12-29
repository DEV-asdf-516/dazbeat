import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getProgress, lerp } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { LaneCount } from '../../../src/rhythm/types.js';
import { isEligibleAttack } from './beatGrid.js';
import { PITCHED_LAYERS } from './chartPolicy.js';
import type { SoundLayer } from './chartFeatures.js';
import { mirrorLane } from './laneAssignment.js';
import type { StageHit, StageTheme } from './stageTypes.js';

// The low part of one arrangement can sit above the lead of another.
// Use each voice's local register, with a separate home for repeating tones.
export function readRegister(hits: readonly StageHit[]) {
  const voices = new Map<SoundLayer, number[]>();
  for (const { attack } of hits) {
    if (attack.pitchMidi === null) continue;
    const series = voices.get(attack.voice) ?? [];
    series.push(attack.pitchMidi);
    voices.set(attack.voice, series);
  }
  voices.forEach((series) => series.sort((a, b) => a - b));
  return ({ attack }: StageHit): number | null => {
    const series = voices.get(attack.voice);
    if (!series || attack.pitchMidi === null) return null;
    const bottom = series[Math.floor(series.length * 0.08)] ?? attack.pitchMidi;
    const top = series[Math.floor(series.length * 0.92)] ?? attack.pitchMidi;
    if (top === bottom) return 0.5;
    return getProgress(attack.pitchMidi, bottom, top);
  };
}

const emphasis: Record<StageTheme, number> = {
  pulse: 2.2,
  lyric: 1.2,
  bass: 2.8,
  spark: 2.4,
  flow: 1.4,
  swing: 1.95,
};

// Select the landing from the voice, the position in the bar and its
// distance to the next attack. The remaining steps describe a single gesture.
function origin(first: StageHit, last: StageHit, register: number | null, lanes: LaneCount) {
  const { attack, event, theme } = first;
  const isBass = attack.voice === 'kick' || attack.voice === 'bass';
  const notes = attack.pitchMidi;
  let isReverse = attack.voice === 'snare' || attack.voice === 'hat' || attack.voice === 'cymbal';
  if (notes !== null && last.attack.pitchMidi !== null && last.attack.pitchMidi !== notes)
    isReverse = last.attack.pitchMidi < notes;
  else if (register !== null) isReverse = register > 0.5;
  else if (!isBass && theme === 'swing') isReverse = !isReverse;
  const half = Math.floor(lanes / 2);
  const width = (last.timeMs - first.timeMs) / Math.max(1, first.groupLength - 1);
  const isCompact = width < (event.beatIntervalMs ?? 500) * 0.64;
  let finger = Number(isCompact || theme === 'lyric' || theme === 'flow');
  if (lanes === 6 && isCompact && first.energy < 0.55) finger = 2;
  if (theme === 'bass' && isBass) finger = 0;
  if (lanes === 5 && first.shape === 'pedal' && isBass) finger = half;
  return {
    isReverse,
    finger,
  };
}

function figure(hit: StageHit, lanes: LaneCount, finger: number): number {
  const { step, groupLength } = hit;
  const edge = lanes - 1;
  const half = Math.floor(lanes / 2);
  const round = Math.floor(step / 2);
  const isOdd = step % 2 === 1;
  switch (hit.shape) {
    case 'stair': {
      const stride = step % (2 * edge);
      return edge - getDistance(edge, stride);
    }
    case 'orbit': {
      const radius = round % half;
      const ring = hit.energy > 0.57 ? half - 1 - radius : radius;
      if (lanes === 5 && step === groupLength - 1 && step >= 2) return half;
      return isOdd ? edge - ring : ring;
    }
    case 'pedal':
      return isOdd ? edge - ((round + finger) % half) : finger;
    case 'reply': {
      const width = Math.max(1, Math.ceil(groupLength / 2));
      const index = (finger + (step % width)) % half;
      return step < width ? index : edge - index;
    }
    case 'cascade':
      return (step + finger) % lanes;
    case 'trill': {
      const anchor = (finger + Math.floor(step / 4)) % half;
      return isOdd ? edge - (finger % half) : anchor;
    }
    case 'lift':
      return Math.round(lerp(finger, edge, step / Math.max(1, groupLength - 1)));
    case 'break':
      if (step === 0) return finger;
      if (lanes === 5 && step === 1) return half;
      return isOdd ? edge : half - 1;
  }
}

function pitchMotion(prev: StageHit | undefined, hit: StageHit): number {
  if (!prev) return 0;
  const beat = hit.event.beatIntervalMs ?? 480;
  const gap = hit.timeMs - prev.timeMs;
  if (hit.touch && prev.touch && gap <= Math.min(1100, 2.25 * beat)) {
    const priority =
      hit.touch.part === prev.touch.part && hit.touch.part !== 'drums' ? [hit.touch.part] : [];
    for (const name of [...priority, ...PITCHED_LAYERS, 'bass']) {
      const tone = (s: StageHit) =>
        s.event.attacks.find(
          (a) =>
            a.voice === name &&
            a.pitchMidi !== null &&
            a.confidence >= 0.46 &&
            a.audibilityDb >= -18 &&
            getDistance(a.timeMs, s.timeMs) <= 40,
        )?.pitchMidi ?? null;
      const x = tone(prev),
        y = tone(hit);
      if (x === null || y === null || x === y || getDistance(x, y) > 12) continue;
      if (gap > 1.5 * beat && (hit.phrase !== prev.phrase || getDistance(x, y) > 7)) continue;
      return Math.sign(y - x);
    }
  }
  if (gap > 1.5 * beat) return 0;
  if (
    prev.attack.voice === hit.attack.voice &&
    prev.attack.pitchMidi !== null &&
    hit.attack.pitchMidi !== null &&
    prev.attack.pitchMidi !== hit.attack.pitchMidi
  )
    return Math.sign(hit.attack.pitchMidi - prev.attack.pitchMidi);
  for (const voice of PITCHED_LAYERS) {
    const pitch = (s: StageHit) =>
      s.event.attacks.find(
        (a) =>
          a.voice === voice &&
          a.pitchMidi !== null &&
          isEligibleAttack(a) &&
          a.audibilityDb >= -15 &&
          a.confidence >= 0.5,
      )?.pitchMidi ?? null;
    const from = pitch(prev);
    const to = pitch(hit);
    if (from !== null && to !== null && from !== to && getDistance(from, to) <= 12)
      return Math.sign(to - from);
  }
  return 0;
}

// Precompute the musical choices once. The hand search can deviate from
// them for timing, phrase joins, and to let the other hand take over.
export function mapRoutes(
  group: readonly StageHit[],
  lanes: LaneCount,
  register: ReturnType<typeof readRegister>,
  previous: StageHit | undefined,
) {
  const first = requireDefined(group[0], 'Missing first hit');
  const last = requireDefined(group.at(-1), 'Missing final hit');
  const keys = getLanes(lanes);
  const { isReverse, finger } = origin(first, last, register(first), lanes);
  const edge = lanes - 1;
  return group.map((s, i) => {
    const preferred = figure(s, lanes, finger);
    const target = isReverse ? mirrorLane(lanes, preferred) : preferred;
    const pitch = register(s);
    const prev = group[i - 1] ?? previous;
    const motion = pitchMotion(prev, s);
    const values = keys.map((k) => {
      const distance = getDistance(k, target);
      const isBass = s.attack.voice === 'bass' || s.attack.voice === 'kick';
      const isOuter = k === 0 || k === edge;
      let score = Number(distance === 0) * 2.4 - distance * (lanes === 6 ? 0.65 : 0.85);
      if (s.touch && (s.touch.register !== null || s.touch.front > 0.36)) {
        const p = s.touch.layer === 'bass' && lanes === 5 ? 0.5 : s.touch.point;
        score -= getDistance(k / edge, p) * (s.touch.register !== null ? 6.5 : 3.5);
        if (s.touch.isEntrance && s.touch.layer === 'vocal' && k >= lanes / 2) score += 1.3;
      }
      if (pitch !== null)
        score -= getDistance(k / edge, pitch) * (s.theme === 'lyric' ? 4.2 : 2.25);
      if (isBass) score += Number(k === finger) * emphasis[s.theme];
      if (s.attack.voice === 'snare') score += Number(k === edge - finger) * emphasis[s.theme];
      if (isOuter) score += s.energy * 0.7 + Number(s.event.isAccent) * 0.6;
      if (lanes === 5 && k === 2)
        score += Number(isBass || s.event.isAccent) * 1.1 + Number(s.step === 0) * 0.6;
      return score;
    });
    return {
      motion,
      values,
    };
  });
}

// Learn the arrangement's recurring finger intervals by tracing the
// pitches that answer one another, including between instrument parts.
// Normalize within each voice before measuring the directional pairs.
export function learnIntervals(
  hits: readonly StageHit[],
  lanes: LaneCount,
  register: ReturnType<typeof readRegister>,
) {
  const keys = getLanes(lanes);
  const amounts = keys.map(() => keys.map(() => 0));
  let last: StageHit | undefined;
  let weight = 0;
  for (const hit of hits) {
    const note = register(hit);
    if (note === null) continue;
    const from = last ? register(last) : null;
    const prior = last;
    last = hit;
    if (
      !prior ||
      from === null ||
      hit.timeMs - prior.timeMs > (hit.event.beatIntervalMs ?? 460) * 2.25
    )
      continue;
    const a = Math.round(from * (lanes - 1)),
      b = Math.round(note * (lanes - 1));
    if (a === b) continue;
    const row = requireDefined(amounts[a], 'No pitch transition');
    const w =
      1 + Number(hit.event.isAccent) + 0.65 * Number(prior.attack.voice === hit.attack.voice);
    row[b] = (row[b] ?? 0) + w;
    weight += w;
  }
  const mean = weight / (lanes * (lanes - 1));
  return amounts.map((row) => row.map((value) => Math.min(1.85, (value - mean) / (mean + 1.5))));
}
