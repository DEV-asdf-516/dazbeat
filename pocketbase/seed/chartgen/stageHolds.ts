import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance, isInRange } from '../../../src/range.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import type { Chart, Note } from '../../../src/rhythm/types.js';
import { snapHoldEndMs, type ChartTimeline, type EventAttack } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { DIFFICULTY_POLICY, HOLD_MIN_SUSTAIN_CONFIDENCE } from './chartPolicy.js';
import { findHand } from './laneAssignment.js';
import { isMelodic, isPitchedAttack } from './stageSound.js';
import type { StageHit } from './stageTypes.js';

interface Sustain {
  readonly note: Note;
  readonly end: number;
  readonly beat: number;
  readonly voice: EventAttack['voice'];
  readonly score: number;
  readonly bar: number;
  readonly hasEmphasis: boolean;
}

export function nextArticulation(timeline: ChartTimeline) {
  // Hit selection can copy an attack. Identify its articulation by
  // measured source time and voice, independent of object identity.
  const id = (a: EventAttack): string => a.voice + '/' + String(a.timeMs);
  const next = new Map<string, number>();
  const recent = new Map<string, number>();
  for (const e of timeline.events.toReversed()) {
    e.attacks.forEach((a) => next.set(id(a), recent.get(a.voice) ?? Infinity));
    for (const a of e.attacks)
      if (isPitchedAttack(a))
        recent.set(a.voice, Math.min(recent.get(a.voice) ?? Infinity, a.timeMs));
  }
  return (a: EventAttack) => next.get(id(a)) ?? Infinity;
}

// Every tail belongs to one measured sound. Cut it before re-articulation,
// an occupied hand, or a new phrase accent. Prefer a playable beat release.
export function playSustains(
  chart: Chart,
  hits: readonly StageHit[],
  timeline: ChartTimeline,
  limits: DifficultyLimits,
  gameEndMs: number,
  next: (a: EventAttack) => number = nextArticulation(timeline),
): Chart {
  const { difficulty: d, laneCount, notes } = chart;
  const policy = DIFFICULTY_POLICY[d];
  const isSimple = policy.duringHold === 'none';
  const keyGap = Math.max(260, policy.minSameLaneGapMs);
  const freeHand = isSimple ? Math.max(170, limits.minReleaseGapMs) : 145;
  const hand = (n: Note) => findHand(laneCount, n.lane);
  const choices: Sustain[] = [];
  const byTime = new Map(hits.map((s) => [s.timeMs, s]));
  for (const [i, n] of notes.entries()) {
    const t = n.timeMs;
    const isStacked = notes[i - 1]?.timeMs === t || notes[i + 1]?.timeMs === t;
    if (isStacked && isSimple) continue;
    const hit = requireDefined(byTime.get(t), 'Missing onset');
    const beat = hit.event.beatIntervalMs;
    if (beat === null || beat <= 0) continue;
    const minimum = Math.ceil(Math.max(limits.minHoldMs, beat * limits.minHoldSpanBeats));
    const start = notes[i + 1]?.timeMs === t ? i + 2 : i + 1;
    const following = notes.slice(start, start + 29);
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
        !isPitchedAttack(a) ||
        getDistance(a.timeMs, t) > JUDGMENT_WINDOWS.perfectMs ||
        a.pitchMidi === null ||
        (a.sustainConfidence ?? 0) < HOLD_MIN_SUSTAIN_CONFIDENCE ||
        a.sustainMs < limits.minHoldMs
      )
        continue;
      if (
        isStacked &&
        (!isMelodic(a) ||
          a.audibilityDb < -18 ||
          a.confidence < 0.32 ||
          (a.sustainConfidence ?? 0) < 0.4)
      )
        continue;
      const hasCounterpoint =
        !!hit.touch &&
        !isSimple &&
        isMelodic(a) &&
        a.audibilityDb >= -17 &&
        (a.sustainConfidence ?? 0) >= 0.43 &&
        following.some(
          (x) =>
            x.timeMs < Math.min(limit, next(a), a.timeMs + a.sustainMs) &&
            byTime
              .get(x.timeMs)
              ?.event.attacks.some(
                (b) =>
                  b.voice !== a.voice &&
                  b.voice !== 'mix' &&
                  b.confidence >= 0.4 &&
                  b.audibilityDb >= -18,
              ),
        );
      if (hit.touch && !hasCounterpoint && hit.touch.shape !== 'legato') {
        const required = {
          easy: 755,
          normal: 440,
          hard: 335,
          expert: 335,
        }[d];
        const decay = hit.touch.part !== a.voice && !a.isAccent ? 1.22 : 1;
        if (a.sustainMs < required * decay && (a.sustainConfidence ?? 0) < 0.8) continue;
      }
      if (hit.touch && isSimple && ((a.sustainConfidence ?? 0) < 0.41 || a.audibilityDb < -18))
        continue;
      const raw = a.timeMs + a.sustainMs;
      const tail = Math.round(snapHoldEndMs(timeline, raw));
      const latest = Math.min(limit, tail, Math.floor(next(a)));
      if (latest < t + minimum) continue;
      const fullBeats = Math.floor(((latest - t) * 2) / beat) / 2;
      const release = t + Math.round(fullBeats * beat);
      const planned = latest === tail || release < t + minimum ? latest : release;
      const together = following.find(
        (x) =>
          isInRange(x.timeMs, t + minimum, latest) &&
          getDistance(x.timeMs, planned) <= JUDGMENT_WINDOWS.perfectMs,
      );
      let end = together?.timeMs ?? planned;
      if (
        !together &&
        end !== Math.floor(next(a)) &&
        following.some((x) => getDistance(x.timeMs, end) <= JUDGMENT_WINDOWS.perfectMs)
      ) {
        const earlier =
          t + Math.floor((end - t - JUDGMENT_WINDOWS.greatMs) / (beat / 2)) * (beat / 2);
        if (
          earlier >= t + minimum &&
          !following.some((x) => getDistance(x.timeMs, earlier) < JUDGMENT_WINDOWS.greatMs)
        )
          end = Math.round(earlier);
        else continue;
      }
      if (
        hit.touch &&
        !hasCounterpoint &&
        end - t < 380 &&
        hit.touch.shape !== 'legato' &&
        !hit.touch.isPeak &&
        !hit.touch.isEntrance &&
        !a.isAccent
      )
        continue;
      const answer = following.filter((x) => x.timeMs < end).length;
      if (
        hit.touch &&
        beat < 355 &&
        !answer &&
        end - t < 510 &&
        !hit.touch.isEntrance &&
        !hit.touch.isBoundary &&
        !(a.isAccent && hit.touch.isPeak) &&
        !together
      )
        continue;
      const landing = following.find((x) => x.timeMs >= end);
      const breath = (landing?.timeMs ?? gameEndMs) - end;
      const score =
        Number(hit.touch?.shape === 'legato') * 1.85 +
        Number(hasCounterpoint && answer > 0) * 1.45 +
        Number(hit.touch?.part === a.voice) * 0.6 +
        ((end - t) / beat) * 0.58 +
        Number(a === hit.attack) * 0.82 +
        Number(isMelodic(a)) * 0.76 +
        Number(a.voice === 'vocal') * 1.3 +
        Number(isStacked && own === 'right') * 0.2 +
        Number(
          !!hit.touch &&
            isStacked &&
            ((a.voice === 'vocal' && own === 'right') || (a.voice === 'melody' && own === 'left')),
        ) *
          0.41 +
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
        hasEmphasis:
          !!hit.touch &&
          ((hasCounterpoint && answer > 0) ||
            hit.touch.isPeak ||
            hit.touch.isEntrance ||
            hit.touch.isBoundary ||
            (hit.touch.shape === 'legato' && hit.touch.part === a.voice) ||
            (a.isAccent && a.audibilityDb >= -13)),
      });
    }
  }
  const selected = new Map<Note, Sustain>();
  const budget = Math.ceil(
    hits.length *
      {
        easy: 0.055,
        normal: 0.065,
        hard: 0.073,
        expert: 0.08,
      }[d],
  );
  for (const s of choices.toSorted((a, b) => b.score - a.score)) {
    if (!hits[0]?.touch && selected.size >= budget) break;
    if (selected.has(s.note)) continue;
    const hasConflict = Array.from(selected.values()).some((other) => {
      const [a, b] = s.note.timeMs < other.note.timeMs ? [s, other] : [other, s];
      if (a.note.timeMs === b.note.timeMs) return true;
      const rest = b.note.timeMs - a.end;
      if (rest < 0)
        return (
          d !== 'expert' ||
          a.voice === b.voice ||
          hand(a.note) === hand(b.note) ||
          getDistance(a.end, b.end) < 140 ||
          rest > -100
        );
      if (hits[0]?.touch) {
        const minimum = {
          easy: 1510,
          normal: 940,
          hard: 570,
          expert: 460,
        }[d];
        if (rest < minimum && (a.voice === b.voice || isSimple)) return true;
        if (a.voice === b.voice && rest < 1.15 * a.beat) return true;
        const separation = {
          easy: 2.75,
          normal: 2.2,
          hard: 1.9,
          expert: 1.5,
        }[d];
        if (!s.hasEmphasis && rest < separation * clamp(a.beat, 515, 740)) return true;
        if (a.voice === b.voice && !s.hasEmphasis && rest < Math.max(1580, a.beat * 2)) return true;
      }
      if (isSimple) {
        if (hits[0]?.touch && d === 'normal')
          return rest < Math.max(300, a.beat * 0.92) || (a.bar === b.bar && rest < a.beat * 1.65);
        if (hits[0]?.touch) return rest < Math.max(440, a.beat * 1.25);
        return getDistance(a.bar, b.bar) < 2 || rest < a.beat;
      }
      if (a.bar === b.bar && rest > a.beat) return true;
      return rest < 130;
    });
    if (hasConflict) continue;
    selected.set(s.note, s);
    if (
      d !== 'expert' ||
      (!hits[0]?.touch && selected.size >= budget) ||
      !byTime.get(s.note.timeMs)?.chord
    )
      continue;
    const partner = choices.find(
      (other) =>
        other.note.timeMs === s.note.timeMs &&
        hand(other.note) !== hand(s.note) &&
        other.voice !== s.voice &&
        getDistance(other.end, s.end) <= 0.5 * s.beat,
    );
    if (!partner) continue;
    const end = Math.min(s.end, partner.end);
    selected.set(s.note, {
      ...s,
      end,
    });
    selected.set(partner.note, {
      ...partner,
      end,
    });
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
