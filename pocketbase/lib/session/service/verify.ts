import { InvalidChartError, parseChart } from '../../../../src/data/chartSchema.js';
import {
  InvalidPlaySubmissionError,
  parsePlaySubmission,
} from '../../../../src/data/playSubmission.js';
import type { PlaySubmission } from '../../../../src/data/playSubmission.js';
import { JUDGMENT_WINDOWS } from '../../../../src/rhythm/judgment.js';
import { getDistance, getProgress } from '../../../../src/range.js';
import { getPlayDurationMs } from '../../../../src/rhythm/playTiming.js';
import { hasElapsed } from '../../../../src/time.js';
import { replayGameplay } from '../../../../src/rhythm/replay.js';
import type { ReplayedPlay, ReplayHit } from '../../../../src/rhythm/replay.js';
import type {
  Difficulty,
  FinishedGameplayResult,
  LaneCount,
} from '../../../../src/rhythm/types.js';
import type { PlayRejectionCode, VerificationSong } from '../dto.js';

/** 세션은 플레이 시작 전에 발급되므로 정상 플레이는 플레이 길이 이상 걸린다. 10% 는 발급 지연 허용. */
export const MIN_PLAY_ELAPSED_RATIO = 0.9;

export type PlayVerification =
  | {
      kind: 'verified';
      result: FinishedGameplayResult;
      autoplayCheck: AutoplayCheck;
      submission: PlaySubmission;
      inputSignals: InputSignals;
    }
  | { kind: 'rejected'; code: PlayRejectionCode };

export interface PlayVerificationInput {
  song: VerificationSong;
  difficulty: Difficulty;
  /** 차트 레코드의 레인 수. 스냅샷 JSON 의 값이 아니라 이 값을 기대값으로 파싱해 둘의 불일치를 거부한다. */
  laneCount: LaneCount;
  chart: { revision: string; data: unknown };
  session: { chartRevision: string; issuedAtMs: number; expiresAtMs: number };
  submission: unknown;
  nowMs: number;
}

function rejected(code: PlayRejectionCode): PlayVerification {
  return {
    kind: 'rejected',
    code,
  };
}

export function verifyPlay(input: PlayVerificationInput): PlayVerification {
  const { song, difficulty, laneCount, chart, session, submission, nowMs } = input;
  if (nowMs > session.expiresAtMs) {
    return rejected('session_expired');
  }
  if (chart.revision !== session.chartRevision) {
    return rejected('chart_changed');
  }
  try {
    const parsedChart = parseChart(
      chart.data,
      {
        id: song.key,
        gameStartMs: song.gameStartMs,
        gameEndMs: song.gameEndMs,
      },
      difficulty,
      laneCount,
    );
    const minElapsedMs =
      MIN_PLAY_ELAPSED_RATIO * getPlayDurationMs(song.gameStartMs, song.gameEndMs);
    if (!hasElapsed(session.issuedAtMs, nowMs, minElapsedMs)) {
      return rejected('too_short');
    }
    const parsedSubmission = parsePlaySubmission(submission, song, parsedChart);
    const replayed = replayGameplay(parsedChart, parsedSubmission.events);
    const { result } = replayed;
    if (result.outcome === 'failed') {
      return rejected('not_finished');
    }
    const autoplayCheck = checkAutoplay(replayed.hits);
    return {
      kind: 'verified',
      result,
      autoplayCheck,
      submission: parsedSubmission,
      inputSignals: getInputSignals(replayed, autoplayCheck.stats),
    };
  } catch (error) {
    if (error instanceof InvalidChartError) {
      return rejected('chart_invalid');
    }
    if (error instanceof InvalidPlaySubmissionError) {
      return rejected('invalid_events');
    }
    throw error;
  }
}

export type AutoplayReason = 'low_std_dev' | 'zero_cluster' | 'synced_chords';

export interface InputStats {
  sampleCount: number;
  chordCount: number;
  meanOffsetMs: number | null;
  stdDevMs: number | null;
  nearZeroRatio: number | null;
  syncedChordRatio: number | null;
}

export interface InputSignals {
  pressCount: number;
  unmatchedPressRatio: number | null;
  tapHoldCount: number;
  tapHoldMeanMs: number | null;
  tapHoldStdDevMs: number | null;
  holdReleaseCount: number;
  holdReleaseMeanOffsetMs: number | null;
  holdReleaseStdDevMs: number | null;
  nonPerfectRatio: number | null;
  expectedNonPerfectRatio: number | null;
}

export type AutoplayCheck =
  | { kind: 'unjudged' | 'clear'; stats: InputStats; reasons: readonly [] }
  | {
      kind: 'suspicious';
      stats: InputStats;
      reasons: readonly [AutoplayReason, ...AutoplayReason[]];
    };

const CHORD_MIN_NOTE_COUNT = 2;

// 실제 플레이 데이터 없이 정한 보수적인 처음 값이다. 기록된 inputStats 를 보고 다시 정한다.
const AUTOPLAY_THRESHOLDS = {
  minSampleCount: 50,
  minChordCount: 10,
  nearZeroMs: 1,
  syncedChordSpreadMs: 1,
  maxStdDevMs: 2,
  minNearZeroRatio: 0.5,
  minSyncedChordRatio: 0.95,
};

function getRatio(count: number, total: number): number | null {
  return total === 0 ? null : getProgress(count, 0, total);
}

export function checkAutoplay(hits: readonly ReplayHit[]): AutoplayCheck {
  const sampleCount = hits.length;
  const chords = new Map<
    number,
    { minInputTimeMs: number; maxInputTimeMs: number; count: number }
  >();
  const offsetsMs: number[] = [];
  let nearZeroCount = 0;
  for (const { noteTimeMs, inputTimeMs } of hits) {
    offsetsMs.push(inputTimeMs - noteTimeMs);
    if (getDistance(inputTimeMs, noteTimeMs) <= AUTOPLAY_THRESHOLDS.nearZeroMs) {
      nearZeroCount++;
    }
    const chord = chords.get(noteTimeMs);
    if (chord === undefined) {
      chords.set(noteTimeMs, {
        minInputTimeMs: inputTimeMs,
        maxInputTimeMs: inputTimeMs,
        count: 1,
      });
    } else {
      chord.minInputTimeMs = Math.min(chord.minInputTimeMs, inputTimeMs);
      chord.maxInputTimeMs = Math.max(chord.maxInputTimeMs, inputTimeMs);
      chord.count++;
    }
  }

  let chordCount = 0;
  let syncedChordCount = 0;
  for (const { minInputTimeMs, maxInputTimeMs, count } of chords.values()) {
    if (count < CHORD_MIN_NOTE_COUNT) {
      continue;
    }
    chordCount++;
    if (getDistance(maxInputTimeMs, minInputTimeMs) <= AUTOPLAY_THRESHOLDS.syncedChordSpreadMs) {
      syncedChordCount++;
    }
  }

  const { meanMs: meanOffsetMs, stdDevMs } = summarizeMs(offsetsMs);
  const stats: InputStats = {
    sampleCount,
    chordCount,
    meanOffsetMs,
    stdDevMs,
    nearZeroRatio: getRatio(nearZeroCount, sampleCount),
    syncedChordRatio: getRatio(syncedChordCount, chordCount),
  };

  if (sampleCount < AUTOPLAY_THRESHOLDS.minSampleCount) {
    return {
      kind: 'unjudged',
      stats,
      reasons: [],
    };
  }
  const reasons: AutoplayReason[] = [];
  if (stdDevMs !== null && stdDevMs <= AUTOPLAY_THRESHOLDS.maxStdDevMs) {
    reasons.push('low_std_dev');
  }
  if (nearZeroCount >= sampleCount * AUTOPLAY_THRESHOLDS.minNearZeroRatio) {
    reasons.push('zero_cluster');
  }
  if (
    chordCount >= AUTOPLAY_THRESHOLDS.minChordCount &&
    syncedChordCount >= chordCount * AUTOPLAY_THRESHOLDS.minSyncedChordRatio
  ) {
    reasons.push('synced_chords');
  }
  const [firstReason, ...otherReasons] = reasons;
  return firstReason === undefined
    ? {
        kind: 'clear',
        stats,
        reasons: [],
      }
    : {
        kind: 'suspicious',
        stats,
        reasons: [firstReason, ...otherReasons],
      };
}

function summarizeMs(valuesMs: readonly number[]): {
  count: number;
  meanMs: number | null;
  stdDevMs: number | null;
} {
  const count = valuesMs.length;
  if (count === 0) {
    return {
      count,
      meanMs: null,
      stdDevMs: null,
    };
  }
  const meanMs = valuesMs.reduce((sum, valueMs) => sum + valueMs, 0) / count;
  const varianceMs = valuesMs.reduce((sum, valueMs) => sum + (valueMs - meanMs) ** 2, 0) / count;
  return {
    count,
    meanMs,
    stdDevMs: Math.sqrt(varianceMs),
  };
}

const ERFC_COEFFICIENTS = [
  -1.26551223, 1.00002368, 0.37409196, 0.09678418, -0.18628806, 0.27886807, -1.13520398, 1.48851587,
  -0.82215223, 0.17087277,
];

function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + z / 2);
  const exponent = ERFC_COEFFICIENTS.reduceRight((sum, coefficient) => coefficient + t * sum, 0);
  const tail = t * Math.exp(-z * z + exponent);
  return x >= 0 ? tail : 2 - tail;
}

function getExpectedNonPerfectRatio(stats: InputStats): number | null {
  const { meanOffsetMs, stdDevMs } = stats;
  const { perfectMs } = JUDGMENT_WINDOWS;
  if (meanOffsetMs === null || stdDevMs === null) {
    return null;
  }
  if (stdDevMs === 0) {
    return Math.abs(meanOffsetMs) > perfectMs ? 1 : 0;
  }
  const scaleMs = stdDevMs * Math.SQRT2;
  return (
    (erfc((perfectMs - meanOffsetMs) / scaleMs) + erfc((perfectMs + meanOffsetMs) / scaleMs)) / 2
  );
}

function getInputSignals(replayed: ReplayedPlay, stats: InputStats): InputSignals {
  const { hits, pressCount, nonPerfectHitCount } = replayed;
  const tapHolds = summarizeMs(replayed.tapHoldsMs);
  const holdReleases = summarizeMs(replayed.holdReleaseOffsetsMs);
  return {
    pressCount,
    unmatchedPressRatio: getRatio(pressCount - hits.length, pressCount),
    tapHoldCount: tapHolds.count,
    tapHoldMeanMs: tapHolds.meanMs,
    tapHoldStdDevMs: tapHolds.stdDevMs,
    holdReleaseCount: holdReleases.count,
    holdReleaseMeanOffsetMs: holdReleases.meanMs,
    holdReleaseStdDevMs: holdReleases.stdDevMs,
    nonPerfectRatio: getRatio(nonPerfectHitCount, hits.length),
    expectedNonPerfectRatio: getExpectedNonPerfectRatio(stats),
  };
}
