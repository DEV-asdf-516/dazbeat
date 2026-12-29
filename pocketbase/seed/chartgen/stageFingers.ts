import { hasElapsed } from '../../../src/time.js';
import { chordColor } from './stageDynamics.js';
import { isExchange, replyDirection, replyScore, handoff, handoffScore } from './stageTexture.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { LaneCount, Note } from '../../../src/rhythm/types.js';
import type { Stroke } from './stageParts.js';
import { PERFORMANCE_LIMITS, type Upper } from './stageWindow.js';
import { planFingers, type PhraseFinger } from './stagePhrasing.js';

interface Grip {
  readonly mask: number;
  readonly lanes: readonly number[];
  readonly left: number;
  readonly right: number;
  readonly span: number;
  readonly center: number;
}
interface Path {
  readonly prev: Path | null;
  readonly grip: Grip;
  readonly score: number;
  readonly timeMs: number;
  readonly last: readonly number[];
  readonly counts: readonly number[];
  readonly chain: readonly number[];
  readonly weight: number;
  readonly tail: number;
  readonly anchor: number;
  readonly attack: Stroke | null;
  readonly chord: { readonly stroke: Stroke; readonly grip: Grip } | null;
}
export function grips(k: LaneCount) {
  const bySize: Grip[][] = Array.from({ length: 5 }, () => []);
  for (let mask = 0; mask < 1 << k; mask++) {
    const lanes = Array.from({ length: k }, (_, n) => n).filter((n) => mask & (1 << n));
    const width = lanes.length;
    if (width > 4) continue;
    const left = lanes.filter((n) => n < Math.floor(k / 2)).length;
    const right = lanes.filter((n) => n >= Math.ceil(k / 2)).length;
    const thumb = width - left - right;
    for (let a = 0; a <= thumb; a++) {
      const l = left + a;
      const r = width - l;
      if (l > 2 || r > 2) continue;
      bySize[width]?.push({
        mask,
        lanes,
        left: l,
        right: r,
        span: (lanes.at(-1) ?? 0) - (lanes[0] ?? 0),
        center: lanes.reduce((sum, n) => sum + n, 0) / Math.max(1, width),
      });
    }
  }
  return bySize;
}

function pressure(path: Path, t: number) {
  let left = 0,
    right = 0;
  let p: Path | null = path;
  while (p && t - p.timeMs < 1000) {
    left += p.grip.left;
    right += p.grip.right;
    p = p.prev;
  }
  return {
    left,
    right,
  };
}

function reserveHands(rows: readonly Stroke[], at: number, k: LaneCount, fromMs?: number) {
  const now = requireDefined(rows[at], 'Missing head').timeMs;
  let left = 0,
    right = 0,
    flexible = 0;
  const future: { timeMs: number; left: number; right: number; flexible: number }[] = [];
  for (let j = at + 1; j < rows.length; j++) {
    const next = rows[j];
    if (!next || next.timeMs - (fromMs ?? now) >= 1000) break;
    if (!next.original) continue;
    if (!next.isLocked) flexible++;
    else
      for (const note of next.notes) {
        if (note.lane < Math.floor(k / 2)) left++;
        else if (note.lane >= Math.ceil(k / 2)) right++;
        else flexible++;
      }
    future.push({
      timeMs: next.timeMs,
      left,
      right,
      flexible,
    });
  }
  return (path: Path) => {
    const load = pressure(path, now);
    let requireLeft = 0,
      requireRight = 0,
      combined = 0;
    if (left || right) {
      for (let j = future.length - 1; j >= 0; j--) {
        const step = requireDefined(future[j], 'Missing upcoming note');
        const history = pressure(path, step.timeMs);
        requireLeft = Math.max(requireLeft, history.left + step.left);
        requireRight = Math.max(requireRight, history.right + step.right);
        combined = Math.max(combined, requireLeft + requireRight + step.flexible);
      }
    }
    return {
      ...load,
      requireLeft: Math.max(load.left, requireLeft),
      requireRight: Math.max(load.right, requireRight),
      combined,
    };
  };
}

function routeValue(
  s: Stroke,
  motion: PhraseFinger,
  g: Grip,
  k: LaneCount,
  echo: number,
  isLift: boolean,
): number {
  const width = g.lanes.length;
  const weight =
    s.sound.touch && (s.sound.touch.isPeak || s.sound.touch.isEntrance || s.sound.hasHarmony)
      ? 25
      : 19;
  let score = chordColor(s, k, g.lanes, g.left) - weight * (s.width - width);
  if (width === 0) return score;
  if (motion.motion === 'swing' && width === 1) {
    const side = Math.sign(g.center - (k - 1) / 2);
    if (side === (motion.isLowSide ? -1 : 1)) score += motion.direction ? 6.5 : 9;
    else if (side !== 0) score -= motion.direction ? 2.5 : 3;
  }
  if (s.original === g.mask) score += s.sound.touch && width >= 2 ? 1.4 : 4.5;
  else if (s.original & g.mask) score += s.sound.touch && width >= 2 ? 0.75 : 2.3;
  if (g.mask === echo) {
    if (!s.sound.touch) score += 23;
    else if (width === s.width) score += width === 1 ? 18 : 13;
    else score += isLift ? 5 : 15;
  } else if (echo & g.mask) {
    if (!s.sound.touch) score += 4;
    else if ((g.mask & echo) === echo && width === s.width) score += isLift ? 18 : 7;
    else score += 6;
  }
  if (k === 5 && g.mask & 4) {
    const hasBass = s.layers.some((a) => a.voice === 'bass');
    score += hasBass ? 3.7 : -1.25;
  }
  if (k === 6 && width >= 2 && s.layers.some((a) => a.voice === 'melody' || a.voice === 'vocal')) {
    if (s.register !== null) {
      const highest = g.lanes.at(-1) ?? 0;
      score += getDistance(highest, s.register >= 0 ? k - 1 : k / 2) < 1 ? 1.6 : 0;
    }
  }
  if (g.mask === motion.mask || (motion.motion === 'rearticulation' && motion.mask & g.mask))
    score += motion.motion === 'rearticulation' ? 25 : 20;
  const touch = s.sound.touch;
  if (touch && width === 1 && motion.motion === 'free') {
    const aim = touch.layer === 'bass' && k === 5 ? 0.5 : touch.point;
    let distanceWeight = touch.register !== null ? 5.5 : 2.65;
    if (touch.shape === 'response' || touch.shape === 'contour') distanceWeight = 7.7;
    score -= getDistance(g.center / (k - 1), aim) * distanceWeight;
    if (touch.shape === 'response' && touch.layer === 'vocal' && g.right) score += 3.2;
    if (touch.shape === 'response' && touch.layer === 'melody' && g.left) score += 3.2;
  }
  if (width >= 2 && touch) {
    const isCrossHand = g.left > 0 && g.right > 0;
    const isOpen = touch.isEntrance || touch.isBoundary || (touch.isPeak && touch.rise > 0.08);
    const isLow =
      touch.layer === 'bass' ||
      (s.layers.some((a) => a.voice === 'kick') && !s.layers.some((a) => a.voice === 'snare'));
    const isClose =
      touch.isBacking ||
      (s.sound.hasHarmony && touch.singing < 0.47) ||
      (touch.interval !== null && touch.interval <= 6) ||
      (touch.drums > 0.46 && touch.layer === 'drums' && !isOpen);
    const aperture = isClose && !isOpen ? 0.15 : touch.spread;
    if (touch.shape === 'response' && touch.layer === 'melody' && g.left > g.right) score += 1.1;
    if (touch.shape === 'response' && touch.layer === 'vocal' && g.right > g.left) score += 1.1;
    if (touch.shape === 'swell' && touch.isPeak && g.span >= k - 2) score += 1.1;
    const pos = touch.layer === 'bass' && k === 5 ? 0.5 : touch.point;
    const target = 1 + (k - 2) * aperture;
    if (
      width === 2 &&
      touch.interval !== null &&
      touch.interval >= 12 &&
      !isClose &&
      g.span >= k - 2
    )
      score += 2.25;
    const drumTarget = isLow ? 0.15 : 0.85;
    const reach = touch.layer === 'drums' || touch.layer === 'bass' ? drumTarget : pos;
    score -= getDistance(g.span, target) * (isClose ? 2.1 : 1.65);
    if (width === 2) {
      if (touch.isBacking && touch.singing > 0.55 && g.left === 2) score += 1.15;
      if (
        touch.isEntrance &&
        s.layers.some((a) => a.voice === 'vocal') &&
        g.right === 2 &&
        touch.register !== null &&
        touch.register > 0.6
      )
        score += 1.35;
      if (touch.shape === 'swing' && motion.motion === 'swing' && g.span === 1) score += 1.85;
      if (!isCrossHand && motion.motion !== 'alternation')
        score -= s.run >= 5 && s.beat < 470 ? 1.6 : 0.2;
      if (isCrossHand) score += isClose && !isOpen ? -0.55 : 2.4;
      else score += isClose && !isOpen ? 1.65 : -1.3;
      score -= getDistance(g.center / (k - 1), reach) * (isClose ? 6 : 4.1);
    } else score -= getDistance(g.center / (k - 1), reach) * 4.5;
    if (touch.register !== null) {
      const nearest = Math.min(
        ...g.lanes.map((l) => getDistance(l / (k - 1), touch.register ?? 0.5)),
      );
      score -= nearest * 6.3;
    }
  } else if (width >= 2) {
    if (g.left === 0 || g.right === 0) score -= motion.motion === 'alternation' ? 0 : 5;
    const target = s.isDownbeat || s.sound.event.isAccent ? k - 1 : k * 0.54;
    score -= getDistance(g.span, target) * 0.7;
  }
  if (
    touch &&
    width === 2 &&
    motion.motion === 'free' &&
    g.span === 1 &&
    g.left === 1 &&
    g.right === 1
  ) {
    if (touch.interval !== null && touch.interval <= 6) score += 1.6;
    if (touch.part === 'vocal' && touch.melody > 0.5) score += 1.65;
    if (touch.spread < 0.57) score += 1;
  }
  if (s.layers.some((a) => a.voice === 'kick') && g.mask & 1) score += 1;
  if (s.layers.some((a) => a.voice === 'snare') && g.mask & (1 << (k - 1))) score += 1;
  return score;
}

function advance(
  path: Path,
  grip: Grip,
  s: Stroke,
  m: PhraseFinger,
  score: number,
  k: LaneCount,
): Path {
  const last = path.last.slice();
  const chain = path.chain.slice();
  const counts = path.counts.slice();
  for (const x of grip.lanes) {
    chain[x] = s.timeMs - (last[x] ?? -Infinity) < 320 ? (chain[x] ?? 0) + 1 : 1;
    counts[x] = (counts[x] ?? 0) + 1;
    last[x] = s.timeMs;
  }
  const anchor = m.isRepeat ? path.anchor & grip.mask : grip.mask;
  return {
    grip,
    prev: path,
    score,
    timeMs: s.timeMs,
    last,
    chain,
    counts,
    weight: path.weight + grip.left - grip.right,
    tail: ((path.tail << k) | grip.mask) & ((1 << (k * 3)) - 1),
    attack: s,
    anchor: m.motion === 'pedal' ? anchor : 0,
    chord:
      grip.lanes.length >= 2
        ? {
            stroke: s,
            grip,
          }
        : path.chord,
  };
}

function fixedKeys(rows: readonly Stroke[], at: number): number {
  let blocked = 0;
  const now = requireDefined(rows[at], 'Missing head').timeMs;
  for (let j = at + 1; j < rows.length; j++) {
    const next = rows[j];
    if (!next || next.timeMs - now >= 200) break;
    if (next.isLocked) blocked |= next.original;
  }
  return blocked;
}

interface Reservation {
  readonly left: number;
  readonly right: number;
  readonly total: number;
  readonly choices: readonly Grip[];
}

function canContinue(
  steps: readonly Reservation[],
  mask: number,
  left: number,
  right: number,
  at = 0,
): boolean {
  const step = steps[at];
  if (!step) return true;
  for (const g of step.choices) {
    if (g.mask & mask) continue;
    const l = left + g.left,
      r = right + g.right;
    if (l > step.left || r > step.right || l + r > step.total) continue;
    if (canContinue(steps, mask | g.mask, l, r, at + 1)) return true;
  }
  return false;
}

function loopCost(p: Path, grip: Grip, timeMs: number, isPickup: boolean): number {
  const tail: number[] = [grip.mask];
  const gaps: number[] = [timeMs - p.timeMs];
  let n: Path | null = p;
  while (n && tail.length < 16) {
    tail.push(n.grip.mask);
    if (n.prev) gaps.push(n.timeMs - n.prev.timeMs);
    n = n.prev;
  }
  for (let period = 4; period <= 8; period++) {
    const matched = Math.min(period, isPickup ? 4 : 5);
    if (tail.length < period + matched) break;
    if (tail.slice(0, matched).every((m, j) => m === tail[j + period])) {
      const isDisplaced = gaps
        .slice(0, matched - 1)
        .some((g, j) => getDistance(g, gaps[j + period] ?? g) > 40);
      if (isDisplaced) return 36;
      if (!isPickup) return 11;
    }
  }
  return 0;
}

function voiceLeading(previous: Stroke, current: Stroke) {
  const a = previous.layers,
    b = current.layers;
  const dir = (name: string) => {
    const x = a.find(
      (t) => t.voice === name && t.confidence >= 0.46 && t.audibilityDb >= -17,
    )?.pitchMidi;
    const y = b.find(
      (t) => t.voice === name && t.confidence >= 0.46 && t.audibilityDb >= -17,
    )?.pitchMidi;
    if (x === null || x === undefined || y === null || y === undefined || getDistance(x, y) > 12)
      return null;
    return Math.sign(y - x);
  };
  const vocal = dir('vocal'),
    melody = dir('melody'),
    bass = dir('bass');
  const high = vocal ?? melody;
  const low = bass ?? (vocal !== null ? melody : null);
  return {
    high,
    low,
  };
}

function lineScore(actual: number, target: number | null): number {
  if (target === null) return 0;
  if (actual === target) return 5.4;
  return actual === 0 ? -1.3 : -3.1;
}

function linkNote(left: Stroke | undefined, right: Stroke) {
  if (
    !left ||
    !right.sound.touch ||
    left.isLocked ||
    right.isLocked ||
    (left.width === 1) === (right.width === 1) ||
    right.timeMs - left.timeMs > Math.min(900, 2 * right.beat)
  )
    return null;
  for (const part of ['vocal', 'melody', 'bass']) {
    const find = (s: Stroke) =>
      s.layers.find(
        (a) =>
          a.voice === part && a.confidence >= 0.48 && a.audibilityDb >= -17 && a.pitchMidi !== null,
      );
    const a = find(left),
      b = find(right);
    if (
      !a ||
      !b ||
      a.pitchMidi === null ||
      b.pitchMidi === null ||
      getDistance(a.pitchMidi, b.pitchMidi) > 12
    )
      continue;
    const direction = Math.sign(b.pitchMidi - a.pitchMidi);
    if (!direction && a.timeMs + a.sustainMs > b.timeMs + 45) continue;
    const chord = left.width > 1 ? left : right;
    const isHigh =
      part === 'vocal' || (part === 'melody' && !chord.layers.some((e) => e.voice === 'vocal'));
    return {
      direction,
      isHigh,
    };
  }
  return null;
}

function movement(
  path: Path,
  g: Grip,
  s: Stroke,
  m: PhraseFinger,
  upper: Upper,
  connection: ReturnType<typeof linkNote>,
): number {
  if (!g.mask) return 0;
  const last = path.grip;
  const shared = g.mask & last.mask;
  const since = s.timeMs - path.timeMs;
  let value = 0;
  for (const lane of g.lanes) {
    const elapsed = s.timeMs - (path.last[lane] ?? -Infinity);
    if (elapsed < PERFORMANCE_LIMITS[upper].minKeyMs) return -Infinity;
    if (elapsed < 200 && !(m.motion === 'pedal' && m.isRepeat && path.anchor & (1 << lane)))
      return -Infinity;
    if (elapsed < 320) {
      const repeats = path.chain[lane] ?? 0;
      if (repeats >= (upper === 'hard' ? 3 : 4)) value -= 110;
      if (repeats >= 3 && elapsed < 250) value -= 9;
      if (repeats >= 2 && !m.isRepeat) value -= 4 * (repeats - 1);
    }
    value -= Math.min(6, ((path.counts[lane] ?? 0) - Math.min(...path.counts)) * 0.26);
    if (
      elapsed < 260 &&
      m.motion !== 'echo' &&
      !(m.motion === 'pedal' && m.isRepeat && shared & (1 << lane))
    )
      value -= 7;
    else if (elapsed < 310) value -= 1.6;
  }
  if (m.motion === 'echo' && last.lanes.length === 1) {
    value += shared ? 19 : -3;
  } else if (m.motion === 'pedal' && m.isRepeat) {
    if (path.anchor & g.mask) value += 20;
    else if (shared) value += 7;
    if (g.lanes.length === 2 && g.mask === last.mask) value -= 6;
  } else if (shared && since < 335) value -= s.isLocked ? 0 : 8;
  if (m.motion === 'swing' && (m.step ?? 0) > 0) {
    if (!shared) value += 5;
    const twoAgo = path.prev?.grip;
    if ((m.step ?? 0) > 1 && twoAgo) {
      if (m.isRepeat && twoAgo.mask === g.mask) value += 9;
      if (!m.isRepeat && twoAgo.mask === g.mask) value -= 2.5;
      if (g.lanes.length === 1 && twoAgo.lanes.length === 1 && g.left > 0 === twoAgo.left > 0)
        value += 3.5;
      if (g.lanes.length > 1 && twoAgo.lanes.length > 1 && g.mask & twoAgo.mask) value += 3;
    }
  }
  if (m.motion === 'alternation' && m.isRepeat) {
    const twoAgo = path.prev?.grip;
    if (!shared) value += 7;
    if (s.exchange !== 1 && twoAgo?.mask === g.mask) value += 22;
  }
  if (!last.mask) return value;
  if (g.lanes.length === 1 && last.lanes.length === 1) {
    const jump = g.center - last.center;
    const prior = path.prev;
    if (prior?.grip.lanes.length === 1 && m.motion !== 'pedal' && m.motion !== 'rearticulation') {
      const direction = replyDirection(
        prior.attack?.sound.touch,
        path.attack?.sound.touch,
        s.sound.touch,
        s.timeMs - prior.timeMs,
      );
      if (direction !== null)
        value += replyScore(direction, prior.grip.center, last.center, g.center, path.last.length);
    }
    const passing = handoff(path.attack?.sound.touch, s.sound.touch, since);
    if (passing !== null && m.motion === 'free' && !m.direction)
      value += handoffScore(passing, last.center, g.center, path.last.length);
    else if (
      isExchange(path.attack?.sound.touch, s.sound.touch, since) &&
      m.motion !== 'alternation'
    ) {
      const middle = (path.last.length - 1) / 2;
      const changed = (last.center - middle) * (g.center - middle);
      if (changed < 0) value += 7.8;
      if (changed > 0) value -= 3.1;
    }
    if (m.motion === 'swing' && m.direction) value += Math.sign(jump) === m.direction ? 12 : -9;
    else if (m.direction)
      value += (Math.sign(jump) === m.direction ? 8 : -6) * (s.sound.touch ? 1.48 : 1);
    if (!jump && m.motion !== 'pedal' && m.motion !== 'echo') value -= 6;
  }
  if (connection && m.motion === 'free' && (g.lanes.length === 1) !== (last.lanes.length === 1)) {
    const lane = (v: Grip) => v.lanes.at(connection.isHigh ? -1 : 0) ?? 0;
    const x = lane(last),
      y = lane(g);
    const isRepeat =
      connection.direction === 0 &&
      since >= (upper === 'hard' ? 278 : 248) &&
      (path.chain[x] ?? 0) < 2;
    if (isRepeat) {
      if (x === y) value += since < 335 ? 22 : 14;
      else if (shared) value += 5;
      else value -= 2;
    }
    if (connection.direction) {
      value += lineScore(Math.sign(y - x), connection.direction) * 1.42;
      if (
        shared &&
        !path.attack?.layers.some(
          (a) =>
            a.pitchMidi !== null &&
            s.layers.some((b) => a.pitchMidi === b.pitchMidi && a.voice === b.voice),
        )
      )
        value -= 2.6;
    }
  }
  if (s.sound.touch && g.lanes.length >= 2 && last.lanes.length >= 2 && m.motion === 'free') {
    const change = s.sound.touch.rise;
    if (getDistance(change, 0) >= 0.12 && last.lanes.length === g.lanes.length) {
      value += Math.sign(change) === Math.sign(g.span - last.span) ? 3.75 : -1.4;
    }
    if (m.direction) value += Math.sign(g.center - last.center) === m.direction ? 3.7 : -1.5;
  }
  if (
    path.chord &&
    s.sound.touch &&
    m.motion === 'free' &&
    g.lanes.length >= 2 &&
    s.timeMs - path.chord.stroke.timeMs <= Math.min(950, 1.6 * s.beat) &&
    s.scene === path.chord.stroke.scene
  ) {
    const prev = path.chord;
    const { high, low } = voiceLeading(prev.stroke, s);
    const lower = Math.sign((g.lanes[0] ?? 0) - (prev.grip.lanes[0] ?? 0));
    const upperLine = Math.sign((g.lanes.at(-1) ?? 0) - (prev.grip.lanes.at(-1) ?? 0));
    const weight = g.lanes.length === prev.grip.lanes.length ? 1 : 0.63;
    value += weight * lineScore(upperLine, high);
    value += weight * lineScore(lower, low);
    const prior = prev.stroke.sound.touch?.interval;
    const interval = s.sound.touch.interval;
    if (
      prior !== undefined &&
      prior !== null &&
      interval !== null &&
      getDistance(prior, interval) > 3
    ) {
      value += Math.sign(interval - prior) === Math.sign(g.span - prev.grip.span) ? 3.1 : -1.05;
    }
    if (
      g.mask === prev.grip.mask &&
      !s.layers.some((a) =>
        prev.stroke.layers.some((b) => b.voice === a.voice && b.pitchMidi === a.pitchMidi),
      )
    )
      value -= 4.5;
  }
  if (since < 180) {
    if (g.left > 0 && last.left > 0) value -= 1.6;
    if (g.right > 0 && last.right > 0) value -= 1.6;
  }
  if (g.lanes.length === 1 && path.prev?.grip.mask === g.mask && s.sound.touch) {
    if (last.lanes.length === 3) value -= 46;
    else if (last.lanes.length === 2) value -= m.motion === 'pedal' ? 2 : 8;
  }
  const diff = path.weight + g.left - g.right;
  value -= 0.22 * getDistance(diff, 0) + Math.max(0, getDistance(diff, 0) - 4) * 1.6;
  if (
    m.motion === 'free' &&
    path.prev?.grip.mask === g.mask &&
    path.prev.prev?.grip.mask === last.mask
  )
    value -= 2.5;
  return value;
}

export interface PerformanceRow {
  readonly stroke: Stroke;
  readonly motion: PhraseFinger;
  readonly grip: Grip;
}

export function orchestrateKeys(rows: readonly Stroke[], k: LaneCount, d: Upper): PerformanceRow[] {
  const shapes = grips(k);
  const reserved = rows.map((_, i) => fixedKeys(rows, i));

  const empty = requireDefined(shapes[0]?.[0], 'Missing rest');
  const movementPlan = planFingers(rows, k, d);
  const config = PERFORMANCE_LIMITS[d];
  const level = config.perHand;
  const initial: Path = {
    prev: null,
    grip: empty,
    score: 0,
    timeMs: -Infinity,
    last: Array<number>(k).fill(-Infinity),
    counts: Array<number>(k).fill(0),
    chain: Array<number>(k).fill(0),
    weight: 0,
    tail: 0,
    attack: null,
    anchor: 0,
    chord: null,
  };
  let paths: Path[] = [initial];
  const memory = new Map<string, { grip: Grip; stroke: Stroke }>();
  let phraseStart = 0;
  const cycles = new Map<number, number>();
  for (const [i, s] of rows.entries()) {
    const m = requireDefined(movementPlan[i], 'Missing movement');
    if (rows[i - 1]?.scene !== s.scene && i > 0) {
      let past = requireDefined(paths[0], 'Missing earlier phrase');
      for (let j = i - 1; j >= phraseStart; j--) {
        const origin = requireDefined(rows[j], 'Missing motif source');
        if (origin.sound.hook && past.grip.mask)
          memory.set(origin.sound.hook, {
            grip: past.grip,
            stroke: origin,
          });
        past = requireDefined(past.prev ?? undefined, 'Missing motif path');
      }
      phraseStart = i;
    }
    const source = memory.get(s.sound.hook);
    const echo = source?.stroke.layers.some((a) => s.layers.some((b) => b.voice === a.voice))
      ? source.grip.mask
      : 0;
    const x = s.sound.touch;
    const isLift =
      !!x &&
      !!source &&
      (s.layers.some(
        (a) =>
          a.confidence >= 0.42 &&
          a.audibilityDb >= -17 &&
          !source.stroke.layers.some((b) => a.voice === b.voice),
      ) ||
        (x.level - (source.stroke.sound.touch?.level ?? 0) > 0.1 &&
          s.sound.power >= source.stroke.sound.power * 0.96) ||
        s.sound.power > source.stroke.sound.power * 1.2 ||
        x.isEntrance ||
        (s.sound.hasHarmony && (!source.stroke.sound.hasHarmony || s.sound.power > 1.6)) ||
        (x.shape === 'swell' && x.level > 0.74));
    const isSamePitch =
      !!x &&
      source?.grip.lanes.length === 1 &&
      !!echo &&
      s.layers.some(
        (a) =>
          a.pitchMidi !== null &&
          a.confidence >= 0.42 &&
          a.audibilityDb >= -18 &&
          source.stroke.layers.some(
            (b) =>
              b.voice === a.voice &&
              b.pitchMidi === a.pitchMidi &&
              b.confidence >= 0.42 &&
              b.audibilityDb >= -18,
          ),
      );
    const fixed = reserved[i] ?? 0;
    const connection = linkNote(rows[i - 1], s);
    const offers: { p: Path; g: Grip; score: number }[] = [];
    const loads = paths.map(reserveHands(rows, i, k));
    const ahead: { next: Stroke; reserved: number; measure: ReturnType<typeof reserveHands> }[] =
      [];
    for (let j = i + 1; j < rows.length; j++) {
      const next = rows[j];
      if (!next || hasElapsed(s.timeMs, next.timeMs, 200)) break;
      if (next.original)
        ahead.push({
          next,
          reserved: reserved[j] ?? 0,
          measure: reserveHands(rows, j, k, s.timeMs),
        });
    }
    const future = paths.map((p) => {
      const steps: Reservation[] = [];
      for (const { next, reserved: blocked, measure } of ahead) {
        const width = next.isLocked ? next.notes.length : 1;
        const load = measure(p);
        const choices = (shapes[width] ?? []).filter(
          (g) =>
            (!next.isLocked || g.mask === next.original) &&
            !(g.mask & blocked) &&
            g.lanes.every((lane) => next.timeMs - (p.last[lane] ?? -Infinity) >= 200),
        );
        steps.push({
          left: level - load.requireLeft,
          right: level - load.requireRight,
          total: 2 * level - load.combined,
          choices,
        });
      }
      return steps;
    });
    for (let width = s.width; width >= (s.original ? 1 : 0); width--) {
      if (s.isLocked && width !== s.width) continue;
      for (const g of shapes[width] ?? []) {
        if (g.mask & fixed || (s.isLocked && g.mask !== s.original)) continue;
        let weight = routeValue(s, m, g, k, echo, isLift);
        if (isSamePitch && width === s.width && g.mask & echo) weight += width === 1 ? 12 : 5;
        for (const [pi, p] of paths.entries()) {
          const load = requireDefined(loads[pi], 'Missing pressure');
          const top = Math.max(load.left + g.left, load.right + g.right);
          if (
            load.requireLeft + g.left > level ||
            load.requireRight + g.right > level ||
            load.combined + g.lanes.length > 2 * level
          )
            continue;
          const transition = movement(p, g, s, m, d, connection);
          if (!Number.isFinite(transition)) continue;
          const steps = requireDefined(future[pi], 'Missing future notes');
          if (g.mask && !canContinue(steps, g.mask, g.left, g.right)) continue;
          const combination = (p.tail << k) | g.mask;
          const used = cycles.get(combination) ?? 0;
          const monotony =
            m.motion === 'free'
              ? Math.min(10, used * 1.85)
              : Math.min(24, Math.max(0, used - 2) * 3.8);
          const isPickup = !!movementPlan[i + 1]?.mask;
          const loop =
            (isPickup || used > 0) && (m.motion === 'free' || m.motion === 'swing')
              ? loopCost(p, g, s.timeMs, isPickup)
              : 0;
          const score =
            p.score + weight + transition - monotony - loop - Math.max(0, top - level + 1) * 2;
          offers.push({
            p,
            g,
            score,
          });
        }
      }
    }
    offers.sort((a, b) => b.score - a.score);
    const signatures = new Set<number>();
    paths = [];
    for (const { p, g, score } of offers) {
      const code = (p.tail << k) | g.mask;
      const signature = code * 4 + g.left;
      if (signatures.has(signature)) continue;
      signatures.add(signature);
      paths.push(advance(p, g, s, m, score, k));
      if (paths.length === 9) break;
    }
    const best = requireDefined(paths[0], 'Unplayable stroke', s.timeMs);

    const code = ((best.prev?.tail ?? 0) << k) | best.grip.mask;
    cycles.set(code, (cycles.get(code) ?? 0) + 1);
  }
  const result: PerformanceRow[] = [];
  let current = requireDefined(paths[0], 'No playable path');
  for (let i = rows.length - 1; i >= 0; i--) {
    const stroke = requireDefined(rows[i], 'Missing strike');
    if (current.grip.mask)
      result.push({
        stroke,
        grip: current.grip,
        motion: requireDefined(movementPlan[i], 'No motion'),
      });
    current = requireDefined(current.prev ?? undefined, 'Broken route');
  }
  return result.reverse();
}

export function materialize(performance: readonly PerformanceRow[]): Note[] {
  return performance.flatMap(({ stroke: s, grip: g }) =>
    s.isLocked
      ? s.notes
      : g.lanes.map((lane): Note => ({
          timeMs: s.timeMs,
          type: 'tap',
          lane,
        })),
  );
}
