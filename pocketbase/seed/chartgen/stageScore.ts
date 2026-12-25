import { DIFFICULTIES } from '../../../src/data/songs.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import type { Calibration } from './calibration.js';
import { findChartViolations } from './chartReview.js';
import { measureFullLoad, rateFullLevels } from './fullLevel.js';
import { playHands } from './stageHands.js';
import { playSustains } from './stageHolds.js';
import { selectStageHits } from './stageRhythm.js';
import { analyzeStage, type StageContext, type StageMusic } from './stageSound.js';

export const STAGE_VERSION = 'rhythm-18';

function arrange(
  songId: string,
  music: StageMusic,
  context: StageContext,
  laneCount: LaneCount,
  difficulty: Difficulty,
  calibration: Calibration,
) {
  const limits = calibration.limits[difficulty];
  const hits = selectStageHits(music, laneCount, difficulty, limits);
  const notes = playHands(hits, laneCount, difficulty, limits);
  const chart: Chart = playSustains(
    {
      songId,
      laneCount,
      difficulty,
      offsetMs: 0,
      notes,
    },
    hits,
    context.timeline,
    limits,
    context.gameEndMs,
  );
  const times = new Set(hits.map((s) => s.timeMs));
  const faults = findChartViolations(chart.notes, times, difficulty, laneCount, limits, 0);
  if (faults.length || !chart.notes.length)
    throw new Error(
      'Invalid performance ' +
        JSON.stringify({
          songId,
          laneCount,
          difficulty,
          faults,
        }),
    );
  const phrases = music.scenes.map(({ startMs, endMs, theme, shape, energy, phrase }) => {
    const part = hits.filter((s) => s.phrase === phrase);
    return {
      startMs,
      endMs,
      theme,
      shape,
      energy,
      count: part.length,
      returns: part.filter((s) => s.response > 0 && s.step === 0 && s.groupLength > 1).length,
    };
  });
  return {
    laneCount,
    difficulty,
    chart,
    phrases,
    load: measureFullLoad(chart),
    hits: times.size,
    figures: hits
      .filter((s) => s.step === 0)
      .map((s) => ({
        timeMs: s.timeMs,
        shape: s.shape,
        voice: s.attack.voice,
        groupLength: s.groupLength,
        response: s.response,
      })),
  };
}

export function composeStage(songKey: string, context: StageContext, calibration: Calibration) {
  const music = analyzeStage(context);
  const charts = LANE_COUNTS.flatMap((k) =>
    DIFFICULTIES.map((d) => arrange(songKey, music, context, k, d, calibration)),
  );
  return {
    songKey,
    version: STAGE_VERSION,
    theme: music.theme,
    levels: rateFullLevels(charts),
    charts,
  };
}
