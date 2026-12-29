import { hasElapsed } from '../../../src/time.js';
import {
  isSameAttack,
  isExchange,
  replyDirection,
  replyScore,
  handoff,
  handoffScore,
} from './stageTexture.js';
import { isLow } from './stageSound.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Difficulty, LaneCount, Note } from '../../../src/rhythm/types.js';
import { isEligibleAttack, type EventAttack } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { CROWDED_GAP, DIFFICULTY_POLICY, QUICK_REPEAT, REVIEW } from './chartPolicy.js';
import { findHand, mirrorLane } from './laneAssignment.js';
import { planDuets, scoreDuet } from './stageDuet.js';
import { learnIntervals, mapRoutes, readRegister } from './stageRoutes.js';
import { HAND_PEAK } from './stageWindow.js';
import type { StageHit } from './stageTypes.js';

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
  readonly history: readonly number[];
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
    history: [
      ...plan.history.slice(-14),
      voice.lanes.reduce((mask, lane) => mask | (1 << lane), 0),
    ],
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
    const options = h === 1 ? [0, 2] : [h];
    options.forEach((side) =>
      singles.push({
        lanes: [k],
        hands: [side],
        balance: h - 1,
      }),
    );
    if (h !== 0) continue;
    for (const j of keys)
      if (hands[j] === 2)
        pairs.push({
          lanes: [k, j],
          hands: [0, 2],
          balance: 0,
        });
  }
  const thumb: Voicing[] = [];
  if (lanes === 5)
    [0, 1, 3, 4].forEach((index) =>
      thumb.push({
        lanes: index < 2 ? [index, 2] : [2, index],
        hands: [0, 2],
        balance: index < 2 ? -1 : 1,
      }),
    );
  return {
    singles,
    thumb,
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
    if (gap < QUICK_REPEAT.minMs) cost += 16;
    else if (gap < space) cost += 1.45;
  }
  for (const h of voice.hands) {
    const recent = plan.recent[h] ?? [];
    const gap = t - (recent.at(-1) ?? -Infinity);
    if (gap < CROWDED_GAP.minMs) return Infinity;
    if (level === 'normal' && gap < 1000 / (2 * HAND_PEAK[level] - 1)) cost += 24;
    if (gap < comfort[level]) cost += level === 'hard' || level === 'expert' ? 0.8 : 2.5;
    if (t - (recent.at(-HAND_PEAK[level]) ?? -Infinity) < 1000) cost += 120;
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

function relievePeaks(
  notes: Note[],
  lanes: LaneCount,
  level: Difficulty,
  minimum: number,
  thumbs: ReadonlyMap<number, number>,
): void {
  const cap = HAND_PEAK[level];
  const fixedHand = (note: Note) => {
    const side = findHand(lanes, note.lane);
    if (side !== 'center') return side;
    return requireDefined(thumbs.get(note.timeMs), 'Missing thumb assignment') === 0
      ? 'left'
      : 'right';
  };
  const history: Record<'left' | 'right', number[]> = {
    left: [],
    right: [],
  };
  for (const [i, n] of notes.entries()) {
    const hand = fixedHand(n);
    const recent = history[hand];
    recent.push(n.timeMs);
    const from = recent.at(-cap - 1);
    if (from === undefined || n.timeMs - from >= 1000) continue;
    const start = notes.findIndex((x) => x.timeMs >= from - 500);
    const stop = notes.findIndex((x) => x.timeMs > n.timeMs + 500);
    const solos = notes
      .slice(start, stop < 0 ? notes.length : stop)
      .filter(
        (x, j) =>
          notes[start + j - 1]?.timeMs !== x.timeMs && notes[start + j + 1]?.timeMs !== x.timeMs,
      );
    const candidates = solos.filter(
      (x) => fixedHand(x) === hand && isInRange(x.timeMs, from, n.timeMs),
    );
    const window = notes.filter((x) => x.timeMs > from - 1500 && x.timeMs < n.timeMs + 1500);
    const moves = new Map<Note, number>();
    const keys = getLanes(lanes);
    const canMove = (a: Note, b: Note | undefined): boolean => {
      moves.clear();
      const targets = b ? [a, b] : [a];
      for (const x of targets) {
        const opposite = fixedHand(x) === 'left' ? 'right' : 'left';
        const near = window.filter(
          (y) =>
            y !== a &&
            y !== b &&
            fixedHand(y) === opposite &&
            getDistance(y.timeMs, x.timeMs) < 1000,
        );
        if (near.some((y) => getDistance(y.timeMs, x.timeMs) < CROWDED_GAP.minMs)) return false;
        if (near.some((y, j) => (near[j + cap - 1]?.timeMs ?? Infinity) - y.timeMs < 1000))
          return false;
        const target = mirrorLane(lanes, x.lane);
        const available = keys.filter(
          (k) =>
            findHand(lanes, k) === opposite &&
            !near.some((y) => y.lane === k && getDistance(y.timeMs, x.timeMs) < minimum),
        );
        const lane = available.toSorted(
          (l, r) => getDistance(l, target) - getDistance(r, target),
        )[0];
        if (lane === undefined) return false;
        moves.set(x, lane);
      }
      return true;
    };
    const isSolved =
      candidates.some((a) => canMove(a, undefined)) ||
      candidates.some((a) =>
        solos.some(
          (b) => fixedHand(b) !== hand && !isInRange(b.timeMs, from, n.timeMs) && canMove(a, b),
        ),
      );
    if (isSolved) {
      moves.forEach((lane, note) => (note.lane = lane));
      history.left = [];
      history.right = [];
      for (const [j, x] of notes.entries()) {
        if (j > i) break;
        if (x.timeMs > n.timeMs - 1000) history[fixedHand(x)].push(x.timeMs);
      }
    }
  }
}

// Reserve both hands for any closing chords as well,
// even when they fall in the next gesture.
function wouldOverload(
  hits: readonly StageHit[],
  at: number,
  history: readonly number[],
  cap: number,
): boolean {
  const start = hits[at];
  if (!start) return false;
  let count = 1;
  let previous = start;
  let isOtherHandNext = true;
  for (let i = at + 1; i < hits.length; i++) {
    const hit = hits[i];
    if (!hit || hasElapsed(start.timeMs, hit.timeMs, 1000)) break;
    if (hasElapsed(previous.timeMs, hit.timeMs, CROWDED_GAP.minMs)) isOtherHandNext = true;
    previous = hit;
    if (!hit.chord && isOtherHandNext) {
      isOtherHandNext = false;
      continue;
    }
    isOtherHandNext = true;
    count++;
    if (count > cap) return true;
    const remaining = cap - count;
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
    voice.lanes.length === 1 &&
    next < 1000 &&
    wouldOverload(hits, at, base.recent[voice.hands[0] ?? 1] ?? [], HAND_PEAK[difficulty])
  )
    value -= 80;
  if (voice.lanes.length === 1 && next < 1000 && (nextHit?.chord || next < CROWDED_GAP.minMs)) {
    const hand = voice.hands[0] ?? 1;
    for (const side of [0, 2]) {
      if (side === hand && !nextHit?.chord) continue;
      if (
        (nextHit?.timeMs ?? Infinity) -
          (base.recent[side]?.at(-(HAND_PEAK[difficulty] - Number(hand === side))) ?? -Infinity) <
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
  nextArticulation?: (a: EventAttack) => number,
  thumbs = new Map<number, number>(),
): Note[] {
  const notes: Note[] = [];

  const memory = new Map<string, readonly Voicing[]>();
  const slots = new Map<string, { voice: Voicing; hit: StageHit }>();
  const cycles = new Map<string, number>();
  const { singles, pairs, thumb } = voicings(laneCount);
  const duets =
    difficulty === 'expert' || difficulty === 'hard'
      ? planDuets(hits, limits, nextArticulation)
      : undefined;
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
    history: [],
    tail: '',
  };
  let start = 0;
  while (start < hits.length) {
    const first = requireDefined(hits[start], 'Missing group');
    let end = start + 1;
    while (end < hits.length && end - start < first.groupLength && hits[end]?.step !== 0) end++;
    const group = hits.slice(start, end);
    const routes = mapRoutes(group, laneCount, read, hits[start - 1]);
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
      const prior = hits[at - 1];
      const firstNote = hits[at - 2];
      const reply = replyDirection(
        firstNote?.touch,
        prior?.touch,
        hit.touch,
        t - (firstNote?.timeMs ?? -Infinity),
      );
      const isEcho =
        !!hit.touch &&
        !!prior &&
        (difficulty === 'normal' || difficulty === 'easy') &&
        isInRange(gap, difficulty === 'easy' ? 560 : 420, difficulty === 'easy' ? 1540 : 960) &&
        isSameAttack(prior.event.attacks, hit.event.attacks, prior.timeMs, t);
      const repeat = hit.motifSlot === null ? undefined : slots.get(hit.motifSlot);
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
          if (
            repeat &&
            voice.lanes.length === 1 &&
            repeat.voice.lanes.length === 1 &&
            voice.lanes[0] === repeat.voice.lanes[0]
          ) {
            if (hit.attack.voice === repeat.hit.attack.voice) value += hit.touch ? 13 : 12;
            else if (
              hit.event.attacks.some(
                (a) =>
                  a.voice === repeat.hit.attack.voice && a.voice !== 'mix' && isEligibleAttack(a),
              )
            )
              value += hit.touch ? 11 : 6;
          }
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
          if (hit.touch && base.history.length >= 5) {
            const key = voice.lanes.reduce((mask, lane) => mask | (1 << lane), 0);
            const seen = [...base.history, key];
            for (let period = 2; period <= 8; period++) {
              if (seen.length < 2 * period || at < period) continue;
              if (
                !seen.slice(-period).every((mask, j) => mask === seen[seen.length - 2 * period + j])
              )
                continue;
              let changes = 0;
              for (let number = 0; number < period; number++) {
                const left = hits[at - number],
                  right = hits[at - number - period];
                const x = hits[at - number - 1],
                  y = hits[at - number - period - 1];
                if (
                  left &&
                  right &&
                  (left.attack.voice !== right.attack.voice ||
                    (x && y && getDistance(left.timeMs - x.timeMs, right.timeMs - y.timeMs) > 60))
                )
                  changes++;
              }
              value -= changes > 0 ? 7 + Math.min(period, changes) * 4.2 : period * 0.5;
            }
          }
          let best = -Infinity;
          for (const k of voice.lanes) {
            const count = base.counts[k] ?? 0;
            value -= Math.min(6.6, (count - least) * 0.31);
            if (count < (at * 0.58) / laneCount) value += 2.4;
            if (laneCount === 5 && k === 2 && count > at * 0.225) value -= 3.6;
            if (count === 0 && at >= laneCount) value += 2.6;
            best = Math.max(best, route.values[k] ?? 0);
            if (voice.lanes.length !== 1) continue;
            value -= cycleCost(base, k, hit, cycles) * (hit.touch && hit.motifSlot ? 0.84 : 1);
            if (hit.touch?.shape === 'response') {
              if (hit.touch.layer === 'vocal') value += k >= (laneCount + 1) / 2 - 0.5 ? 4 : -1;
              if (hit.touch.layer === 'melody') value += k < laneCount / 2 ? 4 : -1;
            }
            if (hit.touch && hit.touch.isEntrance && hit.attack.voice === 'vocal')
              value += k >= laneCount / 2 ? 1.3 : 0;
            if (prev === undefined) continue;
            const jump = k - Number(prev);
            const passing = handoff(prior?.touch, hit.touch, gap);
            if (passing !== null && route.motion === 0)
              value += handoffScore(passing, Number(prev), k, laneCount);
            else if (route.motion === 0 && isExchange(prior?.touch, hit.touch, gap)) {
              const hand = findHand(laneCount, k),
                before = findHand(laneCount, Number(prev));
              if (before !== 'center' && hand !== 'center' && hand !== before) value += 5.7;
              if (before === hand) value -= 2;
            }
            const twoBack = base.tail.at(-2);
            if (reply !== null && twoBack !== undefined)
              value += replyScore(reply, Number(twoBack), Number(prev), k, laneCount);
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
            if (jump === 0) {
              if (isEcho && base.tail.at(-2) !== String(k) && route.motion === 0)
                value += hit.touch.layer === 'bass' ? 12 : 14;
              else value -= 3.45;
            }
            if (difficulty === 'easy' && getDistance(jump, 0) > 2) value -= 1.55;
            if (route.motion !== 0) {
              let scale = 1;
              if (hit.touch) scale = hit.touch.shape === 'contour' ? 2.55 : 2.05;
              value += scale * (Math.sign(jump) === route.motion ? 6.5 : -5.5);
            }
          }
          if (voice.lanes.length > 1) {
            const spread = (voice.lanes[1] ?? 0) - (voice.lanes[0] ?? 0);
            const target = hit.energy > 0.6 ? laneCount - 1 : Math.floor(laneCount / 2);
            if (hit.touch && difficulty === 'normal') {
              const reach = 1 + (laneCount - 2) * hit.touch.spread;
              const center =
                (((voice.lanes[0] ?? 0) + (voice.lanes[1] ?? 0)) * 0.5) / (laneCount - 1);
              value -=
                getDistance(spread, reach) * 2.6 + getDistance(center, hit.touch.point) * 4.4;
              if (
                voice.lanes.includes(2) &&
                laneCount === 5 &&
                hit.event.attacks.some((a) => a.voice === 'bass')
              )
                value += 4;
            } else value -= getDistance(spread, target) * 0.85;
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
        if (isChord) {
          pairs.forEach(scoreOf);
          if (difficulty === 'normal' && hit.touch && hit.event.attacks.some(isLow))
            thumb.forEach(scoreOf);
        }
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
      const hit = requireDefined(group[i], 'Missing voiced hit');
      const { timeMs, motifSlot } = hit;
      if (motifSlot !== null)
        slots.set(motifSlot, {
          voice,
          hit,
        });
      if (laneCount === 5 && voice.lanes.includes(2))
        thumbs.set(timeMs, requireDefined(voice.hands[voice.lanes.indexOf(2)], 'Missing thumb'));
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
  relievePeaks(notes, laneCount, difficulty, minimum, thumbs);
  return notes;
}
