import { hasElapsed } from '../../../src/time.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getFraction } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Lane } from '../../../src/rhythm/types.js';
import { findPositionKey } from './beatGrid.js';
import { CHORD_LAYERS, CROWDED_GAP, LANE_MOTION, PITCHED_LAYERS, REVIEW } from './chartPolicy.js';
import { findHand, mirrorLane, type Hand } from './laneAssignment.js';
import { ZERO_COSTS, isSameLaneSet } from './laneCosts.js';
import { planMotion, type LaneStyle } from './laneMotion.js';
import type {
  LaneCosts,
  LaneScope,
  MotifTransform,
  PlacementOption,
  SearchState,
} from './laneSearchTypes.js';
import { type PlannedNote } from './noteSelection.js';
import { describeSlot, type Phrase, type PhrasePlan } from './phrasePlan.js';
import { scaleByBeat } from './rhythmLine.js';

interface LaneScorer {
  readonly phraseOf: readonly Phrase[];
  readonly templateOf: readonly (number | undefined)[];
  readonly transformLanes: (lanes: readonly Lane[], transform: MotifTransform) => readonly Lane[];
  readonly scorePlacement: (
    index: number,
    option: PlacementOption,
    state: SearchState,
  ) => LaneCosts;
}
const INERTIA_WINDOW = 4;

const EVIDENCE_SCALE = 1000;

const MONOTONY_RUN_NOTES = 4;

function describeChordShape(lanes: readonly Lane[]): string {
  return lanes.toSorted((a, b) => a - b).join('+');
}

function describeChordSound(note: PlannedNote): string {
  const { position } = note.event;
  const presentLayers = CHORD_LAYERS.filter((layer) => note.event.layers[layer] !== undefined);
  return [findPositionKey(position), ...presentLayers].join('|');
}

export function createLaneScorer(
  notes: readonly PlannedNote[],
  scope: LaneScope,
  phrasePlan: PhrasePlan,
  style: LaneStyle,
  anchors?: ReadonlyMap<number, readonly Lane[]>,
): LaneScorer {
  const { laneCount, offsetMs, limits } = scope;
  const lanes = getLanes(laneCount);
  const hasMotion = style === 'accent' || style === 'response';
  const handOf = (lane: Lane): Hand => findHand(laneCount, lane);
  const phraseOf = notes.map((note) =>
    requireDefined(phrasePlan.phraseOfBar.get(note.event.bar), 'No phrase for bar', note.event.bar),
  );
  const motion = hasMotion ? planMotion(notes, phraseOf, style) : [];
  const slotInBar = (note: PlannedNote, bar: number): string | undefined =>
    describeSlot(note.event, note.event.bar - bar);
  const indexBySlot = new Map<string, number>();
  for (const [index, note] of notes.entries()) {
    const slot = slotInBar(note, note.event.bar);
    if (slot !== undefined) {
      indexBySlot.set(slot, index);
    }
  }
  const findAligned = (
    index: number,
    phrase: Phrase,
    otherFirstBar: number,
  ): number | undefined => {
    const note = requireDefined(notes[index], 'Missing note', index);
    const slot = slotInBar(note, otherFirstBar + note.event.bar - phrase.firstBar);
    const match = slot === undefined ? undefined : indexBySlot.get(slot);
    const matched = match === undefined ? undefined : notes[match];
    return match !== undefined &&
      matched !== undefined &&
      match < index &&
      matched.isChord === note.isChord &&
      matched.length.kind === note.length.kind
      ? match
      : undefined;
  };
  const templateOf = notes.map((_, index) => {
    const phrase = requireDefined(phraseOf[index], 'Missing phrase', index);
    return phrase.source === null ? undefined : findAligned(index, phrase, phrase.source.firstBar);
  });
  const contrastOf = notes.map((note, index) => {
    const phrase = requireDefined(phraseOf[index], 'Missing phrase', index);
    const previous = phrasePlan.phrases[phrase.index - 1];
    if (
      previous === undefined ||
      previous.motif === phrase.motif ||
      previous.firstBar + note.event.bar - phrase.firstBar > previous.lastBar
    ) {
      return undefined;
    }
    return findAligned(index, phrase, previous.firstBar);
  });
  const pitchSteps = notes.map((note, index) => {
    if (hasMotion && note.attack.voice !== notes[index - 1]?.attack.voice) return 0;
    const previousPitch = notes[index - 1]?.event.pitchMidi ?? null;
    const pitch = note.event.pitchMidi;
    return previousPitch === null || pitch === null ? 0 : Math.sign(pitch - previousPitch);
  });
  const soundKeys = notes.map(
    (note, index) => `${note.event.primaryLayer}|${pitchSteps[index] ?? 0}`,
  );
  const transformLanes = (
    templateLanes: readonly Lane[],
    transform: MotifTransform,
  ): readonly Lane[] =>
    transform === 'same' ? templateLanes : templateLanes.map((lane) => mirrorLane(laneCount, lane));
  const isPitched = (note: PlannedNote): boolean =>
    PITCHED_LAYERS.includes(note.event.primaryLayer);
  const registerKey = (phrase: Phrase, note: PlannedNote): string =>
    hasMotion ? [phrase.index, note.attack.voice].join('|') : String(phrase.index);
  const pitchRanges = new Map<string, { minMidi: number; maxMidi: number }>();
  for (const [index, note] of notes.entries()) {
    const pitch = note.event.pitchMidi;
    const phrase = requireDefined(phraseOf[index], 'Missing phrase', index);
    if (!isPitched(note) || pitch === null) {
      continue;
    }
    const range = pitchRanges.get(registerKey(phrase, note));
    pitchRanges.set(registerKey(phrase, note), {
      minMidi: Math.min(range?.minMidi ?? pitch, pitch),
      maxMidi: Math.max(range?.maxMidi ?? pitch, pitch),
    });
  }
  const registerLaneOf = notes.map((note, index) => {
    const pitch = note.event.pitchMidi;
    const range = pitchRanges.get(
      registerKey(requireDefined(phraseOf[index], 'Missing phrase', index), note),
    );
    if (
      !isPitched(note) ||
      pitch === null ||
      range === undefined ||
      range.maxMidi - range.minMidi < LANE_MOTION.minRegisterSemitones
    ) {
      return undefined;
    }
    return Math.round(getFraction(pitch, range.minMidi, range.maxMidi) * (laneCount - 1));
  });
  const isOneHandChord = (lanesOfNote: readonly Lane[]): boolean =>
    lanesOfNote.length > 1 &&
    lanesOfNote.every(
      (lane) => handOf(lane) !== 'center' && handOf(lane) === handOf(lanesOfNote[0] ?? lane),
    );

  const scorePlacement = (
    index: number,
    option: PlacementOption,
    state: SearchState,
  ): LaneCosts => {
    const { placement, kind } = option;
    const note = requireDefined(notes[index], 'Missing note', index);
    if (kind === 'droppedNote') {
      return {
        ...ZERO_COSTS,
        coreLoss: note.isCore ? 1 : 0,
        noteLoss: note.isCore ? 0 : 1,
        lostEvidence: Math.round(note.event.score * EVIDENCE_SCALE),
      };
    }
    const { event } = note;
    const timeMs = event.timeMs;
    const phrase = requireDefined(phraseOf[index], 'Missing phrase', index);
    const lastEndOf = (lane: Lane): number =>
      requireDefined(option.lastEndsMs[lane], 'Missing lane', lane);
    const crowdedGapMs = scaleByBeat(CROWDED_GAP, event.beatIntervalMs);
    const previous = notes[index - 1];
    const previousPlacement = state.placements[index - 1];
    const previousLane = previousPlacement?.length === 1 ? previousPlacement[0] : undefined;
    const primaryLane = requireDefined(placement[0], 'Empty placement', index);

    const older = notes[index - 2];
    const olderPlacement = state.placements[index - 2];
    const isFastAfterPrevious =
      previous !== undefined && !hasElapsed(previous.event.timeMs, timeMs, crowdedGapMs);
    const isSameHandTriple =
      placement.length === 1 &&
      previousPlacement?.length === 1 &&
      olderPlacement?.length === 1 &&
      previous !== undefined &&
      older !== undefined &&
      isFastAfterPrevious &&
      !hasElapsed(older.event.timeMs, previous.event.timeMs, crowdedGapMs) &&
      [...placement, ...previousPlacement, ...olderPlacement].every(
        (lane) => handOf(lane) !== 'center' && handOf(lane) === handOf(primaryLane),
      );
    const isCrampedChord =
      isFastAfterPrevious &&
      previousPlacement !== undefined &&
      ((isOneHandChord(placement) &&
        previousPlacement.some((lane) => handOf(lane) === handOf(primaryLane))) ||
        (isOneHandChord(previousPlacement) &&
          placement.some((lane) => handOf(lane) === handOf(previousPlacement[0] ?? lane))));
    const strain =
      (isSameHandTriple ? 1 : 0) +
      (isCrampedChord ? 1 : 0) +
      placement.filter((lane) => timeMs - lastEndOf(lane) < limits.comfortLaneGapMs).length;

    const template = templateOf[index];
    const templateLanes = template === undefined ? undefined : state.placements[template];
    const matches = (transform: MotifTransform): boolean =>
      templateLanes !== undefined &&
      isSameLaneSet(placement, transformLanes(templateLanes, transform));
    const transform = state.transform?.phraseIndex === phrase.index ? state.transform.kind : null;
    const isMotifBroken =
      templateLanes !== undefined &&
      (transform === null ? !matches('same') && !matches('mirror') : !matches(transform));
    const contrast = contrastOf[index];
    const previousContrast = contrastOf[index - 1];
    const isCopiedAcross =
      contrast !== undefined &&
      previousContrast !== undefined &&
      previousPlacement !== undefined &&
      isSameLaneSet(placement, state.placements[contrast] ?? []) &&
      isSameLaneSet(previousPlacement, state.placements[previousContrast] ?? []);
    const pitch = event.pitchMidi;
    const previousPitch = previous?.event.pitchMidi ?? null;
    const pitchStep = pitch === null || previousPitch === null ? 0 : pitch - previousPitch;
    const laneStep = previousLane === undefined ? 0 : primaryLane - previousLane;
    const canLeap =
      previousLane !== undefined &&
      lanes.some(
        (lane) =>
          Math.sign(lane - previousLane) === Math.sign(pitchStep) &&
          getDistance(lane, previousLane) >= LANE_MOTION.leapLanes,
      );
    const isContourBroken =
      placement.length === 1 &&
      previousLane !== undefined &&
      previous !== undefined &&
      isPitched(note) &&
      isPitched(previous) &&
      (!hasMotion || previous.attack.voice === note.attack.voice) &&
      phraseOf[index - 1] === phrase &&
      pitchStep !== 0 &&
      (Math.sign(laneStep) !== Math.sign(pitchStep) ||
        (getDistance(pitchStep, 0) >= LANE_MOTION.leapSemitones &&
          canLeap &&
          getDistance(laneStep, 0) < LANE_MOTION.leapLanes));
    const staircaseLanes = [
      ...state.placements.slice(Math.max(0, index - REVIEW.staircaseMinNotes + 1)),
      placement,
    ];
    const staircaseSteps = staircaseLanes
      .slice(1)
      .map((lanesOfNote, slot) =>
        lanesOfNote.length === 1 && staircaseLanes[slot]?.length === 1
          ? (lanesOfNote[0] ?? 0) - (staircaseLanes[slot][0] ?? 0)
          : 0,
      );
    const isLongStaircase =
      staircaseLanes.length === REVIEW.staircaseMinNotes &&
      staircaseSteps.every((step) => getDistance(step, 0) === 1 && step === staircaseSteps[0]);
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
      placement.length > 1 &&
      previousChord !== undefined &&
      previousChordPlacement !== undefined &&
      describeChordShape(previousChordPlacement) === describeChordShape(placement) &&
      describeChordSound(previousChord) !== describeChordSound(note);
    const music =
      (isLongStaircase ? 1 : 0) +
      (isMotifBroken ? 1 : 0) +
      (isMotifBroken && hasMotion ? 1 : 0) +
      (isCopiedAcross ? 1 : 0) +
      (isContourBroken ? 1 : 0) +
      (isRepeatedMotion ? 1 : 0) +
      (isRepeatedChordShape ? 1 : 0);

    const isDrumHandRepeat =
      placement.length === 1 &&
      previousLane !== undefined &&
      previous !== undefined &&
      isFastAfterPrevious &&
      !isPitched(note) &&
      !isPitched(previous) &&
      previous.event.primaryLayer !== event.primaryLayer &&
      handOf(primaryLane) !== 'center' &&
      handOf(primaryLane) === handOf(previousLane);
    const registerLane = registerLaneOf[index];
    const isRepeatedLane =
      placement.length === 1 && previousLane !== undefined && primaryLane === previousLane;
    const runLanes = [
      ...state.placements.slice(Math.max(0, index - MONOTONY_RUN_NOTES + 1)),
      placement,
    ].map((lanesOfNote) => (lanesOfNote.length === 1 ? lanesOfNote[0] : undefined));
    const [firstRunLane, secondRunLane, thirdRunLane, lastRunLane] = runLanes;
    const isFullRun =
      runLanes.length === MONOTONY_RUN_NOTES && runLanes.every((lane) => lane !== undefined);
    const runNotes = notes.slice(Math.max(0, index - MONOTONY_RUN_NOTES + 1), index + 1);
    const runSteps = runLanes.slice(1).map((lane, slot) => (lane ?? 0) - (runLanes[slot] ?? 0));
    const isMonotoneVoice =
      isFullRun &&
      runNotes.every(
        (runNote) =>
          runNote.event.primaryLayer === event.primaryLayer &&
          runNote.event.pitchMidi === event.pitchMidi,
      );
    const isTrill =
      isMonotoneVoice &&
      firstRunLane !== secondRunLane &&
      firstRunLane === thirdRunLane &&
      secondRunLane === lastRunLane;
    const isBareStaircase =
      isMonotoneVoice &&
      runSteps.every((step) => getDistance(step, 0) === 1 && step === runSteps[0]);
    const isRepeatedRoll = Array.from(
      { length: laneCount - REVIEW.repeatedStaircaseMinNotes + 1 },
      (_, extra) => REVIEW.repeatedStaircaseMinNotes + extra,
    ).some((rollLength) => {
      const rollLanes = [...state.placements.slice(index - 2 * rollLength + 1), placement];
      if (index < 2 * rollLength - 1 || rollLanes.some((lanesOfNote) => lanesOfNote.length !== 1)) {
        return false;
      }
      const roll = rollLanes.slice(0, rollLength).map((lanesOfNote) => lanesOfNote[0] ?? 0);
      const rollSteps = roll.slice(1).map((lane, slot) => lane - (roll[slot] ?? lane));
      return (
        rollSteps.every((step) => getDistance(step, 0) === 1 && step === rollSteps[0]) &&
        rollLanes.slice(rollLength).every((lanesOfNote, slot) => lanesOfNote[0] === roll[slot])
      );
    });
    const isOneHandRun =
      isFullRun &&
      runLanes.every((lane) => handOf(lane) !== 'center' && handOf(lane) === handOf(primaryLane));
    const preference =
      (isRepeatedLane ? 1 : 0) +
      (isTrill && (!hasMotion || motion[index]?.cycle === 'incidental') ? 1 : 0) +
      (isBareStaircase ? 1 : 0) +
      (isRepeatedRoll ? 1 : 0) +
      (isOneHandRun ? 1 : 0) +
      (isDrumHandRepeat ? 1 : 0) +
      (isOneHandChord(placement) ? 1 : 0) +
      (registerLane === undefined
        ? 0
        : Math.min(...placement.map((lane) => getDistance(lane, registerLane))));
    const travel =
      previousPlacement === undefined || previousPlacement.length === 0
        ? 0
        : placement.reduce(
            (sum, lane) =>
              sum +
              Math.max(
                0,
                Math.min(
                  ...previousPlacement.map((previousLane) => getDistance(lane, previousLane)),
                ) - 1,
              ),
            0,
          );
    const anchor = anchors?.get(Math.round(timeMs + offsetMs));
    const target = motion[index];
    let balancedCost = strain + music;
    let preferenceCost = preference;
    let travelCost = style === 'noTravel' ? 0 : travel;
    if (target !== undefined) {
      const isOuter = (lane: Lane): boolean => lane === 0 || lane === laneCount - 1;
      const isSingle = placement.length === 1;
      const widthLoss =
        target.width === null || !isSingle || previousLane === undefined
          ? 0
          : getDistance(getDistance(laneStep, 0), target.width);
      const isFast =
        isSingle &&
        previousLane !== undefined &&
        previous !== undefined &&
        !hasElapsed(previous.event.timeMs, timeMs, 180) &&
        handOf(primaryLane) === handOf(previousLane);
      const isLoop =
        target.cycle === 'incidental' &&
        isFullRun &&
        firstRunLane === thirdRunLane &&
        secondRunLane === lastRunLane &&
        firstRunLane !== secondRunLane;
      const isExtended =
        isLoop &&
        state.placements[index - 4]?.length === 1 &&
        state.placements[index - 4]?.[0] === primaryLane;
      const isFrequent =
        isSingle &&
        olderPlacement?.length === 1 &&
        olderPlacement[0] === primaryLane &&
        previousLane !== undefined &&
        timeMs - lastEndOf(primaryLane) < Math.max(300, event.beatIntervalMs ?? 0);
      const isCrowded = placement.some(
        (lane) => (state.counts[lane] ?? 0) - Math.min(...state.counts) >= 3,
      );
      const responseWeight = style === 'response' ? 1 : 0;
      const penalty =
        (target.zone === 'outside' && !placement.some(isOuter) ? 4 : 0) +
        (target.zone === 'inside' && placement.every(isOuter) ? 3 : 0) +
        (isSingle && isPitched(note) && isOuter(primaryLane) && target.span === 'compact'
          ? 4 - 2 * responseWeight
          : 0) +
        2 * widthLoss +
        (isFast ? 5 : 0) +
        (isLoop ? 3 + responseWeight : 0) +
        (isExtended ? 9 : 0) +
        (isFrequent ? 2 + responseWeight : 0) +
        (isCrowded ? 1 : 0);
      if (placement.some((lane) => timeMs - lastEndOf(lane) < 200)) balancedCost += 2;
      preferenceCost = 3 * preference + penalty;
      travelCost = placement.reduce((total, lane) => total + (state.counts[lane] ?? 0), 0);
    }
    return {
      coreLoss: 0,
      noteLoss: 0,
      lostEvidence: 0,
      replan: kind === 'planned' ? 0 : 1,
      moved: anchor !== undefined && !isSameLaneSet(placement, anchor) ? 1 : 0,
      balanced: balancedCost,
      preference: preferenceCost,
      travel: travelCost,
    };
  };

  return {
    phraseOf,
    templateOf,
    transformLanes,
    scorePlacement,
  };
}
