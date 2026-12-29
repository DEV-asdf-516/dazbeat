import { getDistance, getProgress, getFraction } from '../../../src/range.js';
import type { LaneCount } from '../../../src/rhythm/types.js';
import type { Stroke } from './stageParts.js';
import { isMelodic, onBeat, type Scene, type Sound } from './stageSound.js';
import type { Upper } from './stageWindow.js';

export function featureWeight(scene: Scene, s: Sound) {
  const x = s.touch;
  if (!x) return 0;
  const isLead = s.attacks.some((a) => a.voice === 'vocal' && a.confidence >= 0.45);
  const isAnswer = s.attacks.some((a) => a.voice === 'melody' && a.pitchMidi !== null);
  const isDrum = s.attacks.some(
    (a) => a.voice === 'kick' || a.voice === 'snare' || a.voice === 'tom',
  );
  const isLow = s.attacks.some((a) => a.voice === 'bass');
  const isOffbeat = !onBeat(s.event);
  const isSustained = s.attacks.some(
    (a) => isMelodic(a) && a.sustainMs >= (s.event.beatIntervalMs ?? 480),
  );
  const accent = Number(x.isPeak) + Number(x.isEntrance) + Math.max(0, x.rise) * 3;
  let value = 0;
  switch (scene.theme) {
    case 'lyric':
      value =
        1.7 * Number(isLead) +
        1.35 * Number(isSustained) +
        Number(isAnswer && !isLead && x.singing < 0.39);
      break;
    case 'pulse':
      value =
        1.85 * Number(isDrum) +
        Number(isDrum && isOffbeat) +
        0.8 * Number(isLow && s.event.isAccent);
      break;
    case 'flow':
      value =
        1.45 * Number(isAnswer) + Number(isLead || isAnswer) + 0.75 * Number(x.register !== null);
      break;
    case 'bass':
      value = 2.05 * Number(isLow) + Number(isDrum && !isLow) + 0.92 * Number(isLow && isOffbeat);
      break;
    case 'spark':
      value =
        1.6 * Number(isOffbeat && (isDrum || s.event.isAccent)) +
        Number(isAnswer || isDrum) +
        Number(x.layer === 'drums');
      break;
    case 'swing':
      value =
        1.6 * Number(isOffbeat) +
        Number(isLead || isDrum) +
        0.74 * Number(isOffbeat && s.event.isAccent);
      break;
  }
  if (scene.phrase.source)
    value += 1.15 * Number(isOffbeat && (isAnswer || isDrum || isLow)) + 0.8 * Number(x.isBoundary);
  return value + accent * 0.64;
}

function phraseWeight(s: Stroke) {
  const x = s.sound.touch;
  if (!x) return 0;
  const missing = 1 - x.level;
  const attack = Number(x.isEntrance) + Number(x.isPeak) * 0.63 + 0.48 * Number(s.isDownbeat);
  const lift = (s.scene.energy - 0.5) * 0.96 + x.rise * 1.45 - 0.8 * missing;
  const joint = Math.min(x.drums + x.bass, x.singing + x.melody);
  switch (s.scene.theme) {
    case 'lyric':
      return (
        lift +
        attack +
        0.6 * joint +
        Number(s.layers.some((a) => a.voice === 'vocal')) * 0.36 -
        0.48
      );
    case 'pulse':
      return (
        lift +
        attack * 0.63 +
        Number(s.layers.some((a) => a.voice === 'snare' || a.voice === 'kick')) * 0.72 +
        0.39 * x.drums
      );
    case 'bass':
      return (
        lift +
        attack * 0.82 +
        0.76 * Number(s.layers.some((a) => a.voice === 'bass')) +
        0.46 * x.bass
      );
    case 'flow':
      return lift + attack + 0.47 * joint + Number(s.sound.hasHarmony) * 0.53 - 0.48;
    case 'spark':
      return lift + attack * 0.91 + 0.65 * Number(!onBeat(s.sound.event)) + 0.5 * x.drums - 0.3;
    case 'swing':
      return lift + attack * 0.94 + 0.71 * Number(!onBeat(s.sound.event)) + 0.32 * joint - 0.39;
  }
}

export function shapeDynamics(rows: Stroke[], d: Upper, k: LaneCount) {
  const groups = new Map<Scene, Stroke[]>();
  for (const s of rows) {
    const list = groups.get(s.scene) ?? [];
    list.push(s);
    groups.set(s.scene, list);
  }
  const profile = rows.map(phraseWeight);
  const lift = profile.reduce((a, b) => a + b, 0) / Math.max(1, rows.length);
  const rank = new Map(rows.map((s, i) => [s, (profile[i] ?? 0) + 0.28 * s.emphasis]));
  const firstPass = new Map<string, number>();
  if (k === 4)
    for (const [i, s] of rows.entries()) {
      if (s.width !== 3 || s.isLocked) continue;
      const before = rows[i - 1],
        after = rows[i + 1];
      if (!before || !after) continue;
      if (Math.max(s.timeMs - before.timeMs, after.timeMs - s.timeMs) < 200) s.width = 2;
    }
  for (const [scene, line] of groups) {
    if (!line[0]?.sound.touch) continue;
    const candidates = line.filter((s) => s.width >= 2);
    if (!candidates.length) continue;
    const pressure = line.reduce((v, s) => v + (rank.get(s) ?? 0), 0) / line.length;
    const baseline = pressure - 0.77 * lift;
    const isBreath = scene.theme === 'lyric' || scene.theme === 'flow';
    const isBeat = scene.theme === 'pulse' || scene.theme === 'bass';
    const hasAnswer = !!scene.phrase.source;
    let previous = -Infinity;
    for (const [i, s] of line.entries()) {
      const x = s.sound.touch;
      if (!x || s.isLocked || s.exchange >= 0 || s.width < 2 || s.width === 4) continue;
      const near = line
        .slice(Math.max(0, i - 3), i + 4)
        .filter((r) => r.width > 1 && getDistance(r.timeMs, s.timeMs) <= s.beat * 1.65);
      const value = rank.get(s) ?? 0;
      const better = near.filter((r) => (rank.get(r) ?? 0) > value).length;
      const isClimax = better === 0 && (x.isEntrance || x.isPeak || x.rise > 0.08 || s.isDownbeat);
      const original = firstPass.get(s.sound.hook);
      const isResponse = hasAnswer && original !== undefined && value < original + 0.17;
      const isCadence =
        i === line.length - 1 ||
        line[i + 1]?.scene !== s.scene ||
        (line[i + 1]?.timeMs ?? 0) - s.timeMs > s.beat * 1.2;
      const isStart =
        line[i - 1]?.scene !== scene || s.timeMs - (line[i - 1]?.timeMs ?? 0) > s.beat;
      const isAnswer = hasAnswer && s.layers.some((a) => a.voice === 'melody');
      const isDetached = isCadence || isStart || x.isEntrance || x.rise > 0.14;
      const isBackbeat = s.layers.some((a) => a.voice === 'snare' || a.voice === 'tom');
      const isPickup = !onBeat(s.sound.event) && (line[i + 1]?.isDownbeat || x.isPeak);
      let color: number;
      if (isBreath) color = Number(isDetached) * 0.94 + Number(isAnswer) * 0.31 - 0.52;
      else if (isBeat)
        color =
          Number(isBackbeat) * 0.94 +
          Number(s.layers.some((a) => a.voice === 'bass')) * 0.56 -
          0.32;
      else color = Number(isPickup) * 1.34 + Number(!onBeat(s.sound.event)) * 0.52 - 0.46;
      const weight =
        value - baseline + color + Number(isCadence) * 0.43 - Number(isResponse) * 0.46;
      if (s.sound.hook && !hasAnswer) firstPass.set(s.sound.hook, value);
      if (s.width === 3) {
        const isCrowded = s.timeMs - previous < s.beat * (d === 'hard' ? 4 : 2);
        if (
          (isBreath && !isDetached && weight < 1.32) ||
          (!isClimax && weight < (d === 'hard' ? 1.01 : 0.78)) ||
          (isCrowded && better > 0) ||
          (isResponse && !isClimax)
        )
          s.width = 2;
        else previous = s.timeMs;
      }
      if (s.width === 2 && !isClimax && !x.isEntrance) {
        const isThin = scene.theme === 'lyric' || scene.theme === 'flow';
        const threshold = (isThin ? 0.03 : -0.51) + (d === 'hard' ? 0.08 : -0.18);
        if (weight < threshold || (better >= 2 && weight < threshold + 0.54 && s.run < 5))
          s.width = 1;
      }
    }
  }
}

export function chordColor(s: Stroke, k: LaneCount, lanes: readonly number[], left: number) {
  const x = s.sound.touch;
  if (!x || lanes.length < 2) return 0;
  const low = lanes[0] ?? 0,
    high = lanes.at(-1) ?? 0;
  const contour = x.register ?? x.point;
  const isLead = s.scene.theme === 'lyric' || s.scene.theme === 'flow';
  const isWide = x.isBoundary || x.isEntrance || s.isDownbeat || x.rise > 0.15;
  const center = getFraction((low + high) / 2, 0, k - 1);
  const tension = getProgress(x.level + x.rise, 0.32, 1.04);
  const span = getFraction(high - low, 0, k - 1);
  const shape = isLead ? 0.36 + 0.33 * tension : 0.31 + 0.62 * tension;
  const targetSpan =
    x.interval !== null && x.interval <= 5 && lanes.length === 2
      ? 0.3
      : Math.max(shape, Number(isWide));
  const drumTarget = s.layers.some((a) => a.voice === 'snare') ? 0.83 : 0.22;
  const target = isLead ? contour : drumTarget;
  const side = lanes.length === 3 ? Number((left === 2) === target < 0.5) * 3.4 : 0;
  return side - 6.6 * getDistance(span, targetSpan) - 4.8 * getDistance(center, target);
}
