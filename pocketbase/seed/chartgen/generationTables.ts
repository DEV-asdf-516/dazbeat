import { isFiniteNumber } from '../../../src/typeGuards.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import type { Chart } from '../../../src/rhythm/types.js';
import { findPositionKey, type ChartEvent } from './beatGrid.js';
import { SOUND_LAYERS, type SoundLayer } from './chartFeatures.js';
import type { LinePart, PositionKey } from './chartPolicy.js';
import type { DifficultyPlan, EventDecision } from './noteSelection.js';
import { type SongCharts } from './songCharts.js';

const DECISION_COLUMNS = [
  'videoMs',
  'bar',
  'beat',
  'position',
  'sound',
  'decision',
  'reason',
  'snapDeltaMs',
  'rawMs',
  'snap',
  'score',
];

export const NPS_DECIMALS = 2;

const MS_DECIMALS = 1;

const EVENT_SCORE_DECIMALS = 3;

const POSITION_LABELS: Readonly<Record<PositionKey, string>> = {
  downbeat: '마디첫박',
  beat: '박',
  half: '1/2박',
  quarter: '1/4박',
  third: '1/3박',
  sixth: '1/6박',
  eighth: '1/8박',
  offGrid: '격자이탈',
  ungridded: '미확정',
};

const LAYER_LABELS: Readonly<Record<SoundLayer, string>> = {
  kick: '킥(추정)',
  snare: '스네어(추정)',
  hat: '하이햇(추정)',
  tom: '탐',
  cymbal: '심벌',
  bass: '베이스(추정)',
  vocal: '보컬(추정)',
  melody: '멜로디(추정)',
  mix: '믹스 공격점',
};

const PART_LABELS: Readonly<Record<LinePart, string>> = {
  vocal: '보컬(추정)',
  melody: '멜로디(추정)',
  drums: '드럼(추정)',
  bass: '베이스(추정)',
};

const DECISION_LABELS: Readonly<Record<EventDecision['kind'], string>> = {
  selected: '선택',
  excluded: '제외',
};

const PHRASE_COLUMNS = [
  'phrase',
  'bar',
  'videoMs',
  'novelty',
  'motif',
  'sourceBar',
  'sourceSimilarity',
  'lead',
  'energy',
  'barLead',
  ...DIFFICULTIES.flatMap((difficulty) => [`${difficulty}Notes`, `${difficulty}Core`]),
];

const SCORE_DECIMALS = 2;

const SELECTED_REASONS = {
  core: '구절 핵심 리듬',
  lead: '주선율',
  answer: '주선율 쉼에 답하는 소리',
  detail: '세부 리듬',
};

const EXCLUDED_REASONS = {
  uncorroborated: '근거 부족, 믹스나 자기 소리의 공격점으로 확인되지 않음',
  stage: '이 난이도에서 연주하지 않는 역할',
  position: '이 난이도에 너무 잘게 쪼갠 위치',
  unmatched: '모델이 치지 않은 타격',
  phraseRest: '구절의 여백 또는 응답을 위해 비운 타격',
  density: '마디 밀도 상한',
};

function formatCsvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function formatCsvLine(values: readonly string[]): string {
  return `${values.map((value) => formatCsvField(value)).join(',')}\n`;
}

function formatPosition({ position }: ChartEvent): string {
  return POSITION_LABELS[findPositionKey(position)];
}

function formatBeat({ position }: ChartEvent): string {
  switch (position.kind) {
    case 'grid':
      return position.numerator === 0
        ? String(position.beatInBar)
        : `${position.beatInBar}+${position.numerator}/${position.denominator}`;
    case 'offGrid':
      return `${position.beatInBar}+이탈`;
    case 'ungridded':
      return '-';
  }
}

function formatReason(event: ChartEvent, decision: EventDecision): string {
  if (decision.kind === 'selected') {
    return `${LAYER_LABELS[event.primaryLayer]} ${formatPosition(event)}, ${SELECTED_REASONS[decision.reason]}`;
  }
  const reason =
    decision.reason === 'gap'
      ? `더 뚜렷한 ${requireDefined(decision.blockedByMs ?? undefined, 'Gap without a blocker').toFixed(MS_DECIMALS)} 타격과 간격이 좁음`
      : EXCLUDED_REASONS[decision.reason];
  return decision.isCore ? `핵심 타격 제외: ${reason}` : reason;
}

export function formatPhraseTable({ timeline, phrasePlan, plans }: SongCharts): string {
  const rows = phrasePlan.phrases.flatMap((phrase) =>
    Array.from({ length: phrase.lastBar - phrase.firstBar + 1 }, (_, barOffset) => {
      const bar = phrase.firstBar + barOffset;
      const barLead = phrasePlan.leadOfBar.get(bar) ?? null;
      return formatCsvLine([
        String(phrase.index),
        String(bar),
        (timeline.barStartTimesMs[bar - 1] ?? phrase.startMs).toFixed(MS_DECIMALS),
        phrase.novelty.toFixed(SCORE_DECIMALS),
        String(phrase.motif),
        phrase.source === null ? '' : String(phrase.source.firstBar),
        phrase.source === null ? '' : phrase.source.similarity.toFixed(SCORE_DECIMALS),
        phrase.lead === null ? '' : PART_LABELS[phrase.lead],
        phrase.energy.toFixed(SCORE_DECIMALS),
        barLead === null ? '' : PART_LABELS[barLead],
        ...DIFFICULTIES.flatMap((difficulty) => {
          const summary = requireDefined(
            plans[difficulty].bars.find((item) => item.bar === bar),
            'Missing bar summary',
            bar,
          );
          return [String(summary.noteCount), String(summary.coreCount)];
        }),
      ]);
    }),
  );
  return [formatCsvLine(PHRASE_COLUMNS), ...rows].join('');
}

export function formatDecisionTable(plan: DifficultyPlan): string {
  const rows = plan.decisions.map(({ event, decision }) =>
    formatCsvLine([
      event.timeMs.toFixed(MS_DECIMALS),
      String(event.bar),
      formatBeat(event),
      formatPosition(event),
      SOUND_LAYERS.filter((layer) => event.layers[layer] !== undefined)
        .toSorted((a, b) => (event.layers[b] ?? 0) - (event.layers[a] ?? 0))
        .map((layer) => LAYER_LABELS[layer])
        .join('+'),
      DECISION_LABELS[decision.kind],
      formatReason(event, decision),
      (event.timeMs - event.measuredTimeMs).toFixed(MS_DECIMALS),
      event.measuredTimeMs.toFixed(MS_DECIMALS),
      event.snap.kind === 'snapped' ? event.snap.division : `raw:${event.snap.reason}`,
      event.score.toFixed(EVENT_SCORE_DECIMALS),
    ]),
  );
  return [formatCsvLine(DECISION_COLUMNS), ...rows].join('');
}

export function formatChartFile(chart: Chart): string {
  const noteLines = chart.notes.map((note) => {
    const fields =
      note.type === 'hold'
        ? [
            ['type', note.type],
            ['timeMs', note.timeMs],
            ['endTimeMs', note.endTimeMs],
            ['lane', note.lane],
          ]
        : [
            ['type', note.type],
            ['timeMs', note.timeMs],
            ['lane', note.lane],
          ];
    return `    { ${fields.map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(', ')} }`;
  });
  return [
    '{',
    `  "songId": ${JSON.stringify(chart.songId)},`,
    `  "difficulty": ${JSON.stringify(chart.difficulty)},`,
    `  "laneCount": ${JSON.stringify(chart.laneCount)},`,
    `  "offsetMs": ${JSON.stringify(chart.offsetMs)},`,
    '  "notes": [',
    noteLines.join(',\n'),
    '  ]',
    '}',
    '',
  ].join('\n');
}

export function roundReportValue(key: string, value: unknown): unknown {
  if (!isFiniteNumber(value)) {
    return value;
  }
  if (key === 'nps') {
    return Number(value.toFixed(NPS_DECIMALS));
  }
  return key.endsWith('Ms') ? Number(value.toFixed(MS_DECIMALS)) : value;
}
