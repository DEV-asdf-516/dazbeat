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
SAMPLE_RATE = 44100
LENGTH_MS = 16000
FIRST_CLICK_MS = 1000
CLICK_INTERVALS_MS = [500] * 8 + [460] * 8 + [520] * 8
SONG_KEY = 'ytSynthetic'
VIDEO_ID = 'synthetic'
GAME_START_MS = 2000
GAME_END_MS = 12000
DRUM_LAYERS = ('kick', 'snare', 'hat')
PITCHED_LAYERS = ('vocal', 'melody')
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
            length = SAMPLE_RATE * 150 // 1000
            t = np.arange(length) / SAMPLE_RATE
            frequency = 150 * (45 / 150) ** (t / t[-1])
            phase = 2 * np.pi * np.cumsum(frequency) / SAMPLE_RATE
            sound = 0.9 * np.sin(phase) * np.exp(-t * 25)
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
    sf.write(str(path), np.stack([signal, signal], axis=1) * 0.5, SAMPLE_RATE, subtype='PCM_16')


def write_manifest(path, songs):
    path.write_text(json.dumps({'songs': songs}), encoding='utf-8')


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
        cls.out_dir = cls.work_dir / 'features'
        cls.first_run = cls.analyze(cls.manifest_path, cls.out_dir)
        cls.output_path = cls.out_dir / f'{SONG_KEY}.json'
        cls.first_bytes = cls.output_path.read_bytes()
        cls.analysis = json.loads(cls.first_bytes)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work_dir)

    @classmethod
    def analyze(cls, manifest_path, out_dir, *extra_args):
        return subprocess.run(
            [
                sys.executable,
                SCRIPT,
                '--manifest',
                str(manifest_path),
                '--audio-dir',
                str(cls.audio_dir),
                '--out',
                str(out_dir),
                *extra_args,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
        )

    def copy_out_dir(self, name):
        target = self.work_dir / name
        shutil.copytree(self.out_dir, target)
        return target

    def test_writes_analysis_json_contract(self):
        self.assertEqual(self.first_run.returncode, 0, self.first_run.stderr)
        analysis = self.analysis
        self.assertEqual(
            list(analysis),
            ['analyzerVersion', 'songKey', 'audio', 'audioToVideoOffsetMs', 'rangeMs', 'beats', 'onsets'],
        )
        self.assertEqual(analysis['analyzerVersion'], 2)
        self.assertEqual(analysis['songKey'], SONG_KEY)
        self.assertEqual(analysis['audio']['fileName'], f'{VIDEO_ID}.wav')
        self.assertEqual(analysis['audio']['sha256'], hashlib.sha256(self.audio_path.read_bytes()).hexdigest())
        self.assertEqual(analysis['audioToVideoOffsetMs'], 0)
        self.assertEqual(analysis['rangeMs'], {'startMs': GAME_START_MS, 'endMs': GAME_END_MS})

        beat_times_ms = [beat['timeMs'] for beat in analysis['beats']]
        self.assertGreater(len(beat_times_ms), 0)
        self.assertEqual(beat_times_ms, sorted(beat_times_ms))
        for beat in analysis['beats']:
            self.assertEqual(list(beat), ['timeMs', 'isDownbeat'])

        onsets = analysis['onsets']
        self.assertGreater(len(onsets), 0)
        self.assertEqual(onsets, sorted(onsets, key=lambda onset: (onset['timeMs'], onset['layer'])))
        for onset in onsets:
            self.assertEqual(list(onset), ['layer', 'timeMs', 'strength', 'pitchMidi', 'sustainMs'])
            self.assertIn(onset['layer'], (*DRUM_LAYERS, 'bass', *PITCHED_LAYERS))
            self.assertGreaterEqual(onset['timeMs'], GAME_START_MS - 1000)
            self.assertLessEqual(onset['timeMs'], GAME_END_MS + 1000)
            self.assertGreaterEqual(onset['strength'], 0)
            self.assertLessEqual(onset['strength'], 2)
            if onset['pitchMidi'] is not None:
                self.assertIn(onset['layer'], PITCHED_LAYERS)
            if onset['layer'] not in PITCHED_LAYERS:
                self.assertEqual(onset['sustainMs'], 0)

        drum_times_ms = [onset['timeMs'] for onset in onsets if onset['layer'] in DRUM_LAYERS]
        game_clicks_ms = [time_ms for time_ms in click_times_ms() if GAME_START_MS <= time_ms <= GAME_END_MS]
        matched = [
            time_ms
            for time_ms in game_clicks_ms
            if any(abs(drum_ms - time_ms) <= CLICK_TOLERANCE_MS for drum_ms in drum_times_ms)
        ]
        self.assertGreaterEqual(len(matched) / len(game_clicks_ms), MIN_CLICK_MATCH_RATIO)

    def test_same_request_skips_existing_output(self):
        out_dir = self.copy_out_dir('skip')
        output_path = out_dir / f'{SONG_KEY}.json'
        before_ns = output_path.stat().st_mtime_ns

        result = self.analyze(self.manifest_path, out_dir)

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(output_path.stat().st_mtime_ns, before_ns)
        self.assertEqual(output_path.read_bytes(), self.first_bytes)

    def test_force_reanalysis_reproduces_same_bytes(self):
        out_dir = self.copy_out_dir('force')
        output_path = out_dir / f'{SONG_KEY}.json'
        before_ns = output_path.stat().st_mtime_ns

        result = self.analyze(self.manifest_path, out_dir, '--force')

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotEqual(output_path.stat().st_mtime_ns, before_ns)
        self.assertEqual(output_path.read_bytes(), self.first_bytes)

    def test_changed_audio_offset_reanalyzes(self):
        out_dir = self.copy_out_dir('offset')

        result = self.analyze(self.manifest_path, out_dir, '--audio-offset-ms', '500')

        self.assertEqual(result.returncode, 0, result.stderr)
        analysis = json.loads((out_dir / f'{SONG_KEY}.json').read_text(encoding='utf-8'))
        self.assertEqual(analysis['audioToVideoOffsetMs'], 500)
        self.assertEqual(analysis['rangeMs'], {'startMs': GAME_START_MS - 500, 'endMs': GAME_END_MS - 500})

    def test_missing_audio_song_is_skipped_with_failure_exit(self):
        out_dir = self.copy_out_dir('missing')
        manifest_path = self.work_dir / 'manifest-missing.json'
        write_manifest(manifest_path, [manifest_song(SONG_KEY, VIDEO_ID), manifest_song('ytMissing', 'missing')])

        result = self.analyze(manifest_path, out_dir)

        self.assertEqual(result.returncode, 1)
        self.assertFalse((out_dir / 'ytMissing.json').exists())
        self.assertEqual((out_dir / f'{SONG_KEY}.json').read_bytes(), self.first_bytes)


if __name__ == '__main__':
    unittest.main()
