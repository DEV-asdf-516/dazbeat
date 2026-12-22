import argparse
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

SAMPLE_RATE = 44100
RANDOM_SEED = 0
LEAD_IN_MS = 1000
TAIL_MS = 1500
PEAK_LEVEL = 0.8
SWING_RATIO = 2 / 3
OFFSET_MS = 200
UNSUPPORTED_MERGE_GAP_MS = 22
FORCED_SNAP_SHIFT_MS = 45
CONSECUTIVE_GAP_FRACTION = 0.25
BASS_ROOTS_MIDI = (40, 45, 43, 38)
MELODY_MIDI = (72, 76, 79, 76)
VOCAL_MIDI = (60, 64, 67, 65)
VOICE_GAINS = {
    'kick': 0.9,
    'snare': 0.6,
    'hat': 0.25,
    'tom': 0.6,
    'cymbal': 0.35,
    'bass': 0.35,
    'vocal': 0.3,
    'melody': 0.2,
}
LOUD_HIT_GAIN = 2.5


def grid(bpm, beats_per_bar, bars, pattern, hypothesis='x1'):
    return {
        'kind': 'grid',
        'bpm': bpm,
        'beatsPerBar': beats_per_bar,
        'bars': bars,
        'pattern': pattern,
        'hypothesis': hypothesis,
    }


def free(hit_offsets_ms, length_ms):
    return {'kind': 'free', 'hitOffsetsMs': hit_offsets_ms, 'lengthMs': length_ms}


CASES = {
    'silence': {'sections': [], 'silenceMs': 8000},
    'kickSnareSimultaneous': {'sections': [grid(110, 4, 8, 'simultaneous')]},
    'kickSnareConsecutive': {'sections': [grid(110, 4, 8, 'consecutive')]},
    'offbeats': {'sections': [grid(120, 4, 8, 'offbeat')]},
    'swing': {'sections': [grid(110, 4, 8, 'swing')]},
    'triplets': {'sections': [grid(100, 4, 8, 'triplet')]},
    'eighthBeats': {'sections': [grid(120, 4, 8, 'eighth')]},
    'halfTempo': {'sections': [grid(70, 4, 6, 'halfTime')]},
    'doubleTempo': {'sections': [grid(180, 4, 12, 'crashGroove')]},
    'tempoChange': {'sections': [grid(116, 4, 8, 'groove'), grid(102, 4, 8, 'groove')]},
    'threeFour': {'sections': [grid(132, 3, 10, 'waltz')]},
    'meterChange': {'sections': [grid(132, 4, 4, 'groove'), grid(132, 3, 16, 'waltz')]},
    'freeIntro': {
        'sections': [
            free([0, 2600, 5800, 7900, 11000, 13400, 16900, 18700, 22000, 25100, 27300, 30400], 32000),
            grid(115, 4, 8, 'groove'),
        ]
    },
    'sustainedNotes': {'sections': [grid(100, 4, 8, 'sustained')]},
    'positiveOffset': {'sections': [grid(120, 4, 8, 'groove')], 'audioToVideoOffsetMs': OFFSET_MS},
    'negativeOffset': {'sections': [grid(120, 4, 8, 'groove')], 'audioToVideoOffsetMs': -OFFSET_MS},
    'repeatedRhythmFill': {'sections': [grid(120, 4, 8, 'fill')]},
    'grooveWithLoudHit': {'sections': [grid(120, 4, 8, 'loudHit')]},
    'unsupportedMerge': {'sections': [grid(120, 4, 8, 'nearMerge')]},
    'forcedSnap': {'sections': [grid(120, 4, 8, 'offGrid')]},
    'beatThisHalfTempo': {'sections': [grid(240, 4, 16, 'groove', hypothesis='x2')]},
    'beatThisDoubleTempo': {'sections': [grid(45, 4, 4, 'eighth', hypothesis='x0.5')]},
}


def main():
    parser = argparse.ArgumentParser(description='Render synthetic chartgen audio cases with truth files.')
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('cases', nargs='*')
    args = parser.parse_args()
    unknown = [name for name in args.cases if name not in CASES]
    if unknown:
        print(f'Unknown cases: {", ".join(unknown)}', file=sys.stderr)
        return 2
    for name in args.cases or list(CASES):
        print(render_case(name, args.out))
    return 0


def render_case(name, out_dir):
    case = CASES[name]
    rng = np.random.default_rng(RANDOM_SEED)
    segments = []
    events = []
    cursor_ms = LEAD_IN_MS
    for section in case['sections']:
        if section['kind'] == 'free':
            offsets_ms = section['hitOffsetsMs']
            for index, offset_ms in enumerate(offsets_ms):
                end_ms = offsets_ms[index + 1] if index + 1 < len(offsets_ms) else section['lengthMs']
                events.append(event('vocal', cursor_ms + offset_ms, cursor_ms + end_ms - 100, VOCAL_MIDI[index % len(VOCAL_MIDI)]))
            segments.append(
                {
                    'kind': 'free',
                    'startMs': cursor_ms,
                    'endMs': cursor_ms + section['lengthMs'],
                    'beatsMs': [],
                    'downbeatsMs': [],
                    'beatsPerBar': None,
                    'hypothesis': 'x1',
                }
            )
            cursor_ms += section['lengthMs']
            continue
        beat_ms = 60000 / section['bpm']
        beats_per_bar = section['beatsPerBar']
        beats_ms = [cursor_ms + beat_ms * index for index in range(section['bars'] * beats_per_bar)]
        for bar in range(section['bars']):
            bar_beats_ms = beats_ms[bar * beats_per_bar : (bar + 1) * beats_per_bar]
            events.extend(PATTERNS[section['pattern']](bar_beats_ms, beat_ms, bar))
        end_ms = cursor_ms + beat_ms * len(beats_ms)
        segments.append(
            {
                'kind': 'gridded',
                'startMs': round(cursor_ms, 1),
                'endMs': round(end_ms, 1),
                'beatsMs': [round(time_ms, 1) for time_ms in beats_ms],
                'downbeatsMs': [round(time_ms, 1) for time_ms in beats_ms[::beats_per_bar]],
                'beatsPerBar': beats_per_bar,
                'hypothesis': section['hypothesis'],
            }
        )
        cursor_ms = end_ms
    length_ms = case.get('silenceMs', cursor_ms + TAIL_MS)
    signal = np.zeros(round(length_ms * SAMPLE_RATE / 1000))
    for item in events:
        add_sound(signal, item, rng)
    peak = np.max(np.abs(signal))
    if peak > 0:
        signal *= PEAK_LEVEL / peak

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    audio_path = out_dir / f'{name}.wav'
    sf.write(str(audio_path), np.stack([signal, signal], axis=1), SAMPLE_RATE, subtype='PCM_16')
    truth = {
        'case': name,
        'sampleRate': SAMPLE_RATE,
        'lengthMs': round(length_ms, 1),
        'segments': segments,
        'events': [
            {'voice': item['voice'], 'timeMs': round(item['timeMs'], 1), 'sustainEndMs': item['sustainEndMs']}
            for item in sorted(events, key=lambda item: (item['timeMs'], item['voice']))
        ],
        'audioToVideoOffsetMs': case.get('audioToVideoOffsetMs', 0),
    }
    (out_dir / f'{name}.truth.json').write_text(json.dumps(truth, indent=2) + '\n', encoding='utf-8')
    return audio_path


def event(voice, time_ms, sustain_end_ms=None, midi=None, gain=1.0):
    return {
        'voice': voice,
        'timeMs': time_ms,
        'sustainEndMs': None if sustain_end_ms is None else round(sustain_end_ms, 1),
        'midi': midi,
        'gain': gain,
    }


def bar_bass(bar_beats_ms, beat_ms, bar):
    end_ms = bar_beats_ms[0] + beat_ms * len(bar_beats_ms) * 0.9
    return [event('bass', bar_beats_ms[0], end_ms, BASS_ROOTS_MIDI[bar % len(BASS_ROOTS_MIDI)])]


def bar_melody(bar_beats_ms, beat_ms, bar):
    return [
        event('melody', time_ms, time_ms + beat_ms * 0.5, MELODY_MIDI[(bar + index) % len(MELODY_MIDI)])
        for index, time_ms in enumerate(bar_beats_ms)
    ]


def backbeat(bar_beats_ms):
    drums = []
    for index, time_ms in enumerate(bar_beats_ms):
        drums.append(event('kick' if index % 2 == 0 else 'snare', time_ms))
    return drums


def groove(bar_beats_ms, beat_ms, bar):
    hats = [event('hat', time_ms) for time_ms in bar_beats_ms]
    return backbeat(bar_beats_ms) + hats + bar_bass(bar_beats_ms, beat_ms, bar) + bar_melody(bar_beats_ms, beat_ms, bar)


def crash_groove(bar_beats_ms, beat_ms, bar):
    return groove(bar_beats_ms, beat_ms, bar) + [event('cymbal', bar_beats_ms[0])]


def eighth(bar_beats_ms, beat_ms, bar):
    hats = [event('hat', time_ms + beat_ms * half) for time_ms in bar_beats_ms for half in (0, 0.5)]
    return backbeat(bar_beats_ms) + hats + bar_bass(bar_beats_ms, beat_ms, bar) + bar_melody(bar_beats_ms, beat_ms, bar)


def swing(bar_beats_ms, beat_ms, bar):
    hats = [event('hat', time_ms + beat_ms * part) for time_ms in bar_beats_ms for part in (0, SWING_RATIO)]
    return backbeat(bar_beats_ms) + hats + bar_bass(bar_beats_ms, beat_ms, bar)


def triplet(bar_beats_ms, beat_ms, bar):
    hats = [event('hat', time_ms + beat_ms * part / 3) for time_ms in bar_beats_ms for part in range(3)]
    return backbeat(bar_beats_ms) + hats + bar_bass(bar_beats_ms, beat_ms, bar)


def offbeat(bar_beats_ms, beat_ms, bar):
    drums = [event('kick', time_ms) for time_ms in bar_beats_ms]
    drums += [event('snare', time_ms + beat_ms / 2) for time_ms in bar_beats_ms]
    return drums + bar_bass(bar_beats_ms, beat_ms, bar)


def simultaneous(bar_beats_ms, beat_ms, bar):
    drums = [event('kick', time_ms) for time_ms in bar_beats_ms]
    drums += [event('snare', time_ms) for time_ms in bar_beats_ms[::2]]
    drums += [event('hat', time_ms) for time_ms in bar_beats_ms]
    return drums + bar_bass(bar_beats_ms, beat_ms, bar)


def consecutive(bar_beats_ms, beat_ms, bar):
    drums = [event('kick', time_ms) for time_ms in bar_beats_ms]
    drums += [event('snare', time_ms + beat_ms * CONSECUTIVE_GAP_FRACTION) for time_ms in bar_beats_ms]
    return drums + bar_bass(bar_beats_ms, beat_ms, bar)


def half_time(bar_beats_ms, beat_ms, bar):
    drums = [event('kick', bar_beats_ms[0]), event('snare', bar_beats_ms[2])]
    hats = [event('hat', time_ms + beat_ms * half) for time_ms in bar_beats_ms for half in (0, 0.5)]
    return drums + hats + bar_bass(bar_beats_ms, beat_ms, bar) + bar_melody(bar_beats_ms, beat_ms, bar)


def waltz(bar_beats_ms, beat_ms, bar):
    drums = [event('kick', bar_beats_ms[0]), event('cymbal', bar_beats_ms[0])]
    drums += [event('hat', time_ms) for time_ms in bar_beats_ms[1:]]
    chords = [event('melody', time_ms, time_ms + beat_ms * 0.5, MELODY_MIDI[bar % len(MELODY_MIDI)]) for time_ms in bar_beats_ms[1:]]
    return drums + chords + bar_bass(bar_beats_ms, beat_ms, bar)


def sustained(bar_beats_ms, beat_ms, bar):
    vocals = [
        event('vocal', time_ms, time_ms + beat_ms * 1.8, VOCAL_MIDI[(bar + index) % len(VOCAL_MIDI)])
        for index, time_ms in enumerate(bar_beats_ms[::2])
    ]
    return backbeat(bar_beats_ms) + vocals + bar_bass(bar_beats_ms, beat_ms, bar)


def fill(bar_beats_ms, beat_ms, bar):
    if bar % 4 != 3:
        return groove(bar_beats_ms, beat_ms, bar)
    rolls = [event('snare', bar_beats_ms[-1] + beat_ms * part / 4) for part in range(4)]
    toms = [event('tom', time_ms + beat_ms / 2) for time_ms in bar_beats_ms[1:3]]
    return backbeat(bar_beats_ms[:3]) + rolls + toms + bar_bass(bar_beats_ms, beat_ms, bar)


def loud_hit(bar_beats_ms, beat_ms, bar):
    hits = groove(bar_beats_ms, beat_ms, bar)
    if bar == 4:
        hits.append(event('cymbal', bar_beats_ms[1] + beat_ms * 0.37, gain=LOUD_HIT_GAIN))
    return hits


def near_merge(bar_beats_ms, beat_ms, bar):
    drums = [event('kick', time_ms) for time_ms in bar_beats_ms[::2]]
    drums += [event('snare', time_ms + UNSUPPORTED_MERGE_GAP_MS) for time_ms in bar_beats_ms[::2]]
    drums += [event('snare', time_ms) for time_ms in bar_beats_ms[1::2]]
    return drums + bar_bass(bar_beats_ms, beat_ms, bar)


def off_grid(bar_beats_ms, beat_ms, bar):
    notes = [
        event('melody', time_ms + beat_ms / 4 + FORCED_SNAP_SHIFT_MS, time_ms + beat_ms * 0.7, MELODY_MIDI[bar % len(MELODY_MIDI)])
        for time_ms in bar_beats_ms[::2]
    ]
    return backbeat(bar_beats_ms) + notes + bar_bass(bar_beats_ms, beat_ms, bar)


PATTERNS = {
    'groove': groove,
    'eighth': eighth,
    'crashGroove': crash_groove,
    'swing': swing,
    'triplet': triplet,
    'offbeat': offbeat,
    'simultaneous': simultaneous,
    'consecutive': consecutive,
    'halfTime': half_time,
    'waltz': waltz,
    'sustained': sustained,
    'fill': fill,
    'loudHit': loud_hit,
    'nearMerge': near_merge,
    'offGrid': off_grid,
}


def add_sound(signal, item, rng):
    start = round(item['timeMs'] * SAMPLE_RATE / 1000)
    voice = item['voice']
    if item['sustainEndMs'] is not None:
        length = round((item['sustainEndMs'] - item['timeMs']) * SAMPLE_RATE / 1000)
    else:
        length = round(DRUM_LENGTH_MS[voice] * SAMPLE_RATE / 1000)
    length = min(length, len(signal) - start)
    if length <= 0:
        return
    t = np.arange(length) / SAMPLE_RATE
    if voice == 'kick':
        frequency = 150 * (45 / 150) ** (t / t[-1])
        sound = np.sin(2 * np.pi * np.cumsum(frequency) / SAMPLE_RATE) * np.exp(-t * 25)
    elif voice == 'tom':
        frequency = 220 * (110 / 220) ** (t / t[-1])
        sound = np.sin(2 * np.pi * np.cumsum(frequency) / SAMPLE_RATE) * np.exp(-t * 18)
    elif voice == 'snare':
        sound = (0.6 * rng.standard_normal(length) + 0.4 * np.sin(2 * np.pi * 190 * t)) * np.exp(-t * 35)
    elif voice == 'hat':
        sound = np.diff(rng.standard_normal(length + 1)) * np.exp(-t * 90)
    elif voice == 'cymbal':
        sound = np.diff(rng.standard_normal(length + 1)) * np.exp(-t * 4)
    else:
        frequency = 440 * 2 ** ((item['midi'] - 69) / 12)
        harmonics = HARMONICS[voice]
        sound = sum(amplitude * np.sin(2 * np.pi * frequency * (index + 1) * t) for index, amplitude in enumerate(harmonics))
        sound *= np.minimum(1, np.minimum(t / 0.005, (t[-1] - t) / 0.03 + 1e-9))
    signal[start : start + length] += VOICE_GAINS[voice] * item['gain'] * sound


DRUM_LENGTH_MS = {'kick': 150, 'tom': 200, 'snare': 120, 'hat': 50, 'cymbal': 900}
HARMONICS = {'bass': (1.0, 0.3), 'vocal': (1.0, 0.5, 0.3, 0.15), 'melody': (1.0, 0.0, 0.33, 0.0, 0.2)}


if __name__ == '__main__':
    sys.exit(main())
