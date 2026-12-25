import { getDistance, isInRange } from '../../../src/range.js';
import type { Chart, LaneCount, Note } from '../../../src/rhythm/types.js';
import {
  findAttackToleranceMs,
  isEligibleAttack,
  snapHoldEndMs,
  type ChartEvent,
  type EventAttack,
} from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { measureOnset, type MeasureContext } from './chartMetrics.js';
import { DIFFICULTY_POLICY, HOLD_MIN_SUSTAIN_CONFIDENCE, REVIEW } from './chartPolicy.js';
import { findHand } from './laneAssignment.js';
import { assessReach, endMs } from './performanceMotion.js';
import { describeSlot, type Phrase } from './phrasePlan.js';
import { scaleByBeat } from './rhythmLine.js';

type Part = EventAttack['voice'];
type Role = 'launch' | 'soar' | 'answer' | 'breath' | 'duet' | 'relay';

export interface SustainMove {
  readonly kind: Role;
  readonly breathReason?: 'recovery' | 'crowding';
  readonly timeMs: number;
  readonly endTimeMs: number;
  readonly lane: number;
  readonly voice: Part;
  readonly eventMs: number;
  readonly attack: EventAttack;
  readonly targetMs: number | null;
  readonly partnerMs: number | null;
  readonly partnerVoice: Part | null;
  readonly phrase: number;
  readonly bar: number;
  readonly energy: number;
  readonly beatMs: number;
  readonly pitchRank: number;
  readonly answerCount: number;
}

interface Tone {
  readonly note: Note;
  readonly laneCount: LaneCount;
  readonly event: ChartEvent;
  readonly phrase: Phrase;
  readonly attack: EventAttack;
  readonly beat: number;
  readonly pitchRank: number;
  readonly score: number;
  readonly latest: number;
  readonly minimum: number;
  readonly following: readonly Note[];
  readonly nextKey: number;
}

export interface Figure {
  readonly moves: readonly SustainMove[];
  readonly first: number;
  readonly last: number;
  readonly weight: number;
  readonly additions: number;
  readonly durationAdded: number;
  readonly motif: string | null;
}

const MIN_DB = -24;
const canSing = (a: EventAttack): boolean =>
  isEligibleAttack(a) &&
  a.source === 'basicPitch' &&
  a.pitchMidi !== null &&
  (a.voice === 'vocal' || a.voice === 'melody' || a.voice === 'bass');

// Never transfer the pitch of a vocal to a simultaneous bass attack. Rank each
// part in its own register and stop the tail at a new articulation of that part.
function describeVoices(events: readonly ChartEvent[]) {
  const byPart = new Map<Part, number[]>();
  const next = new Map<EventAttack, number>();
  const upcoming = new Map<Part, number>();
  for (const e of events.toReversed()) {
    for (const a of e.attacks) {
      if (!canSing(a) || a.pitchMidi === null) continue;
      next.set(a, upcoming.get(a.voice) ?? Infinity);
      if (a.audibilityDb < MIN_DB) continue;
      const values = byPart.get(a.voice) ?? [];
      values.push(a.pitchMidi);
      byPart.set(a.voice, values);
    }
    for (const a of e.attacks.toReversed()) if (canSing(a)) upcoming.set(a.voice, a.timeMs);
  }
  const rank = (a: EventAttack): number => {
    const pitches = byPart.get(a.voice) ?? [];
    const pitch = a.pitchMidi ?? 0;
    return pitches.length < 5 ? 0 : pitches.filter((p) => p < pitch).length / pitches.length;
  };
  return {
    next,
    rank,
  };
}

function locateTones(
  chart: Chart,
  context: MeasureContext,
  limits: DifficultyLimits,
  protectedTimes: ReadonlySet<number> | 'fixed',
) {
  const { timeline, phrasePlan, gameEndMs, envelope } = context;
  const { notes, offsetMs, laneCount, difficulty } = chart;
  const policy = DIFFICULTY_POLICY[difficulty];
  const isSolo = policy.duringHold === 'none';
  const isFixed = protectedTimes === 'fixed';
  // All full-set attacks have already been assigned a finger. Preserve them,
  // including the staged holds on the two charts whose input is rhythm-15.
  const isAlreadyStaged = isFixed && laneCount === 4 && !isSolo;
  const keyGap = Math.max(REVIEW.fastJackMs, policy.minSameLaneGapMs, limits.minReleaseGapMs);
  const handGap = Math.max(limits.minGapMs, limits.minReleaseGapMs);
  const { next, rank } = describeVoices(timeline.events);
  const events = new Map<number, ChartEvent[]>();
  for (const e of timeline.events) {
    const key = Math.round(e.timeMs + offsetMs);
    events.set(key, [...(events.get(key) ?? []), e]);
  }
  const tolerance = findAttackToleranceMs(timeline, ['basicPitch']);
  const pulse = (timeMs: number): number =>
    envelope ? measureOnset(timeMs - offsetMs, envelope, context.audioToVideoOffsetMs) : 0;
  const tones: Tone[] = [];
  for (const [i, note] of notes.entries()) {
    const t = note.timeMs;
    if (isAlreadyStaged && note.type === 'hold') continue;
    if (notes[i - 1]?.timeMs === t || notes[i + 1]?.timeMs === t) continue;
    const group = events.get(t);
    if (group?.length !== 1) continue;
    const [event] = group;
    if (event === undefined) continue;
    if (event.beatIntervalMs === null) continue;
    const phrase = phrasePlan.phraseOfBar.get(event.bar);
    if (!phrase) continue;
    const beat = event.beatIntervalMs;
    const required = scaleByBeat(
      {
        minMs: limits.minHoldMs,
        beats: limits.minHoldSpanBeats,
      },
      beat,
    );
    const minimum = Math.max(
      limits.minHoldMs,
      Math.ceil(beat * (difficulty === 'easy' ? 1.4 : 0.69)),
    );
    const onset = pulse(t);
    for (const attack of event.attacks) {
      if (
        !canSing(attack) ||
        (attack.sustainConfidence ?? 0) < HOLD_MIN_SUSTAIN_CONFIDENCE ||
        attack.audibilityDb < MIN_DB ||
        attack.sustainMs < limits.minHoldMs ||
        getDistance(attack.timeMs + offsetMs, t) > tolerance
      )
        continue;
      const isLead = phrasePlan.leadOfBar.get(event.bar) === attack.voice;
      if (note.type === 'hold' && !isLead) continue;
      if (!isLead && !attack.isAccent && onset < 0.35 && attack.audibilityDb < -15) continue;
      const raw = attack.timeMs + attack.sustainMs;
      const soundEnd = Math.min(raw, next.get(attack) ?? Infinity) + offsetMs;
      const isShort = soundEnd - t < required;
      if (isShort && note.type === 'tap') continue;
      if (
        note.type === 'hold' &&
        Math.round(snapHoldEndMs(timeline, raw) + offsetMs) < note.endTimeMs
      )
        continue;
      const following = notes.slice(i + 1);
      const choices =
        isFixed || laneCount !== 4 || note.type === 'hold' || protectedTimes.has(t)
          ? [note.lane]
          : [note.lane, ...[0, 1, 2, 3].filter((k) => k !== note.lane)];
      for (const lane of choices) {
        const isChanged = lane !== note.lane;
        const cost = isChanged ? assessReach(notes, t, lane, limits.comfortLaneGapMs, false) : 0;
        if (cost === null || cost >= 1) continue;
        const nextKey = following.find((n) => n.lane === lane)?.timeMs ?? Infinity;
        // The center key is shared. A center sustain owns the entire slot,
        // and a side sustain must release before the next center attack.
        const owner = findHand(laneCount, lane);
        const hand =
          following.find((n) => findHand(laneCount, n.lane) === owner)?.timeMs ?? Infinity;
        const freeAt =
          following.find(
            (n) => isSolo || owner === 'center' || findHand(laneCount, n.lane) === 'center',
          )?.timeMs ?? Infinity;
        const recovery = isSolo ? limits.minReleaseGapMs : handGap;
        const latest = isShort
          ? t
          : Math.floor(
              Math.min(
                gameEndMs,
                soundEnd,
                snapHoldEndMs(timeline, raw) + offsetMs,
                nextKey - keyGap,
                hand - handGap,
                freeAt - Math.max(74, recovery),
                t + beat * 4,
              ),
            );
        if (latest - t < minimum && note.type === 'tap') continue;
        const pitchRank = rank(attack);
        const score =
          Number(isLead) * 0.44 +
          Number(attack.isAccent) * 0.45 +
          Math.min(1, onset) * 0.48 +
          Math.min(2.5, (latest - t) / beat) * 0.48 +
          (attack.sustainConfidence ?? 0) * 0.85 +
          (attack.audibilityDb - MIN_DB) * 0.035 -
          cost -
          Number(isChanged) * 0.86 +
          Number(
            attack.voice === 'bass' ? lane === 0 : pitchRank > 0.77 && lane === laneCount - 1,
          ) *
            0.21 +
          Number(owner === 'center' && isLead) * 0.42;
        tones.push({
          laneCount,
          note: isChanged
            ? {
                ...note,
                lane,
              }
            : note,
          event,
          phrase,
          attack,
          beat,
          pitchRank,
          score,
          latest,
          minimum,
          following,
          nextKey,
        });
      }
    }
  }
  return {
    tones,
    events,
    pulse,
  };
}

function release(tone: Tone, desired: number): number {
  // Put the release on the pulse when it is close. A release 20 ms before
  // an unrelated key press feels like a missed chord.
  const { note, following, latest, beat, laneCount } = tone;
  const end = Math.min(latest, Math.floor(desired));
  const unit = beat / 4;
  const snap = Math.round(note.timeMs + Math.floor((end - note.timeMs + 0.5) / unit) * unit);
  let result = snap <= end && end - snap <= Math.min(65, unit * 0.55) ? snap : end;
  for (const n of following) {
    if (n.timeMs > result + 74) break;
    if (getDistance(n.timeMs, result) >= 74) continue;
    if (n.timeMs <= end && findHand(laneCount, n.lane) !== findHand(laneCount, note.lane))
      result = n.timeMs;
    else result = n.timeMs - 80;
    break;
  }
  return result;
}

function makeMove(
  tone: Tone,
  kind: Role,
  endTimeMs: number,
  targetMs: number | null,
  partner?: Tone,
): SustainMove {
  const { note, event, attack, phrase, beat, pitchRank, following } = tone;
  return {
    kind,
    timeMs: note.timeMs,
    endTimeMs,
    lane: note.lane,
    voice: attack.voice,
    eventMs: event.timeMs,
    attack,
    targetMs,
    partnerMs: partner?.note.timeMs ?? null,
    partnerVoice: partner?.attack.voice ?? null,
    phrase: phrase.index,
    bar: event.bar,
    energy: phrase.energy,
    beatMs: beat,
    pitchRank,
    answerCount: following.filter(
      (n) => n.type === 'tap' && n.timeMs < endTimeMs && n.timeMs !== partner?.note.timeMs,
    ).length,
  };
}

export function scoreFigures(
  chart: Chart,
  context: MeasureContext,
  limits: DifficultyLimits,
  protectedTimes: ReadonlySet<number> | 'fixed',
): Figure[] {
  const { tones, events, pulse } = locateTones(chart, context, limits, protectedTimes);
  const figures: Figure[] = [];
  const holds = chart.notes.filter((n) => n.type === 'hold');
  const isExpert = chart.difficulty === 'expert';
  const handOf = (lane: number) => findHand(chart.laneCount, lane);
  const build = (parts: readonly Tone[], moves: readonly SustainMove[], weight: number): void => {
    const [first] = parts;
    const [head] = moves;
    if (!first || !head) return;
    const start = head.timeMs;
    const end = Math.max(...moves.map((m) => m.endTimeMs));
    // Reserve the complete interval for this phrase, including the hand-off.
    if (
      holds.some((h) => !parts.some((p) => p.note === h) && h.endTimeMs > start && h.timeMs < end)
    )
      return;
    const edits: SustainMove[] = [];
    let additions = 0,
      durationAdded = 0;
    for (const [i, tone] of parts.entries()) {
      const m = moves[i];
      if (!m) return;
      if (tone.note.type === 'hold' && m.endTimeMs === tone.note.endTimeMs && parts.length > 1)
        continue;
      if (m.endTimeMs - m.timeMs < tone.minimum || m.endTimeMs > tone.latest) return;
      edits.push(m);
      if (
        tone.following.some(
          (n) => n.timeMs !== m.endTimeMs && getDistance(n.timeMs, m.endTimeMs) < 74,
        )
      )
        return;
      const change = m.endTimeMs - endMs(tone.note);
      if (tone.note.type === 'tap') additions++;
      else if (
        getDistance(change, 0) < 65 ||
        (change < 0 && head.kind !== 'launch' && head.kind !== 'relay')
      )
        return;
      durationAdded += Math.max(0, change);
      if (tone.nextKey - m.endTimeMs < Math.max(300, tone.beat)) weight -= 1.26;
    }
    if (!edits.length) return;
    const slot = describeSlot(first.event, first.phrase.firstBar);
    const motif =
      slot === undefined ? null : [first.phrase.motif, slot, head.voice, head.kind].join('|');
    figures.push({
      moves: edits,
      first: start,
      last: end,
      weight,
      additions,
      durationAdded,
      motif,
    });
  };
  for (const [i, tone] of tones.entries()) {
    const { note, beat, score, phrase, attack, pitchRank, following, latest, minimum } = tone;
    const t = note.timeMs;
    const end = release(tone, latest);
    if (note.type === 'hold') {
      // A clipped syllable right before a burst is a better tap than a
      // hold whose release asks the same hand to press immediately.
      const hand = following.find((n) => handOf(n.lane) === handOf(note.lane));
      const oldEnd = note.endTimeMs;
      if (
        oldEnd - t <= beat * 1.6 &&
        (following[0]?.timeMs ?? Infinity) >= oldEnd &&
        !holds.some((h) => h.timeMs < t && h.endTimeMs > t)
      ) {
        figures.push({
          moves: [
            {
              ...makeMove(tone, 'breath', t, null),
              breathReason: 'crowding',
            },
          ],
          first: t,
          last: oldEnd,
          weight: score + pitchRank + Number(attack.isAccent) * 1.2 + (oldEnd - t) / beat,
          additions: 0,
          durationAdded: 0,
          motif: null,
        });
      }
      const run = following.filter((n) => n.timeMs >= oldEnd && n.timeMs - oldEnd <= beat);
      if (
        hand &&
        hand.timeMs - oldEnd < limits.minGapMs &&
        end - t < minimum &&
        new Set(run.map((n) => n.timeMs)).size >= 2 &&
        !holds.some((h) => h !== note && h.timeMs < oldEnd && h.endTimeMs > t)
      ) {
        figures.push({
          moves: [
            {
              ...makeMove(tone, 'breath', t, null),
              breathReason: 'recovery',
            },
          ],
          first: t,
          last: oldEnd,
          weight: score + 2.2,
          additions: 0,
          durationAdded: 0,
          motif: null,
        });
      }
    }
    if (latest === t) continue;
    const durationMs = end - t;
    const isPeak = attack.voice !== 'bass' && pitchRank >= 0.77;
    const isLong = durationMs >= beat * 1.22;
    const taps = following.filter((n) => n.timeMs < end);
    const nextHit = following[taps.length]?.timeMs ?? Infinity;
    if (isPeak && durationMs >= beat * 0.92)
      build([tone], [makeMove(tone, 'soar', end, null)], score + 2 + pitchRank + Number(isLong));
    if (
      taps.length >= (isExpert ? 2 : 1) &&
      taps.every((n) => n.type === 'tap') &&
      (attack.voice === 'bass' || isLong || taps.length >= 2)
    )
      build(
        [tone],
        [makeMove(tone, 'answer', end, taps[0]?.timeMs ?? null)],
        score + 1.6 + Math.min(3, taps.length) * 0.55 + phrase.energy,
      );
    if (
      isLong &&
      nextHit - end >= beat * 0.58 &&
      taps.length === 0 &&
      (attack.voice !== 'bass' || attack.isAccent)
    )
      build([tone], [makeMove(tone, 'breath', end, null)], score + 1.45 + (1 - phrase.energy));
    // Find a real landing, not just a section label. Leave a quarter or half
    // beat of silence in the holding hand before the next accented attack.
    for (const [j, n] of following.entries()) {
      if (n.timeMs > latest + beat * 0.77) break;
      if (n.timeMs < t + minimum + limits.minGapMs || following[j - 1]?.timeMs === n.timeMs)
        continue;
      const target = events.get(n.timeMs)?.[0];
      if (!target) continue;
      const nextPhrase = context.phrasePlan.phraseOfBar.get(target.bar);
      const isChord = following[j + 1]?.timeMs === n.timeMs;
      const hasDrums = target.attacks.some(
        (a) => isEligibleAttack(a) && (a.voice === 'kick' || a.voice === 'snare'),
      );
      const lift = (nextPhrase?.energy ?? 0) - phrase.energy;
      const strong = pulse(n.timeMs);
      if (strong < 0.55 || !(isChord || (hasDrums && (target.isAccent || lift >= 0.17)))) continue;
      const gap = beat * (isChord || lift >= 0.17 ? 0.5 : 0.25);
      const land = release(tone, n.timeMs - Math.max(gap, limits.minGapMs));
      if (
        n.timeMs - land > beat * 0.77 ||
        following.some((x) => x.timeMs >= land && x.timeMs < n.timeMs)
      )
        continue;
      build(
        [tone],
        [makeMove(tone, 'launch', land, n.timeMs)],
        score + 2.3 + Math.min(1.5, strong) + Number(isChord) + Math.max(0, lift) * 3,
      );
      break;
    }
    if (chart.difficulty === 'easy' || handOf(note.lane) === 'center') continue;
    for (let j = i + 1; j < tones.length; j++) {
      const other = tones[j];
      if (!other) break;
      const u = other.note.timeMs;
      if (u > latest + beat) break;
      if (
        handOf(other.note.lane) === 'center' ||
        handOf(note.lane) === handOf(other.note.lane) ||
        u <= t ||
        other.latest === u
      )
        continue;
      const otherEnd =
        other.note.type === 'hold' ? other.note.endTimeMs : release(other, other.latest);
      const firstEnd = note.type === 'hold' && note.endTimeMs <= latest ? note.endTimeMs : end;
      const isDifferent = attack.voice !== other.attack.voice;
      const combined = (score + other.score) * 0.78 + Number(isDifferent) * 0.85;
      if (
        isExpert &&
        isDifferent &&
        firstEnd - u >= Math.max(100, 0.22 * beat) &&
        otherEnd - firstEnd >= 95 &&
        otherEnd - u >= other.minimum
      ) {
        build(
          [tone, other],
          [
            makeMove(tone, 'duet', firstEnd, null, other),
            makeMove(other, 'duet', otherEnd, null, tone),
          ],
          combined + 3.2,
        );
      }
      const pass =
        note.type === 'hold' && isInRange(u - note.endTimeMs, limits.minGapMs, beat * 0.84)
          ? note.endTimeMs
          : release(tone, u - Math.max(limits.minGapMs, beat * 0.25));
      if (u - pass > beat * 0.84 || following.some((x) => x.timeMs >= pass && x.timeMs < u))
        continue;
      if (!isDifferent && getDistance(attack.pitchMidi ?? 0, other.attack.pitchMidi ?? 0) < 2)
        continue;
      build(
        [tone, other],
        [
          makeMove(tone, 'relay', pass, null, other),
          makeMove(other, 'relay', otherEnd, null, tone),
        ],
        combined + 1.9,
      );
    }
  }
  return figures;
}
