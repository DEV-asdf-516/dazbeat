import { hasElapsed } from '../../../src/time.js';
import { getDistance } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import { editable, noCrowding, voices, quality, type Limits } from './stageEdits.js';
import { changeKeys, type Strike } from './stagePatterns.js';

function strengthenRuns(rows: Strike[], rule: Limits) {
  const last = rows.length - 1;
  let recent = -Infinity;
  for (let i = 0; i < last;) {
    const r = requireDefined(rows[i], 'Missing run start');
    let j = i + 1;
    while (j <= last) {
      const a = requireDefined(rows[j - 1], 'Missing beat'),
        b = requireDefined(rows[j], 'Missing beat');
      const gap = b.timeMs - a.timeMs;
      const average = (a.timeMs - r.timeMs) / Math.max(1, j - i - 1);
      if (gap > (a.sound.event.beatIntervalMs ?? 480) * 0.3 || !!(a.grip.mask & b.grip.mask)) break;
      if (j > i + 1 && getDistance(gap, average) > Math.max(23, average * 0.21)) break;
      j++;
    }
    if (j - i >= 8 && r.timeMs - recent >= 7200) {
      const segment = rows.slice(i, j);
      let count = segment.filter((x) => x.width >= 2).length;
      const hasHand = segment.some((x) => x.width >= 3);
      const canPunch = segment
        .map((q, index) => ({
          q,
          index,
          score: quality(q.sound),
        }))
        .filter(
          (x) =>
            x.q.width === 1 &&
            editable(rows, i + x.index) &&
            voices(x.q.sound).size >= 2 &&
            x.score > 1.15,
        )
        .sort((a, b) => b.score - a.score);
      for (const { q, index } of canPunch) {
        if (count >= 2 || (!hasHand && count === 0 && canPunch.length < 2)) break;
        const pos = i + index;
        if ([rows[pos - 1], rows[pos + 1]].some((x) => x && x.width >= 2)) continue;
        const choices = (rule.shapes[2] ?? [])
          .filter((g) => g.left === 1 && !!(g.mask & q.grip.mask))
          .sort((a, b) => b.span - a.span);
        for (const g of choices) {
          rows[pos] = changeKeys(q, g, rule.k);
          if (noCrowding(rows, pos, rule, true)) {
            count++;
            recent = q.timeMs;
            break;
          }
          rows[pos] = q;
        }
      }
    }
    i = Math.max(i + 1, j - 1);
  }
}

function rearticulate(rows: Strike[], rule: Limits, steps: readonly boolean[]) {
  const fast = (i: number) => steps[i] === true;
  const pairs = rows.filter((_, i) => fast(i)).length;
  const isQuiet = pairs < rows.length * 0.43 || rows.length < 145;
  if (!isQuiet) return;
  const played = new Set<number>();
  for (const length of [3, 2]) {
    const options = [];
    for (let start = 0; start <= rows.length - length; start++) {
      const group = rows.slice(start, start + length);
      const a = requireDefined(group[0], 'Missing echo');
      const end = requireDefined(group.at(-1), 'Missing reply');
      if (
        group.some(
          (q, j) =>
            q.width > 2 ||
            q.isFixedPhrase ||
            (j > 0 &&
              (!fast(start + j - 1) ||
                q.timeMs - (group[j - 1]?.timeMs ?? 0) < (length === 3 ? 225 : rule.key))),
        )
      )
        continue;
      if (group.slice(0, -1).some((q) => q.hasHold)) continue;
      if (group.some((q, j) => !q.hasHold && !editable(rows, start + j))) continue;
      if (group.some((q) => Array.from(played).some((t) => getDistance(q.timeMs, t) < 6000)))
        continue;
      if (group.some((q) => q.width > 1) && length === 3) continue;
      if (group.reduce((mask, q) => mask & q.grip.mask, a.grip.mask)) continue;
      const overlap = a.sound.attacks.filter(
        (v) =>
          v.voice !== 'mix' &&
          v.voice !== 'hat' &&
          v.voice !== 'cymbal' &&
          v.audibilityDb >= -20 &&
          group
            .slice(1)
            .every((q) =>
              q.sound.attacks.some(
                (w) =>
                  w.voice === v.voice &&
                  w.confidence >= 0.39 &&
                  w.audibilityDb >= -20 &&
                  (w.pitchMidi === null ||
                    v.pitchMidi === null ||
                    getDistance(w.pitchMidi, v.pitchMidi) <= 2),
              ),
            ),
      );
      const isSameLayer =
        a.sound.touch?.layer !== undefined &&
        group.every((q) => a.sound.touch?.layer === q.sound.touch?.layer);
      if (!overlap.length && !isSameLayer) continue;
      const score =
        Number(end.hasHold) * 2.5 +
        overlap.length * 1.4 +
        Number(isSameLayer) +
        Number(a.sound.event.isAccent) +
        Number(end.sound.event.isAccent) +
        a.sound.power * 0.45;
      options.push({
        start,
        group,
        score,
      });
    }
    const ranked = options.sort((a, b) => b.score - a.score);
    for (const { group, start } of ranked) {
      const end = requireDefined(group.at(-1), 'Missing echo tail');
      let mask = end.grip.mask;
      if (end.hasHold)
        mask = end.fixed.filter((q) => q.type === 'hold').reduce((n, q) => n | (1 << q.lane), 0);
      const prev = rows[start - 1],
        next = rows[start + length];
      const choices = (rule.shapes[1] ?? []).filter((g) => (g.mask & mask) !== 0);
      let isAccepted = false;
      for (const g of choices) {
        if (
          (prev && g.mask & prev.grip.mask && end.timeMs - prev.timeMs < length * 340) ||
          (next && g.mask & next.grip.mask && !hasElapsed(end.timeMs, next.timeMs, 335))
        )
          continue;
        const trial = group.map((q, i) => (i === length - 1 ? q : changeKeys(q, g, rule.k)));
        rows.splice(start, length, ...trial);
        if (trial.slice(0, -1).every((_, j) => noCrowding(rows, start + j, rule, false))) {
          isAccepted = true;
          played.add(end.timeMs);
          break;
        }
        rows.splice(start, length, ...group);
      }
      if (isAccepted) break;
    }
  }
}

export function accentLines(rows: Strike[], rule: Limits, steps: readonly boolean[]) {
  strengthenRuns(rows, rule);
  rearticulate(rows, rule, steps);
}
