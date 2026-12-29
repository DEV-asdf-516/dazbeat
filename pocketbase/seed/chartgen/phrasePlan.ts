import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getProgress, isInRange } from '../../../src/range.js';
import {
  isEligibleAttack,
  isWithinChartBounds,
  placeOnTimeline,
  type ChartEvent,
  type ChartTimeBounds,
  type ChartTimeline,
} from './beatGrid.js';
import { SOUND_LAYERS } from './chartFeatures.js';
import {
  LAYER_GROUPS,
  LINE_PARTS,
  PART_OF_LAYER,
  PHRASE_MOTIF,
  PHRASE_SEGMENTATION,
  VOCAL_LEAD,
  type LinePart,
} from './chartPolicy.js';

export interface PhraseSource {
  readonly firstBar: number;
  readonly similarity: number;
}

export interface Phrase {
  readonly index: number;
  readonly firstBar: number;
  readonly lastBar: number;
  readonly startMs: number;
  readonly novelty: number;
  readonly motif: number;
  readonly source: PhraseSource | null;
  readonly lead: LinePart | null;
  readonly energy: number;
}

export interface PhrasePlan {
  readonly phrases: readonly Phrase[];
  readonly phraseOfBar: ReadonlyMap<number, Phrase>;
  readonly leadOfBar: ReadonlyMap<number, LinePart | null>;
}

type SparseVector = Map<string, number>;

interface BarProfile {
  readonly rhythm: SparseVector;
  readonly chroma: SparseVector;
  readonly energy: SparseVector;
}

const PITCH_CLASSES = 12;
const DECIBELS_PER_AMPLITUDE_DECADE = 20;
const MIDDLE_RANK = 0.5;

export function describeSlot(event: ChartEvent, firstBar: number): string | undefined {
  const { position } = event;
  const barOffset = event.bar - firstBar;
  switch (position.kind) {
    case 'grid':
    case 'offGrid':
      return `${barOffset}:${position.beatInBar}+${position.numerator}/${position.denominator}`;
    case 'ungridded':
      return undefined;
  }
}

function findLinearAudibility(audibilityDb: number): number {
  return 10 ** (audibilityDb / DECIBELS_PER_AMPLITUDE_DECADE);
}

function findPercentileRank(values: readonly number[], value: number): number {
  if (values.length <= 1) {
    return MIDDLE_RANK;
  }
  const below = values.filter((item) => item < value).length;
  const equal = values.filter((item) => item === value).length;
  return getProgress(below + (equal - 1) / 2, 0, values.length - 1);
}

export function findPhrase(plan: PhrasePlan, bar: number): Phrase {
  return requireDefined(plan.phraseOfBar.get(bar), 'No phrase for bar', bar);
}

function addTo(vector: SparseVector, key: string, value: number): void {
  vector.set(key, (vector.get(key) ?? 0) + value);
}

function findCosine(a: SparseVector, b: SparseVector): number {
  if (a.size === 0 || b.size === 0) {
    return a.size === b.size ? 1 : 0;
  }
  const dot = [...a].reduce((sum, [key, value]) => sum + value * (b.get(key) ?? 0), 0);
  const normOf = (vector: SparseVector): number =>
    Math.sqrt([...vector.values()].reduce((sum, value) => sum + value ** 2, 0));
  return dot / (normOf(a) * normOf(b));
}

function compareProfiles(a: BarProfile, b: BarProfile): number {
  const similarities = [findCosine(a.rhythm, b.rhythm), findCosine(a.energy, b.energy)];
  if (a.chroma.size > 0 && b.chroma.size > 0) {
    similarities.push(findCosine(a.chroma, b.chroma));
  }
  return similarities.reduce((sum, value) => sum + value, 0) / similarities.length;
}

function mergeProfiles(profiles: readonly BarProfile[]): BarProfile {
  const merged: BarProfile = {
    rhythm: new Map(),
    chroma: new Map(),
    energy: new Map(),
  };
  for (const profile of profiles) {
    profile.rhythm.forEach((value, key) => addTo(merged.rhythm, key, value));
    profile.chroma.forEach((value, key) => addTo(merged.chroma, key, value));
    profile.energy.forEach((value, key) => addTo(merged.energy, key, value));
  }
  return merged;
}

function findQuantile(values: readonly number[], quantile: number): number {
  const sorted = values.toSorted((a, b) => a - b);
  return requireDefined(
    sorted[Math.floor(quantile * (sorted.length - 1))],
    'Cannot take a quantile of no values',
  );
}

export function planPhrases(timeline: ChartTimeline, bounds: ChartTimeBounds): PhrasePlan {
  const { events } = timeline;
  const mixAttacks = timeline.mixAttackTimesMs
    .filter((timeMs) => isWithinChartBounds(bounds, timeMs))
    .map((timeMs) => ({
      timeMs,
      bar: placeOnTimeline(timeline, timeMs).bar,
    }));
  if (events.length === 0) {
    if (mixAttacks.length === 0) {
      return {
        phrases: [],
        phraseOfBar: new Map(),
        leadOfBar: new Map(),
      };
    }
    const mixFirstBar = Math.min(...mixAttacks.map(({ bar }) => bar));
    const mixLastBar = Math.max(...mixAttacks.map(({ bar }) => bar));
    const mixBars = Array.from(
      { length: mixLastBar - mixFirstBar + 1 },
      (_, barOffset) => mixFirstBar + barOffset,
    );
    const mixPhrase: Phrase = {
      index: 0,
      firstBar: mixFirstBar,
      lastBar: mixLastBar,
      startMs:
        timeline.barStartTimesMs[mixFirstBar - 1] ??
        Math.min(...mixAttacks.map(({ timeMs }) => timeMs)),
      novelty: 0,
      motif: 0,
      source: null,
      lead: null,
      energy: MIDDLE_RANK,
    };
    return {
      phrases: [mixPhrase],
      phraseOfBar: new Map(mixBars.map((bar) => [bar, mixPhrase])),
      leadOfBar: new Map(mixBars.map((bar) => [bar, null])),
    };
  }
  const firstBar = Math.min(...events.map((event) => event.bar));
  const lastBar = Math.max(...events.map((event) => event.bar));
  const bars = Array.from(
    { length: lastBar - firstBar + 1 },
    (_, barOffset) => firstBar + barOffset,
  );
  const eventsByBar = new Map<number, ChartEvent[]>();
  events.forEach((event) =>
    eventsByBar.set(event.bar, [...(eventsByBar.get(event.bar) ?? []), event]),
  );
  const profiles = new Map<number, BarProfile>();
  for (const bar of bars) {
    const profile: BarProfile = {
      rhythm: new Map(),
      chroma: new Map(),
      energy: new Map(),
    };
    for (const event of eventsByBar.get(bar) ?? []) {
      const slot = describeSlot(event, event.bar);
      for (const layer of SOUND_LAYERS) {
        const strength = event.layers[layer];
        if (strength === undefined) {
          continue;
        }
        addTo(profile.energy, layer, strength);
        if (slot !== undefined) {
          addTo(profile.rhythm, `${LAYER_GROUPS[layer]}|${slot}`, strength);
        }
      }
      if (event.pitchMidi !== null) {
        addTo(
          profile.chroma,
          String(Math.round(event.pitchMidi) % PITCH_CLASSES),
          Math.max(event.layers.vocal ?? 0, event.layers.melody ?? 0),
        );
      }
    }
    profiles.set(bar, profile);
  }
  const profileOf = (bar: number): BarProfile =>
    requireDefined(profiles.get(bar), 'Missing bar profile', bar);
  const windowOf = (from: number, to: number): BarProfile =>
    mergeProfiles(bars.filter((bar) => isInRange(bar, from, to)).map((bar) => profileOf(bar)));

  const windowBars = PHRASE_SEGMENTATION.noveltyWindowBars;
  const noveltyOf = new Map<number, number>(
    bars
      .slice(1)
      .map((bar) => [
        bar,
        1 -
          compareProfiles(windowOf(bar - windowBars, bar - 1), windowOf(bar, bar + windowBars - 1)),
      ]),
  );
  const { minBars, maxBars } = PHRASE_SEGMENTATION;
  const isAllowedStart = (bar: number, starts: readonly number[]): boolean =>
    bar - firstBar >= minBars &&
    lastBar + 1 - bar >= minBars &&
    starts.every((start) => getDistance(start, bar) >= minBars);
  const threshold =
    noveltyOf.size === 0
      ? Number.POSITIVE_INFINITY
      : findQuantile([...noveltyOf.values()], PHRASE_SEGMENTATION.boundaryQuantile);
  const byNovelty = [...noveltyOf].toSorted(([a, aNovelty], [b, bNovelty]) =>
    bNovelty === aNovelty ? a - b : bNovelty - aNovelty,
  );
  const starts: number[] = [];
  for (const [bar, novelty] of byNovelty) {
    if (novelty >= threshold && isAllowedStart(bar, starts)) {
      starts.push(bar);
    }
  }
  const ranges: { first: number; last: number }[] = [];
  const pending = [...starts, firstBar]
    .toSorted((a, b) => a - b)
    .map((start, index, sortedStarts) => ({
      first: start,
      last: (sortedStarts[index + 1] ?? lastBar + 1) - 1,
    }));
  while (pending.length > 0) {
    const range = requireDefined(pending.shift(), 'Missing phrase range');
    if (range.last - range.first + 1 <= maxBars) {
      ranges.push(range);
      continue;
    }
    const split = bars
      .filter((bar) => bar - range.first >= minBars && range.last + 1 - bar >= minBars)
      .toSorted((a, b) => (noveltyOf.get(b) ?? 0) - (noveltyOf.get(a) ?? 0) || a - b)[0];
    const splitBar = split ?? range.first + maxBars;
    pending.unshift(
      {
        first: range.first,
        last: splitBar - 1,
      },
      {
        first: splitBar,
        last: range.last,
      },
    );
  }

  const partSumsByBar = new Map<number, Map<LinePart, number>>();
  const vocalHitsByBar = new Map<number, number>();
  for (const event of events) {
    const sums = partSumsByBar.get(event.bar) ?? new Map<LinePart, number>();
    for (const attack of event.attacks) {
      const part = PART_OF_LAYER[attack.voice];
      if (part !== null && isEligibleAttack(attack)) {
        sums.set(
          part,
          (sums.get(part) ?? 0) + attack.confidence * findLinearAudibility(attack.audibilityDb),
        );
      }
    }
    partSumsByBar.set(event.bar, sums);
    if (event.attacks.some((attack) => attack.voice === 'vocal' && isEligibleAttack(attack))) {
      vocalHitsByBar.set(event.bar, (vocalHitsByBar.get(event.bar) ?? 0) + 1);
    }
  }
  const findLargest = (
    scoreOf: (part: LinePart) => number,
    parts: readonly LinePart[],
  ): LinePart | undefined =>
    parts.reduce<LinePart | undefined>(
      (best, part) => (best === undefined || scoreOf(part) > scoreOf(best) ? part : best),
      undefined,
    );
  const barLeads = new Map(
    bars.map((bar) => {
      const sums = partSumsByBar.get(bar);
      return [
        bar,
        findLargest(
          (part) => sums?.get(part) ?? 0,
          LINE_PARTS.filter((part) => sums?.has(part) === true),
        ),
      ];
    }),
  );
  const coveredFirstBar = Math.min(firstBar, ...mixAttacks.map(({ bar }) => bar));
  const coveredLastBar = Math.max(lastBar, ...mixAttacks.map(({ bar }) => bar));
  const coveredRanges = [
    ...(coveredFirstBar < firstBar
      ? [
          {
            first: coveredFirstBar,
            last: firstBar - 1,
          },
        ]
      : []),
    ...ranges,
    ...(coveredLastBar > lastBar
      ? [
          {
            first: lastBar + 1,
            last: coveredLastBar,
          },
        ]
      : []),
  ];
  const energyOf = (range: { readonly first: number; readonly last: number }): number => {
    const levels = events
      .filter((event) => isInRange(event.bar, range.first, range.last))
      .flatMap((event) =>
        event.attacks
          .filter(isEligibleAttack)
          .map((attack) => findLinearAudibility(attack.audibilityDb)),
      );
    return levels.length === 0 ? 0 : levels.reduce((sum, level) => sum + level, 0) / levels.length;
  };
  const energies = ranges.map(energyOf);

  const phrases: Phrase[] = [];
  const phraseOfBar = new Map<number, Phrase>();
  const leadOfBar = new Map<number, LinePart | null>();
  let nextMotif = 0;
  for (const [index, range] of coveredRanges.entries()) {
    const length = range.last - range.first + 1;
    let source: PhraseSource | null = null;
    const hasEvents = bars.some(
      (bar) => isInRange(bar, range.first, range.last) && eventsByBar.has(bar),
    );
    for (let start = firstBar; hasEvents && start + length - 1 < range.first; start += 1) {
      let total = 0;
      for (let barOffset = 0; barOffset < length; barOffset += 1) {
        total += compareProfiles(profileOf(range.first + barOffset), profileOf(start + barOffset));
      }
      const similarity = total / length;
      if (
        similarity >= PHRASE_MOTIF.minSimilarity &&
        (source === null || similarity >= source.similarity)
      ) {
        source = {
          firstBar: start,
          similarity,
        };
      }
    }
    const phraseSums = new Map<LinePart, number>();
    const barLeadCounts = new Map<LinePart, number>();
    for (let bar = range.first; bar <= range.last; bar += 1) {
      partSumsByBar
        .get(bar)
        ?.forEach((sum, part) => phraseSums.set(part, (phraseSums.get(part) ?? 0) + sum));
      const barLead = barLeads.get(bar);
      if (barLead !== undefined) {
        barLeadCounts.set(barLead, (barLeadCounts.get(barLead) ?? 0) + 1);
      }
    }
    const presentParts = LINE_PARTS.filter((part) => phraseSums.has(part));
    const sungBarCount = bars.filter(
      (bar) =>
        isInRange(bar, range.first, range.last) &&
        (vocalHitsByBar.get(bar) ?? 0) >= VOCAL_LEAD.minHitsPerBar,
    ).length;
    const sourcePhrase =
      source === null
        ? null
        : requireDefined(
            phraseOfBar.get(source.firstBar),
            'No earlier phrase for bar',
            source.firstBar,
          );
    const ownLead =
      sungBarCount / length >= VOCAL_LEAD.minBarShare
        ? 'vocal'
        : (findLargest(
            (part) => barLeadCounts.get(part) ?? 0,
            presentParts.filter((part) => barLeadCounts.has(part)),
          ) ?? null);
    const lead = presentParts.find((part) => part === sourcePhrase?.lead) ?? ownLead;
    const motif = sourcePhrase === null ? nextMotif : sourcePhrase.motif;
    nextMotif += source === null ? 1 : 0;
    const phrase: Phrase = {
      index,
      firstBar: range.first,
      lastBar: range.last,
      startMs:
        timeline.barStartTimesMs[range.first - 1] ??
        Math.min(
          ...events.filter((event) => event.bar === range.first).map((event) => event.timeMs),
          ...(hasEvents
            ? []
            : mixAttacks
                .filter(({ bar }) => isInRange(bar, range.first, range.last))
                .map(({ timeMs }) => timeMs)),
        ),
      novelty: noveltyOf.get(range.first) ?? 0,
      motif,
      source,
      lead,
      energy: findPercentileRank(energies, energyOf(range)),
    };
    phrases.push(phrase);
    for (let bar = range.first; bar <= range.last; bar += 1) {
      phraseOfBar.set(bar, phrase);
      const sourceLead =
        source === null ? undefined : leadOfBar.get(source.firstBar + bar - range.first);
      leadOfBar.set(
        bar,
        [sourceLead, lead].find(
          (part) =>
            part !== undefined && part !== null && partSumsByBar.get(bar)?.has(part) === true,
        ) ??
          barLeads.get(bar) ??
          null,
      );
    }
  }
  return {
    phrases,
    phraseOfBar,
    leadOfBar,
  };
}

export function findJaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const union = new Set([...a, ...b]);
  return union.size === 0 ? 1 : [...a].filter((item) => b.has(item)).length / union.size;
}
