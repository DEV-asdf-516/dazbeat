import { requireDefined } from '../../../src/invariant.js';
import { clamp, getDistance, getFraction } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Difficulty, Lane, LaneCount, Note } from '../../../src/rhythm/types.js';
import type { EventPosition } from './beatGrid.js';
import {
  CROWDED_GAP,
  DIFFICULTY_POLICY,
  LANE_LAYOUTS,
  LEFT_DRUM_LAYERS,
  MIN_PHRASE_PITCH_RANGE,
  MIN_REPEAT_BAR_NOTES,
  PHRASE_GAP,
  PITCHED_LAYERS,
} from './chartPolicy.js';
import { scaleByBeat, type DifficultyPlan, type PlannedNote } from './noteSelection.js';

export type Hand = 'left' | 'right' | 'center';

export interface PitchRange {
  minMidi: number;
  maxMidi: number;
}

interface PlacedLanes {
  readonly lane: Lane;
  readonly pairLane: Lane | undefined;
}

interface BarPattern {
  readonly signature: string | null;
  readonly noteIndices: readonly number[];
}

export function describePosition(position: EventPosition): string {
  switch (position.kind) {
    case 'grid':
      return `${position.division}:${position.beatInBar}+${position.numerator}/${position.denominator}`;
    case 'offGrid':
      return `offGrid:${position.beatInBar}`;
    case 'ungridded':
      return 'ungridded';
  }
}

export function describeSound(note: PlannedNote): string {
  const layer = note.event.primaryLayer;
  if (PITCHED_LAYERS.includes(layer)) {
    return 'pitched';
  }
  return LEFT_DRUM_LAYERS.includes(layer) ? 'leftDrum' : 'rightDrum';
}

function findBarPatterns(notes: readonly PlannedNote[]): Map<number, BarPattern> {
  const indicesByBar = new Map<number, number[]>();
  for (const [index, note] of notes.entries()) {
    const indices = indicesByBar.get(note.event.bar) ?? [];
    indices.push(index);
    indicesByBar.set(note.event.bar, indices);
  }
  const patterns = new Map<number, BarPattern>();
  for (const [bar, noteIndices] of indicesByBar) {
    const barNotes = noteIndices.map((index) =>
      requireDefined(notes[index], 'Missing note', index),
    );
    const griddedCount = barNotes.filter((note) => note.event.position.kind !== 'ungridded').length;
    const signature = barNotes
      .map((note, slot) => {
        const previousPitch = barNotes[slot - 1]?.event.pitchMidi ?? null;
        const pitch = note.event.pitchMidi;
        const direction =
          previousPitch === null || pitch === null ? 0 : Math.sign(pitch - previousPitch);
        return [
          describePosition(note.event.position),
          describeSound(note),
          direction,
          note.isChord,
          note.length.kind,
        ].join('|');
      })
      .join(';');
    patterns.set(bar, {
      signature: griddedCount >= MIN_REPEAT_BAR_NOTES ? signature : null,
      noteIndices,
    });
  }
  return patterns;
}

export function findPhraseRanges(notes: readonly PlannedNote[]): (PitchRange | null)[] {
  const ranges: (PitchRange | null)[] = [];
  for (const [index, note] of notes.entries()) {
    const { event } = note;
    const pitch = event.pitchMidi;
    if (!PITCHED_LAYERS.includes(event.primaryLayer) || pitch === null) {
      ranges.push(null);
      continue;
    }
    const previousNote = notes[index - 1];
    const previousRange = ranges[index - 1] ?? null;
    const gapLimitMs =
      event.beatIntervalMs === null
        ? PHRASE_GAP.ungriddedMs
        : PHRASE_GAP.beats * event.beatIntervalMs;
    if (
      previousNote !== undefined &&
      previousRange !== null &&
      event.timeMs - previousNote.event.timeMs <= gapLimitMs
    ) {
      previousRange.minMidi = Math.min(previousRange.minMidi, pitch);
      previousRange.maxMidi = Math.max(previousRange.maxMidi, pitch);
      ranges.push(previousRange);
    } else {
      ranges.push({
        minMidi: pitch,
        maxMidi: pitch,
      });
    }
  }
  return ranges;
}

export function findHand(laneCount: LaneCount, lane: Lane): Hand {
  if (lane < Math.floor(laneCount / 2)) {
    return 'left';
  }
  return lane >= Math.ceil(laneCount / 2) ? 'right' : 'center';
}

export function assignLanes(
  plan: DifficultyPlan,
  difficulty: Difficulty,
  laneCount: LaneCount,
  offsetMs: number,
): readonly Note[] {
  const policy = DIFFICULTY_POLICY[difficulty];
  const layout = LANE_LAYOUTS[laneCount];
  const lanes = getLanes(laneCount);
  const notes = plan.notes;
  const phraseRanges = findPhraseRanges(notes);
  const barPatterns = findBarPatterns(notes);

  const mirrorOf = (lane: Lane): Lane => laneCount - 1 - lane;
  const nearestLane = (origin: Lane, isAllowed: (lane: Lane) => boolean): Lane | undefined =>
    lanes
      .filter((lane) => isAllowed(lane))
      .toSorted((a, b) => getDistance(a, origin) - getDistance(b, origin) || a - b)[0];

  const busyUntilMs = lanes.map(() => Number.NEGATIVE_INFINITY);
  const isUsable = (lane: Lane, timeMs: number): boolean =>
    Math.round(timeMs + offsetMs) >
    Math.round(requireDefined(busyUntilMs[lane], 'Missing lane', lane) + offsetMs);

  let previous: { timeMs: number; lanes: readonly Lane[]; pitchMidi: number | null } | undefined;
  const recentHands: { timeMs: number; hand: Hand }[] = [];
  let centerTurn = 0;
  const drumTurns: Record<'left' | 'right', number> = {
    left: 0,
    right: 0,
  };
  const finishedBars: { signature: string; lanes: readonly PlacedLanes[] }[] = [];
  const currentBarLanes: PlacedLanes[] = [];
  let copiedLanes: readonly PlacedLanes[] | undefined;
  const result: Note[] = [];

  const pickDefaultLane = (index: number, note: PlannedNote): Lane => {
    const { event } = note;
    const range = phraseRanges[index] ?? null;
    if (PITCHED_LAYERS.includes(event.primaryLayer)) {
      if (
        range !== null &&
        event.pitchMidi !== null &&
        range.maxMidi - range.minMidi >= MIN_PHRASE_PITCH_RANGE
      ) {
        return Math.round(
          getFraction(event.pitchMidi, range.minMidi, range.maxMidi) * (laneCount - 1),
        );
      }
      const lane = requireDefined(
        layout.centerPair[centerTurn % layout.centerPair.length],
        'Missing center lane',
      );
      centerTurn += 1;
      return lane;
    }
    const hand = LEFT_DRUM_LAYERS.includes(event.primaryLayer) ? 'left' : 'right';
    const drumLanes = hand === 'left' ? layout.leftDrumLanes : layout.rightDrumLanes;
    const lane = requireDefined(drumLanes[drumTurns[hand] % drumLanes.length], 'Missing drum lane');
    drumTurns[hand] += 1;
    return lane;
  };

  const constrainLane = (note: PlannedNote, baseLane: Lane): Lane => {
    const { event } = note;
    const timeMs = event.timeMs;
    const heldLanes = lanes.filter((lane) => !isUsable(lane, timeMs));
    const isInHeldHand = (lane: Lane): boolean =>
      policy.duringHold === 'otherHand' &&
      findHand(laneCount, lane) !== 'center' &&
      heldLanes.some((heldLane) => findHand(laneCount, heldLane) === findHand(laneCount, lane));
    const nearestOutsideHeldHand = (
      origin: Lane,
      isAllowed: (candidate: Lane) => boolean,
    ): Lane | undefined =>
      nearestLane(origin, (candidate) => isAllowed(candidate) && !isInHeldHand(candidate)) ??
      nearestLane(origin, isAllowed);
    let lane = isInHeldHand(baseLane) ? mirrorOf(baseLane) : baseLane;
    if (!isUsable(lane, timeMs)) {
      lane = requireDefined(
        nearestOutsideHeldHand(lane, (candidate) => isUsable(candidate, timeMs)),
        'No free lane',
        timeMs,
      );
    }

    const sameLaneGapMs = scaleByBeat(policy.minSameLaneGap, event.beatIntervalMs);
    const isJack = (candidate: Lane): boolean =>
      previous !== undefined &&
      previous.lanes.includes(candidate) &&
      timeMs - previous.timeMs < sameLaneGapMs;
    if (previous !== undefined && isJack(lane)) {
      const previousPitch = previous.pitchMidi;
      const pitchStep =
        previousPitch === null || event.pitchMidi === null
          ? 0
          : Math.sign(event.pitchMidi - previousPitch);
      const towardCenter = lane < (laneCount - 1) / 2 ? 1 : -1;
      const direction = pitchStep === 0 ? towardCenter : pitchStep;
      const stepped = clamp(lane + direction, 0, laneCount - 1);
      const previousLanes = previous.lanes;
      const isAwayFromPrevious = (candidate: Lane): boolean =>
        isUsable(candidate, timeMs) && !previousLanes.includes(candidate);
      lane =
        isAwayFromPrevious(stepped) && !isInHeldHand(stepped)
          ? stepped
          : requireDefined(
              nearestOutsideHeldHand(lane, isAwayFromPrevious),
              'No lane away from the previous note',
              timeMs,
            );
    }

    const crowdedGapMs = scaleByBeat(CROWDED_GAP, event.beatIntervalMs);
    const [older, newer] = recentHands;
    const hand = findHand(laneCount, lane);
    if (
      older !== undefined &&
      newer !== undefined &&
      hand !== 'center' &&
      older.hand === hand &&
      newer.hand === hand &&
      newer.timeMs - older.timeMs < crowdedGapMs &&
      timeMs - newer.timeMs < crowdedGapMs
    ) {
      const mirrored = mirrorOf(lane);
      if (isUsable(mirrored, timeMs) && !isInHeldHand(mirrored) && !isJack(mirrored)) {
        lane = mirrored;
      }
    }
    return lane;
  };

  for (const [index, note] of notes.entries()) {
    const { event } = note;
    const pattern = requireDefined(barPatterns.get(event.bar), 'Missing bar pattern', event.bar);
    const slot = pattern.noteIndices.indexOf(index);
    if (slot === 0) {
      const { signature } = pattern;
      copiedLanes =
        signature === null
          ? undefined
          : finishedBars.findLast((bar) => bar.signature === signature)?.lanes;
      currentBarLanes.length = 0;
    }

    const copied = copiedLanes?.[slot];
    const copiedLane = copied?.lane;
    let lane =
      copiedLane === undefined
        ? constrainLane(note, pickDefaultLane(index, note))
        : constrainLane(note, copiedLane);
    if (copiedLane !== undefined && lane !== copiedLane) {
      lane = constrainLane(note, pickDefaultLane(index, note));
    }

    const timeMs = event.timeMs;
    const pickPairLane = (): Lane | undefined => {
      const copiedPairLane = lane === copiedLane ? copied?.pairLane : undefined;
      if (
        copiedPairLane !== undefined &&
        copiedPairLane !== lane &&
        isUsable(copiedPairLane, timeMs)
      ) {
        return copiedPairLane;
      }
      const mirrored = mirrorOf(lane);
      if (mirrored !== lane && isUsable(mirrored, timeMs)) {
        return mirrored;
      }
      const oppositeHand: Hand = findHand(laneCount, lane) === 'right' ? 'left' : 'right';
      return nearestLane(
        lane,
        (candidate) =>
          findHand(laneCount, candidate) === oppositeHand && isUsable(candidate, timeMs),
      );
    };
    const pairLane = note.isChord ? pickPairLane() : undefined;

    if (note.length.kind === 'hold') {
      result.push({
        type: 'hold',
        timeMs,
        endTimeMs: note.length.endTimeMs,
        lane,
      });
      busyUntilMs[lane] = note.length.endTimeMs;
    } else {
      result.push({
        type: 'tap',
        timeMs,
        lane,
      });
    }
    if (pairLane !== undefined) {
      result.push({
        type: 'tap',
        timeMs,
        lane: pairLane,
      });
    }

    previous = {
      timeMs,
      lanes: pairLane === undefined ? [lane] : [lane, pairLane],
      pitchMidi: event.pitchMidi,
    };
    recentHands.push({
      timeMs,
      hand: findHand(laneCount, lane),
    });
    if (recentHands.length > 2) {
      recentHands.shift();
    }
    currentBarLanes.push({
      lane,
      pairLane,
    });
    if (slot === pattern.noteIndices.length - 1 && pattern.signature !== null) {
      finishedBars.push({
        signature: pattern.signature,
        lanes: [...currentBarLanes],
      });
    }
  }

  return result.toSorted((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
}
