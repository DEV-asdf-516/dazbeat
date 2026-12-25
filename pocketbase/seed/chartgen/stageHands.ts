import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { DifficultyLimits } from './calibration.js';
import { CROWDED_GAP, DIFFICULTY_POLICY, REVIEW } from './chartPolicy.js';
import { findHand, mirrorLane } from './laneAssignment.js';
import { planDuets, scoreDuet } from './stageDuet.js';
import { learnIntervals, mapRoutes, readRegister } from './stageRoutes.js';
import type { StageHit } from './stageTypes.js';

const handPeak: Record<Difficulty, number> = {
  easy: 2,
  normal: 3,
  hard: 4,
  expert: 5,
};
const comfort: Record<Difficulty, number> = {
  easy: 450,
  normal: 285,
  hard: 205,
  expert: 190,
};
const beamWidth = 6;
interface Voicing {
  readonly lanes: readonly number[];
  readonly hands: readonly number[];
  readonly balance: number;
}
interface Plan {
  readonly path: readonly Voicing[];
  readonly counts: readonly number[];
  readonly times: readonly number[];
  readonly recent: readonly (readonly number[])[];
  readonly tilt: number;
  readonly tail: string;
  readonly score: number;
}

function append(plan: Plan, voice: Voicing, timeMs: number, score: number): Plan {
  const counts = [...plan.counts];
  const times = [...plan.times];
  const recent = [...plan.recent];
  for (const k of voice.lanes) {
    counts[k] = (counts[k] ?? 0) + 1;
    times[k] = timeMs;
  }
  for (const h of voice.hands) {
    const active = (recent[h] ?? []).filter((t) => timeMs - t < 1000);
    recent[h] = [...active, timeMs];
  }
  const finger = voice.lanes.length === 1 ? voice.lanes.join('') : '';
  return {
    counts,
    times,
    recent,
    tilt: plan.tilt + voice.balance,
    score,
    path: [...plan.path, voice],
    tail: finger ? (plan.tail + finger).slice(-3) : '',
  };
}

function voicings(lanes: LaneCount) {
  const keys = getLanes(lanes);
  const hands = keys.map(
    (k) =>
      ({
        left: 0,
        center: 1,
        right: 2,
      })[findHand(lanes, k)],
  );
  const singles: Voicing[] = [];
  const pairs: Voicing[] = [];
  for (const k of keys) {
    const h = requireDefined(hands[k], 'Missing hand');
    singles.push({
      lanes: [k],
      hands: [h],
      balance: h - 1,
    });
    if (h !== 0) continue;
    for (const j of keys)
      if (hands[j] === 2)
        pairs.push({
          lanes: [k, j],
          hands: [0, 2],
          balance: 0,
        });
  }
  return {
    singles,
    pairs,
  };
}

function cycleCost(
  plan: Plan,
  k: number,
  hit: StageHit,
  cycles: ReadonlyMap<string, number>,
): number {
  const tail = plan.tail;
  if (tail.length !== 3) return 0;
  const key = tail + String(k);
  let cost = Math.min(7, (cycles.get(key) ?? 0) * 1.25);
  if (key[0] === key[2] && key[1] === key[3] && hit.shape !== 'trill') cost += 3.4;
  return cost;
}

function reachCost(
  plan: Plan,
  voice: Voicing,
  t: number,
  level: Difficulty,
  minimum: number,
  space: number,
): number {
  let cost = 0;
  for (const k of voice.lanes) {
    const gap = t - (plan.times[k] ?? -Infinity);
    if (gap < minimum) return Infinity;
    if (gap < space) cost += gap < 300 ? 6.4 : 1.45;
  }
  for (const h of voice.hands) {
    const recent = plan.recent[h] ?? [];
    const gap = t - (recent.at(-1) ?? -Infinity);
    if (gap < CROWDED_GAP.minMs) return Infinity;
    if (gap < comfort[level]) cost += level === 'hard' || level === 'expert' ? 0.8 : 2.5;
    if (t - (recent.at(-handPeak[level]) ?? -Infinity) < 1000) cost += 28;
  }
  return cost;
}

function recall(
  voice: Voicing,
  source: Voicing | undefined,
  n: LaneCount,
  isAnswer: boolean,
): number {
  if (source?.lanes.length !== voice.lanes.length) return 0;
  const isExact = voice.lanes.every((k, i) => k === source.lanes[i]);
  const isMirror = voice.lanes.every((k, i) => source.lanes.at(-1 - i) === mirrorLane(n, k));
  if (isExact) return isAnswer ? 3.2 : 8;
  if (isMirror) return isAnswer ? 8 : 3.2;
  return 0;
}

// Check the seams after the hook search. One hand can inherit an extra
// attack from the tail of the preceding hook. Transfer a single note only
// when the other hand has room on *both* sides of the landing, without
// breaking a chord or adding any quick represses.
function relievePeaks(notes: Note[], lanes: LaneCount, level: Difficulty, minimum: number): void {
  const cap = handPeak[level];
  const keys = getLanes(lanes);
  const hand = (n: Note) => findHand(lanes, n.lane);
  for (const side of ['left', 'right'] as const) {
    const window: Note[] = [];
    for (const note of notes) {
      if (hand(note) !== side) continue;
      while (window[0] && note.timeMs - window[0].timeMs >= 1000) window.shift();
      window.push(note);
      if (window.length <= cap) continue;
      const other = side === 'left' ? 'right' : 'left';
      for (const solo of window) {
        const near = notes.filter((n) => getDistance(n.timeMs, solo.timeMs) < 1000);
        if (near.some((n) => n !== solo && n.timeMs === solo.timeMs)) continue;
        const busy = near.filter((n) => hand(n) === other);
        if (busy.some((n) => getDistance(n.timeMs, solo.timeMs) < CROWDED_GAP.minMs)) continue;
        const isCrowded = busy.some((n, i) => {
          const last = busy[i + cap - 1];
          return last !== undefined && last.timeMs - n.timeMs < 1000;
        });
        if (isCrowded) continue;
        const target = mirrorLane(lanes, solo.lane);
        const recovery = level === 'expert' ? minimum : Math.max(300, minimum);
        const choice = keys
          .filter(
            (k) =>
              findHand(lanes, k) === other &&
              !busy.some((n) => n.lane === k && getDistance(n.timeMs, solo.timeMs) < recovery),
          )
          .toSorted((a, b) => getDistance(a, target) - getDistance(b, target))[0];
        if (choice === undefined) continue;
        solo.lane = choice;
        window.splice(window.indexOf(solo), 1);
        break;
      }
    }
  }
}

// With no center key, very fast runs force hand alternation.
// Reserve both hands for any closing chords as well,
// even when they fall in the next gesture.
function wouldOverload(hits: readonly StageHit[], at: number, history: readonly number[]): boolean {
  const start = hits[at];
  if (!start) return false;
  let count = 1;
  let previous = start;
  let isAlternating = true;
  for (let i = at + 1; i < hits.length; i++) {
    const hit = hits[i];
    if (!hit || hit.timeMs - start.timeMs >= 1000) break;
    if (hit.timeMs - previous.timeMs >= CROWDED_GAP.minMs) isAlternating = false;
    previous = hit;
    if (!hit.chord && (!isAlternating || (i - at) % 2 === 1)) continue;
    count++;
    if (count > handPeak.expert) return true;
    const remaining = handPeak.expert - count;
    const old = history.at(-remaining - 1);
    if (old !== undefined && hit.timeMs - old < 1000) return true;
  }
  return false;
}

// A quick approach or a two-hand accent may dictate which hand must be
// free at the next attack. Price that constraint before committing the hook.
function balanceScore(
  value: number,
  base: Plan,
  voice: Voicing,
  difficulty: Difficulty,
  laneCount: LaneCount,
  hits: readonly StageHit[],
  at: number,
  presses: number,
  next: number,
): number {
  const nextHit = hits[at + 1];
  const skew = getDistance(base.tilt + voice.balance, 0);
  value -= 0.24 * skew + Math.max(0, skew - 3) * 2.7;
  if (hits.length > 24 && at >= hits.length - 6) {
    const sided = presses - (laneCount === 5 ? (base.counts[2] ?? 0) : 0);
    value -= Math.max(0, skew - Math.max(1, 0.06 * sided)) * 10;
  }
  if (
    difficulty === 'expert' &&
    laneCount !== 5 &&
    voice.lanes.length === 1 &&
    next < CROWDED_GAP.minMs &&
    wouldOverload(hits, at, base.recent[voice.hands[0] ?? 1] ?? [])
  )
    value -= 30;
  if (voice.lanes.length === 1 && next < 1000 && (nextHit?.chord || next < CROWDED_GAP.minMs)) {
    const hand = voice.hands[0] ?? 1;
    for (const side of [0, 2]) {
      if (side === hand && !nextHit?.chord) continue;
      if (
        (nextHit?.timeMs ?? Infinity) -
          (base.recent[side]?.at(-(handPeak[difficulty] - Number(hand === side))) ?? -Infinity) <
        1000
      )
        value -= 12;
    }
  }
  return value;
}

// Four-key layouts have very few viable fast rolls. Keep the repeated
// middle-key bounce and full cycles for deliberate trills and staircases.
function fourKeyScore(
  value: number,
  tail: string,
  previous: number,
  k: number,
  hit: StageHit,
): number {
  if (
    getDistance(k, 1.5) === 0.5 &&
    getDistance(previous, 1.5) === 0.5 &&
    hit.shape !== 'stair' &&
    hit.shape !== 'trill'
  )
    value -= 1.9;
  if (tail.length === 3) {
    const run = tail + String(k);
    const isAlternating = run
      .split('')
      .slice(1)
      .every((x, j) => Number(x) < 2 !== Number(run[j]) < 2);
    if (isAlternating) {
      value -= hit.shape === 'trill' ? 0.6 : 3.85;
      if (new Set(run).size === 4) value -= 1.65;
    } else if (new Set(run).size === 4 && hit.shape !== 'stair') value -= 1.05;
    if ((run === '0123' || run === '3210') && hit.shape !== 'stair') value -= 1.2;
  }
  return value;
}

// Advance competing paths together until the end of each musical gesture.
// Only the chosen path updates the hook memory and whole-song counts.
export function playHands(
  hits: readonly StageHit[],
  laneCount: LaneCount,
  difficulty: Difficulty,
  limits: DifficultyLimits,
): Note[] {
  const notes: Note[] = [];
  const memory = new Map<string, readonly Voicing[]>();
  const cycles = new Map<string, number>();
  const { singles, pairs } = voicings(laneCount);
  const duets = difficulty === 'expert' ? planDuets(hits, limits) : undefined;
  const read = readRegister(hits);
  const movement = learnIntervals(hits, laneCount, read);
  const keys = getLanes(laneCount);
  let intervalWeight = 4.1;
  if (laneCount === 4) intervalWeight = 6.35;
  if (laneCount === 5 && difficulty === 'expert') intervalWeight = 5.85;
  const minimum = Math.max(REVIEW.fastJackMs, DIFFICULTY_POLICY[difficulty].minSameLaneGapMs);
  let chosen: Plan = {
    score: 0,
    path: [],
    times: keys.map(() => -Infinity),
    recent: [[], [], []],
    tilt: 0,
    counts: keys.map(() => 0),
    tail: '',
  };
  let start = 0;
  while (start < hits.length) {
    const first = requireDefined(hits[start], 'Missing group');
    let end = start + 1;
    while (end < hits.length && end - start < first.groupLength && hits[end]?.step !== 0) end++;
    const group = hits.slice(start, end);
    const routes = mapRoutes(group, laneCount, read);
    const source = memory.get(first.hook);
    const isAnswer =
      first.response % 3 === 2 || (first.response % 2 === 1 && first.shape === 'reply');
    let plans: Plan[] = [
      {
        ...chosen,
        path: [],
        score: 0,
      },
    ];
    for (const [i, hit] of group.entries()) {
      const at = start + i;
      const t = hit.timeMs;
      const gap = t - (hits[at - 1]?.timeMs ?? -Infinity);
      const next = (hits[at + 1]?.timeMs ?? Infinity) - t;
      const isChord =
        !!hit.chord &&
        difficulty !== 'easy' &&
        Math.min(gap, next) >= CROWDED_GAP.minMs &&
        (difficulty !== 'normal' || gap + next >= minimum || !hits[at - 1]?.chord);
      const route = requireDefined(routes[i], 'Missing motion');
      const space = Math.max(
        limits.comfortLaneGapMs,
        Math.min(600, hit.event.beatIntervalMs ?? 400),
      );
      const options: { base: Plan; voice: Voicing; score: number }[] = [];
      for (const base of plans) {
        const prev = base.tail.at(-1);
        const least = Math.min(...base.counts);
        const scoreOf = (voice: Voicing): void => {
          const reach = reachCost(base, voice, t, difficulty, minimum, space);
          if (!Number.isFinite(reach)) return;
          let value = base.score - reach + recall(voice, source?.[i], laneCount, isAnswer);
          value = balanceScore(
            value,
            base,
            voice,
            difficulty,
            laneCount,
            hits,
            at,
            notes.length + i,
            next,
          );
          let best = -Infinity;
          for (const k of voice.lanes) {
            const count = base.counts[k] ?? 0;
            value -= Math.min(6.6, (count - least) * 0.31);
            if (count < (at * 0.58) / laneCount) value += 2.4;
            if (laneCount === 5 && k === 2 && count > at * 0.225) value -= 3.6;
            if (count === 0 && at >= laneCount) value += 2.6;
            best = Math.max(best, route.values[k] ?? 0);
            if (voice.lanes.length !== 1) continue;
            value -= cycleCost(base, k, hit, cycles);
            if (prev === undefined) continue;
            const jump = k - Number(prev);
            const frequent = movement[Number(prev)]?.[k] ?? 0;
            value += frequent * intervalWeight;
            if (
              difficulty === 'normal' &&
              hits[at + 1]?.chord &&
              next + gap < minimum &&
              findHand(laneCount, k) === findHand(laneCount, Number(prev))
            )
              value -= 28;
            if (laneCount === 4) value = fourKeyScore(value, base.tail, Number(prev), k, hit);
            if (jump === 0) value -= 3.45;
            if (difficulty === 'easy' && getDistance(jump, 0) > 2) value -= 1.55;
            if (route.motion !== 0) value += Math.sign(jump) === route.motion ? 2.5 : -1.45;
          }
          if (voice.lanes.length > 1) {
            const spread = (voice.lanes[1] ?? 0) - (voice.lanes[0] ?? 0);
            const target = hit.energy > 0.6 ? laneCount - 1 : Math.floor(laneCount / 2);
            value -= getDistance(spread, target) * 0.85;
          }
          if (duets)
            value += scoreDuet(
              hit,
              hits[at - 1],
              laneCount,
              voice.lanes,
              voice.hands,
              base.times,
              duets.get(t),
            );
          options.push({
            base,
            voice,
            score: value + best,
          });
        };
        const previous = options.length;
        if (isChord) pairs.forEach(scoreOf);
        if (options.length === previous) singles.forEach(scoreOf);
      }
      options.sort((a, b) => b.score - a.score);
      plans = options
        .slice(0, beamWidth)
        .map(({ base, voice, score }) => append(base, voice, t, score));
    }
    const tail = chosen.tail;
    chosen = requireDefined(plans[0], 'No playable hand path', first.timeMs);
    if (!source) memory.set(first.hook, chosen.path);
    let recent = tail;
    for (const [i, voice] of chosen.path.entries()) {
      const { timeMs } = requireDefined(group[i], 'Missing voiced hit');
      voice.lanes.forEach((lane) =>
        notes.push({
          type: 'tap',
          timeMs,
          lane,
        }),
      );
      recent = voice.lanes.length === 1 ? recent + voice.lanes.join('') : '';
      if (recent.length === 4) {
        cycles.set(recent, (cycles.get(recent) ?? 0) + 1);
        recent = recent.slice(-3);
      }
    }
    start = end;
  }
  relievePeaks(notes, laneCount, difficulty, minimum);
  return notes;
}
