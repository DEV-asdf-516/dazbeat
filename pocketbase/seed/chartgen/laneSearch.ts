import { hasElapsed } from '../../../src/time.js';
import { requireDefined } from '../../../src/invariant.js';
import { getLanes } from '../../../src/rhythm/lanes.js';
import type { Lane, Note } from '../../../src/rhythm/types.js';
import { isFastSameHandStep } from './chartMetrics.js';
import { DIFFICULTY_POLICY, LANE_SEARCH } from './chartPolicy.js';
import { findHand, type Hand } from './laneAssignment.js';
import { ZERO_COSTS, addCosts, compareCosts, isSameLaneSet } from './laneCosts.js';
import { projectAttack, type LaneStyle } from './laneMotion.js';
import { createLaneScorer } from './laneScoring.js';
import {
  type DroppedNote,
  type LaneBlock,
  type LaneCosts,
  type LaneScope,
  type LaneSearchResult,
  type MotifTransform,
  type PlacementKind,
  type PlacementOption,
  type ReplanCounts,
  type SearchState,
} from './laneSearchTypes.js';
import { isGapAllowed, type DifficultyPlan } from './noteSelection.js';
import { type PhrasePlan } from './phrasePlan.js';
export {
  type DroppedNote,
  type LaneBlock,
  type LaneScope,
  type LaneSearchResult,
  type ReplanCounts,
  type ReplanKind,
} from './laneSearchTypes.js';

const MOTIF_TRANSFORMS: readonly MotifTransform[] = ['same', 'mirror'];

const NO_REPLANS: ReplanCounts = {
  reducedChord: 0,
  shortenedHold: 0,
  tappedHold: 0,
  droppedNote: 0,
};

const ROUNDING_SLACK_MS = 1;

export function searchLanes(
  plan: DifficultyPlan,
  scope: LaneScope,
  phrasePlan: PhrasePlan,
  style: LaneStyle = 'original',
  anchors?: ReadonlyMap<number, readonly Lane[]>,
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
  const { phraseOf, templateOf, transformLanes, scorePlacement } = createLaneScorer(
    notes,
    scope,
    phrasePlan,
    style,
    anchors,
  );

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
          const isHoldKept = hasElapsed(holderTimeMs, releasedEndMs, limits.minHoldMs);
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
