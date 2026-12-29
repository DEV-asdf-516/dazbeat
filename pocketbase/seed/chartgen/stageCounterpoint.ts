import { isWithin } from '../../../src/time.js';
import { connection } from './stageDialogue.js';
import { describe, type Passage } from './stageContext.js';
import { hear } from './stageRoles.js';
import { requireDefined } from '../../../src/invariant.js';
import { getDistance, isInRange } from '../../../src/range.js';
import { noCrowding, type Limits } from './stageEdits.js';
import { changeKeys, type Strike } from './stagePatterns.js';
import type { Cue } from './stageListening.js';

type Figure = 'echo' | 'turn' | 'arch' | 'pedal' | 'opposite';

interface Line {
  readonly voice: string;
  readonly delta: number[];
}
interface Intent {
  readonly at: number;
  readonly kind: Figure;
  readonly paths: number[][];
  readonly value: number;
}

type FigureSource = ReadonlyMap<number, Pick<Cue, 'parts' | 'sound'>>;

function parts(q: Pick<Cue, 'parts' | 'sound'> | undefined) {
  const list = new Map<string, number>();
  const available = (q?.parts ?? [])
    .filter((p) => p.confidence >= 0.5 && Number(p.audibilityDb.toFixed(2)) >= -18)
    .toSorted(
      (a, b) =>
        b.confidence - a.confidence ||
        Number(b.audibilityDb.toFixed(2)) - Number(a.audibilityDb.toFixed(2)) ||
        (q?.sound.attacks.indexOf(a) ?? 0) - (q?.sound.attacks.indexOf(b) ?? 0),
    );
  for (const a of available) {
    if (list.has(a.voice)) continue;
    if (a.voice === 'kick' || a.voice === 'snare') list.set(a.voice, 0);
    else if (
      a.pitchMidi !== null &&
      (a.voice === 'bass' || a.voice === 'melody' || a.voice === 'vocal')
    )
      list.set(a.voice, a.pitchMidi);
  }
  return list;
}

function lines(track: readonly Map<string, number>[], indices: readonly number[], hasBass = true) {
  const found: Line[] = [];
  for (const voice of ['vocal', 'melody', 'bass']) {
    if (voice === 'bass' && !hasBass) continue;
    const pitches = indices.map((i) => track[i]?.get(voice) ?? -Infinity);
    const delta = pitches.slice(1).map((p, j) => p - requireDefined(pitches[j], 'Missing voice'));
    if (delta.every((x) => isInRange(Math.abs(x), 0.8, 12.2)))
      found.push({
        voice,
        delta,
      });
  }
  return found;
}

function motions(k: number, sign: number, side: number) {
  const pairs: number[][] = [];
  for (let i = 0; i < k; i++) {
    for (let j = 0; j < k; j++) {
      if (
        Math.sign(j - i) === sign &&
        Math.sign(2 * i - k + 1) === side &&
        Math.sign(2 * j - k + 1) === side
      )
        pairs.push([i, j]);
    }
  }
  return pairs;
}

function follow(rows: readonly Strike[], source: FigureSource, k: number) {
  const data = rows.map((r) =>
    r.width === 1 ? parts(source.get(r.timeMs)) : new Map<string, number>(),
  );
  const found: Intent[] = [];
  for (let i = 0; i < rows.length - 2; i++) {
    const at = rows[i];
    if (!at || !data[i]?.size || !data[i + 1]?.size || !data[i + 2]?.size) continue;
    const gap = (stepIndex: number) =>
      (rows[i + stepIndex + 1]?.timeMs ?? Infinity) - (rows[i + stepIndex]?.timeMs ?? 0);
    const a = gap(0),
      b = gap(1),
      c = gap(2),
      d = gap(3);
    const add = (kind: Figure, paths: number[][], value: number) => {
      if (paths.length)
        found.push({
          at: i,
          kind,
          paths,
          value,
        });
    };
    if (
      !rows.slice(i, i + 3).some((z) => z.hasHold) &&
      Math.max(a, b) <= 680 &&
      a + b >= 340 &&
      Math.max(a, b) <= 2.8 * Math.min(a, b)
    ) {
      for (const t of lines(data, [i, i + 1, i + 2])) {
        const [u = 0, v = 0] = t.delta;
        if (Math.abs(u + v) >= 0.8 || Math.abs(u) > 4.2) continue;
        const paths: number[][] = [];
        for (let n = 0; n < k; n++) {
          const m = n + Math.sign(u);
          if (m >= 0 && m < k) paths.push([n, m, n]);
        }
        add('turn', paths, 3);
        break;
      }
    }
    if (!data[i + 3]?.size) continue;
    const links = rows.slice(i, i + 4).map((r) => r.hasHold);
    const hasHeldAnswers = links[1] && links[3] && !links[0] && !links[2];
    if (
      (!links.some(Boolean) || hasHeldAnswers) &&
      Math.max(a, c) <= 880 &&
      b <= (hasHeldAnswers ? 1950 : 880) &&
      Math.min(a, b, c) >= 115
    ) {
      function duet(x: Line, y: Line, isResponse: boolean) {
        const dx = x.delta[0] ?? 0,
          dy = y.delta[0] ?? 0;
        if (
          isResponse
            ? dx * dy <= 0 || getDistance(dx, dy) > 2.2
            : x.voice === y.voice || dx * dy >= 0
        )
          return;
        const paths: number[][] = [];
        for (const hand of [-1, 1]) {
          const answers = motions(k, Math.sign(dy), -hand);
          for (const [q = 0, r = 0] of motions(k, Math.sign(dx), hand)) {
            if (!answers.length) continue;
            answers.forEach(([s = 0, t = 0]) =>
              paths.push(isResponse ? [q, r, s, t] : [q, s, r, t]),
            );
          }
        }
        add(isResponse ? 'echo' : 'opposite', paths, isResponse ? 6.5 : 5);
      }
      if (!hasHeldAnswers)
        lines(data, [i, i + 2]).forEach((x) =>
          lines(data, [i + 1, i + 3]).forEach((y) => duet(x, y, false)),
        );
      if (
        Math.max(a, c) <= Math.min(a, c) * 1.22 &&
        isInRange(b, Math.max(a, c) * 1.46, Math.min(a, c) * 3.5)
      ) {
        lines(data, [i, i + 1]).forEach((x) =>
          lines(data, [i + 2, i + 3]).forEach((y) => duet(x, y, true)),
        );
      }
      if (!hasHeldAnswers)
        for (const x of lines(data, [i, i + 1, i + 2, i + 3], false)) {
          const [p = 0, q = 0, r = 0] = x.delta;
          if (p * q <= 0 || q * r >= 0 || Math.abs(p + q) < 2.8) continue;
          const sign = Math.sign(p);
          const paths: number[][] = [];
          for (let first = 0; first < k; first++) {
            for (const s of [1, 2])
              for (const t of [1, 2]) {
                const mid = first + s * sign,
                  end = mid + t * sign;
                if (end >= 0 && end < k && (2 * first - k + 1) * (2 * end - k + 1) < 0)
                  paths.push([first, mid, end, mid]);
              }
          }
          add('arch', paths, 4.5);
        }
    }
    if (
      links.some(Boolean) ||
      rows[i + 4]?.hasHold ||
      Math.max(a, b, c, d) > 840 ||
      Math.min(a, b, c, d) < 112 ||
      !data[i + 4]?.size
    )
      continue;
    const hasPedal = ['bass', 'kick', 'snare'].some((voice) => {
      const u = data[i + 1]?.get(voice),
        v = data[i + 3]?.get(voice);
      return u !== undefined && v !== undefined && getDistance(u, v) < 0.8;
    });
    if (!hasPedal) continue;
    for (const line of lines(data, [i, i + 2, i + 4], false)) {
      const [x = 0, y = 0] = line.delta;
      const paths: number[][] = [];
      for (const hand of [-1, 1]) {
        for (const [p = 0, r = 0] of motions(k, Math.sign(x), hand)) {
          for (const [s = 0, t = 0] of motions(k, Math.sign(y), hand)) {
            if (r !== s) continue;
            for (let j = 0; j < k; j++)
              if (Math.sign(j * 2 - k + 1) === -hand) paths.push([p, j, r, j, t]);
          }
        }
      }
      add('pedal', paths, 7.3);
    }
  }
  return found.toSorted((x, y) => y.value - x.value);
}

export function playCounterpoint(rows: Strike[], source: Map<number, Cue>, rule: Limits) {
  const phrases = follow(rows, source, rule.k);
  const used = new Set<number>();
  const points: number[] = [];
  for (const { at, kind, paths } of phrases) {
    const n = paths[0]?.length ?? 0;
    const first = rows[at];
    if (!first || !n || points.some((t) => getDistance(t, first.timeMs) < 2350)) continue;
    const origin = rows.slice(at, at + n);
    const costOfSwitch = (group: readonly Strike[]) => {
      const line = [rows[at - 1], ...group, rows[at + n]];
      let penalty = 0;
      for (let j = 1; j < line.length; j++) {
        const a = line[j - 1],
          b = line[j];
        if (!a || !b || a.width > 1 || b.width > 1 || !isWithin(a.timeMs, b.timeMs, 900)) continue;
        const p = hear(source.get(a.timeMs)),
          q = hear(source.get(b.timeMs));
        const same = (2 * a.grip.center - rule.k + 1) * (2 * b.grip.center - rule.k + 1);
        if (p && q && p !== q && same >= 0) penalty += 12.5;
        penalty -=
          0.58 *
          connection(
            source.get(a.timeMs),
            source.get(b.timeMs),
            a.grip.center,
            b.grip.center,
            rule.k,
          );
        if (same > 0 && isWithin(a.timeMs, b.timeMs, 320)) penalty += 1.2;
      }
      return penalty;
    };
    const old = costOfSwitch(origin);
    if (origin.length !== n || origin.some((_, j) => used.has(at + j))) continue;
    let best = Infinity;
    let selected: Strike[] | undefined;
    for (const path of paths) {
      if (origin.some((r, j) => (r.isFixedPhrase || r.hasHold) && r.grip.center !== path[j]))
        continue;
      const trial = origin.map((r, j) => {
        const l = path[j];
        if (l === r.grip.center) return r;
        const g = requireDefined(
          rule.shapes[1]?.find((q) => q.center === l),
          'Missing pitch key',
        );
        return changeKeys(r, g, rule.k);
      });
      const price =
        costOfSwitch(trial) -
        old +
        trial.reduce((s, r, i) => {
          const abs = at + i;
          const motion = getDistance(r.grip.center, origin[i]?.grip.center ?? 0);
          const color = source.get(r.timeMs)?.color ?? 0.5;
          const isPedal = kind === 'pedal' && i % 2 === 1;
          const same = (j: number) => Number((rows[j]?.grip.mask ?? 0) === r.grip.mask);
          return (
            s +
            motion * 0.25 +
            getDistance(r.grip.center, (isPedal ? 0.18 : color) * (rule.k - 1)) * 0.7 +
            2.5 * ((i === 0 ? same(abs - 1) : 0) + (i === n - 1 ? same(abs + 1) : 0))
          );
        }, 0);
      if (price >= best || price > 8.8) continue;
      rows.splice(at, n, ...trial);
      const isSafe = trial.every(
        (r, j) => r === origin[j] || noCrowding(rows, at + j, rule, false),
      );
      rows.splice(at, n, ...origin);
      if (!isSafe) continue;
      best = price;
      selected = trial;
    }
    if (!selected) continue;
    for (const [j, r] of selected.entries()) {
      rows[at + j] = {
        ...r,
        isFixedPhrase: true,
      };
      used.add(at + j);
    }
    points.push(first.timeMs);
  }
}

export function listenForFigures(rows: readonly Strike[], source: FigureSource, rule: Limits) {
  const possibilities = follow(rows, source, rule.k);
  return () => {
    const matches = new Map<string, Passage>();
    for (const { at, kind, paths } of possibilities) {
      const name = kind + String(at);
      if (matches.has(name)) continue;
      const path = paths.find((line) =>
        line.every((key, j) => rows[at + j]?.width === 1 && rows[at + j]?.grip.center === key),
      );
      if (path) matches.set(name, describe(rows, at, at + path.length, 'phrase-' + kind));
    }
    return Array.from(matches.values());
  };
}
