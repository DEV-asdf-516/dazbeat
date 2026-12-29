import { getDistance } from '../../../src/range.js';
import { requireDefined } from '../../../src/invariant.js';
import { quality, type Limits } from './stageEdits.js';
import { changeKeys, type Strike } from './stagePatterns.js';
import { onBeat } from './stageSound.js';

function prominence(rows: readonly Strike[], i: number) {
  const q = requireDefined(rows[i], 'Missing ensemble accent');
  const s = q.sound;
  const x = s.touch;
  const beat = s.event.beatIntervalMs ?? 480;
  const before = q.timeMs - (rows[i - 1]?.timeMs ?? -Infinity);
  const after = (rows[i + 1]?.timeMs ?? Infinity) - q.timeMs;
  const near = rows.slice(Math.max(0, i - 7), i + 8);
  const high = near.filter(
    (r) => r.sound.power > s.power && getDistance(r.timeMs, q.timeMs) < beat * 2,
  ).length;
  let rapid = 1;
  for (const side of [1, -1]) {
    let start = q;
    for (let j = 1; j <= 7; j++) {
      const next = rows[i + side * j];
      if (!next || getDistance(next.timeMs, start.timeMs) > beat * 0.3) break;
      rapid++;
      start = next;
    }
  }
  const crest =
    Number(x?.isBoundary) +
    1.4 * Number(x?.isPeak) +
    0.75 * Number(x?.isEntrance) +
    2 * (x?.rise ?? 0);
  const rest = Math.min(1.3, Math.max(before, after) / beat);
  return (
    quality(s) +
    crest +
    rest +
    Number(rapid >= 8) * 4.7 +
    (x?.level ?? 0) +
    0.4 * Number(onBeat(s.event)) -
    0.4 * high
  );
}

export function thinEnsembles(rows: Strike[], rule: Limits) {
  const start = rows[0]?.timeMs ?? 0,
    end = rows.at(-1)?.timeMs ?? 0;
  const isHard = rule.d === 'hard';
  const space = isHard ? 14000 : 8500;
  const cap = Math.max(
    1,
    Math.min(
      Math.ceil((end - start) / (isHard ? 31000 : 18000)),
      Math.floor(rows.length * (isHard ? 0.015 : 0.02)),
    ),
  );
  const ordered = rows.flatMap((r, i) =>
    r.width < 3
      ? []
      : [
          {
            i,
            r,
            value: prominence(rows, i),
          },
        ],
  );
  const kept: number[] = [];
  for (const { r, i, value } of ordered.sort((a, b) => b.value - a.value)) {
    if (
      r.hasHold ||
      r.width === 4 ||
      ((!kept.length || value > 3.75) &&
        kept.length < cap &&
        kept.every((t) => getDistance(t, r.timeMs) >= space))
    ) {
      kept.push(r.timeMs);
      continue;
    }
    const [first, last] = [rows[i - 1], rows[i + 1]];
    const narrow = Number((first?.width ?? 1) > 1) + Number((last?.width ?? 1) > 1);
    const width = value < 3.9 || narrow === 2 || r.sound.touch?.shape === 'legato' ? 1 : 2;
    const aim = r.sound.touch?.point ?? 0.5;
    const cost = (g: Strike['grip']) =>
      2 * getDistance(g.center / (rule.k - 1), aim) +
      Number(first?.grip.mask === g.mask) +
      Number(last?.grip.mask === g.mask) +
      Number(g.left === 2 || g.right === 2) * 0.7;
    const shapes = (rule.shapes[width] ?? []).filter(
      (g) => (g.mask & r.grip.mask) === g.mask && g.left <= r.grip.left && g.right <= r.grip.right,
    );
    const chosen = shapes.sort((a, b) => cost(a) - cost(b))[0];
    if (chosen) rows[i] = changeKeys(r, chosen, rule.k);
  }
}
