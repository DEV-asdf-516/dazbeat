import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { Difficulty } from '../../../src/rhythm/types.js';
import {
  countAtOrBefore,
  findAttackToleranceMs,
  findPositionKey,
  isEligibleAttack,
  isWithinChartBounds,
  placeOnTimeline,
  type ChartEvent,
} from './beatGrid.js';
import type { EventSource, SoundLayer } from './chartFeatures.js';
import { DIFFICULTY_POLICY, LAYER_WEIGHTS, POSITION_WEIGHTS } from './chartPolicy.js';
import { planDifficulty } from './difficultyPlan.js';
import { type LineHit } from './rhythmLine.js';
import { EQUAL_TIME_TOLERANCE_MS } from './selectionRules.js';
import {
  type DifficultyPlan,
  type ModelAlignment,
  type RhythmSource,
  type SongPlans,
  type SongRhythm,
} from './selectionTypes.js';
export { arrangePhrases, type ArrangementMode, type PhraseEdit } from './phraseArrangement.js';
export { isGapAllowed } from './selectionRules.js';
export {
  type BarSummary,
  type DifficultyPlan,
  type EventDecision,
  type ExclusionReason,
  type ModelAlignment,
  type NoteLength,
  type PhraseRhythm,
  type PlannedNote,
  type RhythmSource,
  type SelectionReason,
  type SongPlans,
  type SongRhythm,
} from './selectionTypes.js';

const RECOVERED_VOICE: SoundLayer = 'mix';

const RECOVERED_CONFIDENCE = 1;

export function planDifficulties(song: SongRhythm, source: RhythmSource): SongPlans {
  const { timeline, bounds, phrasePlan, lines, limits } = song;
  const modelCharts = source.kind === 'dsp' ? [] : source.modelCharts;
  const toleranceMs = (source: EventSource): number =>
    findAttackToleranceMs(timeline, [source, 'modelRecovered']);
  const attacks = timeline.events
    .flatMap((event) =>
      event.attacks.filter(isEligibleAttack).map((attack) => ({
        attack,
        event,
      })),
    )
    .toSorted((a, b) => a.attack.timeMs - b.attack.timeMs);
  const attackTimesMs = attacks.map(({ attack }) => attack.timeMs);
  const recoveredByMixAttack = new Map<number, ChartEvent>();
  const recoverEvent = (mixAttackIndex: number): ChartEvent => {
    const known = recoveredByMixAttack.get(mixAttackIndex);
    if (known !== undefined) {
      return known;
    }
    const measuredTimeMs = requireDefined(
      timeline.mixAttackTimesMs[mixAttackIndex],
      'Missing mix attack',
      mixAttackIndex,
    );
    const { timeMs, bar, position, beatIntervalMs, snap } = placeOnTimeline(
      timeline,
      measuredTimeMs,
    );
    const event: ChartEvent = {
      timeMs,
      measuredTimeMs,
      bar,
      position,
      beatIntervalMs,
      layers: { [RECOVERED_VOICE]: RECOVERED_CONFIDENCE },
      primaryLayer: RECOVERED_VOICE,
      pitchMidi: null,
      sustainMs: 0,
      sustainConfidence: null,
      score:
        RECOVERED_CONFIDENCE *
        LAYER_WEIGHTS[RECOVERED_VOICE] *
        POSITION_WEIGHTS[findPositionKey(position)],
      attacks: [
        {
          voice: RECOVERED_VOICE,
          source: 'modelRecovered',
          corroboratedBy: 'mixAttack',
          timeMs: measuredTimeMs,
          confidence: RECOVERED_CONFIDENCE,
          audibilityDb: 0,
          isAccent: false,
          pitchMidi: null,
          sustainMs: 0,
          sustainConfidence: null,
        },
      ],
      snap,
      isAccent: false,
    };
    recoveredByMixAttack.set(mixAttackIndex, event);
    return event;
  };
  const alignModelHits = (difficulty: Difficulty): ModelAlignment | null => {
    const hitsMs = modelCharts
      .filter((chart) => chart.difficulty === difficulty)
      .flatMap((chart) => [
        ...new Set(chart.notes.map((note) => note.timeMs + chart.audioToVideoOffsetMs)),
      ]);
    if (hitsMs.length === 0) {
      return null;
    }
    const maxToleranceMs = Math.max(
      ...attacks.map(({ attack }) => toleranceMs(attack.source)),
      toleranceMs('modelRecovered'),
    );
    const matches = new Set<ChartEvent>();
    const recovered = new Set<ChartEvent>();
    const unsupportedMs: number[] = [];
    for (const hitMs of hitsMs) {
      const nearby = attacks.slice(
        countAtOrBefore(attackTimesMs, hitMs - maxToleranceMs - EQUAL_TIME_TOLERANCE_MS),
        countAtOrBefore(attackTimesMs, hitMs + maxToleranceMs),
      );
      const matched = nearby.filter(
        ({ attack }) => getDistance(attack.timeMs, hitMs) <= toleranceMs(attack.source),
      );
      if (matched.length > 0) {
        matched.forEach(({ event }) => matches.add(event));
        continue;
      }
      const after = countAtOrBefore(timeline.mixAttackTimesMs, hitMs);
      const nearest = [after - 1, after]
        .flatMap((index) => {
          const mixAttackMs = timeline.mixAttackTimesMs[index];
          return mixAttackMs === undefined
            ? []
            : [
                {
                  index,
                  distanceMs: getDistance(mixAttackMs, hitMs),
                },
              ];
        })
        .toSorted((a, b) => a.distanceMs - b.distanceMs)[0];
      if (nearest === undefined || nearest.distanceMs > toleranceMs('modelRecovered')) {
        unsupportedMs.push(hitMs);
        continue;
      }
      const event = recoverEvent(nearest.index);
      if (!isWithinChartBounds(bounds, event.timeMs) || !phrasePlan.phraseOfBar.has(event.bar)) {
        unsupportedMs.push(hitMs);
        continue;
      }
      matches.add(event);
      recovered.add(event);
    }
    return {
      hitCount: hitsMs.length,
      matches,
      recovered: [...recovered],
      unsupportedMs,
    };
  };
  const plan = (difficulty: Difficulty, lowerPlan: DifficultyPlan | null): DifficultyPlan => {
    const alignment = alignModelHits(difficulty);
    const coreOf = (plan: DifficultyPlan | null): ChartEvent[] =>
      (plan?.notes ?? []).filter((note) => note.isCore).map((note) => note.event);
    const fixed = new Set(
      source.kind === 'dsp' ? coreOf(lowerPlan) : coreOf(source.dspPlans[difficulty]),
    );
    const recovered = (alignment?.recovered ?? []).map((event): LineHit => {
      const attack = requireDefined(event.attacks[0], 'Recovered event without attack');
      return {
        kind: 'hit',
        event,
        phrase: requireDefined(
          phrasePlan.phraseOfBar.get(event.bar),
          'No phrase for bar',
          event.bar,
        ),
        stage: 'detail',
        part: null,
        attack,
        score: event.score,
        patternScore: event.score,
        patternShare: 0,
        isOpening: false,
      };
    });
    return planDifficulty(
      {
        ...song,
        timeline: {
          ...timeline,
          events: [...timeline.events, ...recovered.map(({ event }) => event)].toSorted(
            (a, b) => a.timeMs - b.timeMs || a.measuredTimeMs - b.measuredTimeMs,
          ),
        },
        lines: new Map([...lines, ...recovered.map((hit) => [hit.event, hit] as const)]),
      },
      DIFFICULTY_POLICY[difficulty],
      limits[difficulty],
      fixed,
      source.kind,
      alignment,
    );
  };
  const easy = plan('easy', null);
  const normal = plan('normal', easy);
  const hard = plan('hard', normal);
  const expert = plan('expert', hard);
  return {
    easy,
    normal,
    hard,
    expert,
  };
}
