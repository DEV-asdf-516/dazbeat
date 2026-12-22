import functools
import os
from pathlib import Path

import julius
import librosa
import numpy as np
import soundfile as sf
import torch
from beat_this.inference import Audio2Frames
from beat_this.preprocessing import load_audio
from demucs_infer.apply import apply_model
from demucs_infer.pretrained import get_model

BEAT_THIS_CHECKPOINT = 'final0'
BEAT_THIS_FPS = 50
DEMUCS_MODEL = 'htdemucs'
ONSET_MARGIN_MS = 1000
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
STEM_SUBTYPE = 'PCM_16'
ENVELOPE_FRAME_MS = ONSET_HOP / ANALYSIS_SAMPLE_RATE * 1000
BASIC_PITCH_FPS = 86
BASIC_PITCH_STEMS = ('vocals', 'other', 'bass')
ADTOF_FPS = 100
BASIC_PITCH_NOTE_FIELDS = {'startS': 0, 'endS': 1, 'pitchMidi': 2, 'amplitude': 3, 'pitchBends': 4}
DDC_FPS = 100
DDC_DIFFICULTY = 'CHALLENGE'

SETTINGS = {
    'beatThisCheckpoint': BEAT_THIS_CHECKPOINT,
    'beatThisFps': BEAT_THIS_FPS,
    'demucsModel': DEMUCS_MODEL,
    'onsetMarginMs': ONSET_MARGIN_MS,
    'analysisSampleRate': ANALYSIS_SAMPLE_RATE,
    'onsetHop': ONSET_HOP,
    'melBands': MEL_BANDS,
    'kickMaxHz': KICK_MAX_HZ,
    'hatMinHz': HAT_MIN_HZ,
    'leakRmsPercentile': LEAK_RMS_PERCENTILE,
    'leakRmsRatio': LEAK_RMS_RATIO,
    'leakFrameRadius': LEAK_FRAME_RADIUS,
    'strengthPercentile': STRENGTH_PERCENTILE,
    'maxStrength': MAX_STRENGTH,
    'pitchMinHz': PITCH_MIN_HZ,
    'pitchMaxHz': PITCH_MAX_HZ,
    'pitchFrameLength': PITCH_FRAME_LENGTH,
    'pitchHop': PITCH_HOP,
    'pitchWindowMs': PITCH_WINDOW_MS,
    'sustainPeakWindowMs': SUSTAIN_PEAK_WINDOW_MS,
    'sustainRmsRatio': SUSTAIN_RMS_RATIO,
    'sustainPitchSemitones': SUSTAIN_PITCH_SEMITONES,
    'sustainUnvoicedFrames': SUSTAIN_UNVOICED_FRAMES,
    'maxSustainMs': MAX_SUSTAIN_MS,
    'stemSubtype': STEM_SUBTYPE,
    'basicPitchStems': BASIC_PITCH_STEMS,
    'adtofFps': ADTOF_FPS,
    'ddcFps': DDC_FPS,
    'ddcDifficulty': DDC_DIFFICULTY,
}


@functools.cache
def load_models():
    return (
        Audio2Frames(checkpoint_path=BEAT_THIS_CHECKPOINT, device='cpu'),
        get_model(DEMUCS_MODEL),
    )


def write_source_cache(audio_path, range_ms, out_dir):
    beat_tracker, separator = load_models()
    out_dir = Path(out_dir)
    stems_dir = out_dir / 'stems'
    stems_dir.mkdir(parents=True, exist_ok=True)
    audio_info = sf.info(str(audio_path))
    duration_ms = audio_info.duration * 1000

    signal, signal_rate = load_audio(str(audio_path))
    with torch.inference_mode():
        beat_logits, downbeat_logits = beat_tracker(signal, signal_rate)
    onsets, segment_start_ms, mix, stems, rms_by_stem = detect_onsets(
        separator, audio_path, audio_info.samplerate, duration_ms, range_ms
    )
    for stem_name, stem in stems.items():
        sf.write(str(stems_dir / f'{stem_name}.wav'), stem, separator.samplerate, subtype=STEM_SUBTYPE)

    mix_mono = librosa.resample(mix.mean(1), orig_sr=audio_info.samplerate, target_sr=ANALYSIS_SAMPLE_RATE)
    mix_envelope = librosa.onset.onset_strength(y=mix_mono, sr=ANALYSIS_SAMPLE_RATE, hop_length=ONSET_HOP)
    mix_frames = librosa.onset.onset_detect(
        onset_envelope=mix_envelope,
        sr=ANALYSIS_SAMPLE_RATE,
        hop_length=ONSET_HOP,
        backtrack=False,
        units='frames',
    )
    mix_attack_ms = segment_start_ms + librosa.frames_to_time(
        mix_frames, sr=ANALYSIS_SAMPLE_RATE, hop_length=ONSET_HOP
    ) * 1000
    mix_attack_strength = np.zeros(len(mix_frames))
    if len(mix_frames) > 0:
        values = mix_envelope[mix_frames]
        mix_attack_strength = np.clip(values / np.percentile(values, STRENGTH_PERCENTILE), 0, MAX_STRENGTH)
    in_range = is_in_margin(range_ms, mix_attack_ms)

    used = {'status': 'used', 'reason': None}
    status = {
        'beat_this': used,
        'demucs': used,
        'stemOnset': used,
        'mixOnset': used,
    }
    model_arrays = {}
    try:
        model_arrays.update(transcribe_pitched_stems(stems_dir, segment_start_ms, range_ms))
        status['basic_pitch'] = used
    except Exception as error:
        status['basic_pitch'] = failed(error)
    try:
        model_arrays.update(transcribe_drums(audio_path, range_ms))
        status['adtof'] = used
    except Exception as error:
        status['adtof'] = failed(error)
    try:
        model_arrays.update(compute_ddc_salience(audio_path, range_ms))
        status['ddc_onset'] = used
    except Exception as error:
        status['ddc_onset'] = failed(error)
    failed_models = [name for name in ('basic_pitch', 'adtof') if status[name]['status'] == 'failed']
    if failed_models:
        status['stemOnset'] = {'status': 'fallback', 'reason': f'replaces failed {", ".join(failed_models)}'}

    np.savez(
        out_dir / 'arrays.npz',
        **model_arrays,
        beat_logits=beat_logits.numpy().astype(np.float32),
        downbeat_logits=downbeat_logits.numpy().astype(np.float32),
        mix_envelope=mix_envelope.astype(np.float32),
        mix_attack_ms=mix_attack_ms[in_range],
        mix_attack_strength=mix_attack_strength[in_range],
        rms_mix=librosa.feature.rms(y=mix_mono, hop_length=ONSET_HOP)[0],
        **{f'rms_{stem_name}': rms for stem_name, rms in rms_by_stem.items()},
        stem_onset_time_ms=np.array([onset['timeMs'] for onset in onsets], dtype=np.float64),
        stem_onset_layer=np.array([onset['layer'] for onset in onsets], dtype=str),
        stem_onset_strength=np.array([onset['strength'] for onset in onsets], dtype=np.float64),
        stem_onset_pitch=np.array(
            [np.nan if onset['pitchMidi'] is None else onset['pitchMidi'] for onset in onsets], dtype=np.float64
        ),
        stem_onset_sustain_ms=np.array([onset['sustainMs'] for onset in onsets], dtype=np.float64),
    )
    return {
        'audio': {
            'fileName': Path(audio_path).name,
            'durationMs': round(duration_ms, 1),
            'sampleRate': audio_info.samplerate,
        },
        'segmentStartMs': segment_start_ms,
        'frameMs': {
            'beatThis': 1000 / BEAT_THIS_FPS,
            'stemOnset': ENVELOPE_FRAME_MS,
            'mixOnset': ENVELOPE_FRAME_MS,
            'basicPitch': 1000 / BASIC_PITCH_FPS,
            'adtof': 1000 / ADTOF_FPS,
            'ddcOnset': 1000 / DDC_FPS,
        },
        'status': status,
    }


def is_in_margin(range_ms, times_ms):
    return (times_ms >= range_ms['startMs'] - ONSET_MARGIN_MS) & (times_ms <= range_ms['endMs'] + ONSET_MARGIN_MS)


def failed(error):
    return {'status': 'failed', 'reason': f'{type(error).__name__}: {error}'}


def transcribe_pitched_stems(stems_dir, segment_start_ms, range_ms):
    from basic_pitch import ICASSP_2022_MODEL_PATH
    from basic_pitch.inference import Model, predict
    from basic_pitch.note_creation import model_frames_to_time

    model = Model(ICASSP_2022_MODEL_PATH)
    arrays = {}
    for stem_name in BASIC_PITCH_STEMS:
        model_output, _, note_events = predict(stems_dir / f'{stem_name}.wav', model)
        posteriors = model_output['note']
        start_ms = np.array(
            [segment_start_ms + note[BASIC_PITCH_NOTE_FIELDS['startS']] * 1000 for note in note_events],
            dtype=np.float64,
        )
        kept = is_in_margin(range_ms, start_ms)
        prefix = f'basic_pitch_{stem_name}'
        arrays[f'{prefix}_start_ms'] = start_ms[kept]
        arrays[f'{prefix}_end_ms'] = np.array(
            [segment_start_ms + note[BASIC_PITCH_NOTE_FIELDS['endS']] * 1000 for note in note_events],
            dtype=np.float64,
        )[kept]
        arrays[f'{prefix}_pitch'] = np.array(
            [note[BASIC_PITCH_NOTE_FIELDS['pitchMidi']] for note in note_events], dtype=np.int64
        )[kept]
        arrays[f'{prefix}_posteriors'] = posteriors.astype(np.float32)
        arrays[f'{prefix}_frame_ms'] = segment_start_ms + model_frames_to_time(len(posteriors)) * 1000
    return arrays


def transcribe_drums(audio_path, range_ms):
    from adtof_pytorch import FRAME_RNN_THRESHOLDS, LABELS_5, PeakPicker, transcribe_to_midi

    activations = transcribe_to_midi(audio_path, os.devnull, return_activations=True, device='cpu')
    peaks = PeakPicker(thresholds=FRAME_RNN_THRESHOLDS, fps=ADTOF_FPS).pick(activations, labels=LABELS_5)[0]
    hits = sorted((time_s * 1000, label) for label, times_s in peaks.items() for time_s in times_s)
    hit_ms = np.array([time_ms for time_ms, _ in hits], dtype=np.float64)
    kept = is_in_margin(range_ms, hit_ms)
    hit_activation = np.array(
        [activations[0, round(time_ms * ADTOF_FPS / 1000), LABELS_5.index(label)] for time_ms, label in hits],
        dtype=np.float64,
    )
    return {
        'adtof_activations': activations[0].astype(np.float32),
        'adtof_hit_ms': hit_ms[kept],
        'adtof_hit_label': np.array([label for _, label in hits], dtype=np.int64)[kept],
        'adtof_hit_activation': hit_activation[kept],
    }


def compute_ddc_salience(audio_path, range_ms):
    from ddc_onset import SAMPLE_RATE, Difficulty, compute_onset_salience, find_peaks, threshold_peaks
    from ddc_onset.constants import DIFFICULTY_TO_THRESHOLD

    mix, _ = librosa.load(str(audio_path), sr=SAMPLE_RATE, mono=True)
    difficulty = Difficulty[DDC_DIFFICULTY]
    salience = compute_onset_salience(mix, SAMPLE_RATE, difficulty=difficulty)
    peaks = threshold_peaks(salience, find_peaks(salience), DIFFICULTY_TO_THRESHOLD[difficulty])
    peak_ms = np.array(peaks, dtype=np.float64) * 1000 / DDC_FPS
    return {'ddc_salience': salience.astype(np.float32), 'ddc_peak_ms': peak_ms[is_in_margin(range_ms, peak_ms)]}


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
    stem_audio = {}
    rms_by_stem = {}
    for stem_name, stem in zip(separator.sources, stems):
        stem_audio[stem_name] = stem.mean(0).numpy()
        mono = librosa.resample(
            stem.mean(0).numpy(),
            orig_sr=separator.samplerate,
            target_sr=ANALYSIS_SAMPLE_RATE,
        )
        segment_length_ms = len(mono) / ANALYSIS_SAMPLE_RATE * 1000
        rms = librosa.feature.rms(y=mono, hop_length=ONSET_HOP)[0]
        rms_by_stem[stem_name] = rms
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
    onsets = sorted(onsets, key=lambda onset: (onset['timeMs'], onset['layer']))
    return onsets, segment_start_ms, mix, stem_audio, rms_by_stem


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
