import csv
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from functools import lru_cache

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / 'pocketbase/seed/chartgen/run_chartgen.sh'
DIFFICULTIES = ('easy', 'normal', 'hard', 'expert')
LANE_COUNTS = (4, 5, 6)
PNG_BYTES = bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
GOOD_SONG = 'songA'
FAILING_SONG = 'songB'
FIRST_BEAT_MS = 1000
BEAT_MS = 500
BEAT_COUNT = 57
BEATS_PER_BAR = 4
DURATION_MS = 30000
CALIBRATION = {
    'calibrationVersion': 2,
    'tempoCorrectionMargin': 0.1,
    'detectorBiasMs': {detector: 0 for detector in ('adtof', 'basicPitch', 'stemOnset', 'mixOnset', 'ddcOnset')},
    'minGapMs': {'easy': 400, 'normal': 200, 'hard': 110, 'expert': 80},
    'comfortLaneGapMs': {'easy': 500, 'normal': 500, 'hard': 500, 'expert': 500},
    'minHoldMs': {'easy': 800, 'normal': 450, 'hard': 400, 'expert': 350},
    'minHoldSpanBeats': {'easy': 2, 'normal': 1, 'hard': 1, 'expert': 1},
    'minReleaseGapMs': {'easy': 250, 'normal': 250, 'hard': 110, 'expert': 80},
    'maxNotesPerSecond': {'easy': 1, 'normal': 2, 'hard': 4, 'expert': 6},
    'starTargets': {'easy': 1.5, 'normal': 2.5, 'hard': 3.5, 'expert': 4.5},
    'holdRatioTargets': {'easy': 0.1, 'normal': 0.1, 'hard': 0.1, 'expert': 0.1},
    'sources': {'densityBudgets': {'statistic': 'fixture', 'data': []}},
}
STUB = f'''#!{sys.executable}
import json, os, shutil, sys
from pathlib import Path

args = sys.argv[1:]
if Path(args[1]).name == 'setup_models.py':
    root, family = args[2:]
    with open(os.environ['SETUP_LOG'], 'a', encoding='utf-8') as log:
        log.write(json.dumps([root, family]) + '\\n')
    sys.exit(0 if family in os.environ.get('SETUP_OK', '').split(',') else 1)
with open(os.environ['STUB_LOG'], 'a', encoding='utf-8') as log:
    log.write(json.dumps(args) + '\\n')
script = Path(args[1]).name
song_key = args[-1]
out = Path(args[args.index('--out') + 1])
out.mkdir(parents=True, exist_ok=True)
if song_key == {FAILING_SONG!r} or script == 'model_charts.py':
    sys.exit(1)
fixture = Path(os.environ['STUB_FIXTURES']) / script.replace('.py', '') / f'{{song_key}}.json'
shutil.copyfile(fixture, out / f'{{song_key}}.json')
'''



@lru_cache(maxsize=1)
def chartgen_version():
    return subprocess.check_output(
        [
            'node', '--import', str(REPO_ROOT / 'pocketbase/seed/resolveTsImports.mjs'),
            '--input-type=module', '-e',
            'import { CHARTGEN_VERSION } from ' + json.dumps(
                (SCRIPT.parent / 'generateCharts.ts').as_uri()
            ) + '; console.log(CHARTGEN_VERSION);',
        ],
        cwd=REPO_ROOT,
        text=True,
    ).strip()


def manifest_song(key):
    return {
        'key': key,
        'title': f'Song {key}',
        'category': 'original',
        'youtubeVideoId': f'vid-{key}',
        'accentColor': 0x123456,
        'constellation': 'gemini',
        'releasedOn': '2026-01-02',
        'gameStartMs': FIRST_BEAT_MS,
        'gameEndMs': FIRST_BEAT_MS + BEAT_MS * (BEAT_COUNT - 1),
        'jacket': f'{key}/jacket.png',
        'charts': {
            str(lanes): {difficulty: f'{key}/charts/{lanes}k-{difficulty}.json' for difficulty in DIFFICULTIES}
            for lanes in LANE_COUNTS
        },
        'levels': {str(lanes): {difficulty: 1 for difficulty in DIFFICULTIES} for lanes in LANE_COUNTS},
    }


def analysis_json(key):
    beats_ms = [FIRST_BEAT_MS + BEAT_MS * index for index in range(BEAT_COUNT)]
    return {
        'analyzerVersion': 3,
        'generatorVersion': chartgen_version(),
        'cacheKey': {'analyzerVersion': 3},
        'songKey': key,
        'audio': {'fileName': f'vid-{key}.wav', 'sha256': f'sha-{key}', 'durationMs': DURATION_MS},
        'audioToVideoOffsetMs': 0,
        'rangeMs': {'startMs': 0, 'endMs': DURATION_MS},
        'models': [],
        'timing': {
            'sigmaMs': None,
            'frameMs': {'stemOnset': 11.61, 'mixOnset': 11.61},
            'simultaneityFallback': True,
        },
        'tempoMap': {
            'segments': [
                {
                    'startMs': beats_ms[0],
                    'endMs': beats_ms[-1],
                    'kind': 'gridded',
                    'beatsMs': beats_ms,
                    'downbeatsMs': beats_ms[::BEATS_PER_BAR],
                    'beatsPerBar': BEATS_PER_BAR,
                    'hypothesis': 'x1',
                    'corrected': False,
                    'confidence': 1,
                    'evidence': {'scores': {}, 'drumShare': 1, 'activationMean': 1},
                }
            ]
        },
        'mixAttacks': [{'timeMs': time_ms, 'strength': 1} for time_ms in beats_ms],
        'events': [
            {
                'id': index,
                'voice': 'kick',
                'source': 'stemOnset',
                'corroboratedBy': 'mixAttack',
                'attackMs': time_ms,
                'confidence': 1,
                'groupId': index,
                'mixAttackStrength': 1,
                'ddcSalience': None,
                'audibilityDb': 0,
                'accent': index % BEATS_PER_BAR == 0,
                'pitchMidi': None,
                'sustainEndMs': None,
                'sustainConfidence': None,
                'beat': None,
            }
            for index, time_ms in enumerate(beats_ms)
        ],
    }


def envelope_json(key):
    return {
        'envelopeVersion': 1,
        'songKey': key,
        'audioSha256': f'sha-{key}',
        'startMs': 0,
        'endMs': DURATION_MS,
        'hopMs': 10,
        'values': [],
    }


def write_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value), encoding='utf-8')


def write_seed(data_dir, keys):
    write_json(data_dir / 'manifest.json', {'version': 2, 'albums': [], 'songs': [manifest_song(key) for key in keys]})
    for key in keys:
        (data_dir / key / 'charts').mkdir(parents=True, exist_ok=True)
        (data_dir / key / 'jacket.png').write_bytes(PNG_BYTES)
        for lanes in LANE_COUNTS:
            for difficulty in DIFFICULTIES:
                write_json(
                    data_dir / key / 'charts' / f'{lanes}k-{difficulty}.json',
                    {
                        'songId': key,
                        'difficulty': difficulty,
                        'laneCount': lanes,
                        'offsetMs': 0,
                        'notes': [{'type': 'tap', 'timeMs': 2000, 'lane': 0}],
                    },
                )


def listing(path):
    if not path.exists():
        return None
    return sorted((str(item.relative_to(path)), item.stat().st_mtime_ns) for item in path.rglob('*'))


class RunChartgenTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        write_seed(self.root / 'data', (GOOD_SONG, FAILING_SONG))
        write_seed(self.root / 'baseline', (GOOD_SONG, FAILING_SONG))
        write_json(self.root / 'calibration.json', CALIBRATION)
        write_json(self.root / 'fixtures' / 'analyze_audio' / f'{GOOD_SONG}.json', analysis_json(GOOD_SONG))
        write_json(self.root / 'fixtures' / 'onset_envelope' / f'{GOOD_SONG}.json', envelope_json(GOOD_SONG))
        self.stub = self.root / 'stub-python'
        self.stub.write_text(STUB, encoding='utf-8')
        self.stub.chmod(0o755)
        self.stub_log = self.root / 'stub.log'
        self.setup_log = self.root / 'setup.log'
        self.home = self.root / 'home'
        self.home.mkdir()

    def tearDown(self):
        self.temp_dir.cleanup()

    def run_script(self, *args, models=False, auto_models=False, setup_ok=(), script=SCRIPT, cwd=REPO_ROOT):
        model_args = (
            ['--python-mapper', str(self.stub), '--mapper-src', str(self.root / 'mapper')] if models else ['--no-models']
        )
        if auto_models:
            model_args = []
        env = {
            **os.environ,
            'HOME': str(self.home),
            'SETUP_LOG': str(self.setup_log),
            'SETUP_OK': ','.join(setup_ok),
            'STUB_LOG': str(self.stub_log),
            'STUB_FIXTURES': str(self.root / 'fixtures'),
        }
        return subprocess.run(
            [
                'bash',
                str(script),
                '--out',
                str(self.root / 'out'),
                '--calibration',
                str(self.root / 'calibration.json'),
                '--audio-dir',
                str(self.root / 'audio'),
                '--python-analysis',
                str(self.stub),
                *model_args,
                *args,
            ],
            cwd=cwd,
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    def setup_calls(self):
        if not self.setup_log.exists():
            return []
        return [json.loads(line) for line in self.setup_log.read_text(encoding='utf-8').splitlines()]

    def stub_calls(self):
        if not self.stub_log.exists():
            return []
        return [json.loads(line) for line in self.stub_log.read_text(encoding='utf-8').splitlines()]

    def test_default_prepares_each_model_family_once_before_song_loop(self):
        second_song = 'songC'
        write_seed(self.root / 'data', (GOOD_SONG, second_song))
        write_json(self.root / 'fixtures' / 'analyze_audio' / f'{second_song}.json', analysis_json(second_song))
        write_json(self.root / 'fixtures' / 'onset_envelope' / f'{second_song}.json', envelope_json(second_song))
        result = self.run_script(
            '--data', str(self.root / 'data'), GOOD_SONG, second_song,
            auto_models=True, setup_ok=('mapper', 'ensomi')
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        root = self.home / '.cache/dazbeat-chartgen'
        self.assertEqual(self.setup_calls(), [[str(root), 'mapper'], [str(root), 'ensomi']])
        model_calls = [call for call in self.stub_calls() if Path(call[1]).name == 'model_charts.py']
        self.assertEqual([call[call.index('--model') + 1] for call in model_calls], ['v32', 'ensomi'] * 2)
        for call in model_calls:
            if call[call.index('--model') + 1] == 'v32':
                self.assertEqual(call[call.index('--mapper-python') + 1], str(root / 'venv-mapper/bin/python'))
                self.assertEqual(call[call.index('--mapper-src') + 1], str(root / 'src/Mapperatorinator'))
            self.assertEqual(call[call.index('--ensomi-python') + 1], str(root / 'venv-ensomi/bin/python'))
        stages = (self.root / 'out' / 'stages.tsv').read_text(encoding='utf-8').splitlines()
        self.assertEqual(stages[1:3], ['*\tv32-setup\tok', '*\tensomi-setup\tok'])

    def test_failed_automatic_preparation_skips_models_but_generates_dsp(self):
        result = self.run_script('--data', str(self.root / 'data'), GOOD_SONG, auto_models=True)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertEqual([family for _, family in self.setup_calls()], ['mapper', 'ensomi'])
        self.assertFalse(any(Path(call[1]).name == 'model_charts.py' for call in self.stub_calls()))
        stages = (self.root / 'out' / 'stages.tsv').read_text(encoding='utf-8').splitlines()
        self.assertIn('*\tv32-setup\tfailed', stages)
        self.assertIn('*\tensomi-setup\tfailed', stages)
        manifest = json.loads((self.root / 'out' / 'reports' / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['songs'][GOOD_SONG]['status'], 'generated')

    def test_failed_mapper_preparation_does_not_disable_ensomi(self):
        self.run_script('--data', str(self.root / 'data'), GOOD_SONG, auto_models=True, setup_ok=('ensomi',))
        self.assertEqual([family for _, family in self.setup_calls()], ['mapper', 'ensomi'])
        model_calls = [call for call in self.stub_calls() if Path(call[1]).name == 'model_charts.py']
        self.assertEqual([call[call.index('--model') + 1] for call in model_calls], ['ensomi'])

    def test_no_models_overrides_custom_paths_and_does_not_prepare(self):
        result = self.run_script(
            '--data', str(self.root / 'data'), '--python-mapper', 'custom',
            '--mapper-src', 'custom-src', '--python-ensomi', 'custom-ensomi',
            '--no-models', GOOD_SONG, auto_models=True
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.setup_calls(), [])
        self.assertFalse(any(Path(call[1]).name == 'model_charts.py' for call in self.stub_calls()))

    def test_partial_custom_mapper_paths_are_not_automatically_filled_or_updated(self):
        self.run_script(
            '--data', str(self.root / 'data'), '--python-mapper', 'custom',
            '--python-ensomi', 'custom-ensomi', GOOD_SONG, auto_models=True
        )
        self.assertEqual(self.setup_calls(), [])
        model_calls = [call for call in self.stub_calls() if Path(call[1]).name == 'model_charts.py']
        self.assertEqual([call[call.index('--model') + 1] for call in model_calls], ['ensomi'])

    def test_custom_mapper_paths_only_prepare_ensomi(self):
        self.run_script(
            '--data', str(self.root / 'data'), '--python-mapper', 'custom',
            '--mapper-src', 'custom-src', GOOD_SONG, auto_models=True, setup_ok=('ensomi',)
        )
        self.assertEqual([family for _, family in self.setup_calls()], ['ensomi'])
        call = next(call for call in self.stub_calls() if Path(call[1]).name == 'model_charts.py')
        self.assertEqual(call[call.index('--mapper-python') + 1], 'custom')
        self.assertEqual(call[call.index('--mapper-src') + 1], 'custom-src')

    def test_write_guard_refuses_before_any_automatic_preparation(self):
        repo = self.root / 'guard-repo'
        script = repo / 'pocketbase/seed/chartgen/run_chartgen.sh'
        script.parent.mkdir(parents=True)
        shutil.copyfile(SCRIPT, script)
        shutil.copyfile(SCRIPT.parent / 'setup_models.sh', script.parent / 'setup_models.sh')
        real_seed = repo / 'pocketbase/seed/data'
        write_seed(real_seed, (GOOD_SONG,))
        result = self.run_script(
            '--data', str(real_seed), '--baseline', str(self.root / 'baseline'), '--write',
            GOOD_SONG, auto_models=True, script=script
        )
        self.assertEqual(result.returncode, 2, result.stderr)
        self.assertEqual(self.setup_calls(), [])
        self.assertEqual(self.stub_calls(), [])
        self.assertFalse((self.home / '.cache').exists())

    def test_a_failed_analysis_fails_only_its_song(self):
        result = self.run_script(
            '--data', str(self.root / 'data'), '--baseline', str(self.root / 'baseline'), GOOD_SONG, FAILING_SONG
        )

        self.assertEqual(result.returncode, 1, result.stderr)
        analysis_calls = [call for call in self.stub_calls() if Path(call[1]).name == 'analyze_audio.py']
        self.assertEqual([call[-1] for call in analysis_calls], [GOOD_SONG, FAILING_SONG])
        for call in analysis_calls:
            self.assertEqual(call[call.index('--generator-version') + 1], chartgen_version())
        envelope_calls = [call for call in self.stub_calls() if Path(call[1]).name == 'onset_envelope.py']
        self.assertEqual([call[-1] for call in envelope_calls], [GOOD_SONG])
        stages = (self.root / 'out' / 'stages.tsv').read_text(encoding='utf-8').splitlines()
        self.assertIn(f'{FAILING_SONG}\tanalysis\tfailed', stages)
        self.assertIn(f'{GOOD_SONG}\tanalysis\tok', stages)
        manifest = json.loads((self.root / 'out' / 'reports' / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual({key: song['status'] for key, song in manifest['songs'].items()}, {GOOD_SONG: 'generated'})

    def test_a_dry_run_compares_the_generated_candidates_of_generated_songs_only(self):
        result = self.run_script(
            '--data', str(self.root / 'data'), '--baseline', str(self.root / 'baseline'), GOOD_SONG, FAILING_SONG
        )

        self.assertEqual(result.returncode, 1, result.stderr)
        candidate = json.loads(
            (self.root / 'out' / 'reports' / 'candidates' / GOOD_SONG / 'charts' / '4k-normal.json').read_text(
                encoding='utf-8'
            )
        )
        with (self.root / 'out' / 'compare' / 'metrics.csv').open(encoding='utf-8') as file:
            rows = [row for row in csv.DictReader(file) if row['comparison'] == 'policy']
        self.assertEqual({row['song'] for row in rows}, {GOOD_SONG})
        new_normal = [
            row for row in rows if row['variant'] == 'new' and row['laneCount'] == '4' and row['difficulty'] == 'normal'
        ]
        self.assertEqual([row['notes'] for row in new_normal], [str(len(candidate['notes']))])
        self.assertNotEqual(len(candidate['notes']), 1)
        stages = (self.root / 'out' / 'stages.tsv').read_text(encoding='utf-8').splitlines()
        self.assertEqual(stages[-1], '*\tindependent-evaluation\tunverified')
        self.assertIn('Independent evaluation unverified', result.stderr)

    def test_an_attack_truth_is_passed_to_the_comparison_and_marks_the_run_measured(self):
        write_json(
            self.root / 'truth' / f'{GOOD_SONG}.json',
            {
                'songKey': GOOD_SONG,
                'youtubeVideoId': f'vid-{GOOD_SONG}',
                'source': 'hand annotation',
                'attacksMs': [FIRST_BEAT_MS, FIRST_BEAT_MS + BEAT_MS],
            },
        )

        result = self.run_script(
            '--data', str(self.root / 'data'), '--attack-truth', str(self.root / 'truth'), GOOD_SONG
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        stages = (self.root / 'out' / 'stages.tsv').read_text(encoding='utf-8').splitlines()
        self.assertEqual(stages[-1], '*\tindependent-evaluation\tmeasured')
        self.assertNotIn('Independent evaluation unverified', result.stderr)
        evaluation = json.loads((self.root / 'out' / 'compare' / 'evaluation.json').read_text(encoding='utf-8'))
        self.assertEqual(evaluation['attackTruthSources'], {GOOD_SONG: 'hand annotation'})
        with (self.root / 'out' / 'compare' / 'metrics.csv').open(encoding='utf-8') as file:
            truth_f1 = {row['truthF1'] for row in csv.DictReader(file) if row['comparison'] == 'policy'}
        self.assertNotIn('', truth_f1)

    def test_a_generator_stopping_before_its_run_record_skips_the_comparison(self):
        reports = self.root / 'out' / 'reports'
        shutil.copytree(self.root / 'data', reports / 'candidates')
        write_json(
            reports / 'state.json',
            {'chartgenVersion': chartgen_version(), 'songs': {GOOD_SONG: {'kind': 'generated', 'inputHash': 'old'}}},
        )
        write_json(
            reports / 'run.json',
            {
                'runId': 'old',
                'generatedSongKeys': [GOOD_SONG],
                'resumedSongKeys': [],
                'skippedSongKeys': [],
                'failedSongKeys': [],
            },
        )
        (self.root / 'calibration.json').write_text('{', encoding='utf-8')

        result = self.run_script(
            '--data', str(self.root / 'data'), '--baseline', str(self.root / 'baseline'), GOOD_SONG
        )

        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('skipped the comparison', result.stderr)
        self.assertFalse((self.root / 'out' / 'compare').exists())

    def test_a_failed_model_stage_still_generates_the_song(self):
        result = self.run_script(
            '--data', str(self.root / 'data'), '--baseline', str(self.root / 'baseline'), GOOD_SONG, models=True
        )

        self.assertEqual(result.returncode, 1, result.stderr)
        model_calls = [call for call in self.stub_calls() if Path(call[1]).name == 'model_charts.py']
        self.assertEqual([call[call.index('--model') + 1] for call in model_calls], ['v32'])
        self.assertEqual(model_calls[0][model_calls[0].index('--generator-version') + 1], chartgen_version())
        stages = (self.root / 'out' / 'stages.tsv').read_text(encoding='utf-8').splitlines()
        self.assertIn(f'{GOOD_SONG}\tv32\tfailed', stages)
        self.assertIn(f'{GOOD_SONG}\tensomi\tskipped', stages)
        manifest = json.loads((self.root / 'out' / 'reports' / 'manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(manifest['songs'][GOOD_SONG]['status'], 'generated')

    def test_write_into_a_seed_copy_forwards_the_baseline(self):
        chart_path = self.root / 'data' / GOOD_SONG / 'charts' / '4k-normal.json'
        before = chart_path.read_text(encoding='utf-8')

        result = self.run_script(
            '--data', str(self.root / 'data'), '--baseline', str(self.root / 'baseline'), '--write', GOOD_SONG
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotEqual(chart_path.read_text(encoding='utf-8'), before)

    def test_write_is_refused_into_the_real_seed_or_without_a_baseline(self):
        repo = self.root / 'repo'
        script = repo / 'pocketbase/seed/chartgen/run_chartgen.sh'
        script.parent.mkdir(parents=True)
        shutil.copyfile(SCRIPT, script)
        real_seed = repo / 'pocketbase/seed/data'
        write_seed(real_seed, (FAILING_SONG,))
        (self.root / 'seed-link').symlink_to(real_seed)
        before = listing(real_seed)

        def write_into(data, *extra, cwd=REPO_ROOT):
            return self.run_script(
                '--data', data, '--baseline', str(self.root / 'baseline'), '--write', *extra, FAILING_SONG,
                script=script, cwd=cwd,
            )

        refused = [
            write_into(str(real_seed)),
            write_into(f'{real_seed}/.'),
            write_into('.', cwd=real_seed),
            write_into(str(self.root / 'seed-link')),
        ]
        missing = self.run_script('--data', str(self.root / 'missing'), '--baseline', str(self.root / 'baseline'), '--write', GOOD_SONG)
        without_baseline = self.run_script('--data', str(self.root / 'data'), '--write', GOOD_SONG)

        self.assertEqual([result.returncode for result in refused], [2, 2, 2, 2])
        self.assertEqual(missing.returncode, 2, missing.stderr)
        self.assertEqual(without_baseline.returncode, 2, without_baseline.stderr)
        self.assertEqual(self.stub_calls(), [])
        self.assertEqual(listing(real_seed), before)

        allowed = write_into(str(real_seed), '--allow-real-seed')

        self.assertNotIn('Refusing', allowed.stderr)
        self.assertNotEqual(allowed.returncode, 2, allowed.stderr)
        self.assertEqual(listing(real_seed), before)

    def test_a_run_output_that_overlaps_the_real_seed_is_refused_before_anything_is_written(self):
        repo = self.root / 'repo'
        script = repo / 'pocketbase/seed/chartgen/run_chartgen.sh'
        script.parent.mkdir(parents=True)
        shutil.copyfile(SCRIPT, script)
        real_seed = repo / 'pocketbase/seed/data'
        write_seed(real_seed, (FAILING_SONG,))
        (self.root / 'seed-link').symlink_to(real_seed)
        before = listing(real_seed)

        refused = [
            self.run_script('--out', out, '--data', str(self.root / 'data'), *extra, GOOD_SONG, script=script)
            for out, extra in (
                (str(real_seed / 'runs' / 'first'), ()),
                (str(self.root / 'seed-link' / 'runs'), ()),
                (str(repo / 'pocketbase/seed'), ()),
                (str(repo / 'pocketbase/seed/missing/../data/runs'), ()),
                (str(repo / 'pocketbase/seed/missing/./../data'), ()),
                (str(real_seed / 'runs'), ('--write', '--baseline', str(self.root / 'baseline'), '--allow-real-seed')),
            )
        ]

        self.assertEqual([result.returncode for result in refused], [2] * 6, [result.stderr for result in refused])
        self.assertTrue(all('Refusing --out' in result.stderr for result in refused))
        self.assertEqual(self.stub_calls(), [])
        self.assertEqual(listing(real_seed), before)
        self.assertFalse((repo / 'pocketbase/seed/missing').exists())

    def test_every_stage_writes_to_the_checked_output_path_not_its_lexical_spelling(self):
        repo = self.root / 'repo'
        chartgen = repo / 'pocketbase/seed/chartgen'
        chartgen.mkdir(parents=True)
        script = chartgen / 'run_chartgen.sh'
        shutil.copyfile(SCRIPT, script)
        (repo / 'pocketbase/seed/resolveTsImports.mjs').symlink_to(REPO_ROOT / 'pocketbase/seed/resolveTsImports.mjs')
        for name in ('generateCharts.ts', 'measureCharts.ts'):
            (chartgen / name).symlink_to(REPO_ROOT / 'pocketbase/seed/chartgen' / name)
        real_seed = repo / 'pocketbase/seed/data'
        write_seed(real_seed, (FAILING_SONG,))
        outside = self.root / 'outside'
        (outside / 'inner').mkdir(parents=True)
        (real_seed / 'escape').symlink_to(outside / 'inner')
        before = listing(real_seed)

        result = self.run_script(
            '--out', str(real_seed / 'escape' / '..' / 'runs'), '--data', str(self.root / 'data'), GOOD_SONG, script=script
        )

        self.assertNotIn('Refusing', result.stderr)
        self.assertEqual(listing(real_seed), before, result.stderr)
        self.assertFalse((real_seed / 'runs').exists(), result.stderr)
        analysis_call = next(call for call in self.stub_calls() if Path(call[1]).name == 'analyze_audio.py')
        self.assertEqual(
            analysis_call[analysis_call.index('--out') + 1], str(outside.resolve() / 'runs' / 'analysis')
        )
        self.assertTrue((outside / 'runs' / 'reports' / 'run.json').exists(), result.stderr)

    def test_the_v32_stage_gets_the_ensomi_runner_for_its_4k_fallback(self):
        ensomi_python = str(self.root / 'ensomi-python')

        self.run_script(
            '--data', str(self.root / 'data'), '--python-ensomi', ensomi_python, GOOD_SONG, models=True
        )

        model_calls = {
            call[call.index('--model') + 1]: call
            for call in self.stub_calls()
            if Path(call[1]).name == 'model_charts.py'
        }
        self.assertEqual(sorted(model_calls), ['ensomi', 'v32'])
        self.assertEqual(self.setup_calls(), [])
        for model, call in model_calls.items():
            with self.subTest(model=model):
                self.assertEqual(call[call.index('--ensomi-python') + 1], ensomi_python)

if __name__ == '__main__':
    unittest.main()
