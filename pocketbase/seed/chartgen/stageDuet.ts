import type { LaneCount } from '../../../src/rhythm/types.js';
import type { DifficultyLimits } from './calibration.js';
import { CROWDED_GAP, HOLD_MIN_SUSTAIN_CONFIDENCE } from './chartPolicy.js';
import { isEligibleAttack } from './beatGrid.js';
import { isLow, isMelodic } from './stageSound.js';
import type { StageHit } from './stageTypes.js';

// Find short responses that a single hand can carry under a sustained
// part. These are preferences only. The final tail still has to survive
// the measured release, re-articulation and finger checks in playSustains.
export function planDuets(
  hits: readonly StageHit[],
  limits: DifficultyLimits,
): Map<number, number> {
  const leads = new Map<number, number>();
  for (const [i, h] of hits.entries()) {
    const beat = h.event.beatIntervalMs;
    if (!beat || h.chord || leads.has(h.timeMs)) continue;
    const minimum = Math.max(limits.minHoldMs, beat * limits.minHoldSpanBeats);
    const source = h.event.attacks.find(
      (a) =>
        a.source === 'basicPitch' &&
        a.pitchMidi !== null &&
        a.audibilityDb >= -24 &&
        isEligibleAttack(a) &&
        (a.sustainConfidence ?? 0) >= HOLD_MIN_SUSTAIN_CONFIDENCE &&
        a.timeMs + a.sustainMs >= h.timeMs + minimum,
    );
    if (!source) continue;
    const answer = hits.slice(i + 1, i + 6).filter((x) => x.timeMs < h.timeMs + minimum + 145);
    if (
      !answer.length ||
      answer.length > 3 ||
      answer.some(
        (x, j) =>
          x.chord ||
          x.timeMs - (answer[j - 1]?.timeMs ?? -Infinity) < CROWDED_GAP.minMs ||
          (x.timeMs < h.timeMs + minimum &&
            x.event.attacks.some(
              (a) => a.source === 'basicPitch' && a.voice === source.voice && isEligibleAttack(a),
            )),
      )
    )
      continue;
    leads.set(h.timeMs, h.timeMs);
    answer.forEach((x) => leads.set(x.timeMs, h.timeMs));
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
  lead: number | undefined,
): number {
  const hand = hands[0];
  if (keys.length === 1) {
    if (lead === hit.timeMs) return hand === 1 ? -10 : 0;
    if (lead !== undefined) {
      const held = times.indexOf(lead);
      if (held >= 0 && hand !== 1 && !(lanes === 5 && held === 2)) {
        const isLeft = held < Math.floor(lanes / 2);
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
  if (isPedal && isLine && hit.timeMs - prev.timeMs >= 300) return shared === 1 ? 4 : 0;
  return shared === 0 ? 4 : 0;
}
