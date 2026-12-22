import argparse
import csv
import json
import sys
from pathlib import Path

import numpy as np
import soundfile as sf

DOWNBEAT_HZ = 1760
BEAT_HZ = 880
BEAT_CLICK_MS = 25
DOWNBEAT_AMPLITUDE = 0.3
BEAT_AMPLITUDE = 0.2
NOTE_BASE_HZ = 1000
NOTE_LANE_STEP_HZ = 250
NOTE_CLICK_MS = 30
NOTE_AMPLITUDE = 0.35
HOLD_AMPLITUDE = 0.08
CLICK_DECAY_RATE = 5
OUTPUT_CHANNELS = 2
LEFT_CHANNEL = 0
RIGHT_CHANNEL = 1
DIFF_MATCH_MS = 35


def notes_in_range(chart, start_ms, end_ms):
    notes = [
        {'timeMs': note['timeMs'] - chart['offsetMs'], 'lane': note['lane']}
        for note in chart['notes']
        if start_ms <= note['timeMs'] - chart['offsetMs'] < end_ms
    ]
    return sorted(notes, key=lambda note: (note['timeMs'], note['lane']))


def write_diff(chart_a, chart_b, start_ms, end_ms, out_path):
    notes_a = notes_in_range(chart_a, start_ms, end_ms)
    notes_b = notes_in_range(chart_b, start_ms, end_ms)
    rows = []
    index_a = 0
    index_b = 0
    while index_a < len(notes_a) and index_b < len(notes_b):
        note_a = notes_a[index_a]
        note_b = notes_b[index_b]
        delta_ms = note_b['timeMs'] - note_a['timeMs']
        if abs(delta_ms) <= DIFF_MATCH_MS:
            rows.append(['matched', note_a['timeMs'], note_a['lane'], note_b['timeMs'], note_b['lane'], delta_ms])
            index_a += 1
            index_b += 1
        elif delta_ms > 0:
            rows.append(['onlyA', note_a['timeMs'], note_a['lane'], '', '', ''])
            index_a += 1
        else:
            rows.append(['onlyB', '', '', note_b['timeMs'], note_b['lane'], ''])
            index_b += 1
    rows.extend(['onlyA', note['timeMs'], note['lane'], '', '', ''] for note in notes_a[index_a:])
    rows.extend(['onlyB', '', '', note['timeMs'], note['lane'], ''] for note in notes_b[index_b:])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open('w', encoding='utf-8', newline='') as file:
        writer = csv.writer(file)
        writer.writerow(['kind', 'aTimeMs', 'aLane', 'bTimeMs', 'bLane', 'deltaMs'])
        writer.writerows(rows)


def main(argv):
    parser = argparse.ArgumentParser(description='Render a listening WAV with beat and note clicks over the original mix.')
    parser.add_argument('--audio', required=True, type=Path)
    parser.add_argument('--features', required=True, type=Path)
    parser.add_argument('--chart', type=Path)
    parser.add_argument('--compare-chart', type=Path)
    parser.add_argument('--diff-out', type=Path)
    parser.add_argument('--no-beats', action='store_true')
    parser.add_argument('--start-ms', required=True, type=float)
    parser.add_argument('--end-ms', required=True, type=float)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args(argv)

    if args.compare_chart is not None and args.chart is None:
        print('--compare-chart needs --chart', file=sys.stderr)
        return 2
    if args.diff_out is not None and args.compare_chart is None:
        print('--diff-out needs --compare-chart', file=sys.stderr)
        return 2
    if args.start_ms >= args.end_ms:
        print('--start-ms must be less than --end-ms', file=sys.stderr)
        return 2
    features = json.loads(args.features.read_text(encoding='utf-8'))
    audio_to_video_offset_ms = features['audioToVideoOffsetMs']
    info = sf.info(str(args.audio))
    sample_rate = info.samplerate
    length = round((args.end_ms - args.start_ms) * sample_rate / 1000)
    start_frame = round((args.start_ms - audio_to_video_offset_ms) * sample_rate / 1000)
    if start_frame < 0 or start_frame + length > info.frames:
        print('The requested range is outside the audio file', file=sys.stderr)
        return 2

    mix, _ = sf.read(str(args.audio), start=start_frame, stop=start_frame + length, always_2d=True)
    if mix.shape[1] == 1:
        mix = np.repeat(mix, OUTPUT_CHANNELS, axis=1)

    def to_frame(video_ms):
        return round((video_ms - args.start_ms) * sample_rate / 1000)

    def add_sine(video_ms, frequency_hz, amplitude, sound_ms, is_decaying, channel=None):
        frame = to_frame(video_ms)
        sound_length = round(sound_ms * sample_rate / 1000)
        begin = max(frame, 0)
        end = min(frame + sound_length, length)
        if begin >= end:
            return
        t = np.arange(begin - frame, end - frame) / sample_rate
        sound = amplitude * np.sin(2 * np.pi * frequency_hz * t)
        if is_decaying:
            sound *= np.exp(-CLICK_DECAY_RATE * t * 1000 / sound_ms)
        if channel is None:
            mix[begin:end] += sound[:, np.newaxis]
        else:
            mix[begin:end, channel] += sound

    if not args.no_beats:
        for segment in features['tempoMap']['segments']:
            downbeats_ms = set(segment['downbeatsMs'])
            for beat_ms in segment['beatsMs']:
                is_downbeat = beat_ms in downbeats_ms
                add_sine(
                    beat_ms + audio_to_video_offset_ms,
                    DOWNBEAT_HZ if is_downbeat else BEAT_HZ,
                    DOWNBEAT_AMPLITUDE if is_downbeat else BEAT_AMPLITUDE,
                    BEAT_CLICK_MS,
                    True,
                )
    def add_chart_clicks(chart, channel):
        for note in chart['notes']:
            video_ms = note['timeMs'] - chart['offsetMs']
            frequency_hz = NOTE_BASE_HZ + NOTE_LANE_STEP_HZ * note['lane']
            add_sine(video_ms, frequency_hz, NOTE_AMPLITUDE, NOTE_CLICK_MS, True, channel)
            if note['type'] == 'hold':
                hold_ms = note['endTimeMs'] - note['timeMs']
                add_sine(video_ms, frequency_hz, HOLD_AMPLITUDE, hold_ms, False, channel)

    if args.chart is not None:
        chart = json.loads(args.chart.read_text(encoding='utf-8'))
        if args.compare_chart is None:
            add_chart_clicks(chart, None)
        else:
            compare_chart = json.loads(args.compare_chart.read_text(encoding='utf-8'))
            add_chart_clicks(chart, LEFT_CHANNEL)
            add_chart_clicks(compare_chart, RIGHT_CHANNEL)
            if args.diff_out is not None:
                write_diff(chart, compare_chart, args.start_ms, args.end_ms, args.diff_out)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(args.out), np.clip(mix, -1, 1), sample_rate, subtype='PCM_16')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
