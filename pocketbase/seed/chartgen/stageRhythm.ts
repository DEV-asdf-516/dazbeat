import { featureWeight } from './stageDynamics.js';
import { sectionOf } from './stageTexture.js';
import { requireDefined } from '../../../src/invariant.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { clamp, getDistance, getProgress } from '../../../src/range.js';
import type { Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import { hasElapsed, msToSec } from '../../../src/time.js';
import type { EventAttack } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { LAYER_GROUPS } from './chartPolicy.js';
import { driveExpert } from './stageExpert.js';
import { isLow, isMelodic, onBeat, type Scene, type Sound, type StageMusic } from './stageSound.js';
import { spotlight, articulate, type Picked } from './stageSpotlight.js';
import type { StageHit, StageShape, StageTheme } from './stageTypes.js';
import { hasRoom, hasRoomForPress } from './stageWindow.js';

const DRIVE: Record<Difficulty, number> = {
  easy: 0.65,
  normal: 0.71,
  hard: 0.76,
  expert: 1.015,
};
const MAX_RUN: Record<Difficulty, number> = {
  easy: 3,
  normal: 4,
  hard: 6,
  expert: 8,
};

function voiceWeight(a: EventAttack, theme: StageTheme, k: LaneCount): number {
  const { voice: v } = a;
  const isDrum = v === 'kick' || v === 'snare' || v === 'tom';
  const isLowPart = isLow(a);
  const isNote = isMelodic(a);
  let w =
    0.72 * a.confidence + 0.72 * getProgress(a.audibilityDb, -24, -2) + 0.27 * Number(a.isAccent);
  if (v === 'mix' || v === 'hat' || v === 'cymbal') w -= 0.49;
  if (a.corroboratedBy === 'mixAttack') w += 0.24;
  if (v === 'vocal') w += 0.31;
  if (a.corroboratedBy === 'vocalEnergy') w += a.isAccent ? 1.8 : 0.95;
  if (k === 4 && isDrum) w += 0.7;
  if (k === 5 && isLowPart) w += 0.82;
  if (k === 6 && isNote) w += 0.66;
  switch (theme) {
    case 'lyric':
      return w + Number(v === 'vocal') * 1.56 + Number(isNote) * 0.22;
    case 'flow':
      return w + Number(isNote && a.pitchMidi !== null) * 1.02;
    case 'pulse':
      return w + Number(isDrum) * 1.25;
    case 'bass':
      return w + Number(isLowPart) * 1.36;
    case 'spark':
      return w + Number(v === 'hat' || v === 'tom' || v === 'cymbal') * 1.28;
    case 'swing':
      return w + Number(isNote || v === 'snare') * 0.8;
  }
}

function scoreSound(s: Sound, scene: Scene, k: LaneCount, d: Difficulty): Picked {
  const { event: e, attacks } = s;
  const { theme } = scene;
  const pref = (a: EventAttack): number =>
    voiceWeight(a, theme, k) +
    (s.touch && a.voice !== 'mix'
      ? Number(sectionOf(a) === s.touch.part) * 0.82 +
        Number(s.touch.isEntrance && sectionOf(a) === s.touch.layer) * 0.9
      : 0) -
    1.6 *
      getProgress(
        getDistance(a.timeMs, s.timeMs),
        JUDGMENT_WINDOWS.perfectMs / 2,
        JUDGMENT_WINDOWS.perfectMs,
      );
  const attack = attacks.reduce((a, b) => (pref(b) > pref(a) ? b : a));
  const grid = e.position.kind === 'grid' ? e.position.division : null;
  const isEasy = d === 'easy';
  const isSimple = isEasy || d === 'normal';
  let score =
    featureWeight(scene, s) +
    0.55 * pref(attack) +
    1.16 * Math.min(1.7, s.power) +
    0.8 * e.score +
    Number(e.isAccent) * 0.71;
  score += 1.85 * s.alignment;
  score += 1.4 * ((e.intensity ?? 0.5) - 0.5);
  if (s.touch) {
    const x = s.touch;
    const isPrincipal = attack.voice !== 'mix' && sectionOf(attack) === x.part;
    score +=
      Number(isPrincipal) * (isSimple ? 0.68 : 0.48) +
      Number(x.isEntrance) * 1.5 +
      Number(x.isPeak) * 0.58 +
      Number(x.isBoundary) * 0.24 +
      Math.max(-0.22, x.rise) * 1.28;
    const isSung = isMelodic(attack) && attack.pitchMidi !== null;
    if (x.isDirected && isPrincipal) score += isSimple ? 1.04 : 1.6;
    if (x.shape === 'legato' && isSung && attack.sustainMs >= (e.beatIntervalMs ?? 500))
      score += 1.25;
    if (x.shape === 'contour' && isSung && isPrincipal) score += 0.65;
    if (x.shape === 'response' && (x.layer === 'vocal' || x.layer === 'melody')) score += 0.45;
    if (x.shape === 'pulse' && isPrincipal && e.isAccent) score += 0.65;
    if (x.shape === 'swell' && s.attacks.length >= 3 && x.isPeak) score += 0.6;
    if (x.shape === 'swing' && ['third', 'sixth'].includes(grid ?? '')) score += 0.95;
    if (attack.voice === 'mix') score -= 1.15;
    if (
      s.attacks.some((a) => a.voice === 'vocal' && a.isAccent && a.corroboratedBy === 'vocalEnergy')
    )
      score += 0.9;
    score +=
      (isSimple ? 0.75 : 0.38) * (s.alignment - 0.5) +
      (isSimple ? 0.37 : 0.2) * (Math.min(1.6, s.power) - 0.8);
    if (s.power < 0.42 && s.alignment < 0.62 && !x.isEntrance) score -= 1.2;
    if (e.position.kind === 'grid' && s.recurrence > 1 && s.hook) score += 0.4;
    if (isSimple && x.isBacking && !onBeat(e)) score -= 0.48;
    if (
      isSimple &&
      e.position.kind === 'grid' &&
      e.position.division === 'third' &&
      scene.theme === 'swing'
    )
      score += 0.9;
  }
  if (attacks.some((a) => a.isEntrance)) score += 4.4;
  if (attacks.some((a) => a.corroboratedBy === 'vocalEnergy' && a.isAccent)) score += 3.9;
  else if (
    attacks.some(
      (a) => a.corroboratedBy === 'vocalEnergy' && a.sustainMs >= (e.beatIntervalMs ?? Infinity),
    )
  )
    score += 1.5;
  if (onBeat(e)) score += isSimple ? 0.94 : 0.39;
  if (grid === 'downbeat') score += isEasy ? 1.34 : 0.78;
  if (grid === 'half') score += isSimple ? 0.44 : 0.25;
  if (!grid && !e.isAccent) score -= isSimple ? 0.58 : 0.3;
  if (grid === 'third' || grid === 'sixth') score += theme === 'swing' ? 1.36 : 0;
  if (theme === 'swing' && !onBeat(e) && e.isAccent) score += 1.25;
  if (isMelodic(attack) && attack.sustainMs >= (e.beatIntervalMs ?? Infinity)) score += 0.78;
  if (s.recurrence > 1 && (isMelodic(attack) || e.isAccent)) score += 0.58;
  if (k === 4 && (attack.voice === 'snare' || attack.voice === 'kick')) score += 0.59;
  if (k === 5 && isLow(attack)) score += 0.82;
  if (k === 6 && isMelodic(attack)) score += 0.63;
  return {
    ...s,
    attack,
    score,
    scene,
  };
}

function division(s: Picked): number {
  const p = s.event.position;
  return p.kind === 'grid' ? p.denominator : 0;
}

function describe(group: readonly Picked[], d: Difficulty): StageShape {
  const first = requireDefined(group[0], 'Missing first stroke');
  const { scene } = first;
  const tail = requireDefined(group.at(-1), 'Missing closing stroke');
  const pitches = group.map((x) => x.attack.pitchMidi).filter((x) => x !== null);
  const rise = pitches
    .map((p, i) => Math.sign(p - (pitches[i - 1] ?? p)))
    .filter((delta) => delta !== 0);
  if (
    first.touch?.shape === 'response' &&
    first.touch.layer !== tail.touch?.layer &&
    group.length >= 2
  )
    return 'reply';
  if (first.touch?.shape === 'swing' && group.length > 1) return 'orbit';
  if (group.length <= 1 || scene.energy < 0.16) return 'break';
  if (rise.length >= 2 && new Set(rise).size === 1) return rise[0] === 1 ? 'lift' : 'stair';
  const low = group.filter((x) => isLow(x.attack)).length;
  if (low >= 2 && low < group.length && scene.theme !== 'flow') return 'pedal';
  const gap = getDistance(tail.timeMs, first.timeMs) / (group.length - 1);
  if (gap < 200 && group.length >= 4)
    return scene.theme === 'spark' || scene.theme === 'flow' ? 'cascade' : 'trill';
  if (division(first) === 3 || division(tail) === 3) return 'orbit';
  if (first.attack.voice !== tail.attack.voice && group.length >= 3 && scene.shape !== 'cascade')
    return 'reply';
  if (d === 'easy' && scene.shape === 'trill') return 'stair';
  return scene.shape;
}

function gestures(
  chosen: readonly Picked[],
  d: Difficulty,
  chords: Map<Picked, EventAttack>,
): StageHit[] {
  const memory = new Map<string, number>();
  const notes: StageHit[] = [];
  for (let start = 0; start < chosen.length;) {
    const lead = requireDefined(chosen[start], 'Missing lead');
    const group = [lead];
    while (group.length < MAX_RUN[d]) {
      const last = requireDefined(group.at(-1), 'Missing previous stroke');
      const next = chosen[start + group.length];
      if (next?.scene !== lead.scene || chords.has(next)) break;
      const span = next.timeMs - last.timeMs;
      if (span > (last.event.beatIntervalMs ?? 480) * (d === 'easy' ? 2.4 : 1.45)) break;
      if (group.length >= 2 && last.event.bar !== next.event.bar && next.event.isAccent) break;
      group.push(next);
    }
    const shape = describe(group, d);
    const hook = group
      .map((s, i) => {
        const prev = group[i - 1];
        const interval = prev
          ? Math.round((12 * (s.timeMs - prev.timeMs)) / (s.event.beatIntervalMs ?? 480))
          : 0;
        const pitch = s.attack.pitchMidi,
          earlier = prev?.attack.pitchMidi ?? null;
        const direction = pitch !== null && earlier !== null ? Math.sign(pitch - earlier) : 0;
        return [s.attack.voice, interval, direction, Number(chords.has(s))].join('.');
      })
      .join('/');
    const response = memory.get(hook) ?? 0;
    memory.set(hook, response + 1);
    group.forEach((s, step) =>
      notes.push({
        timeMs: s.timeMs,
        event: s.event,
        attack: s.attack,
        ...(s.touch ? { touch: s.touch } : {}),
        phrase: s.scene.phrase,
        energy: s.scene.energy,
        theme: s.scene.theme,
        shape,
        hook,
        motifSlot: s.recurrence > 1 ? s.hook : null,
        step,
        groupLength: group.length,
        response,
        chord: chords.get(s) ?? null,
      }),
    );
    start += group.length;
  }
  return notes;
}

function accents(
  hits: readonly Picked[],
  k: LaneCount,
  d: Difficulty,
  cap: number,
): Map<Picked, EventAttack> {
  const chords = new Map<Picked, EventAttack>();
  if (d === 'easy') return chords;
  const times = hits.map((h) => h.timeMs);
  const doubles: number[] = [];
  const answering = new Set<Picked>();
  for (const [i, h] of hits.entries()) {
    const beat = h.event.beatIntervalMs;
    if (d === 'normal' || !beat || answering.has(h)) continue;
    const line = h.attacks.find(
      (a) =>
        isMelodic(a) &&
        a.pitchMidi !== null &&
        a.audibilityDb >= -17 &&
        (a.sustainConfidence ?? 0) >= 0.43 &&
        a.sustainMs >= Math.max(beat, 400),
    );
    if (!line) continue;
    let last = h;
    for (const n of hits.slice(i + 1, i + 5)) {
      if (
        n.timeMs >= h.timeMs + Math.min(2.5 * beat, line.sustainMs) + 145 ||
        !hasElapsed(last.timeMs, n.timeMs, 180) ||
        n.attacks.some((a) => a.voice === line.voice && a.pitchMidi !== null)
      )
        break;
      if (n.power > 1.5 && n.event.isAccent) break;
      answering.add(n);
      last = n;
    }
  }
  const weight = (s: Picked): number =>
    s.score +
    1.35 * s.scene.energy +
    Number(s.event.isAccent) +
    Number(s.scene.shape === 'lift') * 0.4;
  for (const s of hits.toSorted((a, b) => weight(b) - weight(a))) {
    const { event: e, scene, timeMs: t } = s;
    if (answering.has(s)) continue;
    const isNormal = d === 'normal';
    const beat = e.beatIntervalMs ?? 480;
    const isDown = e.position.kind === 'grid' && e.position.division === 'downbeat';
    const intensity = e.intensity ?? scene.energy;
    const isClimax = d === 'expert' && scene.energy >= 0.76;
    const isBurst =
      d === 'expert' &&
      (s.power >= 1.15 ||
        (scene.energy > 0.3 && (s.power >= 0.61 || e.score >= 0.54)) ||
        (s.power >= 0.6 && s.attacks.some(isLow) && s.attacks.some(isMelodic)));
    const isStacked =
      isClimax && new Set(s.attacks.map((a) => a.voice)).size >= 3 && s.power >= 0.72;
    const isEntrance = s.attacks.some((a) => a.corroboratedBy === 'vocalEnergy' && a.isAccent);
    if (
      s.attack.voice === 'mix' ||
      s.attack.confidence < 0.32 ||
      s.attack.audibilityDb < -24 ||
      getDistance(t, s.attack.timeMs) > JUDGMENT_WINDOWS.perfectMs
    )
      continue;
    if (
      !e.isAccent &&
      !isDown &&
      !isBurst &&
      !isStacked &&
      !(d === 'hard' && intensity > 0.7 && onBeat(e) && s.power >= 1.12)
    )
      continue;
    const isCadence =
      s.touch &&
      (s.touch.isPeak || s.touch.isEntrance) &&
      s.power >= 0.84 &&
      (s.touch.rise > 0.1 || s.touch.isBoundary || s.touch.isEntrance) &&
      intensity >= 0.35;
    const isLeadAccent =
      s.touch &&
      (s.touch.isPeak || s.touch.isEntrance || s.touch.rise > 0.1 || s.power > 1.18) &&
      intensity >= 0.37;
    if (
      isNormal &&
      !isCadence &&
      !isLeadAccent &&
      (!isDown || intensity < 0.44 || scene.energy < 0.38)
    )
      continue;
    if (intensity < 0.32 && !isEntrance && !isDown && !e.isAccent && s.power < 1.35) continue;
    if (!isNormal && scene.energy < 0.32 && !e.isAccent && !isBurst) continue;
    const layers = s.attacks.filter(
      (a) =>
        (LAYER_GROUPS[a.voice] !== LAYER_GROUPS[s.attack.voice] ||
          (d === 'expert' && a.voice !== s.attack.voice)) &&
        a.voice !== 'mix' &&
        getDistance(t, a.timeMs) <= JUDGMENT_WINDOWS.perfectMs &&
        (a.voice !== 'hat' || isStacked || (isBurst && s.power >= 1.1)) &&
        a.audibilityDb >= (d === 'expert' ? -24 : -19) &&
        a.confidence >= (d === 'expert' ? 0.32 : 0.39),
    );
    const [other] = layers.toSorted(
      (a, b) => voiceWeight(b, scene.theme, k) - voiceWeight(a, scene.theme, k),
    );
    if (!other) continue;
    const expertSpace = isClimax || isBurst ? 0.31 : 0.62;
    const hardSpace = intensity >= 0.65 ? 1.55 : 2.2;
    const spacing = beat * (d === 'hard' ? hardSpace : expertSpace);
    const isClose = Array.from(chords.keys()).some((x) =>
      isNormal
        ? getDistance(x.timeMs, t) < beat * (isCadence || isLeadAccent ? 2.4 : 4.25)
        : getDistance(x.timeMs, t) < spacing,
    );
    if (isClose || times.some((x) => x !== t && getDistance(x, t) < 182)) continue;
    // Leave room between stacked accents for an independent response.
    if (!hasRoomForPress(times, t, d, cap)) continue;
    if (d === 'expert' && !hasRoom(doubles, t, 4, 1000)) continue;
    doubles.push(t);
    chords.set(s, other);
    times.push(t);
  }
  let run: Picked[] = [];
  for (const h of hits) {
    if (!chords.has(h)) {
      run = [];
      continue;
    }
    if (h.timeMs - (run.at(-1)?.timeMs ?? h.timeMs) > 500) run = [];
    run.push(h);
    if (run.length < 4) continue;
    const weak = run
      .filter((n) => !n.event.isAccent && !onBeat(n.event))
      .toSorted((a, b) => weight(a) - weight(b))[0];
    if (!weak) continue;
    chords.delete(weak);
    run = run.slice(run.indexOf(weak) + 1);
  }
  return chords;
}

// Score the musical sentence first, then spend part of its budget on a
// contiguous response. Never synthesize taps at empty subdivision positions.
export function selectStageHits(
  music: StageMusic,
  k: LaneCount,
  d: Difficulty,
  limits: DifficultyLimits,
  previous: ReadonlySet<number> = new Set(),
): StageHit[] {
  const chosen: Picked[] = [];
  const pool: Picked[] = [];
  const recalled = new Set<string>();
  const windowCap = Math.floor(limits.maxNotesPerSecond * 2);
  const gap = limits.minGapMs;
  const isSimple = d === 'easy' || d === 'normal';
  const density = getProgress(music.density, 2, 7);
  for (const scene of music.scenes) {
    const sounds = scene.sounds.map((s) => scoreSound(s, scene, k, d));
    if (d === 'expert') pool.push(...sounds);
    const first = requireDefined(sounds[0], 'Missing phrase');
    const last = requireDefined(sounds.at(-1), 'Missing final stroke');
    const recent = chosen.filter((x) => x.timeMs >= first.timeMs - 2000).map((x) => x.timeMs);
    const selected: Picked[] = [];
    const capacity: number[] = [];
    for (const s of sounds)
      if (s.timeMs - (capacity.at(-1) ?? -Infinity) >= gap) capacity.push(s.timeMs);
    const lift = scene.energy - 0.5 - (first.event.intensity === undefined ? 0 : 0.065);
    const restraint = d === 'expert' ? 1.44 : 1;
    const isFocus = scene.theme === 'flow' || scene.theme === 'spark' || scene.theme === 'swing';
    const variation = first.touch
      ? (Number(isFocus) - 0.43) * 0.11 +
        (scene.energy - 0.52) * 0.16 +
        Number(!!scene.phrase.source) * 0.035
      : 0;
    const rate =
      DRIVE[d] +
      variation +
      Math.min(0, lift) * restraint +
      Math.max(0, lift) * (isSimple ? 0.59 : 0.7) +
      (k - 5) * 0.027;
    const seconds = msToSec(
      last.timeMs - first.timeMs + Math.min(650, first.event.beatIntervalMs ?? 480),
    );
    const target = Math.max(
      1,
      Math.round(
        Math.min(
          capacity.length * clamp(rate, 0.25, 1),
          seconds *
            {
              easy: 1.65,
              normal: 2.55,
              hard: 3.95,
              expert: 5.6,
            }[d] *
            (0.78 + 0.32 * density + 1.03 * lift),
          sounds.length *
            {
              easy: 0.53,
              normal: 0.69,
              hard: 0.83,
              expert: 1,
            }[d],
        ),
      ),
    );
    const featured = spotlight(sounds, k, d);
    const singing = sounds.filter((s) =>
      s.attacks.some(
        (a) =>
          isMelodic(a) &&
          a.pitchMidi !== null &&
          a.sustainMs >=
            Math.max(
              limits.minHoldMs,
              (s.event.beatIntervalMs ?? Infinity) * limits.minHoldSpanBeats,
            ) &&
          (a.sustainConfidence ?? 0) >= 0.5 &&
          a.audibilityDb >= -15,
      ),
    );
    if (singing.length && (isSimple || scene.theme === 'lyric' || scene.energy < 0.38)) {
      const peak = singing.reduce((a, b) => (a.score > b.score ? a : b));
      const span = Math.max(
        limits.minHoldMs,
        (peak.event.beatIntervalMs ?? 0) * limits.minHoldSpanBeats,
      );
      const until = peak.timeMs + span + Math.max(170, limits.minReleaseGapMs);
      const tail = sounds.filter((x) => x.timeMs > peak.timeMs && x.timeMs < until);
      if (tail.length <= 3 && !tail.some((x) => x.event.isAccent && x.score > peak.score)) {
        featured.weights.set(peak, 3.5);
        featured.rest.delete(peak);
        for (const x of tail) if (isSimple || x.power < 0.92) featured.rest.add(x);
      }
    }
    if (isSimple && first.touch) {
      for (const s of singing) {
        const x = s.touch;
        if (!x || s.power < 0.52 || s.alignment < 0.34) continue;
        const durationMs = Math.max(
          limits.minHoldMs,
          (s.event.beatIntervalMs ?? Infinity) * limits.minHoldSpanBeats,
        );
        const voice = s.attacks.find(
          (a) =>
            isMelodic(a) &&
            a.pitchMidi !== null &&
            a.audibilityDb >= -17 &&
            (a.sustainConfidence ?? 0) >= 0.48 &&
            a.timeMs + a.sustainMs >= s.timeMs + durationMs &&
            getDistance(a.timeMs, s.timeMs) <= 40,
        );
        if (!voice) continue;
        const near = sounds.filter(
          (y) => y.timeMs > s.timeMs && y.timeMs < s.timeMs + durationMs + 170,
        );
        if (
          near.some(
            (y) =>
              y.attacks.some(
                (a) =>
                  a.voice === voice.voice &&
                  a.pitchMidi !== null &&
                  !hasElapsed(s.timeMs, a.timeMs, durationMs),
              ) ||
              (y.event.isAccent && y.score > s.score) ||
              y.touch?.isEntrance,
          )
        )
          continue;
        if (near.length > 3 && x.part !== 'vocal') continue;
        if (x.part !== voice.voice && !x.isPeak && !x.isEntrance && !onBeat(s.event)) continue;
        const bonus =
          1.8 +
          Number(x.isPeak) +
          Number(voice.voice === 'vocal') +
          Number(near.length === 0) * 1.5;
        featured.weights.set(s, Math.max(bonus, featured.weights.get(s) ?? 0));
        featured.rest.delete(s);
        if (near.length <= 2 && x.part === voice.voice && x.level < 0.74)
          near.forEach((y) => featured.rest.add(y));
      }
    }
    const place = (s: Picked): boolean => {
      if (featured.rest.has(s)) return false;
      if (
        selected.length >= target ||
        recent.some((t) => getDistance(t, s.timeMs) < gap) ||
        !hasRoomForPress(recent, s.timeMs, d, windowCap)
      )
        return false;
      selected.push(s);
      recent.push(s.timeMs);
      return true;
    };
    const value = (x: Picked): number => {
      const continuity = x.event.isAccent || onBeat(x.event) ? 1.9 : 1.05;
      return (
        x.score +
        Number(previous.has(x.timeMs)) * continuity +
        Number(recalled.has(x.hook)) * (x.touch ? 1.6 : 2.2) +
        (featured.weights.get(x) ?? 0)
      );
    };
    const ranked = sounds.toSorted((a, b) => value(b) - value(a));
    const barLeads = new Map<number, Picked>();
    for (const s of ranked) if (!barLeads.has(s.event.bar)) barLeads.set(s.event.bar, s);
    // State the hook on the first attack of a returning bar. Cover the
    // remaining bars before extending any of the quick runs.
    for (const s of ranked) {
      if (
        !s.attacks.some(
          (a) =>
            a.corroboratedBy === 'vocalEnergy' &&
            a.isAccent &&
            (s.alignment > 0 || s.power >= 0.42 || a.confidence >= 0.56),
        )
      )
        continue;
      featured.rest.delete(s);
      place(s);
    }
    barLeads.forEach(place);
    featured.solos.forEach(place);
    const runTarget = Math.floor(target * (isSimple ? 0.71 : 0.81));
    for (const s of ranked) {
      if (selected.length >= runTarget) break;
      const beat = s.event.beatIntervalMs ?? 480;
      const pace = Math.max(gap, beat * (isSimple ? 0.48 : 0.22));
      const neighbors = sounds.filter(
        (x) => x.timeMs > s.timeMs && x.timeMs - s.timeMs <= 4.25 * pace,
      );
      if (!selected.includes(s) && !place(s)) continue;
      let prev = s;
      for (const x of neighbors) {
        if (selected.length >= runTarget) break;
        if (x.timeMs - prev.timeMs > pace * 2.35) break;
        if (x.attack.voice !== prev.attack.voice && !onBeat(x.event) && x.power < 0.8) continue;
        if (x.score >= 1.55 && place(x)) prev = x;
      }
    }
    for (const s of ranked) {
      if (selected.length >= target) break;
      place(s);
    }
    // Only fill a long hole when an audible attack is present inside it.
    // Never lay a pulse under actual silence.
    for (const s of ranked) {
      const room = Math.max(
        isSimple ? 1700 : 1200,
        (s.event.beatIntervalMs ?? 460) * (isSimple ? 3.0 : 2.2),
      );
      const isLandmark =
        s.power >= 0.92 && s.alignment >= 0.65 && (onBeat(s.event) || s.event.isAccent);
      const clearance = isLandmark ? Math.min(room, isSimple ? 1075 : 925) : room;
      if (s.score < 2.1 || recent.some((t) => getDistance(t, s.timeMs) < clearance)) continue;
      if (!featured.rest.has(s) && hasRoomForPress(recent, s.timeMs, d, windowCap)) {
        selected.push(s);
        recent.push(s.timeMs);
      }
    }
    for (const x of selected) if (x.hook && x.recurrence > 1) recalled.add(x.hook);
    chosen.push(...selected.toSorted((a, b) => a.timeMs - b.timeMs));
  }
  const ordered = chosen.toSorted((a, b) => a.timeMs - b.timeMs);
  const phrased =
    d === 'expert' ? driveExpert(ordered, pool, k, limits) : articulate(ordered, d, k);
  return gestures(phrased, d, accents(phrased, k, d, windowCap));
}
