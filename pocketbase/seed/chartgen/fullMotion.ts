import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import { DIFFICULTY_POLICY, LAYER_GROUPS, REVIEW } from './chartPolicy.js';
import { findHand, mirrorLane } from './laneAssignment.js';
import { endMs, laneOf, tap, type Gesture, type Stroke } from './performanceMotion.js';

// Inside each group identify the part being played, its pitch direction and
// rhythmic contour. Keyed by sound, never by the track identifier.
function contour(a: Stroke, b: Stroke): number {
  const x = a.attack.pitchMidi,
    y = b.attack.pitchMidi;
  return a.attack.voice === b.attack.voice && x !== null && y !== null ? Math.sign(y - x) : 0;
}
function signature(group: readonly Stroke[]): string {
  return group
    .map((n, i) => {
      const prev = group[i - 1];
      const units = prev
        ? Math.round(((n.timeMs - prev.timeMs) * 4) / (prev.event.beatIntervalMs ?? 450))
        : 0;
      const direction = prev ? contour(prev, n) : 0;
      return [n.attack.voice, units, direction].join(':');
    })
    .join('/');
}

const reachMs: Record<Difficulty, number> = {
  easy: 320,
  normal: 225,
  hard: 185,
  expert: 180,
};
export const handOf = (keyCount: LaneCount, lane: number): number => {
  const hand = findHand(keyCount, lane);
  if (hand === 'center') return 0;
  return hand === 'left' ? -1 : 1;
};

export function effort(
  chart: Chart,
  notes: readonly Note[],
  at: number,
  lane: number,
  beat: number,
): number | null {
  const { laneCount, difficulty } = chart;
  const hand = handOf(laneCount, lane);
  let cost = 0;
  for (const n of notes) {
    if (n.timeMs === at) continue;
    const gap = n.timeMs < at ? at - endMs(n) : n.timeMs - at;
    if (gap < 0) return null;
    if (hand !== handOf(laneCount, n.lane)) continue;
    if (n.lane === lane) {
      if (gap < Math.max(REVIEW.fastJackMs, DIFFICULTY_POLICY[difficulty].minSameLaneGapMs))
        return null;
      if (gap < Math.max(300, beat)) cost += 3.8;
    } else if (gap < reachMs[difficulty]) return null;
    else if (gap < 245) cost += 0.65;
  }
  return cost;
}

type Path = readonly number[];
const vocabulary = new Map<string, Path[]>();
function shapes(keyCount: LaneCount, length: number): Path[] {
  const id = [keyCount, length].join('.');
  const known = vocabulary.get(id);
  if (known) return known;
  const patterns: Path[] = [];
  const keys = getLanes(keyCount);
  function append(path: Path): void {
    if (path.length === length) {
      patterns.push(path);
      return;
    }
    for (const k of keys) {
      if (path.at(-1) === k) continue;
      const prev = path.at(-1),
        earlier = path.at(-2);
      if (
        prev !== undefined &&
        earlier !== undefined &&
        handOf(keyCount, k) === handOf(keyCount, prev) &&
        handOf(keyCount, k) === handOf(keyCount, earlier)
      )
        continue;
      append([...path, k]);
    }
  }
  append([]);
  vocabulary.set(id, patterns);
  return patterns;
}

function describeShape(keys: Path, keyCount: LaneCount): Gesture['kind'] {
  const dir = keys.slice(1).map((key, i) => Math.sign(key - (keys[i] ?? key)));
  if (keys.length >= 3 && new Set(dir).size === 1) return 'sweep';
  if (new Set(keys).size < keys.length) return 'anchor';
  if (keys.slice(1).every((k, i) => handOf(keyCount, k) !== handOf(keyCount, keys[i] ?? k)))
    return 'roll';
  return 'turn';
}

interface Cell {
  readonly start: number;
  readonly notes: readonly Stroke[];
  readonly cue: string;
  readonly priority: number;
}

function cells(steps: readonly Stroke[], fixed: ReadonlySet<Stroke>, chart: Chart): Cell[] {
  const result: Cell[] = [];
  const { difficulty } = chart;
  const used = new Map<string, number>();
  let pos = 0;
  const free = (s: Stroke): boolean => !s.isFixed && !fixed.has(s) && s.notes.length === 1;
  while (pos < steps.length) {
    const first = steps[pos];
    if (!first || !free(first)) {
      pos++;
      continue;
    }
    const group = [first];
    const desired = difficulty === 'easy' ? 3 : 4;
    while (group.length < desired) {
      const next = steps[pos + group.length],
        last = group.at(-1);
      if (!next || !last || !free(next) || next.phrase !== first.phrase) break;
      const gap = next.timeMs - last.timeMs;
      if (gap > (last.event.beatIntervalMs ?? 500) * (difficulty === 'easy' ? 2.6 : 1.8)) break;
      if (group.length >= 2 && next.event.bar !== last.event.bar && next.event.isAccent) break;
      group.push(next);
    }
    if (group.length >= 2) {
      const cue = signature(group);
      used.set(cue, (used.get(cue) ?? 0) + 1);
      const detail = group.filter((n) => n.attack.pitchMidi !== null || n.event.isAccent).length;
      result.push({
        start: pos,
        notes: group,
        cue,
        priority: first.phrase.energy + group.length * 0.33 + detail * 0.23,
      });
    }
    pos += group.length;
  }
  const priority = new Map<string, number>();
  for (const c of result) {
    const weight = c.priority + Math.min(2, (used.get(c.cue) ?? 1) - 1) * 0.72;
    priority.set(c.cue, Math.max(weight, priority.get(c.cue) ?? 0));
  }
  return result.toSorted(
    (a, b) => (priority.get(b.cue) ?? 0) - (priority.get(a.cue) ?? 0) || a.start - b.start,
  );
}

function pitchRegisters(steps: readonly Stroke[]) {
  const parts = new Map<string, number[]>();
  for (const s of steps) {
    const { voice, pitchMidi } = s.attack;
    if (pitchMidi === null) continue;
    const values = parts.get(voice) ?? [];
    values.push(pitchMidi);
    parts.set(voice, values);
  }
  return (s: Stroke): number => {
    const values = parts.get(s.attack.voice) ?? [];
    const v = s.attack.pitchMidi;
    if (v === null || values.length < 4) return 0.5;
    return (
      values.reduce((sum, x) => sum + Number(x < v) + 0.5 * Number(v === x), 0) / values.length
    );
  };
}

// Learn an instrument's landing fingers and characteristic transitions
// from this arrangement. The same sound can lead with a different hand
// on another song. Count accented events twice and smooth rare voices.
function phrasing(steps: readonly Stroke[], lanes: LaneCount) {
  const touches = new Map<string, number[]>();
  const edges = Array.from({ length: lanes }, () => Array<number>(lanes).fill(0));
  let weight = 0;
  for (const [i, s] of steps.entries()) {
    if (s.notes.length !== 1 || s.isPickup) continue;
    const prev = steps[i - 1];
    const key = laneOf(s);
    const part = s.attack.voice;
    const count = touches.get(part) ?? Array<number>(lanes).fill(0);
    const emphasis = s.event.isAccent ? 2 : 1;
    count[key] = (count[key] ?? 0) + emphasis;
    touches.set(part, count);
    if (
      prev?.notes.length !== 1 ||
      prev.phrase !== s.phrase ||
      s.timeMs - prev.timeMs > (s.event.beatIntervalMs ?? 450) * 2.6
    )
      continue;
    const row = requireDefined(edges[laneOf(prev)], 'Missing lead finger');
    row[key] = (row[key] ?? 0) + emphasis;
    weight += emphasis;
  }
  const expected = weight / (lanes * (lanes - 1));
  const transition = edges.map((row) =>
    row.map((n) => Math.min(2.6, (n - expected) / (expected + 1.5))),
  );
  const voice = (s: Stroke, key: number): number => {
    const count = touches.get(s.attack.voice);
    if (!count) return 0;
    const average = count.reduce((a, b) => a + b, 0) / lanes;
    return Math.min(1.8, ((count[key] ?? 0) - average) / (average + 2));
  };
  return {
    transition,
    voice,
  };
}

const motionShare: Record<Difficulty, number> = {
  easy: 0.43,
  normal: 0.51,
  hard: 0.56,
  expert: 0.62,
};
export function voiceMotions(
  steps: Stroke[],
  fixed: ReadonlySet<Stroke>,
  chart: Chart,
  mode: 'full' | 'light' | 'fingers',
): Gesture[] {
  const { laneCount: keyCount, difficulty } = chart;
  const isLight = mode !== 'full';
  const { transition, voice } = phrasing(steps, keyCount);
  const isEasy = difficulty === 'easy',
    isSimple = isEasy || difficulty === 'normal';
  const keys = getLanes(keyCount);
  const hand = keys.map((k) => handOf(keyCount, k));
  const gestures: Gesture[] = [];
  const originals = new Map<string, Gesture>();
  const recent = new Map<string, number>();
  // On four keys, compact turns and rolls can otherwise crowd out all
  // other figures. Leave room for the rest of the arrangement.
  const cycles = new Map<string, number>();
  if (keyCount === 4 && !isSimple) {
    for (let i = 3; i < steps.length; i++) {
      const span = steps.slice(i - 3, i + 1);
      if (span.some((n) => n.notes.length !== 1)) continue;
      const key = span.map(laneOf).join('');
      cycles.set(key, (cycles.get(key) ?? 0) + 1);
    }
  }
  const register = pitchRegisters(steps);
  const hits = steps.flatMap((s) => s.notes);
  const counts = keys.map((k) => hits.filter((n) => n.lane === k).length);
  let skew = hits.reduce((sum, n) => sum + handOf(keyCount, n.lane), 0);
  let budget = Math.ceil(steps.length * motionShare[difficulty] * (isLight ? 0.42 : 1));
  const perBar = new Map<number, number>();
  for (const { notes: group, start, cue } of cells(steps, fixed, chart)) {
    if (budget <= 0) break;
    const first = requireDefined(group[0], 'Missing first attack');
    if ((perBar.get(first.event.bar) ?? 0) >= (isSimple ? 1 : 2)) continue;
    const prev = steps.slice(Math.max(0, start - 7), start).flatMap((s) => s.notes);
    const next = steps
      .slice(start + group.length, start + group.length + 7)
      .flatMap((s) => s.notes);
    const edges = [...prev, ...next];
    const existing = group.map(laneOf);
    const source = originals.get(cue);
    const mirrored = source?.lanes.map((l) => mirrorLane(keyCount, l));
    const originalBalance = existing.reduce((v, l) => v + handOf(keyCount, l), 0);
    const times = group.map((s) => s.timeMs);
    const edge = (i: number): number => {
      const step = steps[i];
      return step?.notes.length === 1 ? laneOf(step) : -1;
    };
    const entry = [edge(start - 2), edge(start - 1)];
    const exit = [edge(start + group.length), edge(start + group.length + 1)];
    const inputs = group.map((s, i) => {
      const prior = group[i - 1],
        pitch = register(s);
      const direction = prior ? contour(prior, s) : 0;
      const delta = prior ? s.timeMs - prior.timeMs : Infinity;
      const isBass = LAYER_GROUPS[s.attack.voice] === 'bass' || s.attack.voice === 'kick';
      const isDown = s.event.position.kind === 'grid' && s.event.position.division === 'downbeat';
      const beat = s.event.beatIntervalMs ?? 450;
      const weights = keys.map((k) => {
        const reach = effort(chart, edges, s.timeMs, k, beat);
        if (reach === null || (mode === 'fingers' && hand[k] !== hand[existing[i] ?? -1]))
          return -Infinity;
        const isOuter = k === 0 || k === keyCount - 1;
        const isCenter = hand[k] === 0;
        const emphasis = Number(isDown) + Number(s.event.isAccent) + Number(isBass);
        const balance =
          (hits.length / keyCount - (counts[k] ?? 0)) / Math.max(1, hits.length / keyCount);
        let v = balance * 1.2 - reach + 2.55 * voice(s, k);
        if (isCenter) v += emphasis * 0.93 - 1.4;
        if (isOuter) v += emphasis * 0.32 - (isEasy ? 0.56 : 0.07);
        if (s.attack.pitchMidi !== null)
          v -= getDistance(pitch, k / (keyCount - 1)) * (isEasy ? 1.8 : 1.25);
        if (isBass && k < keyCount / 2) v += 0.48;
        if (s.attack.voice === 'snare' && k >= keyCount / 2) v += 0.54;
        if (existing[i] === k) v += 0.14;
        return v;
      });
      return {
        weights,
        direction,
        delta,
        beat,
      };
    });
    let best: Path | undefined;
    let bestValue = -Infinity;
    let picked: Gesture['kind'] | undefined;
    for (const path of shapes(keyCount, group.length)) {
      let total = 0,
        shift = 0;
      for (const [i, k] of path.entries()) {
        const info = inputs[i];
        if (!info) {
          total = -Infinity;
          break;
        }
        const gain = info.weights[k] ?? -Infinity;
        if (!Number.isFinite(gain)) {
          total = -Infinity;
          break;
        }
        total += gain;
        shift += hand[k] ?? 0;
        const last = path[i - 1];
        if (last === undefined) continue;
        const jump = getDistance(k, last);
        total += (keyCount === 4 ? 2.22 : 1.61) * (transition[last]?.[k] ?? 0);
        if (hand[k] === hand[last]) {
          if (info.delta < reachMs[difficulty]) {
            total = -Infinity;
            break;
          }
          total -= isEasy ? 0.45 : 0.17;
        }
        if (isEasy && jump >= 3) total -= 1.25;
        if (info.direction !== 0) total += Math.sign(k - last) === info.direction ? 1.12 : -0.95;
        if (info.delta < info.beat * 0.6 && hand[k] !== hand[last]) total += 0.7;
        if (k === path[i - 2] || k === path[i - 3]) {
          const previous = k === path[i - 2] ? i - 2 : i - 3;
          const span = (times[i] ?? 0) - (times[previous] ?? 0);
          if (span < Math.max(200, DIFFICULTY_POLICY[difficulty].minSameLaneGapMs)) {
            total = -Infinity;
            break;
          }
          if (span < Math.max(300, info.beat)) total -= 3.5;
        }
      }
      if (!Number.isFinite(total)) continue;
      const delta = shift - originalBalance;
      if (isLight && delta !== 0) continue;
      const projected = skew + delta;
      if (
        getDistance(projected, 0) > Math.max(getDistance(skew, 0), Math.max(1, hits.length * 0.04))
      )
        continue;
      total -= 0.73 * getDistance(projected, 0);
      // Don't extend a two-finger trill across the boundary by accident.
      // Short musical returns below can still justify repeating one.
      const line = [...entry, ...path, ...exit];
      for (let i = 3; i < line.length; i++) {
        if (line[i] === line[i - 2] && line[i - 1] === line[i - 3]) total -= 4.8;
        if (keyCount === 4 && !isSimple) {
          // A fast roll still wins when spacing demands it. At slower
          // tempos avoid repeating a full alternating four-finger cycle.
          const window = line.slice(i - 3, i + 1);
          total -= Math.min(2.5, (cycles.get(window.join('')) ?? 0) * 0.24);
          if (
            !window.includes(-1) &&
            new Set(window).size === 4 &&
            window.slice(1).every((k, j) => hand[k] !== hand[window[j] ?? -1])
          )
            total -= 2.55;
        }
      }
      const key = path.join('');
      const isCopy = source?.lanes.join('') === key;
      const isMirror = mirrored?.join('') === key;
      if (isCopy || isMirror) total += isCopy ? 9 : 8.4;
      else total -= 1.42 * (recent.get(key) ?? 0);
      if (total <= bestValue) continue;
      best = path;
      bestValue = total;
      picked = undefined;
      if (isCopy) picked = 'echo';
      else if (isMirror) picked = 'mirror';
    }
    if (!best) continue;
    const isChanged = best.some((lane, i) => lane !== existing[i]);
    const selected: Gesture = {
      kind: picked ?? describeShape(best, keyCount),
      timesMs: times,
      lanes: best,
      fromMs: picked ? (source?.timesMs[0] ?? null) : null,
    };
    if (!source) originals.set(cue, selected);
    recent.set(best.join(''), (recent.get(best.join('')) ?? 0) + 1);
    if (!isChanged) continue;
    for (const [i, lane] of best.entries()) {
      const s = requireDefined(group[i], 'Missing musical gesture');
      const old = laneOf(s);
      skew += handOf(keyCount, lane) - handOf(keyCount, old);
      counts[old] = (counts[old] ?? 0) - 1;
      counts[lane] = (counts[lane] ?? 0) + 1;
      s.notes = [tap(s.timeMs, lane)];
    }
    budget -= group.length;
    perBar.set(first.event.bar, (perBar.get(first.event.bar) ?? 0) + 1);
    gestures.push(selected);
  }
  return gestures;
}

// When a repeated phrase or a hold leaves only isolated taps, give a
// recurring voice a landing finger without changing the player's hand.
export function voiceAnchors(steps: Stroke[], fixed: ReadonlySet<Stroke>, chart: Chart): Gesture[] {
  const { laneCount } = chart;
  const register = pitchRegisters(steps);
  const keys = getLanes(laneCount);
  const gestures: Gesture[] = [];
  const rank = (s: Stroke): number => Number(s.event.isAccent) + s.phrase.energy + s.strength;
  const open = steps.filter((s) => !s.isFixed && !fixed.has(s) && s.notes.length === 1);
  const placed = new Set<number>();
  for (const s of open.toSorted((a, b) => rank(b) - rank(a))) {
    if (placed.has(s.event.bar)) continue;
    const k = laneOf(s);
    const beat = s.event.beatIntervalMs ?? 450;
    const near = steps
      .filter((n) => getDistance(n.timeMs, s.timeMs) < Math.max(800, beat))
      .flatMap((n) => n.notes);
    const hand = handOf(laneCount, k);
    const pitch = register(s);
    const unpitched = s.event.isAccent ? (hand + 1) / 2 : 0.5;
    const landing = s.attack.pitchMidi === null ? unpitched : pitch;
    const distance = (lane: number): number => getDistance(landing, lane / (laneCount - 1));
    const lane = keys
      .filter(
        (key) =>
          key !== k &&
          handOf(laneCount, key) === hand &&
          (effort(chart, near, s.timeMs, key, beat) ?? Infinity) < 1 &&
          !near.some((n) => n.lane === key && getDistance(s.timeMs, n.timeMs) < 420),
      )
      .toSorted((a, b) => distance(a) - distance(b))[0];
    if (lane === undefined) continue;
    s.notes = [tap(s.timeMs, lane)];
    gestures.push({
      kind: 'anchor',
      timesMs: [s.timeMs],
      lanes: [lane],
      fromMs: null,
    });
    placed.add(s.event.bar);
    if (gestures.length >= Math.ceil(steps.length * 0.085)) break;
  }
  return gestures;
}
