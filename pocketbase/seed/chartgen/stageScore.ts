import { compareHands, restFingers } from './stageRecovery.js';
import type { SongCues } from './stageListening.js';
import { arrangeChords, layoutKey, playNotes } from './stageChords.js';
import { requireDefined } from '../../../src/invariant.js';
import { shapeHands, keepsLine } from './stageRoles.js';
import { perform } from './stagePerformance.js';
import { reviseStage } from './stageRevision.js';
import { newLibrary, type Library } from './stagePatterns.js';
import { beforeRest, hearTexture } from './stageTexture.js';
import { DIFFICULTIES } from '../../../src/data/songs.js';
import { LANE_COUNTS } from '../../../src/rhythm/lanes.js';
import type { Chart, Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import type { Calibration } from './calibration.js';
import { findChartViolations } from './chartReview.js';
import { measureFullLoad, rateFullLevels } from './fullLevel.js';
import { resolveLegato } from './stageLegato.js';
import { playPulse } from './stagePulse.js';
import { playHands } from './stageHands.js';
import { playSustains, nextArticulation } from './stageHolds.js';
import { selectStageHits } from './stageRhythm.js';
import { analyzeStage, type StageContext, type StageMusic } from './stageSound.js';
import { hearBand } from './stageBand.js';
import { scoreParts } from './stageParts.js';
import { PERFORMANCE_LIMITS } from './stageWindow.js';
import { materialize, orchestrateKeys } from './stageFingers.js';

export const STAGE_VERSION = 'rhythm-29';

function arrange(
  songId: string,
  music: StageMusic,
  context: StageContext,
  laneCount: LaneCount,
  difficulty: Difficulty,
  calibration: Calibration,
  previous: ReadonlySet<number>,
  band: StageMusic,
  next: ReturnType<typeof nextArticulation>,
  library: Library,
  pool: SongCues,
) {
  const tuned = calibration.limits[difficulty];
  const scale = difficulty === 'easy' ? 1.35 : 0.83;
  const limits =
    context.texture && (difficulty === 'easy' || difficulty === 'normal')
      ? {
          ...tuned,
          minHoldSpanBeats: Math.min(scale, tuned.minHoldSpanBeats),
        }
      : tuned;
  const hits = selectStageHits(music, laneCount, difficulty, limits, previous);
  const thumbs = new Map<number, number>();
  const notes = playHands(hits, laneCount, difficulty, limits, next, thumbs);
  const sketch: Chart = playSustains(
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
    next,
  );
  const upper = difficulty === 'hard' || difficulty === 'expert' ? difficulty : null;
  const planned = upper ? scoreParts(sketch, hits, band, limits, upper) : [];
  const performance = upper ? orchestrateKeys(planned, laneCount, upper) : [];
  const fingering: Chart = upper
    ? {
        ...sketch,
        notes: materialize(performance),
      }
    : sketch;
  const held = upper ? resolveLegato(fingering, performance, context, limits, next) : fingering;
  const pulse = upper ? playPulse(held, performance, upper) : undefined;
  const draft = pulse?.chart ?? held;
  const assigned = new Map(
    performance.map((row, i) => [row.stroke.timeMs, pulse?.grips[i]?.left ?? row.grip.left]),
  );
  if (!upper) thumbs.forEach((hand, t) => assigned.set(t, Number(hand === 0)));
  const swing = new Set(
    performance.filter((r) => r.motion.motion === 'swing').map((r) => r.stroke.timeMs),
  );
  const scored = reviseStage(draft, band, library, assigned, swing, limits, context.timeline);
  const sketchParts = perform(
    {
      ...scored,
      limits,
    },
    band,
    context.timeline,
    context.gameEndMs,
    library,
    pool,
  );
  const timeline = context.timeline;
  const release = beforeRest(context.texture, context.audioToVideoOffsetMs);
  const guide = shapeHands(sketchParts, limits, context.timeline, library, pulse?.lines, release);
  const skeleton = new Set(hits.map((h) => h.timeMs));
  const times = new Set(scored.rows.filter((r) => skeleton.has(r.timeMs)).map((r) => r.timeMs));
  const { source, plan } = guide;
  const lines = pulse?.lines.filter((line) => keepsLine(guide.rows, line)) ?? [];
  const phraseCount = guide.rows.length;
  const fast = guide.rows.filter(
    (r, i) => (guide.rows[i + 1]?.timeMs ?? Infinity) - r.timeMs < 190,
  ).length;
  const holds = guide.chart.notes.filter((n) => n.type === 'hold').length;
  const singleRuns = guide.rows.filter(
    (_, i) => i >= 5 && guide.rows.slice(i - 5, i + 1).every((row) => row.width === 1),
  ).length;
  const densePriority = (fast + 0.6 * holds) / Math.max(1, phraseCount) + fast * 0.001;
  const basePriority = difficulty === 'easy' ? 0 : densePriority;
  const priority =
    difficulty === 'normal' && laneCount === 4
      ? singleRuns / Math.max(1, phraseCount - 5) + Math.min(230, phraseCount) * 0.00048
      : basePriority;
  const backing = new Map(
    performance.map(
      ({ stroke, motion }) =>
        [
          stroke.timeMs,
          {
            motion: motion.motion,
            base: stroke.notes.length - Number(stroke.isAnswer),
            beat: stroke.beat,
            run: stroke.run,
            layers: source.has(stroke.timeMs) ? [] : stroke.layers.map((a) => a.voice),
            isAnswer: stroke.isAnswer,
            emphasis: stroke.emphasis,
          },
        ] as const,
    ),
  );
  const allowed = new Set([...scored.rows.map((r) => r.timeMs), ...source.keys()]);
  const scenes = music.scenes.map(({ startMs, endMs, theme, shape, energy, phrase }) => ({
    startMs,
    endMs,
    theme,
    shape,
    energy,
    returns: hits.filter(
      (s) => s.phrase === phrase && s.response > 0 && s.step === 0 && s.groupLength > 1,
    ).length,
  }));
  const figures = hits
    .filter((s) => s.step === 0)
    .map((s) => ({
      timeMs: s.timeMs,
      shape: s.shape,
      voice: s.attack.voice,
      focus: s.touch?.part,
      line: s.touch?.shape,
      isDirected: s.touch?.isDirected,
      groupLength: s.groupLength,
      response: s.response,
    }));
  const play = (book: Library) => {
    const projection = arrangeChords(
      guide.rows,
      guide.chart,
      source,
      lines,
      limits,
      timeline,
      book,
      release,
    );
    const costs = [...guide.costs, ...projection.costs];
    const { rows, centerLeft } = projection;
    const finish = (index: number, check?: ReturnType<typeof compareHands>) => {
      let moved = 0;
      if (check) {
        const used = requireDefined(
          book.trills.get(layoutKey(guide.chart)),
          'Missing performance phrases',
        );
        check(index, rows, (valid) => {
          moved = restFingers(
            rows,
            projection.chart,
            guide.rows,
            source,
            limits,
            timeline,
            lines,
            swing,
            valid,
            used,
          );
        });
      }
      const chart = moved
        ? {
            ...projection.chart,
            notes: playNotes(rows),
          }
        : projection.chart;
      const beforeRecovery = moved
        ? projection.chart.notes.filter((note, i) => note.lane !== chart.notes[i]?.lane)
        : [];
      if (beforeRecovery.length !== moved || beforeRecovery.some((n) => n.type !== 'tap'))
        throw new Error('Unexpected hand change');
      let cursor = 0;
      for (const r of rows) {
        if (!r.width || r.grip.lanes.length !== r.width)
          throw new Error('Missing keys in an attack');
        for (const lane of r.grip.lanes) {
          const written = chart.notes[cursor++];
          if (written?.timeMs !== r.timeMs || written.lane !== lane)
            throw new Error('Attack differs from game output');
        }
      }
      if (cursor !== chart.notes.length) throw new Error('Unplanned key in game output');
      const drafted = guide.rows.filter((r) => r.width === 2).map((r) => r.timeMs);
      const choices = new Set(drafted);
      const pairs = rows.filter((r) => r.width === 2);
      if (pairs.some((r) => !choices.has(r.timeMs)))
        throw new Error('Unplanned simultaneous attack');
      const strong = (strikes: readonly { timeMs: number; width: number }[]) =>
        strikes.filter((r) => r.width >= 3).map((r) => r.timeMs);
      const originalPeaks = strong(guide.rows);
      const peaks = strong(rows);
      if (peaks.length !== originalPeaks.length || peaks.some((t, i) => t !== originalPeaks[i]))
        throw new Error('Unexpected ensemble change');
      const completed = new Map(rows.map((r) => [r.timeMs, r]));
      const actual = upper
        ? {
            ...limits,
            minGapMs: PERFORMANCE_LIMITS[upper].minimumMs,
          }
        : limits;
      const faults = findChartViolations(
        chart.notes,
        allowed,
        difficulty,
        laneCount,
        actual,
        0,
        'performance',
      );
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
      const phrases = scenes.map(({ startMs, endMs, theme, shape, energy, returns }) => ({
        startMs,
        endMs,
        theme,
        shape,
        energy,
        count: rows.filter((r) => r.timeMs >= startMs && r.timeMs < endMs).length,
        returns,
      }));
      return {
        laneCount,
        difficulty,
        chart,
        phrases,
        costs,
        accentReview: {
          guideHeads: guide.rows.length,
          drafted,
          retained: pairs.length,
          peaks: peaks.length,
          reassignedTaps: moved,
          beforeRecovery,
        },
        phrasing: plan.filter(
          (p) =>
            p.onsets.every((t) => completed.has(t)) &&
            ((p.role !== 'alternating voices' && p.role !== 'exchange') ||
              p.onsets.every(
                (t, i) =>
                  completed.get(t)?.grip.mask === completed.get(p.onsets[i % 2] ?? -1)?.grip.mask,
              )),
        ),
        centerLeft,
        load: measureFullLoad(chart),
        ...(upper
          ? {
              lines,
              arrangement: rows.map(({ timeMs, sound, width, grip }) => {
                const stroke = backing.get(timeMs);
                const cue = source.get(timeMs);
                return {
                  timeMs,
                  role: stroke?.motion ?? 'answer',
                  focus: sound.touch?.part,
                  source: sound.touch?.layer,
                  line: sound.touch?.shape,
                  isDirected: sound.touch?.isDirected,
                  width,
                  base: stroke?.base ?? 0,
                  left: grip.left,
                  beat: stroke?.beat ?? cue?.beat,
                  accent: sound.event.isAccent,
                  pulse: stroke?.run ?? 0,
                  instruments: Array.from(cue?.voices ?? stroke?.layers ?? []),
                  harmony: !!sound.hasHarmony,
                  tones: sound.tones ?? 0,
                  answer: stroke?.isAnswer ?? true,
                  weight: Math.round((stroke?.emphasis ?? sound.power) * 100) / 100,
                };
              }),
            }
          : {}),
        hits: rows.length,
        figures: figures.filter((s) => completed.has(s.timeMs)),
      };
    };
    return {
      costs,
      rows,
      finish,
    };
  };
  return {
    times,
    priority,
    play,
  };
}

export function planStage(
  songKey: string,
  context: StageContext,
  calibration: Calibration,
  library: Library = newLibrary(),
) {
  const original = analyzeStage(context);
  const music = hearTexture(original, context.texture, context.audioToVideoOffsetMs);
  const band = hearTexture(
    hearBand(original, context),
    context.texture,
    context.audioToVideoOffsetMs,
  );
  const next = nextArticulation(context.timeline);
  const pool: SongCues = new Map();
  const charts = LANE_COUNTS.flatMap((k) => {
    let previous = new Set<number>();
    return DIFFICULTIES.map((d) => {
      const track = arrange(
        songKey,
        music,
        context,
        k,
        d,
        calibration,
        previous,
        band,
        next,
        library,
        pool,
      );
      previous = track.times;
      return track;
    });
  });
  return {
    songKey,
    theme: music.theme,
    band,
    timeline: context.timeline,
    charts,
  };
}

type Score = ReturnType<typeof planStage>;
type Part = Score['charts'][number];

export function performStages(plans: readonly Score[], book?: Library) {
  type Draft = ReturnType<Part['play']>;
  const results = new Map<Part, ReturnType<Draft['finish']>>();
  for (const i of plans[0]?.charts.keys() ?? []) {
    const parts = plans.map((plan) => requireDefined(plan.charts[i], 'Missing mode'));
    let order = parts.toSorted((a, b) => b.priority - a.priority);
    const attempted = new Map<Part, Draft>();
    const priority = new Set<Part>();
    for (;;) {
      const library = book ?? newLibrary();
      const blocked = [];
      for (const part of order) {
        const performance = part.play(library);
        attempted.set(part, performance);
        if (performance.costs.length) blocked.push(part);
      }
      if (book || blocked.every((part) => priority.has(part))) break;
      blocked.forEach((part) => priority.add(part));
      const revised = [...priority, ...order.filter((part) => !priority.has(part))];
      if (revised.every((part, index) => part === order[index])) break;
      order = revised;
    }
    const drafts = parts.map((part) =>
      requireDefined(attempted.get(part), 'Missing voice arrangement'),
    );
    const canAdjust = !book && parts.length > 1 && drafts.every((d) => !d.costs.length);
    const compare = canAdjust ? compareHands(drafts.map((d) => d.rows)) : undefined;
    parts.forEach((part, j) =>
      results.set(part, requireDefined(drafts[j], 'Missing hand arrangement').finish(j, compare)),
    );
  }
  return plans.map((plan) => {
    const charts = plan.charts.map((part) =>
      requireDefined(results.get(part), 'Missing playable chart'),
    );
    return {
      songKey: plan.songKey,
      version: STAGE_VERSION,
      theme: plan.theme,
      levels: rateFullLevels(charts, 'performance'),
      charts,
    };
  });
}

export function composeStage(
  songKey: string,
  context: StageContext,
  calibration: Calibration,
  library: Library = newLibrary(),
) {
  return requireDefined(
    performStages([planStage(songKey, context, calibration, library)], library)[0],
    'Missing performance',
  );
}
