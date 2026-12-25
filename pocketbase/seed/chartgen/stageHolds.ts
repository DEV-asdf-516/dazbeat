import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { Chart, Note } from '../../../src/rhythm/types.js';
import {
  isEligibleAttack,
  snapHoldEndMs,
  type ChartTimeline,
  type EventAttack,
} from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { DIFFICULTY_POLICY, HOLD_MIN_SUSTAIN_CONFIDENCE } from './chartPolicy.js';
import { findHand } from './laneAssignment.js';
import { isMelodic } from './stageSound.js';
import type { StageHit } from './stageTypes.js';

interface Sustain {
  readonly note: Note;
  readonly end: number;
  readonly beat: number;
  readonly voice: EventAttack['voice'];
  readonly score: number;
  readonly bar: number;
}

// Every tail belongs to one measured sound. Cut it before re-articulation,
// an occupied hand, or a new phrase accent. Prefer a playable beat release.
export function playSustains(
  chart: Chart,
  hits: readonly StageHit[],
  timeline: ChartTimeline,
  limits: DifficultyLimits,
  gameEndMs: number,
): Chart {
  const { difficulty: d, laneCount, notes } = chart;
  const policy = DIFFICULTY_POLICY[d];
  const isSimple = policy.duringHold === 'none';
  const keyGap = Math.max(200, policy.minSameLaneGapMs);
  const freeHand = isSimple ? Math.max(170, limits.minReleaseGapMs) : 145;
  const hand = (n: Note) => findHand(laneCount, n.lane);
  const choices: Sustain[] = [];
  // Hit selection can copy an attack. Identify its articulation by
  // measured source time and voice, independent of object identity.
  const id = (a: EventAttack): string => a.voice + '/' + String(a.timeMs);
  const next = new Map<string, number>();
  const recent = new Map<string, number>();
  for (const e of timeline.events.toReversed()) {
    e.attacks.forEach((a) => next.set(id(a), recent.get(a.voice) ?? Infinity));
    for (const a of e.attacks)
      if (a.source === 'basicPitch' && a.audibilityDb >= -24 && isEligibleAttack(a))
        recent.set(a.voice, a.timeMs);
  }
  const byTime = new Map(hits.map((s) => [s.timeMs, s]));
  for (const [i, n] of notes.entries()) {
    const t = n.timeMs;
    if (notes[i - 1]?.timeMs === t || notes[i + 1]?.timeMs === t) continue;
    const hit = requireDefined(byTime.get(t), 'Missing onset');
    const beat = hit.event.beatIntervalMs;
    if (beat === null || beat <= 0) continue;
    const minimum = Math.ceil(Math.max(limits.minHoldMs, beat * limits.minHoldSpanBeats));
    const following = notes.slice(i + 1, i + 30);
    const own = hand(n);
    let limit = Math.floor(
      Math.min(gameEndMs - 65, t + Math.max(minimum, beat * (isSimple ? 3.6 : 4.6))),
    );
    for (const other of following) {
      if (other.timeMs > limit + keyGap) break;
      if (other.lane === n.lane) limit = Math.min(limit, other.timeMs - keyGap);
      else if (isSimple || own === 'center' || hand(other) === 'center' || hand(other) === own)
        limit = Math.min(limit, other.timeMs - freeHand);
    }
    if (limit < t + minimum) continue;
    for (const a of hit.event.attacks) {
      if (
        !isEligibleAttack(a) ||
        a.source !== 'basicPitch' ||
        a.pitchMidi === null ||
        a.audibilityDb < -24 ||
        (a.sustainConfidence ?? 0) < HOLD_MIN_SUSTAIN_CONFIDENCE ||
        a.sustainMs < limits.minHoldMs
      )
        continue;
      const raw = a.timeMs + a.sustainMs;
      const tail = Math.round(snapHoldEndMs(timeline, raw));
      const latest = Math.min(limit, tail, Math.floor(next.get(id(a)) ?? Infinity));
      if (latest < t + minimum) continue;
      const fullBeats = Math.floor(((latest - t) * 2) / beat) / 2;
      const release = t + Math.round(fullBeats * beat);
      const end = latest === tail || release < t + minimum ? latest : release;
      const answer = following.filter((x) => x.timeMs < end).length;
      const landing = following.find((x) => x.timeMs >= end);
      const breath = (landing?.timeMs ?? gameEndMs) - end;
      const score =
        ((end - t) / beat) * 0.58 +
        Number(a === hit.attack) * 0.82 +
        Number(isMelodic(a)) * 0.76 +
        Number(hit.shape === 'lift' || hit.shape === 'break') * 0.67 +
        Number(a.isAccent) * 0.65 +
        Number(breath >= beat * 0.45) * 0.55 +
        Math.min(2, answer) * 0.84 +
        (a.sustainConfidence ?? 0);
      choices.push({
        note: n,
        beat,
        voice: a.voice,
        score,
        end,
        bar: hit.event.bar,
      });
    }
  }
  const selected = new Map<Note, Sustain>();
  const budget = Math.ceil(
    hits.length *
      {
        easy: 0.055,
        normal: 0.065,
        hard: 0.067,
        expert: 0.062,
      }[d],
  );
  for (const s of choices.toSorted((a, b) => b.score - a.score)) {
    if (selected.size >= budget) break;
    if (selected.has(s.note)) continue;
    const hasConflict = Array.from(selected.values()).some((other) => {
      const [a, b] = s.note.timeMs < other.note.timeMs ? [s, other] : [other, s];
      const rest = b.note.timeMs - a.end;
      if (rest < 0)
        return (
          d !== 'expert' ||
          a.voice === b.voice ||
          hand(a.note) === hand(b.note) ||
          getDistance(a.end, b.end) < 140 ||
          rest > -100
        );
      if (isSimple) return getDistance(a.bar, b.bar) < 2 || rest < a.beat;
      if (a.bar === b.bar && rest > a.beat) return true;
      return rest < 130;
    });
    if (!hasConflict) selected.set(s.note, s);
  }
  return {
    ...chart,
    notes: notes.map((n) => {
      const held = selected.get(n);
      return held
        ? {
            ...n,
            type: 'hold',
            endTimeMs: held.end,
          }
        : n;
    }),
  };
}
