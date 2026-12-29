import { playRun } from './stageRuns.js';
import { hearLines } from './stageGestures.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import {
  type Part,
  type Cue,
  track,
  clearWindow,
  replacePhrase,
  family,
  transcribe,
} from './stageListening.js';
import { type Strike, changeKeys } from './stagePatterns.js';

function peak(part: Part, q: Cue, hasFullBand: boolean) {
  const x = q.sound.touch;
  const { sound } = q;
  const distinct = new Set(
    q.parts.filter((a) => a.confidence >= 0.41 && a.audibilityDb >= -18).map((a) => a.voice),
  );
  const body =
    Number(distinct.has('vocal')) +
    Number(distinct.has('melody')) +
    Number(distinct.has('bass')) +
    Number(['kick', 'snare', 'tom'].some((v) => q.voices.has(v)));
  if (
    !q.isEnsemble ||
    distinct.size < 2 ||
    body < 2 ||
    sound.power < 1.07 ||
    sound.alignment < 0.38
  )
    return -Infinity;
  const position = sound.event.position;
  const isDownbeat = position.kind === 'grid' && position.division === 'downbeat';
  const hasAttack =
    hasFullBand ||
    q.isBurst ||
    sound.event.isAccent ||
    x?.isEntrance ||
    isDownbeat ||
    (x?.rise ?? 0) > 0.11;
  if (!hasAttack && sound.power < 1.58) return -Infinity;
  const neighbors = part.cues.filter((c) => getDistance(c.t, q.t) < Math.max(q.beat * 1.75, 680));
  const rank = neighbors.filter((c) => c.sound.power > sound.power + 0.001).length;
  if (rank > 1 || (rank === 1 && !hasAttack)) return -Infinity;
  const power =
    2 * Math.min(2.9, sound.power) +
    0.9 * sound.alignment +
    (x?.level ?? 0) +
    Math.max(0, x?.rise ?? 0) * 2;
  const hasTriad =
    sound.tones === 3 &&
    distinct.has('vocal') &&
    distinct.has('melody') &&
    sound.power >= 1.65 &&
    sound.alignment > 0.86;
  return (
    power +
    1.6 * Number(hasTriad) +
    0.45 * body +
    0.3 * Math.min(4, distinct.size) +
    Number(hasAttack) * 0.56 +
    Number(isDownbeat) * 0.36 +
    Number(x?.isEntrance) * 0.62 +
    Number(x?.isPeak) * 0.54 -
    rank * 0.82
  );
}

function target(rows: Strike[], index: number, q: Cue, part: Part, width: number) {
  const old = requireDefined(rows[index], 'Missing onset');
  const { rule } = part;
  const before = rows[index - 1],
    after = rows[index + 1];
  if (old.hasHold) return false;
  if (
    width >= 3 &&
    before?.width === 1 &&
    after?.width === 1 &&
    before.grip.mask === after.grip.mask
  )
    return false;
  const scored = (rule.shapes[width] ?? []).map((g) => {
    const overlap = (p?: Strike) =>
      p && getDistance(p.timeMs, q.t) < 290 && p.grip.mask & g.mask ? 1 : 0;
    const cost =
      getDistance(g.center / (rule.k - 1), q.color) * 2 +
      Number(!(g.mask & old.grip.mask)) * 1.1 +
      Number(g.mask === before?.grip.mask || g.mask === after?.grip.mask) * 1.2 +
      1.8 * (overlap(before) + overlap(after)) +
      Number(width > 1 && (!g.left || !g.right)) * 0.6;
    return {
      g,
      cost,
    };
  });
  for (const { g } of scored.sort((a, b) => a.cost - b.cost)) {
    if (width === 1 && (old.grip.mask & g.mask) === 0) continue;
    if (replacePhrase(rows, part, index, 1, [changeKeys(old, g, rule.k)])) return true;
  }
  return false;
}

export function voiceClimax(rows: Strike[], part: Part) {
  const { rule } = part;
  if (rule.simple) return;
  const fast = hearLines(rows, part);
  const order = part.cues.map((c) => c.sound.power).sort((a, b) => b - a);
  const threshold = order[Math.floor(order.length * 0.1)] ?? Infinity;
  const leading = order[Math.floor(order.length * 0.015)] ?? Infinity;
  const strongest = part.cues.reduce((v, q) => (q.isEnsemble ? Math.max(v, q.sound.power) : v), 0);
  const candidates = rows
    .flatMap((r, i) => {
      const q = part.lookup.get(r.timeMs);
      if (!q?.isEnsemble || r.hasHold) return [];
      const isApex = q.sound.power === strongest && q.sound.alignment >= 0.95;
      const isFullBand =
        isApex &&
        q.sound.power >= 1.55 &&
        q.voices.has('vocal') &&
        q.voices.has('melody') &&
        q.voices.has('bass') &&
        q.parts.some(
          (a) =>
            ['kick', 'snare', 'tom'].includes(a.voice) &&
            a.confidence >= 0.6 &&
            a.audibilityDb >= -14,
        );
      const isHarmonyPeak =
        isApex &&
        q.sound.tones === 3 &&
        q.parts.filter((a) => a.confidence >= 0.65 && a.audibilityDb >= -12).length >= 2;
      if (
        q.sound.power < threshold &&
        !(
          isFullBand &&
          rule.d === 'expert' &&
          rule.k === 6 &&
          !part.cues.some((c) => getDistance(c.t, q.t) <= q.beat && c.sound.power > q.sound.power)
        )
      )
        return [];
      const score = peak(part, q, isFullBand) + Number(isFullBand || isHarmonyPeak) * 1.15;
      const isExposed =
        isFullBand ||
        isHarmonyPeak ||
        (q.sound.tones === 3 && q.voices.size === 2) ||
        (q.voices.size >= 4 &&
          q.sound.alignment >= 0.82 &&
          ((q.sound.touch?.level ?? 0) >= 0.75 || fast.has(q.t))) ||
        q.sound.power >= leading ||
        r.width === 4;
      if (!isExposed && score < (rule.d === 'hard' ? 10.65 : 10.15)) return [];
      if (fast.has(q.t) && score < 8.1) return [];
      return [
        {
          q,
          i,
          score:
            score + Number(fast.has(q.t)) * 1.98 + Number(fast.has(q.t) && r.width === 3) * 0.48,
        },
      ];
    })
    .sort((a, b) => b.score - a.score);
  const previous = rows.filter((r) => r.width >= 3);
  const keep = new Set<number>();
  const rush = previous.length ? playRun(rows, part, threshold) : undefined;
  if (rush) {
    for (const original of previous)
      if (original.timeMs !== rush.t) part.removed.add(original.timeMs);
    keep.add(rush.t);
    track(part, 'climax', [rush], true);
  }
  const minimum = rule.d === 'hard' ? 9.2 : 9.05;
  const best = candidates[0]?.score ?? 0;
  for (const { q, i, score } of candidates.slice(0, 3)) {
    if (rush || !previous.length || score < minimum || score < best - 1.35) break;
    const old = rows[i];
    if (!old) continue;
    const width = old.width === 4 ? 4 : 3;
    const isFree =
      clearWindow(rows, part, i) ||
      (fast.has(q.t) &&
        !old.hasHold &&
        !part.rule.holds.some((n) => n.timeMs < q.t && n.endTimeMs > q.t));
    if (old.width >= 3 || (isFree && target(rows, i, q, part, width))) {
      keep.add(q.t);
      part.anchors.add(q.t);
      track(part, 'climax', [q], true);
      break;
    }
  }
  for (const [i, r] of rows.entries()) {
    if (r.width < 3 || keep.has(r.timeMs)) continue;
    const q = part.lookup.get(r.timeMs);
    if (r.hasHold) {
      const hold = r.fixed.find((n) => n.type === 'hold');
      const grip = rule.shapes[1]?.find(
        (g) => g.center === hold?.lane && g.left <= r.grip.left && g.right <= r.grip.right,
      );
      if (hold && grip)
        rows[i] = changeKeys(
          {
            ...r,
            fixed: [hold],
          },
          grip,
          rule.k,
        );
    } else if (!q || !target(rows, i, q, part, 1)) {
      const g = rule.shapes[1]?.find(
        (g) => !!(r.grip.mask & g.mask) && g.left <= r.grip.left && g.right <= r.grip.right,
      );
      if (g) rows[i] = changeKeys(r, g, rule.k);
    }
    part.removed.add(r.timeMs);
  }
}

export function refineDuets(rows: Strike[], part: Part) {
  const { rule } = part;
  if (rule.d === 'easy') return;
  const retained = new Set<number>();
  for (const [i, r] of rows.entries()) {
    if (r.width !== 2) continue;
    const before = rows[i - 1],
      after = rows[i + 1];
    const shared = (p?: Strike) =>
      p &&
      getDistance(p.timeMs, r.timeMs) <= 0.55 * (r.sound.event.beatIntervalMs ?? 480) &&
      !!(p.grip.mask & r.grip.mask);
    if (shared(before) || shared(after)) retained.add(i);
    if (
      rows[i + 2]?.grip.mask === r.grip.mask &&
      after?.width === 2 &&
      after.grip.mask === rows[i + 3]?.grip.mask
    ) {
      for (let j = i; j <= i + 3; j++) retained.add(j);
    }
    if (
      after &&
      before &&
      Math.max(r.timeMs - before.timeMs, after.timeMs - r.timeMs) <=
        0.31 * (r.sound.event.beatIntervalMs ?? 480)
    )
      retained.add(i);
  }
  const ordered = rows
    .flatMap((r, i) => {
      if (r.width !== 2 || !clearWindow(rows, part, i) || retained.has(i)) return [];
      const q = part.lookup.get(r.timeMs);
      if (!q) return [];
      const x = q.sound.touch;
      const strength =
        0.84 * q.salience +
        Number(q.voices.has('vocal') && q.voices.has('melody')) * 0.52 +
        Number(q.voices.has('bass') && q.voices.has('kick')) * 0.73 +
        Number(x?.isBoundary) * 0.42 +
        Number(q.voices.size > 2) * 0.35;
      return [
        {
          i,
          q,
          strength,
        },
      ];
    })
    .sort((a, b) => a.strength - b.strength);
  const count = rows.filter((r) => r.width === 2).length;
  const maximum = Math.floor(count * (rule.simple ? 0.085 : 0.116));
  let gone = 0;
  for (const { i, q, strength } of ordered) {
    if (gone >= maximum || strength > (rule.simple ? 4.6 : 4.9)) break;
    if (target(rows, i, q, part, 1)) gone++;
  }
}

function closeness(a: Cue | undefined, b: Cue | undefined) {
  if (!a || !b) return 0;
  if (family(a) !== family(b)) return a.isBurst || b.isBurst ? 0.48 : 0;
  return 0.44 + 0.51 * Number(a.pitch !== null && b.pitch !== null && a.pitch !== b.pitch);
}

export function listenForReplies(rows: Strike[], part: Part) {
  const { rule, lookup } = part;
  const played = new Set(rows.map((r) => r.timeMs));
  const options = [];
  for (const [i, r] of rows.entries()) {
    if (r.width !== 1 || !clearWindow(rows, part, i) || part.removed.has(r.timeMs)) continue;
    const a = rows[i - 1],
      b = rows[i + 1];
    if (!a || !b || a.hasHold || b.hasHold || a.width >= 3 || b.width >= 3) continue;
    const q = lookup.get(r.timeMs);
    const earlier = lookup.get(a.timeMs),
      later = lookup.get(b.timeMs);
    if (q?.isBurst || q?.sound.touch?.isEntrance) continue;
    if (
      q?.parts.some(
        (a) =>
          (a.voice === 'kick' || a.voice === 'snare' || a.voice === 'tom') &&
          a.confidence >= 0.56 &&
          a.audibilityDb >= -14,
      )
    )
      continue;
    if (!rule.simple && q && q.pitch !== null && q.sound.power > 1.05) continue;
    if (!rule.simple && Math.min(r.timeMs - a.timeMs, b.timeMs - r.timeMs) < 215) continue;
    const score = (c: Cue | undefined) => {
      if (!c) return 0;
      const t = c.sound.touch;
      return (
        c.salience +
        closeness(earlier, c) +
        closeness(c, later) +
        Number(t?.part === family(c)) * 0.65 +
        Number(
          (rule.k === 4 && family(c) === 'drums') ||
            (rule.k === 5 && c.voices.has('bass')) ||
            (rule.k === 6 && c.pitch !== null),
        ) *
          0.48 +
        Number(c.sustained.length > 0) * 0.8
      );
    };
    const prior = score(q);
    if (prior > 5.6) continue;
    const near = Math.max(rule.min, rule.simple ? 0 : 150);
    for (const c of part.cues) {
      if (!isInRange(c.t, a.timeMs + near, b.timeMs - near) || played.has(c.t)) continue;
      const gap = getDistance(c.t, r.timeMs);
      if (
        !isInRange(gap, Math.max(100, rule.min * 0.5), Math.max(600, c.beat)) ||
        c.sound.power < 0.51 ||
        c.sound.alignment < 0.25
      )
        continue;
      const gain = score(c) - prior;
      if (gain < (rule.simple ? 0.58 : 1.28)) continue;
      options.push({
        i,
        c,
        gain,
      });
    }
  }
  const edits = new Set<number>();
  for (const { i, c } of options.sort((a, b) => b.gain - a.gain)) {
    if (edits.has(i) || edits.has(i - 1) || edits.has(i + 1)) continue;
    const choices = (rule.shapes[1] ?? []).map((g) => {
      const distance = getDistance(g.center / (rule.k - 1), c.color);
      const cost =
        distance +
        0.22 *
          (Number(rows[i - 1]?.grip.mask === g.mask) + Number(rows[i + 1]?.grip.mask === g.mask));
      return {
        g,
        cost,
      };
    });
    for (const { g } of choices.sort((a, b) => a.cost - b.cost)) {
      if (!replacePhrase(rows, part, i, 1, [transcribe(c, g, rule)])) continue;
      edits.add(i);
      track(part, 'answer', [c], false);
      break;
    }
  }
}

export function balanceDuets(rows: Strike[], part: Part) {
  const base = part.initial;
  const count = base.filter((r) => r.width === 2).length;
  const maximum = Math.floor(count * Math.min(1, rows.length / Math.max(1, base.length)));
  let excess = rows.filter((r) => r.width === 2).length - maximum;
  if (excess <= 0) return false;
  const found = rows
    .flatMap((r, i) => {
      if (r.width !== 2 || r.hasHold) return [];
      const q = part.lookup.get(r.timeMs);
      if (!q) return [];
      const hasSharedKey = [rows[i - 1], rows[i + 1]].some(
        (p) => p && p.grip.mask & r.grip.mask && getDistance(q.t, p.timeMs) < 305,
      );
      const score =
        q.salience +
        8 * Number(hasSharedKey) +
        24 * Number(r.isFixedPhrase) +
        35 * Number(part.anchors.has(q.t));
      return [
        {
          i,
          q,
          score,
        },
      ];
    })
    .sort((a, b) => a.score - b.score);
  let isChanged = false;
  for (const { i, q } of found) {
    if (excess <= 0) break;
    if (!target(rows, i, q, part, 1)) continue;
    isChanged = true;
    part.rule.solos.add(q.t);
    excess--;
  }
  return isChanged;
}

export function phraseAccents(rows: Strike[], part: Part) {
  const { rule } = part;
  let single = 1;
  for (const [i, q] of rows.entries()) {
    const a = rows[i - 1];
    if (!a || a.hasHold || q.hasHold || q.width > 1 || a.width > 1) {
      single = 1;
      continue;
    }
    const gap = q.timeMs - a.timeMs;
    const durationMs = a.timeMs - (rows[i - single]?.timeMs ?? a.timeMs);
    const mean = durationMs / Math.max(1, single - 1);
    single = single > 1 && getDistance(gap, mean) > Math.max(18, 0.13 * gap) ? 2 : single + 1;
    if (single < 22) continue;
    const options = rows
      .slice(i - 19, i - 3)
      .flatMap((r, j) => {
        const c = part.lookup.get(r.timeMs);
        if (!c?.hasChord || part.anchors.has(c.t) || rule.solos.has(c.t) || r.hasHold) return [];
        if (c.sound.power < 0.72 || c.sound.alignment < 0.35) return [];
        return [
          {
            at: i - 19 + j,
            cue: c,
          },
        ];
      })
      .sort((x, y) => y.cue.salience - x.cue.salience);
    for (const { at, cue } of options) {
      if (!target(rows, at, cue, part, 2)) continue;
      const row = rows[at];
      if (row)
        rows[at] = {
          ...row,
          isFixedPhrase: true,
        };
      track(part, 'phrase accent', [cue], true);
      single = i - at;
      break;
    }
  }
}
