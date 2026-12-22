import { requireDefined } from '../../../src/invariant.js';
import { getDistance } from '../../../src/range.js';
import { PITCHED_LAYERS } from './chartPolicy.js';
import type { PlannedNote } from './noteSelection.js';
import type { Phrase } from './phrasePlan.js';

export type MotionStyle = 'accent' | 'response';
export type LaneStyle = 'original' | 'voice' | 'noTravel' | MotionStyle;

export interface Motion {
  readonly width: number | null;
  readonly zone: 'inside' | 'outside' | null;
  readonly span: 'compact' | 'regular' | 'wide';
  readonly pitchStep: number | null;
  readonly cycle: 'break' | 'intentional' | 'incidental';
}

export function projectAttack(note: PlannedNote): PlannedNote {
  const { voice, pitchMidi } = note.attack;
  return {
    ...note,
    event: {
      ...note.event,
      primaryLayer: voice,
      pitchMidi,
    },
  };
}

function isPulse({ attack }: PlannedNote): boolean {
  return ['kick', 'snare', 'tom', 'hat', 'cymbal', 'bass'].includes(attack.voice);
}

function classifyCycle(notes: readonly PlannedNote[], index: number): Motion['cycle'] {
  if (index < 3) return 'break';
  const run = notes.slice(index - 3, index + 1);
  const gaps = run
    .slice(1)
    .map(({ event }, i) => event.timeMs - requireDefined(run[i], 'Missing note').event.timeMs);
  const beat = notes[index]?.event.beatIntervalMs ?? 500;
  if (run.some((note) => note.isChord) || Math.max(...gaps) > beat) return 'break';
  const isRepeating = run.slice(2).every(({ attack }, i) => {
    const prior = requireDefined(run[i], 'Missing note').attack;
    return attack.voice === prior.voice && attack.pitchMidi === prior.pitchMidi;
  });
  const first = requireDefined(run[0], 'Missing first').attack;
  const next = requireDefined(run[1], 'Missing second').attack;
  const hasContrast = first.voice !== next.voice || first.pitchMidi !== next.pitchMidi;
  const isInTime = getDistance(gaps[0] ?? 0, gaps[2] ?? 0) <= beat * 0.1;
  return isRepeating && hasContrast && isInTime ? 'intentional' : 'incidental';
}

function getWidth(step: number | null, span: Motion['span']): number {
  if (step !== null) {
    if (getDistance(step, 0) >= 5) return 3;
    return getDistance(step, 0) >= 3 && span !== 'compact' ? 2 : 1;
  }
  if (span === 'wide') return 3;
  return span === 'compact' ? 1 : 2;
}

function getZone(note: PlannedNote, span: Motion['span'], style: MotionStyle): Motion['zone'] {
  const { voice, isAccent } = note.attack;
  if (
    voice === 'kick' ||
    voice === 'bass' ||
    (style === 'accent' &&
      voice === 'snare' &&
      span === 'wide' &&
      (isAccent || note.stage === 'lead'))
  )
    return 'outside';
  if (voice === 'hat' || voice === 'cymbal' || voice === 'snare') return 'inside';
  return null;
}

export function planMotion(
  notes: readonly PlannedNote[],
  phrases: readonly Phrase[],
  style: MotionStyle,
): readonly Motion[] {
  const totals = new Map<Phrase, { count: number; pulses: number }>();
  for (const [i, note] of notes.entries()) {
    const phrase = requireDefined(phrases[i], 'Missing phrase');
    const group = totals.get(phrase) ?? {
      count: 0,
      pulses: 0,
    };
    group.count++;
    if (isPulse(note)) group.pulses++;
    totals.set(phrase, group);
  }
  const rhythmShare = notes.filter(isPulse).length / Math.max(1, notes.length);
  const vocalShare =
    notes.filter((n) => n.attack.voice === 'vocal').length / Math.max(1, notes.length);
  return notes.map((note, i): Motion => {
    const phrase = requireDefined(phrases[i], 'Missing phrase');
    const group = requireDefined(totals.get(phrase), 'Missing profile');
    const weight =
      0.38 * rhythmShare +
      0.28 * (group.pulses / group.count) +
      0.2 * phrase.energy +
      0.14 * (1 - vocalShare);
    let span: Motion['span'] = 'regular';
    if (weight >= 0.51) span = 'wide';
    if (weight < 0.33) span = 'compact';
    const previous = notes[i - 1];
    const { voice, pitchMidi } = note.attack;
    const isConnected =
      previous !== undefined &&
      !previous.isChord &&
      !note.isChord &&
      phrases[i - 1] === phrase &&
      note.event.timeMs - previous.event.timeMs <= (note.event.beatIntervalMs ?? 500);
    const pitchStep =
      isConnected &&
      PITCHED_LAYERS.includes(voice) &&
      previous.attack.voice === voice &&
      pitchMidi !== null &&
      previous.attack.pitchMidi !== null
        ? pitchMidi - previous.attack.pitchMidi
        : null;
    return {
      span,
      pitchStep,
      width: isConnected ? getWidth(pitchStep, span) : null,
      zone: getZone(note, span, style),
      cycle:
        phrase.source === null && phrases[i - 3] === phrase ? classifyCycle(notes, i) : 'break',
    };
  });
}
