import json
import os
import resource
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / 'pocketbase/seed/chartgen'))

import align_reference
SCRIPT = 'pocketbase/seed/chartgen/align_reference.py'
HOP_MS = 10
ENVELOPE_LENGTH = 6000
LAG_MS = 250
CLICK_TIMES_MS = [
    4000, 4730, 5210, 6390, 7020, 7560, 8840, 9310, 10670, 11120, 12450, 13080,
    13900, 15230, 15760, 16910, 17440, 18820, 19370, 20610, 21150, 22980, 23520, 24770,
    25300, 26640, 27180, 28450, 29020, 30690, 31240, 32570, 33110, 34880, 35420, 36750,
    37290, 38530, 39060, 40870, 41410, 42690, 43230, 44960, 45500, 46780, 47320, 48590,
    49130, 50840, 51380, 52710, 53250, 54920, 55460, 56730,
]
RANDOM_NOTE_COUNT = 56
RANDOM_SEED = 4
NOISE_SEED = 11
NOISE_LEVEL = 1.0


def chart(song_id, difficulty, times_ms):
    return {
        'songId': song_id,
        'difficulty': difficulty,
        'laneCount': 4,
        'offsetMs': 0,
        'notes': [{'type': 'tap', 'timeMs': int(time_ms), 'lane': index % 4} for index, time_ms in enumerate(times_ms)],
    }


class AlignReferenceTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.seed_dir = self.root / 'seed'
        self.seed_dir.mkdir()
        self.manifest_path = self.seed_dir / 'manifest.json'
        self.manifest_path.write_text(
            json.dumps(
                {
                    'songs': [
                        {'key': 'yt-click', 'youtubeVideoId': 'vid-click'},
                        {'key': 'yt-random', 'youtubeVideoId': 'vid-random'},
                    ]
                }
            ),
            encoding='utf-8',
        )
        self.legacy_dir = self.root / 'legacy'
        random_times_ms = np.sort(np.random.default_rng(RANDOM_SEED).integers(4000, 57000, RANDOM_NOTE_COUNT))
        legacy_charts = {
            'click': {'easy': CLICK_TIMES_MS[::2], 'expert': CLICK_TIMES_MS},
            'random': {'expert': random_times_ms.tolist()},
        }
        for key, charts in legacy_charts.items():
            for difficulty, times_ms in charts.items():
                path = self.legacy_dir / key / 'charts' / f'4k-{difficulty}.json'
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(chart(key, difficulty, times_ms)), encoding='utf-8')
        (self.legacy_dir / 'manifest.json').write_text(
            json.dumps(
                {
                    'songs': [
                        {
                            'key': key,
                            'youtubeVideoId': f'vid-{key}',
                            'charts': {
                                '4': {difficulty: f'{key}/charts/4k-{difficulty}.json' for difficulty in charts},
                            },
                        }
                        for key, charts in legacy_charts.items()
                    ]
                }
            ),
            encoding='utf-8',
        )
        self.envelopes_dir = self.root / 'envelopes'
        self.envelopes_dir.mkdir()
        values = np.random.default_rng(NOISE_SEED).uniform(0, NOISE_LEVEL, ENVELOPE_LENGTH)
        for click_ms in CLICK_TIMES_MS:
            frame = (click_ms + LAG_MS) // HOP_MS
            values[frame] = 1
            values[frame + 1] = 0.5
        for song_key in ('yt-click', 'yt-random'):
            (self.envelopes_dir / f'{song_key}.json').write_text(
                json.dumps({'songKey': song_key, 'startMs': 0, 'hopMs': HOP_MS, 'values': values.tolist()}),
                encoding='utf-8',
            )
        self.out_dir = self.root / 'references'

    def tearDown(self):
        self.temp_dir.cleanup()

    def cli_args(self):
        return [
            '--manifest',
            str(self.manifest_path),
            '--legacy-data',
            str(self.legacy_dir),
            '--envelopes',
            str(self.envelopes_dir),
            '--out',
            str(self.out_dir),
        ]

    def run_cli(self, extra_args=(), preexec_fn=None):
        return subprocess.run(
            [sys.executable, SCRIPT, *self.cli_args(), *extra_args],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
            preexec_fn=preexec_fn,
        )

    def read_out_files(self):
        return {path: path.read_bytes() for path in sorted(self.out_dir.rglob('*')) if path.is_file()}

    def test_skips_the_legacy_songs_whose_charts_were_not_made_by_people(self):
        manifest_path = self.legacy_dir / 'manifest.json'
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        for song in manifest['songs']:
            if song['key'] == 'click':
                song['key'] = 'sample'
        manifest_path.write_text(json.dumps(manifest), encoding='utf-8')

        result = self.run_cli()

        self.assertEqual(result.returncode, 0, result.stderr)
        report = {entry['legacySongKey']: entry for entry in json.loads((self.out_dir / 'alignment.json').read_text())}
        self.assertEqual((report['sample']['admitted'], report['sample']['reason']), (False, 'notHumanChart'))
        self.assertNotIn('lagMs', report['sample'])
        self.assertEqual(sorted(self.out_dir.rglob('*.json')), [self.out_dir / 'alignment.json'])

    def test_admits_the_aligned_chart_and_excludes_the_unrelated_one(self):
        result = self.run_cli()

        self.assertEqual(result.returncode, 0, result.stderr)
        report = {entry['songKey']: entry for entry in json.loads((self.out_dir / 'alignment.json').read_text())}
        aligned = report['yt-click']
        self.assertEqual(aligned['legacySongKey'], 'click')
        self.assertLessEqual(abs(aligned['lagMs'] - LAG_MS), HOP_MS)
        self.assertGreater(aligned['score'], 0)
        self.assertGreaterEqual(aligned['zScore'], 3)
        self.assertTrue(aligned['admitted'])
        unrelated = report['yt-random']
        self.assertFalse(unrelated['admitted'])
        self.assertLess(unrelated['zScore'], 3)

        expert = json.loads((self.out_dir / 'yt-click' / 'charts' / '4k-expert.json').read_text())
        self.assertEqual(expert['songId'], 'yt-click')
        self.assertEqual(
            [note['timeMs'] for note in expert['notes']],
            [time_ms + round(aligned['lagMs']) for time_ms in CLICK_TIMES_MS],
        )
        self.assertTrue((self.out_dir / 'yt-click' / 'charts' / '4k-easy.json').exists())
        self.assertFalse((self.out_dir / 'yt-random').exists())


    def test_clears_only_charts_of_the_previous_run_shifts_holds_and_reports_songs_without_an_expert_chart(self):
        stale = self.out_dir / 'yt-random' / 'charts' / '4k-expert.json'
        stale.parent.mkdir(parents=True)
        stale.write_text('{}', encoding='utf-8')
        unrelated = self.out_dir / 'yt-other' / 'charts' / '4k-expert.json'
        unrelated.parent.mkdir(parents=True)
        unrelated.write_text('{}', encoding='utf-8')
        (self.out_dir / 'alignment.json').write_text(
            json.dumps([{'songKey': 'yt-random', 'admitted': True, 'difficulties': ['expert']}]), encoding='utf-8'
        )
        easy_path = self.legacy_dir / 'click' / 'charts' / '4k-easy.json'
        easy = json.loads(easy_path.read_text(encoding='utf-8'))
        easy['notes'].append({'type': 'hold', 'timeMs': 60000, 'endTimeMs': 60500, 'lane': 0})
        easy_path.write_text(json.dumps(easy), encoding='utf-8')
        manifest = json.loads(self.manifest_path.read_text(encoding='utf-8'))
        manifest['songs'].append({'key': 'yt-easy-only', 'youtubeVideoId': 'vid-easy-only'})
        self.manifest_path.write_text(json.dumps(manifest), encoding='utf-8')
        legacy_manifest = json.loads((self.legacy_dir / 'manifest.json').read_text(encoding='utf-8'))
        legacy_manifest['songs'].append(
            {
                'key': 'easy-only',
                'youtubeVideoId': 'vid-easy-only',
                'charts': {'4': {'easy': 'click/charts/4k-easy.json'}},
            }
        )
        (self.legacy_dir / 'manifest.json').write_text(json.dumps(legacy_manifest), encoding='utf-8')
        (self.envelopes_dir / 'yt-easy-only.json').write_text(
            (self.envelopes_dir / 'yt-click.json').read_text(encoding='utf-8').replace('yt-click', 'yt-easy-only'),
            encoding='utf-8',
        )

        result = self.run_cli()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertFalse(stale.exists())
        self.assertTrue(unrelated.exists())
        report = {entry['songKey']: entry for entry in json.loads((self.out_dir / 'alignment.json').read_text())}
        self.assertEqual(report['yt-click']['difficulties'], ['easy', 'expert'])
        self.assertEqual(report['yt-click']['laneCount'], 4)
        self.assertEqual((report['yt-easy-only']['admitted'], report['yt-easy-only']['reason']), (False, 'noExpertChart'))
        shifted = json.loads((self.out_dir / 'yt-click' / 'charts' / '4k-easy.json').read_text())
        lag_ms = round(report['yt-click']['lagMs'])
        self.assertIn({'type': 'hold', 'timeMs': 60000 + lag_ms, 'endTimeMs': 60500 + lag_ms, 'lane': 0}, shifted['notes'])

    def test_refuses_an_out_dir_that_overlaps_the_legacy_charts_and_keeps_them(self):
        legacy_charts = sorted(self.legacy_dir.glob('*/charts/4k-*.json'))
        for out_dir in (self.legacy_dir, self.root):
            with self.subTest(out_dir=out_dir):
                self.out_dir = out_dir

                result = self.run_cli()

                self.assertEqual(result.returncode, 2)
                self.assertIn('overlaps --legacy-data', result.stderr)
                self.assertEqual(sorted(self.legacy_dir.glob('*/charts/4k-*.json')), legacy_charts)

    def test_refuses_an_out_dir_that_overlaps_the_current_seed_and_keeps_its_charts(self):
        seed_chart = self.seed_dir / 'yt-random' / 'charts' / '4k-expert.json'
        seed_chart.parent.mkdir(parents=True)
        seed_chart.write_text('{}', encoding='utf-8')
        (self.seed_dir / 'alignment.json').write_text(
            json.dumps([{'songKey': 'yt-random', 'admitted': True, 'difficulties': ['expert']}]), encoding='utf-8'
        )
        for out_dir in (self.seed_dir, self.seed_dir / 'references'):
            with self.subTest(out_dir=out_dir):
                self.out_dir = out_dir

                result = self.run_cli()

                self.assertEqual(result.returncode, 2)
                self.assertIn('overlaps --manifest', result.stderr)
                self.assertTrue(seed_chart.exists())
                self.assertFalse((self.seed_dir / 'yt-click').exists())

    def test_refuses_a_song_folder_linked_into_the_seed_and_changes_nothing(self):
        seed_chart = self.seed_dir / 'yt-click' / 'charts' / '4k-expert.json'
        seed_chart.parent.mkdir(parents=True)
        seed_chart.write_text('{"seed": true}', encoding='utf-8')
        previous_chart = self.out_dir / 'yt-random' / 'charts' / '4k-expert.json'
        previous_chart.parent.mkdir(parents=True)
        previous_chart.write_text('{}', encoding='utf-8')
        previous_report = json.dumps([{'songKey': 'yt-random', 'admitted': True, 'difficulties': ['expert']}])
        (self.out_dir / 'alignment.json').write_text(previous_report, encoding='utf-8')
        (self.out_dir / 'yt-click').symlink_to(self.seed_dir / 'yt-click', target_is_directory=True)

        result = self.run_cli()

        self.assertEqual(result.returncode, 2)
        self.assertIn('resolves outside --out', result.stderr)
        self.assertEqual(seed_chart.read_text(encoding='utf-8'), '{"seed": true}')
        self.assertFalse((self.seed_dir / 'yt-click' / 'charts' / '4k-easy.json').exists())
        self.assertTrue(previous_chart.exists())
        self.assertEqual((self.out_dir / 'alignment.json').read_text(encoding='utf-8'), previous_report)

    def test_replaces_a_chart_hard_linked_to_the_legacy_chart_without_changing_it(self):
        legacy_chart = self.legacy_dir / 'click' / 'charts' / '4k-expert.json'
        legacy_text = legacy_chart.read_text(encoding='utf-8')
        linked_chart = self.out_dir / 'yt-click' / 'charts' / '4k-expert.json'
        linked_chart.parent.mkdir(parents=True)
        os.link(legacy_chart, linked_chart)

        result = self.run_cli()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(legacy_chart.read_text(encoding='utf-8'), legacy_text)
        self.assertEqual(json.loads(linked_chart.read_text())['songId'], 'yt-click')

    def test_keeps_the_previous_charts_and_report_when_a_new_chart_cannot_be_read(self):
        self.assertEqual(self.run_cli().returncode, 0)
        out_files = {path: path.read_bytes() for path in sorted(self.out_dir.rglob('*')) if path.is_file()}
        (self.legacy_dir / 'click' / 'charts' / '4k-easy.json').unlink()

        result = self.run_cli()

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(
            {path: path.read_bytes() for path in sorted(self.out_dir.rglob('*')) if path.is_file()}, out_files
        )

    def test_keeps_every_previous_chart_and_the_report_when_a_new_chart_cannot_be_written(self):
        self.assertEqual(self.run_cli().returncode, 0)
        before = self.read_out_files()
        charts_dir = self.out_dir / 'yt-click' / 'charts'
        easy_size = (charts_dir / '4k-easy.json').stat().st_size
        expert_size = (charts_dir / '4k-expert.json').stat().st_size
        file_size_limit = (easy_size + expert_size) // 2

        result = self.run_cli(
            ['--audio-offset-ms', '100'],
            preexec_fn=lambda: resource.setrlimit(resource.RLIMIT_FSIZE, (file_size_limit, file_size_limit)),
        )

        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(self.read_out_files(), before)

    def test_restores_the_replaced_charts_when_a_later_replace_fails(self):
        self.assertEqual(self.run_cli().returncode, 0)
        before = self.read_out_files()
        expert_path = self.out_dir / 'yt-click' / 'charts' / '4k-expert.json'
        real_replace = os.replace

        def replace(source, destination):
            if Path(destination) == expert_path and str(source).endswith('.tmp'):
                raise OSError('replace failed')
            real_replace(source, destination)

        with mock.patch.object(align_reference.os, 'replace', side_effect=replace):
            with self.assertRaises(OSError):
                align_reference.main([*self.cli_args(), '--audio-offset-ms', '100'])

        self.assertEqual(self.read_out_files(), before)

    def test_keeps_every_file_when_moving_one_aside_fails(self):
        self.assertEqual(self.run_cli().returncode, 0)
        stale_chart = self.out_dir / 'yt-old' / 'charts' / '4k-expert.json'
        stale_chart.parent.mkdir(parents=True)
        stale_chart.write_text('{"old": true}', encoding='utf-8')
        report_path = self.out_dir / 'alignment.json'
        report = json.loads(report_path.read_text(encoding='utf-8'))
        stale_entry = {'songKey': 'yt-old', 'admitted': True, 'difficulties': ['expert']}
        report_path.write_text(json.dumps([*report, stale_entry]), encoding='utf-8')
        before = self.read_out_files()
        charts_dir = self.out_dir / 'yt-click' / 'charts'
        real_replace = os.replace

        for failing_path in (charts_dir / '4k-easy.json', charts_dir / '4k-expert.json', report_path, stale_chart):
            with self.subTest(failing_path=failing_path.name):

                def replace(source, destination):
                    if Path(source) == failing_path and str(destination).endswith('.bak'):
                        raise OSError('move aside failed')
                    real_replace(source, destination)

                with mock.patch.object(align_reference.os, 'replace', side_effect=replace):
                    with self.assertRaises(OSError):
                        align_reference.main([*self.cli_args(), '--audio-offset-ms', '100'])

                self.assertEqual(self.read_out_files(), before)


if __name__ == '__main__':
    unittest.main()
