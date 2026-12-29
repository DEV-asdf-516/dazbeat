import type { LaneCount } from '../../../src/rhythm/types.js';
import { planFingers } from './stagePhrasing.js';
import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance, isInRange } from '../../../src/range.js';
import { LAYER_GROUPS } from './chartPolicy.js';
import { isLow, isMelodic, onBeat } from './stageSound.js';
import type { Stroke } from './stageParts.js';
import { canExpand, PERFORMANCE_LIMITS, type Upper } from './stageWindow.js';

function markPulse(rows: readonly Stroke[]): void {
  for (let i = 0; i < rows.length;) {
    const first = requireDefined(rows[i], 'Missing line start');
    const next = rows[i + 1];
    if (!next) break;
    const gap = next.timeMs - first.timeMs;
    if (gap > Math.min(355, first.beat * 0.58)) {
      i++;
      continue;
    }
    let end = i + 2;
    while (end < rows.length) {
      const prev = requireDefined(rows[end - 1], 'Missing previous attack');
      const note = requireDefined(rows[end], 'Missing attack');
      const intervals = end - i - 1;
      const step = (prev.timeMs - first.timeMs) / intervals;
      if (getDistance(note.timeMs - prev.timeMs, step) > Math.max(24, step * 0.19)) break;
      end++;
    }
    if (end - i < 3) {
      i++;
      continue;
    }
    for (let at = i; at < end; at++) {
      const note = requireDefined(rows[at], 'Missing pulse');
      note.run = end - i;
      note.position = at - i;
    }
    i = end;
  }
}

function alternatingLine(rows: readonly Stroke[], start: number): number {
  const a = requireDefined(rows[start], 'Missing call');
  const b = rows[start + 1];
  if (!b || b.isLocked || a.isLocked || b.scene !== a.scene) return 0;
  const gap = b.timeMs - a.timeMs;
  if (!isInRange(gap, 100, Math.min(a.beat * 0.55, 320))) return 0;
  const identities = (x: Stroke) =>
    new Set(
      x.layers.flatMap((t) => {
        if (
          t.voice === 'hat' ||
          t.voice === 'cymbal' ||
          t.audibilityDb < -18 ||
          t.confidence < 0.39
        )
          return [];
        const v = String(t.voice);
        return t.pitchMidi === null ? [v] : [v, v + String(Math.round(t.pitchMidi))];
      }),
    );
  const first = identities(a),
    second = identities(b);
  let call = Array.from(first).filter((x) => !second.has(x));
  let reply = Array.from(second).filter((x) => !first.has(x));
  if (!call.length && !reply.length) return 0;
  const hasBothVoices = call.length > 0 && reply.length > 0;
  let contrast = a.emphasis - b.emphasis;
  let count = 2;
  for (let i = start + 2; i < Math.min(start + 8, rows.length); i++) {
    const note = rows[i];
    const prev = rows[i - 1];
    if (
      !note ||
      !prev ||
      note.scene !== a.scene ||
      note.isLocked ||
      getDistance(note.timeMs - prev.timeMs, gap) > Math.max(24, 0.2 * gap)
    )
      break;
    const ids = identities(note);
    const isLead = (i - start) % 2 === 0;
    const commonCall = call.filter((x) => ids.has(x) === isLead);
    const commonReply = reply.filter((x) => ids.has(x) !== isLead);
    if (!commonCall.length && !commonReply.length) break;
    const change = (note.emphasis - prev.emphasis) * (isLead ? 1 : -1);
    if (!commonCall.length || !commonReply.length) {
      if (
        Math.sign(change) !== Math.sign(contrast) ||
        getDistance(change, 0) < 0.33 ||
        getDistance(contrast, 0) < 0.33
      )
        break;
    }
    if (!hasBothVoices && (a.scene.energy < 0.32 || !a.layers.length || !b.layers.length)) break;
    call = commonCall;
    reply = commonReply;
    contrast = change;
    count++;
  }
  return count;
}

function exchanges(rows: readonly Stroke[], d: Upper, times: number[]): void {
  let last = -Infinity;
  for (let start = 0; start < rows.length; start++) {
    const first = requireDefined(rows[start], 'Missing exchange');
    if (first.timeMs < last + first.beat * 2.4) continue;
    const length = Math.min(d === 'expert' ? 8 : 6, alternatingLine(rows, start));
    if (length < 4) continue;
    const line = rows.slice(start, start + length);
    const gap = requireDefined(line[1], 'Missing reply').timeMs - first.timeMs;
    if (gap * 2 < PERFORMANCE_LIMITS[d].minKeyMs) continue;
    let isPaired =
      d === 'expert' &&
      gap >= 165 &&
      first.scene.energy >= 0.46 &&
      line.every((s) => s.layers.length >= 2 && s.emphasis >= 2.2);
    if (isPaired) {
      const available = [...times];
      for (const s of line) {
        if (s.width === 2) continue;
        if (!canExpand(available, s.timeMs, d)) {
          isPaired = false;
          break;
        }
        available.push(s.timeMs);
      }
    }
    if (
      !isPaired &&
      (length < 5 ||
        line.some((s) => s.width > 1 && s.isDownbeat && s.sound.event.isAccent) ||
        line.filter((s) => s.width > 1).length > 1)
    )
      continue;
    if (
      !isPaired &&
      line.every((s) => s.layers.some((a) => isMelodic(a) && a.pitchMidi !== null))
    ) {
      const pitches = new Set(
        line.map((s) => s.layers.find((a) => isMelodic(a) && a.pitchMidi !== null)?.pitchMidi),
      );
      if (pitches.size > 3) continue;
    }
    if (
      !isPaired &&
      d === 'expert' &&
      line.filter((s) => s.layers.length >= 2 && s.emphasis >= 2.75).length >= length / 2
    )
      continue;
    for (const [index, s] of line.entries()) {
      s.exchange = index;
      const width = isPaired ? 2 : 1;
      if (s.width < width) times.push(s.timeMs);
      else if (s.width > width) times.splice(times.indexOf(s.timeMs), 1);
      s.width = width;
      last = s.timeMs;
    }
    start += length - 1;
  }
}

function isExposed(s: Stroke) {
  const x = s.sound.touch;
  if (!x || x.isEntrance || x.isBoundary || s.isDownbeat || x.isPeak || s.sound.event.isAccent)
    return false;
  if (x.shape === 'legato' || (x.shape === 'contour' && x.level < 0.52)) return true;
  if (s.layers.length > 2 && x.level > 0.58) return false;
  if (x.level < 0.43 || x.rise < -0.27) return true;
  if (x.isBacking && x.singing > 0.57 && x.drums < 0.41) return true;
  return x.part === 'vocal' && x.singing > 0.6 && x.drums < 0.45 && s.run >= 3;
}

export function scoreAccents(rows: readonly Stroke[], d: Upper): void {
  markPulse(rows);
  for (const s of rows) if (!s.isLocked && isExposed(s)) s.width = 1;
  const isExpert = d === 'expert';
  const times = rows.flatMap((s) => Array<number>(s.width).fill(s.timeMs));
  exchanges(rows, d, times);
  const accents: {
    index: number;
    strike: Stroke;
    priority: number;
    weight: number;
    isTripleCandidate: boolean;
  }[] = [];
  for (const [i, s] of rows.entries()) {
    const line = s.sound.touch;
    const isHarmonicAccent =
      !!line &&
      s.sound.hasHarmony &&
      s.layers.some((v) => v.voice === 'melody' && v.audibilityDb >= -14 && v.confidence >= 0.51) &&
      s.sound.alignment > 0.72 &&
      s.sound.power >= (isExpert ? 1.62 : 1.77) &&
      (line.part === 'melody' || line.melody > 0.57);
    if (isExposed(s) && s.run < 7 && !isHarmonicAccent) continue;
    const hasHarmony = s.sound.hasHarmony && s.layers.some((a) => a.voice === 'melody');
    if (s.isLocked || s.exchange >= 0 || (s.layers.length < 2 && !hasHarmony)) continue;
    const { timeMs: t, beat, sound, scene } = s;
    const before = rows[i - 1],
      after = rows[i + 1];
    const gap = Math.min(t - (before?.timeMs ?? -Infinity), (after?.timeMs ?? Infinity) - t);
    const intensity = sound.event.intensity ?? scene.energy;
    const isFirst = before?.scene !== scene || t - before.timeMs > beat;
    const isLast = after?.scene !== scene || after.timeMs - t > beat;
    const isBreak =
      isFirst || isLast || (s.isDownbeat && sound.event.bar === scene.phrase.firstBar);
    const distinct = new Set(s.layers.map((a) => LAYER_GROUPS[a.voice])).size;
    const hasBacking = s.layers.some((a) => isLow(a) || a.voice === 'snare' || a.voice === 'tom');
    const strong = s.layers.filter((a) => a.confidence >= 0.39 && a.audibilityDb >= -18);
    const hasForeground = s.layers.some((a) => isMelodic(a));
    const hasPulse = s.run >= 4;
    const isFast = gap < 182;
    const isPeak = s.emphasis >= Math.max(before?.emphasis ?? 0, after?.emphasis ?? 0);
    const x = s.sound.touch;
    const isLandmark =
      !!x &&
      (x.isEntrance ||
        (x.isPeak && (x.rise > 0.05 || x.level > 0.72)) ||
        (x.isDirected && x.shape === 'swell' && (isPeak || s.isDownbeat)));
    const isVoiced =
      !!x &&
      strong.some((a) => a.voice === 'vocal' && a.pitchMidi !== null) &&
      strong.some(
        (a) =>
          a.voice === 'melody' &&
          a.pitchMidi !== null &&
          strong.some(
            (b) =>
              b.voice === 'vocal' &&
              b.pitchMidi !== null &&
              getDistance(a.pitchMidi ?? 0, b.pitchMidi) >= 2,
          ),
      );
    const variation = x
      ? 0.24 * Number(x.shape === 'swell') -
        0.28 * Number(x.shape === 'contour' || x.shape === 'legato') +
        0.53 * Number(x.isEntrance) +
        0.38 * Number(x.isPeak) +
        0.47 * x.rise +
        (x.level - 0.67) * 1.05 -
        0.36 * Number(x.isBacking && !isPeak) -
        0.38 * Number(!isLandmark && !isBreak && !s.isDownbeat && !sound.event.isAccent)
      : 0;
    const importance =
      s.emphasis +
      variation +
      Number(isBreak) * 0.4 +
      Number(isPeak) * 0.27 +
      Number(hasBacking && hasForeground) * 0.3 +
      Number(hasPulse && onBeat(sound.event)) * 0.36;
    const isTripleCandidate =
      strong.length >= 2 &&
      s.layers.length >= 3 &&
      distinct >= 2 &&
      (isBreak ||
        isLandmark ||
        s.isDownbeat ||
        (isExpert &&
          isPeak &&
          (onBeat(sound.event) || sound.event.isAccent || sound.power > 1.45))) &&
      (!isFast ||
        isExpert ||
        (isLandmark && gap >= 151 && s.layers.length >= 3 && s.emphasis >= 3.08)) &&
      importance >= (isExpert ? 3.28 : 3.85) &&
      (intensity > 0.4 || sound.event.isAccent);
    const weight =
      importance +
      Number(isHarmonicAccent) * 0.56 +
      Number(hasPulse) * 0.2 +
      Number(isFast && hasPulse) * 0.25;
    const isLift =
      intensity >= 0.58 && (sound.event.isAccent || (hasBacking && hasForeground) || s.isDownbeat);
    const cost = (isExpert ? 2.3 : 3.19) - Number(isLift) * (isExpert ? 0.37 : 0.28);
    if (
      x &&
      !isTripleCandidate &&
      !isLandmark &&
      !isHarmonicAccent &&
      !isBreak &&
      !s.isDownbeat &&
      (!isExpert || (s.run >= 5 && !isVoiced))
    ) {
      const isTransient = sound.event.isAccent && (sound.power >= 0.73 || x.rise > 0.12);
      const hasBody = strong.some(
        (a) =>
          a.voice !== 'hat' &&
          a.voice !== 'cymbal' &&
          a.audibilityDb >= -13 &&
          a.confidence >= 0.49,
      );
      if (
        !isTransient &&
        !isPeak &&
        !onBeat(sound.event) &&
        (sound.power < (isExpert ? 0.68 : 0.88) || !hasBody)
      )
        continue;
      if (!isTransient && !isPeak && !hasBody && sound.power < 1) continue;
      if (!isTransient && !isPeak && hasHarmony && weight < cost) continue;
    }
    if (
      !hasHarmony &&
      !isBreak &&
      !s.isDownbeat &&
      weight < 2.5 &&
      intensity < 0.35 &&
      !sound.event.isAccent
    )
      continue;
    if (
      !isTripleCandidate &&
      (s.width >= 2 ||
        weight < cost ||
        (distinct < 2 && !hasBacking && !(isVoiced && isLandmark))) &&
      !hasHarmony
    )
      continue;
    if (
      hasHarmony &&
      !isHarmonicAccent &&
      distinct === 1 &&
      ((!isPeak && !onBeat(sound.event) && !sound.event.isAccent) ||
        (!isExpert &&
          !(
            s.isDownbeat ||
            (isPeak && sound.power >= 0.86) ||
            (onBeat(sound.event) && sound.power >= 1.6)
          )))
    )
      continue;
    if (intensity < 0.26 && !isBreak && !sound.event.isAccent && !isPeak && !hasHarmony) continue;
    if (!isExpert && isFast && !isTripleCandidate && (!hasPulse || sound.power < 0.64)) continue;
    if (sound.power < 0.4 && !s.isDownbeat && !sound.event.isAccent) continue;
    accents.push({
      index: i,
      strike: s,
      weight,
      priority: weight + Number(isTripleCandidate) * 0.65,
      isTripleCandidate,
    });
  }
  const raised: Stroke[] = [];
  for (const { index: i, strike: s, isTripleCandidate, weight } of accents.toSorted(
    (a, b) => b.priority - a.priority,
  )) {
    const { timeMs: t, beat } = s;
    const isDriving = s.run >= 4;
    const hardSpacing = isDriving ? 0.7 : 0.96;
    const expertSpacing = isDriving ? 0.36 : 0.5;
    const gap = isExpert ? expertSpacing : hardSpacing;
    const near = raised.filter((o) => getDistance(o.timeMs, t) < beat * 3.6);
    const isPeak = s.scene.energy >= 0.65 && (s.sound.event.intensity ?? 0) > 0.55;
    if (
      near.some((o) => getDistance(o.timeMs, t) < beat * gap) &&
      weight < (isExpert ? 3.5 : 4.0) - Number(isPeak) * 0.48
    )
      continue;
    const spacing = isExpert ? 1.98 : 3.8;
    const isTriple =
      isTripleCandidate &&
      !near.some(
        (o) => o.width === 3 && getDistance(o.timeMs, t) < beat * (spacing - Number(isPeak) * 0.65),
      );
    const prior = rows[i - 1],
      next = rows[i + 1];
    if (!isExpert && s.width === 1 && (prior?.width === 2 || next?.width === 2) && weight < 3.35)
      continue;
    if (
      s.width === 1 &&
      prior &&
      next &&
      prior.width >= 2 &&
      next.width >= 2 &&
      weight < 3.7 - Number(isPeak) * 0.38 &&
      !s.isDownbeat
    )
      continue;
    const width = isTriple ? 3 : 2;
    const old = s.width;
    while (s.width < width && canExpand(times, t, d)) {
      s.width++;
      times.push(t);
    }
    if (s.width > old) raised.push(s);
  }
}

export function playVoicings(rows: readonly Stroke[], k: LaneCount, d: Upper): void {
  if (!rows.some((row) => row.sound.tones)) return;
  const gesture = planFingers(rows, k, d);
  const times = rows.flatMap((row) => Array<number>(row.width).fill(row.timeMs));
  const isExpert = d === 'expert';
  const offers = [];
  for (const [i, s] of rows.entries()) {
    if (
      s.isLocked ||
      isExposed(s) ||
      s.exchange >= 0 ||
      !s.sound.tones ||
      s.sound.tones <= s.width ||
      (gesture[i]?.motion !== 'free' && gesture[i]?.motion !== 'swing')
    )
      continue;
    const prominent = s.layers.filter((a) => a.audibilityDb >= -18 && a.confidence >= 0.39);
    if (!prominent.some((a) => a.voice === 'vocal') || !prominent.some((a) => a.voice === 'melody'))
      continue;
    const before = rows[i - 1],
      after = rows[i + 1];
    const { timeMs: t, beat, sound, scene } = s;
    const gap = t - (before?.timeMs ?? -Infinity);
    const next = (after?.timeMs ?? Infinity) - t;
    const isStrong =
      onBeat(sound.event) || sound.event.isAccent || s.isDownbeat || !!sound.touch?.isEntrance;
    const isPeak = s.emphasis >= Math.max(before?.emphasis ?? 0, after?.emphasis ?? 0);
    const isArrival =
      (i > 0 && ['climb', 'descent', 'cross'].includes(gesture[i - 1]?.motion ?? 'free')) ||
      before?.scene !== scene ||
      after?.scene !== scene ||
      gap > beat ||
      next > beat;
    if (!isStrong && !isPeak && !isArrival) continue;
    if (sound.power < 0.5 || Math.min(gap, next) < (isExpert ? 112 : 162)) continue;
    const score =
      s.emphasis +
      Number(isArrival) * 0.65 +
      Number(isStrong) * 0.44 +
      Number(isPeak) * 0.35 +
      Number(s.isDownbeat) * 0.32;
    if (score < (isExpert ? 2.65 : 3.16)) continue;
    const canSpread =
      sound.tones === 3 &&
      Math.min(gap, next) >= (isExpert ? 138 : 190) &&
      (isArrival || isPeak || s.isDownbeat || (isExpert && isStrong)) &&
      score >= (isExpert ? 3.04 : 3.55);
    if (
      !canSpread &&
      (s.width === 2 || (!isExpert && (before?.width === 2 || after?.width === 2) && !s.isDownbeat))
    )
      continue;
    offers.push({
      s,
      score,
      canSpread,
    });
  }
  for (const { s, canSpread } of offers.toSorted(
    (a, b) => Number(b.canSpread) - Number(a.canSpread) || b.score - a.score,
  )) {
    const near = rows.filter(
      (r) =>
        r !== s &&
        r.width >= 2 &&
        getDistance(r.timeMs, s.timeMs) < s.beat * (isExpert ? 1.55 : 3.25),
    );
    const width = canSpread && !near.some((r) => r.width === 3) ? 3 : 2;
    if (
      width === 2 &&
      near.some((r) => getDistance(r.timeMs, s.timeMs) < s.beat * (isExpert ? 0.52 : 0.88))
    )
      continue;
    while (s.width < width && canExpand(times, s.timeMs, d)) {
      times.push(s.timeMs);
      s.width++;
    }
  }
}

export function addTutti(rows: readonly Stroke[], d: Upper) {
  if (d !== 'expert') return;
  const times = rows.flatMap((s) => Array<number>(s.width).fill(s.timeMs));
  for (const [i, s] of rows.entries()) {
    const x = s.sound.touch;
    if (!x || s.width !== 3 || s.isLocked || s.exchange >= 0) continue;
    if (x.level < 0.66 || s.sound.alignment < 0.45 || s.sound.power < 1.1 || !x.isPeak) continue;
    if (!s.isDownbeat && !x.isEntrance && !x.isBoundary && x.rise < 0.14) continue;
    const loud = new Set(
      s.layers.filter((a) => a.audibilityDb >= -18 && a.confidence >= 0.4).map((a) => a.voice),
    );
    if (
      !loud.has('bass') ||
      !loud.has('melody') ||
      !loud.has('vocal') ||
      !(loud.has('kick') || loud.has('snare') || loud.has('tom'))
    )
      continue;
    const t = s.timeMs;
    if (t - (rows[i - 1]?.timeMs ?? -Infinity) < 240 || (rows[i + 1]?.timeMs ?? Infinity) - t < 230)
      continue;
    if (
      rows.some(
        (o) =>
          o !== s &&
          getDistance(o.timeMs, t) < s.beat * 3.6 &&
          (o.width === 4 || (o.width === 3 && o.emphasis > s.emphasis)),
      )
    )
      continue;
    if (!canExpand(times, t, d)) continue;
    s.width = 4;
    times.push(t);
  }
}

export function carveAccents(rows: readonly Stroke[], d: Upper) {
  const isHard = d === 'hard';
  const accents = rows.map((s) => {
    const witness = s.layers.filter(
      (a) =>
        a.voice !== 'hat' && a.voice !== 'cymbal' && a.audibilityDb >= -14 && a.confidence >= 0.5,
    );

    return (
      Math.min(2, s.sound.power) * 0.68 +
      0.3 * s.emphasis +
      Number(s.sound.event.isAccent) * 0.32 +
      Number(onBeat(s.sound.event)) * 0.27 +
      Number(s.isDownbeat) * 0.39 +
      Number(!!s.sound.touch?.isEntrance) * 0.57 +
      Number(s.sound.touch?.isPeak) * 0.31 +
      Math.min(3, witness.length) * 0.12
    );
  });
  const chords = rows.map((r) => r.width > 1);
  const themes = new Map<string, Stroke>();
  const voiced = (s: Stroke) =>
    s.layers.filter((a) => a.audibilityDb >= -18 && a.confidence >= 0.42).map((a) => a.voice);

  for (const [i, s] of rows.entries()) {
    const x = s.sound.touch;
    const origin = s.sound.hook ? themes.get(s.sound.hook) : undefined;
    if (s.sound.hook && !origin) themes.set(s.sound.hook, s);
    if (!x || s.isLocked || s.exchange >= 0 || s.width !== 2 || s.isDownbeat || x.isEntrance)
      continue;
    if (
      origin &&
      !s.sound.event.isAccent &&
      !s.sound.hasHarmony &&
      !x.isPeak &&
      (s.sound.power < origin.sound.power * 0.8 ||
        x.level < (origin.sound.touch?.level ?? 0) - 0.14)
    ) {
      const earlier = voiced(origin),
        current = voiced(s);
      if (earlier.length > current.length && current.some((a) => earlier.includes(a))) {
        s.width = 1;
        continue;
      }
    }
    const t = s.timeMs;
    const range = clamp(s.beat * 1.56, 470, 930);
    const flank = (step: number) => {
      let max = 0;
      for (let j = i + step; j >= 0 && j < rows.length; j += step) {
        const other = rows[j];
        if (!other || getDistance(t, other.timeMs) > range || !chords[j]) break;
        max = Math.max(max, accents[j] ?? 0);
      }
      return max;
    };
    const before = flank(-1),
      after = flank(1);
    if (!before && !after) continue;
    const level = accents[i] ?? 0;
    const peak = Math.max(before, after);
    const isLinked = before > 0 && after > 0;
    const isOffbeat = !onBeat(s.sound.event) && !s.sound.event.isAccent;
    const isLight = x.isBacking || x.shape === 'legato' || x.shape === 'contour';
    const lift = peak - level;
    const hasWeight =
      s.sound.power >= 1.12 || x.rise > 0.18 || (s.sound.event.isAccent && s.sound.power >= 0.79);
    const hasRoom = !chords[i - 2] && !chords[i + 2];
    const hasVoice =
      s.layers.filter((a) => a.pitchMidi !== null && a.audibilityDb >= -16 && a.confidence >= 0.45)
        .length >= 2;
    const contrast = Number(hasWeight) * 0.4 + Number(hasRoom) * 0.38 + Number(hasVoice) * 0.36;
    const threshold =
      (isHard ? 0.49 : 0.82) - Number(isOffbeat) * 0.18 - Number(isLight) * 0.15 + contrast;
    if (isLinked && lift > threshold && !x.isPeak) s.width = 1;
    else if (isOffbeat && !x.isPeak && level < (isHard ? 1.62 : 1.29) && lift > 0.54 + contrast)
      s.width = 1;
  }
}
