import { describe, accents, type Passage } from './stageContext.js';
import { getDistance } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import type { ChartTimeline } from './beatGrid.js';
import {
  type Strike,
  changeKeys,
  readPatterns,
  shortLoops,
  familiarRuns,
  tripleReturns,
} from './stagePatterns.js';
import { type Options, roomForDuet, editable, noCrowding, voices } from './stageEdits.js';

export function beatLengths(rows: readonly Strike[], timeline: ChartTimeline) {
  const beats = timeline.gridSegments.flatMap((s) =>
    s.beatsMs.slice(1).map((end, i) => {
      const start = requireDefined(s.beatsMs[i], 'Missing beat');
      return {
        start,
        end,
        length: end - start,
      };
    }),
  );
  const lengths = beats.map((b) => b.length).sort((a, b) => a - b);
  const median =
    ((lengths[Math.floor(lengths.length / 2)] ?? 500) +
      (lengths[Math.floor((lengths.length - 1) / 2)] ?? 500)) /
    2;
  let cursor = 0;
  return rows.map((r) => {
    while (cursor < beats.length && (beats[cursor]?.end ?? Infinity) <= r.timeMs) cursor++;
    const b = beats[cursor];
    const durationMs = b && b.start <= r.timeMs ? b.length : median;
    return durationMs;
  });
}
export function subdivisions(rows: readonly Strike[], timeline: ChartTimeline, span = 0.55) {
  const clocks = beatLengths(rows, timeline);
  return rows.map((r, i) => {
    return (
      (rows[i + 1]?.timeMs ?? Infinity) - r.timeMs <=
      span * requireDefined(clocks[i], 'Missing beat length')
    );
  });
}

export function phrases(rows: readonly Strike[], steps: readonly boolean[]) {
  const result: Passage[] = [];
  for (const width of [1, 2]) {
    const minimum = width === 1 ? 5 : 4;
    for (let i = 0; i + minimum <= rows.length;) {
      const a = rows[i],
        b = rows[i + 1];
      if (a?.width !== width || b?.width !== width || a.grip.mask & b.grip.mask || !steps[i]) {
        i++;
        continue;
      }
      let end = i + 2;
      while (
        end < rows.length &&
        steps[end - 1] &&
        rows[end]?.grip.mask === rows[end - 2]?.grip.mask
      )
        end++;
      if (end - i >= minimum) {
        result.push(describe(rows, i, end, 'alternation', width));
      }
      i = end - 1;
    }
  }
  return result;
}

function valid(rows: readonly Strike[], options: Options) {
  const { rule, prefix, library } = options;
  if (
    shortLoops(rows, 'fingers').cost ||
    shortLoops(rows, 'sides').cost ||
    tripleReturns(rows, rule.isFinal).cost ||
    familiarRuns(rows, rule.simple).cost
  )
    return false;
  if (shortLoops(rows, 'width').cost) return false;
  return (['lanes', 'hands', 'triple', 'approach', 'rhythm'] as const).every(
    (v) => !readPatterns(library, prefix, v, rows).cost,
  );
}

export function varyTrills(
  rows: Strike[],
  timeline: ChartTimeline,
  options: Options,
  refine?: (trial: Strike[]) => Strike[],
  additional?: () => Passage[],
) {
  const { library, prefix, rule } = options;
  const seen = library.trills.get(prefix) ?? new Set<string>();
  const steps = subdivisions(rows, timeline);
  const quarters = refine ? subdivisions(rows, timeline, 0.3) : [];
  const find = () =>
    refine
      ? [...phrases(rows, steps), ...accents(rows, steps, quarters), ...(additional?.() ?? [])]
      : phrases(rows, steps);
  let spans = find();
  const conflicts = (all: readonly Passage[]) => {
    const current = new Set<string>();
    return all.filter((p) => {
      if (seen.has(p.signature) || (refine && current.has(p.signature))) return true;
      current.add(p.signature);
      return false;
    });
  };
  let bad = conflicts(spans);
  const hasRhythmConflict = !!(
    additional &&
    options.isFixedRhythm &&
    bad.length &&
    (shortLoops(rows, 'width').cost || readPatterns(library, prefix, 'rhythm', rows).cost)
  );
  while (bad.length && !hasRhythmConflict) {
    const phrase = requireDefined(refine ? bad.at(-1) : bad[0], 'Missing shared passage');
    let canRephrase = false;
    let canMovePhrase = false;
    const tryPassage = () => {
      if (options.respectsPulse && !options.respectsPulse(rows)) return false;
      const revised = find();
      const required = (s: Passage) => !s.kind.startsWith('phrase-');
      const base = canRephrase ? spans.filter((s) => s !== phrase) : spans;
      const expected = canMovePhrase ? spans.filter(required) : base;
      const retained = canMovePhrase ? revised.filter(required) : revised;
      if (
        retained.length !== expected.length ||
        retained.some(
          (r, i) =>
            r.at !== expected[i]?.at || r.end !== expected[i].end || r.kind !== expected[i].kind,
        )
      )
        return false;
      const next = conflicts(revised);
      if (next.length >= bad.length || !valid(rows, options)) return false;
      spans = revised;
      bad = next;
      return true;
    };
    const { at, end, width } = phrase;
    const changeBoundary = (canResize: boolean, canReplace = false) => {
      for (const i of [at - 1, end, at - 2, end + 1]) {
        const q = rows[i];
        if (
          !q ||
          (rule.simple && q.width > 1) ||
          !(
            (canReplace &&
              !q.hasHold &&
              !rule.holds.some((h) => h.timeMs < q.timeMs && h.endTimeMs > q.timeMs)) ||
            editable(rows, i)
          ) ||
          spans.some((m) => m.at <= i && m.end > i)
        )
          continue;
        if (
          canResize &&
          (rule.simple ||
            (q.width === 1 && !roomForDuet(rows, rule)) ||
            rule.solos.has(q.timeMs) ||
            q.width > 2 ||
            (q.width === 1 && voices(q.sound).size < 2))
        )
          continue;
        const width = canResize ? 3 - q.width : q.width;
        const candidates = (rule.shapes[width] ?? [])
          .filter((g) => g.mask !== q.grip.mask)
          .sort(
            (a, b) => getDistance(a.center, q.grip.center) - getDistance(b.center, q.grip.center),
          );
        for (const g of candidates) {
          rows[i] = changeKeys(q, g, rule.k);
          if (noCrowding(rows, i, rule, canResize) && tryPassage()) {
            return true;
          }
        }
        rows[i] = q;
      }
      return false;
    };
    if (changeBoundary(false)) continue;
    const revoice = (canPair = false) => {
      for (let i = at - 2; i < end + 2; i++) {
        const r = rows[i];
        if (
          !r ||
          r.hasHold ||
          rule.holds.some((h) => h.timeMs < r.timeMs && h.endTimeMs > r.timeMs)
        )
          continue;
        for (const g of rule.shapes[r.width] ?? []) {
          if (g.mask === r.grip.mask || (rule.simple && Math.max(g.left, g.right) > 1)) continue;
          rows[i] = changeKeys(r, g, rule.k);
          if (!canPair && !noCrowding(rows, i, rule, false)) continue;
          if (!canPair && tryPassage()) return true;
          if (canPair) {
            for (let j = at - 4; j < end + 4; j++) {
              const b = rows[j];
              if (
                !b ||
                i === j ||
                b.hasHold ||
                rule.holds.some((h) => h.timeMs < b.timeMs && b.timeMs < h.endTimeMs)
              )
                continue;
              for (const h of rule.shapes[b.width] ?? []) {
                if (h.mask === b.grip.mask || (rule.simple && Math.max(h.left, h.right) > 1))
                  continue;
                rows[j] = changeKeys(b, h, rule.k);
                if (
                  noCrowding(rows, i, rule, false) &&
                  noCrowding(rows, j, rule, false) &&
                  tryPassage()
                )
                  return true;
              }
              rows[j] = b;
            }
          }
        }
        rows[i] = r;
      }
      return false;
    };
    if (refine && (revoice() || revoice(true))) continue;
    if (additional && phrase.kind.startsWith('phrase-')) {
      canRephrase = true;
      if (revoice() || revoice(true)) continue;
      canRephrase = false;
    }
    if (additional) {
      canMovePhrase = true;
      const switchTrill = () => {
        const singles = rule.shapes[1] ?? [];
        for (const span of spans) {
          if (
            span.kind !== 'alternation' ||
            span.width !== 1 ||
            span.at >= end + 2 ||
            span.end <= at - 2
          )
            continue;
          const group = rows.slice(span.at, span.end);
          if (group.some((r) => r.hasHold)) continue;
          const a = requireDefined(group[0], 'Missing first finger').grip;
          const b = requireDefined(group[1], 'Missing second finger').grip;
          const pairs = singles
            .flatMap((x) =>
              singles.flatMap((y) => {
                if (x.mask === y.mask || (x.mask === a.mask && y.mask === b.mask)) return [];
                if ((x.center - y.center) * (a.center - b.center) <= 0 || x.left === y.left)
                  return [];
                return [
                  {
                    x,
                    y,
                    distance: getDistance(x.center, a.center) + getDistance(y.center, b.center),
                  },
                ];
              }),
            )
            .sort((x, y) => x.distance - y.distance);
          for (const { x, y } of pairs) {
            rows.splice(
              span.at,
              group.length,
              ...group.map((r, j) => changeKeys(r, j % 2 === 0 ? x : y, rule.k)),
            );
            if (group.every((_, j) => noCrowding(rows, span.at + j, rule, false)) && tryPassage())
              return true;
            rows.splice(span.at, group.length, ...group);
          }
        }
        return false;
      };
      if (switchTrill() || revoice() || revoice(true)) continue;
    }
    const retryAround = (from: number, to: number) => {
      if (!refine) return false;
      const locked = new Set<number>();
      for (let j = from - 2; j < to + 2; j++) locked.add(j);
      for (const span of spans) {
        for (let j = span.at; j < span.end; j++) locked.add(j);
      }
      const backup = rows.slice();
      const trial = refine(
        rows.map((r, j) => ({
          ...r,
          isFixedPhrase: locked.has(j),
        })),
      );
      for (const [j, r] of trial.entries()) {
        if (!locked.has(j)) rows[j] = r;
      }
      if (tryPassage()) return true;
      rows.splice(0, backup.length, ...backup);
      return false;
    };
    const sustain = () => {
      for (const i of [at - 1, end, at - 2, end + 1]) {
        const old = rows[i];
        if (old?.width !== 1 || options.anchoredHolds?.has(old.timeMs)) continue;
        const hold = old.fixed[0];
        const side = (lane: number) => Math.sign(2 * lane - rule.k + 1);
        const hand = side(old.grip.center);
        if (!hand) continue;
        for (const g of rule.shapes[1] ?? []) {
          if (g.mask === old.grip.mask || side(g.center) !== hand) continue;
          const alternative = changeKeys(old, g, rule.k);
          if (hold?.type === 'hold') {
            const n = {
              ...hold,
              lane: g.center,
            };
            if (
              rows.some(
                (p) =>
                  p.timeMs > n.timeMs &&
                  p.timeMs < n.endTimeMs + Math.max(260, rule.key) &&
                  p.grip.mask & g.mask,
              )
            )
              continue;
            rows[i] = {
              ...alternative,
              fixed: [n],
            };
          } else rows[i] = alternative;
          const isUnderHold =
            options.isFixedRhythm &&
            !old.hasHold &&
            rule.holds.some((h) => h.timeMs < old.timeMs && h.endTimeMs > old.timeMs);
          const validRule = isUnderHold
            ? {
                ...rule,
                holds: rule.holds.filter(
                  (h) =>
                    h.timeMs >= old.timeMs ||
                    h.endTimeMs <= old.timeMs ||
                    !!(g.mask & (1 << h.lane)),
                ),
              }
            : rule;
          if (noCrowding(rows, i, validRule, false) && (tryPassage() || retryAround(at, end))) {
            if (hold?.type === 'hold') {
              const n = rows[i].fixed[0];
              const index = rule.holds.findIndex(
                (h) => h.timeMs === hold.timeMs && h.lane === hold.lane,
              );
              if (index >= 0 && n?.type === 'hold') rule.holds[index] = n;
            }
            return true;
          }
        }
        rows[i] = old;
      }
      return false;
    };
    if (refine && sustain()) continue;
    if (refine) {
      const salvage = () => {
        const locked = new Set<number>();
        for (const span of spans) {
          for (let j = span.at - 2; j < span.end + 2; j++) locked.add(j);
        }
        for (const i of [at - 1, end, at - 2, end + 1]) {
          const a = rows[i];
          if (
            !a ||
            a.hasHold ||
            spans.some((m) => m.at <= i && m.end > i) ||
            rule.holds.some((h) => h.timeMs < a.timeMs && h.endTimeMs > a.timeMs)
          )
            continue;
          const copy = rows.slice();
          for (const g of rule.shapes[a.width] ?? []) {
            if (a.grip.mask === g.mask || (rule.simple && Math.max(g.left, g.right) > 1)) continue;
            rows[i] = changeKeys(a, g, rule.k);
            if (noCrowding(rows, i, rule, false)) {
              const fresh = refine(
                rows.map((r, j) =>
                  locked.has(j)
                    ? {
                        ...r,
                        isFixedPhrase: true,
                      }
                    : r,
                ),
              );
              for (const [j, r] of fresh.entries()) {
                if (!locked.has(j)) rows[j] = r;
              }
              if (tryPassage()) return true;
            }
            rows.splice(0, copy.length, ...copy);
          }
        }
        return false;
      };
      if (salvage()) continue;
    }
    let isResolved = false;
    const group = rows.slice(at, end);
    if (group.some((r) => r.hasHold)) {
      if (rule.isFinal && changeBoundary(false, true)) continue;
      break;
    }
    const keys = phrase.kind === 'alternation' && width > 0 ? (rule.shapes[width] ?? []) : [];
    for (const a of keys) {
      for (const b of keys) {
        if (a.mask & b.mask || (width === 1 && a.left === b.left)) continue;
        const line = group.map((r, j) => changeKeys(r, j % 2 ? b : a, rule.k));
        rows.splice(at, line.length, ...line);
        if (
          line.every((_, j) => noCrowding(rows, at + j, rule, false)) &&
          (tryPassage() || changeBoundary(false) || retryAround(at, end))
        ) {
          isResolved = true;
          break;
        }
        rows.splice(at, group.length, ...group);
      }
      if (isResolved) break;
    }
    if (!isResolved && rule.isFinal) isResolved = changeBoundary(false, true);
    if (!isResolved && (options.isFixedRhythm || !changeBoundary(true))) break;
  }
  spans.forEach((p) => seen.add(p.signature));
  library.trills.set(prefix, seen);
  return bad.length;
}
