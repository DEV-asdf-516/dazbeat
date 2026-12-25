import { msToSec } from '../../../src/time.js';
import { type PhraseLanes } from './chartMetrics.js';
import { formatCsvLine } from './generateCharts.js';
import { METRIC_DECIMALS, type MeasuredRow } from './measurementRows.js';
import { EXAMPLE_COUNT } from './measurementSummary.js';

const CHANGE_COLUMNS = [
  'song',
  'variant',
  'base',
  'laneCount',
  'difficulty',
  'sharedStartShare',
  'phrases',
  'rhythmChangedPhrases',
  'sameRhythmLaneChangedPhrases',
  'sameRhythmLessStrainPhrases',
  'sameRhythmMoreStrainPhrases',
];

interface ChangeExample {
  readonly songKey: string;
  readonly score: number;
  readonly text: string;
}

const EXAMPLE_LANES = 24;

export function formatChanges(
  rows: readonly MeasuredRow[],
  baseVariant: string,
): { readonly csv: string; readonly examples: string } {
  const baseRows = new Map(
    rows
      .filter((row) => row.variant === baseVariant)
      .map((row) => [`${row.songKey}|${row.laneCount}|${row.difficulty}`, row]),
  );
  const lines: string[] = [];
  const rhythmExamples: ChangeExample[] = [];
  const handExamples: ChangeExample[] = [];
  const describeLanes = (phraseLanes: PhraseLanes): string =>
    phraseLanes.laneSequence.slice(0, EXAMPLE_LANES).join(' ');
  for (const row of rows) {
    const base = baseRows.get(`${row.songKey}|${row.laneCount}|${row.difficulty}`);
    if (row.variant === baseVariant || base === undefined) {
      continue;
    }
    const union = new Set([...row.metrics.startTimesMs, ...base.metrics.startTimesMs]);
    const shared = [...row.metrics.startTimesMs].filter((timeMs) =>
      base.metrics.startTimesMs.has(timeMs),
    ).length;
    let rhythmChanged = 0;
    let laneChanged = 0;
    let lessStrain = 0;
    let moreStrain = 0;
    for (const [index, current] of row.metrics.phraseLanes.entries()) {
      const before = base.metrics.phraseLanes[index];
      const phrase = row.phrases[index];
      if (before === undefined || phrase === undefined || current.slots.size === 0) {
        continue;
      }
      const isSameRhythm =
        current.slots.size === before.slots.size &&
        [...current.slots].every((slot) => before.slots.has(slot));
      const where = `${row.title} (${row.songKey}) ${row.laneCount}K ${row.difficulty}, 구절 ${phrase.index} 마디 ${phrase.firstBar}~${phrase.lastBar} (${msToSec(phrase.startMs).toFixed(1)}초~, 주 소리 ${phrase.lead})`;
      if (!isSameRhythm) {
        rhythmChanged += 1;
        const kept = [...current.slots].filter((slot) => before.slots.has(slot)).length;
        rhythmExamples.push({
          songKey: row.songKey,
          score: current.slots.size + before.slots.size - 2 * kept,
          text: `- ${where}: 타격 자리 ${before.slots.size} → ${current.slots.size}, 공통 ${kept}\n  - 전: ${describeLanes(before)}\n  - 후: ${describeLanes(current)}`,
        });
        continue;
      }
      const isLaneChanged = [...current.lanesBySlot].some(
        ([slot, lanes]) => before.lanesBySlot.get(slot) !== lanes,
      );
      if (!isLaneChanged) {
        continue;
      }
      laneChanged += 1;
      lessStrain += current.strain < before.strain ? 1 : 0;
      moreStrain += current.strain > before.strain ? 1 : 0;
      if (current.strain < before.strain) {
        handExamples.push({
          songKey: row.songKey,
          score: before.strain - current.strain,
          text: `- ${where}: 같은 리듬, 빠른 같은 손 연속과 짧은 연타 ${before.strain} → ${current.strain}\n  - 전: ${describeLanes(before)}\n  - 후: ${describeLanes(current)}`,
        });
      }
    }
    lines.push(
      formatCsvLine([
        row.songKey,
        row.variant,
        baseVariant,
        String(row.laneCount),
        row.difficulty,
        (union.size === 0 ? 1 : shared / union.size).toFixed(METRIC_DECIMALS),
        String(row.metrics.phraseLanes.length),
        String(rhythmChanged),
        String(laneChanged),
        String(lessStrain),
        String(moreStrain),
      ]),
    );
  }
  const pick = (examples: readonly ChangeExample[]): string[] => {
    const seenSongs = new Set<string>();
    return examples
      .toSorted((a, b) => b.score - a.score || a.text.localeCompare(b.text))
      .filter(({ songKey }) => {
        if (seenSongs.has(songKey)) {
          return false;
        }
        seenSongs.add(songKey);
        return true;
      })
      .slice(0, EXAMPLE_COUNT)
      .map(({ text }) => text);
  };
  return {
    csv: [formatCsvLine(CHANGE_COLUMNS), ...lines].join(''),
    examples: [
      `# ${baseVariant} 대비 사례`,
      '',
      '레인은 시각 순서, 동시타는 `+` 로 잇는다. 레인 번호는 0부터다.',
      '',
      '## 리듬이 달라진 구절',
      '',
      ...pick(rhythmExamples),
      '',
      '## 같은 리듬에서 손 부담이 줄어든 구절',
      '',
      ...pick(handExamples),
      '',
    ].join('\n'),
  };
}
