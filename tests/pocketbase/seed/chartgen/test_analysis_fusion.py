import hashlib
import json
import math
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

REPO_ROOT = Path(__file__).resolve().parents[4]
CHARTGEN_DIR = REPO_ROOT / 'pocketbase/seed/chartgen'
sys.path.insert(0, str(CHARTGEN_DIR))

import analyze_audio
import audio_events
import audio_sources

SCRIPT = 'pocketbase/seed/chartgen/analyze_audio.py'
GENERATOR_VERSION = 'rhythm-test-1'
SAMPLE_RATE = 44100
LENGTH_MS = 12000
GAME_START_MS = 2000
GAME_END_MS = 10000
SEGMENT_START_MS = GAME_START_MS - 1000
BEAT_MS = 500
BAR_MS = 2000
BEAT_FPS = 50
ACTIVATION_FPS = 100
ENVELOPE_FRAME_MS = audio_sources.ENVELOPE_FRAME_MS
BASIC_PITCH_FRAME_MS = 1000 / audio_sources.BASIC_PITCH_FPS
RECOVERED_PEAK_MS = 5250
RECOVERED_ATTACK_MS = 5255
UNSUPPORTED_PEAK_MS = 7750
COVERED_PEAK_MS = 3000
PEAK_SALIENCE = {COVERED_PEAK_MS: 0.7, RECOVERED_PEAK_MS: 0.9, UNSUPPORTED_PEAK_MS: 0.8}
PITCHED_NOTES = {
    'vocals': (3000, 3800, 64, 'vocal'),
    'other': (4000, 4600, 72, 'melody'),
    'bass': (2000, 2900, 40, 'bass'),
}
NOTE_POSTERIOR = 0.7
HIT_ACTIVATION = 0.8
FALLBACK_KICK_MS = 3000
QUIET_DRUM_RMS = 0.05
NUDGED_DRUM_RMS = 0.055
LOUD_DRUM_RMS = 0.2
ACCENT_KICK_MS = 6000
PLAIN_KICK_MS = 4000
STEM_JITTER_MS = (-6, -2, 2, 6)
FALLBACK_HAT_MS = 6250
OFF_GRID_SNARE_MS = 5125
SONG_KEY = 'ytFusion'
NO_BIAS_MS = {'adtof': 0, 'basicPitch': 0, 'stemOnset': 0, 'mixOnset': 0, 'ddcOnset': 0}
BIAS_MS = {'adtof': -10, 'basicPitch': 4, 'stemOnset': 12, 'mixOnset': 12, 'ddcOnset': 0}
CHORD_PITCHES = (60, 64, 67)
CHORD_SPREAD_MS = 12
VIDEO_ID = 'fusion'
SCATTERED_HIT_COUNT = 40
SCATTERED_HIT_STEP_MS = 197
LATE_VOCAL_MS = 80


def beat_times_ms():
    return np.arange(0, LENGTH_MS, BEAT_MS, dtype=np.float64)


def logits_at(times_ms, count):
    logits = np.full(count, -8.0, dtype=np.float32)
    logits[np.round(np.asarray(times_ms) * BEAT_FPS / 1000).astype(int)] = 8.0
    return logits


def game_beats_ms():
    return [time_ms for time_ms in beat_times_ms() if GAME_START_MS <= time_ms <= GAME_END_MS]


def fixture_arrays(adtof_failed):
    frame_count = LENGTH_MS * BEAT_FPS // 1000
    envelope_count = int((LENGTH_MS - SEGMENT_START_MS) / ENVELOPE_FRAME_MS)
    mix_attack_ms = sorted([*game_beats_ms(), RECOVERED_ATTACK_MS])
    stem_onsets = [(FALLBACK_KICK_MS, 'kick'), (OFF_GRID_SNARE_MS, 'snare'), (FALLBACK_HAT_MS, 'hat')]
    arrays = {
        'beat_logits': logits_at(beat_times_ms(), frame_count),
        'downbeat_logits': logits_at(np.arange(0, LENGTH_MS, BAR_MS), frame_count),
        'mix_envelope': np.zeros(envelope_count, dtype=np.float32),
        'mix_attack_ms': np.array(mix_attack_ms, dtype=np.float64),
        'mix_attack_strength': np.ones(len(mix_attack_ms), dtype=np.float64),
        'rms_mix': np.full(envelope_count, 0.1, dtype=np.float32),
        'rms_drums': np.full(envelope_count, 0.05, dtype=np.float32),
        'rms_bass': np.full(envelope_count, 0.04, dtype=np.float32),
        'rms_other': np.full(envelope_count, 0.03, dtype=np.float32),
        'rms_vocals': np.full(envelope_count, 0.06, dtype=np.float32),
        'stem_onset_time_ms': np.array([time_ms for time_ms, _ in stem_onsets], dtype=np.float64),
        'stem_onset_layer': np.array([layer for _, layer in stem_onsets], dtype=str),
        'stem_onset_strength': np.ones(len(stem_onsets), dtype=np.float64),
        'stem_onset_pitch': np.full(len(stem_onsets), np.nan, dtype=np.float64),
        'stem_onset_sustain_ms': np.zeros(len(stem_onsets), dtype=np.float64),
    }

    note_frame_ms = SEGMENT_START_MS + np.arange(0, LENGTH_MS - SEGMENT_START_MS, BASIC_PITCH_FRAME_MS)
    for stem_name, (start_ms, end_ms, pitch, _) in PITCHED_NOTES.items():
        posteriors = np.zeros((len(note_frame_ms), 88), dtype=np.float32)
        posteriors[(note_frame_ms >= start_ms) & (note_frame_ms < end_ms), pitch - 21] = NOTE_POSTERIOR
        prefix = f'basic_pitch_{stem_name}'
        arrays[f'{prefix}_start_ms'] = np.array([start_ms], dtype=np.float64)
        arrays[f'{prefix}_end_ms'] = np.array([end_ms], dtype=np.float64)
        arrays[f'{prefix}_pitch'] = np.array([pitch], dtype=np.int64)
        arrays[f'{prefix}_posteriors'] = posteriors
        arrays[f'{prefix}_frame_ms'] = note_frame_ms

    if not adtof_failed:
        hits = [(time_ms, 35 if (time_ms - GAME_START_MS) % 1000 == 0 else 38) for time_ms in game_beats_ms()]
        arrays['adtof_activations'] = np.zeros((LENGTH_MS * ACTIVATION_FPS // 1000, 5), dtype=np.float32)
        arrays['adtof_hit_ms'] = np.array([time_ms for time_ms, _ in hits], dtype=np.float64)
        arrays['adtof_hit_label'] = np.array([label for _, label in hits], dtype=np.int64)
        arrays['adtof_hit_activation'] = np.full(len(hits), HIT_ACTIVATION, dtype=np.float64)

    salience = np.full(LENGTH_MS * ACTIVATION_FPS // 1000, 0.05, dtype=np.float32)
    for peak_ms, value in PEAK_SALIENCE.items():
        salience[peak_ms * ACTIVATION_FPS // 1000] = value
    arrays['ddc_salience'] = salience
    arrays['ddc_peak_ms'] = np.array(sorted(PEAK_SALIENCE), dtype=np.float64)
    return arrays


def drum_share_at(analysis, time_ms):
    [segment] = [
        segment
        for segment in analysis['tempoMap']['segments']
        if segment['kind'] == 'gridded' and segment['startMs'] <= time_ms < segment['endMs']
    ]
    return segment['evidence']['drumShare']


class AnalysisFusionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work_dir = Path(tempfile.mkdtemp())
        cls.audio_dir = cls.work_dir / 'audio'
        cls.audio_dir.mkdir()
        cls.audio_path = cls.audio_dir / f'{VIDEO_ID}.wav'
        sf.write(str(cls.audio_path), np.zeros((SAMPLE_RATE * LENGTH_MS // 1000, 2)), SAMPLE_RATE, subtype='PCM_16')
        cls.manifest_path = cls.work_dir / 'manifest.json'
        cls.manifest_path.write_text(
            json.dumps(
                {
                    'songs': [
                        {
                            'key': SONG_KEY,
                            'youtubeVideoId': VIDEO_ID,
                            'gameStartMs': GAME_START_MS,
                            'gameEndMs': GAME_END_MS,
                        }
                    ]
                }
            ),
            encoding='utf-8',
        )
        cls.calibration_path = cls.write_calibration('calibration.json', NO_BIAS_MS)
        cls.models = analyze_audio.resolve_models()

    @classmethod
    def write_calibration(cls, name, detector_bias_ms):
        path = cls.work_dir / name
        path.write_text(
            json.dumps({'tempoCorrectionMargin': 0.1, 'detectorBiasMs': detector_bias_ms}), encoding='utf-8'
        )
        return path

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work_dir)

    def fuse(self, name, adtof_failed, arrays=None, calibration_path=None):
        sources_dir = self.work_dir / name / 'sources'
        out_dir = self.work_dir / name / 'features'
        source_dir = sources_dir / SONG_KEY
        source_dir.mkdir(parents=True)
        np.savez(source_dir / 'arrays.npz', **(fixture_arrays(adtof_failed) if arrays is None else arrays))
        used = {'status': 'used', 'reason': None}
        status = {
            'beat_this': used,
            'demucs': used,
            'stemOnset': used,
            'mixOnset': used,
            'basic_pitch': used,
            'adtof': used,
            'ddc_onset': used,
        }
        if adtof_failed:
            status['adtof'] = {'status': 'failed', 'reason': 'RuntimeError: fixture failure'}
            status['stemOnset'] = {'status': 'fallback', 'reason': 'replaces failed adtof'}
        wav_sha256 = hashlib.sha256(self.audio_path.read_bytes()).hexdigest()
        (source_dir / 'sources.json').write_text(
            json.dumps(
                {
                    'generatorVersion': GENERATOR_VERSION,
                    'cacheKey': {
                        'analyzerVersion': analyze_audio.ANALYZER_VERSION,
                        'wavSha256': wav_sha256,
                        'audioToVideoOffsetMs': 0,
                        'rangeMs': {'startMs': GAME_START_MS, 'endMs': GAME_END_MS},
                        'modelManifestSha256': analyze_audio.sha256_json(self.models),
                        'settingsSha256': analyze_audio.sha256_json(audio_sources.SETTINGS),
                    },
                    'audio': {
                        'fileName': self.audio_path.name,
                        'sha256': wav_sha256,
                        'durationMs': LENGTH_MS,
                        'sampleRate': SAMPLE_RATE,
                    },
                    'segmentStartMs': SEGMENT_START_MS,
                    'frameMs': {
                        'beatThis': 1000 / BEAT_FPS,
                        'stemOnset': ENVELOPE_FRAME_MS,
                        'mixOnset': ENVELOPE_FRAME_MS,
                        'basicPitch': BASIC_PITCH_FRAME_MS,
                        'adtof': 1000 / ACTIVATION_FPS,
                        'ddcOnset': 1000 / ACTIVATION_FPS,
                    },
                    'status': status,
                }
            ),
            encoding='utf-8',
        )
        result = subprocess.run(
            [
                sys.executable,
                '-B',
                SCRIPT,
                '--manifest',
                str(self.manifest_path),
                '--audio-dir',
                str(self.audio_dir),
                '--calibration',
                str(calibration_path or self.calibration_path),
                '--stage',
                'fuse',
                '--sources',
                str(sources_dir),
                '--out',
                str(out_dir),
                '--generator-version',
                GENERATOR_VERSION,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads((out_dir / f'{SONG_KEY}.json').read_text(encoding='utf-8'))

    def test_transcribed_events_carry_evidence_and_ddc_recovery_needs_a_mix_attack(self):
        analysis = self.fuse('transcribed', adtof_failed=False)
        events = analysis['events']

        self.assertEqual({event['source'] for event in events}, {'adtof', 'basicPitch', 'ddcRecovered'})
        drums = [event for event in events if event['source'] == 'adtof']
        self.assertEqual({event['voice'] for event in drums}, {'kick', 'snare'})
        self.assertEqual(len(drums), len(game_beats_ms()))
        for event in drums:
            self.assertEqual(event['confidence'], HIT_ACTIVATION)
            self.assertEqual(event['corroboratedBy'], 'mixAttack')
            self.assertIsNotNone(event['beat'])
            self.assertIsNone(event['sustainEndMs'])

        for stem_name, (start_ms, end_ms, pitch, voice) in PITCHED_NOTES.items():
            [note] = [event for event in events if event['voice'] == voice]
            self.assertEqual(note['source'], 'basicPitch', stem_name)
            self.assertEqual(note['attackMs'], start_ms)
            self.assertEqual(note['sustainEndMs'], end_ms)
            self.assertEqual(note['pitchMidi'], pitch)
            self.assertAlmostEqual(note['confidence'], NOTE_POSTERIOR, places=3)
            self.assertAlmostEqual(note['sustainConfidence'], NOTE_POSTERIOR, places=3)
            self.assertEqual(note['corroboratedBy'], 'mixAttack')
            self.assertIsNotNone(note['beat'])
            self.assertIsInstance(note['audibilityDb'], float)

        for event in events:
            self.assertIsInstance(event['ddcSalience'], float)
            self.assertGreater(event['mixAttackStrength'], 0)
        [covered_peak_event] = [
            event for event in events if event['attackMs'] == COVERED_PEAK_MS and event['voice'] == 'vocal'
        ]
        self.assertEqual(covered_peak_event['ddcSalience'], PEAK_SALIENCE[COVERED_PEAK_MS])

        [recovered] = [event for event in events if event['source'] == 'ddcRecovered']
        self.assertEqual(recovered['voice'], 'mix')
        self.assertEqual(recovered['corroboratedBy'], 'mixAttack')
        self.assertEqual(recovered['attackMs'], RECOVERED_ATTACK_MS)
        self.assertEqual(recovered['confidence'], PEAK_SALIENCE[RECOVERED_PEAK_MS])
        self.assertEqual(recovered['audibilityDb'], 0)
        self.assertEqual(len(events), len(drums) + len(PITCHED_NOTES) + 1)
        self.assertFalse(any(abs(event['attackMs'] - UNSUPPORTED_PEAK_MS) < BEAT_MS / 2 for event in events))
        self.assertEqual([event['attackMs'] for event in events], sorted(event['attackMs'] for event in events))
        self.assertEqual(drum_share_at(analysis, FALLBACK_KICK_MS), 1.0)

    def test_audibility_accent_sigma_and_groups_follow_the_stem_levels_and_timing(self):
        arrays = fixture_arrays(adtof_failed=False)
        drums = np.full_like(arrays['rms_drums'], QUIET_DRUM_RMS)
        for index, beat_ms in enumerate(game_beats_ms()):
            level = LOUD_DRUM_RMS if beat_ms == ACCENT_KICK_MS else (NUDGED_DRUM_RMS if index % 4 >= 2 else QUIET_DRUM_RMS)
            first = int((beat_ms - SEGMENT_START_MS) // ENVELOPE_FRAME_MS)
            last = int((beat_ms + 50 - SEGMENT_START_MS) // ENVELOPE_FRAME_MS)
            drums[first : last + 1] = level
        arrays['rms_drums'] = drums
        jittered_ms = [
            beat_ms + STEM_JITTER_MS[index % len(STEM_JITTER_MS)] for index, beat_ms in enumerate(game_beats_ms())
        ]
        arrays['stem_onset_time_ms'] = np.array(jittered_ms, dtype=np.float64)
        arrays['stem_onset_layer'] = np.array(['kick'] * len(jittered_ms), dtype=str)
        arrays['stem_onset_strength'] = np.ones(len(jittered_ms), dtype=np.float64)
        arrays['stem_onset_pitch'] = np.full(len(jittered_ms), np.nan, dtype=np.float64)
        arrays['stem_onset_sustain_ms'] = np.zeros(len(jittered_ms), dtype=np.float64)

        analysis = self.fuse('levels', adtof_failed=False, arrays=arrays)

        residuals = np.array(jittered_ms) - np.array(game_beats_ms())
        expected_sigma = 1.4826 * float(np.median(np.abs(residuals - np.median(residuals))))
        self.assertAlmostEqual(analysis['timing']['sigmaMs'], round(expected_sigma, 2))
        self.assertFalse(analysis['timing']['simultaneityFallback'])
        events = analysis['events']
        drum_at = {event['attackMs']: event for event in events if event['source'] == 'adtof'}
        self.assertTrue(drum_at[ACCENT_KICK_MS]['accent'])
        self.assertFalse(drum_at[PLAIN_KICK_MS]['accent'])
        self.assertAlmostEqual(drum_at[ACCENT_KICK_MS]['audibilityDb'], 20 * math.log10(LOUD_DRUM_RMS / 0.1), places=1)
        [vocal] = [event for event in events if event['voice'] == 'vocal']
        self.assertAlmostEqual(vocal['audibilityDb'], 20 * math.log10(0.06 / 0.1), places=2)

        [bass] = [event for event in events if event['voice'] == 'bass']
        self.assertEqual(bass['groupId'], drum_at[bass['attackMs']]['groupId'])
        self.assertNotEqual(drum_at[PLAIN_KICK_MS]['groupId'], drum_at[ACCENT_KICK_MS]['groupId'])

    def test_sigma_ignores_on_grid_sixteenths_and_off_beat_snares(self):
        for name, offsets_ms in (('sixteenths', (0, 125, -125)), ('halftime', (0, 250))):
            with self.subTest(name):
                arrays = fixture_arrays(adtof_failed=False)
                hits_ms = [
                    beat_ms + offsets_ms[index % len(offsets_ms)] + STEM_JITTER_MS[index % len(STEM_JITTER_MS)]
                    for index, beat_ms in enumerate(game_beats_ms())
                ]
                arrays['stem_onset_time_ms'] = np.array(hits_ms, dtype=np.float64)
                arrays['stem_onset_layer'] = np.array(['snare'] * len(hits_ms), dtype=str)
                arrays['stem_onset_strength'] = np.ones(len(hits_ms), dtype=np.float64)
                arrays['stem_onset_pitch'] = np.full(len(hits_ms), np.nan, dtype=np.float64)
                arrays['stem_onset_sustain_ms'] = np.zeros(len(hits_ms), dtype=np.float64)

                analysis = self.fuse(name, adtof_failed=False, arrays=arrays)

                jitter = np.array(STEM_JITTER_MS * (len(hits_ms) // len(STEM_JITTER_MS) + 1))[: len(hits_ms)]
                expected_sigma = 1.4826 * float(np.median(np.abs(jitter - np.median(jitter))))
                self.assertAlmostEqual(analysis['timing']['sigmaMs'], round(expected_sigma, 2))

    def test_drums_scattered_off_the_grid_give_no_sigma_and_do_not_merge_separate_hits(self):
        for name, scattered_count, has_sigma in (
            ('scattered', SCATTERED_HIT_COUNT, False),
            ('mostly-on-grid', SCATTERED_HIT_COUNT // 4, True),
        ):
            with self.subTest(name):
                arrays = fixture_arrays(adtof_failed=False)
                scattered_ms = GAME_START_MS + np.arange(scattered_count) * SCATTERED_HIT_STEP_MS
                on_grid_ms = np.array(
                    [
                        beat_ms + offset_ms + STEM_JITTER_MS[index % len(STEM_JITTER_MS)]
                        for index, beat_ms in enumerate(game_beats_ms())
                        for offset_ms in (0, 250)
                    ]
                )
                hits_ms = np.sort(np.concatenate([scattered_ms, [] if not has_sigma else on_grid_ms]))
                arrays['stem_onset_time_ms'] = hits_ms.astype(np.float64)
                arrays['stem_onset_layer'] = np.array(['snare'] * len(hits_ms), dtype=str)
                arrays['stem_onset_strength'] = np.ones(len(hits_ms), dtype=np.float64)
                arrays['stem_onset_pitch'] = np.full(len(hits_ms), np.nan, dtype=np.float64)
                arrays['stem_onset_sustain_ms'] = np.zeros(len(hits_ms), dtype=np.float64)
                drum_ms = PITCHED_NOTES['vocals'][0]
                arrays['basic_pitch_vocals_start_ms'] = np.array([drum_ms + LATE_VOCAL_MS], dtype=np.float64)

                analysis = self.fuse(name, adtof_failed=False, arrays=arrays)

                self.assertEqual(analysis['timing']['sigmaMs'] is not None, has_sigma)
                self.assertEqual(analysis['timing']['simultaneityFallback'], not has_sigma)
                [vocal] = [event for event in analysis['events'] if event['voice'] == 'vocal']
                [drum] = [
                    event
                    for event in analysis['events']
                    if event['source'] == 'adtof' and event['attackMs'] == drum_ms
                ]
                self.assertNotEqual(vocal['groupId'], drum['groupId'])

    def test_detector_bias_is_removed_so_one_hit_reads_one_time_in_every_detector(self):
        arrays = fixture_arrays(adtof_failed=False)
        for name, detector in (
            ('adtof_hit_ms', 'adtof'),
            ('basic_pitch_vocals_start_ms', 'basicPitch'),
            ('basic_pitch_other_start_ms', 'basicPitch'),
            ('basic_pitch_bass_start_ms', 'basicPitch'),
            ('stem_onset_time_ms', 'stemOnset'),
            ('mix_attack_ms', 'mixOnset'),
        ):
            arrays[name] = arrays[name] + BIAS_MS[detector]

        analysis = self.fuse(
            'bias', adtof_failed=False, arrays=arrays, calibration_path=self.write_calibration('bias.json', BIAS_MS)
        )

        for start_ms, _, _, voice in PITCHED_NOTES.values():
            [note] = [event for event in analysis['events'] if event['voice'] == voice]
            [drum] = [
                event for event in analysis['events'] if event['source'] == 'adtof' and event['attackMs'] == start_ms
            ]
            self.assertEqual(note['attackMs'], start_ms)
            self.assertEqual(note['groupId'], drum['groupId'])
        self.assertIn(RECOVERED_ATTACK_MS, [attack['timeMs'] for attack in analysis['mixAttacks']])

    def test_ddc_salience_is_read_at_the_peak_the_detector_reported_before_its_bias_was_removed(self):
        ddc_bias_ms = 20
        arrays = fixture_arrays(adtof_failed=False)
        arrays['ddc_peak_ms'] = arrays['ddc_peak_ms'] + ddc_bias_ms
        arrays['ddc_salience'] = np.roll(arrays['ddc_salience'], ddc_bias_ms * ACTIVATION_FPS // 1000)

        analysis = self.fuse(
            'ddc-bias',
            adtof_failed=False,
            arrays=arrays,
            calibration_path=self.write_calibration('ddc-bias.json', {**NO_BIAS_MS, 'ddcOnset': ddc_bias_ms}),
        )

        [recovered] = [event for event in analysis['events'] if event['source'] == 'ddcRecovered']
        self.assertEqual(recovered['confidence'], PEAK_SALIENCE[RECOVERED_PEAK_MS])
        [covered_peak_event] = [
            event
            for event in analysis['events']
            if event['attackMs'] == COVERED_PEAK_MS and event['voice'] == 'vocal'
        ]
        self.assertEqual(covered_peak_event['ddcSalience'], PEAK_SALIENCE[COVERED_PEAK_MS])

    def test_the_sigma_grid_is_part_of_the_fuse_settings_hash(self):
        self.assertEqual(audio_events.SETTINGS['sigmaGridDivisors'], audio_events.SIGMA_GRID_DIVISORS)

    def test_a_chord_is_one_attack_and_only_a_melody_note_is_confirmed_by_its_own_stem(self):
        arrays = fixture_arrays(adtof_failed=False)
        frame_ms = arrays['basic_pitch_other_frame_ms']
        lonely_ms = 8250.0
        for stem_name, starts in (
            ('other', [4000.0 + CHORD_SPREAD_MS * index for index in range(len(CHORD_PITCHES))] + [lonely_ms]),
            ('vocals', [lonely_ms]),
        ):
            pitches = [*CHORD_PITCHES, 72] if stem_name == 'other' else [64]
            posteriors = np.zeros((len(frame_ms), 88), dtype=np.float32)
            for index, (start_ms, pitch) in enumerate(zip(starts, pitches)):
                posteriors[(frame_ms >= start_ms) & (frame_ms < start_ms + 600), pitch - 21] = 0.5 + 0.1 * index
            prefix = f'basic_pitch_{stem_name}'
            arrays[f'{prefix}_start_ms'] = np.array(starts, dtype=np.float64)
            arrays[f'{prefix}_end_ms'] = np.array(starts, dtype=np.float64) + 600
            arrays[f'{prefix}_pitch'] = np.array(pitches, dtype=np.int64)
            arrays[f'{prefix}_posteriors'] = posteriors
        arrays['stem_onset_time_ms'] = np.array([lonely_ms, lonely_ms], dtype=np.float64)
        arrays['stem_onset_layer'] = np.array(['melody', 'vocal'], dtype=str)
        arrays['stem_onset_strength'] = np.ones(2, dtype=np.float64)
        arrays['stem_onset_pitch'] = np.full(2, np.nan, dtype=np.float64)
        arrays['stem_onset_sustain_ms'] = np.zeros(2, dtype=np.float64)

        events = self.fuse('chord', adtof_failed=False, arrays=arrays)['events']

        chord, lonely = [event for event in events if event['voice'] == 'melody']
        self.assertEqual(chord['pitchMidi'], CHORD_PITCHES[-1])
        self.assertEqual(chord['corroboratedBy'], 'mixAttack')
        self.assertEqual((lonely['attackMs'], lonely['corroboratedBy']), (lonely_ms, 'stemOnset'))
        [vocal] = [event for event in events if event['voice'] == 'vocal']
        self.assertIsNone(vocal['corroboratedBy'])

    def test_a_quiet_stretch_is_confirmed_by_its_own_peaks_and_silence_stays_empty(self):
        quiet_ms = 8100
        arrays = fixture_arrays(adtof_failed=False)
        arrays['mix_attack_ms'] = np.array([2000.0, 2500.0], dtype=np.float64)
        arrays['mix_attack_strength'] = np.ones(2, dtype=np.float64)
        arrays['ddc_peak_ms'] = np.array([], dtype=np.float64)
        for prefix in ('basic_pitch_other', 'basic_pitch_vocals'):
            arrays[f'{prefix}_start_ms'] = np.array([float(quiet_ms)])
            arrays[f'{prefix}_end_ms'] = np.array([quiet_ms + 600.0])
            arrays[f'{prefix}_posteriors'] = np.full_like(arrays[f'{prefix}_posteriors'], NOTE_POSTERIOR)
        for name, peaks_ms, expected in (('quiet', [quiet_ms], 'mixAttack'), ('silent', [], None)):
            with self.subTest(name):
                envelope = np.zeros_like(arrays['mix_envelope'])
                for peak_ms in peaks_ms:
                    frame = round((peak_ms - SEGMENT_START_MS) / ENVELOPE_FRAME_MS)
                    envelope[frame - 100 : frame + 100] = 0.01
                    envelope[frame] = 0.02
                events = self.fuse(name, adtof_failed=False, arrays={**arrays, 'mix_envelope': envelope})['events']
                pitched = [event for event in events if event['attackMs'] == quiet_ms]
                self.assertEqual({event['voice'] for event in pitched}, {'melody', 'vocal'})
                self.assertEqual({event['corroboratedBy'] for event in pitched}, {expected})

    def test_failed_adtof_falls_back_to_stem_onset_drums(self):
        analysis = self.fuse('adtof-failed', adtof_failed=True)

        statuses = {model['name']: (model['status'], model['reason']) for model in analysis['models']}
        self.assertEqual(statuses['adtof'], ('failed', 'RuntimeError: fixture failure'))
        source_status = json.loads(
            (self.work_dir / 'adtof-failed' / 'sources' / SONG_KEY / 'sources.json').read_text(encoding='utf-8')
        )['status']
        self.assertEqual(source_status['stemOnset']['status'], 'fallback')
        drums = {
            event['attackMs']: event
            for event in analysis['events']
            if event['voice'] in ('kick', 'snare', 'hat', 'tom', 'cymbal')
        }
        self.assertEqual(set(drums), {FALLBACK_KICK_MS, OFF_GRID_SNARE_MS, FALLBACK_HAT_MS})
        self.assertEqual({event['source'] for event in drums.values()}, {'stemOnset'})
        self.assertEqual(drums[FALLBACK_KICK_MS]['voice'], 'kick')
        self.assertEqual(drums[FALLBACK_KICK_MS]['corroboratedBy'], 'mixAttack')
        self.assertEqual(drums[FALLBACK_HAT_MS]['voice'], 'hat')
        self.assertIsNone(drums[FALLBACK_HAT_MS]['corroboratedBy'])
        self.assertEqual(drum_share_at(analysis, FALLBACK_KICK_MS), 0.5)


if __name__ == '__main__':
    unittest.main()
