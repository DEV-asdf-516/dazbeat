import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from test_run_chartgen import (
    CALIBRATION, DURATION_MS, GOOD_SONG, REPO_ROOT, analysis_json, envelope_json, write_json, write_seed,
)

STUB = f'''#!{sys.executable}
import os, shutil, sys
from pathlib import Path

args = sys.argv[1:]
step = Path(args[1]).stem
if step == os.environ['FAILING_STEP']:
    sys.exit(1)
out = Path(args[args.index('--out') + 1])
shutil.copytree(Path(os.environ['FIXTURES']) / step, out, dirs_exist_ok=True)
'''


PLAYED_BEATS = (0, 3, 4, 9, 14, 16, 23, 30, 41, 50)


def sparse_analysis_json(key):
    analysis = analysis_json(key)
    return {**analysis, 'events': [analysis['events'][beat] for beat in PLAYED_BEATS]}


def windows_json(key):
    fronts = [event['attackMs'] - 12 for event in sparse_analysis_json(key)['events']]
    return {
        'version': 'stem-windows-3',
        'songKey': key,
        'sha256': f'sha-{key}',
        'audioToVideoOffsetMs': 0,
        'rangeMs': {'startMs': 0, 'endMs': DURATION_MS},
        'joints': [{'atMs': at, 'power': 1} for at in fronts],
        'frontsMs': fronts,
        'entries': [],
        'parts': {
            'drums': [{'atMs': at, 'power': 1, 'presence': 1} for at in fronts],
            'vocals': [], 'other': [], 'bass': [],
        },
    }


class RunStageTest(unittest.TestCase):
    def setUp(self):
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        self.root = Path(temp_dir.name)
        write_seed(self.root / 'data', (GOOD_SONG,))
        write_json(self.root / 'work/calibration.json', CALIBRATION)
        fixtures = {
            'analyze_audio': sparse_analysis_json, 'onset_envelope': envelope_json,
            'prepare_stage': sparse_analysis_json, 'stem_windows': windows_json,
        }
        for step, build in fixtures.items():
            write_json(self.root / 'fixtures' / step / f'{GOOD_SONG}.json', build(GOOD_SONG))
        self.python = self.root / 'python'
        self.python.write_text(STUB, encoding='utf-8')
        self.python.chmod(0o755)

    def run_command(self, failing_step=''):
        return subprocess.run(
            [
                'npm', 'run', '-s', 'chartgen', '--', '--data', str(self.root / 'data'),
                '--audio-dir', str(self.root / 'audio'), '--work', str(self.root / 'work'),
                '--out', str(self.root / 'out'), '--python-analysis', str(self.python),
            ],
            cwd=REPO_ROOT,
            env={**os.environ, 'FIXTURES': str(self.root / 'fixtures'), 'FAILING_STEP': failing_step},
            capture_output=True, text=True, check=False,
        )

    def test_one_command_goes_from_audio_to_stem_timed_charts(self):
        result = self.run_command()
        self.assertEqual(result.returncode, 0, result.stderr)
        generated = self.root / 'out/generated'
        self.assertEqual(json.loads((generated / GOOD_SONG / 'stage.json').read_text())['version'], 'rhythm-30')
        self.assertTrue((generated / 'stage-charts/manifest.json').is_file())

    def test_a_failed_step_stops_before_any_chart_is_generated(self):
        for step in ('analyze_audio', 'onset_envelope', 'prepare_stage', 'stem_windows'):
            with self.subTest(step):
                self.assertNotEqual(self.run_command(step).returncode, 0)
                self.assertFalse((self.root / 'out/generated').exists())
                (self.root / 'out').rename(self.root / step)


if __name__ == '__main__':
    unittest.main()
