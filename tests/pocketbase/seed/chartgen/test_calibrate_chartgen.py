import json
import math
import statistics
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = 'pocketbase/seed/chartgen/calibrate_chartgen.py'
DIFFICULTIES = ('easy', 'normal', 'hard', 'expert')
STEP_MS = {'easy': 500, 'normal': 250, 'hard': 300, 'expert': 125}
NOTE_COUNT = 64
HOLD_MS = {'easy': 400, 'normal': 200, 'hard': 240, 'expert': 100}
HOLD_EVERY = {'one': 4, 'two': 2}
LIMIT_NAMES = (
    'maxNotesPerSecond',
    'minGapMs',
    'comfortLaneGapMs',
    'minHoldMs',
    'minHoldSpanBeats',
    'minReleaseGapMs',
)
EXISTING_MARGIN = 0.07
TIMING_CASES = {'halfTempo': 'x1', 'beatThisDoubleTempo': 'x0.5'}
CLAMP_CASES = {'halfTempo': 'x1', 'beatThisHalfTempo': 'x2'}
KICK_BIAS_REACH_MS = 20


def chart(song_key, difficulty):
    notes = []
    for index in range(NOTE_COUNT):
        time_ms = 1000 + index * STEP_MS[difficulty]
        if index % HOLD_EVERY[song_key] == 0:
            notes.append(
                {'type': 'hold', 'timeMs': time_ms, 'endTimeMs': time_ms + HOLD_MS[difficulty], 'lane': index % 4}
            )
        else:
            notes.append({'type': 'tap', 'timeMs': time_ms, 'lane': index % 4})
    return {'songId': song_key, 'difficulty': difficulty, 'laneCount': 4, 'offsetMs': 0, 'notes': notes}


class CalibrateChartgenTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.legacy_dir = self.root / 'legacy'
        songs = []
        for song_key in HOLD_EVERY:
            paths = {}
            (self.legacy_dir / song_key).mkdir(parents=True)
            for difficulty in DIFFICULTIES:
                paths[difficulty] = f'{song_key}/{difficulty}.json'
                (self.legacy_dir / paths[difficulty]).write_text(
                    json.dumps(chart(song_key, difficulty)), encoding='utf-8'
                )
            songs.append({'key': song_key, 'charts': {'4': paths}})
        (self.legacy_dir / 'manifest.json').write_text(json.dumps({'songs': songs}), encoding='utf-8')
        self.out_path = self.root / 'calibration.json'
        self.out_path.write_text(
            json.dumps(
                {
                    'calibrationVersion': 1,
                    'tempoCorrectionMargin': EXISTING_MARGIN,
                    'sources': {'tempoCorrectionMargin': {'statistic': 'existing', 'data': None}},
                }
            ),
            encoding='utf-8',
        )

    def tearDown(self):
        self.temp_dir.cleanup()

    def run_charts_phase(self, *song_keys):
        return subprocess.run(
            [
                sys.executable,
                SCRIPT,
                '--out',
                str(self.out_path),
                '--generator-version',
                'test',
                'charts',
                '--legacy-data',
                str(self.legacy_dir),
                *song_keys,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

    def test_charts_phase_derives_physical_limits_stars_and_hold_ratios_with_sources(self):
        result = self.run_charts_phase(*HOLD_EVERY)

        self.assertEqual(result.returncode, 0, result.stderr)
        calibration = json.loads(self.out_path.read_text(encoding='utf-8'))
        self.assertEqual(calibration['calibrationVersion'], 2)
        self.assertEqual(calibration['tempoCorrectionMargin'], EXISTING_MARGIN)
        self.assertEqual(calibration['maxNotesPerSecond'], {'easy': 2.0, 'normal': 4.0, 'hard': 4.0, 'expert': 8.0})
        self.assertEqual(calibration['minGapMs'], {'easy': 500, 'normal': 250, 'hard': 250, 'expert': 125})
        self.assertEqual(calibration['comfortLaneGapMs'], {'easy': 1600, 'normal': 800, 'hard': 800, 'expert': 400})
        self.assertEqual(calibration['minHoldMs'], {'easy': 400, 'normal': 200, 'hard': 200, 'expert': 100})
        self.assertEqual(calibration['minHoldSpanBeats'], {'easy': 1, 'normal': 0.5, 'hard': 0.5, 'expert': 0.25})
        self.assertEqual(calibration['minReleaseGapMs'], {'easy': 100, 'normal': 50, 'hard': 50, 'expert': 25})
        sources = calibration['sources']
        self.assertEqual(sources['minGapMs.hard']['data']['measured'], STEP_MS['hard'])
        self.assertEqual(calibration['holdRatioTargets']['easy'], statistics.median([1 / 4, 1 / 2]))
        for difficulty in DIFFICULTIES:
            with self.subTest(difficulty):
                stars = sources[f'starTargets.{difficulty}']['data']['stars']
                self.assertEqual(sorted(stars), sorted(HOLD_EVERY))
                self.assertGreater(min(stars.values()), 0)
                self.assertEqual(calibration['starTargets'][difficulty], statistics.median(stars.values()))
        expected_sources = {'tempoCorrectionMargin'} | {
            f'{group}.{difficulty}'
            for group in (*LIMIT_NAMES, 'starTargets', 'holdRatioTargets')
            for difficulty in DIFFICULTIES
        }
        self.assertEqual(set(sources), expected_sources)
        for name, source in sources.items():
            with self.subTest(name):
                self.assertIsInstance(source['statistic'], str)
                self.assertIn('data', source)

    def test_charts_phase_refuses_a_song_outside_the_legacy_data(self):
        result = self.run_charts_phase('one', 'generated')

        self.assertEqual(result.returncode, 2)
        self.assertIn('generated', result.stderr)

    def test_charts_phase_refuses_the_legacy_charts_that_were_not_made_by_people(self):
        manifest_path = self.legacy_dir / 'manifest.json'
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        manifest['songs'] = [{**song, 'key': 'sample' if song['key'] == 'two' else song['key']} for song in manifest['songs']]
        manifest_path.write_text(json.dumps(manifest), encoding='utf-8')
        before = self.out_path.read_text(encoding='utf-8')

        result = self.run_charts_phase('one', 'sample')

        self.assertEqual(result.returncode, 2)
        self.assertIn('sample', result.stderr)
        self.assertEqual(self.out_path.read_text(encoding='utf-8'), before)


class CalibrateTimingTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.out_path = self.root / 'calibration.json'

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_timing_phase_sets_the_margin_by_the_midpoint_or_overlap_rule(self):
        result = subprocess.run(
            [
                sys.executable,
                '-B',
                SCRIPT,
                '--out',
                str(self.out_path),
                '--generator-version',
                'test',
                'timing',
                '--work',
                str(self.root / 'work'),
                *TIMING_CASES,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        calibration = json.loads(self.out_path.read_text(encoding='utf-8'))
        self.assertEqual(calibration['calibrationVersion'], 2)
        bias_ms = calibration['detectorBiasMs']
        self.assertEqual(set(bias_ms), {'adtof', 'basicPitch', 'stemOnset', 'mixOnset', 'ddcOnset'})
        self.assertTrue(all(abs(value) < KICK_BIAS_REACH_MS for value in bias_ms.values()), bias_ms)
        self.assertLess(bias_ms['adtof'], 0)
        self.assertGreater(bias_ms['mixOnset'], 0)
        source = calibration['sources']['tempoCorrectionMargin']
        self.assertIsInstance(source['statistic'], str)
        segments = source['data']['segments']
        self.assertEqual({segment['case']: segment['truth'] for segment in segments}, TIMING_CASES)
        for segment in segments:
            scores = segment['scores']
            self.assertAlmostEqual(segment['gain'], max(scores['x0.5'], scores['x2']) - scores['x1'])
        non_x1 = min(segment['gain'] for segment in segments if segment['truth'] != 'x1')
        x1 = max(segment['gain'] for segment in segments if segment['truth'] == 'x1')
        self.assertGreater(non_x1, x1)
        self.assertEqual(source['data']['overlap'], non_x1 <= x1)
        rule_margin = math.nextafter(x1, math.inf) if non_x1 <= x1 else (non_x1 + x1) / 2
        expected = max(rule_margin, math.nextafter(0.0, math.inf))
        self.assertEqual(calibration['tempoCorrectionMargin'], expected)
        self.assertTrue(all(segment['gain'] < expected for segment in segments if segment['truth'] == 'x1'))
        self.assertEqual(
            source['data']['uncorrectedNonX1'],
            [segment for segment in segments if segment['truth'] != 'x1' and segment['gain'] < expected],
        )


    def test_overlapping_gains_below_zero_clamp_the_margin_to_the_smallest_positive_value(self):
        result = subprocess.run(
            [
                sys.executable,
                '-B',
                SCRIPT,
                '--out',
                str(self.out_path),
                '--generator-version',
                'test',
                'timing',
                '--work',
                str(self.root / 'work'),
                *CLAMP_CASES,
            ],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        calibration = json.loads(self.out_path.read_text(encoding='utf-8'))
        data = calibration['sources']['tempoCorrectionMargin']['data']
        self.assertEqual({segment['case']: segment['truth'] for segment in data['segments']}, CLAMP_CASES)
        self.assertLess(data['largestX1Gain'], 0)
        self.assertTrue(data['overlap'])
        self.assertTrue(data['clampedToPositive'])
        self.assertEqual(calibration['tempoCorrectionMargin'], math.nextafter(0.0, math.inf))
        self.assertEqual([segment['case'] for segment in data['uncorrectedNonX1']], ['beatThisHalfTempo'])

if __name__ == '__main__':
    unittest.main()
