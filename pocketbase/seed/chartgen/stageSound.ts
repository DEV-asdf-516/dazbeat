import type { Texture, Touch } from './stageTexture.js';
import { requireDefined } from '../../../src/invariant.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import { isInRange, getProgress } from '../../../src/range.js';
import {
  countAtOrBefore,
  isEligibleAttack,
  type ChartEvent,
  type EventAttack,
} from './beatGrid.js';
import { measureOnset, type MeasureContext } from './chartMetrics.js';
import { describeSlot, findPhrase, type Phrase } from './phrasePlan.js';
import type { InstrumentPart, Voicing } from './stageBand.js';
import type { StageShape, StageTheme } from './stageTypes.js';

export type StageContext = Pick<
  MeasureContext,
  'timeline' | 'phrasePlan' | 'gameStartMs' | 'gameEndMs' | 'audioToVideoOffsetMs' | 'envelope'
> & {
  readonly texture?: Texture;
  readonly parts?: readonly InstrumentPart[];
  readonly voicings?: readonly Voicing[];
};

export interface Sound {
  readonly touch?: Touch;
  readonly hasHarmony?: boolean;
  readonly tones?: 2 | 3;
  readonly event: ChartEvent;
  readonly timeMs: number;
  readonly attacks: readonly EventAttack[];
  readonly power: number;
  readonly alignment: number;
  readonly hook: string;
  readonly recurrence: number;
}

export interface Scene {
  readonly phrase: Phrase;
  readonly startMs: number;
  readonly endMs: number;
  readonly theme: StageTheme;
  readonly shape: StageShape;
  readonly energy: number;
  readonly sounds: readonly Sound[];
}
export interface StageMusic {
  readonly scenes: readonly Scene[];
  readonly theme: StageTheme;
  readonly density: number;
}

export function isMelodic(a: EventAttack): boolean {
  return a.voice === 'vocal' || a.voice === 'melody';
}
export function isPitchedAttack(a: EventAttack): boolean {
  return (
    (a.source === 'basicPitch' || a.corroboratedBy === 'vocalEnergy') &&
    isEligibleAttack(a) &&
    a.audibilityDb >= -24
  );
}
export function isLow(a: EventAttack): boolean {
  return a.voice === 'bass' || a.voice === 'kick';
}
export function onBeat(e: ChartEvent): boolean {
  return (
    e.position.kind === 'grid' &&
    (e.position.division === 'downbeat' || e.position.division === 'beat')
  );
}
function isTriplet(e: ChartEvent): boolean {
  return (
    e.position.kind === 'grid' &&
    (e.position.division === 'third' || e.position.division === 'sixth')
  );
}

// Relative instrument prevalence matters more than absolute detector counts.
// A lead vocal and a drum kit can be present throughout the same song.
function identity(sounds: readonly Sound[]) {
  const share = (test: (x: Sound) => boolean): number =>
    sounds.filter(test).length / Math.max(1, sounds.length);
  const voice = (part: EventAttack['voice']): number =>
    share((x) => x.attacks.some((a) => a.voice === part));
  const pitched = share((x) => x.attacks.some((a) => a.pitchMidi !== null && isMelodic(a)));
  const sustained = share((x) =>
    x.attacks.some((a) => a.sustainMs >= (x.event.beatIntervalMs ?? Infinity) && isMelodic(a)),
  );
  const drums = voice('kick') + voice('snare');
  const light = voice('hat') + voice('cymbal') + voice('tom');
  const offbeat = share((x) => !onBeat(x.event) && x.event.isAccent);
  return {
    lyric: 3.1 * voice('vocal') + 1.5 * sustained,
    pulse: 1.86 * drums + 0.6 * share((x) => x.event.isAccent),
    bass: 3.85 * voice('bass') + 0.58 * voice('kick'),
    spark: 1.22 * light + 0.43 * drums,
    flow: 0.97 * pitched + 0.41 * voice('melody'),
    swing: 5.2 * share((x) => isTriplet(x.event)) + 4.25 * offbeat,
  };
}

function winner(scores: Record<StageTheme, number>): StageTheme {
  const modes: StageTheme[] = ['pulse', 'bass', 'flow', 'lyric', 'swing', 'spark'];
  return modes.reduce((a, b) => (scores[b] > scores[a] ? b : a));
}

function form(
  theme: StageTheme,
  energy: number,
  phrase: Phrase,
  sounds: readonly Sound[],
): StageShape {
  if (energy < 0.18) return 'break';
  const notes = sounds.flatMap((s) =>
    s.attacks
      .filter(isMelodic)
      .map((a) => a.pitchMidi)
      .filter((p) => p !== null),
  );
  const first = notes[0],
    last = notes.at(-1);
  const isClimbing = first !== undefined && last !== undefined && last - first >= 4;
  if (phrase.source && phrase.novelty > 0.24) return 'reply';
  if (isClimbing && theme !== 'pulse' && theme !== 'bass') return 'lift';
  switch (theme) {
    case 'pulse':
      return energy > 0.74 ? 'trill' : 'reply';
    case 'bass':
      return 'pedal';
    case 'flow':
      return energy > 0.66 ? 'cascade' : 'stair';
    case 'lyric':
      return energy > 0.58 ? 'lift' : 'orbit';
    case 'spark':
      return energy > 0.72 ? 'cascade' : 'trill';
    case 'swing':
      return energy > 0.6 ? 'orbit' : 'reply';
  }
}

// The input has no old chart, chart id or previous lane trace. Compare
// bar-relative slots across matching phrases before choosing any notes.
export function analyzeStage(context: StageContext): StageMusic {
  const { timeline, phrasePlan, gameStartMs, gameEndMs, audioToVideoOffsetMs } = context;
  const envelope = requireDefined(
    context.envelope ?? undefined,
    'Stage arranging needs an onset envelope',
  );
  const pool = new Map<number, Sound>();
  const anchors = new Map<number, number>();
  const barsBySlot = new Map<string, Set<number>>();
  const ambiguous = new Set<string>();
  for (const phrase of phrasePlan.phrases) {
    for (let bar = phrase.firstBar; bar <= phrase.lastBar; bar++) {
      const source = (phrase.source?.firstBar ?? phrase.firstBar) + (bar - phrase.firstBar);
      anchors.set(bar, anchors.get(source) ?? source);
    }
  }
  const mix = timeline.mixAttackTimesMs;
  const frameMs = Math.min(
    JUDGMENT_WINDOWS.perfectMs / 2,
    timeline.frameMs['mixOnset'] ?? envelope.hopMs,
  );
  for (const e of timeline.events) {
    const timeMs = Math.round(e.timeMs);
    if (!isInRange(timeMs, gameStartMs, gameEndMs)) continue;
    const attacks = e.attacks.filter((a) => isEligibleAttack(a) && a.audibilityDb >= -32);
    if (!attacks.length) continue;
    const power = measureOnset(e.timeMs, envelope, audioToVideoOffsetMs);
    if (power < 0.14 && !e.isAccent) continue;
    if (attacks.every((a) => a.corroboratedBy === 'vocalEnergy') && !e.isAccent && power < 0.39)
      continue;
    const anchor = requireDefined(anchors.get(e.bar), 'Missing bar anchor', e.bar);
    const hook = e.position.kind === 'grid' ? (describeSlot(e, e.bar - anchor) ?? '') : '';
    const previous = pool.get(timeMs);
    if (previous && previous.event.score >= e.score) continue;
    const index = countAtOrBefore(mix, timeMs);
    const distance = Math.min(
      timeMs - (mix[index - 1] ?? -Infinity),
      (mix[index] ?? Infinity) - timeMs,
    );
    pool.set(timeMs, {
      alignment: getProgress(distance, JUDGMENT_WINDOWS.perfectMs, frameMs),
      timeMs,
      event: e,
      attacks,
      power,
      hook,
      recurrence: 0,
    });
  }
  for (const { hook, event } of pool.values()) {
    if (!hook) continue;
    const bars = barsBySlot.get(hook) ?? new Set<number>();
    if (bars.has(event.bar)) ambiguous.add(hook);
    bars.add(event.bar);
    barsBySlot.set(hook, bars);
  }
  const all = Array.from(pool.values(), (s) => {
    const hook = ambiguous.has(s.hook) ? '' : s.hook;
    return {
      ...s,
      hook,
      recurrence: barsBySlot.get(hook)?.size ?? 1,
    };
  }).toSorted((a, b) => a.timeMs - b.timeMs);
  if (!all.length) throw new Error('No audible attacks inside playable interval');
  const profile = identity(all);
  const theme = winner(profile);
  const density = (all.length * 1000) / Math.max(1, gameEndMs - gameStartMs);
  const scenes: Scene[] = [];
  for (const phrase of phrasePlan.phrases) {
    const sounds = all.filter((s) => findPhrase(phrasePlan, s.event.bar) === phrase);
    if (!sounds.length) continue;
    const startMs = Math.max(gameStartMs, Math.round(phrase.startMs));
    const endMs = Math.min(
      gameEndMs,
      Math.round(phrasePlan.phrases[phrase.index + 1]?.startMs ?? gameEndMs),
    );
    const local = identity(sounds);
    for (const t of Object.keys(local) as StageTheme[]) {
      local[t] = local[t] * 0.62 + profile[t] * 0.38;
      if (t === theme) local[t] += 0.055;
    }
    const part = winner(local);
    const motion = getProgress(
      (sounds.length * 1000) / Math.max(1, endMs - startMs) / density,
      0.45,
      1.55,
    );
    const activity = 0.74 * phrase.energy + 0.26 * motion;
    const intensity =
      sounds.reduce((sum, s) => sum + (s.event.intensity ?? activity), 0) / sounds.length;
    const energy = 0.62 * activity + 0.38 * intensity;
    scenes.push({
      phrase,
      startMs,
      endMs,
      theme: part,
      shape: form(part, energy, phrase, sounds),
      energy,
      sounds,
    });
  }
  return {
    theme,
    density,
    scenes,
  };
}
