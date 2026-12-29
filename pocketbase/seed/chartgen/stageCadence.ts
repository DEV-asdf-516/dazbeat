import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { onBeat, type Sound } from './stageSound.js';
import { measureGaps, readPatterns, shortLoops, type Strike } from './stagePatterns.js';
import { choices, editable, quality, voices, type Options } from './stageEdits.js';

function breathe(rows: Strike[], mode: number) {
  const spacing = mode === 1 ? 0.927 : 0.868;
  const base = rows.length;
  const out = rows.slice();
  const early = rows.map((r) => ({
    r,
    value: quality(r.sound) + Number(r.sound.touch?.isBoundary) * 0.75,
  }));
  early.sort((a, b) => a.value - b.value);
  for (const { r } of early) {
    if (r.hasHold || r.width !== 1 || quality(r.sound) > 4.25) continue;
    const i = out.indexOf(r);
    const left = out[i - 1],
      right = out[i + 1];
    if (!left || !right) continue;
    const near = Math.min(r.timeMs - left.timeMs, right.timeMs - r.timeMs);
    const far = right.timeMs - left.timeMs;
    if (far > (mode === 1 ? 1250 : 1775) || near > 640) continue;
    out.splice(i, 1);
    if (out.length <= base * spacing) break;
  }
  return measureGaps(out);
}

function varyAttacks(input: Strike[], options: Options, mode: number) {
  const rows = input.slice();
  const { sounds, rule } = options;
  const min = rule.min;
  const alternatives = sounds.filter(
    (s) => s.power >= 0.44 && voices(s).size && s.alignment > 0.28,
  );
  let changed = 0;
  for (let i = 1; i < rows.length - 1; i++) {
    const r = rows[i],
      left = rows[i - 1],
      right = rows[i + 1];
    if (!r || !left || !right || r.hasHold || quality(r.sound) > 3.83) continue;
    const a = r.timeMs - left.timeMs,
      b = right.timeMs - r.timeMs;
    const combined = right.timeMs - left.timeMs;
    if (
      mode % 2 === 1 &&
      Math.max(a, b) < 675 &&
      Math.min(a, b) < 510 &&
      combined < 1250 &&
      changed < input.length * 0.155
    ) {
      rows.splice(i, 1);
      changed++;
      continue;
    }
    if ((i + mode) % 3 === 0) continue;

    const split = 0.5 * (left.timeMs + right.timeMs);
    const sync = mode % 3 === 0 ? 0.34 : 0.5;
    const off = split + combined * (sync - 0.5);
    const score = (s: Sound) => quality(s) - getDistance(s.timeMs, off) / 175;
    const next = alternatives
      .filter(
        (s) =>
          isInRange(s.timeMs, left.timeMs + min, right.timeMs - min) &&
          getDistance(s.timeMs, r.timeMs) > 155,
      )
      .sort((x, y) => score(y) - score(x))[0];
    if (!next || quality(next) + 1.62 < quality(r.sound)) continue;
    const chosen = choices(rows, i, next, 1, rule, false);
    if (chosen) rows[i] = chosen;
  }
  return measureGaps(rows);
}

export function rhythm(initial: Strike[], options: Options, mode: number) {
  let rows = initial;
  if (mode === 1 || mode === 2) rows = breathe(initial, mode);
  if (mode >= 3) rows = varyAttacks(initial, options, mode);
  const { rule, prefix, library, sounds } = options;
  const original = initial.length;
  const available = sounds.filter(
    (s) =>
      s.power >= 0.4 &&
      voices(s).size &&
      (s.alignment >= 0.28 || s.event.isAccent || onBeat(s.event)),
  );
  const base = new Set(rows.map((r) => r.timeMs));
  for (let pass = 0; pass < original / 3; pass++) {
    const trace = readPatterns(library, prefix, 'rhythm', rows);
    const loop = shortLoops(rows, 'width');
    const oldCost = trace.cost + loop.cost;
    if (!oldCost) break;
    const weights = rows.map(() => 0);
    if (trace.cost) trace.focus(weights);
    if (loop.cost) loop.focus(weights);
    const order = weights
      .map((v, i) => ({
        v,
        i,
      }))
      .filter((x) => x.v > 0)
      .sort((a, b) => b.v - a.v);
    let best = oldCost;
    let result: Strike[] | undefined;
    let tests = 0;
    for (const { i } of order) {
      const r = requireDefined(rows[i], 'Missing strike');
      if (!editable(rows, i) || r.width >= 3) continue;
      const first = rows[i - 1];
      const last = rows[i + 1];
      if (!first || !last) continue;
      const a = first.timeMs,
        b = last.timeMs;
      const offer = (omit: number, replace: Strike | undefined, penalty: number) => {
        const next = measureGaps([
          ...rows.slice(0, i),
          ...(replace ? [replace] : []),
          ...rows.slice(i + omit),
        ]);
        tests++;
        const cost =
          readPatterns(library, prefix, 'rhythm', next).cost + shortLoops(next, 'width').cost;
        const value = cost + penalty * Math.min(1, oldCost / 120 + 0.2);
        if (value < best && cost < oldCost) {
          best = value;
          result = next;
        }
      };
      const isStrongAttack =
        rule.isFinal &&
        r.sound.attacks.some(
          (a) =>
            (a.voice === 'kick' ||
              a.voice === 'snare' ||
              a.voice === 'tom' ||
              a.voice === 'bass') &&
            a.confidence >= 0.43 &&
            a.audibilityDb >= -17,
        );
      const score = quality(r.sound) + (isStrongAttack ? 2.45 : 0);
      if (r.width === 2) {
        const alt = choices(rows, i, r.sound, 1, rule, false);
        if (alt) offer(1, alt, score * 0.72 + 0.33);
      } else if (
        rule.d !== 'easy' &&
        voices(r.sound).size >= 2 &&
        score >= 1.16 &&
        (!rule.simple ||
          (isInRange(r.timeMs, a + 280, b - 280) && first.width === 1 && last.width === 1))
      ) {
        const alt = choices(rows, i, r.sound, 2, rule, false);
        if (alt) offer(1, alt, Math.max(0.12, 2.86 - score));
      }
      if (
        r.width === 1 &&
        rows.length > original * (mode === 0 ? 0.879 : 0.785) &&
        b - a <= Math.max(rule.simple ? 1750 : 930, (r.sound.event.beatIntervalMs ?? 440) * 2.65) &&
        score < 4.1
      ) {
        offer(1, undefined, 0.9 + score * 1.12 + Math.max(0, original - rows.length) * 0.34);
      }
      if (rule.simple || rule.isFinal) {
        for (const s of available) {
          if (!isInRange(s.timeMs, a + rule.min, b - rule.min) || base.has(s.timeMs)) continue;
          const scoreNew = quality(s);
          if (!rule.simple) {
            if (rule.holds.some((h) => h.timeMs < s.timeMs && h.endTimeMs + 150 > s.timeMs))
              continue;
            if (scoreNew < 1.45 || s.timeMs + rule.min > r.timeMs) continue;
            const alt = choices(rows, i, s, 1, rule, true);
            if (alt) offer(0, alt, Math.max(0.3, 3.25 - scoreNew));
            continue;
          }
          if (
            r.width === 1 &&
            score < 4.1 &&
            scoreNew >= score - 1.8 &&
            getDistance(s.timeMs, r.timeMs) >= rule.min * 0.52
          ) {
            const alt = choices(rows, i, s, 1, rule, false);
            if (alt) offer(1, alt, Math.max(0.15, 0.68 + score - scoreNew));
          }
          if (rows.length < original * 1.1 && scoreNew >= 1.18 && s.timeMs + rule.min <= r.timeMs) {
            const alt = choices(rows, i, s, 1, rule, true);
            if (alt)
              offer(
                0,
                alt,
                Math.max(0.2, 2.54 - scoreNew) + Math.max(0, rows.length - original) * 0.38,
              );
          }
        }
      }
      if (result && tests >= 16) break;
    }
    if (!result) break;
    rows = result;
  }
  return rows;
}

export function separateAccents(rows: Strike[], options: Options) {
  const { rule, library, prefix } = options;
  if (rule.d === 'easy') return;
  let rhythmTrace = readPatterns(library, prefix, 'rhythm', rows);
  if (rhythmTrace.cost) return;
  for (let pass = 0; pass < Math.ceil(rows.length / 44); pass++) {
    const chain = shortLoops(rows, 'width');
    if (chain.hits <= rows.length * 0.008) break;
    const weights = rows.map(() => 0);
    chain.focus(weights);
    let best = 0;
    let winner: Strike | undefined;
    let index = -1;
    for (const [i, r] of rows.entries()) {
      if (!weights[i] || r.width > 2 || !editable(rows, i)) continue;
      const score = quality(r.sound);
      const isSolo = r.width === 1;
      if (isSolo && (voices(r.sound).size < 2 || score < 1.65 || rule.simple)) continue;
      if (!isSolo && (r.sound.touch?.isEntrance || score > 3.44)) continue;
      const alt = choices(rows, i, r.sound, isSolo ? 2 : 1, rule, false);
      if (!alt) continue;
      rows[i] = alt;
      const gain = -chain.delta(i, i);
      if (gain > 0 && rhythmTrace.delta(i, i) < 1.1) {
        const value = gain + 0.045 * (isSolo ? score : 2.58 - score);
        if (value > best) {
          best = value;
          winner = alt;
          index = i;
        }
      }
      rows[i] = r;
    }
    if (!winner) break;
    const old = requireDefined(rows[index], 'Missing accent');
    rows[index] = winner;
    const trace = readPatterns(library, prefix, 'rhythm', rows);
    if (trace.cost) {
      rows[index] = old;
      break;
    }
    rhythmTrace = trace;
  }
}

export function reworkBar(rows: Strike[], options: Options) {
  const { library, prefix, rule, sounds } = options;
  const rhythmIndex = readPatterns(library, prefix, 'rhythm', rows);
  const weights = rows.map(() => 0);
  rhythmIndex.focus(weights);
  const melody = sounds.filter((s) => voices(s).size && quality(s) >= 1.4);
  const order = weights
    .map((weight, i) => ({
      weight,
      i,
    }))
    .sort((a, b) => b.weight - a.weight);
  const trials: Strike[][] = [];
  for (const { i, weight } of order) {
    const r = rows[i],
      before = rows[i - 1],
      after = rows[i + 1];
    if (!weight || !r || !before || !after || !editable(rows, i)) continue;
    if (r.width > 1 && r.width < 4) {
      const alt = choices(rows, i, r.sound, r.width - 1, rule, false);
      if (alt) trials.push(rows.with(i, alt));
    }
    if (quality(r.sound) > 4.34 || r.width !== 1) continue;
    if (after.timeMs - before.timeMs < (rule.simple ? 1790 : 1050))
      trials.push(rows.filter((_, p) => p !== i));
    if (!rule.simple) continue;
    for (const s of melody) {
      if (
        !isInRange(s.timeMs, before.timeMs + rule.min, after.timeMs - rule.min) ||
        getDistance(r.timeMs, s.timeMs) < 145
      )
        continue;
      const alt = choices(rows, i, s, 1, rule, false);
      if (alt) trials.push(rows.with(i, alt));
    }
  }
  for (const trial of trials.slice(0, 70)) {
    const next = rhythm(measureGaps(trial), options, 0);
    if (!readPatterns(library, prefix, 'rhythm', next).cost && !shortLoops(next, 'width').cost)
      return next;
  }
  return rows;
}
