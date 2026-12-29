import { z } from 'zod';
import { getDistance } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import {
  countAtOrBefore,
  isEligibleAttack,
  isWithinChartBounds,
  placeOnTimeline,
  type ChartEvent,
  type ChartTimeBounds,
  type ChartTimeline,
  type EventAttack,
} from './beatGrid.js';
import type { PhrasePlan } from './phrasePlan.js';

const expressionSchema = z.object({
  stageExpression: z
    .object({
      texture: z.unknown().optional(),
      startMs: z.number(),
      hopMs: z.number().positive(),
      intensity: z.array(z.number().min(0).max(1)).min(1),
      vocals: z.array(
        z.object({
          atMs: z.number(),
          durationMs: z.number().nonnegative(),
          pitch: z.number().nullable(),
          entry: z.boolean(),
          front: z.boolean().optional(),
          db: z.number(),
          confidence: z.number().min(0).max(1),
        }),
      ),
    })
    .optional(),
});

function timedAttack(e: ChartEvent, timeline: ChartTimeline): ChartEvent {
  const at = Math.round(e.timeMs);
  const limit = JUDGMENT_WINDOWS.perfectMs;
  const attacks = e.attacks.filter((a) => isEligibleAttack(a) && a.audibilityDb >= -32);
  const first = attacks[0];
  if (!first || attacks.some((a) => getDistance(at, a.timeMs) <= limit)) return e;
  const mix = timeline.mixAttackTimesMs;
  const right = countAtOrBefore(mix, at);
  if (at - (mix[right - 1] ?? -Infinity) <= limit || (mix[right] ?? Infinity) - at <= limit)
    return e;
  const measuredTimeMs = first.timeMs;
  const exact = placeOnTimeline(
    {
      ...timeline,
      snapSpreadMs: 0,
    },
    measuredTimeMs,
  );
  return {
    ...e,
    ...exact,
    measuredTimeMs,
  };
}

export function addStageExpression(
  raw: unknown,
  timeline: ChartTimeline,
  phrasePlan: PhrasePlan,
  bounds: ChartTimeBounds,
  offsetMs: number,
): ChartTimeline {
  const { stageExpression: expression } = expressionSchema.parse(raw);
  if (!expression) return timeline;
  const { intensity, hopMs, startMs } = expression;
  const events: ChartEvent[] = [...timeline.events];
  for (const cue of expression.vocals) {
    const at = cue.atMs + offsetMs;
    if (!isWithinChartBounds(bounds, at)) continue;
    const attack: EventAttack = {
      timeMs: at,
      voice: 'vocal',
      ...(cue.front ? { isEntrance: true } : {}),
      source: 'stemOnset',
      corroboratedBy: 'vocalEnergy',
      confidence: cue.confidence,
      audibilityDb: cue.db,
      pitchMidi: cue.pitch,
      sustainMs: cue.durationMs,
      sustainConfidence: cue.pitch === null ? null : cue.confidence,
      isAccent: cue.entry,
    };
    let nearest = -1;
    let distance = JUDGMENT_WINDOWS.perfectMs;
    for (const [i, event] of events.entries()) {
      const delta = getDistance(event.timeMs, at);
      if (delta > distance || !event.attacks.some(isEligibleAttack)) continue;
      if (delta === distance && event.score <= (events[nearest]?.score ?? -Infinity)) continue;
      nearest = i;
      distance = delta;
    }
    const matched = events[nearest];
    if (matched) {
      events[nearest] = {
        ...matched,
        attacks: [...matched.attacks, attack],
        isAccent: matched.isAccent || cue.entry,
      };
      continue;
    }
    if (!cue.entry && (cue.durationMs < 450 || cue.confidence < 0.44)) continue;
    const placed = placeOnTimeline(timeline, at);
    if (!phrasePlan.phraseOfBar.has(placed.bar) || !isWithinChartBounds(bounds, placed.timeMs))
      continue;
    events.push({
      ...placed,
      measuredTimeMs: at,
      layers: { vocal: cue.confidence },
      primaryLayer: 'vocal',
      pitchMidi: cue.pitch,
      sustainMs: cue.durationMs,
      sustainConfidence: attack.sustainConfidence,
      score: cue.confidence,
      attacks: [attack],
      isAccent: cue.entry,
    });
  }
  return {
    ...timeline,
    events: events
      .map((e) => (expression.texture === undefined ? e : timedAttack(e, timeline)))
      .filter(
        (e) =>
          expression.texture === undefined ||
          (isWithinChartBounds(bounds, e.timeMs) && phrasePlan.phraseOfBar.has(e.bar)),
      )
      .toSorted((a, b) => a.timeMs - b.timeMs)
      .map((e) => {
        const index = Math.round((e.timeMs - offsetMs - startMs) / hopMs);
        return {
          ...e,
          intensity: requireDefined(
            intensity[Math.max(0, Math.min(intensity.length - 1, index))],
            'Missing intensity',
          ),
        };
      }),
  };
}
