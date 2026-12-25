import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import type { Difficulty, LaneCount } from '../../../src/rhythm/types.js';
import type { EventAttack } from './beatGrid.js';
import { isLow, isMelodic, onBeat, type Sound, type Scene } from './stageSound.js';

export interface Picked extends Sound {
  readonly attack: EventAttack;
  readonly score: number;
  readonly scene: Scene;
}

// Listen for a local hook rather than overlaying a fixed rhythm mask.
// Give a bar to a featured part, then answer with a different part on
// the return. For a loud stacked entrance, clear the weak pickup before
// it so both hands can land and hear the change of texture.
export function spotlight(sounds: readonly Picked[], k: LaneCount, d: Difficulty) {
  const weights = new Map<Picked, number>();
  const rest = new Set<Picked>();
  const solos: Picked[] = [];
  const bars = new Map<number, Picked[]>();
  for (const s of sounds) {
    const group = bars.get(s.event.bar) ?? [];
    group.push(s);
    bars.set(s.event.bar, group);
  }
  const isSimple = d === 'easy' || d === 'normal';
  for (const notes of bars.values()) {
    const first = requireDefined(notes[0], 'Missing bar');
    const { theme, phrase, energy } = first.scene;
    const bass = notes.filter((s) => s.attacks.some(isLow));
    const tuned = notes.filter((s) => s.attacks.some(isMelodic));
    const percussion = notes.filter((s) =>
      s.attacks.some((a) => a.voice === 'kick' || a.voice === 'snare' || a.voice === 'tom'),
    );
    const off = notes.filter((s) => !onBeat(s.event) && s.power >= 0.68);
    let feature = percussion;
    if (k === 5) feature = bass;
    if (k === 6) feature = tuned;
    const isEnd = first.event.bar === phrase.lastBar;
    const isAlternate = phrase.source !== null || isEnd;
    if (theme === 'swing' && off.length >= 2 && k !== 5) feature = off;
    if ((theme === 'lyric' || theme === 'flow') && isAlternate && k !== 6) feature = tuned;
    if ((theme === 'pulse' || theme === 'spark') && isAlternate && k !== 4) feature = percussion;
    if (theme === 'bass' && isAlternate && k !== 5) feature = bass;
    // Expose a different instrumental line when the arrangement is dense.
    // The four-key drummer lands the backbeat, the thumb answers the bass
    // on five, and six keeps the line running through the top of the chord.
    if (!isSimple && notes.length >= 6 && (d === 'expert' || isAlternate)) {
      const beat = first.event.beatIntervalMs ?? 480;
      const snare = percussion.filter((s) => s.attacks.some((a) => a.voice === 'snare'));
      const sync = bass.filter((s) => !onBeat(s.event));
      let candidates = snare.length ? snare : percussion;
      if (k === 5) candidates = sync.length ? sync : bass;
      if (k === 6) candidates = tuned;
      const strongest = candidates.toSorted((a, b) => b.power - a.power)[0];
      if (strongest && strongest.power >= 0.65) {
        weights.set(strongest, 2.8);
        solos.push(strongest);
        const leadIn = notes.filter(
          (s) => s.timeMs < strongest.timeMs && strongest.timeMs - s.timeMs <= beat,
        );
        const answer = notes.filter(
          (s) => s.timeMs > strongest.timeMs && s.timeMs - strongest.timeMs <= beat,
        );
        if (k === 6) {
          const ascent = [...leadIn, ...answer].filter((s) =>
            s.attacks.some((a) => isMelodic(a) && a.pitchMidi !== null),
          );
          solos.push(...ascent.toSorted((a, b) => b.score - a.score).slice(0, 3));
        } else {
          // One clean breath on the response side. Keep the other side as
          // an audible pickup; no fixed alternating deletion mask.
          const side = k === 4 ? leadIn : answer;
          for (const x of side) {
            if (x.event.isAccent || x.power > strongest.power || x.power > 1.26 || x.recurrence > 1)
              continue;
            if (getDistance(strongest.timeMs, x.timeMs) < beat * 0.64) rest.add(x);
          }
        }
      }
    }
    if (feature.length >= 2) {
      feature.forEach((s) =>
        weights.set(s, (weights.get(s) ?? 1.38) + Number(s.event.isAccent) * 0.38),
      );
      const peak = feature.reduce((a, b) => (a.score > b.score ? a : b));
      if (!isSimple && energy >= 0.47) {
        const center = feature.indexOf(peak);
        solos.push(...feature.slice(Math.max(0, center - 1), center + (k === 6 ? 4 : 3)));
      }
      const isSection = energy < 0.32 || isEnd || phrase.source !== null;
      if (isSection && notes.length >= 5) {
        for (const s of notes) {
          if (
            feature.includes(s) ||
            s.event.isAccent ||
            s.power > 1.4 ||
            s.recurrence > 1 ||
            onBeat(s.event)
          )
            continue;
          if (
            s.timeMs > peak.timeMs &&
            s.timeMs - peak.timeMs < (s.event.beatIntervalMs ?? 450) * 1.8
          )
            rest.add(s);
        }
      }
    }
    if (isSimple) continue;
    const accents = notes.filter(
      (s) => s.attacks.length > 1 && (s.event.isAccent || s.power >= 1.24),
    );
    const head = accents.toSorted((a, b) => b.score - a.score)[0];
    if (!head || !(isEnd || energy > 0.57 || first.event.bar === phrase.firstBar)) continue;
    weights.set(head, 2.2);
    // Keep the broken rhythm of a strong fill. Clear only weaker attacks
    // immediately before or after the cut.
    const ahead = k === 6 ? 0.26 : 0.45;
    for (const n of notes) {
      if (n === head || n.event.isAccent || n.power > head.power || n.score > head.score - 0.95)
        continue;
      const beats = n.timeMs < head.timeMs ? ahead : 0.29;
      if (getDistance(head.timeMs, n.timeMs) < (head.event.beatIntervalMs ?? 460) * beats)
        rest.add(n);
    }
  }
  return {
    weights,
    rest,
    solos,
  };
}

// Articulate the end of a run on the least prominent stroke before a
// strong entrance. Count rests across phrase boundaries. The cap is a
// safety net, not the subdivision at which a new figure should start.
export function articulate(
  ordered: readonly Picked[],
  d: Exclude<Difficulty, 'expert'>,
  k: LaneCount,
): Picked[] {
  const played: Picked[] = [];
  let rapid = 0;
  let even = 0;
  let lastGap = 0;
  for (const s of ordered) {
    const prev = played.at(-1);
    const delta = prev ? s.timeMs - prev.timeMs : Infinity;
    const gap = Math.round(delta / 25);
    even = gap === lastGap ? even + 1 : 1;
    rapid = delta <= 185 ? rapid + 1 : 1;
    lastGap = gap;
    const energy = s.scene.energy;
    const burstLimit = Math.round(6 + energy * 5) + (k - 5);
    const pulseLimit = Math.round((d === 'easy' ? 5 : 7) + energy * 4);
    if (rapid >= burstLimit || even >= pulseLimit) {
      const window = played.slice(-Math.min(5, Math.floor(Math.max(rapid, even) / 2)));
      const weight = (n: Picked): number => {
        const isTarget = k === 4 ? n.attack.voice === 'snare' : isLow(n.attack);
        const isFavored = k === 6 ? isMelodic(n.attack) : isTarget;
        return (
          n.score +
          Number(isFavored) * 0.91 +
          Number(n.event.isAccent) * 1.75 +
          Number(n.recurrence > 1) * 0.46
        );
      };
      const cut = window.reduce((a, b) => (weight(a) < weight(b) ? a : b));
      const at = played.lastIndexOf(cut);
      const after = played[at + 1] ?? s;
      const before = played[at - 1];
      if (
        before &&
        after.timeMs - before.timeMs <= Math.max(1350, (s.event.beatIntervalMs ?? 450) * 2.4)
      ) {
        played.splice(at, 1);
        even = played.length - at;
        rapid = even + 1;
      }
    }
    played.push(s);
  }
  return played;
}
