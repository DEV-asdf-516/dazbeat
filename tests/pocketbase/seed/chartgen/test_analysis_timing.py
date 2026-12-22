import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[4]
ANALYZER = 'pocketbase/seed/chartgen/analyze_audio.py'
FIXTURES = 'pocketbase/seed/chartgen/synthetic_fixtures.py'
CASES = ('halfTempo', 'doubleTempo', 'tempoChange', 'threeFour', 'meterChange', 'freeIntro', 'swing')
TEMPO_CORRECTION_MARGIN = 0.1
TOLERANCE_MS = 35
MEDIAN_TOLERANCE_MS = 10
DETECTOR_BIAS_MS = {'adtof': -10, 'basicPitch': -1.8, 'stemOnset': 12.4, 'mixOnset': 12.3, 'ddcOnset': 0}
HYPOTHESES = ('x0.5', 'x1', 'x2')


def run(script, *args):
    return subprocess.run(
        [sys.executable, script, *args],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
    )


def game_range_without_last_bar_ms(truth):
    first = truth['segments'][0]
    last = [segment for segment in truth['segments'] if segment['kind'] == 'gridded'][-1]
    bar_ms = (last['beatsMs'][1] - last['beatsMs'][0]) * last['beatsPerBar']
    return round(first['startMs']), round(last['endMs'] - bar_ms)


def segment_at(segments, time_ms):
    return next(segment for segment in segments if segment['startMs'] <= time_ms < segment['endMs'])


class AnalysisTimingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.work_dir = Path(tempfile.mkdtemp())
        audio_dir = cls.work_dir / 'audio'
        rendered = run(FIXTURES, '--out', str(audio_dir), *CASES)
        if rendered.returncode != 0:
            raise RuntimeError(rendered.stderr)
        cls.truths = {
            name: json.loads((audio_dir / f'{name}.truth.json').read_text(encoding='utf-8')) for name in CASES
        }
        songs = []
        for name, truth in cls.truths.items():
            start_ms, end_ms = game_range_without_last_bar_ms(truth)
            songs.append({'key': name, 'youtubeVideoId': name, 'gameStartMs': start_ms, 'gameEndMs': end_ms})
        manifest_path = cls.work_dir / 'manifest.json'
        manifest_path.write_text(json.dumps({'songs': songs}), encoding='utf-8')
        calibration_path = cls.work_dir / 'calibration.json'
        calibration_path.write_text(
            json.dumps(
                {
                    'calibrationVersion': 2,
                    'tempoCorrectionMargin': TEMPO_CORRECTION_MARGIN,
                    'detectorBiasMs': DETECTOR_BIAS_MS,
                }
            ),
            encoding='utf-8',
        )
        out_dir = cls.work_dir / 'features'
        cls.result = run(
            ANALYZER,
            '--manifest',
            str(manifest_path),
            '--audio-dir',
            str(audio_dir),
            '--calibration',
            str(calibration_path),
            '--stage',
            'all',
            '--sources',
            str(cls.work_dir / 'sources'),
            '--out',
            str(out_dir),
            '--generator-version',
            'rhythm-test-1',
        )
        cls.analyses = {
            name: json.loads((out_dir / f'{name}.json').read_text(encoding='utf-8'))
            for name in CASES
            if (out_dir / f'{name}.json').exists()
        }

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.work_dir)

    def test_analyzer_succeeds(self):
        self.assertEqual(self.result.returncode, 0, self.result.stderr)
        self.assertEqual(sorted(self.analyses), sorted(CASES))

    def test_beats_and_downbeats_match_truth_per_segment(self):
        for name in CASES:
            with self.subTest(name):
                analysis = self.analyses[name]
                range_ms = analysis['rangeMs']
                segments = analysis['tempoMap']['segments']
                found = {
                    'beatsMs': np.array([time_ms for segment in segments for time_ms in segment['beatsMs']]),
                    'downbeatsMs': np.array([time_ms for segment in segments for time_ms in segment['downbeatsMs']]),
                }
                gridded = [segment for segment in self.truths[name]['segments'] if segment['kind'] == 'gridded']
                for index, truth_segment in enumerate(gridded):
                    beat_ms = truth_segment['beatsMs'][1] - truth_segment['beatsMs'][0]
                    after_change_boundary_ms = truth_segment['startMs'] + (beat_ms / 2 if index > 0 else -beat_ms / 2)
                    for key in ('beatsMs', 'downbeatsMs'):
                        truth_ms = np.array(
                            [
                                time_ms
                                for time_ms in truth_segment[key]
                                if after_change_boundary_ms <= time_ms
                                and range_ms['startMs'] <= time_ms <= range_ms['endMs']
                            ]
                        )
                        self.assertGreater(len(truth_ms), 0)
                        window_start_ms = truth_ms[0] - beat_ms / 2
                        window_end_ms = truth_ms[-1] + beat_ms / 2
                        found_ms = found[key][(found[key] >= window_start_ms) & (found[key] <= window_end_ms)]
                        self.assertGreater(len(found_ms), 0, f'{key} in segment {index}')
                        missed = [time_ms for time_ms in truth_ms if np.min(np.abs(found_ms - time_ms)) > TOLERANCE_MS]
                        extra = [time_ms for time_ms in found_ms if np.min(np.abs(truth_ms - time_ms)) > TOLERANCE_MS]
                        self.assertEqual(missed, [], f'{key} missed in segment {index}')
                        errors_ms = [float(np.min(np.abs(found_ms - time_ms))) for time_ms in truth_ms]
                        self.assertLessEqual(float(np.median(errors_ms)), MEDIAN_TOLERANCE_MS, f'{key} {index}')
                        self.assertEqual(extra, [], f'{key} extra in segment {index}')

    def test_three_four_segments_report_three_beats_per_bar(self):
        for name in ('threeFour', 'meterChange'):
            with self.subTest(name):
                segments = self.analyses[name]['tempoMap']['segments']
                for truth_segment in self.truths[name]['segments']:
                    middle_ms = (truth_segment['startMs'] + truth_segment['endMs']) / 2
                    self.assertEqual(segment_at(segments, middle_ms)['beatsPerBar'], truth_segment['beatsPerBar'])

    def test_free_intro_is_a_free_segment(self):
        intro = self.truths['freeIntro']['segments'][0]
        self.assertEqual(intro['kind'], 'free')
        segments = self.analyses['freeIntro']['tempoMap']['segments']
        segment = segment_at(segments, (intro['startMs'] + intro['endMs']) / 2)
        self.assertEqual(segment['kind'], 'free')
        self.assertEqual(segment['beatsMs'], [])
        self.assertIsNone(segment['beatsPerBar'])

    def test_segments_under_the_margin_keep_measured_beats(self):
        for name in CASES:
            with self.subTest(name):
                for segment in self.analyses[name]['tempoMap']['segments']:
                    if segment['kind'] != 'gridded':
                        continue
                    scores = segment['evidence']['scores']
                    self.assertEqual(sorted(scores), sorted(HYPOTHESES))
                    self.assertIsInstance(segment['evidence']['drumShare'], float)
                    self.assertIsInstance(segment['evidence']['activationMean'], float)
                    best_gain = max(scores[hypothesis] - scores['x1'] for hypothesis in HYPOTHESES)
                    if best_gain < TEMPO_CORRECTION_MARGIN:
                        self.assertEqual(segment['hypothesis'], 'x1')


if __name__ == '__main__':
    unittest.main()
