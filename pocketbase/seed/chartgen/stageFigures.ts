import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import { editable, noCrowding, voices, type Limits } from './stageEdits.js';
import { changeKeys, type Fingering, type Strike } from './stagePatterns.js';

type Kind = 'trill' | 'dyads' | 'sweep' | 'bass' | 'pickup';
interface Offer {
  kind: Kind;
  at: number;
  length: number;
  score: number;
}
function voiceSet(r: Strike) {
  const parts = new Set<string>();
  for (const a of r.sound.attacks) {
    if (
      a.voice === 'mix' ||
      a.confidence < 0.39 ||
      a.audibilityDb < -19 ||
      getDistance(a.timeMs, r.timeMs) > 40
    )
      continue;
    if (a.pitchMidi !== null) parts.add(a.voice + String(Math.round(a.pitchMidi)));
    else if (a.voice !== 'hat' && a.voice !== 'cymbal') parts.add(a.voice);
  }
  return parts;
}

function listen(rows: readonly Strike[], rule: Limits) {
  const proposals: Offer[] = [];
  const playable = rows.map((r, i) => r.width <= 2 && editable(rows, i));
  const pitches = rows.map(voiceSet);
  const parts = rows.map((r) => voices(r.sound));
  const canPair = rows.map(
    (r, i) =>
      r.width === 2 ||
      (parts[i]?.size ?? 0) >= 2 ||
      (!!r.sound.hasHarmony && parts[i]?.has('melody') === true),
  );
  const echo = (i: number, j: number) => {
    const a = pitches[i],
      b = pitches[j];
    if (!a || !b) return false;
    for (const key of a) if (b.has(key)) return true;
    return false;
  };
  const next = (i: number) => (rows[i + 1]?.timeMs ?? Infinity) - (rows[i]?.timeMs ?? 0);
  const connected = (i: number) =>
    next(i) <= Math.min(360, (rows[i]?.sound.event.beatIntervalMs ?? 480) * 0.55);
  const accent = (r: Strike) =>
    Number(r.sound.event.isAccent) +
    Math.min(1.6, r.sound.power) +
    Number(r.sound.touch?.isPeak) * 0.58;
  for (const [i, r] of rows.entries()) {
    if (!playable[i] || !connected(i)) continue;
    const after = rows[i + 1];
    if (
      r.width === 1 &&
      after?.hasHold &&
      next(i) >= rule.key &&
      (echo(i, i + 1) || r.sound.touch?.layer === after.sound.touch?.layer)
    ) {
      proposals.push({
        kind: 'pickup',
        at: i,
        length: 1,
        score: 5 + Number(echo(i, i + 1)),
      });
    }
    const span = rows.slice(i, i + 8);
    let length = 1;
    while (length < span.length && playable[i + length] && connected(i + length - 1)) {
      if (length >= 2 && next(i + length - 2) + next(i + length - 1) < rule.key) break;
      length++;
    }
    if (length < 3) continue;
    if (Math.min(next(i), next(i + 1)) >= (rule.d === 'hard' ? 229 : 205)) {
      const isSame = Array.from(pitches[i] ?? []).some(
        (p) => pitches[i + 1]?.has(p) && pitches[i + 2]?.has(p),
      );
      const isPresent = Array.from(parts[i] ?? []).some(
        (p) => p !== 'cymbal' && p !== 'hat' && parts[i + 1]?.has(p) && parts[i + 2]?.has(p),
      );
      const steps = span.slice(0, 3);
      const chords = steps.filter((_, j) => canPair[i + j]).length;
      if (
        (isSame || (isPresent && rule.d === 'expert')) &&
        chords >= 2 &&
        getDistance(next(i), next(i + 1)) <= 65
      ) {
        proposals.push({
          kind: 'bass',
          at: i,
          length: 3,
          score: 2.4 + Number(isSame) * 2.7 + 0.56 * chords + Number(parts[i]?.has('bass')),
        });
      }
    }
    if (length < 4) continue;
    const rating = (count: number) => {
      let returning = 0,
        exchange = 0,
        uneven = 0,
        common = 0;
      for (let j = 1; j < count; j++) {
        const a = span[j - 1],
          b = span[j];
        if (!a || !b) continue;
        if (a.sound.touch?.layer !== b.sound.touch?.layer) exchange++;
        if (echo(i + j - 1, i + j)) common++;
        if (j > 1 && echo(i + j, i + j - 2)) returning++;
        if (
          j > 1 &&
          getDistance(next(i + j - 1), next(i + j - 2)) > Math.max(26, next(i + j - 1) * 0.22)
        )
          uneven++;
      }
      return (
        2.15 + 0.87 * returning + 0.62 * exchange - 0.19 * common - 0.49 * uneven + 0.42 * accent(r)
      );
    };
    const first = next(i);
    const x = r.sound.touch;
    const pulse = (x?.drums ?? 0) + (x?.bass ?? 0);
    const phrase = x?.shape;
    const isAnswer = phrase === 'response' || phrase === 'pulse' || phrase === 'swing';
    const isChord = x?.isBoundary || x?.isEntrance || phrase === 'swell';
    if (
      canPair.slice(i, i + 4).every(Boolean) &&
      first >= 125 &&
      span.slice(1, 4).every((_, j) => next(i + j) >= 125)
    ) {
      const dyads = span.slice(0, 4).filter((q) => q.width === 2).length;
      const score = rating(4) + dyads * 0.49;
      const threshold = (rule.d === 'hard' ? 6.35 : 5.58) + Number(!isChord) * 0.36 - 0.65 * pulse;
      if (score >= threshold && dyads >= (rule.d === 'hard' ? 2 : 1))
        proposals.push({
          kind: 'dyads',
          at: i,
          length: 4,
          score,
        });
    }
    if (length >= 5) {
      const score = rating(5);
      const pairs = span.slice(0, 5).filter((q) => q.width === 2).length;
      const isExtended = length >= 6 && span[5]?.width === 1 && score >= 5.4 && echo(i + 3, i + 5);
      if (pairs <= 1 && score >= (isAnswer ? 3.05 : 3.65))
        proposals.push({
          kind: 'trill',
          at: i,
          length: isExtended ? 6 : 5,
          score: score + 0.52 - pairs * 0.83,
        });
    }
    if (length >= rule.k) {
      const run = span.slice(0, rule.k);
      const shape = (q: Strike) => q.sound.touch?.register ?? q.sound.touch?.point ?? 0.5;
      let motion = 0;
      for (let j = 1; j < run.length; j++) {
        const q = run[j],
          p = run[j - 1];
        if (q && p && getDistance(shape(q), shape(p)) > 0.05)
          motion += Math.sign(shape(q) - shape(p));
      }
      const last = requireDefined(run.at(-1), 'Missing run');
      const rise = accent(last) - accent(r);
      const dyads = run.filter((q) => q.width > 1).length;
      if (dyads <= 1 && (Math.abs(motion) >= 2 || Math.abs(rise) > 1.14)) {
        const score =
          2.34 +
          Math.abs(motion) * 0.64 +
          Math.abs(rise) +
          Number(!!r.sound.touch?.isBoundary) -
          dyads * 0.5;
        proposals.push({
          kind: 'sweep',
          at: i,
          length: rule.k,
          score,
        });
      }
    }
  }
  return {
    proposals,
    canPair,
  };
}

function routes(
  group: Strike[],
  kind: Kind,
  rule: Limits,
  pairs: boolean[],
  following: Strike | undefined,
) {
  const singles = rule.shapes[1] ?? [];
  const doubles = rule.shapes[2] ?? [];
  const paths: Fingering[][] = [];
  const fromLanes = (keys: number[]) => {
    const line = keys.map((k) => singles.find((g) => g.mask === 1 << k));
    if (line.every((g) => g !== undefined)) paths.push(line);
  };
  switch (kind) {
    case 'pickup':
      for (const g of singles)
        if (following?.fixed.some((n) => n.type === 'hold' && n.lane === g.center)) paths.push([g]);
      break;
    case 'trill':
    case 'dyads': {
      const choices = kind === 'trill' ? singles : doubles;
      for (const a of choices)
        for (const b of choices) {
          if ((a.mask & b.mask) !== 0) continue;
          if (kind === 'trill' && a.left === b.left) continue;
          if (kind === 'dyads' && (a.left + b.left !== 2 || (rule.d === 'hard' && a.left !== 1)))
            continue;
          paths.push(group.map((_, j) => (j % 2 ? b : a)));
        }
      break;
    }
    case 'sweep': {
      const up = Array.from({ length: rule.k }, (_, i) => i);
      fromLanes(up);
      fromLanes(up.toReversed());
      if (rule.k === 4) {
        fromLanes([0, 2, 1, 3]);
        fromLanes([3, 1, 2, 0]);
      }
      break;
    }
    case 'bass': {
      const decorated = group
        .map((r, i) => ({
          i,
          value: r.width * 3 + Number(r.sound.event.isAccent) + r.sound.power,
        }))
        .filter((x) => pairs[x.i])
        .sort((a, b) => b.value - a.value);
      const extra = decorated.slice(0, 2);
      for (const g of singles) {
        const variants = doubles.filter((p) => p.left === 1 && !!(p.mask & g.mask));
        for (const a of variants)
          for (const b of variants) {
            if (a.mask === b.mask) continue;
            paths.push(
              group.map((_, j) => {
                if (j === extra[0]?.i) return a;
                return j === extra[1]?.i ? b : g;
              }),
            );
          }
      }
      break;
    }
  }
  return paths;
}

function fit(line: readonly Strike[], path: readonly Fingering[], k: number) {
  let price = 0;
  for (const [j, g] of path.entries()) {
    const r = requireDefined(line[j], 'Missing gesture');
    const cue = r.sound.touch;
    const aim = cue?.register ?? cue?.point ?? 0.5;
    const source = cue?.layer;
    const target = source === 'bass' ? 0.2 : aim;
    price += 2.6 * getDistance(g.center / (k - 1), target);
    price += Number(!(g.mask & r.grip.mask)) * 0.8;
    price += Number(source === 'vocal' && g.right === 0) * 0.55;
    price += Number(source === 'bass' && g.left === 0) * 0.72;
    if (j === 0) continue;
    const previous = line[j - 1]?.sound.touch;
    if (
      cue?.line &&
      cue.line === previous?.line &&
      cue.linePitch !== null &&
      previous.linePitch !== null
    ) {
      const change = (g.center - (path[j - 1]?.center ?? 0)) * (cue.linePitch - previous.linePitch);
      if (change < 0) price += 2.6;
    }
  }
  return price;
}

export function phraseFigures(rows: Strike[], rule: Limits) {
  preserveReply(rows, rule);
  const { proposals, canPair } = listen(rows, rule);
  const use = new Map<Kind, number[]>();
  const reserved = new Set<number>();

  const placed = new Map<string, number>();
  const times = rows.map((r) => r.timeMs);
  const single = (i: number) => rows[i]?.width === 1;
  const durationMs = (times.at(-1) ?? 0) - (times[0] ?? 0);
  const accents: number[] = [];
  const features = rows.map((r) => r.sound.touch);
  const role = (kind: string) => features.filter((x) => x?.shape === kind).length / rows.length;
  const interplay = role('response') + role('swing');
  const beat = role('pulse') + role('swell');
  const line = role('contour') + role('legato');
  for (let i = 0; i < rows.length - 3; i++) {
    const a = rows[i],
      b = rows[i + 1];
    if (!a || a.width !== b?.width || a.width > 2 || a.grip.mask & b.grip.mask) continue;
    const n = single(i) ? 5 : 4;
    const fragment = rows.slice(i, i + n);
    if (
      fragment.length < n ||
      !fragment.every(
        (q, j) =>
          q.grip.mask === (j % 2 ? b : a).grip.mask &&
          (!j ||
            q.timeMs - (times[i + j - 1] ?? 0) <=
              0.55 * (fragment[j - 1]?.sound.event.beatIntervalMs ?? 480)),
      )
    )
      continue;
    const k = single(i) ? 'trill' : 'dyads';
    const previous = use.get(k) ?? [];
    previous.push(a.timeMs);
    use.set(k, previous);
    for (let j = i; j < i + n; j++) reserved.add(j);
    i += n - 1;
  }
  const scheduled = proposals
    .map((p) => ({
      ...p,
      priority: p.score + (use.has(p.kind) ? 0 : 1.2),
    }))
    .sort((a, b) => b.priority - a.priority);
  for (const { kind, at, length } of scheduled) {
    const previous = use.get(kind) ?? [];
    const t = times[at] ?? 0;
    const pace = {
      trill: 28600 - 15500 * interplay,
      dyads: (rule.d === 'hard' ? 61000 : 43500) - 14000 * beat,
      sweep: 39000 - 14500 * line,
      bass: 36000 - 15000 * beat,
      pickup: 30000 - 12000 * line,
    }[kind];
    if (
      accents.some((u) => getDistance(t, u) < (rule.d === 'hard' ? 2700 : 2000)) ||
      previous.length >= Math.ceil(durationMs / pace) ||
      previous.some((x) => getDistance(x, t) < pace * 0.45)
    )
      continue;
    if (Array.from({ length: length + 2 }, (_, j) => j + at - 1).some((j) => reserved.has(j)))
      continue;
    const group = rows.slice(at, at + length);
    const choices = routes(group, kind, rule, canPair.slice(at, at + length), rows[at + length]);
    const graded = choices
      .map((path) => {
        const label = path.map((g) => g.mask).join('-');
        const cost = fit(group, path, rule.k) + 3.4 * (placed.get(label) ?? 0);
        return {
          path,
          cost,
          label,
        };
      })
      .sort((a, b) => a.cost - b.cost);
    for (const { path, label } of graded) {
      const newLine = group.map((r, j) =>
        changeKeys(r, requireDefined(path[j], 'Missing gesture key'), rule.k),
      );
      rows.splice(at, length, ...newLine);
      const pairLimit = rule.d === 'hard' ? 235 : 205;
      const isSafe =
        !newLine.some((r, j) => {
          const nearby = rows.slice(Math.max(at + j - 4, 0), at + j + 5);
          if (
            r.grip.lanes.some((l) => {
              let run = 0,
                last = -Infinity;
              for (const n of nearby) {
                if (!(n.grip.mask & (1 << l))) continue;
                run = n.timeMs - last <= 310 ? run + 1 : 1;
                last = n.timeMs;
                if (run > (rule.d === 'hard' ? 3 : 4)) return true;
              }
              return false;
            })
          )
            return true;
          return nearby.some(
            (q) =>
              q !== r &&
              getDistance(q.timeMs, r.timeMs) < pairLimit &&
              !!(q.grip.mask & r.grip.mask),
          );
        }) && newLine.every((r, j) => noCrowding(rows, at + j, rule, r.width !== group[j]?.width));
      if (!isSafe) {
        rows.splice(at, length, ...group);
        continue;
      }
      accents.push(t);
      placed.set(label, (placed.get(label) ?? 0) + 1);
      previous.push(t);
      use.set(kind, previous);
      for (let j = at; j < at + length; j++) reserved.add(j);

      break;
    }
  }
}

function preserveReply(rows: Strike[], rule: Limits) {
  const tones = rows.map((r) =>
    r.sound.attacks.find(
      (a) =>
        a.pitchMidi !== null && a.voice !== 'mix' && a.confidence >= 0.45 && a.audibilityDb >= -19,
    ),
  );
  const candidates = [];
  for (let i = 0; i < rows.length - 4; i++) {
    const a = tones[i],
      b = tones[i + 1];
    if (!a || !b || a.pitchMidi === b.pitchMidi) continue;
    const passage = rows.slice(i, i + 5);
    if (
      !passage.every((r, j) => {
        const reference = j % 2 ? b : a;
        const actual = tones[i + j];
        const gap = r.timeMs - (rows[i + j - 1]?.timeMs ?? r.timeMs);
        return (
          r.width === 1 &&
          editable(rows, i + j) &&
          actual?.voice === reference.voice &&
          actual.pitchMidi === reference.pitchMidi &&
          (!j || gap <= 0.55 * (rows[i + j - 1]?.sound.event.beatIntervalMs ?? 480))
        );
      })
    )
      continue;
    const first = requireDefined(passage[0], 'Missing start');
    const score =
      Number(first.sound.event.isAccent) + Number(a.voice !== b.voice) + first.sound.power;
    candidates.push({
      passage,
      i,
      score,
    });
  }
  for (const { passage, i } of candidates.sort((a, b) => b.score - a.score)) {
    const options = routes(passage, 'trill', rule, [], undefined).sort(
      (a, b) => fit(passage, a, rule.k) - fit(passage, b, rule.k),
    );
    for (const path of options) {
      const line = passage.map((r, j) => ({
        ...changeKeys(r, requireDefined(path[j], 'Missing trill'), rule.k),
        isFixedPhrase: true,
      }));
      rows.splice(i, 5, ...line);
      if (line.every((_, j) => noCrowding(rows, i + j, rule, false))) return;
      rows.splice(i, 5, ...passage);
    }
  }
}
