import { isSameAttack } from './stageTexture.js';
import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance, isInRange } from '../../../src/range.js';
import type { LaneCount } from '../../../src/rhythm/types.js';
import type { EventAttack } from './beatGrid.js';
import { isLow, isMelodic, onBeat } from './stageSound.js';
import type { Stroke } from './stageParts.js';
import { PERFORMANCE_LIMITS, type Upper } from './stageWindow.js';

export type Motion =
  | 'free'
  | 'echo'
  | 'turn'
  | 'swing'
  | 'pedal'
  | 'alternation'
  | 'climb'
  | 'descent'
  | 'cross'
  | 'rearticulation';
export interface PhraseFinger {
  readonly direction: number;
  readonly motion: Motion;
  readonly mask: number;
  readonly isRepeat: boolean;
  readonly step?: number;
  readonly isLowSide?: boolean;
}

function direction(left: Stroke | undefined, right: Stroke): number {
  if (!left || right.timeMs - left.timeMs > 1.5 * right.beat) return 0;
  for (const voice of ['vocal', 'melody', 'bass']) {
    const x = left.layers.find((a) => a.voice === voice)?.pitchMidi;
    const y = right.layers.find((a) => a.voice === voice)?.pitchMidi;
    if (
      x === null ||
      x === undefined ||
      y === null ||
      y === undefined ||
      x === y ||
      getDistance(x, y) > 12
    )
      continue;
    return Math.sign(y - x);
  }
  return 0;
}

function tag(a: EventAttack): string {
  return a.voice + (a.pitchMidi === null ? '' : String(Math.round(a.pitchMidi)));
}

function strongTags(row: Stroke): string[] {
  return row.layers
    .filter(
      (a) =>
        a.confidence >= 0.39 &&
        a.audibilityDb >= -18 &&
        (a.voice === 'kick' || a.voice === 'snare' || a.voice === 'tom' || a.pitchMidi !== null),
    )
    .map(tag);
}
function signature(row: Stroke, k: LaneCount): string {
  const lead = row.layers.find((a) => {
    if (k === 4) return a.voice === 'snare' || a.voice === 'kick';
    return k === 5 ? isLow(a) : isMelodic(a);
  });
  return tag(lead ?? row.lead);
}

function repeatingPart(rows: readonly Stroke[], start: number, difficulty: Upper): number {
  const first = requireDefined(rows[start], 'Missing anchor');
  const min = PERFORMANCE_LIMITS[difficulty].repeatedMs;
  let common = strongTags(first);
  const max = difficulty === 'expert' ? 4 : 3;
  let length = 1;
  let interval = 0;
  let loud = Number(first.width > 1);
  for (let i = start + 1; i < start + max; i++) {
    const curr = rows[i];
    const prev = rows[i - 1];
    if (!prev || !curr || curr.isLocked || curr.exchange >= 0 || curr.scene !== first.scene) break;
    const delta = curr.timeMs - prev.timeMs;
    if (
      !isInRange(delta, min, Math.min(curr.beat * 0.55, 355)) ||
      (interval && getDistance(interval, delta) > 0.21 * interval)
    )
      break;
    const current = strongTags(curr);
    common = common.filter((x) => current.includes(x));
    if (!common.length) break;
    if (curr.width > 1) loud++;
    length++;
    interval = delta;
  }
  if (length < 3) return 0;
  if (loud >= 2 && difficulty === 'hard' && !first.sound.event.isAccent && first.scene.energy < 0.6)
    return 0;
  if (loud === 0 && !first.isDownbeat && !first.sound.event.isAccent && first.scene.energy < 0.55)
    return 0;
  return length;
}

function alternation(
  rows: readonly Stroke[],
  signatures: readonly string[],
  start: number,
  d: Upper,
): number {
  const a = requireDefined(rows[start], 'Missing first alternation');
  const b = rows[start + 1];
  if (
    !b ||
    b.isLocked ||
    a.width !== b.width ||
    a.width >= 3 ||
    signatures[start] === signatures[start + 1]
  )
    return 0;
  if (a.width === 2 && d === 'hard') return 0;
  const interval = b.timeMs - a.timeMs;
  if (interval > Math.min(a.beat * 0.55, 305) || 2 * interval < PERFORMANCE_LIMITS[d].minKeyMs)
    return 0;
  const min = a.width === 1 ? 5 : 4;
  let count = 1;
  for (let i = start + 1; i < start + (d === 'hard' ? 6 : 8); i++) {
    const curr = rows[i];
    const prev = rows[i - 1];
    if (
      !curr ||
      !prev ||
      curr.isLocked ||
      curr.exchange >= 0 ||
      curr.scene !== a.scene ||
      curr.width !== a.width ||
      getDistance(curr.timeMs - prev.timeMs, interval) > Math.max(20, interval * 0.2)
    )
      break;
    const reference = rows[start + ((i - start) % 2)];
    const other = rows[start + ((i - start + 1) % 2)];
    if (
      signatures[i] !== signatures[start + ((i - start) % 2)] &&
      !(
        reference &&
        other &&
        reference.layers.some(
          (x) =>
            x.voice !== 'hat' &&
            !other.layers.some((y) => tag(x) === tag(y)) &&
            curr.layers.some((y) => tag(x) === tag(y)),
        )
      )
    )
      break;
    count++;
  }
  return count >= min ? count : 0;
}

function swingSection(rows: readonly Stroke[], motions: PhraseFinger[], start: number): number {
  const a = rows[start],
    b = rows[start + 1],
    c = rows[start + 2];
  if (!a || !b || !c || a.isLocked || motions[start]?.motion !== 'free') return 0;
  const gaps = [b.timeMs - a.timeMs, c.timeMs - b.timeMs];
  const tight = Math.min(...gaps),
    broad = Math.max(...gaps);
  const period = tight + broad;
  if (
    tight < 92 ||
    broad > 500 ||
    !isInRange(broad / tight, 1.42, 2.52) ||
    ![0.5, 1, 2].some((n) => getDistance(period, n * a.beat) < period * 0.2)
  )
    return 0;
  const weight = [0, 0];
  let count = 0;
  for (let i = start; i < Math.min(rows.length, start + 8); i++) {
    const cur = rows[i];
    if (
      cur?.scene !== a.scene ||
      cur.isLocked ||
      cur.exchange >= 0 ||
      cur.width > 2 ||
      motions[i]?.motion !== 'free'
    )
      break;
    const span = gaps[(i - start + 1) % 2] ?? 0;
    const prev = rows[i - 1],
      back = rows[i - 2];
    if (
      i > start &&
      prev &&
      getDistance(cur.timeMs - prev.timeMs, span) > Math.max(24, span * 0.18)
    )
      break;
    if (i > start + 1 && back && getDistance(cur.timeMs - back.timeMs, period) > period * 0.16)
      break;
    const phase = (i - start) % 2;
    if (i > start) {
      const contour = motions[i]?.direction ?? 0;
      weight[phase] = (weight[phase] ?? 0) - 1.45 * contour;
      weight[1 - phase] = (weight[1 - phase] ?? 0) + 1.45 * contour;
    }
    weight[phase] =
      (weight[phase] ?? 0) +
      Number(cur.layers.some(isLow)) * 1.6 -
      Number(cur.layers.some((x) => x.voice === 'vocal' || x.voice === 'snare')) * 0.8 -
      Math.sign(cur.register ?? 0) * 0.6 +
      Number(onBeat(cur.sound.event)) * 0.28;
    count++;
  }
  if (count < 5) return 0;
  const isFirstLower = (weight[0] ?? 0) >= (weight[1] ?? 0);
  for (let j = 0; j < count; j++) {
    const row = requireDefined(rows[start + j], 'Missing swing note');
    const prev = rows[start + j - 2];
    const prior = prev ? strongTags(prev) : [];
    const isRepeat = j >= 2 && strongTags(row).some((tag) => prior.includes(tag));
    motions[start + j] = {
      motion: 'swing',
      direction: motions[start + j]?.direction ?? 0,
      mask: 0,
      step: j,
      isLowSide: (j % 2 === 0) === isFirstLower,
      isRepeat,
    };
  }
  return count;
}

function turn(
  rows: readonly Stroke[],
  start: number,
  k: LaneCount,
  motions: PhraseFinger[],
): number {
  const head = rows[start];
  if (!head?.sound.touch || head.width !== 1 || head.isLocked) return 0;
  for (const part of ['vocal', 'melody', 'bass']) {
    const height = (s: Stroke) =>
      s.layers.find(
        (a) =>
          a.voice === part && a.pitchMidi !== null && a.confidence >= 0.39 && a.audibilityDb >= -19,
      )?.pitchMidi ?? null;
    const origin = height(head);
    if (origin === null) continue;
    const movement = [0];
    let low = 0,
      high = 0,
      initial = 0,
      prior = origin,
      edge = 0;
    for (let n = start + 1; n < rows.length && n < start + Math.min(9, 2 * k - 1); n++) {
      const s = rows[n],
        prev = rows[n - 1];
      if (
        !s ||
        !prev ||
        s.isLocked ||
        s.exchange >= 0 ||
        s.width !== 1 ||
        s.scene !== head.scene ||
        s.timeMs - prev.timeMs > Math.min(490, 0.98 * s.beat)
      )
        break;
      const pitch = height(s);
      if (pitch === null || getDistance(pitch, prior) > 12 || pitch === prior) break;
      const sign = Math.sign(pitch - prior);
      if (!initial) initial = sign;
      if (!edge && sign !== initial) {
        if (n - start < 3) break;
        edge = n - start - 1;
        if (s.timeMs - (rows[n - 2]?.timeMs ?? s.timeMs) < 225) break;
      } else if (edge && sign === initial) break;
      const pos = (movement.at(-1) ?? 0) + sign;
      if ((pos < low && high - pos >= k) || (pos > high && pos - low >= k)) break;
      low = Math.min(low, pos);
      high = Math.max(high, pos);
      movement.push(pos);
      prior = pitch;
    }
    if (!edge || movement.length - edge < 3) continue;
    const span = high - low;
    const register = head.sound.touch.register ?? 0.5;
    const from = clamp(Math.round((k - 1) * register + low), 0, k - 1 - span);
    movement.forEach(
      (delta, j) =>
        (motions[start + j] = {
          motion: 'turn',
          mask: 1 << (from + delta - low),
          isRepeat: false,
          direction: motions[start + j]?.direction ?? 0,
        }),
    );
    return movement.length;
  }
  return 0;
}

function connectHolds(rows: readonly Stroke[], motions: PhraseFinger[], d: Upper) {
  for (const [i, base] of rows.entries()) {
    if (!base.sound.touch) continue;
    const hold = base.notes.find((n) => n.type === 'hold');
    if (!hold || base.notes.filter((n) => n.type === 'hold').length !== 1) continue;
    const tones = base.sound.attacks.filter(
      (a) =>
        isMelodic(a) &&
        a.pitchMidi !== null &&
        a.confidence >= 0.4 &&
        a.audibilityDb >= -18 &&
        (a.sustainConfidence ?? 0) >= 0.35 &&
        a.sustainMs >= hold.endTimeMs - base.timeMs - 50,
    );
    if (!tones.length) continue;
    let j = i + 1;
    while (j < rows.length && (rows[j]?.timeMs ?? Infinity) < hold.endTimeMs) j++;
    for (const at of [i - 1, j]) {
      const follow = rows[at],
        motion = motions[at];
      if (!follow || !motion || follow.isLocked || follow.width !== 1 || motion.motion !== 'free')
        continue;
      const isBefore = at < i;
      const delta = isBefore ? base.timeMs - follow.timeMs : follow.timeMs - hold.endTimeMs;
      const gap = isBefore ? Math.max(200, PERFORMANCE_LIMITS[d].minKeyMs) : 260;
      if (!isInRange(delta, gap, Math.min(460, 0.8 * base.beat))) continue;
      const isRelated = tones.some((a) =>
        follow.layers.some(
          (b) =>
            b.voice === a.voice &&
            b.pitchMidi !== null &&
            b.confidence >= 0.39 &&
            b.audibilityDb >= -18 &&
            getDistance(a.pitchMidi ?? -100, b.pitchMidi) <= 1.2,
        ),
      );
      if (!isRelated) continue;
      motions[at] = {
        motion: 'rearticulation',
        mask: 1 << hold.lane,
        isRepeat: false,
        direction: 0,
      };
    }
  }
}

export function planFingers(rows: readonly Stroke[], k: LaneCount, d: Upper): PhraseFinger[] {
  const motions: PhraseFinger[] = rows.map((s, i) => ({
    motion: 'free',
    direction: direction(rows[i - 1], s),
    mask: 0,
    isRepeat: false,
  }));
  const signatures = rows.map((s) => signature(s, k));
  let anchorEnd = -Infinity;
  for (let start = 0; start < rows.length;) {
    const lead = requireDefined(rows[start], 'No gesture start');
    if (lead.isLocked) {
      start++;
      continue;
    }
    if (lead.exchange >= 0) {
      motions[start] = {
        motion: 'alternation',
        direction: motions[start]?.direction ?? 0,
        mask: 0,
        isRepeat: lead.exchange > 0,
      };
      start++;
      continue;
    }
    const turnLength = turn(rows, start, k, motions);
    if (turnLength) {
      start += turnLength;
      continue;
    }
    const next = rows[start + 1];
    const sustained = next?.notes.find((n) => n.type === 'hold');
    if (
      next &&
      sustained &&
      isInRange(
        next.timeMs - lead.timeMs,
        PERFORMANCE_LIMITS[d].repeatedMs,
        Math.min(lead.beat * 0.55, 360),
      ) &&
      next.layers.some(
        (a) =>
          isMelodic(a) &&
          lead.layers.some(
            (b) =>
              b.voice === a.voice &&
              b.pitchMidi !== null &&
              a.pitchMidi !== null &&
              getDistance(a.pitchMidi, b.pitchMidi) <= 2,
          ),
      )
    ) {
      motions[start] = {
        motion: 'rearticulation',
        direction: 0,
        mask: 1 << sustained.lane,
        isRepeat: false,
      };
      start++;
      continue;
    }
    const pair = alternation(rows, signatures, start, d);
    const train = pair || lead.timeMs < anchorEnd ? 0 : repeatingPart(rows, start, d);
    let span = pair || train;
    if (!span && lead.width === 1) {
      while (span < k) {
        const s = rows[start + span];
        if (
          !s ||
          s.exchange >= 0 ||
          s.isLocked ||
          s.width !== 1 ||
          s.scene !== lead.scene ||
          (span > 0 &&
            s.timeMs - (rows[start + span - 1]?.timeMs ?? -Infinity) > Math.min(390, s.beat * 0.54))
        )
          break;
        span++;
      }
      if (span === k) {
        const line = motions.slice(start + 1, start + k).map((x) => x.direction);
        const net = line.reduce((a, b) => a + b, 0);
        const last = requireDefined(rows[start + k - 1], 'Missing release');
        const lift = last.emphasis - lead.emphasis;
        const isMelodicRun = getDistance(net, 0) >= Math.ceil((k - 1) * 0.55);
        const isEven = lead.position === 0 && lead.run >= k;
        const hasSweep = isEven && getDistance(net, 0) >= 2 && getDistance(lift, 0) > 0.45;
        const isLaunch =
          (lead.isDownbeat || lead.sound.event.isAccent || isEven) &&
          getDistance(lift, 0) > 0.85 &&
          getDistance(net, 0) <= 1;
        const isSplit =
          k === 4 &&
          !isMelodicRun &&
          isEven &&
          (lead.scene.theme === 'spark' || lead.scene.theme === 'swing');
        const repeated = motions[start - 1]?.motion;
        const isRising = isMelodicRun || hasSweep ? net > 0 : lift > 0;
        const motion = isRising ? 'climb' : 'descent';
        const similar = motions
          .slice(Math.max(0, start - k - 3), start)
          .filter((m) => m.motion === motion).length;
        const hasContour = line.some((x) => x !== 0);
        const isSweep = repeated === 'climb' || repeated === 'descent' || repeated === 'cross';
        const hasReset = motions[start]?.direction === -Math.sign(net) && lead.isDownbeat;
        const isSameRun = lead.sound.touch && similar >= k - 1 && hasContour && !isMelodicRun;
        if (
          (!isSweep || hasReset) &&
          !isSameRun &&
          (isMelodicRun || isLaunch || isSplit || hasSweep)
        ) {
          for (let i = 0; i < k; i++) {
            const lane = isSplit && (i === 1 || i === 2) ? 3 - i : i;
            motions[start + i] = {
              motion: isSplit ? 'cross' : motion,
              direction: motions[start + i]?.direction ?? 0,
              mask: 1 << (isRising ? lane : k - 1 - lane),
              isRepeat: false,
            };
          }
          start += k;
          continue;
        }
      }
      start++;
      continue;
    }
    if (!span) {
      start++;
      continue;
    }
    if (train) anchorEnd = (rows[start + span - 1]?.timeMs ?? lead.timeMs) + lead.beat * 2;
    for (let i = 0; i < span; i++) {
      motions[start + i] = {
        motion: train ? 'pedal' : 'alternation',
        direction: motions[start + i]?.direction ?? 0,
        mask: 0,
        isRepeat: i > 0,
      };
    }
    start += span;
  }
  for (let j = 0; j < rows.length;) {
    const length = swingSection(rows, motions, j);
    j += Math.max(1, length);
  }
  connectHolds(rows, motions, d);
  for (let j = 1; j < rows.length; j++) {
    const a = rows[j - 1],
      b = rows[j],
      motion = motions[j];
    if (
      !a ||
      !b?.sound.touch ||
      a.scene !== b.scene ||
      motion?.motion !== 'free' ||
      motion.direction ||
      motions[j - 1]?.motion !== 'free' ||
      a.isLocked ||
      b.isLocked ||
      a.width !== 1 ||
      b.width !== 1
    )
      continue;
    const delta = b.timeMs - a.timeMs;
    if (!isInRange(delta, d === 'hard' ? 268 : 230, Math.min(465, 0.96 * b.beat))) continue;
    if (!isSameAttack(a.layers, b.layers, a.timeMs, b.timeMs)) continue;
    motions[j] = {
      motion: 'echo',
      mask: 0,
      isRepeat: true,
      direction: 0,
    };
    j++;
  }
  return motions;
}
