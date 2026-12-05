import argparse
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


def main(argv):
    parser = argparse.ArgumentParser(description='Render a listening WAV with beat and note clicks over the original mix.')
    parser.add_argument('--audio', required=True, type=Path)
    parser.add_argument('--features', required=True, type=Path)
    parser.add_argument('--chart', type=Path)
    parser.add_argument('--no-beats', action='store_true')
    parser.add_argument('--start-ms', required=True, type=float)
    parser.add_argument('--end-ms', required=True, type=float)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args(argv)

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

    def add_sine(video_ms, frequency_hz, amplitude, sound_ms, is_decaying):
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
        mix[begin:end] += sound[:, np.newaxis]

    if not args.no_beats:
        for beat in features['beats']:
            is_downbeat = beat['isDownbeat']
            add_sine(
                beat['timeMs'] + audio_to_video_offset_ms,
                DOWNBEAT_HZ if is_downbeat else BEAT_HZ,
                DOWNBEAT_AMPLITUDE if is_downbeat else BEAT_AMPLITUDE,
                BEAT_CLICK_MS,
                True,
            )
    if args.chart is not None:
        chart = json.loads(args.chart.read_text(encoding='utf-8'))
        for note in chart['notes']:
            video_ms = note['timeMs'] - chart['offsetMs']
            frequency_hz = NOTE_BASE_HZ + NOTE_LANE_STEP_HZ * note['lane']
            add_sine(video_ms, frequency_hz, NOTE_AMPLITUDE, NOTE_CLICK_MS, True)
            if note['type'] == 'hold':
                hold_ms = note['endTimeMs'] - note['timeMs']
                add_sine(video_ms, frequency_hz, HOLD_AMPLITUDE, hold_ms, False)

    args.out.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(args.out), np.clip(mix, -1, 1), sample_rate, subtype='PCM_16')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
