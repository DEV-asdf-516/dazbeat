import { requireDefined } from '../../../src/invariant.js';
import { isFiniteNumber, isRecord } from '../../../src/typeGuards.js';
import type { Chart, Lane, LaneCount, Note } from '../../../src/rhythm/types.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { msToSec } from '../../../src/time.js';
import {
  countAtOrBefore,
  findAttackToleranceMs,
  findPositionKey,
  isEligibleAttack,
  placeOnTimeline,
  type ChartEvent,
  type ChartTimeline,
  type EventAttack,
} from './beatGrid.js';
import { SOUND_LAYERS, type SoundLayer } from './chartFeatures.js';
import {
  CORE_DIVISIONS,
  CROWDED_GAP,
  LINE_OPENING_REST,
  DENSITY_WINDOW_MS,
  PART_OF_LAYER,
  PATTERN_LEVEL_ORDER,
  QUICK_REPEAT,
  REVIEW,
} from './chartPolicy.js';
import { findHand, mirrorLane, type Hand } from './laneAssignment.js';
import { scaleByBeat, type RhythmLines } from './rhythmLine.js';
import { describeSlot, findJaccard, type PhrasePlan } from './phrasePlan.js';

const PATTERN_LENGTH = 4;
const HAND_WINDOW_MS = 1000;
const ONSET_SEARCH_MS = 35;
const WEAK_ONSET_LEVEL = 0.1;
const BEAT_SEARCH_FRACTION = 1 / 4;
const NGRAM_LENGTH = 4;
const NGRAM_STEPS_PER_BEAT = 24;
const RESIDUAL_QUANTILES = {
  low: 0.1,
  median: 0.5,
  high: 0.9,
};

export interface OnsetEnvelope {
  readonly startMs: number;
  readonly hopMs: number;
  readonly values: readonly number[];
}

export function parseOnsetEnvelope(
  input: unknown,
  songKey: string,
  wavSha256: string,
): OnsetEnvelope {
  if (
    !isRecord(input) ||
    input['songKey'] !== songKey ||
    !isFiniteNumber(input['startMs']) ||
    !isFiniteNumber(input['hopMs']) ||
    !Array.isArray(input['values']) ||
    !input['values'].every((value) => isFiniteNumber(value))
  ) {
    throw new Error(`Invalid onset envelope: ${songKey}`);
  }
  if (input['audioSha256'] !== wavSha256) {
    throw new Error(`Onset envelope names another WAV hash than the analysis: ${songKey}`);
  }
  return {
    startMs: input['startMs'],
    hopMs: input['hopMs'],
    values: input['values'].filter((value) => isFiniteNumber(value)),
  };
}

export interface MeasureContext {
  readonly phraseStartsMs: readonly number[];
  readonly timeline: ChartTimeline;
  readonly phrasePlan: PhrasePlan;
  readonly lines: RhythmLines;
  readonly audioToVideoOffsetMs: number;
  readonly gameStartMs: number;
  readonly gameEndMs: number;
  readonly envelope: OnsetEnvelope | null;
  readonly reference?: Chart;
  readonly attackTruthMs?: readonly number[];
}

export interface PhraseLanes {
  readonly phraseIndex: number;
  readonly slots: ReadonlySet<string>;
  readonly lanesBySlot: ReadonlyMap<string, string>;
  readonly laneSequence: readonly string[];
  readonly strain: number;
}

export interface VideoRange {
  readonly startMs: number;
  readonly endMs: number;
  readonly isEndIncluded?: boolean;
}

export const WHOLE_RANGE: VideoRange = {
  startMs: Number.NEGATIVE_INFINITY,
  endMs: Number.POSITIVE_INFINITY,
};

export function isInVideoRange(range: VideoRange, timeMs: number): boolean {
  return range.isEndIncluded === true
    ? isInRange(timeMs, range.startMs, range.endMs)
    : timeMs >= range.startMs && timeMs < range.endMs;
}

export interface SegmentMetrics {
  readonly startMs: number;
  readonly driftMs: number | null;
  readonly beatOffsetMs: number | null;
  readonly beatHitRate: number | null;
  readonly downbeatContrast: number | null;
  readonly referenceBeatOffsetMs: number | null;
  readonly referenceBeatHitRate: number | null;
  readonly referenceDownbeatContrast: number | null;
}

export interface ChartMetrics {
  readonly noteCount: number;
  readonly notesPerSecond: number;
  readonly peakNotes: number;
  readonly phraseNoteCounts: readonly number[];
  readonly chordCount: number;
  readonly chordShapes: ReadonlyMap<string, number>;
  readonly handNoteCounts: Readonly<Record<Hand, number>>;
  readonly fastSameHandCount: number;
  readonly fastJackCount: number;
  readonly patternCount: number;
  readonly topPatternCount: number;
  readonly trillPatternCount: number;
  readonly staircasePatternCount: number;
  readonly holdCount: number;
  readonly otherHandDuringHoldCount: number;
  readonly sameHandDuringHoldCount: number;
  readonly doubleHoldCount: number;
  readonly heldMs: number;
  readonly doubleHeldMs: number;
  readonly bothHandsHeldMs: number;
  readonly lineKeep: number | null;
  readonly lineRestCount: number;
  readonly brokenLineRestCount: number;
  readonly quickJackCount: number;
  readonly handBias: number;
  readonly maxHandNotesPerSecond: number;
  readonly phraseContrast: number | null;
  readonly motifRhythmKeep: number | null;
  readonly motifLaneKeep: number | null;
  readonly crossCopyShare: number | null;
  readonly unmatchedNoteCount: number;
  readonly onsetProximity: number | null;
  readonly weakOnsetShare: number | null;
  readonly envelopeMatch: {
    readonly precision: number;
    readonly recall: number;
    readonly f: number;
  } | null;
  readonly residual: {
    readonly medianMs: number;
    readonly p10Ms: number;
    readonly p90Ms: number;
  } | null;
  readonly segments: readonly SegmentMetrics[];
  readonly separatedAttackKeep: number | null;
  readonly restViolationCount: number;
  readonly holdAgreement: number | null;
  readonly rhythmGroupCompleteness: number | null;
  readonly voiceContinuity: number | null;
  readonly audibilityByTimeMs: ReadonlyMap<number, number>;
  readonly referenceMatch: {
    readonly precision: number;
    readonly recall: number;
    readonly f: number;
  } | null;
  readonly attackTruthMatch: ChartMetrics['referenceMatch'];
  readonly ngramKeep: number | null;
  readonly phraseKeep: number | null;
  readonly phraseLanes: readonly PhraseLanes[];
  readonly startTimesMs: ReadonlySet<number>;
}

export function matchOnsets(
  chartTimesMs: readonly number[],
  targetTimesMs: readonly number[],
): { readonly precision: number; readonly recall: number; readonly f: number } {
  let matchedCount = 0;
  let chartIndex = 0;
  let targetIndex = 0;
  while (chartIndex < chartTimesMs.length && targetIndex < targetTimesMs.length) {
    const chartMs = requireDefined(chartTimesMs[chartIndex], 'Missing chart time', chartIndex);
    const targetMs = requireDefined(targetTimesMs[targetIndex], 'Missing target time', targetIndex);
    if (getDistance(chartMs, targetMs) <= ONSET_SEARCH_MS) {
      matchedCount += 1;
      chartIndex += 1;
      targetIndex += 1;
    } else if (chartMs < targetMs) {
      chartIndex += 1;
    } else {
      targetIndex += 1;
    }
  }
  const precision = chartTimesMs.length === 0 ? 0 : matchedCount / chartTimesMs.length;
  const recall = targetTimesMs.length === 0 ? 0 : matchedCount / targetTimesMs.length;
  return {
    precision,
    recall,
    f: precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall),
  };
}

function findMean(values: readonly number[]): number | null {
  return values.length === 0 ? null : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function findQuantile(sortedValues: readonly number[], quantile: number): number | null {
  return sortedValues[Math.floor(quantile * (sortedValues.length - 1))] ?? null;
}

function findMedian(values: readonly number[]): number | null {
  return findQuantile(
    values.toSorted((a, b) => a - b),
    RESIDUAL_QUANTILES.median,
  );
}

function endOf(note: Note): number {
  return note.type === 'hold' ? note.endTimeMs : note.timeMs;
}

export function isFastSameHandStep(
  laneCount: LaneCount,
  previous: Pick<Note, 'lane' | 'timeMs'>,
  note: Pick<Note, 'lane' | 'timeMs'>,
): boolean {
  const hand = findHand(laneCount, note.lane);
  return (
    hand !== 'center' &&
    previous.lane !== note.lane &&
    findHand(laneCount, previous.lane) === hand &&
    note.timeMs - previous.timeMs < CROWDED_GAP.minMs
  );
}

export function findDensityGroupStartsMs(timeline: ChartTimeline): number[] {
  return timeline.barStartTimesMs.filter((_, index) => index % REVIEW.densityGroupBars === 0);
}

export function measureChart(
  chart: Chart,
  range: VideoRange,
  context: MeasureContext,
): ChartMetrics {
  const { phraseStartsMs, timeline, phrasePlan, envelope } = context;
  const { laneCount, offsetMs } = chart;
  const videoNotes = chart.notes.map((note): Note =>
    note.type === 'hold'
      ? {
          ...note,
          timeMs: note.timeMs - offsetMs,
          endTimeMs: note.endTimeMs - offsetMs,
        }
      : {
          ...note,
          timeMs: note.timeMs - offsetMs,
        },
  );
  const notes = videoNotes.filter((note) => isInVideoRange(range, note.timeMs));

  const firstMs = notes[0]?.timeMs ?? 0;
  const lastMs = notes.at(-1)?.timeMs ?? 0;
  let peakNotes = 0;
  let firstAfter = 0;
  for (const [index, note] of notes.entries()) {
    while (
      (notes[firstAfter]?.timeMs ?? Number.POSITIVE_INFINITY) <
      note.timeMs + DENSITY_WINDOW_MS
    ) {
      firstAfter += 1;
    }
    peakNotes = Math.max(peakNotes, firstAfter - index);
  }

  const phraseBoundsMs = [
    ...phraseStartsMs.filter((startMs) => startMs > range.startMs && startMs < range.endMs),
    Number.POSITIVE_INFINITY,
  ];
  const phraseNoteCounts = phraseBoundsMs.map(
    (endMs, index) =>
      notes.filter(
        (note) =>
          note.timeMs >= (phraseBoundsMs[index - 1] ?? range.startMs) && note.timeMs < endMs,
      ).length,
  );

  const lanesByTime = new Map<number, Lane[]>();
  notes.forEach((note) =>
    lanesByTime.set(note.timeMs, [...(lanesByTime.get(note.timeMs) ?? []), note.lane]),
  );
  const chordShapes = new Map<string, number>();
  for (const lanes of lanesByTime.values()) {
    if (lanes.length > 1) {
      const shape = lanes
        .toSorted((a, b) => a - b)
        .map((lane) => lane + 1)
        .join('+');
      chordShapes.set(shape, (chordShapes.get(shape) ?? 0) + 1);
    }
  }

  const handNoteCounts: Record<Hand, number> = {
    left: 0,
    right: 0,
    center: 0,
  };
  notes.forEach((note) => (handNoteCounts[findHand(laneCount, note.lane)] += 1));

  const singleRuns: Note[][] = [[]];
  for (const note of notes) {
    if (lanesByTime.get(note.timeMs)?.length === 1) {
      singleRuns.at(-1)?.push(note);
    } else if (singleRuns.at(-1)?.length !== 0) {
      singleRuns.push([]);
    }
  }
  const previousEndByLane = new Map<Lane, number>();
  let fastJackCount = 0;
  for (const note of notes) {
    const previousEndMs = previousEndByLane.get(note.lane);
    if (previousEndMs !== undefined && note.timeMs - previousEndMs < REVIEW.fastJackMs) {
      fastJackCount += 1;
    }
    previousEndByLane.set(note.lane, endOf(note));
  }

  const patternCounts = new Map<string, number>();
  let trillPatternCount = 0;
  let staircasePatternCount = 0;
  for (const run of singleRuns) {
    for (let first = 0; first + PATTERN_LENGTH <= run.length; first += 1) {
      const lanes = run.slice(first, first + PATTERN_LENGTH).map((note) => note.lane);
      const [a, b, c, d] = lanes;
      const steps = lanes.slice(1).map((lane, index) => lane - (lanes[index] ?? lane));
      if (a !== b && a === c && b === d) {
        trillPatternCount += 1;
      }
      if (steps.every((step) => step === steps[0] && (step === 1 || step === -1))) {
        staircasePatternCount += 1;
      }
      const key = lanes.join('');
      patternCounts.set(key, (patternCounts.get(key) ?? 0) + 1);
    }
  }

  const holds = notes.filter((note) => note.type === 'hold');
  const occupyingHolds = videoNotes.flatMap((note) =>
    note.type === 'hold' && note.timeMs < range.endMs && note.endTimeMs > range.startMs
      ? [note]
      : [],
  );
  let otherHandDuringHoldCount = 0;
  let sameHandDuringHoldCount = 0;
  let doubleHoldCount = 0;
  for (const hold of occupyingHolds) {
    const holdHand = findHand(laneCount, hold.lane);
    for (const note of notes) {
      if (note.timeMs <= hold.timeMs || note.timeMs >= hold.endTimeMs) {
        continue;
      }
      if (note.type === 'hold') {
        doubleHoldCount += 1;
      }
      if (holdHand !== 'center' && findHand(laneCount, note.lane) === holdHand) {
        sameHandDuringHoldCount += 1;
      } else {
        otherHandDuringHoldCount += 1;
      }
    }
  }

  let heldMs = 0;
  let doubleHeldMs = 0;
  let bothHandsHeldMs = 0;
  const heldSpans = occupyingHolds.map((hold) => ({
    lane: hold.lane,
    startMs: Math.max(hold.timeMs, range.startMs),
    endMs: Math.min(hold.endTimeMs, range.endMs),
  }));
  const holdEdgesMs = [
    ...new Set(heldSpans.flatMap((span) => [span.startMs, span.endMs])),
  ].toSorted((a, b) => a - b);
  for (const [index, startMs] of holdEdgesMs.entries()) {
    const endMs = holdEdgesMs[index + 1];
    if (endMs === undefined) {
      break;
    }
    const active = heldSpans.filter((span) => span.startMs <= startMs && span.endMs >= endMs);
    const hands = new Set(active.map((span) => findHand(laneCount, span.lane)));
    heldMs += active.length > 0 ? endMs - startMs : 0;
    doubleHeldMs += active.length > 1 ? endMs - startMs : 0;
    bothHandsHeldMs += hands.has('left') && hands.has('right') ? endMs - startMs : 0;
  }

  const eventByTimeMs = new Map<number, ChartEvent>(
    timeline.events.map((event) => [Math.round(event.timeMs + offsetMs) - offsetMs, event]),
  );
  const eventOf = (note: Note): ChartEvent | undefined => eventByTimeMs.get(note.timeMs);
  const unmatchedNoteCount = notes.filter((note) => eventOf(note) === undefined).length;

  const lastEndByLane = new Map<Lane, number>();
  let quickJackCount = 0;
  const quickJackTimesMs = new Set<number>();
  for (const note of notes) {
    const previousEndMs = lastEndByLane.get(note.lane);
    const quickRepeatMs = scaleByBeat(QUICK_REPEAT, eventOf(note)?.beatIntervalMs ?? null);
    if (previousEndMs !== undefined && note.timeMs - previousEndMs < quickRepeatMs) {
      quickJackCount += 1;
      quickJackTimesMs.add(note.timeMs);
    }
    lastEndByLane.set(note.lane, endOf(note));
  }

  let maxHandNotes = 0;
  for (const hand of ['left', 'right'] as const) {
    const handTimesMs = notes
      .filter((note) => findHand(laneCount, note.lane) === hand)
      .map((note) => note.timeMs);
    let windowStart = 0;
    for (const [index, timeMs] of handTimesMs.entries()) {
      while ((handTimesMs[windowStart] ?? timeMs) <= timeMs - HAND_WINDOW_MS) {
        windowStart += 1;
      }
      maxHandNotes = Math.max(maxHandNotes, index - windowStart + 1);
    }
  }
  const sidedNotes = handNoteCounts.left + handNoteCounts.right;

  const fastSameHandTimesMs = new Set<number>(
    singleRuns.flatMap((run) =>
      run.slice(1).flatMap((note, index) => {
        const previous = run[index];
        return previous !== undefined && isFastSameHandStep(laneCount, previous, note)
          ? [note.timeMs]
          : [];
      }),
    ),
  );
  const phraseLanes: PhraseLanes[] = phrasePlan.phrases.map((phrase) => {
    const slots = new Set<string>();
    const lanesBySlot = new Map<string, string>();
    const laneSequence: string[] = [];
    let strain = 0;
    for (const [timeMs, lanes] of lanesByTime) {
      const event = eventByTimeMs.get(timeMs);
      if (event === undefined || !isInRange(event.bar, phrase.firstBar, phrase.lastBar)) {
        continue;
      }
      strain += (quickJackTimesMs.has(timeMs) ? 1 : 0) + (fastSameHandTimesMs.has(timeMs) ? 1 : 0);
      laneSequence.push(lanes.toSorted((a, b) => a - b).join('+'));
      const slot = describeSlot(event, phrase.firstBar);
      if (slot !== undefined) {
        slots.add(slot);
        lanesBySlot.set(slot, lanes.toSorted((a, b) => a - b).join('+'));
      }
    }
    return {
      phraseIndex: phrase.index,
      slots,
      lanesBySlot,
      laneSequence,
      strain,
    };
  });
  const lanesOfPhrase = (index: number): PhraseLanes | undefined => phraseLanes[index];
  const contrasts: number[] = [];
  const crossCopies: number[] = [];
  const motifRhythms: number[] = [];
  let motifLanePairs = 0;
  let motifLaneMatches = 0;
  for (const phrase of phrasePlan.phrases) {
    const current = lanesOfPhrase(phrase.index);
    const previousPhrase = phrasePlan.phrases[phrase.index - 1];
    const previous = lanesOfPhrase(phrase.index - 1);
    if (
      current !== undefined &&
      previous !== undefined &&
      previousPhrase !== undefined &&
      previousPhrase.motif !== phrase.motif
    ) {
      contrasts.push(1 - findJaccard(current.slots, previous.slots));
      const shared = [...current.slots].filter((slot) => previous.slots.has(slot));
      if (shared.length > 0) {
        crossCopies.push(
          shared.filter((slot) => current.lanesBySlot.get(slot) === previous.lanesBySlot.get(slot))
            .length / shared.length,
        );
      }
    }
    const { source } = phrase;
    if (current === undefined || source === null) {
      continue;
    }
    const length = phrase.lastBar - phrase.firstBar + 1;
    const sourceSlots = new Map<string, string>();
    for (const [timeMs, lanes] of lanesByTime) {
      const event = eventByTimeMs.get(timeMs);
      const slot =
        event === undefined || event.bar < source.firstBar || event.bar >= source.firstBar + length
          ? undefined
          : describeSlot(event, source.firstBar);
      if (slot !== undefined) {
        sourceSlots.set(slot, lanes.toSorted((a, b) => a - b).join('+'));
      }
    }
    motifRhythms.push(findJaccard(current.slots, new Set(sourceSlots.keys())));
    const pairs = [...current.lanesBySlot].flatMap(([slot, lanes]) => {
      const sourceLanes = sourceSlots.get(slot);
      return sourceLanes === undefined
        ? []
        : [
            {
              lanes,
              sourceLanes,
            },
          ];
    });
    const mirrorOf = (lanes: string): string =>
      lanes
        .split('+')
        .map((lane) => mirrorLane(laneCount, Number(lane)))
        .toSorted((a, b) => a - b)
        .join('+');
    const sameCount = pairs.filter(({ lanes, sourceLanes }) => lanes === sourceLanes).length;
    const mirrorCount = pairs.filter(
      ({ lanes, sourceLanes }) => lanes === mirrorOf(sourceLanes),
    ).length;
    motifLanePairs += pairs.length;
    motifLaneMatches += Math.max(sameCount, mirrorCount);
  }

  const noteTimesMs = [...lanesByTime.keys()];
  const proximities =
    envelope === null
      ? []
      : noteTimesMs.map((timeMs) => {
          const audioMs = timeMs - context.audioToVideoOffsetMs - envelope.startMs;
          const first = Math.max(0, Math.floor((audioMs - ONSET_SEARCH_MS) / envelope.hopMs));
          const last = Math.ceil((audioMs + ONSET_SEARCH_MS) / envelope.hopMs);
          return Math.max(0, ...envelope.values.slice(first, Math.max(first, last + 1)));
        });
  const envelopePeaks: { readonly timeMs: number; readonly value: number }[] = [];
  if (envelope !== null) {
    for (const [index, value] of envelope.values.entries()) {
      if (
        value >= WEAK_ONSET_LEVEL &&
        value > (envelope.values[index - 1] ?? Number.NEGATIVE_INFINITY) &&
        value >= (envelope.values[index + 1] ?? Number.NEGATIVE_INFINITY)
      ) {
        envelopePeaks.push({
          timeMs: envelope.startMs + index * envelope.hopMs + context.audioToVideoOffsetMs,
          value,
        });
      }
    }
  }
  const envelopePeakTimesMs = envelopePeaks.map(({ timeMs }) => timeMs);
  let envelopeMatch: ChartMetrics['envelopeMatch'] = null;
  if (envelope !== null) {
    const peakTimesMs = envelopePeakTimesMs.filter(
      (timeMs) =>
        isInVideoRange(range, timeMs) &&
        isInRange(timeMs + offsetMs, context.gameStartMs, context.gameEndMs),
    );
    envelopeMatch = matchOnsets(noteTimesMs, peakTimesMs);
  }
  const attackTruthMatch =
    context.attackTruthMs === undefined
      ? null
      : matchOnsets(
          noteTimesMs,
          context.attackTruthMs.filter(
            (timeMs) =>
              isInVideoRange(range, timeMs) &&
              isInRange(timeMs + offsetMs, context.gameStartMs, context.gameEndMs),
          ),
        );
  const toleranceOf = (attack: EventAttack): number =>
    findAttackToleranceMs(timeline, [attack.source]);
  const attacks = timeline.events
    .flatMap((event) => event.attacks)
    .toSorted((a, b) => a.timeMs - b.timeMs);
  const attackTimesMs = attacks.map((attack) => attack.timeMs);
  const maxToleranceMs = attacks.reduce(
    (max, attack) => Math.max(max, toleranceOf(attack)),
    findAttackToleranceMs(timeline, []),
  );
  const findWindow = (
    sortedMs: readonly number[],
    timeMs: number,
    halfWidthMs: number,
  ): [number, number] => {
    let first = countAtOrBefore(sortedMs, timeMs - halfWidthMs);
    while ((sortedMs[first - 1] ?? Number.NEGATIVE_INFINITY) >= timeMs - halfWidthMs) {
      first -= 1;
    }
    return [first, countAtOrBefore(sortedMs, timeMs + halfWidthMs)];
  };
  const attacksNear = (timeMs: number): EventAttack[] =>
    attacks
      .slice(...findWindow(attackTimesMs, timeMs, maxToleranceMs))
      .filter((attack) => getDistance(attack.timeMs, timeMs) <= toleranceOf(attack));
  const nearAttacksByTimeMs = new Map(noteTimesMs.map((timeMs) => [timeMs, attacksNear(timeMs)]));
  const audibilityByTimeMs = new Map<number, number>();
  for (const [timeMs, near] of nearAttacksByTimeMs) {
    if (near.length > 0) {
      audibilityByTimeMs.set(timeMs, Math.max(...near.map((attack) => attack.audibilityDb)));
    }
  }
  const mixAttackToleranceMs = findAttackToleranceMs(timeline, ['modelRecovered']);
  const isOnSound = (timeMs: number): boolean =>
    (nearAttacksByTimeMs.get(timeMs) ?? []).some(isEligibleAttack) ||
    timeline.mixAttackTimesMs
      .slice(...findWindow(timeline.mixAttackTimesMs, timeMs, mixAttackToleranceMs))
      .some((mixAttackMs) => getDistance(mixAttackMs, timeMs) <= mixAttackToleranceMs);
  const restViolationCount = notes.filter((note) => !isOnSound(note.timeMs)).length;

  const lineHits = [...context.lines.values()]
    .flatMap((role) =>
      role.kind === 'hit' && role.stage === 'lead' && isInVideoRange(range, role.event.timeMs)
        ? [role]
        : [],
    )
    .toSorted((a, b) => a.event.timeMs - b.event.timeMs);
  let lineScore = 0;
  let keptLineScore = 0;
  let lineRestCount = 0;
  let brokenLineRestCount = 0;
  let lineEndMs = Number.NEGATIVE_INFINITY;
  let previousHitMs = Number.NEGATIVE_INFINITY;
  for (const { event, attack, score } of lineHits) {
    const isKept = [event.timeMs, attack.timeMs].some((hitMs) => {
      const [first, last] = findWindow(noteTimesMs, hitMs, toleranceOf(attack));
      return last > first;
    });
    lineScore += score;
    keptLineScore += isKept ? score : 0;
    if (
      Number.isFinite(lineEndMs) &&
      attack.timeMs - lineEndMs >= scaleByBeat(LINE_OPENING_REST, event.beatIntervalMs)
    ) {
      const restStartMs = Math.max(lineEndMs, previousHitMs + toleranceOf(attack));
      const restEndMs = Math.min(event.timeMs, attack.timeMs) - toleranceOf(attack);
      lineRestCount += 1;
      brokenLineRestCount += noteTimesMs.some(
        (timeMs) => timeMs > restStartMs && timeMs < restEndMs,
      )
        ? 1
        : 0;
    }
    lineEndMs = Math.max(lineEndMs, attack.timeMs + attack.sustainMs);
    previousHitMs = event.timeMs;
  }

  const residualByTimeMs = new Map<number, number>();
  for (const timeMs of noteTimesMs) {
    const after = countAtOrBefore(attackTimesMs, timeMs);
    const nearest = [attackTimesMs[after - 1], attackTimesMs[after]]
      .filter((attackMs): attackMs is number => attackMs !== undefined)
      .toSorted((a, b) => getDistance(a, timeMs) - getDistance(b, timeMs))[0];
    if (nearest !== undefined) {
      residualByTimeMs.set(timeMs, timeMs - nearest);
    }
  }
  const sortedResiduals = [...residualByTimeMs.values()].toSorted((a, b) => a - b);
  const residualMedianMs = findQuantile(sortedResiduals, RESIDUAL_QUANTILES.median);
  const residualP10Ms = findQuantile(sortedResiduals, RESIDUAL_QUANTILES.low);
  const residualP90Ms = findQuantile(sortedResiduals, RESIDUAL_QUANTILES.high);

  const findNearestNoteMs = (attack: EventAttack): number | undefined => {
    const after = countAtOrBefore(noteTimesMs, attack.timeMs);
    return [noteTimesMs[after - 1], noteTimesMs[after]]
      .filter(
        (timeMs): timeMs is number =>
          timeMs !== undefined && getDistance(timeMs, attack.timeMs) <= toleranceOf(attack),
      )
      .toSorted((a, b) => getDistance(a, attack.timeMs) - getDistance(b, attack.timeMs))[0];
  };
  const rangeAttacks = attacks.filter(
    (attack) => isEligibleAttack(attack) && isInVideoRange(range, attack.timeMs),
  );
  let separatedPairCount = 0;
  let separatedKeptCount = 0;
  for (const [index, current] of rangeAttacks.entries()) {
    const previous = rangeAttacks[index - 1];
    if (
      previous === undefined ||
      previous.voice === current.voice ||
      current.timeMs - previous.timeMs <=
        findAttackToleranceMs(timeline, [previous.source, current.source])
    ) {
      continue;
    }
    separatedPairCount += 1;
    const previousNoteMs = findNearestNoteMs(previous);
    const currentNoteMs = findNearestNoteMs(current);
    separatedKeptCount +=
      previousNoteMs !== undefined &&
      currentNoteMs !== undefined &&
      previousNoteMs !== currentNoteMs
        ? 1
        : 0;
  }

  const sustains = timeline.events.flatMap((event) =>
    event.attacks.flatMap((attack) =>
      PART_OF_LAYER[attack.voice] === null || attack.sustainMs <= 0
        ? []
        : [
            {
              startMs: attack.timeMs,
              endMs: attack.timeMs + attack.sustainMs,
              toleranceMs: toleranceOf(attack),
            },
          ],
    ),
  );
  const agreedHoldCount = holds.filter((hold) =>
    sustains.some(
      ({ startMs, endMs, toleranceMs }) =>
        getDistance(startMs, hold.timeMs) <= toleranceMs &&
        getDistance(endMs, hold.endTimeMs) <= toleranceMs,
    ),
  ).length;

  const rangeEvents = timeline.events.filter((event) => isInVideoRange(range, event.timeMs));
  const eventTimesMs = rangeEvents.map((event) => event.timeMs);
  const eventToleranceOf = (event: ChartEvent): number =>
    Math.max(...event.attacks.map((attack) => toleranceOf(attack)));
  const eventsByBar = new Map<number, ChartEvent[]>();
  rangeEvents.forEach((event) =>
    eventsByBar.set(event.bar, [...(eventsByBar.get(event.bar) ?? []), event]),
  );
  const notedByBar = new Map<number, { events: Set<ChartEvent>; isMatched: boolean }>();
  for (const timeMs of noteTimesMs) {
    const noteEvent = rangeEvents
      .slice(...findWindow(eventTimesMs, timeMs, maxToleranceMs))
      .filter((event) => getDistance(event.timeMs, timeMs) <= eventToleranceOf(event))
      .toSorted((a, b) => getDistance(a.timeMs, timeMs) - getDistance(b.timeMs, timeMs))[0];
    const bar = noteEvent?.bar ?? countAtOrBefore(timeline.barStartTimesMs, timeMs);
    const noted = notedByBar.get(bar) ?? {
      events: new Set<ChartEvent>(),
      isMatched: true,
    };
    if (noteEvent === undefined) {
      noted.isMatched = false;
    } else {
      noted.events.add(noteEvent);
    }
    notedByBar.set(bar, noted);
  }
  const levelIndexOf = (event: ChartEvent): number =>
    PATTERN_LEVEL_ORDER.indexOf(findPositionKey(event.position));
  let completeBarCount = 0;
  const mainVoiceByBar = new Map<number, SoundLayer>();
  for (const [bar, { events, isMatched }] of notedByBar) {
    if (!isMatched) {
      continue;
    }
    const finestIndex = Math.min(...[...events].map((event) => levelIndexOf(event)));
    const isComplete = SOUND_LAYERS.some((voice) => {
      const level = (eventsByBar.get(bar) ?? []).filter(
        (event) =>
          levelIndexOf(event) >= finestIndex &&
          event.attacks.some((attack) => attack.voice === voice),
      );
      return level.length === events.size && level.every((event) => events.has(event));
    });
    completeBarCount += isComplete ? 1 : 0;
    const voiceCounts = new Map<SoundLayer, number>();
    [...events]
      .flatMap((event) => event.attacks)
      .forEach((attack) => voiceCounts.set(attack.voice, (voiceCounts.get(attack.voice) ?? 0) + 1));
    const maxVoiceCount = Math.max(0, ...voiceCounts.values());
    const mainVoice = SOUND_LAYERS.find(
      (voice) => maxVoiceCount > 0 && voiceCounts.get(voice) === maxVoiceCount,
    );
    if (mainVoice !== undefined) {
      mainVoiceByBar.set(bar, mainVoice);
    }
  }
  let voicePairCount = 0;
  let sameVoicePairCount = 0;
  for (const phrase of phrasePlan.phrases) {
    for (let bar = phrase.firstBar + 1; bar <= phrase.lastBar; bar += 1) {
      const previousVoice = mainVoiceByBar.get(bar - 1);
      const voice = mainVoiceByBar.get(bar);
      if (previousVoice === undefined || voice === undefined) {
        continue;
      }
      voicePairCount += 1;
      sameVoicePairCount += previousVoice === voice ? 1 : 0;
    }
  }

  const referenceTimesMs =
    context.reference === undefined
      ? null
      : [
          ...new Set(
            context.reference.notes
              .map((note) => note.timeMs - (context.reference?.offsetMs ?? 0))
              .filter((timeMs) => isInVideoRange(range, timeMs)),
          ),
        ].toSorted((a, b) => a - b);

  const onBeatResiduals = [...residualByTimeMs].filter(([timeMs]) => {
    const { position } = placeOnTimeline(timeline, timeMs);
    return position.kind === 'grid' && CORE_DIVISIONS.includes(position.division);
  });
  const segments = timeline.gridSegments.flatMap(
    ({ beatsMs, firstBeatIndex }): SegmentMetrics[] => {
      const startMs = beatsMs[0];
      const endMs = beatsMs.at(-1);
      if (startMs === undefined || endMs === undefined) {
        return [];
      }
      const beats = beatsMs.flatMap((beatMs, index) => {
        const nextMs = beatsMs[index + 1];
        const previousMs = beatsMs[index - 1];
        const intervalMs = (nextMs ?? beatMs) - beatMs || beatMs - (previousMs ?? beatMs);
        const isDownbeat = requireDefined(
          timeline.beatLabels[firstBeatIndex + index],
          'Missing beat label',
          firstBeatIndex + index,
        ).isDownbeat;
        return intervalMs > 0 && isInVideoRange(range, beatMs)
          ? [
              {
                beatMs,
                searchMs: BEAT_SEARCH_FRACTION * intervalMs,
                isDownbeat,
              },
            ]
          : [];
      });
      const measureBeats = (
        offsetAt: (beatMs: number, searchMs: number) => number | undefined,
        levelAt: (beatMs: number, searchMs: number) => number,
      ): {
        offsetMs: number | null;
        hitRate: number | null;
        contrast: number | null;
      } => {
        const offsetsMs = beats.flatMap(({ beatMs, searchMs }) => {
          const beatOffsetMs = offsetAt(beatMs, searchMs);
          return beatOffsetMs === undefined ? [] : [beatOffsetMs];
        });
        const meanLevel = (isDownbeat: boolean): number | null =>
          findMean(
            beats
              .filter((beat) => beat.isDownbeat === isDownbeat)
              .map(({ beatMs, searchMs }) => levelAt(beatMs, searchMs)),
          );
        const downbeatMean = meanLevel(true);
        const otherMean = meanLevel(false);
        return {
          offsetMs: findMedian(offsetsMs),
          hitRate: beats.length === 0 ? null : offsetsMs.length / beats.length,
          contrast:
            downbeatMean === null || otherMean === null || otherMean === 0
              ? null
              : downbeatMean / otherMean,
        };
      };
      const envelopeOffsetAt = (beatMs: number, searchMs: number): number | undefined => {
        const largest = envelopePeaks
          .slice(...findWindow(envelopePeakTimesMs, beatMs, searchMs))
          .toSorted((a, b) => b.value - a.value)[0];
        return largest === undefined ? undefined : largest.timeMs - beatMs;
      };
      const envelopeLevelAt = (beatMs: number): number =>
        envelope === null
          ? 0
          : (envelope.values[
              Math.round(
                (beatMs - context.audioToVideoOffsetMs - envelope.startMs) / envelope.hopMs,
              )
            ] ?? 0);
      const envelopeBeats =
        envelope === null ? null : measureBeats(envelopeOffsetAt, envelopeLevelAt);
      const referenceOffsetAt = (beatMs: number, searchMs: number): number | undefined => {
        if (referenceTimesMs === null) {
          return undefined;
        }
        return referenceTimesMs
          .slice(...findWindow(referenceTimesMs, beatMs, searchMs))
          .map((timeMs) => timeMs - beatMs)
          .toSorted((a, b) => Math.abs(a) - Math.abs(b))[0];
      };
      const referenceLevelAt = (beatMs: number, searchMs: number): number =>
        referenceOffsetAt(beatMs, searchMs) === undefined ? 0 : 1;
      const referenceBeats =
        referenceTimesMs === null ? null : measureBeats(referenceOffsetAt, referenceLevelAt);
      return [
        {
          startMs,
          driftMs: findMedian(
            onBeatResiduals
              .filter(([timeMs]) => isInRange(timeMs, startMs, endMs))
              .map(([, residualMs]) => residualMs),
          ),
          beatOffsetMs: envelopeBeats?.offsetMs ?? null,
          beatHitRate: envelopeBeats?.hitRate ?? null,
          downbeatContrast: envelopeBeats?.contrast ?? null,
          referenceBeatOffsetMs: referenceBeats?.offsetMs ?? null,
          referenceBeatHitRate: referenceBeats?.hitRate ?? null,
          referenceDownbeatContrast: referenceBeats?.contrast ?? null,
        },
      ];
    },
  );

  let referenceMatch: ChartMetrics['referenceMatch'] = null;
  let ngramKeep: number | null = null;
  let phraseKeep: number | null = null;
  if (referenceTimesMs !== null) {
    referenceMatch = matchOnsets(noteTimesMs, referenceTimesMs);

    const countNgrams = (timesMs: readonly number[]): Map<string, number> => {
      const counts = new Map<string, number>();
      for (let first = 0; first + NGRAM_LENGTH <= timesMs.length; first += 1) {
        const window = timesMs.slice(first, first + NGRAM_LENGTH);
        const { beatIntervalMs } = placeOnTimeline(timeline, requireDefined(window[0], 'No onset'));
        if (beatIntervalMs === null) {
          continue;
        }
        const key = window
          .slice(1)
          .map((timeMs, index) =>
            Math.round(
              ((timeMs - (window[index] ?? timeMs)) / beatIntervalMs) * NGRAM_STEPS_PER_BEAT,
            ),
          )
          .join(' ');
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      return counts;
    };
    const chartNgrams = countNgrams(noteTimesMs);
    const referenceNgrams = countNgrams(referenceTimesMs);
    const referenceNgramCount = [...referenceNgrams.values()].reduce((sum, n) => sum + n, 0);
    ngramKeep =
      referenceNgramCount === 0
        ? null
        : [...referenceNgrams].reduce(
            (sum, [key, count]) => sum + Math.min(count, chartNgrams.get(key) ?? 0),
            0,
          ) / referenceNgramCount;

    const slotsByPhrase = (timesMs: readonly number[]): Map<number, Set<string>> => {
      const slots = new Map<number, Set<string>>();
      for (const timeMs of timesMs) {
        const placement = placeOnTimeline(timeline, timeMs);
        const phrase = phrasePlan.phraseOfBar.get(placement.bar);
        if (phrase !== undefined) {
          slots.set(
            phrase.index,
            (slots.get(phrase.index) ?? new Set()).add(String(placement.timeMs)),
          );
        }
      }
      return slots;
    };
    const chartSlots = slotsByPhrase(noteTimesMs);
    const referenceSlots = slotsByPhrase(referenceTimesMs);
    phraseKeep = findMean(
      [...new Set([...chartSlots.keys(), ...referenceSlots.keys()])].map((phraseIndex) =>
        findJaccard(
          chartSlots.get(phraseIndex) ?? new Set(),
          referenceSlots.get(phraseIndex) ?? new Set(),
        ),
      ),
    );
  }

  return {
    noteCount: notes.length,
    notesPerSecond: notes.length / Math.max(1, msToSec(lastMs - firstMs)),
    peakNotes,
    phraseNoteCounts,
    chordCount: [...chordShapes.values()].reduce((sum, count) => sum + count, 0),
    chordShapes,
    handNoteCounts,
    fastSameHandCount: fastSameHandTimesMs.size,
    fastJackCount,
    patternCount: singleRuns.reduce(
      (sum, run) => sum + Math.max(0, run.length - PATTERN_LENGTH + 1),
      0,
    ),
    topPatternCount: Math.max(0, ...patternCounts.values()),
    trillPatternCount,
    staircasePatternCount,
    holdCount: holds.length,
    otherHandDuringHoldCount,
    sameHandDuringHoldCount,
    doubleHoldCount,
    heldMs,
    doubleHeldMs,
    bothHandsHeldMs,
    lineKeep: lineScore === 0 ? null : keptLineScore / lineScore,
    lineRestCount,
    brokenLineRestCount,
    quickJackCount,
    handBias:
      sidedNotes === 0 ? 0 : Math.abs(handNoteCounts.left - handNoteCounts.right) / sidedNotes,
    maxHandNotesPerSecond: maxHandNotes / msToSec(HAND_WINDOW_MS),
    phraseContrast: findMean(contrasts),
    motifRhythmKeep: findMean(motifRhythms),
    motifLaneKeep: motifLanePairs === 0 ? null : motifLaneMatches / motifLanePairs,
    crossCopyShare: findMean(crossCopies),
    unmatchedNoteCount,
    onsetProximity: findMean(proximities),
    weakOnsetShare:
      proximities.length === 0
        ? null
        : proximities.filter((value) => value < WEAK_ONSET_LEVEL).length / proximities.length,
    envelopeMatch,
    residual:
      residualMedianMs === null || residualP10Ms === null || residualP90Ms === null
        ? null
        : {
            medianMs: residualMedianMs,
            p10Ms: residualP10Ms,
            p90Ms: residualP90Ms,
          },
    segments,
    separatedAttackKeep: separatedPairCount === 0 ? null : separatedKeptCount / separatedPairCount,
    restViolationCount,
    holdAgreement: holds.length === 0 ? null : agreedHoldCount / holds.length,
    rhythmGroupCompleteness: notedByBar.size === 0 ? null : completeBarCount / notedByBar.size,
    voiceContinuity: voicePairCount === 0 ? null : sameVoicePairCount / voicePairCount,
    audibilityByTimeMs,
    referenceMatch,
    attackTruthMatch,
    ngramKeep,
    phraseKeep,
    phraseLanes,
    startTimesMs: new Set(notes.map((note) => note.timeMs)),
  };
}
