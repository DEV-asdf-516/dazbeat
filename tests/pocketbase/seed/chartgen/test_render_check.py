import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
import soundfile as sf

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = 'pocketbase/seed/chartgen/render_check.py'
SAMPLE_RATE = 44100
AUDIO_LENGTH_MS = 10000
AUDIO_TO_VIDEO_OFFSET_MS = 200
CHART_OFFSET_MS = 7
FIRST_BEAT_AUDIO_MS = 1000
BEAT_INTERVAL_MS = 500
BEAT_COUNT = 12
BEATS_PER_BAR = 4
START_MS = 500
END_MS = 5000
TAP_VIDEO_MS = 1800
HOLD_VIDEO_MS = 3450
HOLD_END_VIDEO_MS = 3950
SILENT_BEAT_VIDEO_MS = 2200
RMS_WINDOW_MS = 20


def rms(samples, video_ms, window_ms):
    begin = round((video_ms - START_MS) * SAMPLE_RATE / 1000)
    end = begin + round(window_ms * SAMPLE_RATE / 1000)
    window = samples[min(begin, end) : max(begin, end)]
    return float(np.sqrt(np.mean(np.square(window))))


class RenderCheckTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.audio_path = self.root / 'silent.wav'
        sf.write(str(self.audio_path), np.zeros(SAMPLE_RATE * AUDIO_LENGTH_MS // 1000), SAMPLE_RATE, subtype='PCM_16')
        self.features_path = self.root / 'features.json'
        self.features_path.write_text(
            json.dumps(
                {
                    'audioToVideoOffsetMs': AUDIO_TO_VIDEO_OFFSET_MS,
                    'beats': [
                        {
                            'timeMs': FIRST_BEAT_AUDIO_MS + BEAT_INTERVAL_MS * index,
                            'isDownbeat': index % BEATS_PER_BAR == 0,
                        }
                        for index in range(BEAT_COUNT)
                    ],
                    'onsets': [],
                }
            ),
            encoding='utf-8',
        )
        self.chart_path = self.root / 'chart.json'
        self.chart_path.write_text(
            json.dumps(
                {
                    'songId': 'synthetic',
                    'difficulty': 'easy',
                    'laneCount': 4,
                    'offsetMs': CHART_OFFSET_MS,
                    'notes': [
                        {'type': 'tap', 'timeMs': TAP_VIDEO_MS + CHART_OFFSET_MS, 'lane': 1},
                        {
                            'type': 'hold',
                            'timeMs': HOLD_VIDEO_MS + CHART_OFFSET_MS,
                            'endTimeMs': HOLD_END_VIDEO_MS + CHART_OFFSET_MS,
                            'lane': 3,
                        },
                    ],
                }
            ),
            encoding='utf-8',
        )
        self.out_path = self.root / 'out' / 'check.wav'

    def tearDown(self):
        self.temp_dir.cleanup()

    def run_cli(self, *extra_args, start_ms=START_MS, end_ms=END_MS):
        return subprocess.run(
            [
                sys.executable,
                SCRIPT,
                '--audio',
                str(self.audio_path),
                '--features',
                str(self.features_path),
                '--chart',
                str(self.chart_path),
                '--start-ms',
                str(start_ms),
                '--end-ms',
                str(end_ms),
                '--out',
                str(self.out_path),
                *extra_args,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_writes_stereo_pcm_with_note_clicks(self):
        result = self.run_cli()

        self.assertEqual(result.returncode, 0, result.stderr)
        info = sf.info(str(self.out_path))
        self.assertEqual(info.samplerate, SAMPLE_RATE)
        self.assertEqual(info.channels, 2)
        self.assertEqual(info.subtype, 'PCM_16')
        self.assertEqual(info.frames, round((END_MS - START_MS) * SAMPLE_RATE / 1000))
        samples, _ = sf.read(str(self.out_path), always_2d=True)
        for note_ms in (TAP_VIDEO_MS, HOLD_VIDEO_MS):
            with self.subTest(note_ms=note_ms):
                self.assertGreater(rms(samples, note_ms, RMS_WINDOW_MS), rms(samples, note_ms, -RMS_WINDOW_MS))

    def test_no_beats_leaves_beat_positions_silent(self):
        result = self.run_cli('--no-beats')

        self.assertEqual(result.returncode, 0, result.stderr)
        samples, _ = sf.read(str(self.out_path), always_2d=True)
        self.assertEqual(rms(samples, SILENT_BEAT_VIDEO_MS, RMS_WINDOW_MS), 0)
        self.assertGreater(rms(samples, TAP_VIDEO_MS, RMS_WINDOW_MS), 0)

    def test_beats_are_clicked_by_default(self):
        result = self.run_cli()

        self.assertEqual(result.returncode, 0, result.stderr)
        samples, _ = sf.read(str(self.out_path), always_2d=True)
        self.assertGreater(rms(samples, SILENT_BEAT_VIDEO_MS, RMS_WINDOW_MS), 0)

    def test_range_errors_exit_with_two(self):
        cases = {
            'empty range': (END_MS, START_MS),
            'before audio start': (AUDIO_TO_VIDEO_OFFSET_MS - 100, END_MS),
            'after audio end': (START_MS, AUDIO_LENGTH_MS + AUDIO_TO_VIDEO_OFFSET_MS + 100),
        }
        for name, (start_ms, end_ms) in cases.items():
            with self.subTest(name):
                result = self.run_cli(start_ms=start_ms, end_ms=end_ms)
                self.assertEqual(result.returncode, 2)
                self.assertFalse(self.out_path.exists())


if __name__ == '__main__':
    unittest.main()
