import { parseChart } from '../../../src/data/chartSchema.js';
import { DIFFICULTIES, type ChartLevel } from '../../../src/data/songs.js';
import { requireDefined } from '../../../src/invariant.js';
import type { Chart, Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import type { SeedLevels, SeedSong } from '../seedManifest.js';
import { buildChartTimeline, type ChartTimeBounds, type ChartTimeline } from './beatGrid.js';
import type { ChartFeatures } from './chartFeatures.js';
import { rateSongLevels } from './chartLevel.js';
import { reviewChart, type ChartWarning } from './chartReview.js';
import { LANE_SEARCH_SCOPE } from './chartPolicy.js';
import { assignLanes } from './laneAssignment.js';
import { searchLanes } from './laneSearch.js';
import {
  findLeadGroups,
  planDifficulties,
  type BarLead,
  type DifficultyPlan,
} from './noteSelection.js';

export interface GeneratedChart {
  readonly laneCount: LaneCount;
  readonly difficulty: Difficulty;
  readonly fileUrl: URL;
  readonly chart: Chart;
  readonly level: ChartLevel;
  readonly warnings: readonly ChartWarning[];
  readonly holdCount: number;
  readonly chordCount: number;
}

export interface SongCharts {
  readonly song: SeedSong;
  readonly timeline: ChartTimeline;
  readonly leadGroups: ReadonlyMap<number, BarLead>;
  readonly plans: Readonly<Record<Difficulty, DifficultyPlan>>;
  readonly charts: readonly GeneratedChart[];
  readonly levels: SeedLevels;
}

export function findChartTimeBounds(song: SeedSong): ChartTimeBounds {
  const offsetsMs = song.charts.map((chart) => chart.data.offsetMs);
  return {
    gameStartMs: song.gameStartMs,
    gameEndMs: song.gameEndMs,
    minOffsetMs: Math.min(...offsetsMs),
    maxOffsetMs: Math.max(...offsetsMs),
  };
}

export function buildSongCharts(song: SeedSong, features: ChartFeatures): SongCharts {
  const bounds = findChartTimeBounds(song);
  const timeline = buildChartTimeline(features, bounds);
  const leadGroups = findLeadGroups(timeline);
  const plans = planDifficulties(timeline, bounds, leadGroups);
  const noteCounts = new Map<string, number>();
  const reviewedCharts = song.charts.map(({ laneCount, difficulty, fileUrl, data }) => {
    const { offsetMs } = data;
    const videoNotes = LANE_SEARCH_SCOPE[laneCount].includes(difficulty)
      ? searchLanes(plans[difficulty], difficulty, laneCount, offsetMs)
      : assignLanes(plans[difficulty], difficulty, laneCount, offsetMs);
    const notes = videoNotes
      .map((note) =>
        note.type === 'hold'
          ? {
              ...note,
              timeMs: Math.round(note.timeMs + offsetMs),
              endTimeMs: Math.round(note.endTimeMs + offsetMs),
            }
          : {
              ...note,
              timeMs: Math.round(note.timeMs + offsetMs),
            },
      )
      .toSorted((a, b) => a.timeMs - b.timeMs || a.lane - b.lane);
    const chart = parseChart(
      {
        songId: song.key,
        difficulty,
        laneCount,
        offsetMs,
        notes,
      },
      {
        id: song.key,
        gameStartMs: song.gameStartMs,
        gameEndMs: song.gameEndMs,
      },
      difficulty,
      laneCount,
    );
    const lowerDifficulty = DIFFICULTIES[DIFFICULTIES.indexOf(difficulty) - 1];
    const warnings = reviewChart({
      notes: videoNotes,
      plan: plans[difficulty],
      timeline,
      difficulty,
      laneCount,
      lowerNoteCount:
        lowerDifficulty === undefined
          ? null
          : (noteCounts.get(`${laneCount}:${lowerDifficulty}`) ?? null),
    });
    noteCounts.set(`${laneCount}:${difficulty}`, chart.notes.length);
    const notesPerTime = new Map<number, number>();
    let holdCount = 0;
    for (const note of chart.notes) {
      notesPerTime.set(note.timeMs, (notesPerTime.get(note.timeMs) ?? 0) + 1);
      if (note.type === 'hold') {
        holdCount += 1;
      }
    }
    return {
      laneCount,
      difficulty,
      fileUrl,
      chart,
      warnings,
      holdCount,
      chordCount: [...notesPerTime.values()].filter((count) => count > 1).length,
    };
  });
  const levels = rateSongLevels(reviewedCharts);
  return {
    song,
    timeline,
    leadGroups,
    plans,
    charts: reviewedCharts.map((generated): GeneratedChart => ({
      ...generated,
      level: requireDefined(
        levels[`${generated.laneCount}`]?.[generated.difficulty],
        'Missing generated level',
        `${generated.laneCount} ${generated.difficulty}`,
      ),
    })),
    levels,
  };
}
