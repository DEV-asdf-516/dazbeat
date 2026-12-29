import { isWithin } from '../../../src/time.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, getProgress, isInRange } from '../../../src/range.js';
import { noCrowding, type Limits } from './stageEdits.js';
import { changeKeys, type Strike, type Fingering } from './stagePatterns.js';
import type { Anchor } from './stageStemWindows.js';

interface Position {
  readonly atMs: number;
  readonly kind: 'span' | 'step' | 'answer' | 'partner';
  readonly fromMask: number;
  readonly toMask: number;
}

function pitch(a: Anchor, voice: string) {
  return (
    a.parts
      .filter(
        (x) =>
          x.voice === voice && x.pitchMidi !== null && x.confidence >= 0.5 && x.audibilityDb >= -18,
      )
      .sort((x, y) => y.confidence - x.confidence || y.audibilityDb - x.audibilityDb)[0]
      ?.pitchMidi ?? null
  );
}

function spread(a: Anchor, lanes: number) {
  if (!a.isHarmony || a.attack < 0.34) return null;
  const tones = ['vocal', 'melody', 'bass'].flatMap((v) => {
    const p = pitch(a, v);
    return p === null ? [] : [p];
  });
  if (tones.length < 2) return null;
  const gap = getDistance(Math.max(...tones), Math.min(...tones));
  if (gap < 1.5) return null;
  return 1 + Math.round(getProgress(gap, 4, 16) * (lanes - 2));
}

function transition(a: Anchor, b: Anchor) {
  const gapMs = b.sound.timeMs - a.sound.timeMs;
  if (gapMs > 900) return null;
  for (const voice of ['vocal', 'melody', 'bass']) {
    const start = pitch(a, voice),
      end = pitch(b, voice);
    if (start === null || end === null) continue;
    const diff = end - start;
    if (!isInRange(Math.abs(diff), 0.8, 12.2)) return null;
    return {
      direction: Math.sign(diff),
      isStep: Math.abs(diff) <= 4.25,
    };
  }
  const lead = (x: Anchor) => x.voice > 0.45 && x.backing < 0.23;
  const band = (x: Anchor) => x.backing > 0.45 && x.voice < 0.23;
  if ((lead(a) && band(b)) || (band(a) && lead(b)))
    return {
      direction: 0,
      isStep: false,
    };
  return null;
}

function quality(a: Fingering, b: Fingering, link: ReturnType<typeof transition>) {
  if (!link || a.lanes.length !== 1 || b.lanes.length !== 1) return 0;
  if (!link.direction) return a.left === b.left ? 0 : 5;
  if (Math.sign(b.center - a.center) !== link.direction) return 0;
  const gap = getDistance(a.center, b.center);
  return 5 + (link.isStep ? Math.max(0, 4 - gap) : 0);
}

export function playIntervals(
  rows: Strike[],
  anchors: ReadonlyMap<number, Anchor>,
  rule: Limits,
  locked: ReadonlySet<number>,
  check: (trial: Strike[]) => boolean,
) {
  const source = rows.map((r) => requireDefined(anchors.get(r.sound.timeMs), 'Missing score part'));
  const links = source.map((a, i) => {
    const next = source[i + 1];
    return next ? transition(a, next) : null;
  });
  const counts = Array<number>(rule.k).fill(0);
  rows.forEach((r) => r.grip.lanes.forEach((l) => (counts[l] = (counts[l] ?? 0) + 1)));
  const maximum = Math.max(...counts) + 1;
  const minimum = Math.min(...counts);
  const changes: Position[] = [];
  const candidates = rows
    .flatMap((r, i) => {
      if (
        r.hasHold ||
        r.width > 2 ||
        locked.has(r.timeMs) ||
        rule.holds.some((h) => h.timeMs < r.timeMs && r.timeMs <= h.endTimeMs + 80)
      )
        return [];
      const a = requireDefined(source[i], 'Missing interval');
      if (a.strength < 0.26 || a.attack < 0.22) return [];
      const target = r.width === 2 ? spread(a, rule.k) : null;
      if (r.width === 2 && (target === null || r.grip.span === target)) return [];
      if (r.width === 1 && !links[i - 1] && !links[i]) return [];
      return [
        {
          i,
          target,
          value: target === null ? a.strength : a.chord + 1,
        },
      ];
    })
    .sort((a, b) => b.value - a.value);
  const touched = new Set<number>();
  const partners = (i: number, r: Strike, g: Fingering) => {
    const oldKey = r.grip.mask & ~g.mask;
    const newKey = g.mask & ~r.grip.mask;
    const candidates = [];
    const beat = source[i]?.beatMs ?? 480;
    for (let pos = Math.max(0, i - 12); pos <= Math.min(i + 12, rows.length - 1); pos++) {
      const p = rows[pos];
      if (
        !p ||
        getDistance(i, pos) < 2 ||
        p.hasHold ||
        p.width !== 1 ||
        p.grip.mask !== newKey ||
        touched.has(pos) ||
        locked.has(p.timeMs) ||
        getDistance(r.timeMs, p.timeMs) > beat * 5
      )
        continue;
      const q = source[pos];
      if (
        !q?.parts.length ||
        q.attack < 0.4 ||
        rule.holds.some((h) => h.timeMs < p.timeMs && p.timeMs <= h.endTimeMs + 80)
      )
        continue;
      const a = rows[pos - 1],
        b = rows[pos + 1];
      for (const other of rule.shapes[1] ?? []) {
        if (other.mask !== oldKey || other.left !== p.grip.left) continue;
        const start = links[pos - 1] ?? null,
          end = links[pos] ?? null;
        const x = a ? quality(a.grip, other, start) - quality(a.grip, p.grip, start) : 0;
        const y = b ? quality(other, b.grip, end) - quality(p.grip, b.grip, end) : 0;
        if (x < 0 || y < 0) continue;
        candidates.push({
          p,
          pos,
          other,
          score: x + y - (getDistance(p.timeMs, r.timeMs) / beat) * 0.28,
        });
      }
    }
    return candidates.sort((a, b) => b.score - a.score).slice(0, 3);
  };
  for (const { i, target } of candidates) {
    if (touched.has(i)) continue;
    const r = requireDefined(rows[i], 'Missing strike');
    const prev = rows[i - 1],
      next = rows[i + 1];
    const before = links[i - 1] ?? null,
      after = links[i] ?? null;
    const rank = (g: Fingering) => {
      if (g.mask === r.grip.mask) return 0;
      if (target !== null) {
        if (r.grip.left === 1 && g.left !== 1) return 0;
        if (!(g.mask & r.grip.mask)) return 0;
        return (
          3 * (getDistance(r.grip.span, target) - getDistance(g.span, target)) -
          0.32 * getDistance(g.center, r.grip.center)
        );
      }
      const x = prev ? quality(prev.grip, g, before) - quality(prev.grip, r.grip, before) : 0;
      const y = next ? quality(g, next.grip, after) - quality(r.grip, next.grip, after) : 0;
      if (x < 0 || y < 0) return 0;
      if (
        prev?.width === 1 &&
        prev.grip.left !== r.grip.left &&
        prev.grip.left === g.left &&
        isWithin(prev.timeMs, r.timeMs, 320)
      )
        return 0;
      if (
        next?.width === 1 &&
        next.grip.left !== r.grip.left &&
        next.grip.left === g.left &&
        isWithin(r.timeMs, next.timeMs, 320)
      )
        return 0;
      return x + y - 0.12 * getDistance(g.center, r.grip.center);
    };
    const choices = (rule.shapes[r.width] ?? [])
      .map((g) => ({
        g,
        gain: rank(g),
      }))
      .filter((c) => c.gain > 0.5)
      .sort((a, b) => b.gain - a.gain);
    for (const { g } of choices) {
      const now = counts.map(
        (v, l) => v + Number(g.lanes.includes(l)) - Number(r.grip.lanes.includes(l)),
      );
      const trial = rows.slice();
      trial[i] = changeKeys(r, g, rule.k);
      if (
        Math.max(...now) <= maximum &&
        Math.min(...now) >= minimum &&
        noCrowding(trial, i, rule, true) &&
        check(trial)
      ) {
        counts.splice(0, counts.length, ...now);
      } else {
        const swap = partners(i, r, g).find(({ p, pos, other }) => {
          trial[pos] = changeKeys(p, other, rule.k);
          if (
            noCrowding(trial, i, rule, true) &&
            noCrowding(trial, pos, rule, true) &&
            check(trial)
          )
            return true;
          trial[pos] = p;
          return false;
        });
        if (!swap) continue;
        changes.push({
          atMs: swap.p.timeMs,
          kind: 'partner',
          fromMask: swap.p.grip.mask,
          toMask: swap.other.mask,
        });
        for (let n = swap.pos - 1; n <= swap.pos + 1; n++) touched.add(n);
      }
      rows.splice(0, rows.length, ...trial);
      let kind: Position['kind'] = 'step';
      if (target !== null) kind = 'span';
      else if (
        (prev && before?.direction === 0 && r.grip.left !== g.left) ||
        (next && after?.direction === 0 && r.grip.left !== g.left)
      )
        kind = 'answer';
      changes.push({
        atMs: r.timeMs,
        kind,
        fromMask: r.grip.mask,
        toMask: g.mask,
      });
      for (let j = i - 1; j <= i + 1; j++) touched.add(j);
      break;
    }
  }
  return changes;
}
