import { DIFFICULTIES, ZODIACS } from '../../../src/data/songs.js';
import type { Zodiac } from '../../../src/data/songs.js';
import type { PlaySubmission } from '../../../src/data/playSubmission.js';
import { getField } from 'pb-query/jsvm';
import type { JsvmContext, NativeRecord } from 'pb-query/jsvm';
import { PLAY_INPUTS, PLAY_RESULTS, PLAY_REVIEWS, SUPERUSERS } from '../../../src/pbSchema.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type {
  Difficulty,
  FinishedGameplayResult,
  JudgmentCounts,
  LaneCount,
} from '../../../src/rhythm/types.js';
import { isFiniteNumber, isRecord } from '../../../src/typeGuards.js';
import { parseDbDate, parseOneOf } from '../jsvm.js';
import type {
  AutoplayCheck,
  AutoplayReason,
  InputSignals,
  InputStats,
} from '../session/service/verify.js';
import type { ReviewDecision, ReviewStatus } from './dto.js';

export interface PlayResultFields {
  readonly user: string;
  readonly session: string;
  readonly song: string;
  readonly chart: string;
  readonly difficulty: Difficulty;
  readonly laneCount: LaneCount;
  readonly chartRevision: string;
  readonly constellation: Zodiac;
  readonly score: number;
  readonly accuracy: number;
  readonly maxCombo: number;
  readonly counts: FinishedGameplayResult['counts'];
  readonly autoplayCheck: AutoplayCheck['kind'];
  readonly autoplayReasons: readonly AutoplayReason[];
  readonly inputStats: InputStats;
  readonly inputSignals: InputSignals;
  readonly reviewStatus: ReviewStatus;
  readonly achievedAtMs: number;
}

export function savePlayResult(tx: JsvmContext, fields: PlayResultFields): string {
  const { achievedAtMs, ...stored } = fields;
  return tx.records.create(
    PLAY_RESULTS,
    {
      ...stored,
      autoplayReasons: [...stored.autoplayReasons],
      achievedAt: new Date(achievedAtMs).toISOString(),
    },
    { returning: 'native' },
  ).id;
}

export function savePlayInput(
  tx: JsvmContext,
  input: {
    readonly playResult: string;
    readonly submission: PlaySubmission;
    readonly songKey: string;
    readonly gameStartMs: number;
    readonly gameEndMs: number;
  },
): void {
  tx.records.create(PLAY_INPUTS, input, { returning: 'none' });
}

function readStoredNumber(stored: Record<string, unknown>, field: string): number {
  const value = stored[field];
  if (!isFiniteNumber(value)) {
    throw new Error(`Invalid stored number: ${field}`);
  }
  return value;
}

function parseCounts(counts: unknown): JudgmentCounts {
  // 이 서버가 저장한 JSON 열이라 형식이 다르면 개발 오류다.
  if (!isRecord(counts)) {
    throw new Error(`Invalid stored counts: ${JSON.stringify(counts)}`);
  }
  return {
    perfect: readStoredNumber(counts, 'perfect'),
    great: readStoredNumber(counts, 'great'),
    good: readStoredNumber(counts, 'good'),
    bad: readStoredNumber(counts, 'bad'),
    miss: readStoredNumber(counts, 'miss'),
  };
}

export function parseReviewerRecord(auth: NativeRecord<typeof SUPERUSERS>): {
  id: string;
  email: string;
} {
  return {
    id: auth.id,
    email: getField(auth, SUPERUSERS.email),
  };
}

export function parsePlayResultRecord(record: NativeRecord<typeof PLAY_RESULTS>) {
  return {
    userId: getField(record, PLAY_RESULTS.user),
    song: {
      id: getField(record, PLAY_RESULTS.song),
      constellation: parseOneOf(
        ZODIACS,
        'Unknown constellation',
        getField(record, PLAY_RESULTS.constellation),
      ),
    },
    chart: {
      id: getField(record, PLAY_RESULTS.chart),
      difficulty: parseOneOf(
        DIFFICULTIES,
        'Unknown difficulty',
        getField(record, PLAY_RESULTS.difficulty),
      ),
      laneCount: parseOneOf(
        LANE_COUNTS,
        'Unknown lane count',
        getField(record, PLAY_RESULTS.laneCount),
      ),
    },
    chartRevision: getField(record, PLAY_RESULTS.chartRevision),
    result: {
      score: getField(record, PLAY_RESULTS.score),
      accuracy: getField(record, PLAY_RESULTS.accuracy),
      maxCombo: getField(record, PLAY_RESULTS.maxCombo),
      counts: parseCounts(getField(record, PLAY_RESULTS.counts)),
    },
    achievedAtMs: parseDbDate(getField(record, PLAY_RESULTS.achievedAt)),
  };
}

export function findPlayResultRecord(
  tx: JsvmContext,
  id: string,
): NativeRecord<typeof PLAY_RESULTS> | undefined {
  return tx.records.findByIds(PLAY_RESULTS, [id])[0];
}

export function savePlayReview(
  tx: JsvmContext,
  review: {
    readonly playResult: string;
    readonly decision: ReviewDecision;
    readonly reviewerId: string;
    readonly reviewerEmail: string;
    readonly note: string;
  },
): void {
  tx.records.create(PLAY_REVIEWS, review, { returning: 'none' });
}
