import { hasElapsed } from '../../../src/time.js';
import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance } from '../../../src/range.js';
import type { Note } from '../../../src/rhythm/types.js';
import type { ChartEvent, EventAttack } from './beatGrid.js';
import { REVIEW } from './chartPolicy.js';
import type { Phrase } from './phrasePlan.js';

export interface Stroke {
  readonly timeMs: number;
  readonly event: ChartEvent;
  readonly phrase: Phrase;
  readonly attack: EventAttack;
  readonly strength: number;
  readonly isFixed: boolean;
  readonly isPickup: boolean;
  notes: readonly Note[];
}

export interface Gesture {
  readonly kind: 'sweep' | 'roll' | 'turn' | 'anchor' | 'echo' | 'mirror' | 'reprise';
  readonly timesMs: readonly number[];
  readonly lanes: readonly number[];
  readonly fromMs: number | null;
}

type Shape = Gesture['kind'];
interface Route {
  readonly shape: Shape;
  readonly lanes: readonly number[];
}
const KEYS = [0, 1, 2, 3];
export const side = (lane: number): number => (lane < 2 ? -1 : 1);
export const laneOf = (step: Stroke): number =>
  requireDefined(step.notes[0], 'Missing finger').lane;
export const tap = (timeMs: number, lane: number): Note => ({
  type: 'tap',
  timeMs,
  lane,
});
export const endMs = (note: Note): number => (note.type === 'hold' ? note.endTimeMs : note.timeMs);

// Check both seams of an edit, including releases just outside the cell.
export function assessReach(
  nearby: readonly Note[],
  timeMs: number,
  lane: number,
  comfortMs: number,
  isDouble: boolean,
): number | null {
  let cost = 0;
  for (const note of nearby) {
    if (note.timeMs === timeMs || side(note.lane) !== side(lane)) continue;
    const gap = note.timeMs < timeMs ? timeMs - endMs(note) : note.timeMs - timeMs;
    if (gap < (isDouble ? 145 : 180)) return null;
    if (note.lane === lane) {
      if (gap < REVIEW.fastJackMs) return null;
      if (gap < comfortMs) cost += gap < 270 ? 7 : 4.6;
    } else if (gap < 225) cost += 0.3;
  }
  return cost;
}

// Enumerate short playable figures. Pitch, voices, rhythm and the player's
// entry and exit fingers decide their direction and shape.
function routes(length: number): Route[] {
  const choices: Route[] = [];
  for (const a of KEYS)
    for (const b of KEYS)
      for (const c of KEYS) {
        if (a === b || b === c) continue;
        for (const d of length === 3 ? [null] : KEYS) {
          if (d === c) continue;
          const lanes = d === null ? [a, b, c] : [a, b, c, d];
          if (new Set(lanes).size < 3) continue;
          const isLinear =
            (a < b && b < c && (d === null || c < d)) || (a > b && b > c && (d === null || c > d));
          const isAlternating =
            side(a) !== side(b) && side(b) !== side(c) && (d === null || side(c) !== side(d));
          const isAnchor = a === c || b === d;
          let shape: Shape = 'turn';
          if (isAlternating) shape = 'roll';
          if (isLinear) shape = 'sweep';
          if (isAnchor) shape = 'anchor';
          choices.push({
            shape,
            lanes,
          });
        }
      }
  return choices;
}
const FOURS = routes(4);
const THREES = routes(3);

function describeCell(group: readonly Stroke[]) {
  const first = requireDefined(group[0], 'Empty group');
  const beat = first.event.beatIntervalMs ?? 400;
  const gaps = group
    .slice(1)
    .map((n, i) => n.timeMs - requireDefined(group[i], 'Missing step').timeMs);
  const voices = group.map((n) => n.attack.voice);
  const pitches = group.map((n) => n.attack.pitchMidi);
  const direction = pitches.slice(1).map((v, i) => {
    const prev = pitches[i];
    return v === null || prev === null || prev === undefined || voices[i] !== voices[i + 1]
      ? 0
      : Math.sign(v - prev);
  });
  const repeated = voices.map(
    (v, i) =>
      i >= 2 &&
      v === voices[i - 2] &&
      (v !== voices[i - 1] ||
        v === 'kick' ||
        v === 'snare' ||
        (pitches[i] !== null && pitches[i] === pitches[i - 2])),
  );
  const signature = [
    voices.join('/'),
    gaps.map((t) => Math.round((t / beat) * 4)).join('/'),
    direction.join('/'),
  ].join('|');
  const isRun = Math.max(...gaps) <= Math.min(320, beat * 0.78);
  const hasAnchor = repeated.some(Boolean);
  const rising = direction.filter((d) => d !== 0);
  let preferred: Shape = 'turn';
  if (hasAnchor && isRun) preferred = 'anchor';
  else if (rising.length >= 2 && rising.every((d) => d === rising[0])) preferred = 'sweep';
  else if (
    isRun &&
    (first.phrase.lead === 'drums' || first.phrase.energy >= 0.67 || Math.min(...gaps) < 180)
  )
    preferred = 'roll';
  return {
    signature,
    gaps,
    direction,
    repeated,
    preferred,
    hasAnchor,
    isRun,
  };
}

// Count four-key figures across cell boundaries. Reserve intentional echoes
// for the same rhythmic cue, rather than rewarding every identical run.
function figureCounts(steps: readonly Stroke[]) {
  const counts = new Map<string, number>();
  const symbols = steps.map((s) => s.notes.map((n) => n.lane).join('+'));
  const keyAt = (i: number): string => symbols.slice(i, i + 4).join('.');
  const update = (from: number, to: number, amount: number): void => {
    for (let i = from; i <= to; i++) {
      const key = keyAt(i);
      counts.set(key, (counts.get(key) ?? 0) + amount);
    }
  };
  update(0, steps.length - 4, 1);
  return (index: number, length: number) => {
    const start = Math.max(0, index - 3);
    const end = Math.min(index + length - 1, steps.length - 4);
    update(start, end, -1);
    const place = (lanes: readonly number[]): void => {
      symbols.splice(index, length, ...lanes.map(String));
    };
    return {
      penalty(lanes: readonly number[]): number {
        place(lanes);
        let cost = 0;
        for (let i = start; i <= end; i++) cost += counts.get(keyAt(i)) ?? 0;
        return cost;
      },
      commit(lanes: readonly number[]): void {
        place(lanes);
        update(start, end, 1);
      },
    };
  };
}

// Match the direction already established by the returning section.
// Only the return may move. Never change a stroke another reprise relies on.
export function recallHook(
  steps: readonly Stroke[],
  links: ReadonlyMap<Stroke, Stroke>,
  comfortMs: number,
): Gesture[] {
  const sources = new Set(links.values());
  const result: Gesture[] = [];
  const direction = new Map<Phrase, number>();
  for (const [s, original] of links) {
    if (s.notes.length !== 1 || original.notes.length !== 1) continue;
    const lane = laneOf(s);
    const match = Number(lane === laneOf(original)) - Number(lane === 3 - laneOf(original));
    direction.set(s.phrase, (direction.get(s.phrase) ?? 0) + match);
  }
  for (const [i, s] of steps.entries()) {
    const original = links.get(s);
    if (
      !original ||
      s.isFixed ||
      s.notes.length !== 1 ||
      original.notes.length !== 1 ||
      sources.has(s)
    )
      continue;
    const isMirror = (direction.get(s.phrase) ?? 0) < 0;
    const lane = isMirror ? 3 - laneOf(original) : laneOf(original);
    if (lane === laneOf(s)) continue;
    // Only finish an audible repeating figure, not a coincidental isolated slot.
    const neighbours = steps
      .slice(Math.max(0, i - 3), i + 4)
      .filter((x) => x.phrase === s.phrase && x !== s && links.has(x));
    const strong = neighbours.filter((x) => {
      const peer = links.get(x);
      return (
        peer &&
        x.notes.length === 1 &&
        peer.notes.length === 1 &&
        laneOf(x) === (isMirror ? 3 - laneOf(peer) : laneOf(peer))
      );
    });
    if (strong.length < 2) continue;
    const nearby = steps.slice(Math.max(0, i - 10), i + 11).flatMap((x) => x.notes);
    const cost = assessReach(nearby, s.timeMs, lane, Math.max(300, comfortMs), false);
    if (cost === null || cost > 1) continue;
    s.notes = [tap(s.timeMs, lane)];
    result.push({
      kind: 'reprise',
      timesMs: [s.timeMs],
      lanes: [lane],
      fromMs: original.timeMs,
    });
  }
  return result;
}

function canJoin(previous: Stroke, step: Stroke): boolean {
  return (
    previous.event.bar === step.event.bar &&
    step.timeMs - previous.timeMs <= Math.min(470, (step.event.beatIntervalMs ?? 400) * 1.08)
  );
}

// Find repeated cells *before* dividing the remaining bar into runs. This
// keeps a pickup or a stray extra hit from moving a hook by one finger.
function findHooks(steps: readonly Stroke[], available: (s: Stroke) => boolean) {
  const occurrences = new Map<
    string,
    { index: number; length: number; bar: number; score: number }[]
  >();
  for (const [index, first] of steps.entries()) {
    if (!available(first)) continue;
    const group = [first];
    for (const step of steps.slice(index + 1, index + 4)) {
      if (!available(step) || !canJoin(requireDefined(group.at(-1), 'Missing head'), step)) break;
      group.push(step);
      if (group.length < 3) continue;
      const cell = describeCell(group);
      if (!cell.isRun && !group.some((s) => s.event.isAccent)) continue;
      const score =
        first.phrase.energy +
        group.length +
        Number(cell.hasAnchor) +
        group.filter((s) => s.event.isAccent).length +
        Math.max(...group.map((s) => s.strength));
      const refs = occurrences.get(cell.signature) ?? [];
      refs.push({
        index,
        length: group.length,
        bar: first.event.bar,
        score,
      });
      occurrences.set(cell.signature, refs);
    }
  }
  const priority = (refs: { score: number }[]): number =>
    Math.max(...refs.map((x) => x.score)) + Math.log1p(refs.length);
  const reserved = new Set<number>(),
    starts = new Map<number, number>();
  for (const refs of [...occurrences.values()]
    .filter((r) => r.length > 1)
    .toSorted((a, b) => priority(b) - priority(a))) {
    const bars = new Set<number>();
    const selected = refs
      .toSorted((a, b) => b.score - a.score)
      .filter((x) => {
        if (
          bars.has(x.bar) ||
          steps.slice(x.index, x.index + x.length).some((_, i) => reserved.has(x.index + i))
        )
          return false;
        bars.add(x.bar);
        return true;
      });
    if (selected.length < 2) continue;
    for (const { index, length } of selected) {
      starts.set(index, length);
      for (let i = index; i < index + length; i++) reserved.add(i);
    }
  }
  return starts;
}

// Learn the finger pairs already associated with this song's accents,
// repeated figures and emphasized changes of voice. Keep the pair available
// for similar attacks even when the rest of the phrase takes a new route.
function learnFingerPairs(steps: readonly Stroke[], locked: ReadonlySet<Stroke>) {
  let sameHand = 0,
    unhurried = 0;
  const table = new Map<string, number[]>();
  const pair = (a: number, b: number): number => 4 * Math.min(a, b) + Math.max(a, b);
  const cue = (a: Stroke, b: Stroke): string => {
    const x = a.attack.voice,
      y = b.attack.voice;
    if (x === y) return x;
    return [x, y].toSorted().join('/');
  };
  for (const [i, b] of steps.entries()) {
    const a = steps[i - 1];
    if (
      a?.notes.length !== 1 ||
      b.notes.length !== 1 ||
      b.timeMs - a.timeMs > (b.event.beatIntervalMs ?? 500)
    )
      continue;
    const k = pair(laneOf(a), laneOf(b));
    if (laneOf(a) === laneOf(b)) continue;
    if (hasElapsed(a.timeMs, b.timeMs, 180)) {
      unhurried++;
      if (side(laneOf(a)) === side(laneOf(b))) sameHand++;
    }
    const weight = (locked.has(b) ? 2 : 1) + (b.event.isAccent ? 1 : 0) + b.phrase.energy;
    for (const label of ['all', cue(a, b)]) {
      const counts = table.get(label) ?? Array<number>(16).fill(0);
      counts[k] = (counts[k] ?? 0) + weight;
      table.set(label, counts);
    }
  }
  const ranks = new Map<string, number[]>();
  for (const [label, counts] of table) {
    const total = counts.reduce((sum, x) => sum + x, 0);
    if (total < 10) continue;
    const mean = total / 6;
    const spread = Math.max(...counts) - mean;
    ranks.set(
      label,
      counts.map((x) => (x - mean) / Math.max(1, spread)),
    );
  }
  // Estimate whether this track alternates hands or favours short lateral
  // phrases. Ignore gaps where alternating is already a physical constraint.
  const lateral = unhurried < 12 ? 0 : clamp((sameHand / unhurried - 0.21) * 24, -2, 3);
  return (a: Stroke, b: Stroke, prev: number, lane: number): number => {
    const k = pair(prev, lane);
    return (
      (ranks.get('all')?.[k] ?? 0) * 5 +
      (ranks.get(cue(a, b))?.[k] ?? 0) * 3 +
      (side(prev) === side(lane) ? lateral : 0)
    );
  };
}

export function choreograph(
  steps: readonly Stroke[],
  locked: ReadonlySet<Stroke>,
  comfortMs: number,
  isLight: boolean,
): Gesture[] {
  const memory = new Map<string, Gesture>();
  const figures = figureCounts(steps);
  const preference = isLight ? () => 0 : learnFingerPairs(steps, locked);
  const registers = steps
    .flatMap((n) => (n.attack.pitchMidi === null ? [] : [n.attack.pitchMidi]))
    .toSorted((a, b) => a - b);
  const median = registers[Math.floor(registers.length / 2)];
  const gestures: Gesture[] = [];
  let balance = steps.reduce((n, s) => n + s.notes.reduce((s0, t) => s0 + side(t.lane), 0), 0);
  const available = (s: Stroke): boolean => !s.isFixed && s.notes.length === 1 && !locked.has(s);
  const hooks = findHooks(steps, available);
  for (let index = 0; index <= steps.length - 3; index++) {
    const first = requireDefined(steps[index], 'Missing start');
    if (!available(first)) continue;
    const group = [first];
    const length = hooks.get(index) ?? 4;
    for (const step of steps.slice(index + 1, index + length)) {
      const previous = requireDefined(group.at(-1), 'Missing step');
      if (hooks.has(index + group.length) || !available(step) || !canJoin(previous, step)) break;
      group.push(step);
    }
    if (group.length < 3) continue;
    const cell = describeCell(group);
    const source = memory.get(cell.signature);

    const isHigh = first.phrase.energy >= 0.55;
    if (
      !source &&
      !hooks.has(index) &&
      !group.some((n) => n.isPickup) &&
      !(isHigh || cell.isRun || cell.hasAnchor)
    )
      continue;
    if (!isHigh && !source && first.phrase.energy <= 0.33 && !group.some((n) => n.event.isAccent))
      continue;
    const around = steps
      .slice(Math.max(0, index - 10), index)
      .concat(steps.slice(index + group.length, index + group.length + 10))
      .flatMap((n) => n.notes);
    const seams = group.map((n) =>
      KEYS.map((lane) =>
        assessReach(
          around,
          n.timeMs,
          lane,
          Math.max(300, comfortMs, n.event.beatIntervalMs ?? 0),
          false,
        ),
      ),
    );
    const initialBalance = group.reduce((n, s) => n + side(laneOf(s)), 0);
    const previous = gestures.at(-1);
    const old = group.map(laneOf);
    const usage = figures(index, group.length);
    let best: Gesture | undefined;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const route of group.length === 4 ? FOURS : THREES) {
      const { shape, lanes } = route;
      if (shape === 'anchor' && !cell.hasAnchor) continue;
      const isCopy = source && lanes.every((k, i) => k === source.lanes[i]);
      const isMirror = source && lanes.every((k, i) => 3 - k === source.lanes[i]);
      let score = shape === cell.preferred ? 3 : 0;
      let kind = shape;
      if (isCopy || isMirror) {
        score += isCopy ? 16 : 11;
        kind = isCopy ? 'echo' : 'mirror';
      }
      let skew = balance - initialBalance;
      let isValid = true;
      for (const [i, lane] of lanes.entries()) {
        const step = requireDefined(group[i], 'Missing group step');
        const cost = seams[i]?.[lane];
        if (cost === null || cost === undefined) {
          isValid = false;
          break;
        }
        skew += side(lane);
        score -= cost * 2;
        const prev = lanes[i - 1],
          prior = lanes[i - 2];
        if (prev !== undefined) {
          const gap = cell.gaps[i - 1] ?? 0;
          if (side(prev) === side(lane)) {
            if (gap < 180) {
              isValid = false;
              break;
            }
            if (gap < 230) score -= 0.6;
          }
          score += preference(requireDefined(group[i - 1], 'Missing prior'), step, prev, lane);
          const direction = cell.direction[i - 1] ?? 0;
          if (direction !== 0) score += Math.sign(lane - prev) === direction ? 2.5 : -3;
        }
        if (prior !== undefined) {
          if (lane === prior) {
            const span = step.timeMs - requireDefined(group[i - 2], 'Missing predecessor').timeMs;
            if (!cell.repeated[i] || span < Math.max(300, comfortMs)) {
              isValid = false;
              break;
            }
            score += span < (step.event.beatIntervalMs ?? 0) ? -3 : 1.5;
          }
          if (side(lane) === side(prior) && prev !== undefined && side(prev) === side(lane)) {
            isValid = false;
            break;
          }
        }
        if (i === 3 && lanes[0] === lane && step.timeMs - first.timeMs < Math.max(300, comfortMs)) {
          isValid = false;
          break;
        }
        const isOuter = lane === 0 || lane === 3;
        if (step.event.isAccent || step.attack.voice === 'kick') score += isOuter ? 1.1 : -0.6;
        if (step.attack.voice === 'snare') score += isOuter ? -0.4 : 0.65;
        if (step.attack.voice === 'bass') score += lane < 2 ? 0.9 : -0.6;
        const pitch = step.attack.pitchMidi;
        if (pitch !== null && median !== undefined && getDistance(pitch, median) >= 2)
          score += Math.sign(pitch - median) === side(lane) ? 0.85 : -0.85;
        if (lane === old[i]) score += 0.24;
      }
      if (!isValid) continue;
      const priorStep = steps[index - 1],
        nextStep = steps[index + group.length];
      const lastStep = requireDefined(group.at(-1), 'Missing step');
      if (
        priorStep?.notes.length === 1 &&
        first.timeMs - priorStep.timeMs < (first.event.beatIntervalMs ?? 500)
      )
        score += preference(
          priorStep,
          first,
          laneOf(priorStep),
          requireDefined(lanes[0], 'Missing lane'),
        );
      if (
        nextStep?.notes.length === 1 &&
        nextStep.timeMs - lastStep.timeMs < (lastStep.event.beatIntervalMs ?? 500)
      )
        score += preference(
          lastStep,
          nextStep,
          requireDefined(lanes.at(-1), 'Missing lane'),
          laneOf(nextStep),
        );
      if (!isCopy && previous && lanes.every((k, i) => k === previous.lanes[i])) score -= 4;
      if (!source && shape === previous?.kind) score -= 1.4;
      if (!isCopy && !isMirror) score -= usage.penalty(lanes);
      score -= 1.9 * getDistance(skew, 0);
      if (score > bestScore) {
        bestScore = score;
        best = {
          kind,
          lanes,
          timesMs: group.map((n) => n.timeMs),
          fromMs: isCopy || isMirror ? (source.timesMs[0] ?? null) : null,
        };
      }
    }
    usage.commit(best?.lanes ?? old);
    if (!best) continue;
    if (!source) memory.set(cell.signature, best);
    index += group.length - 1;
    if (best.lanes.every((lane, i) => lane === old[i])) continue;
    balance -= initialBalance;
    for (const [i, lane] of best.lanes.entries()) {
      const n = requireDefined(group[i], 'Missing stroke');
      n.notes = [tap(n.timeMs, lane)];
      balance += side(lane);
    }
    gestures.push(best);
  }
  return gestures;
}
