import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = 'pocketbase/seed/chartgen/onset_envelope.py'
SAMPLE_RATE = 44100
AUDIO_LENGTH_MS = 8000
CLICK_TIMES_MS = (2000, 3000, 4000)
CLICK_LENGTH_MS = 10
SILENT_MS = 5500
GAME_START_MS = 1500
GAME_END_MS = 6000
SEARCH_MS = 35


def envelope_peak(envelope, video_ms):
    hop_ms = envelope['hopMs']
    first = max(0, int((video_ms - SEARCH_MS - envelope['startMs']) // hop_ms))
    last = int((video_ms + SEARCH_MS - envelope['startMs']) // hop_ms) + 1
    return max(envelope['values'][first : last + 1])


class OnsetEnvelopeTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.audio_dir = self.root / 'audio'
        self.audio_dir.mkdir()
        self.out_dir = self.root / 'envelopes'
        samples = np.zeros(AUDIO_LENGTH_MS * SAMPLE_RATE // 1000, dtype=np.float32)
        rng = np.random.default_rng(7)
        for click_ms in CLICK_TIMES_MS:
            begin = click_ms * SAMPLE_RATE // 1000
            length = CLICK_LENGTH_MS * SAMPLE_RATE // 1000
            samples[begin : begin + length] = rng.uniform(-0.8, 0.8, length)
        sf.write(self.audio_dir / 'vid-a.wav', samples, SAMPLE_RATE)
        self.manifest = self.root / 'manifest.json'
        self.manifest.write_text(
            json.dumps(
                {
                    'songs': [
                        {
                            'key': 'songA',
                            'youtubeVideoId': 'vid-a',
                            'gameStartMs': GAME_START_MS,
                            'gameEndMs': GAME_END_MS,
                        },
                        {
                            'key': 'songB',
                            'youtubeVideoId': 'vid-missing',
                            'gameStartMs': GAME_START_MS,
                            'gameEndMs': GAME_END_MS,
                        },
                    ]
                }
            ),
            encoding='utf-8',
        )

    def tearDown(self):
        self.temp_dir.cleanup()

    def run_script(self, *song_keys, audio_offset_ms=0):
        return subprocess.run(
            [
                sys.executable,
                SCRIPT,
                '--manifest',
                str(self.manifest),
                '--audio-dir',
                str(self.audio_dir),
                '--out',
                str(self.out_dir),
                '--audio-offset-ms',
                str(audio_offset_ms),
                *song_keys,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_rises_at_hits_stays_low_in_silence_and_reuses_the_cache(self):
        result = self.run_script('songA')

        self.assertEqual(result.returncode, 0, result.stderr)
        out_path = self.out_dir / 'songA.json'
        envelope = json.loads(out_path.read_text(encoding='utf-8'))
        self.assertEqual(envelope['songKey'], 'songA')
        self.assertAlmostEqual(envelope['startMs'], GAME_START_MS - 1000 - envelope['hopMs'])
        for click_ms in CLICK_TIMES_MS:
            self.assertGreater(envelope_peak(envelope, click_ms), 0.5)
        self.assertLess(envelope_peak(envelope, SILENT_MS), 0.1)
        modified_ns = out_path.stat().st_mtime_ns

        self.assertEqual(self.run_script('songA').returncode, 0)
        self.assertEqual(out_path.stat().st_mtime_ns, modified_ns)

    def test_reports_songs_without_audio_and_rejects_unknown_keys(self):
        result = self.run_script()

        self.assertEqual(result.returncode, 1)
        self.assertIn('songB', result.stderr)
        self.assertTrue((self.out_dir / 'songA.json').exists())
        self.assertEqual(self.run_script('unknownSong').returncode, 2)

    def test_reads_the_game_range_of_the_wav_shifted_by_the_audio_offset(self):
        audio_offset_ms = 300

        result = self.run_script('songA', audio_offset_ms=audio_offset_ms)

        self.assertEqual(result.returncode, 0, result.stderr)
        envelope = json.loads((self.out_dir / 'songA.json').read_text(encoding='utf-8'))
        self.assertAlmostEqual(envelope['startMs'], GAME_START_MS - audio_offset_ms - 1000 - envelope['hopMs'])
        self.assertEqual(envelope['endMs'], GAME_END_MS - audio_offset_ms + 1000)
        for click_ms in CLICK_TIMES_MS:
            self.assertGreater(envelope_peak(envelope, click_ms), 0.5)


if __name__ == '__main__':
    unittest.main()
