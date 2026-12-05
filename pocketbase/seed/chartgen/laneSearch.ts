import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getFraction } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Difficulty, Lane, LaneCount, Note } from '../../../src/rhythm/types.js';
import {
  CHORD_LAYERS,
  CROWDED_GAP,
  DIFFICULTY_POLICY,
  LANE_LAYOUTS,
  LANE_SEARCH,
  LEFT_DRUM_LAYERS,
  MIN_PHRASE_PITCH_RANGE,
  MIN_REPEAT_BAR_NOTES,
  PITCHED_LAYERS,
} from './chartPolicy.js';
import {
  describePosition,
  describeSound,
  findHand,
  findPhraseRanges,
  type Hand,
  type PitchRange,
} from './laneAssignment.js';
import { scaleByBeat, type DifficultyPlan, type PlannedNote } from './noteSelection.js';

interface LaneCosts {
  readonly forbidden: number;
  readonly strain: number;
  readonly music: number;
  readonly preference: number;
  readonly travel: number;
}

interface SearchState {
  readonly placements: readonly (readonly Lane[])[];
  readonly lastEndsMs: readonly number[];
  readonly costs: LaneCosts;
}

const COST_TIERS: readonly (keyof LaneCosts)[] = [
  'forbidden',
  'strain',
  'music',
  'preference',
  'travel',
];

const ZERO_COSTS: LaneCosts = {
  forbidden: 0,
  strain: 0,
  music: 0,
  preference: 0,
  travel: 0,
};

const INERTIA_WINDOW = 4;

function compareCosts(a: LaneCosts, b: LaneCosts): number {
  for (const tier of COST_TIERS) {
    if (a[tier] !== b[tier]) {
      return a[tier] - b[tier];
    }
  }
  return 0;
}

function addCosts(a: LaneCosts, b: LaneCosts): LaneCosts {
  return {
    forbidden: a.forbidden + b.forbidden,
    strain: a.strain + b.strain,
    music: a.music + b.music,
    preference: a.preference + b.preference,
    travel: a.travel + b.travel,
  };
}

function isSameLaneSet(a: readonly Lane[], b: readonly Lane[]): boolean {
  return a.length === b.length && a.every((lane) => b.includes(lane));
}

function describeChordShape(lanes: readonly Lane[]): string {
  return lanes.toSorted((a, b) => a - b).join('+');
}

function describeChordSound(note: PlannedNote, minStrength: number): string {
  const { position } = note.event;
  const strongLayers = CHORD_LAYERS.filter(
    (layer) => (note.event.layers[layer] ?? 0) >= minStrength,
  );
  return [position.kind === 'grid' ? position.division : position.kind, ...strongLayers].join('|');
}

function findPitchSteps(notes: readonly PlannedNote[]): number[] {
  return notes.map((note, index) => {
    const previousPitch = notes[index - 1]?.event.pitchMidi ?? null;
    const pitch = note.event.pitchMidi;
    return previousPitch === null || pitch === null ? 0 : Math.sign(pitch - previousPitch);
  });
}

function matchRepeatedNotes(notes: readonly PlannedNote[]): Map<number, number> {
  const slotsByBar = new Map<number, Map<string, { index: number; key: string }>>();
  const pitchSteps = findPitchSteps(notes);
  for (const [index, note] of notes.entries()) {
    const { event } = note;
    if (event.position.kind === 'ungridded') {
      continue;
    }
    const slots = slotsByBar.get(event.bar) ?? new Map<string, { index: number; key: string }>();
    const isBarStart = notes[index - 1]?.event.bar !== event.bar;
    slots.set(describePosition(event.position), {
      index,
      key: [
        describeSound(note),
        isBarStart ? 0 : pitchSteps[index],
        note.isChord,
        note.length.kind,
      ].join('|'),
    });
    slotsByBar.set(event.bar, slots);
  }

  const matches = new Map<number, number>();
  const finishedBars: Map<string, { index: number; key: string }>[] = [];
  for (const slots of slotsByBar.values()) {
    if (slots.size < MIN_REPEAT_BAR_NOTES) {
      continue;
    }
    let best: [number, number][] | undefined;
    for (const earlier of finishedBars) {
      const pairs: [number, number][] = [];
      for (const [position, slot] of slots) {
        const earlierSlot = earlier.get(position);
        if (earlierSlot?.key === slot.key) {
          pairs.push([slot.index, earlierSlot.index]);
        }
      }
      const isMajority = 2 * pairs.length > slots.size && 2 * pairs.length > earlier.size;
      if (isMajority && (best === undefined || pairs.length >= best.length)) {
        best = pairs;
      }
    }
    best?.forEach(([index, earlierIndex]) => matches.set(index, earlierIndex));
    finishedBars.push(slots);
  }
  return matches;
}

function findPreferredLanes(
  notes: readonly PlannedNote[],
  phraseRanges: readonly (PitchRange | null)[],
  laneCount: LaneCount,
): Lane[] {
  const layout = LANE_LAYOUTS[laneCount];
  let centerTurn = 0;
  const drumTurns: Record<'left' | 'right', number> = {
    left: 0,
    right: 0,
  };
  return notes.map((note, index) => {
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
  });
}

export function searchLanes(
  plan: DifficultyPlan,
  difficulty: Difficulty,
  laneCount: LaneCount,
  offsetMs: number,
): readonly Note[] {
  const policy = DIFFICULTY_POLICY[difficulty];
  const chordMinStrength = policy.chord.kind === 'allowed' ? policy.chord.minStrength : 0;
  const lanes = getLanes(laneCount);
  const notes = plan.notes;
  const phraseRanges = findPhraseRanges(notes);
  const preferredLanes = findPreferredLanes(notes, phraseRanges, laneCount);
  const pitchSteps = findPitchSteps(notes);
  const soundKeys = notes.map((note, index) => `${describeSound(note)}|${pitchSteps[index]}`);
  const repeatedFrom = matchRepeatedNotes(notes);
  const handOf = (lane: Lane): Hand => findHand(laneCount, lane);
  const placementsOf = (note: PlannedNote): (readonly Lane[])[] =>
    note.isChord
      ? lanes.flatMap((lane) => lanes.filter((pair) => pair !== lane).map((pair) => [lane, pair]))
      : lanes.map((lane) => [lane]);
  const pairHandOf = (note: PlannedNote, primaryLane: Lane): Hand => {
    const secondLayer = CHORD_LAYERS.filter(
      (layer) =>
        layer !== note.event.primaryLayer && (note.event.layers[layer] ?? 0) >= chordMinStrength,
    ).toSorted((a, b) => (note.event.layers[b] ?? 0) - (note.event.layers[a] ?? 0))[0];
    if (secondLayer !== undefined && !PITCHED_LAYERS.includes(secondLayer)) {
      return LEFT_DRUM_LAYERS.includes(secondLayer) ? 'left' : 'right';
    }
    return handOf(primaryLane) === 'left' ? 'right' : 'left';
  };

  const scorePlacement = (
    index: number,
    placement: readonly Lane[],
    state: SearchState,
  ): LaneCosts => {
    const note = requireDefined(notes[index], 'Missing note', index);
    const { event } = note;
    const timeMs = event.timeMs;
    const lastEndOf = (lane: Lane): number =>
      requireDefined(state.lastEndsMs[lane], 'Missing lane', lane);
    const sameLaneGapMs = scaleByBeat(policy.minSameLaneGap, event.beatIntervalMs);
    const crowdedGapMs = scaleByBeat(CROWDED_GAP, event.beatIntervalMs);
    const heldHands: readonly Hand[] = lanes
      .filter((lane) => lastEndOf(lane) > timeMs)
      .map((lane) => handOf(lane))
      .filter((hand) => hand !== 'center');
    const previous = notes[index - 1];
    const previousPlacement = state.placements[index - 1];
    const isJackFromPrevious =
      previous !== undefined && timeMs - previous.event.timeMs < sameLaneGapMs;
    const forbidden =
      (isJackFromPrevious
        ? placement.filter((lane) => previousPlacement?.includes(lane) === true).length
        : 0) +
      (policy.duringHold === 'otherHand'
        ? placement.filter((lane) => heldHands.includes(handOf(lane))).length
        : 0);
    const older = notes[index - 2];
    const olderPlacement = state.placements[index - 2];
    const isOneHandChord = (lanesOfNote: readonly Lane[]): boolean =>
      lanesOfNote.length > 1 &&
      lanesOfNote.every(
        (lane) => handOf(lane) !== 'center' && handOf(lane) === handOf(lanesOfNote[0] ?? lane),
      );
    const isFastAfterPrevious =
      previous !== undefined && timeMs - previous.event.timeMs < crowdedGapMs;
    const isSameHandTriple =
      placement.length === 1 &&
      previousPlacement?.length === 1 &&
      olderPlacement?.length === 1 &&
      previous !== undefined &&
      older !== undefined &&
      isFastAfterPrevious &&
      previous.event.timeMs - older.event.timeMs < crowdedGapMs &&
      [...placement, ...previousPlacement, ...olderPlacement].every(
        (lane) => handOf(lane) !== 'center' && handOf(lane) === handOf(placement[0] ?? lane),
      );
    const isCrampedChord =
      isFastAfterPrevious &&
      previousPlacement !== undefined &&
      ((isOneHandChord(placement) &&
        previousPlacement.some((lane) => handOf(lane) === handOf(placement[0] ?? lane))) ||
        (isOneHandChord(previousPlacement) &&
          placement.some((lane) => handOf(lane) === handOf(previousPlacement[0] ?? lane))));
    const strain = (isSameHandTriple ? 1 : 0) + (isCrampedChord ? 1 : 0);

    const copiedFrom = repeatedFrom.get(index);
    const copied = copiedFrom === undefined ? undefined : state.placements[copiedFrom];
    const isCopyBroken = copied !== undefined && !isSameLaneSet(copied, placement);
    const primaryLane = requireDefined(placement[0], 'Empty placement', index);
    const range = phraseRanges[index] ?? null;
    let contourIndex = index - 1;
    while (contourIndex >= 0 && notes[contourIndex]?.event.pitchMidi === null) {
      contourIndex -= 1;
    }
    const contourPitch = notes[contourIndex]?.event.pitchMidi ?? null;
    const contourLane = state.placements[contourIndex]?.[0];
    const isAgainstContour =
      range !== null &&
      phraseRanges[contourIndex] === range &&
      event.pitchMidi !== null &&
      contourPitch !== null &&
      contourLane !== undefined &&
      event.pitchMidi !== contourPitch &&
      Math.sign(primaryLane - contourLane) === Math.sign(contourPitch - event.pitchMidi);
    const recentLanes = [...state.placements.slice(index - 2 * INERTIA_WINDOW + 1), placement];
    const isRepeatedMotion =
      index >= 2 * INERTIA_WINDOW - 1 &&
      recentLanes.length === 2 * INERTIA_WINDOW &&
      recentLanes.every((lanesOfNote) => lanesOfNote.length === 1) &&
      recentLanes
        .slice(INERTIA_WINDOW)
        .every((lanesOfNote, slot) => isSameLaneSet(lanesOfNote, recentLanes[slot] ?? [])) &&
      soundKeys
        .slice(index - INERTIA_WINDOW + 1, index + 1)
        .some((key, slot) => key !== soundKeys[index - 2 * INERTIA_WINDOW + 1 + slot]);
    let chordIndex = index - 1;
    while (chordIndex >= 0 && notes[chordIndex]?.isChord !== true) {
      chordIndex -= 1;
    }
    const previousChord = notes[chordIndex];
    const previousChordPlacement = state.placements[chordIndex];
    const isRepeatedChordShape =
      note.isChord &&
      previousChord !== undefined &&
      previousChordPlacement !== undefined &&
      describeChordShape(previousChordPlacement) === describeChordShape(placement) &&
      describeChordSound(previousChord, chordMinStrength) !==
        describeChordSound(note, chordMinStrength);
    const music =
      (isCopyBroken ? 1 : 0) +
      (isAgainstContour ? 1 : 0) +
      (isRepeatedMotion ? 1 : 0) +
      (isRepeatedChordShape ? 1 : 0);

    const preferredLane = requireDefined(preferredLanes[index], 'Missing preferred lane', index);
    const pairLane = placement[1];
    const preference =
      getDistance(primaryLane, preferredLane) +
      (pairLane === undefined || handOf(pairLane) === pairHandOf(note, primaryLane) ? 0 : 1);
    const travel =
      previousPlacement === undefined
        ? 0
        : placement.reduce(
            (sum, lane) =>
              sum +
              Math.min(...previousPlacement.map((previousLane) => getDistance(lane, previousLane))),
            0,
          );
    return {
      forbidden,
      strain,
      music,
      preference,
      travel,
    };
  };

  let beam: SearchState[] = [
    {
      placements: [],
      lastEndsMs: lanes.map(() => Number.NEGATIVE_INFINITY),
      costs: ZERO_COSTS,
    },
  ];
  for (const [index, note] of notes.entries()) {
    const timeMs = note.event.timeMs;
    const noteEndMs = note.length.kind === 'hold' ? note.length.endTimeMs : timeMs;
    const children: { state: SearchState; placement: readonly Lane[]; costs: LaneCosts }[] = [];
    for (const state of beam) {
      const isUsable = (lane: Lane): boolean =>
        Math.round(timeMs + offsetMs) >
        Math.round(requireDefined(state.lastEndsMs[lane], 'Missing lane', lane) + offsetMs);
      for (const placement of placementsOf(note)) {
        if (!placement.every((lane) => isUsable(lane))) {
          continue;
        }
        children.push({
          state,
          placement,
          costs: addCosts(state.costs, scorePlacement(index, placement, state)),
        });
      }
    }
    if (children.length === 0) {
      throw new Error(`No free lane at ${timeMs}ms`);
    }
    beam = children
      .toSorted((a, b) => compareCosts(a.costs, b.costs))
      .slice(0, LANE_SEARCH.beamWidth)
      .map(({ state, placement, costs }) => ({
        placements: [...state.placements, placement],
        lastEndsMs: state.lastEndsMs.map((endMs, lane) =>
          placement.includes(lane) ? noteEndMs : endMs,
        ),
        costs,
      }));
  }

  const best = requireDefined(beam[0], 'Empty lane search');
  return notes
    .flatMap((note, index): Note[] => {
      const placement = requireDefined(best.placements[index], 'Missing placement', index);
      const timeMs = note.event.timeMs;
      return placement.map((lane, slot) =>
        note.length.kind === 'hold' && slot === 0
          ? {
              type: 'hold',
              timeMs,
              endTimeMs: note.length.endTimeMs,
              lane,
            }
          : {
              type: 'tap',
              timeMs,
              lane,
            },
      );
    })
    .toSorted((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
}
