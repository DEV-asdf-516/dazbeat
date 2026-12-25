import { type SegmentMetrics } from './chartMetrics.js';
import { formatCsvLine } from './generateCharts.js';
import {
  METRIC_DECIMALS,
  PERCENT,
  SHARE_DECIMALS,
  describeComparison,
  formatOptional,
  type MeasuredRow,
} from './measurementRows.js';

const METRIC_COLUMNS = [
  'song',
  'variant',
  'comparison',
  'matchedWith',
  'group',
  'laneCount',
  'difficulty',
  'startMs',
  'endMs',
  'notes',
  'nps',
  'peak2s',
  'phraseNotes',
  'chords',
  'chordShapes',
  'leftNotes',
  'rightNotes',
  'centerNotes',
  'fastSameHand',
  'fastJack',
  'patterns',
  'topPattern',
  'trill',
  'staircase',
  'holds',
  'otherHandDuringHold',
  'sameHandDuringHold',
  'doubleHold',
  'heldMs',
  'doubleHeldMs',
  'bothHandsHeldMs',
  'lineKeep',
  'lineRests',
  'brokenLineRests',
  'lowerShared',
  'quickJack',
  'handBias',
  'maxHandNps',
  'phraseContrast',
  'motifRhythmKeep',
  'motifLaneKeep',
  'crossCopy',
  'unmatched',
  'onsetProximity',
  'weakOnsetShare',
  'envelopePrecision',
  'envelopeRecall',
  'envelopeF',
  'residualMedianMs',
  'residualP10Ms',
  'residualP90Ms',
  'restViolations',
  'separatedAttackKeep',
  'holdAgreement',
  'rhythmGroupCompleteness',
  'voiceContinuity',
  'segmentStartsMs',
  'driftMs',
  'beatOffsetMs',
  'beatHitRate',
  'downbeatContrast',
  'referencePrecision',
  'referenceRecall',
  'referenceF1',
  'ngramKeep',
  'phraseKeep',
  'referenceBeatOffsetMs',
  'referenceBeatHitRate',
  'referenceDownbeatContrast',
  'truthPrecision',
  'truthRecall',
  'truthF1',
];

function formatShapes(shapes: ReadonlyMap<string, number>): string {
  return [...shapes]
    .toSorted(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))
    .map(([shape, count]) => `${shape}:${count}`)
    .join(' ');
}

function formatPercent(part: number, whole: number): string {
  return whole === 0 ? '-' : `${Math.round((PERCENT * part) / whole)}%`;
}

function formatRangeMs(valueMs: number): string {
  return Number.isFinite(valueMs) ? String(valueMs) : '';
}

function formatSegments(
  segments: readonly SegmentMetrics[],
  valueOf: (segment: SegmentMetrics) => number | null,
): string {
  return segments
    .map((segment) => {
      const value = valueOf(segment);
      return value === null ? '-' : value.toFixed(METRIC_DECIMALS);
    })
    .join(' ');
}

export function formatMetricsCsv(rows: readonly MeasuredRow[]): string {
  const lines = rows.map(
    ({
      songKey,
      variant,
      comparison,
      group,
      laneCount,
      difficulty,
      range,
      metrics,
      lowerSharedShare,
    }) =>
      formatCsvLine([
        songKey,
        variant,
        comparison.kind,
        comparison.kind === 'matched' ? comparison.against : '',
        group,
        String(laneCount),
        difficulty,
        formatRangeMs(range.startMs),
        formatRangeMs(range.endMs),
        String(metrics.noteCount),
        metrics.notesPerSecond.toFixed(SHARE_DECIMALS),
        String(metrics.peakNotes),
        metrics.phraseNoteCounts.join(' '),
        String(metrics.chordCount),
        formatShapes(metrics.chordShapes),
        String(metrics.handNoteCounts.left),
        String(metrics.handNoteCounts.right),
        String(metrics.handNoteCounts.center),
        String(metrics.fastSameHandCount),
        String(metrics.fastJackCount),
        String(metrics.patternCount),
        String(metrics.topPatternCount),
        String(metrics.trillPatternCount),
        String(metrics.staircasePatternCount),
        String(metrics.holdCount),
        String(metrics.otherHandDuringHoldCount),
        String(metrics.sameHandDuringHoldCount),
        String(metrics.doubleHoldCount),
        metrics.heldMs.toFixed(0),
        metrics.doubleHeldMs.toFixed(0),
        metrics.bothHandsHeldMs.toFixed(0),
        formatOptional(metrics.lineKeep),
        String(metrics.lineRestCount),
        String(metrics.brokenLineRestCount),
        lowerSharedShare === null ? '' : lowerSharedShare.toFixed(SHARE_DECIMALS),
        String(metrics.quickJackCount),
        metrics.handBias.toFixed(METRIC_DECIMALS),
        metrics.maxHandNotesPerSecond.toFixed(SHARE_DECIMALS),
        formatOptional(metrics.phraseContrast),
        formatOptional(metrics.motifRhythmKeep),
        formatOptional(metrics.motifLaneKeep),
        formatOptional(metrics.crossCopyShare),
        String(metrics.unmatchedNoteCount),
        formatOptional(metrics.onsetProximity),
        formatOptional(metrics.weakOnsetShare),
        formatOptional(metrics.envelopeMatch?.precision ?? null),
        formatOptional(metrics.envelopeMatch?.recall ?? null),
        formatOptional(metrics.envelopeMatch?.f ?? null),
        formatOptional(metrics.residual?.medianMs ?? null),
        formatOptional(metrics.residual?.p10Ms ?? null),
        formatOptional(metrics.residual?.p90Ms ?? null),
        String(metrics.restViolationCount),
        formatOptional(metrics.separatedAttackKeep),
        formatOptional(metrics.holdAgreement),
        formatOptional(metrics.rhythmGroupCompleteness),
        formatOptional(metrics.voiceContinuity),
        metrics.segments.map(({ startMs }) => String(startMs)).join(' '),
        formatSegments(metrics.segments, ({ driftMs }) => driftMs),
        formatSegments(metrics.segments, ({ beatOffsetMs }) => beatOffsetMs),
        formatSegments(metrics.segments, ({ beatHitRate }) => beatHitRate),
        formatSegments(metrics.segments, ({ downbeatContrast }) => downbeatContrast),
        formatOptional(metrics.referenceMatch?.precision ?? null),
        formatOptional(metrics.referenceMatch?.recall ?? null),
        formatOptional(metrics.referenceMatch?.f ?? null),
        formatOptional(metrics.ngramKeep),
        formatOptional(metrics.phraseKeep),
        formatSegments(metrics.segments, ({ referenceBeatOffsetMs }) => referenceBeatOffsetMs),
        formatSegments(metrics.segments, ({ referenceBeatHitRate }) => referenceBeatHitRate),
        formatSegments(
          metrics.segments,
          ({ referenceDownbeatContrast }) => referenceDownbeatContrast,
        ),
        formatOptional(metrics.attackTruthMatch?.precision ?? null),
        formatOptional(metrics.attackTruthMatch?.recall ?? null),
        formatOptional(metrics.attackTruthMatch?.f ?? null),
      ]),
  );
  return [formatCsvLine(METRIC_COLUMNS), ...lines].join('');
}

export function formatMetricsTable(rows: readonly MeasuredRow[]): string {
  const header = [
    '곡',
    '후보',
    '비교',
    '키',
    '난이도',
    '노트',
    'NPS',
    '2초 피크',
    '4마디별 노트',
    '동시타(조합)',
    '왼손:오른손',
    '같은 손 빠른 연속',
    '빠른 연타',
    '최다 4노트 모양',
    'ABAB',
    '계단',
    '홀드',
    '홀드 중 반대 손',
    '홀드 중 같은 손',
    '겹홀드',
    '아래 난이도 공유',
    'onset F',
  ];
  const lines = rows.map(
    ({ songKey, variant, comparison, laneCount, difficulty, metrics, lowerSharedShare }) => {
      const { handNoteCounts, patternCount } = metrics;
      return `| ${[
        songKey,
        variant,
        describeComparison(comparison),
        `${laneCount}K`,
        difficulty,
        String(metrics.noteCount),
        metrics.notesPerSecond.toFixed(SHARE_DECIMALS),
        String(metrics.peakNotes),
        metrics.phraseNoteCounts.join(' '),
        `${metrics.chordCount} (${formatShapes(metrics.chordShapes)})`,
        `${handNoteCounts.left}:${handNoteCounts.right}`,
        String(metrics.fastSameHandCount),
        String(metrics.fastJackCount),
        formatPercent(metrics.topPatternCount, patternCount),
        formatPercent(metrics.trillPatternCount, patternCount),
        formatPercent(metrics.staircasePatternCount, patternCount),
        String(metrics.holdCount),
        String(metrics.otherHandDuringHoldCount),
        String(metrics.sameHandDuringHoldCount),
        String(metrics.doubleHoldCount),
        lowerSharedShare === null ? '-' : `${Math.round(PERCENT * lowerSharedShare)}%`,
        metrics.envelopeMatch === null ? '-' : metrics.envelopeMatch.f.toFixed(METRIC_DECIMALS),
      ].join(' | ')} |`;
    },
  );
  return [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => ' --- ').join('|')}|`,
    ...lines,
    '',
  ].join('\n');
}
