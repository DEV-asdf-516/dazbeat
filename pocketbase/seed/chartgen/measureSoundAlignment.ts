import { getDistance, isInRange } from '../../../src/range.js';
import {
  countAtOrBefore,
  findAttackToleranceMs,
  findPositionKey,
  isEligibleAttack,
  type ChartEvent,
  type EventAttack,
} from './beatGrid.js';
import { SOUND_LAYERS, type SoundLayer } from './chartFeatures.js';
import { LINE_OPENING_REST, PART_OF_LAYER, PATTERN_LEVEL_ORDER } from './chartPolicy.js';
import {
  findMean,
  findQuantile,
  findWindow,
  isInVideoRange,
  type ChartMetrics,
  type MetricInput,
} from './metricContext.js';
import { RESIDUAL_QUANTILES, WEAK_ONSET_LEVEL, matchOnsets, measureOnset } from './metricOnsets.js';
import { scaleByBeat } from './rhythmLine.js';

export interface SoundAlignmentEvidence {
  readonly envelopePeaks: readonly { readonly timeMs: number; readonly value: number }[];
  readonly envelopePeakTimesMs: readonly number[];
  readonly residualByTimeMs: ReadonlyMap<number, number>;
}

export function measureSoundAlignment(
  input: MetricInput,
): Pick<
  ChartMetrics,
  | 'lineKeep'
  | 'lineRestCount'
  | 'brokenLineRestCount'
  | 'onsetProximity'
  | 'weakOnsetShare'
  | 'envelopeMatch'
  | 'residual'
  | 'separatedAttackKeep'
  | 'restViolationCount'
  | 'holdAgreement'
  | 'rhythmGroupCompleteness'
  | 'voiceContinuity'
  | 'audibilityByTimeMs'
  | 'attackTruthMatch'
> &
  SoundAlignmentEvidence {
  const { notes, range, context, offsetMs, lanesByTime } = input;
  const { envelope, timeline, phrasePlan } = context;
  const holds = notes.filter((note) => note.type === 'hold');
  const noteTimesMs = [...lanesByTime.keys()];
  const proximities =
    envelope === null
      ? []
      : noteTimesMs.map((timeMs) => measureOnset(timeMs, envelope, context.audioToVideoOffsetMs));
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

  return {
    lineKeep: lineScore === 0 ? null : keptLineScore / lineScore,
    lineRestCount,
    brokenLineRestCount,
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
    separatedAttackKeep: separatedPairCount === 0 ? null : separatedKeptCount / separatedPairCount,
    restViolationCount,
    holdAgreement: holds.length === 0 ? null : agreedHoldCount / holds.length,
    rhythmGroupCompleteness: notedByBar.size === 0 ? null : completeBarCount / notedByBar.size,
    voiceContinuity: voicePairCount === 0 ? null : sameVoicePairCount / voicePairCount,
    audibilityByTimeMs,
    attackTruthMatch,
    envelopePeaks,
    envelopePeakTimesMs,
    residualByTimeMs,
  };
}
