import { hasElapsed } from '../../../src/time.js';
import { getDistance } from '../../../src/range.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import type { LaneCount } from '../../../src/rhythm/types.js';
import type { EventAttack } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { CROWDED_GAP, HOLD_MIN_SUSTAIN_CONFIDENCE } from './chartPolicy.js';
import { isLow, isMelodic, isPitchedAttack } from './stageSound.js';
import type { StageHit } from './stageTypes.js';

interface Duet {
  readonly timeMs: number;
  readonly line?: 'vocal' | 'melody';
}

// Find short responses that a single hand can carry under a sustained
// part. These are preferences only. The final tail still has to survive
// the measured release, re-articulation and finger checks in playSustains.
export function planDuets(
  hits: readonly StageHit[],
  limits: DifficultyLimits,
  next?: (a: EventAttack) => number,
): Map<number, Duet> {
  const leads = new Map<number, Duet>();
  for (const [i, h] of hits.entries()) {
    const beat = h.event.beatIntervalMs;
    if (!beat || leads.has(h.timeMs)) continue;
    const minimum = Math.max(limits.minHoldMs, beat * limits.minHoldSpanBeats);
    const sources = h.event.attacks.filter(
      (a) =>
        isPitchedAttack(a) &&
        getDistance(a.timeMs, h.timeMs) <= JUDGMENT_WINDOWS.perfectMs &&
        a.pitchMidi !== null &&
        (a.sustainConfidence ?? 0) >= HOLD_MIN_SUSTAIN_CONFIDENCE &&
        a.timeMs + a.sustainMs >= h.timeMs + minimum &&
        (!h.touch || !next || next(a) >= h.timeMs + minimum),
    );
    const line = h.touch
      ? sources.find(
          (a) =>
            (a.voice === 'melody' || a.voice === 'vocal') &&
            a.audibilityDb >= -16 &&
            (a.sustainConfidence ?? 0) >= 0.46 &&
            a.sustainMs >= Math.max(minimum, 390),
        )
      : undefined;
    const source = line ?? sources[0];
    if (!source) continue;
    const until = Math.min(
      source.timeMs + source.sustainMs,
      h.timeMs + Math.max(minimum, 2 * beat),
      h.touch && next ? next(source) : Infinity,
    );
    const answer = hits.slice(i + 1, i + 6).filter((x) => x.timeMs < h.timeMs + minimum + 145);
    if (isMelodic(source) && answer.length > 0) {
      for (const n of hits.slice(i + 1 + answer.length, i + 5)) {
        if (
          n.chord ||
          n.timeMs >= until + 145 ||
          n.timeMs - (answer.at(-1)?.timeMs ?? h.timeMs) < CROWDED_GAP.minMs
        )
          break;
        answer.push(n);
      }
    }
    if (
      !answer.length ||
      answer.length > 4 ||
      answer.some(
        (x, j) =>
          x.chord ||
          x.timeMs - (answer[j - 1]?.timeMs ?? -Infinity) < CROWDED_GAP.minMs ||
          (x.timeMs < h.timeMs + minimum &&
            x.event.attacks.some((a) => isPitchedAttack(a) && a.voice === source.voice)),
      )
    )
      continue;
    const hasAnswer =
      line &&
      answer.some(
        (x) =>
          x.timeMs < until &&
          x.event.attacks.some(
            (a) =>
              a.voice !== line.voice &&
              a.voice !== 'mix' &&
              a.confidence >= 0.4 &&
              a.audibilityDb >= -18,
          ),
      );
    const duet: Duet = {
      timeMs: h.timeMs,
      ...(hasAnswer && (line.voice === 'vocal' || line.voice === 'melody')
        ? { line: line.voice }
        : {}),
    };
    leads.set(h.timeMs, duet);
    answer.forEach((x) => leads.set(x.timeMs, duet));
  }
  return leads;
}

export function scoreDuet(
  hit: StageHit,
  prev: StageHit | undefined,
  lanes: LaneCount,
  keys: readonly number[],
  hands: readonly number[],
  times: readonly number[],
  duet: Duet | undefined,
): number {
  const lead = duet?.timeMs;
  const hand = lanes === 5 && keys[0] === 2 ? 1 : hands[0];
  if (keys.length === 1) {
    if (lead === hit.timeMs) {
      if (hand === 1) return duet?.line ? -22 : -10;
      if (duet?.line) return (hand === 2) === (duet.line === 'vocal') ? 5.5 : 0;
      return 0;
    }
    if (lead !== undefined) {
      const held = duet?.line === 'melody' ? times.indexOf(lead) : times.lastIndexOf(lead);
      if (held >= 0 && hand !== 1 && !(lanes === 5 && held === 2)) {
        const isLeft = held < Math.floor(lanes / 2);
        if (duet?.line) return isLeft === (hand === 0) ? -27 : 22;
        return isLeft === (hand === 0) ? -12 : 9;
      }
      return -9;
    }
    if (lanes === 5 && hand === 1 && isLow(hit.attack)) return hit.event.isAccent ? 3.5 : 1.8;
    return 0;
  }
  // Give each half of a double its own route. In an answering pair the
  // bass pivots against the moving lead, or both fingers open and close.
  if (!prev?.chord || hit.timeMs - prev.timeMs > (hit.event.beatIntervalMs ?? 480) * 1.15) return 0;
  const shared = keys.filter((k) => times[k] === prev.timeMs).length;
  const isPedal =
    hit.chord && [hit.attack, hit.chord].some(isLow) && [prev.attack, prev.chord].some(isLow);
  const isLine = hit.chord && [hit.attack, hit.chord].some(isMelodic);
  if (shared === 2) return -7;
  if (isPedal && isLine && hasElapsed(prev.timeMs, hit.timeMs, 300)) return shared === 1 ? 4 : 0;
  return shared === 0 ? 4 : 0;
}
