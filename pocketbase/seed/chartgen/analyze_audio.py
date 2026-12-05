import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

import julius
import librosa
import numpy as np
import soundfile as sf
import torch
from beat_this.inference import File2Beats
from demucs_infer.apply import apply_model
from demucs_infer.pretrained import get_model

ANALYZER_VERSION = 2
TORCH_THREADS = 4
BEAT_MARGIN_MS = 3000
ONSET_MARGIN_MS = 1000
DOWNBEAT_MATCH_MS = 70
ANALYSIS_SAMPLE_RATE = 22050
ONSET_HOP = 256
MEL_BANDS = 128
KICK_MAX_HZ = 150
HAT_MIN_HZ = 5000
LEAK_RMS_PERCENTILE = 95
LEAK_RMS_RATIO = 0.1
LEAK_FRAME_RADIUS = 2
STRENGTH_PERCENTILE = 95
MAX_STRENGTH = 2
PITCH_MIN_HZ = 65
PITCH_MAX_HZ = 1047
PITCH_FRAME_LENGTH = 2048
PITCH_HOP = 512
PITCH_WINDOW_MS = 100
SUSTAIN_PEAK_WINDOW_MS = 60
SUSTAIN_RMS_RATIO = 0.35
SUSTAIN_PITCH_SEMITONES = 1
SUSTAIN_UNVOICED_FRAMES = 3
MAX_SUSTAIN_MS = 4000
STEM_LAYERS = {'bass': 'bass', 'vocals': 'vocal', 'other': 'melody'}
PITCHED_LAYERS = ('vocal', 'melody')


def main(argv):
    parser = argparse.ArgumentParser(description='Analyze song audio into chart features JSON.')
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--audio-dir', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--audio-offset-ms', type=int, default=0)
    parser.add_argument('--force', action='store_true')
    parser.add_argument('song_keys', nargs='*')
    args = parser.parse_args(argv)

    with args.manifest.open(encoding='utf-8') as file:
        songs = json.load(file)['songs']
    known_keys = {song['key'] for song in songs}
    unknown_keys = [key for key in args.song_keys if key not in known_keys]
    if unknown_keys:
        print(f'No songs with these keys in manifest: {", ".join(unknown_keys)}', file=sys.stderr)
        return 2

    torch.set_num_threads(TORCH_THREADS)
    args.out.mkdir(parents=True, exist_ok=True)
    models = None
    has_failure = False
    for song in songs:
        if args.song_keys and song['key'] not in args.song_keys:
            continue
        audio_path = args.audio_dir / f"{song['youtubeVideoId']}.wav"
        if not audio_path.is_file():
            print(f"Audio not found, skipped: {song['key']}: {audio_path}", file=sys.stderr)
            has_failure = True
            continue
        range_ms = {
            'startMs': song['gameStartMs'] - args.audio_offset_ms,
            'endMs': song['gameEndMs'] - args.audio_offset_ms,
        }
        sha256 = hashlib.sha256(audio_path.read_bytes()).hexdigest()
        out_path = args.out / f"{song['key']}.json"
        request_key = (ANALYZER_VERSION, sha256, args.audio_offset_ms, range_ms)
        if not args.force and read_analysis_key(out_path) == request_key:
            print(f"Already analyzed, skipped: {song['key']}", file=sys.stderr)
            continue
        if models is None:
            models = (
                File2Beats(checkpoint_path='final0', device='cpu', dbn=False),
                get_model('htdemucs'),
            )
        print(f"Analyzing: {song['key']}", file=sys.stderr)
        beat_tracker, separator = models
        audio_info = sf.info(str(audio_path))
        duration_ms = audio_info.duration * 1000
        analysis = {
            'analyzerVersion': ANALYZER_VERSION,
            'songKey': song['key'],
            'audio': {
                'fileName': audio_path.name,
                'sha256': sha256,
                'durationMs': round(duration_ms, 1),
            },
            'audioToVideoOffsetMs': args.audio_offset_ms,
            'rangeMs': range_ms,
            'beats': detect_beats(beat_tracker, audio_path, range_ms),
            'onsets': detect_onsets(separator, audio_path, audio_info.samplerate, duration_ms, range_ms),
        }
        tmp_path = out_path.with_name(f'{out_path.name}.tmp')
        tmp_path.write_text(json.dumps(analysis, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        os.replace(tmp_path, out_path)
    return 1 if has_failure else 0


def read_analysis_key(path):
    try:
        analysis = json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        return None
    if not isinstance(analysis, dict) or not isinstance(analysis.get('audio'), dict):
        return None
    return (
        analysis.get('analyzerVersion'),
        analysis['audio'].get('sha256'),
        analysis.get('audioToVideoOffsetMs'),
        analysis.get('rangeMs'),
    )


def detect_beats(beat_tracker, audio_path, range_ms):
    beat_secs, downbeat_secs = beat_tracker(str(audio_path))
    beat_times_ms = np.asarray(beat_secs, dtype=np.float64) * 1000
    downbeat_indices = set()
    for downbeat_ms in np.asarray(downbeat_secs, dtype=np.float64) * 1000:
        nearest = int(np.argmin(np.abs(beat_times_ms - downbeat_ms)))
        if abs(beat_times_ms[nearest] - downbeat_ms) <= DOWNBEAT_MATCH_MS:
            downbeat_indices.add(nearest)
    return [
        {'timeMs': round(float(time_ms), 1), 'isDownbeat': index in downbeat_indices}
        for index, time_ms in enumerate(beat_times_ms)
        if range_ms['startMs'] - BEAT_MARGIN_MS <= time_ms <= range_ms['endMs'] + BEAT_MARGIN_MS
    ]


def detect_onsets(separator, audio_path, sample_rate, duration_ms, range_ms):
    start_sample = round(max(0, range_ms['startMs'] - ONSET_MARGIN_MS) * sample_rate / 1000)
    end_sample = round(min(duration_ms, range_ms['endMs'] + ONSET_MARGIN_MS) * sample_rate / 1000)
    segment_start_ms = start_sample / sample_rate * 1000
    mix, _ = sf.read(str(audio_path), start=start_sample, stop=end_sample, dtype='float32', always_2d=True)
    if mix.shape[1] == 1:
        mix = np.repeat(mix, 2, axis=1)
    mix_tensor = julius.resample_frac(torch.from_numpy(np.ascontiguousarray(mix.T)), sample_rate, separator.samplerate)
    stems = apply_model(
        separator,
        mix_tensor[None],
        device='cpu',
        shifts=0,
        split=True,
        overlap=0.25,
        progress=False,
    )[0]

    onsets = []
    for stem_name, stem in zip(separator.sources, stems):
        mono = librosa.resample(
            stem.mean(0).numpy(),
            orig_sr=separator.samplerate,
            target_sr=ANALYSIS_SAMPLE_RATE,
        )
        segment_length_ms = len(mono) / ANALYSIS_SAMPLE_RATE * 1000
        rms = librosa.feature.rms(y=mono, hop_length=ONSET_HOP)[0]
        rms_times_ms = librosa.times_like(rms, sr=ANALYSIS_SAMPLE_RATE, hop_length=ONSET_HOP) * 1000
        leak_threshold = np.percentile(rms, LEAK_RMS_PERCENTILE) * LEAK_RMS_RATIO
        if stem_name == 'drums':
            mel = librosa.feature.melspectrogram(
                y=mono,
                sr=ANALYSIS_SAMPLE_RATE,
                hop_length=ONSET_HOP,
                n_mels=MEL_BANDS,
            )
            mel_hz = librosa.mel_frequencies(n_mels=MEL_BANDS, fmax=ANALYSIS_SAMPLE_RATE / 2)
            band_masks = {
                'kick': mel_hz < KICK_MAX_HZ,
                'snare': (mel_hz >= KICK_MAX_HZ) & (mel_hz < HAT_MIN_HZ),
                'hat': mel_hz >= HAT_MIN_HZ,
            }
            envelopes = {
                layer: librosa.onset.onset_strength(
                    S=librosa.power_to_db(mel[mask]),
                    sr=ANALYSIS_SAMPLE_RATE,
                    hop_length=ONSET_HOP,
                )
                for layer, mask in band_masks.items()
            }
        else:
            envelopes = {
                STEM_LAYERS[stem_name]: librosa.onset.onset_strength(
                    y=mono,
                    sr=ANALYSIS_SAMPLE_RATE,
                    hop_length=ONSET_HOP,
                )
            }

        pitch = None
        if STEM_LAYERS.get(stem_name) in PITCHED_LAYERS:
            f0_hz, is_voiced, _ = librosa.pyin(
                mono,
                fmin=PITCH_MIN_HZ,
                fmax=PITCH_MAX_HZ,
                sr=ANALYSIS_SAMPLE_RATE,
                frame_length=PITCH_FRAME_LENGTH,
                hop_length=PITCH_HOP,
            )
            pitch_times_ms = librosa.times_like(f0_hz, sr=ANALYSIS_SAMPLE_RATE, hop_length=PITCH_HOP) * 1000
            pitch = (pitch_times_ms, is_voiced, librosa.hz_to_midi(np.where(is_voiced, f0_hz, 1.0)))

        for layer, envelope in envelopes.items():
            frames = librosa.onset.onset_detect(
                onset_envelope=envelope,
                sr=ANALYSIS_SAMPLE_RATE,
                hop_length=ONSET_HOP,
                backtrack=False,
                units='frames',
            )
            frames = np.array(
                [
                    frame
                    for frame in frames
                    if rms[max(0, frame - LEAK_FRAME_RADIUS) : frame + LEAK_FRAME_RADIUS + 1].max() >= leak_threshold
                ],
                dtype=int,
            )
            if len(frames) == 0:
                continue
            values = envelope[frames]
            strengths = np.clip(values / np.percentile(values, STRENGTH_PERCENTILE), 0, MAX_STRENGTH)
            local_times_ms = librosa.frames_to_time(frames, sr=ANALYSIS_SAMPLE_RATE, hop_length=ONSET_HOP) * 1000
            kept = [
                (local_ms, strength)
                for local_ms, strength in zip(local_times_ms, strengths)
                if range_ms['startMs'] - ONSET_MARGIN_MS
                <= segment_start_ms + local_ms
                <= range_ms['endMs'] + ONSET_MARGIN_MS
            ]
            for local_ms, strength in kept:
                pitch_midi = None
                sustain_ms = 0
                if pitch is not None:
                    pitch_midi = measure_pitch_midi(pitch, local_ms)
                    sustain_ms = measure_sustain_ms(
                        rms,
                        rms_times_ms,
                        pitch,
                        local_ms,
                        pitch_midi,
                        segment_length_ms,
                    )
                onsets.append(
                    {
                        'layer': layer,
                        'timeMs': round(float(segment_start_ms + local_ms), 1),
                        'strength': round(float(strength), 3),
                        'pitchMidi': pitch_midi,
                        'sustainMs': sustain_ms,
                    }
                )
    return sorted(onsets, key=lambda onset: (onset['timeMs'], onset['layer']))


def measure_pitch_midi(pitch, onset_ms):
    pitch_times_ms, is_voiced, midi = pitch
    window = (pitch_times_ms >= onset_ms) & (pitch_times_ms < onset_ms + PITCH_WINDOW_MS) & is_voiced
    if not window.any():
        return None
    return round(float(np.median(midi[window])), 1)


def measure_sustain_ms(rms, rms_times_ms, pitch, onset_ms, pitch_midi, segment_length_ms):
    peak_window = np.flatnonzero((rms_times_ms >= onset_ms) & (rms_times_ms <= onset_ms + SUSTAIN_PEAK_WINDOW_MS))
    peak_frame = peak_window[np.argmax(rms[peak_window])]
    end_candidates_ms = [segment_length_ms, onset_ms + MAX_SUSTAIN_MS]
    released = np.flatnonzero(rms[peak_frame + 1 :] < rms[peak_frame] * SUSTAIN_RMS_RATIO)
    if len(released) > 0:
        end_candidates_ms.append(rms_times_ms[peak_frame + 1 + released[0]])
    if pitch_midi is not None:
        pitch_times_ms, is_voiced, midi = pitch
        after_window = pitch_times_ms >= onset_ms + PITCH_WINDOW_MS
        drifted = np.flatnonzero(after_window & is_voiced & (np.abs(midi - pitch_midi) > SUSTAIN_PITCH_SEMITONES))
        if len(drifted) > 0:
            end_candidates_ms.append(pitch_times_ms[drifted[0]])
        unvoiced = after_window & ~is_voiced
        run_starts = np.flatnonzero(
            np.convolve(unvoiced.astype(int), np.ones(SUSTAIN_UNVOICED_FRAMES, dtype=int), mode='valid')
            == SUSTAIN_UNVOICED_FRAMES
        )
        if len(run_starts) > 0:
            end_candidates_ms.append(pitch_times_ms[run_starts[0]])
    return int(round(float(min(end_candidates_ms) - onset_ms)))


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
