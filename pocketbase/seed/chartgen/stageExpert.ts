import { getDistance } from '../../../src/range.js';
import type { LaneCount } from '../../../src/rhythm/types.js';
import type { DifficultyLimits } from './calibration.js';
import { isLow, isMelodic } from './stageSound.js';
import type { Picked } from './stageSpotlight.js';
import { hasRoomForPress } from './stageWindow.js';

// Preserve a driving subdivision through bar and phrase boundaries. Compare
// measured attacks on both sides, without imposing a length on the run.
function isPulse(left: number, right: number): boolean {
  return (
    Math.max(left, right) <= 185 &&
    getDistance(left, right) <= Math.max(23, Math.min(left, right) * 0.24)
  );
}

function featured(s: Picked, k: LaneCount): boolean {
  if (k === 4)
    return s.attacks.some((a) => a.voice === 'snare' || a.voice === 'tom' || a.voice === 'kick');
  return s.attacks.some(k === 5 ? isLow : isMelodic);
}

export function driveExpert(
  selected: readonly Picked[],
  pool: readonly Picked[],
  k: LaneCount,
  limits: DifficultyLimits,
): Picked[] {
  const cap = Math.floor(limits.maxNotesPerSecond * 2);
  // A real dip between equally spaced strokes can still be a rest.
  const played = selected.filter((s, i) => {
    const a = selected[i - 1],
      b = selected[i + 1];
    if (!a || !b || s.event.isAccent || s.power >= 0.45) return true;
    return (
      !isPulse(s.timeMs - a.timeMs, b.timeMs - s.timeMs) ||
      s.power >= 0.38 * Math.min(a.power, b.power)
    );
  });
  const times = played.map((s) => s.timeMs);
  // Both input lists follow the timeline. Rank against the fixed phrase
  // first, so a newly inserted pickup cannot justify a chain of fillers.
  let cursor = 0;
  const candidates: { s: Picked; weight: number }[] = [];
  for (const s of pool) {
    const t = s.timeMs;
    while (cursor < played.length && (played[cursor]?.timeMs ?? Infinity) < t) cursor++;
    const prev = played[cursor - 1],
      next = played[cursor];
    const a = prev ? t - prev.timeMs : Infinity,
      b = next ? next.timeMs - t : Infinity;
    if (Math.min(a, b) < limits.minGapMs) continue;
    const isLink = isPulse(a, b);
    const isFeatured = featured(s, k);
    const pressure = s.scene.energy;
    const prominence = s.power + 0.22 * Number(s.event.isAccent) + 0.12 * Number(isFeatured);
    const isProminent = prominence >= Math.max(0.52, 1.42 - 1.2 * pressure);
    const hasPulse = isLink && prev && next && s.power >= 0.4 * Math.min(prev.power, next.power);
    if (isLink && !hasPulse && !s.event.isAccent) continue;
    const isOpening = prev && next && a + b >= 2500 && Math.min(a, b) >= 620 && s.power >= 0.55;
    if (!isProminent && !hasPulse && !isOpening) continue;
    if (pressure < 0.33 && !hasPulse && Math.min(a, b) < 300 && prominence < 1.46) continue;
    candidates.push({
      s,
      weight: prominence + 0.32 * s.score + Number(isLink) + pressure,
    });
  }
  for (const { s } of candidates.toSorted((a, b) => b.weight - a.weight)) {
    if (
      times.some((t) => getDistance(t, s.timeMs) < limits.minGapMs) ||
      !hasRoomForPress(times, s.timeMs, 'expert', cap)
    )
      continue;
    played.push(s);
    times.push(s.timeMs);
  }
  return played.toSorted((a, b) => a.timeMs - b.timeMs);
}
