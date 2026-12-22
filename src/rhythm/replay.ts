import { GameplaySession } from './GameplaySession.js';
import { JUDGMENT_WINDOWS } from './judgment.js';
import type { Chart, GameplayResult, InputEvent, Lane } from './types.js';
import { requireDefined } from '../invariant.js';

export interface ReplayHit {
  noteTimeMs: number;
  inputTimeMs: number;
}

export interface ReplayedPlay {
  result: GameplayResult;
  hits: readonly ReplayHit[];
  readonly pressCount: number;
  readonly nonPerfectHitCount: number;
  readonly tapHoldsMs: readonly number[];
  readonly holdReleaseOffsetsMs: readonly number[];
}

/** 판정 창은 클라이언트와 같은 값으로 고정한다. */
export function replayGameplay(chart: Chart, inputs: readonly InputEvent[]): ReplayedPlay {
  const session = new GameplaySession(chart, JUDGMENT_WINDOWS);
  const hits: ReplayHit[] = [];
  const tapHoldsMs: number[] = [];
  const holdReleaseOffsetsMs: number[] = [];
  const tapPressTimesMsByLane = new Map<Lane, number[]>();
  let pressCount = 0;
  let nonPerfectHitCount = 0;
  for (const { lane, kind, songTimeMs } of inputs) {
    session.update(songTimeMs);
    if (kind === 'press') {
      pressCount++;
      const [hit] = session.press(lane, songTimeMs);
      if (hit === undefined) {
        continue;
      }
      if (hit.judgment !== 'perfect') {
        nonPerfectHitCount++;
      }
      hits.push({
        noteTimeMs: requireDefined(
          chart.notes[hit.noteIndex],
          'Judged note is not in the chart',
          hit.noteIndex,
        ).timeMs,
        inputTimeMs: songTimeMs,
      });
      if (hit.kind === 'tap') {
        tapPressTimesMsByLane.set(lane, [...(tapPressTimesMsByLane.get(lane) ?? []), songTimeMs]);
      }
      continue;
    }
    const pressTimesMs = tapPressTimesMsByLane.get(lane) ?? [];
    pressTimesMs.forEach((pressTimeMs) => tapHoldsMs.push(songTimeMs - pressTimeMs));
    tapPressTimesMsByLane.delete(lane);
    const [released] = session.release(lane, songTimeMs);
    if (released === undefined) {
      continue;
    }
    const note = requireDefined(
      chart.notes[released.noteIndex],
      'Released note is not in the chart',
      released.noteIndex,
    );
    if (note.type !== 'hold') {
      throw new Error('Release judged a note that is not a hold');
    }
    holdReleaseOffsetsMs.push(songTimeMs - note.endTimeMs);
  }
  // 무한대 시각까지 진행하면 남은 노트가 모두 자동 판정되므로 playing 은 세션의 버그다.
  session.update(Number.POSITIVE_INFINITY);
  const progress = session.getProgress();
  if (progress.outcome === 'playing') {
    throw new Error('Replay left notes unjudged');
  }
  return {
    result: progress,
    hits,
    pressCount,
    nonPerfectHitCount,
    tapHoldsMs,
    holdReleaseOffsetsMs,
  };
}
