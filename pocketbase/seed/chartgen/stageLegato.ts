import { hasElapsed } from '../../../src/time.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import type { Chart, Note, HoldNote } from '../../../src/rhythm/types.js';
import { snapHoldEndMs, type EventAttack } from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { findHand } from './laneAssignment.js';
import type { PerformanceRow } from './stageFingers.js';
import { isMelodic, isPitchedAttack, type StageContext } from './stageSound.js';

interface Tone {
  readonly voice: EventAttack['voice'];
  readonly until: number;
  readonly attack: EventAttack;
}
interface Link {
  readonly note: Note;
  readonly result: HoldNote;
  readonly source: Tone;
  readonly score: number;
  readonly beat: number;
}
function durations(
  context: StageContext,
  rows: readonly PerformanceRow[],
  limits: DifficultyLimits,
  next: (a: EventAttack) => number,
) {
  const { timeline, gameEndMs } = context;
  const result = new Map<number, Tone[]>();
  for (const { stroke: s } of rows) {
    const t = s.timeMs;
    const beat = s.sound.event.beatIntervalMs;
    if (!beat || beat <= 0) continue;
    const min = Math.ceil(Math.max(limits.minHoldMs, beat * limits.minHoldSpanBeats));
    for (const a of s.sound.attacks) {
      if (
        !isPitchedAttack(a) ||
        !isMelodic(a) ||
        a.pitchMidi === null ||
        getDistance(t, a.timeMs) > JUDGMENT_WINDOWS.perfectMs ||
        a.sustainMs < limits.minHoldMs ||
        (a.sustainConfidence ?? 0) < 0.4 ||
        a.confidence < 0.32 ||
        a.audibilityDb < -18
      )
        continue;
      const tail = Math.round(snapHoldEndMs(timeline, a.timeMs + a.sustainMs));
      const until = Math.min(gameEndMs - 65, tail, Math.floor(next(a)));
      if (until < t + min) continue;
      const list = result.get(t) ?? [];
      list.push({
        voice: a.voice,
        attack: a,
        until,
      });
      result.set(t, list);
    }
  }
  return result;
}

function overlap(a: HoldNote, b: HoldNote): boolean {
  return a.timeMs < b.endTimeMs && b.timeMs < a.endTimeMs;
}

export function resolveLegato(
  chart: Chart,
  rows: readonly PerformanceRow[],
  context: StageContext,
  limits: DifficultyLimits,
  next: (a: EventAttack) => number,
): Chart {
  const { laneCount: k, difficulty: d, notes } = chart;
  if (d !== 'hard' && d !== 'expert') return chart;
  const positions = new Map(rows.map((r) => [r.stroke.timeMs, r]));
  const hand = (n: Note) => findHand(k, n.lane);
  const existing = notes.filter((n): n is HoldNote => n.type === 'hold');
  const sources = durations(context, rows, limits, next);
  const offers: Link[] = [];
  for (const [i, n] of notes.entries()) {
    const t = n.timeMs;
    const row = positions.get(t);
    if (!row || n.type === 'hold' || hand(n) === 'center' || !sources.has(t)) continue;
    const { stroke: s, grip, motion } = row;
    const count = grip.lanes.length;
    if (
      count > 2 ||
      (motion.motion !== 'free' && motion.motion !== 'swing') ||
      existing.some((h) => h.timeMs === t)
    )
      continue;
    if (count === 2 && (s.layers.length < 2 || Math.min(grip.left, grip.right) === 0)) continue;
    const following: Note[] = [];
    const horizon = t + Math.round(s.beat * 4) + 260;
    for (let j = i + 1; j < notes.length; j++) {
      const hit = notes[j];
      if (!hit || hit.timeMs > horizon) break;
      if (hit.timeMs > t) following.push(hit);
    }
    const active = existing.filter((h) => h.timeMs < t && h.endTimeMs > t);
    if (active.length && (d === 'hard' || count > 1 || active.length > 1)) continue;
    const min = Math.ceil(Math.max(limits.minHoldMs, s.beat * limits.minHoldSpanBeats));
    for (const source of sources.get(t) ?? []) {
      if (source.attack.confidence < 0.42 || (source.attack.sustainConfidence ?? 0) < 0.45)
        continue;
      let high = Math.min(source.until, t + Math.round(s.beat * 4));
      for (const x of following) {
        if (x.timeMs > high + 260) break;
        if (n.lane === x.lane) high = Math.min(high, x.timeMs - 260);
        else if (hand(x) === 'center' || hand(x) === hand(n)) high = Math.min(high, x.timeMs - 115);
      }
      if (high < t + min) continue;
      const landing = following.findLast(
        (x) =>
          isInRange(x.timeMs, t + min, high) &&
          high - x.timeMs <= Math.min(0.45 * s.beat, 180) &&
          x.type === 'tap' &&
          hand(x) !== 'center' &&
          hand(x) !== hand(n) &&
          (positions.get(x.timeMs)?.grip.lanes.length === 1 ||
            (!!s.sound.touch &&
              high - x.timeMs <= 55 &&
              x.timeMs - t >= 380 &&
              following
                .filter((y) => y.timeMs === x.timeMs)
                .every((y) => y.type === 'tap' && hand(y) === hand(x)))),
      );
      const end = landing?.timeMs ?? high;
      if (
        !landing &&
        (end !== source.until || following.some((x) => getDistance(x.timeMs, end) < 115))
      )
        continue;
      const answers = following.filter((x) => x.timeMs < end);
      if (answers.some((x) => x.type === 'hold')) continue;
      const isOverlap = active.length > 0;
      if (
        !landing &&
        !isOverlap &&
        answers.length === 0 &&
        count === 1 &&
        !(
          s.sound.touch?.shape === 'legato' &&
          s.sound.touch.part === source.voice &&
          end - t >= 575 &&
          (source.attack.sustainConfidence ?? 0) >= 0.55 &&
          source.attack.audibilityDb >= -14
        )
      )
        continue;
      if (
        !isOverlap &&
        count === 1 &&
        !answers.length &&
        end - t < 1.12 * s.beat &&
        !s.sound.event.isAccent
      )
        continue;
      const hasAnswer =
        s.sound.touch &&
        answers.some((x) =>
          positions
            .get(x.timeMs)
            ?.stroke.layers.some(
              (a) => a.voice !== source.voice && a.confidence >= 0.43 && a.audibilityDb >= -16,
            ),
        );
      if (
        !landing &&
        !isOverlap &&
        end - t < Math.max(440, 1.2 * s.beat) &&
        !(hasAnswer && end - t >= 365)
      )
        continue;
      const result: HoldNote = {
        type: 'hold',
        timeMs: t,
        endTimeMs: end,
        lane: n.lane,
      };
      const score =
        Number(isOverlap) * 1.25 +
        Number(landing !== undefined) * 0.84 +
        Number(count === 2) * 0.53 +
        Number(s.sound.touch?.shape === 'legato' && source.voice === s.sound.touch.part) * 1.5 +
        Math.min(2, answers.length) * 0.46 +
        Number(source.voice === 'vocal') * 0.53 +
        (source.attack.sustainConfidence ?? 0) +
        Number(s.sound.event.isAccent) * 0.25 +
        Number((source.voice === 'vocal') === (hand(n) === 'right')) * 0.16;
      offers.push({
        note: n,
        result,
        source,
        score,
        beat: s.beat,
      });
    }
  }
  const chosen = new Map<Note, HoldNote>();
  const held = [...existing];
  for (const link of offers.sort((a, b) => b.score - a.score)) {
    const { note, result, source, beat } = link;
    if (chosen.has(note)) continue;
    const shared = held.filter((h) => overlap(h, result));
    if (shared.length > 1) continue;
    if (shared.length === 1) {
      const a = shared[0];
      if (
        !a ||
        d !== 'expert' ||
        hand(a) === hand(note) ||
        a.timeMs >= result.timeMs ||
        !hasElapsed(result.timeMs, a.endTimeMs, 120) ||
        !hasElapsed(a.endTimeMs, result.endTimeMs, 155) ||
        !existing.includes(a)
      )
        continue;
      const partners = sources.get(a.timeMs)?.filter((x) => x.until >= a.endTimeMs) ?? [];
      if (!partners.length || partners.some((x) => x.voice === source.voice)) continue;
    }
    const rest = d === 'hard' ? Math.max(200, beat * 0.6) : 155;
    if (
      held.some(
        (h) =>
          !shared.includes(h) &&
          (getDistance(h.timeMs, result.endTimeMs) < rest ||
            getDistance(h.endTimeMs, result.timeMs) < rest ||
            getDistance(h.timeMs, result.timeMs) < rest),
      )
    )
      continue;
    if (
      held.some(
        (h) => h.timeMs === result.timeMs || getDistance(h.endTimeMs, result.endTimeMs) < 145,
      )
    )
      continue;
    if (
      held.some(
        (h) =>
          h.timeMs < result.timeMs &&
          result.timeMs < h.endTimeMs &&
          notes.some((n) => n.timeMs > result.timeMs && n.timeMs < h.endTimeMs),
      )
    )
      continue;
    chosen.set(note, result);
    held.push(result);
  }
  return {
    ...chart,
    notes: notes.map((n) => chosen.get(n) ?? n),
  };
}
