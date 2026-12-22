import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = 'pocketbase/seed/chartgen/analyze_audio.py'
GENERATOR_VERSION = 'rhythm-test-1'
TEMPO_CORRECTION_MARGIN = 0.1
SAMPLE_RATE = 44100
LENGTH_MS = 16000
FIRST_CLICK_MS = 1000
CLICK_INTERVALS_MS = [500] * 8 + [460] * 8 + [520] * 8
SONG_KEY = 'ytSynthetic'
VIDEO_ID = 'synthetic'
GAME_START_MS = 2000
GAME_END_MS = 12000
DRUM_VOICES = ('kick', 'snare', 'hat', 'tom', 'cymbal')
VOICES = (*DRUM_VOICES, 'bass', 'vocal', 'melody', 'mix')
MODEL_NAMES = ['beat_this', 'demucs', 'basic_pitch', 'adtof', 'ddc_onset']
TRANSCRIBED_SOURCES = ('adtof', 'basicPitch', 'ddcRecovered')
CLICK_TOLERANCE_MS = 20
MIN_CLICK_MATCH_RATIO = 0.8


def click_times_ms():
    times_ms = [FIRST_CLICK_MS]
    for interval_ms in CLICK_INTERVALS_MS:
        times_ms.append(times_ms[-1] + interval_ms)
    return times_ms


def write_synthetic_audio(path):
    rng = np.random.default_rng(7)
    signal = np.zeros(SAMPLE_RATE * LENGTH_MS // 1000)
    for index, time_ms in enumerate(click_times_ms()):
        start = SAMPLE_RATE * time_ms // 1000
        if index % 2 == 0:
            length = SAMPLE_RATE * 300 // 1000
            t = np.arange(length) / SAMPLE_RATE
            frequency = 50 + 100 * np.exp(-t * 30)
            phase = 2 * np.pi * np.cumsum(frequency) / SAMPLE_RATE
            sound = 0.9 * np.sin(phase) * np.exp(-t * 8)
        else:
            length = SAMPLE_RATE * 120 // 1000
            t = np.arange(length) / SAMPLE_RATE
            sound = (0.5 * rng.standard_normal(length) + 0.4 * np.sin(2 * np.pi * 190 * t)) * np.exp(-t * 35)
        signal[start : start + length] += sound
    for start_ms, end_ms, frequency in [(2500, 4500, 440.0), (6000, 8000, 659.3), (9500, 11500, 523.3)]:
        start = SAMPLE_RATE * start_ms // 1000
        end = SAMPLE_RATE * end_ms // 1000
        t = np.arange(end - start) / SAMPLE_RATE
        envelope = np.minimum(1, np.minimum(t, t[-1] - t) / 0.02)
        signal[start:end] += 0.3 * np.sin(2 * np.pi * frequency * t) * envelope
    for start_ms, end_ms, frequency in [(2000, 2900, 98.0), (5000, 5900, 82.4), (8500, 9400, 110.0)]:
        start = SAMPLE_RATE * start_ms // 1000
        end = SAMPLE_RATE * end_ms // 1000
        t = np.arange(end - start) / SAMPLE_RATE
        envelope = np.minimum(1, np.minimum(t, t[-1] - t) / 0.02)
        tone = sum(np.sin(2 * np.pi * frequency * harmonic * t) / harmonic for harmonic in range(1, 5))
        signal[start:end] += 0.3 * tone * envelope
    for start_ms, end_ms, frequency in [(3000, 4000, 293.7), (7000, 8000, 329.6), (10000, 11000, 261.6)]:
        start = SAMPLE_RATE * start_ms // 1000
        end = SAMPLE_RATE * end_ms // 1000
        t = np.arange(end - start) / SAMPLE_RATE
        envelope = np.minimum(1, np.minimum(t, t[-1] - t) / 0.05)
        phase = 2 * np.pi * np.cumsum(frequency * (1 + 0.02 * np.sin(2 * np.pi * 5.5 * t))) / SAMPLE_RATE
        voice = sum(
            np.sin(phase * harmonic) * np.exp(-((frequency * harmonic - 700) ** 2) / 2e5) for harmonic in range(1, 9)
        )
        signal[start:end] += 0.25 * voice * envelope
    sf.write(str(path), np.stack([signal, signal], axis=1) * 0.5, SAMPLE_RATE, subtype='PCM_16')


def write_manifest(path, songs):
    path.write_text(json.dumps({'songs': songs}), encoding='utf-8')


NO_BIAS_MS = {detector: 0 for detector in ('adtof', 'basicPitch', 'stemOnset', 'mixOnset', 'ddcOnset')}


def write_calibration(path, margin):
    path.write_text(
        json.dumps({'calibrationVersion': 2, 'tempoCorrectionMargin': margin, 'detectorBiasMs': NO_BIAS_MS}),
        encoding='utf-8',
    )


def manifest_song(key, video_id):
    return {'key': key, 'youtubeVideoId': video_id, 'gameStartMs': GAME_START_MS, 'gameEndMs': GAME_END_MS}


class AnalyzeAudioTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work_dir = Path(tempfile.mkdtemp())
        cls.audio_dir = cls.work_dir / 'audio'
        cls.audio_dir.mkdir()
        cls.audio_path = cls.audio_dir / f'{VIDEO_ID}.wav'
        write_synthetic_audio(cls.audio_path)
        cls.manifest_path = cls.work_dir / 'manifest.json'
        write_manifest(cls.manifest_path, [manifest_song(SONG_KEY, VIDEO_ID)])
        cls.calibration_path = cls.work_dir / 'calibration.json'
        write_calibration(cls.calibration_path, TEMPO_CORRECTION_MARGIN)
        cls.sources_dir = cls.work_dir / 'sources'
        cls.out_dir = cls.work_dir / 'features'
        cls.first_run = cls.analyze(cls.sources_dir, cls.out_dir)
        cls.output_path = cls.out_dir / f'{SONG_KEY}.json'
        cls.first_bytes = cls.output_path.read_bytes()
        cls.analysis = json.loads(cls.first_bytes)
        cls.sources_bytes = (cls.sources_dir / SONG_KEY / 'sources.json').read_bytes()

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work_dir)

    @classmethod
    def analyze(
        cls, sources_dir, out_dir, *extra_args, manifest_path=None, calibration_path=None, generator_version=None
    ):
        return subprocess.run(
            [
                sys.executable,
                SCRIPT,
                '--manifest',
                str(manifest_path or cls.manifest_path),
                '--audio-dir',
                str(cls.audio_dir),
                '--calibration',
                str(calibration_path or cls.calibration_path),
                '--sources',
                str(sources_dir),
                '--out',
                str(out_dir),
                '--generator-version',
                generator_version or GENERATOR_VERSION,
                *extra_args,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
        )

    def copy_dirs(self, name):
        sources_dir = self.work_dir / name / 'sources'
        out_dir = self.work_dir / name / 'features'
        shutil.copytree(self.sources_dir, sources_dir)
        shutil.copytree(self.out_dir, out_dir)
        return sources_dir, out_dir

    def test_writes_analysis_v3_contract(self):
        self.assertEqual(self.first_run.returncode, 0, self.first_run.stderr)
        analysis = self.analysis
        self.assertEqual(
            list(analysis),
            [
                'analyzerVersion',
                'generatorVersion',
                'cacheKey',
                'songKey',
                'audio',
                'audioToVideoOffsetMs',
                'rangeMs',
                'models',
                'timing',
                'tempoMap',
                'mixAttacks',
                'events',
            ],
        )
        sha256 = hashlib.sha256(self.audio_path.read_bytes()).hexdigest()
        self.assertEqual(analysis['analyzerVersion'], 3)
        self.assertEqual(analysis['generatorVersion'], GENERATOR_VERSION)
        self.assertEqual(analysis['songKey'], SONG_KEY)
        self.assertEqual(analysis['audio']['fileName'], f'{VIDEO_ID}.wav')
        self.assertEqual(analysis['audio']['sha256'], sha256)
        self.assertEqual(analysis['audioToVideoOffsetMs'], 0)
        self.assertEqual(analysis['rangeMs'], {'startMs': GAME_START_MS, 'endMs': GAME_END_MS})
        self.assertEqual(analysis['cacheKey']['analyzerVersion'], 3)
        self.assertEqual(analysis['cacheKey']['wavSha256'], sha256)
        self.assertNotIn('generatorVersion', analysis['cacheKey'])
        for name in ('modelManifestSha256', 'settingsSha256', 'fuseSettingsSha256', 'calibrationSha256'):
            self.assertRegex(analysis['cacheKey'][name], '^[0-9a-f]{64}$')

        self.assertEqual([model['name'] for model in analysis['models']], MODEL_NAMES)
        for model in analysis['models']:
            self.assertEqual(model['status'], 'used', model['reason'])
            self.assertTrue(model['version'])
            self.assertTrue(model['license'])
            self.assertGreater(len(model['files']), 0)
            for file in model['files']:
                self.assertRegex(file['sha256'], '^[0-9a-f]{64}$')

        timing = analysis['timing']
        self.assertEqual(
            set(timing['frameMs']), {'beatThis', 'stemOnset', 'mixOnset', 'basicPitch', 'adtof', 'ddcOnset'}
        )
        self.assertEqual(timing['simultaneityFallback'], timing['sigmaMs'] is None)

        segments = analysis['tempoMap']['segments']
        self.assertGreater(len(segments), 0)
        for segment in segments:
            self.assertIn(segment['kind'], ('gridded', 'free'))
            self.assertIn(segment['hypothesis'], ('x0.5', 'x1', 'x2'))
            self.assertEqual(segment['beatsMs'], sorted(segment['beatsMs']))
            self.assertTrue(set(segment['downbeatsMs']) <= set(segment['beatsMs']))
        gridded_beats_ms = [beat_ms for segment in segments for beat_ms in segment['beatsMs']]
        self.assertGreater(len(gridded_beats_ms), 0)

        attack_times_ms = [attack['timeMs'] for attack in analysis['mixAttacks']]
        self.assertGreater(len(attack_times_ms), 0)
        self.assertEqual(attack_times_ms, sorted(attack_times_ms))

        events = analysis['events']
        self.assertGreater(len(events), 0)
        self.assertEqual([event['attackMs'] for event in events], sorted(event['attackMs'] for event in events))
        groups = {}
        for event in events:
            self.assertEqual(
                list(event),
                [
                    'id',
                    'voice',
                    'source',
                    'corroboratedBy',
                    'attackMs',
                    'confidence',
                    'groupId',
                    'mixAttackStrength',
                    'ddcSalience',
                    'audibilityDb',
                    'accent',
                    'pitchMidi',
                    'sustainEndMs',
                    'sustainConfidence',
                    'beat',
                ],
            )
            self.assertIn(event['voice'], VOICES)
            self.assertIn(event['source'], TRANSCRIBED_SOURCES)
            self.assertIn(event['corroboratedBy'], ('mixAttack', 'ddcOnset', 'stemOnset', None))
            self.assertGreaterEqual(event['confidence'], 0)
            self.assertLessEqual(event['confidence'], 1)
            self.assertGreaterEqual(event['attackMs'], GAME_START_MS - 1000)
            self.assertLessEqual(event['attackMs'], GAME_END_MS + 1000)
            groups.setdefault(event['groupId'], []).append(event['voice'])
            if event['sustainEndMs'] is not None:
                self.assertGreater(event['sustainEndMs'], event['attackMs'])
        for voices in groups.values():
            self.assertEqual(len(voices), len(set(voices)))
        event_voices = {event['voice'] for event in events}
        self.assertTrue(event_voices & set(DRUM_VOICES))
        self.assertTrue({'vocal', 'melody', 'bass'} <= event_voices)

        drum_times_ms = [
            event['attackMs']
            for event in events
            if event['voice'] in DRUM_VOICES and GAME_START_MS <= event['attackMs'] <= GAME_END_MS
        ]
        self.assertGreater(len(drum_times_ms), 0)
        matched = [
            drum_ms
            for drum_ms in drum_times_ms
            if any(abs(drum_ms - time_ms) <= CLICK_TOLERANCE_MS for time_ms in click_times_ms())
        ]
        self.assertGreaterEqual(len(matched) / len(drum_times_ms), MIN_CLICK_MATCH_RATIO)

        sources = json.loads(self.sources_bytes)
        self.assertEqual(sources['generatorVersion'], GENERATOR_VERSION)
        self.assertEqual(
            sources['cacheKey'], {name: analysis['cacheKey'][name] for name in sources['cacheKey']}
        )
        self.assertEqual(
            sorted(path.name for path in (self.sources_dir / SONG_KEY / 'stems').iterdir()),
            ['bass.wav', 'drums.wav', 'other.wav', 'vocals.wav'],
        )

    def test_same_request_skips_existing_output(self):
        sources_dir, out_dir = self.copy_dirs('skip')
        output_path = out_dir / f'{SONG_KEY}.json'
        before_ns = output_path.stat().st_mtime_ns

        result = self.analyze(sources_dir, out_dir)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(output_path.stat().st_mtime_ns, before_ns)
        self.assertEqual(output_path.read_bytes(), self.first_bytes)

    def test_changed_generator_version_alone_rebuilds_nothing(self):
        sources_dir, out_dir = self.copy_dirs('generator')
        output_path = out_dir / f'{SONG_KEY}.json'
        sources_path = sources_dir / SONG_KEY / 'sources.json'
        before_ns = (output_path.stat().st_mtime_ns, sources_path.stat().st_mtime_ns)

        result = self.analyze(sources_dir, out_dir, generator_version='rhythm-test-2')

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((output_path.stat().st_mtime_ns, sources_path.stat().st_mtime_ns), before_ns)
        self.assertEqual(json.loads(output_path.read_bytes())['generatorVersion'], GENERATOR_VERSION)
        self.assertEqual(json.loads(sources_path.read_bytes())['generatorVersion'], GENERATOR_VERSION)

    def test_changed_margin_rebuilds_fuse_only(self):
        sources_dir, out_dir = self.copy_dirs('margin')
        output_path = out_dir / f'{SONG_KEY}.json'
        sources_path = sources_dir / SONG_KEY / 'sources.json'
        sources_ns = sources_path.stat().st_mtime_ns
        calibration_path = self.work_dir / 'calibration-margin.json'
        write_calibration(calibration_path, TEMPO_CORRECTION_MARGIN * 2)

        result = self.analyze(sources_dir, out_dir, calibration_path=calibration_path)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(sources_path.stat().st_mtime_ns, sources_ns)
        analysis = json.loads(output_path.read_bytes())
        self.assertNotEqual(analysis['cacheKey']['calibrationSha256'], self.analysis['cacheKey']['calibrationSha256'])

    def test_force_reanalysis_reproduces_same_bytes(self):
        sources_dir, out_dir = self.copy_dirs('force')
        output_path = out_dir / f'{SONG_KEY}.json'
        before_ns = output_path.stat().st_mtime_ns

        result = self.analyze(sources_dir, out_dir, '--force')

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotEqual(output_path.stat().st_mtime_ns, before_ns)
        self.assertEqual(output_path.read_bytes(), self.first_bytes)

    def test_changed_audio_offset_reanalyzes(self):
        sources_dir, out_dir = self.copy_dirs('offset')
        sources_path = sources_dir / SONG_KEY / 'sources.json'

        result = self.analyze(sources_dir, out_dir, '--audio-offset-ms', '500')

        self.assertEqual(result.returncode, 0, result.stderr)
        analysis = json.loads((out_dir / f'{SONG_KEY}.json').read_text(encoding='utf-8'))
        self.assertEqual(analysis['audioToVideoOffsetMs'], 500)
        self.assertEqual(analysis['rangeMs'], {'startMs': GAME_START_MS - 500, 'endMs': GAME_END_MS - 500})
        sources = json.loads(sources_path.read_text(encoding='utf-8'))
        self.assertEqual(sources['cacheKey']['audioToVideoOffsetMs'], 500)

    def test_fuse_stage_without_source_cache_fails_the_song(self):
        sources_dir, out_dir = self.copy_dirs('fuse-missing')
        (sources_dir / SONG_KEY / 'arrays.npz').unlink()
        (sources_dir / SONG_KEY / 'sources.json').unlink()
        output_path = out_dir / f'{SONG_KEY}.json'
        calibration_path = self.work_dir / 'calibration-fuse.json'
        write_calibration(calibration_path, TEMPO_CORRECTION_MARGIN * 3)

        result = self.analyze(sources_dir, out_dir, '--stage', 'fuse', calibration_path=calibration_path)

        self.assertEqual(result.returncode, 1)
        self.assertIn(SONG_KEY, result.stderr)
        self.assertIn('sources.json', result.stderr)
        self.assertEqual(output_path.read_bytes(), self.first_bytes)
        self.assertFalse((sources_dir / SONG_KEY / 'sources.json').exists())

    def test_missing_audio_song_is_skipped_with_failure_exit(self):
        sources_dir, out_dir = self.copy_dirs('missing')
        manifest_path = self.work_dir / 'manifest-missing.json'
        write_manifest(manifest_path, [manifest_song(SONG_KEY, VIDEO_ID), manifest_song('ytMissing', 'missing')])

        result = self.analyze(sources_dir, out_dir, manifest_path=manifest_path)

        self.assertEqual(result.returncode, 1)
        self.assertFalse((out_dir / 'ytMissing.json').exists())
        self.assertEqual((out_dir / f'{SONG_KEY}.json').read_bytes(), self.first_bytes)


if __name__ == '__main__':
    unittest.main()
