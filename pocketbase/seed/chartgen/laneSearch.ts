import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getFraction } from '../../../src/range.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Difficulty, Lane, LaneCount, Note } from '../../../src/rhythm/types.js';
import {
  CHORD_LAYERS,
  CROWDED_GAP,
  DIFFICULTY_POLICY,
  LANE_MOTION,
  LANE_SEARCH,
  PITCHED_LAYERS,
  REVIEW,
} from './chartPolicy.js';
import { planMotion, projectAttack, type LaneStyle } from './laneMotion.js';
import { findPositionKey } from './beatGrid.js';
import { isFastSameHandStep } from './chartMetrics.js';
import { findHand, mirrorLane, type Hand } from './laneAssignment.js';
import type { DifficultyLimits } from './calibration.js';
import { isGapAllowed, type DifficultyPlan, type PlannedNote } from './noteSelection.js';
import { scaleByBeat } from './rhythmLine.js';
import { describeSlot, type Phrase, type PhrasePlan } from './phrasePlan.js';

interface LaneCosts {
  readonly coreLoss: number;
  readonly noteLoss: number;
  readonly lostEvidence: number;
  readonly replan: number;
  readonly balanced: number;
  readonly preference: number;
  readonly travel: number;
}

type MotifTransform = 'same' | 'mirror';

const MOTIF_TRANSFORMS: readonly MotifTransform[] = ['same', 'mirror'];

export type ReplanKind = 'reducedChord' | 'shortenedHold' | 'tappedHold' | 'droppedNote';

export type ReplanCounts = Readonly<Record<ReplanKind, number>>;

type PlacementKind = 'planned' | ReplanKind;

export type LaneBlock = 'sameLaneGap' | 'heldHand' | 'fastSameHand' | 'yielded';

export interface DroppedNote {
  readonly timeMs: number;
  readonly isCore: boolean;
  readonly blockedLanes: readonly { readonly lane: Lane; readonly block: LaneBlock }[];
}

interface PlacedSingle {
  readonly lane: Lane;
  readonly timeMs: number;
}

interface PlacementOption {
  readonly placement: readonly Lane[];
  readonly kind: PlacementKind;
  readonly lastEndsMs: readonly number[];
  readonly holdEndsMs: readonly (number | null)[];
}

interface SearchState {
  readonly counts: readonly number[];
  readonly placements: readonly (readonly Lane[])[];
  readonly holdEndsMs: readonly (number | null)[];
  readonly lastEndsMs: readonly number[];
  readonly lastSingle: PlacedSingle | null;
  readonly fastSameHandCount: number;
  readonly transform: { readonly phraseIndex: number; readonly kind: MotifTransform } | null;
  readonly replanned: ReplanCounts;
  readonly dropped: readonly DroppedNote[];
  readonly costs: LaneCosts;
}

export interface LaneScope {
  readonly difficulty: Difficulty;
  readonly laneCount: LaneCount;
  readonly offsetMs: number;
  readonly fastSameHandCap: number | null;
  readonly limits: DifficultyLimits;
}

export interface LaneSearchResult {
  readonly notes: readonly Note[];
  readonly replanned: ReplanCounts;
  readonly dropped: readonly DroppedNote[];
}

const COST_TIERS: readonly (keyof LaneCosts)[] = [
  'coreLoss',
  'noteLoss',
  'lostEvidence',
  'replan',
  'balanced',
  'preference',
  'travel',
];

const ZERO_COSTS: LaneCosts = {
  coreLoss: 0,
  noteLoss: 0,
  lostEvidence: 0,
  replan: 0,
  balanced: 0,
  preference: 0,
  travel: 0,
};

const NO_REPLANS: ReplanCounts = {
  reducedChord: 0,
  shortenedHold: 0,
  tappedHold: 0,
  droppedNote: 0,
};

const INERTIA_WINDOW = 4;

const EVIDENCE_SCALE = 1000;

const ROUNDING_SLACK_MS = 1;

const MONOTONY_RUN_NOTES = 4;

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
    coreLoss: a.coreLoss + b.coreLoss,
    noteLoss: a.noteLoss + b.noteLoss,
    lostEvidence: a.lostEvidence + b.lostEvidence,
    replan: a.replan + b.replan,
    balanced: a.balanced + b.balanced,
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

function describeChordSound(note: PlannedNote): string {
  const { position } = note.event;
  const presentLayers = CHORD_LAYERS.filter((layer) => note.event.layers[layer] !== undefined);
  return [findPositionKey(position), ...presentLayers].join('|');
}

export function searchLanes(
  plan: DifficultyPlan,
  scope: LaneScope,
  phrasePlan: PhrasePlan,
  style: LaneStyle = 'original',
): LaneSearchResult {
  const { difficulty, laneCount, offsetMs, fastSameHandCap, limits } = scope;
  const policy = DIFFICULTY_POLICY[difficulty];
  const lanes = getLanes(laneCount);
  const hasMotion = style === 'accent' || style === 'response';
  const notes = hasMotion || style === 'voice' ? plan.notes.map(projectAttack) : plan.notes;
  const handOf = (lane: Lane): Hand => findHand(laneCount, lane);
  const singles: readonly (readonly Lane[])[] = lanes.map((lane) => [lane]);
  const pairs: readonly (readonly Lane[])[] = lanes.flatMap((lane) =>
    lanes.filter((pair) => pair > lane).map((pair) => [lane, pair]),
  );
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
          ? (lanesOfNote[0] ?? 0) - (staircaseLanes[slot]?.[0] ?? 0)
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
      runLanes.every(
        (lane) =>
          lane !== undefined && handOf(lane) !== 'center' && handOf(lane) === handOf(primaryLane),
      );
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
        timeMs - previous.event.timeMs < 180 &&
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
      balanced: balancedCost,
      preference: preferenceCost,
      travel: travelCost,
    };
  };

  const releaseGapMs = policy.duringHold === 'none' ? limits.minReleaseGapMs : limits.minGapMs;
  let beam: SearchState[] = [
    {
      counts: hasMotion ? lanes.map(() => 0) : [],
      placements: [],
      holdEndsMs: [],
      lastEndsMs: lanes.map(() => Number.NEGATIVE_INFINITY),
      lastSingle: null,
      fastSameHandCount: 0,
      transform: null,
      replanned: NO_REPLANS,
      dropped: [],
      costs: ZERO_COSTS,
    },
  ];
  for (const [index, note] of notes.entries()) {
    const timeMs = note.event.timeMs;
    const chartTimeMs = Math.round(timeMs + offsetMs);
    const noteEndMs = note.length.kind === 'hold' ? note.length.endTimeMs : timeMs;
    const phrase = requireDefined(phraseOf[index], 'Missing phrase', index);
    const template = templateOf[index];
    const children: {
      state: SearchState;
      option: PlacementOption;
      lastEndsMs: readonly number[];
      isFastSameHand: boolean;
      blockedLanes: DroppedNote['blockedLanes'];
      costs: LaneCosts;
    }[] = [];
    for (const state of beam) {
      const { lastSingle } = state;
      const isFastSameHand = (placement: readonly Lane[]): boolean => {
        const [lane] = placement;
        return (
          placement.length === 1 &&
          lane !== undefined &&
          lastSingle !== null &&
          isFastSameHandStep(laneCount, lastSingle, {
            lane,
            timeMs: chartTimeMs,
          })
        );
      };
      const findBlock = (
        lane: Lane,
        lastEndsMs: readonly number[],
      ): Exclude<LaneBlock, 'fastSameHand'> | undefined => {
        const lastEndOf = (other: Lane): number =>
          requireDefined(lastEndsMs[other], 'Missing lane', other);
        if (
          !isGapAllowed(
            chartTimeMs - Math.round(lastEndOf(lane) + offsetMs),
            policy.minSameLaneGapMs,
            0,
          )
        ) {
          return 'sameLaneGap';
        }
        const isHandHeld =
          policy.duringHold === 'otherHand' &&
          handOf(lane) !== 'center' &&
          lanes.some((other) => handOf(other) === handOf(lane) && lastEndOf(other) > timeMs);
        return isHandHeld ? 'heldHand' : undefined;
      };
      const isOverHandCap = (placement: readonly Lane[]): boolean =>
        fastSameHandCap !== null &&
        state.fastSameHandCount >= fastSameHandCap &&
        isFastSameHand(placement);
      const optionsOf = (
        kind: PlacementKind,
        lastEndsMs: readonly number[],
        holdEndsMs: readonly (number | null)[],
        candidates: readonly (readonly Lane[])[],
      ): PlacementOption[] =>
        candidates
          .filter(
            (placement) =>
              placement.every((lane) => findBlock(lane, lastEndsMs) === undefined) &&
              !isOverHandCap(placement),
          )
          .map((placement) => ({
            placement,
            kind,
            lastEndsMs,
            holdEndsMs,
          }));
      const releaseHolds = (placement: readonly Lane[]): PlacementOption[] => {
        let lastEndsMs = state.lastEndsMs;
        let holdEndsMs = state.holdEndsMs;
        let kind: PlacementKind = 'shortenedHold';
        for (;;) {
          const other = lanes.find((candidate) =>
            placement.some((lane) => {
              const block = findBlock(lane, lastEndsMs);
              return block === 'sameLaneGap'
                ? lane === candidate
                : block === 'heldHand' &&
                    handOf(lane) === handOf(candidate) &&
                    requireDefined(lastEndsMs[candidate], 'Missing lane', candidate) > timeMs;
            }),
          );
          if (other === undefined) {
            break;
          }
          const holder = state.placements.findLastIndex((lanesOfNote) =>
            lanesOfNote.includes(other),
          );
          const holdEndMs = holdEndsMs[holder] ?? null;
          if (holdEndMs === null) {
            return [];
          }
          const holderTimeMs = requireDefined(notes[holder], 'Missing note', holder).event.timeMs;
          const holderLanes = requireDefined(state.placements[holder], 'Missing placement', holder);
          const releasedEndMs =
            timeMs -
            (placement.includes(other)
              ? Math.max(releaseGapMs, policy.minSameLaneGapMs + ROUNDING_SLACK_MS)
              : releaseGapMs);
          const isHoldKept = releasedEndMs - holderTimeMs >= limits.minHoldMs;
          kind = isHoldKept ? kind : 'tappedHold';
          holdEndsMs = holdEndsMs.with(holder, isHoldKept ? releasedEndMs : null);
          const newEndMs = isHoldKept ? releasedEndMs : holderTimeMs;
          lastEndsMs = lastEndsMs.map((endMs, lane) =>
            holderLanes.includes(lane) && endMs === holdEndMs ? newEndMs : endMs,
          );
        }
        return lastEndsMs === state.lastEndsMs
          ? []
          : optionsOf(kind, lastEndsMs, holdEndsMs, [placement]);
      };
      const listOptions = (): PlacementOption[] => {
        const placements = note.isChord ? pairs : singles;
        const planned = optionsOf('planned', state.lastEndsMs, state.holdEndsMs, placements);
        const reduced = note.isChord
          ? optionsOf('reducedChord', state.lastEndsMs, state.holdEndsMs, singles)
          : [];
        const dropped: PlacementOption = {
          placement: [],
          kind: 'droppedNote',
          lastEndsMs: state.lastEndsMs,
          holdEndsMs: state.holdEndsMs,
        };
        if (planned.length > 0) {
          return note.isCore ? [...planned, ...reduced] : [...planned, ...reduced, dropped];
        }
        const replanned = [
          ...reduced,
          ...placements.flatMap((placement) => releaseHolds(placement)),
          ...(note.isChord ? singles.flatMap((placement) => releaseHolds(placement)) : []),
        ];
        return replanned.length > 0 && note.isCore ? replanned : [...replanned, dropped];
      };
      const blockOf = (lane: Lane): LaneBlock =>
        findBlock(lane, state.lastEndsMs) ?? (isOverHandCap([lane]) ? 'fastSameHand' : 'yielded');
      listOptions().forEach((option) =>
        children.push({
          state,
          option,
          lastEndsMs: option.lastEndsMs.map((endMs, lane) =>
            option.placement.includes(lane) ? noteEndMs : endMs,
          ),
          isFastSameHand: isFastSameHand(option.placement),
          blockedLanes:
            option.kind === 'droppedNote'
              ? lanes.map((lane) => ({
                  lane,
                  block: blockOf(lane),
                }))
              : [],
          costs: addCosts(state.costs, scorePlacement(index, option, state)),
        }),
      );
    }
    const ranked = children.toSorted((a, b) => compareCosts(a.costs, b.costs));
    const kept = ranked.slice(0, LANE_SEARCH.beamWidth);
    const nextNote = notes[index + 1];
    if (nextNote !== undefined) {
      const nextTimeMs = nextNote.event.timeMs;
      const nextChartTimeMs = Math.round(nextTimeMs + offsetMs);
      const statusAt = (endMs: number): string => {
        if (endMs > nextTimeMs) {
          return 'held';
        }
        return isGapAllowed(
          nextChartTimeMs - Math.round(endMs + offsetMs),
          policy.minSameLaneGapMs,
          0,
        )
          ? 'free'
          : 'gap';
      };
      const occupancyOf = ({ lastEndsMs }: (typeof children)[number]): string =>
        lastEndsMs
          .map((endMs, lane) => `${handOf(lane)}:${statusAt(endMs)}`)
          .toSorted()
          .join(',');
      const occupancies = new Set(kept.map(occupancyOf));
      for (const child of ranked.slice(LANE_SEARCH.beamWidth)) {
        const occupancy = occupancyOf(child);
        if (!occupancies.has(occupancy)) {
          occupancies.add(occupancy);
          kept.push(child);
        }
      }
    }
    beam = kept.map(({ state, option, lastEndsMs, isFastSameHand, blockedLanes, costs }) => {
      const { placement, kind } = option;
      const templateLanes = template === undefined ? undefined : state.placements[template];
      const isCurrent = state.transform?.phraseIndex === phrase.index;
      const startedTransform =
        templateLanes === undefined || isCurrent
          ? undefined
          : MOTIF_TRANSFORMS.find((transform) =>
              isSameLaneSet(placement, transformLanes(templateLanes, transform)),
            );
      const [firstLane] = placement;
      const placedSingle =
        firstLane === undefined || placement.length > 1
          ? null
          : {
              lane: firstLane,
              timeMs: chartTimeMs,
            };
      return {
        counts: hasMotion
          ? state.counts.map((count, lane) => count + Number(placement.includes(lane)))
          : state.counts,
        placements: [...state.placements, placement],
        holdEndsMs: [
          ...option.holdEndsMs,
          note.length.kind === 'hold' && firstLane !== undefined ? note.length.endTimeMs : null,
        ],
        lastEndsMs,
        lastSingle: firstLane === undefined ? state.lastSingle : placedSingle,
        fastSameHandCount: state.fastSameHandCount + (isFastSameHand ? 1 : 0),
        transform:
          startedTransform === undefined
            ? state.transform
            : {
                phraseIndex: phrase.index,
                kind: startedTransform,
              },
        replanned:
          kind === 'planned'
            ? state.replanned
            : {
                ...state.replanned,
                [kind]: state.replanned[kind] + 1,
              },
        dropped:
          kind === 'droppedNote'
            ? [
                ...state.dropped,
                {
                  timeMs,
                  isCore: note.isCore,
                  blockedLanes,
                },
              ]
            : state.dropped,
        costs,
      };
    });
  }

  const best = requireDefined(beam[0], 'Empty lane search');
  return {
    notes: notes
      .flatMap((note, index): Note[] => {
        const placement = requireDefined(best.placements[index], 'Missing placement', index);
        const holdEndMs = best.holdEndsMs[index] ?? null;
        const timeMs = note.event.timeMs;
        return placement.map((lane, slot) =>
          holdEndMs !== null && slot === 0
            ? {
                type: 'hold',
                timeMs,
                endTimeMs: holdEndMs,
                lane,
              }
            : {
                type: 'tap',
                timeMs,
                lane,
              },
        );
      })
      .toSorted((a, b) => a.timeMs - b.timeMs || a.lane - b.lane),
    replanned: best.replanned,
    dropped: best.dropped,
  };
}
