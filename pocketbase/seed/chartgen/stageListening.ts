import { getDistance } from '../../../src/range.js';
import { JUDGMENT_WINDOWS } from '../../../src/rhythm/judgment.js';
import type { Chart, Note, Difficulty } from '../../../src/rhythm/types.js';
import {
  isEligibleAttack,
  snapHoldEndMs,
  type ChartTimeline,
  type EventAttack,
} from './beatGrid.js';
import type { DifficultyLimits } from './calibration.js';
import { nextArticulation } from './stageHolds.js';
import { onBeat, isPitchedAttack, type Sound, type StageMusic } from './stageSound.js';
import { limits, type Limits, noCrowding } from './stageEdits.js';
import { changeKeys, type Strike, type Fingering } from './stagePatterns.js';

export interface Sketch {
  readonly rows: readonly Strike[];
  readonly chart: Chart;
  readonly limits: DifficultyLimits;
}
export interface Cue {
  readonly sound: Sound;
  readonly t: number;
  readonly beat: number;
  readonly parts: readonly EventAttack[];
  readonly voices: ReadonlySet<string>;
  readonly primary: EventAttack;
  readonly pitch: number | null;
  readonly color: number;
  readonly salience: number;
  readonly hasChord: boolean;
  readonly isEnsemble: boolean;
  readonly isBurst: boolean;
  readonly sustained: readonly { voice: string; end: number }[];
  readonly minimum: number;
}
export interface PhrasePlan {
  readonly role: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly layers: string[];
  readonly onsets: number[];
}
export interface Part {
  readonly cues: Cue[];
  readonly lookup: Map<number, Cue>;
  readonly initial: readonly Strike[];
  readonly rule: Limits;
  readonly removed: Set<number>;
  readonly plans: PhrasePlan[];
  readonly active: Set<number>;
  readonly anchors: Set<number>;
}

function pulseAt(timeline: ChartTimeline) {
  const beats = timeline.gridSegments.flatMap((s) =>
    s.beatsMs.slice(1).map((end, i) => {
      const start = s.beatsMs[i] ?? 0;
      return {
        start,
        end,
        span: end - start,
      };
    }),
  );
  const order = beats.map((b) => b.span).sort((x, y) => x - y);
  const mid =
    ((order[Math.floor(order.length / 2)] ?? 500) +
      (order[Math.floor((order.length - 1) / 2)] ?? 500)) /
    2;
  let cursor = 0;
  return (t: number) => {
    while ((beats[cursor]?.end ?? Infinity) <= t) cursor++;
    const b = beats[cursor];
    return b && b.start <= t ? b.span : mid;
  };
}

export type SongCues = Map<Difficulty, Pick<Part, 'cues' | 'lookup'>>;

function hearCues(
  music: StageMusic,
  timeline: ChartTimeline,
  end: number,
  limit: DifficultyLimits,
) {
  const source = music.scenes.flatMap((s) => s.sounds).sort((x, y) => x.timeMs - y.timeMs);
  const next = nextArticulation(timeline),
    beatAt = pulseAt(timeline);
  const cues: Cue[] = [];
  for (const sound of source) {
    const t = sound.timeMs,
      beat = beatAt(t),
      x = sound.touch;
    const strength = (a: EventAttack) =>
      a.confidence +
      Math.min(0, a.audibilityDb) / 24 +
      Number(a.isAccent) * 0.6 +
      Number(a.voice === x?.part) * 0.5 +
      Number(a.voice === 'vocal') * 0.26 -
      Number(a.voice === 'hat') * 0.45;
    const parts = sound.attacks
      .filter(
        (a) =>
          a.voice !== 'mix' &&
          isEligibleAttack(a) &&
          a.confidence >= 0.32 &&
          a.audibilityDb >= -24 &&
          getDistance(a.timeMs, t) <= JUDGMENT_WINDOWS.perfectMs,
      )
      .sort((a, b) => strength(b) - strength(a));
    const primary = parts[0];
    if (!primary) continue;
    const voices = new Set(parts.map((a) => a.voice));
    const trusted = new Set(
      parts.filter((a) => a.confidence >= 0.42 && a.audibilityDb >= -18).map((a) => a.voice),
    );
    const pitch = parts.find((a) => a.pitchMidi !== null)?.pitchMidi ?? null;
    const color = x?.register ?? x?.point ?? 0.5;
    const isBurst = parts.some(
      (a) => a.isEntrance || (a.corroboratedBy === 'vocalEnergy' && a.isAccent),
    );
    const salience =
      1.4 * Math.min(sound.power, 2.1) +
      sound.alignment * 1.2 +
      Number(x?.isPeak) * 0.54 +
      Number(x?.isEntrance) * 0.82 +
      2.2 * Number(isBurst) +
      Number(sound.event.isAccent) * 0.58 +
      (x?.rise ?? 0) * 1.7 +
      Number(onBeat(sound.event)) * 0.43 +
      0.33 * strength(primary);
    const hasChord = voices.size >= 2 || (!!sound.hasHarmony && voices.has('melody'));
    const isEnsemble =
      voices.size >= 3 || (sound.tones === 3 && trusted.has('melody') && trusted.has('vocal'));
    const span = limit.minHoldSpanBeats;
    const min = Math.ceil(
      Math.max(limit.minHoldMs, (sound.event.beatIntervalMs ?? Infinity) * span),
    );
    const sustained = parts.flatMap((a) => {
      if (
        !isPitchedAttack(a) ||
        a.pitchMidi === null ||
        a.sustainMs < limit.minHoldMs ||
        (a.sustainConfidence ?? 0) < 0.41 ||
        a.audibilityDb < -18
      )
        return [];
      const until = Math.floor(
        Math.min(end - 65, Math.round(snapHoldEndMs(timeline, a.timeMs + a.sustainMs)), next(a)),
      );
      return until - t >= min
        ? [
            {
              voice: a.voice,
              end: until,
            },
          ]
        : [];
    });
    cues.push({
      sound,
      t,
      beat,
      parts,
      voices,
      primary,
      pitch,
      color,
      salience,
      hasChord,
      isEnsemble,
      isBurst,
      sustained,
      minimum: min,
    });
  }
  return {
    cues,
    lookup: new Map(cues.map((q) => [q.t, q])),
  };
}

export function listenToSong(
  sketch: Sketch,
  music: StageMusic,
  timeline: ChartTimeline,
  end: number,
  pool: SongCues,
): Part {
  const rule = limits(sketch.chart, sketch.limits);
  rule.isFinal = true;
  rule.originalHeads = sketch.rows.length;
  rule.duetLimit = sketch.rows.filter((r) => r.width === 2).length;
  let heard = pool.get(rule.d);
  if (!heard) {
    heard = hearCues(music, timeline, end, sketch.limits);
    pool.set(rule.d, heard);
  }
  return {
    ...heard,
    initial: sketch.rows,
    rule,
    removed: rule.solos,
    plans: [],
    active: new Set(),
    anchors: new Set(),
  };
}

export function transcribe(q: Cue, g: Fingering, rule: Limits, tail?: number): Strike {
  const fixed: Note[] = tail
    ? g.lanes.map((lane) => ({
        type: 'hold',
        timeMs: q.t,
        endTimeMs: tail,
        lane,
      }))
    : [];
  return changeKeys(
    {
      timeMs: q.t,
      sound: q.sound,
      hasHold: !!tail,
      isFixedPhrase: false,
      grip: g,
      width: g.lanes.length,
      fixed,
      hands: 0,
      reverse: 0,
      mirror: 0,
      gap: 0,
    },
    g,
    rule.k,
  );
}
export function family(c: Cue) {
  return c.primary.voice === 'vocal' || c.primary.voice === 'melody' || c.primary.voice === 'bass'
    ? c.primary.voice
    : 'drums';
}
export function onsetsMatch(a: Cue, b: Cue) {
  return a.parts.some((x) =>
    b.parts.some(
      (y) =>
        x.voice === y.voice &&
        x.voice !== 'hat' &&
        x.voice !== 'cymbal' &&
        (x.pitchMidi === null ||
          y.pitchMidi === null ||
          getDistance(x.pitchMidi, y.pitchMidi) <= 1),
    ),
  );
}
export function track(part: Part, role: string, events: readonly Cue[], isLocked: boolean) {
  const a = events[0],
    b = events.at(-1);
  if (!a || !b) return;
  part.plans.push({
    role,
    startMs: a.t,
    onsets: events.map((q) => q.t),
    endMs: b.t,
    layers: Array.from(new Set(events.flatMap((q) => Array.from(q.voices)))),
  });
  if (isLocked) events.forEach((q) => part.anchors.add(q.t));
}
export function clearWindow(rows: readonly Strike[], part: Part, i: number) {
  const r = rows[i];
  if (!r || r.hasHold || r.isFixedPhrase || part.active.has(r.timeMs) || part.anchors.has(r.timeMs))
    return false;
  return !part.rule.holds.some((h) => h.timeMs < r.timeMs && r.timeMs < h.endTimeMs);
}
export function replacePhrase(
  rows: Strike[],
  part: Part,
  index: number,
  n: number,
  line: Strike[],
) {
  const rule = part.rule;
  const first = line[0],
    last = line.at(-1);
  if (!first || !last) return false;
  const before = rows[index - 1],
    after = rows[index + n];
  if (before && first.timeMs - before.timeMs < (before.width === 4 ? 230 : rule.min)) return false;
  if (after && after.timeMs - last.timeMs < (after.width === 4 ? 240 : rule.min)) return false;
  const old = rows.splice(index, n, ...line);
  const hasReattack =
    rule.d === 'expert' &&
    line.length >= 2 &&
    line.every((q, i) => i === 0 || !!(q.grip.mask & (line[i - 1]?.grip.mask ?? 0)));
  const replaced = new Set(old.filter((r) => r.hasHold).map((r) => r.timeMs));
  const restrictions = {
    ...rule,
    holds: replaced.size ? rule.holds.filter((h) => !replaced.has(h.timeMs)) : rule.holds,
    key: hasReattack ? 180 : rule.key,
  };
  for (const [j, q] of line.entries()) {
    if (!noCrowding(rows, index + j, restrictions, true)) {
      rows.splice(index, line.length, ...old);
      return false;
    }
    for (const h of q.fixed) {
      if (h.type !== 'hold') continue;
      for (let pos = index + j + 1; pos < rows.length; pos++) {
        const z = rows[pos];
        if (!z || z.timeMs >= h.endTimeMs + Math.max(rule.key, 260)) break;
        const isCounterpoint =
          rule.d === 'expert' &&
          pos < index + line.length &&
          z.hasHold &&
          z.width === 1 &&
          (2 * z.grip.center - rule.k + 1) * (2 * h.lane - rule.k + 1) < 0;
        if (z.grip.mask & (1 << h.lane) || (z.timeMs < h.endTimeMs && !isCounterpoint)) {
          rows.splice(index, line.length, ...old);
          return false;
        }
      }
    }
  }
  rule.holds = restrictions.holds;
  for (const q of line) for (const note of q.fixed) if (note.type === 'hold') rule.holds.push(note);
  return true;
}
