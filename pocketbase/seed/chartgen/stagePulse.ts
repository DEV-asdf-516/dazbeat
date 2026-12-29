import { hasElapsed } from '../../../src/time.js';
import type { Chart, LaneCount, Note } from '../../../src/rhythm/types.js';
import { grips, type PerformanceRow } from './stageFingers.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import type { EventAttack } from './beatGrid.js';
import type { Stroke } from './stageParts.js';
import type { PhraseFinger } from './stagePhrasing.js';
import { onBeat, isMelodic } from './stageSound.js';
import { PERFORMANCE_LIMITS, type Upper } from './stageWindow.js';

interface Series {
  readonly indices: number[];
  readonly voice: EventAttack;
  readonly score: number;
  readonly isVaried: boolean;
}

function tone(a: EventAttack): string {
  const isPercussion = a.voice === 'kick' || a.voice === 'snare' || a.voice === 'tom';
  return a.voice + (isPercussion || a.pitchMidi === null ? '' : String(Math.round(a.pitchMidi)));
}

function preferredLane(voice: EventAttack, k: LaneCount, s: Stroke): number {
  if (voice.voice === 'bass') return k === 5 ? 2 : 1;
  if (voice.voice === 'kick') return 0;
  if (voice.voice === 'snare') return k - 1;
  if (isMelodic(voice)) return (s.register ?? 0) < 0 ? 1 : k - 2;
  return k - 2;
}

function planPulse(
  rows: readonly Stroke[],
  motions: readonly PhraseFinger[],
  k: LaneCount,
  d: Upper,
) {
  const byTone = new Map<string, number[]>();
  const offers: Series[] = [];

  const identities = rows.map((s) =>
    s.layers.filter(
      (a) =>
        a.confidence >= 0.42 &&
        a.audibilityDb >= -18 &&
        (a.voice === 'kick' ||
          a.voice === 'snare' ||
          a.voice === 'tom' ||
          a.voice === 'bass' ||
          (isMelodic(a) && a.pitchMidi !== null)),
    ),
  );
  for (const [i, sounds] of identities.entries()) {
    for (const attack of sounds) {
      const id = tone(attack);
      const list = byTone.get(id) ?? [];
      list.push(i);
      byTone.set(id, list);
    }
  }
  for (const [id, hits] of byTone) {
    for (const [index, i] of hits.entries()) {
      const start = requireDefined(rows[i], 'Missing first hit');
      const voice = requireDefined(
        identities[i]?.find((a) => tone(a) === id),
        'Missing voice',
      );
      const indices = [i];
      let period = 0;
      const replies = new Set<string>();
      let strong = Number(start.sound.event.isAccent || onBeat(start.sound.event));
      if (start.isLocked || !['free', 'swing'].includes(motions[i]?.motion ?? '')) continue;
      for (let j = index + 1; j < Math.min(hits.length, index + 6); j++) {
        const current = hits[j],
          prior = hits[j - 1];
        if (current === undefined || prior === undefined || !isInRange(current - prior, 2, 5))
          break;
        const hit = rows[current];
        const before = rows[prior];
        if (
          !hit ||
          !before ||
          hit.scene !== start.scene ||
          hit.isLocked ||
          !['free', 'swing'].includes(motions[current]?.motion ?? '')
        )
          break;
        const gap = hit.timeMs - before.timeMs;
        if (
          !isInRange(gap, d === 'expert' ? 260 : 315, Math.min(850, hit.beat * 2.15)) ||
          (period && getDistance(gap, period) > Math.max(24, period * 0.12))
        )
          break;
        if (gap < 320 && indices.length >= (d === 'hard' ? 3 : 4)) break;
        const middle = rows.slice(prior + 1, current);
        if (middle.some((n) => n.isLocked) || !middle.some((n) => n.layers.length)) break;
        if (!period) period = gap;
        indices.push(current);
        if (hit.sound.event.isAccent || onBeat(hit.sound.event)) strong++;
        for (const n of middle) {
          if (n.layers.length) replies.add(n.layers.map(tone).sort().join('/'));
        }
      }
      if (indices.length < 3) continue;
      const isVaried = replies.size > 1;
      let isPrimary = isMelodic(voice);
      if (k === 4) isPrimary = voice.voice === 'kick' || voice.voice === 'snare';
      if (k === 5) isPrimary = voice.voice === 'bass';
      if (!strong && !isPrimary) continue;
      if (!isVaried && !isPrimary) continue;
      const score =
        indices.length * 0.8 +
        Number(isPrimary) * 1.75 +
        Number(isVaried) * 1.1 +
        voice.confidence +
        strong * 0.35;
      offers.push({
        indices,
        voice,
        score,
        isVaried,
      });
    }
  }

  return offers.sort((a, b) => b.score - a.score);
}

function hasHandCapacity(
  active: readonly Grip[],
  trial: readonly Grip[],
  start: number,
  rows: readonly PerformanceRow[],
  limit: number,
) {
  const end = start + trial.length - 1;
  const startMs = requireDefined(rows[start], 'No time').stroke.timeMs;
  const endMs = requireDefined(rows[end], 'No time').stroke.timeMs;
  const delta = trial.reduce((sum, g, i) => sum + g.left - (active[i + start]?.left ?? 0), 0);
  if (getDistance(delta, 0) > 2) return false;
  let a = start;
  while (a > 0 && startMs - (rows[a - 1]?.stroke.timeMs ?? -Infinity) < 1000) a--;
  let left = 0,
    right = 0;
  for (let i = a; i < rows.length; i++) {
    const s = rows[i];
    if (!s || hasElapsed(endMs, s.stroke.timeMs, 1000)) break;
    const g = trial[i - start] ?? requireDefined(active[i], 'Missing grip');
    left += g.left;
    right += g.right;
    while (a < i && s.stroke.timeMs - (rows[a]?.stroke.timeMs ?? 0) >= 1000) {
      const first = trial[a - start] ?? requireDefined(active[a], 'Missing grip');
      left -= first.left;
      right -= first.right;
      a++;
    }
    if (left > limit || right > limit) return false;
  }
  return true;
}

type Grip = PerformanceRow['grip'];
interface Span {
  readonly voice: EventAttack['voice'];
  readonly lane: number;
  readonly times: readonly number[];
}
interface Proposal {
  readonly score: number;
  readonly path: readonly Grip[];
  readonly lane: number;
}

function hasFingerRecovery(
  before: readonly Grip[],
  trial: readonly Grip[],
  rows: readonly PerformanceRow[],
  start: number,
  maximum: number,
) {
  const at = (i: number) => trial[i - start] ?? before[i];

  for (const [j, grip] of trial.entries()) {
    const index = start + j;
    const old = before[index];
    if (!old || old.mask === grip.mask) continue;
    for (const pos of grip.lanes) {
      if (old.mask & (1 << pos)) continue;
      let run = 1;
      for (const step of [-1, 1]) {
        let prev = requireDefined(rows[index], 'Missing head').stroke.timeMs;
        for (let i = index + step; i >= 0 && i < rows.length; i += step) {
          const t = requireDefined(rows[i], 'Missing run').stroke.timeMs;
          if (getDistance(t, prev) > 320) break;
          if ((at(i)?.mask ?? 0) & (1 << pos)) {
            run++;
            prev = t;
          }
        }
      }
      if (run > maximum) return false;
    }
    const prev = at(index - 1)?.mask;
    const ahead = at(index + 1)?.mask;
    if (prev === grip.mask && ahead === grip.mask) return false;
  }
  return true;
}

interface Route {
  readonly rows: readonly PerformanceRow[];
  readonly active: readonly Grip[];
  readonly shapes: readonly Grip[][];
  readonly held: ReadonlySet<number>;
  readonly k: LaneCount;
  readonly d: Upper;
}

function chooseFinger(
  route: Route,
  indices: readonly number[],
  test: readonly Grip[],
  i: number,
  bit: number,
) {
  const { rows, active, shapes } = route;
  const first = requireDefined(indices[0], 'Missing start');
  const end = requireDefined(indices.at(-1), 'Missing end');
  const old = requireDefined(active[i], 'Missing grip');
  const row = requireDefined(rows[i], 'Missing sound');
  const isPulse = indices.includes(i);
  const prev = rows[i - 1],
    next = rows[i + 1];
  const left = i > first ? test[i - first - 1] : active[i - 1];
  const right = active[i + 1];
  const gap = isPulse ? 260 : 230;
  let best: Grip | undefined;
  let cost = Infinity;
  for (const g of shapes[old.lanes.length] ?? []) {
    if (Boolean(g.mask & bit) !== isPulse) continue;

    if (g.lanes.filter((x) => !(old.mask & (1 << x))).length !== 1) continue;
    const moved = g.mask & ~old.mask;
    let isBlocked = false;
    for (let j = i - 1; j >= 0; j--) {
      const r = rows[j];
      if (!r || row.stroke.timeMs - r.stroke.timeMs >= gap) break;
      const mask = (j >= first ? test[j - first] : active[j])?.mask ?? 0;
      if (mask & moved) {
        isBlocked = true;
        break;
      }
    }
    if (isBlocked) continue;
    for (let j = i + 1; j < rows.length; j++) {
      const r = rows[j];
      if (!r || r.stroke.timeMs - row.stroke.timeMs >= gap) break;
      const mask = active[j]?.mask ?? 0;
      if (mask & moved && !(isPulse && j <= end && !indices.includes(j))) {
        isBlocked = true;
        break;
      }
    }
    if (isBlocked) continue;
    if (
      left &&
      prev &&
      row.stroke.timeMs - prev.stroke.timeMs < Math.max(355, 0.57 * prev.stroke.beat) &&
      (left.mask & old.mask) !== (left.mask & g.mask)
    )
      continue;
    if (
      right &&
      next &&
      next.stroke.timeMs - row.stroke.timeMs < Math.max(355, 0.57 * row.stroke.beat) &&
      (right.mask & old.mask) !== (right.mask & g.mask)
    )
      continue;
    if (old.lanes.length === 1) {
      const direction = row.motion.direction;
      const arrival = next?.motion.direction;
      if (
        left?.lanes.length === 1 &&
        direction &&
        Math.sign(old.center - left.center) === direction &&
        Math.sign(g.center - left.center) !== direction
      )
        continue;
      if (
        right?.lanes.length === 1 &&
        arrival &&
        Math.sign(right.center - old.center) === arrival &&
        Math.sign(right.center - g.center) !== arrival
      )
        continue;
    }
    const prior = test[i - 2 - first];

    if (
      !isPulse &&
      ((i > first + 1 && prior?.mask === g.mask) ||
        (i <= end - 2 && active[i + 2]?.mask === g.mask))
    )
      continue;
    const effort =
      getDistance(g.span, old.span) * 0.4 +
      getDistance(g.center, old.center) * 0.5 +
      getDistance(g.left, old.left) * 1.5;
    if (effort < cost) {
      best = g;
      cost = effort;
    }
  }
  return {
    best,
    cost,
  };
}

function resolvePart(sequence: Series, route: Route) {
  const { active, rows, held, k, d } = route;
  const { indices, voice } = sequence;
  const first = requireDefined(indices[0], 'No first pulse');
  const end = requireDefined(indices.at(-1), 'No final pulse');
  const preferred = preferredLane(voice, k, requireDefined(rows[first], 'No pulse').stroke);
  let strongest: Proposal | undefined;
  const targets = [
    preferred,
    ...Array.from({ length: k }, (_, i) => i).filter((n) => n !== preferred),
  ];
  for (const target of targets) {
    const bit = 1 << target;
    const test = active.slice(first, end + 1);
    let score = target === preferred ? 2 : 0;
    let isValid = true;
    for (let i = first; i <= end; i++) {
      const old = requireDefined(active[i], 'Missing grip');
      const row = requireDefined(rows[i], 'Missing sound');
      const isPulse = indices.includes(i);
      const back = rows[i - 2];
      const previous = test[i - 2 - first];
      const isAnswer =
        !isPulse &&
        sequence.isVaried &&
        previous !== undefined &&
        back !== undefined &&
        !indices.includes(i - 2) &&
        tone(row.stroke.lead) !== tone(back.stroke.lead);
      const hasContrast =
        isAnswer &&
        previous.mask === old.mask &&
        (row.stroke.lead.voice !== back.stroke.lead.voice ||
          (isMelodic(row.stroke.lead) &&
            row.stroke.lead.pitchMidi !== null &&
            back.stroke.lead.pitchMidi !== null &&
            getDistance(row.stroke.lead.pitchMidi, back.stroke.lead.pitchMidi) >= 3));
      const isOptional = !(old.mask & bit) && !isPulse && hasContrast;
      if (!!(old.mask & bit) === isPulse && !isOptional) continue;
      if (
        held.has(i) ||
        row.stroke.isLocked ||
        row.motion.motion !== 'free' ||
        (old.lanes.length === 1 && row.stroke.sound.recurrence > 1 && row.stroke.sound.hook)
      ) {
        if (isOptional) continue;
        isValid = false;
        break;
      }
      const { best, cost } = chooseFinger(route, indices, test, i, bit);
      if (!best) {
        if (isOptional) continue;
        isValid = false;
        break;
      }
      test[i - first] = best;
      score -= isOptional ? cost : 1.5 + cost;
    }
    if (!isValid) continue;
    const changed = test.filter((g, i) => g.mask !== active[first + i]?.mask).length;
    if (!changed) return undefined;
    const answers = test.filter((_, i) => !indices.includes(first + i));
    if (!answers.some((g) => g.mask !== answers[0]?.mask)) continue;
    const earlier = active.slice(first, end + 1).filter((_, i) => !indices.includes(first + i));
    if (test.some((g, j) => active[first + j]?.mask !== g.mask && test[j - 1]?.mask === g.mask))
      continue;
    if (
      answers.some(
        (v, i) =>
          i > 0 && v.mask === answers[i - 1]?.mask && earlier[i]?.mask !== earlier[i - 1]?.mask,
      )
    )
      continue;
    const diversity = (items: readonly Grip[]) => new Set(items.map((g) => g.mask)).size;
    if (diversity(answers) < diversity(earlier)) continue;
    if (!hasHandCapacity(active, test, first, rows, PERFORMANCE_LIMITS[d].perHand)) continue;
    if (!hasFingerRecovery(active, test, rows, first, d === 'hard' ? 3 : 4)) continue;
    score += (diversity(answers) - diversity(earlier)) * 1.6;
    if (!strongest || score > strongest.score)
      strongest = {
        score,
        path: test,
        lane: target,
      };
  }
  return strongest;
}

export function playPulse(chart: Chart, rows: readonly PerformanceRow[], d: Upper) {
  const k = chart.laneCount;
  const shapes = grips(k);
  const strokes = rows.map((x) => x.stroke);
  const motions = rows.map((x) => x.motion);
  const offers = planPulse(strokes, motions, k, d);
  const active = rows.map((x) => x.grip);
  const selected = new Set<number>();
  const holds = chart.notes.filter((n) => n.type === 'hold');
  const fixed = new Set(
    rows.flatMap((r, i) =>
      holds.some((n) => r.stroke.timeMs >= n.timeMs - 240 && r.stroke.timeMs < n.endTimeMs + 260)
        ? [i]
        : [],
    ),
  );
  const lines: Span[] = [];
  const route: Route = {
    rows,
    active,
    shapes,
    held: fixed,
    k,
    d,
  };
  for (const seq of offers) {
    const first = requireDefined(seq.indices[0], 'Missing start');
    const last = requireDefined(seq.indices.at(-1), 'Missing end');
    if (active.slice(first, last + 1).some((_, i) => selected.has(first + i))) continue;
    const candidate = resolvePart(seq, route);
    if (!candidate) continue;
    const times = seq.indices.map((i) => requireDefined(rows[i], 'Missing note').stroke.timeMs);
    lines.push({
      voice: seq.voice.voice,
      lane: candidate.lane,
      times,
    });
    for (const [n, g] of candidate.path.entries()) {
      selected.add(n + first);
      active[n + first] = g;
    }
  }
  const changes = new Map<number, readonly number[]>();
  for (const [i, row] of rows.entries()) {
    const grip = active[i];
    if (grip && row.grip.mask !== grip.mask) changes.set(row.stroke.timeMs, grip.lanes);
  }
  const output: Note[] = [];
  for (const n of chart.notes) {
    const lanes = changes.get(n.timeMs);
    if (!lanes) output.push(n);
    else if (output.at(-1)?.timeMs !== n.timeMs) {
      lanes.forEach((pos) =>
        output.push({
          type: 'tap',
          timeMs: n.timeMs,
          lane: pos,
        }),
      );
    }
  }
  return {
    chart: {
      ...chart,
      notes: output,
    },
    lines,
    grips: active,
  };
}
