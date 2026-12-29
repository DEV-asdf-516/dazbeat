import { getDistance } from '../../../src/range.js';
import type { Difficulty } from '../../../src/rhythm/types.js';
import { hasElapsed } from '../../../src/time.js';
import { findAttackToleranceMs, type ChartEvent } from './beatGrid.js';
import { SLOT_DENOMINATORS, type LinePart } from './chartPolicy.js';
import { describePhraseParts, type LineHit, type PhrasePart } from './rhythmLine.js';
import { findBarNoteLimit, isGapAllowed } from './selectionRules.js';
import { type DifficultyPlan, type PlannedNote, type SongRhythm } from './selectionTypes.js';

export type ArrangementMode = 'contrast' | 'restrained' | 'exchange' | 'breath';

const FRACTION: Readonly<Record<ArrangementMode, number>> = {
  contrast: 0.16,
  restrained: 0.08,
  exchange: 0.14,
  breath: 0.12,
};

export interface PhraseEdit {
  readonly revoiced: readonly number[];
  readonly phrase: number;
  readonly focus: LinePart | null;
  readonly shape: PhrasePart['shape'];
  readonly added: readonly number[];
  readonly removed: readonly number[];
}

export function arrangePhrases(
  song: SongRhythm,
  difficulty: Difficulty,
  plan: DifficultyPlan,
  onset: (event: ChartEvent) => number,
  mode: ArrangementMode,
  canRest: (note: PlannedNote) => boolean,
): { readonly plan: DifficultyPlan; readonly edits: readonly PhraseEdit[] } {
  const { timeline, bounds, phrasePlan } = song;
  const limits = song.limits[difficulty];
  const parts = describePhraseParts(song.lines, phrasePlan);
  const kept = new Map(plan.notes.map((note) => [note.event, note]));
  const original = new Set(kept.keys());
  const changedAttacks = new Set<ChartEvent>();
  const protectedBars = new Set<number>();
  for (const phrase of phrasePlan.phrases) {
    if (phrase.source === null) continue;
    for (let bar = phrase.firstBar; bar <= phrase.lastBar; bar++) {
      protectedBars.add(bar);
      protectedBars.add(phrase.source.firstBar + bar - phrase.firstBar);
    }
  }
  const counts = new Map(plan.bars.map((b) => [b.bar, b.noteCount]));
  const edits: PhraseEdit[] = [];
  const canMove = (note: PlannedNote): boolean =>
    !note.isCore &&
    !note.isChord &&
    note.length.kind === 'tap' &&
    note.stage !== 'lead' &&
    !note.attack.isAccent &&
    !protectedBars.has(note.event.bar);
  const weight = (n: PlannedNote): number => onset(n.event) + 0.35 * n.attack.confidence;
  const gap = Math.max(limits.minGapMs + 1, difficulty === 'hard' ? 155 : 125);
  const nearHold = (event: ChartEvent): boolean =>
    plan.notes.some(
      (n) =>
        n.length.kind === 'hold' &&
        event.timeMs >= n.event.timeMs &&
        !hasElapsed(n.length.endTimeMs, event.timeMs, limits.minReleaseGapMs),
    );
  const remove = (n: PlannedNote): void => {
    kept.delete(n.event);
    counts.set(n.event.bar, (counts.get(n.event.bar) ?? 1) - 1);
  };
  const add = (hit: LineHit): void => {
    const { event, attack, stage, part } = hit;
    kept.set(event, {
      event,
      attack,
      stage,
      part,
      length: { kind: 'tap' },
      isCore: false,
      isChord: false,
    });
    counts.set(event.bar, (counts.get(event.bar) ?? 0) + 1);
  };
  const blocked = new Set(
    plan.decisions.flatMap(({ event, decision }) =>
      decision.kind === 'excluded' && (decision.reason === 'position' || decision.isCore)
        ? [event]
        : [],
    ),
  );
  for (const { phrase, focus, shape, responses } of parts) {
    const notes = plan.notes.filter((n) => phrasePlan.phraseOfBar.get(n.event.bar) === phrase);
    const removable = notes
      .filter((n) => canMove(n) && n.part !== phrase.lead)
      .toSorted((a, b) => weight(a) - weight(b));
    const removed: number[] = [];
    const added: number[] = [];
    const budget = Math.floor(notes.length * FRACTION[mode]);
    const revoiced: number[] = [];
    const isBreath = mode === 'breath';
    if ((shape === 'space' || (isBreath && shape === 'answer')) && mode !== 'exchange') {
      for (const n of removable) {
        if (removed.length >= budget) break;
        if ((counts.get(n.event.bar) ?? 0) <= 2) continue;
        const beat = n.event.beatIntervalMs ?? 400;
        if (removed.some((t) => getDistance(t, n.event.timeMs) < beat)) continue;
        const neighbors = notes.filter((x) => kept.has(x.event) && x.event !== n.event);
        if (!neighbors.some((x) => getDistance(x.event.timeMs, n.event.timeMs) < beat)) continue;
        if (
          shape === 'answer' &&
          (n.part === focus ||
            !neighbors.some(
              (x) => x.part === focus && getDistance(x.event.timeMs, n.event.timeMs) <= beat,
            ))
        )
          continue;
        if (isBreath && !canRest(n)) continue;
        remove(n);
        removed.push(n.event.timeMs);
      }
    }
    const priority = (hit: LineHit): number => hit.patternScore + onset(hit.event);
    const candidates = responses
      .filter(
        ({ event, attack }) =>
          !original.has(event) &&
          // Another detector can produce a different event for the same audible strike.
          !plan.notes.some(
            (n) =>
              getDistance(Math.round(n.event.timeMs), Math.round(event.timeMs)) < limits.minGapMs,
          ) &&
          !protectedBars.has(event.bar) &&
          !blocked.has(event) &&
          (event.position.kind === 'ungridded' ||
            event.beatIntervalMs === null ||
            isGapAllowed(
              event.beatIntervalMs / SLOT_DENOMINATORS[event.position.division],
              limits.minGapMs,
              timeline.sigmaMs ?? 0,
            )) &&
          onset(event) >= 0.1 &&
          getDistance(event.timeMs, attack.timeMs) <=
            findAttackToleranceMs(timeline, [attack.source]) &&
          !nearHold(event),
      )
      .toSorted((a, b) => priority(b) - priority(a) || a.event.timeMs - b.event.timeMs);
    if (shape !== 'space' && !isBreath)
      for (const hit of candidates) {
        if (added.length >= budget) break;
        const { event } = hit;
        const beat = event.beatIntervalMs ?? 500;
        if (
          shape === 'answer' &&
          notes.some(
            (n) => n.stage === 'lead' && getDistance(event.timeMs, n.event.timeMs) < beat * 0.45,
          )
        )
          continue;
        const blockers = [...kept.values()].filter(
          (n) => getDistance(n.event.timeMs, event.timeMs) < gap,
        );
        if (blockers.length > 1) continue;
        const exchange = removable.find(
          (n) =>
            kept.has(n.event) &&
            n.event.bar === event.bar &&
            n.part !== focus &&
            (blockers.length === 0 || blockers.includes(n)) &&
            onset(n.event) <= onset(event) &&
            getDistance(n.event.timeMs, event.timeMs) <= beat * 1.5,
        );
        const hasRoom =
          (counts.get(event.bar) ?? 0) <
          findBarNoteLimit(timeline, bounds, limits.maxNotesPerSecond, event.bar);
        const canAppend =
          shape === 'drive' && mode !== 'exchange' && hasRoom && blockers.length === 0;
        if (!canAppend) {
          if (!exchange) continue;
          remove(exchange);
          removed.push(exchange.event.timeMs);
        }
        add(hit);
        added.push(event.timeMs);
      }
    // In a full bar, leave room before a recurring answer without losing the answer itself.
    if (
      shape === 'answer' &&
      mode !== 'exchange' &&
      !isBreath &&
      added.length === 0 &&
      budget > 0
    ) {
      const answers = responses.filter(
        (h) =>
          kept.get(h.event)?.attack === h.attack && (h.attack.isAccent || h.patternShare > 0.5),
      );
      for (const n of removable) {
        if (removed.length >= Math.ceil(budget / 2)) break;
        if (n.part === focus || (counts.get(n.event.bar) ?? 0) <= 3) continue;
        const next = notes[notes.indexOf(n) + 1];
        if (next?.event.bar !== n.event.bar || !answers.some((h) => h.event === next.event))
          continue;
        if (next.event.timeMs - n.event.timeMs > (next.event.beatIntervalMs ?? 500) * 0.6) continue;
        if (onset(n.event) >= onset(next.event)) continue;
        remove(n);
        removed.push(n.event.timeMs);
      }
    }
    if (shape !== 'space' && mode !== 'exchange' && !isBreath) {
      for (const hit of responses) {
        const n = kept.get(hit.event);
        if (!n || !canMove(n) || hit.attack.voice === n.attack.voice || !original.has(hit.event))
          continue;
        if (
          hit.attack.confidence + 0.15 < n.attack.confidence ||
          (!hit.attack.isAccent && hit.patternShare < 0.5)
        )
          continue;
        if (
          getDistance(hit.attack.timeMs, hit.event.timeMs) >
          findAttackToleranceMs(timeline, [hit.attack.source])
        )
          continue;
        kept.set(hit.event, {
          ...n,
          attack: hit.attack,
          stage: hit.stage,
          part: hit.part,
        });
        changedAttacks.add(hit.event);
        revoiced.push(hit.event.timeMs);
      }
    }
    edits.push({
      revoiced,
      phrase: phrase.index,
      focus,
      shape,
      added,
      removed,
    });
  }
  const notes = [...kept.values()].toSorted((a, b) => a.event.timeMs - b.event.timeMs);
  const decisions = plan.decisions.map(
    ({ event, decision }): DifficultyPlan['decisions'][number] => {
      if (original.has(event) && !kept.has(event))
        return {
          event,
          decision: {
            kind: 'excluded',
            reason: 'phraseRest',
            blockedByMs: null,
            isCore: false,
          },
        };
      if (kept.has(event) && (!original.has(event) || changedAttacks.has(event)))
        return {
          event,
          decision: {
            kind: 'selected',
            reason: 'answer',
          },
        };
      return {
        event,
        decision,
      };
    },
  );
  return {
    plan: {
      ...plan,
      notes,
      decisions,
      bars: plan.bars.map((bar) => ({
        ...bar,
        noteCount: counts.get(bar.bar) ?? 0,
      })),
    },
    edits,
  };
}
