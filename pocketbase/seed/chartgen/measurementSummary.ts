import {
  METRIC_DECIMALS,
  PERCENT,
  describeComparison,
  type MeasuredRow,
  type SongGroup,
} from './measurementRows.js';

const SUMMARY_KEYS = [
  'notes',
  'nps',
  'peak2s',
  'chords',
  'holds',
  'quickJackPer100',
  'fastSameHandPer100',
  'fastJackPer100',
  'topPatternShare',
  'trillShare',
  'staircaseShare',
  'handBias',
  'maxHandNps',
  'sameHandDuringHold',
  'doubleHold',
  'heldMs',
  'doubleHeldMs',
  'bothHandsHeldMs',
  'lineKeep',
  'brokenLineRestShare',
  'phraseContrast',
  'motifRhythmKeep',
  'motifLaneKeep',
  'crossCopy',
  'onsetProximity',
  'weakOnsetShare',
  'envelopePrecision',
  'envelopeRecall',
  'envelopeF',
  'residualMedianMs',
  'restViolationPer100',
  'separatedAttackKeep',
  'holdAgreement',
  'rhythmGroupCompleteness',
  'voiceContinuity',
  'referenceF1',
  'ngramKeep',
  'phraseKeep',
  'truthF1',
] as const;

type SummaryKey = (typeof SUMMARY_KEYS)[number];

export const EXAMPLE_COUNT = 12;

const SONG_GROUPS: readonly SongGroup[] = ['tuned', 'holdout'];

const WORST_CASES: readonly {
  readonly title: string;
  readonly key: SummaryKey;
  readonly order: 'lowest' | 'highest';
}[] = [
  {
    title: '낮은 onset F',
    key: 'envelopeF',
    order: 'lowest',
  },
  {
    title: '같은 손 빠른 연속 (100노트당)',
    key: 'fastSameHandPer100',
    order: 'highest',
  },
  {
    title: '짧은 연타 (100노트당)',
    key: 'quickJackPer100',
    order: 'highest',
  },
  {
    title: '한 손 최대 NPS',
    key: 'maxHandNps',
    order: 'highest',
  },
];

function summarizeRow({ metrics }: MeasuredRow): Readonly<Record<SummaryKey, number | null>> {
  const per100 = (count: number): number =>
    metrics.noteCount === 0 ? 0 : (PERCENT * count) / metrics.noteCount;
  const shareOfPatterns = (count: number): number | null =>
    metrics.patternCount === 0 ? null : count / metrics.patternCount;
  return {
    notes: metrics.noteCount,
    nps: metrics.notesPerSecond,
    peak2s: metrics.peakNotes,
    chords: metrics.chordCount,
    holds: metrics.holdCount,
    quickJackPer100: per100(metrics.quickJackCount),
    fastSameHandPer100: per100(metrics.fastSameHandCount),
    fastJackPer100: per100(metrics.fastJackCount),
    topPatternShare: shareOfPatterns(metrics.topPatternCount),
    trillShare: shareOfPatterns(metrics.trillPatternCount),
    staircaseShare: shareOfPatterns(metrics.staircasePatternCount),
    handBias: metrics.handBias,
    maxHandNps: metrics.maxHandNotesPerSecond,
    sameHandDuringHold: metrics.sameHandDuringHoldCount,
    doubleHold: metrics.doubleHoldCount,
    heldMs: metrics.heldMs,
    doubleHeldMs: metrics.doubleHeldMs,
    bothHandsHeldMs: metrics.bothHandsHeldMs,
    lineKeep: metrics.lineKeep,
    brokenLineRestShare:
      metrics.lineRestCount === 0 ? null : metrics.brokenLineRestCount / metrics.lineRestCount,
    phraseContrast: metrics.phraseContrast,
    motifRhythmKeep: metrics.motifRhythmKeep,
    motifLaneKeep: metrics.motifLaneKeep,
    crossCopy: metrics.crossCopyShare,
    onsetProximity: metrics.onsetProximity,
    weakOnsetShare: metrics.weakOnsetShare,
    envelopePrecision: metrics.envelopeMatch?.precision ?? null,
    envelopeRecall: metrics.envelopeMatch?.recall ?? null,
    envelopeF: metrics.envelopeMatch?.f ?? null,
    residualMedianMs: metrics.residual?.medianMs ?? null,
    restViolationPer100: per100(metrics.restViolationCount),
    separatedAttackKeep: metrics.separatedAttackKeep,
    holdAgreement: metrics.holdAgreement,
    rhythmGroupCompleteness: metrics.rhythmGroupCompleteness,
    voiceContinuity: metrics.voiceContinuity,
    referenceF1: metrics.referenceMatch?.f ?? null,
    ngramKeep: metrics.ngramKeep,
    phraseKeep: metrics.phraseKeep,
    truthF1: metrics.attackTruthMatch?.f ?? null,
  };
}

export function formatSummary(rows: readonly MeasuredRow[]): string {
  const groups = new Map<string, MeasuredRow[]>();
  for (const row of rows) {
    for (const scope of [`${row.laneCount}K ${row.difficulty}`, 'all']) {
      const key = `${row.variant}|${describeComparison(row.comparison)}|${row.group}|${scope}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
  }
  const summary = [...groups].map(([key, groupRows]) => {
    const [variant, comparison, group, scope] = key.split('|');
    const summaries = groupRows.map((row) => summarizeRow(row));
    const means = Object.fromEntries(
      SUMMARY_KEYS.map((metric) => {
        const values = summaries.flatMap((item) => {
          const value = item[metric];
          return value === null ? [] : [value];
        });
        return [
          metric,
          values.length === 0
            ? null
            : Number(
                (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(
                  METRIC_DECIMALS,
                ),
              ),
        ];
      }),
    );
    return {
      variant,
      comparison,
      group,
      scope,
      charts: groupRows.length,
      songs: new Set(groupRows.map((row) => row.songKey)).size,
      means,
    };
  });
  return `${JSON.stringify(summary, null, 2)}\n`;
}

export function formatWorstCases(rows: readonly MeasuredRow[]): string {
  const sections = SONG_GROUPS.flatMap((group) => {
    const groupRows = rows.filter((row) => row.group === group);
    if (groupRows.length === 0) {
      return [];
    }
    return [
      `## ${group}`,
      '',
      ...WORST_CASES.flatMap(({ title, key, order }) => {
        const ranked = groupRows
          .flatMap((row) => {
            const value = summarizeRow(row)[key];
            return value === null
              ? []
              : [
                  {
                    row,
                    value,
                  },
                ];
          })
          .toSorted((a, b) => (order === 'lowest' ? a.value - b.value : b.value - a.value))
          .slice(0, EXAMPLE_COUNT);
        return [
          `### ${title}`,
          '',
          ...ranked.map(
            ({ row, value }) =>
              `- ${row.title} (${row.songKey}) ${row.variant} ${row.laneCount}K ${row.difficulty}: ${value.toFixed(METRIC_DECIMALS)}`,
          ),
          '',
        ];
      }),
    ];
  });
  return ['# 최악 사례', '', ...sections].join('\n');
}
