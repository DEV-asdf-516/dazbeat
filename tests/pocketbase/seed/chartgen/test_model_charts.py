import hashlib
import json
import os
import subprocess
import sys
import tempfile
import types
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = 'pocketbase/seed/chartgen/model_charts.py'
V32_REVISION = '74f22583400d259bf424819e11027c17933efe54'
ENSOMI_REVISION = '2bb35c61b1a4d725e9c4c1b40c0bc85f6be2651e'
MAPPER_PYTHON = Path.home() / '.cache' / 'dazbeat-chartgen' / 'venv-mapper' / 'bin' / 'python'
REAL_MAPPER_SRC = Path.home() / '.cache' / 'dazbeat-chartgen' / 'src' / 'Mapperatorinator'
REAL_V32_SNAPSHOT = Path(os.environ.get('HF_HUB_CACHE', Path.home() / '.cache' / 'huggingface' / 'hub')) / (
    'models--OliBomby--Mapperatorinator-v32'
) / 'snapshots' / V32_REVISION
DIFFICULTIES = ('easy', 'normal', 'hard', 'expert')
KEY_COUNTS = (4, 5, 6)
STAR_TARGETS = {'easy': 1.5, 'normal': 2.5, 'hard': 3.5, 'expert': 4.5}
HOLD_RATIO_TARGETS = {'easy': 0.05, 'normal': 0.1, 'hard': 0.15, 'expert': 0.2}
RANGE_MS = {'startMs': 0, 'endMs': 10000}
READING = {
    'pressureLevel': 1,
    'availableMb': 8192,
    'swapUsedMb': 1000,
    'freeDiskMb': 100000,
    'load1': 1.0,
    'ncpu': 10,
}

FAKE_HYDRA = """
import contextlib
import types


@contextlib.contextmanager
def initialize_config_dir(config_dir, version_base):
    yield


def compose(config_name, overrides):
    values = dict(override.split('=', 1) for override in overrides)
    train = types.SimpleNamespace(
        data=types.SimpleNamespace(add_keycount_token=True, add_diff_token=True, add_hold_note_ratio_token=True),
        model=types.SimpleNamespace(do_difficulty_embed=False),
    )
    return types.SimpleNamespace(config_name=config_name, train=train, **values)
"""

FAKE_OMEGACONF = """
class OmegaConf:
    @staticmethod
    def is_config(value):
        return False

    @staticmethod
    def to_object(value):
        return value
"""

FAKE_PROCESSOR = """
class Tokens(list):
    def flatten(self):
        return self

    def tolist(self):
        return list(self)


class Tokenizer:
    def decode(self, token_id):
        if token_id < 0:
            raise ValueError(token_id)
        return f'token{token_id}'


class Processor:
    def __init__(self):
        self.tokenizer = Tokenizer()

    def get_class_vector(self, config, song_length, verbose=False):
        return Tokens([config.keycount, int(config.difficulty * 10), -1])
"""

FAKE_TORCH = """
import types

MPS_ALLOCATED_BYTES = 1024
MPS_DRIVER_BYTES = 2048
backends = types.SimpleNamespace(mps=types.SimpleNamespace(is_available=lambda: True))
mps = types.SimpleNamespace(
    current_allocated_memory=lambda: MPS_ALLOCATED_BYTES,
    driver_allocated_memory=lambda: MPS_DRIVER_BYTES,
)
"""

FAKE_INFERENCE = """
import json
import sys
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
(HERE / 'imports.txt').write_text('imported')


def compile_args(args):
    return None


def should_load_separate_timing_model(args):
    return (HERE / 'behavior.txt').read_text().strip() == 'checkargs'


if __name__ == '__main__':
    behavior = (HERE / 'behavior.txt').read_text().strip()
    with (HERE / 'calls.jsonl').open('a') as calls:
        calls.write(json.dumps(sys.argv[1:]) + '\\n')
    if behavior == 'fails' or (behavior == 'mpsfails' and 'device=mps' in sys.argv):
        sys.exit(1)
    values = dict(arg.split('=', 1) for arg in sys.argv[1:] if not arg.startswith('--'))
    key_count = int(values['keycount'])
    if behavior == 'timing':
        print('Using base model for timing')
    if behavior == 'paths' and not all(Path(values[name]).is_file() for name in ('audio_path', 'beatmap_path')):
        sys.exit(1)
    try:
        from osuT5.osuT5.inference import processor
    except ImportError:
        processor = None
    if processor is not None:
        config = types.SimpleNamespace(
            gamemode=3,
            keycount=key_count,
            difficulty=float(values['difficulty']),
            hold_note_ratio=float(values['hold_note_ratio']),
        )
        processor.Processor().get_class_vector(config, 0)
    circle_size = key_count + 1 if behavior == 'circle' else key_count
    out_dir = Path(values['output_path'])
    last_x = int((key_count - 0.5) * 512 / key_count)
    hit_objects = [
        f'{int(256 / key_count)},192,1500,1,0,0:0:0:0:',
        f'{last_x},192,2000,128,0,2500:0:0:0:0:',
        f'{int(256 / key_count)},192,3000,128,0,3000:0:0:0:0:',
        f'{int(256 / key_count)},192,4000,128,0,3900:0:0:0:0:',
        f'{last_x},192,20000,1,0,0:0:0:0:',
    ]
    if behavior == 'outside':
        hit_objects = [f'{last_x},192,{time_ms},1,0,0:0:0:0:' for time_ms in (11000, 12000, 13000, 14000, 30000)]
    if behavior == 'overflow':
        hit_objects = [*hit_objects, f'{last_x},192,1e400,1,0,0:0:0:0:']
    (out_dir / 'beatmap.osu').write_text(
        '\\n'.join(
            [
                'osu file format v14',
                '[General]',
                'Mode: 3',
                '[Difficulty]',
                f'CircleSize:{circle_size}',
                '[HitObjects]',
                *hit_objects,
            ]
        )
    )
"""

FAKE_ENSOMI_MAKE = """
import sys
import zipfile

out_path = sys.argv[sys.argv.index('--out') + 1]
with zipfile.ZipFile(out_path, 'w') as archive:
    archive.writestr(
        'chart.osu',
        '\\n'.join(
            [
                'osu file format v14',
                '[General]',
                'Mode: 3',
                '[Difficulty]',
                'CircleSize:4',
                '[HitObjects]',
                '64,192,1500,1,0,0:0:0:0:',
                '448,192,2000,128,0,2500:0:0:0:0:',
                '64,192,3000,1,0,0:0:0:0:',
            ]
        ),
    )
"""


class ModelChartsTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.audio_dir = self.root / 'audio'
        self.audio_dir.mkdir()
        wav = self.audio_dir / 'vid-a.wav'
        wav.write_bytes(b'RIFF fake wav')
        self.analysis_dir = self.root / 'analysis'
        self.analysis_dir.mkdir()
        (self.analysis_dir / 'songA.json').write_text(
            json.dumps(
                {
                    'analyzerVersion': 3,
                    'generatorVersion': 'rhythm-3',
                    'songKey': 'songA',
                    'audio': {
                        'fileName': 'vid-a.wav',
                        'sha256': hashlib.sha256(wav.read_bytes()).hexdigest(),
                        'durationMs': 10000,
                    },
                    'audioToVideoOffsetMs': 0,
                    'rangeMs': RANGE_MS,
                    'tempoMap': {
                        'segments': [
                            {
                                'startMs': 0,
                                'endMs': 1000,
                                'kind': 'free',
                                'beatsMs': [],
                                'downbeatsMs': [],
                                'beatsPerBar': None,
                            },
                            {
                                'startMs': 1000,
                                'endMs': 5000,
                                'kind': 'gridded',
                                'beatsMs': [1200 + 500 * index for index in range(8)],
                                'downbeatsMs': [1700, 3200],
                                'beatsPerBar': 3,
                            },
                            {
                                'startMs': 5000,
                                'endMs': 9000,
                                'kind': 'gridded',
                                'beatsMs': [5200 + 400 * index for index in range(10)],
                                'downbeatsMs': [],
                                'beatsPerBar': None,
                            },
                            {
                                'startMs': 9000,
                                'endMs': 20000,
                                'kind': 'gridded',
                                'beatsMs': [*range(9200, 13200, 500), *range(13200, 18000, 510)],
                                'downbeatsMs': [9200, 10200, 11200, 12200, 13200, 14220, 15240],
                                'beatsPerBar': 2,
                            },
                        ]
                    },
                    'events': [],
                }
            )
        )
        self.calibration = self.root / 'calibration.json'
        self.calibration.write_text(
            json.dumps({'starTargets': STAR_TARGETS, 'holdRatioTargets': HOLD_RATIO_TARGETS})
        )
        self.hub = self.root / 'hub'
        weights = (
            self.hub / 'models--OliBomby--Mapperatorinator-v32' / 'snapshots' / V32_REVISION / 'gamemode=3'
        )
        weights.mkdir(parents=True)
        (weights / 'model.safetensors').write_bytes(b'weights')
        self.readings = self.root / 'readings.jsonl'
        self.readings.write_text(json.dumps(READING) + '\n')
        self.out = self.root / 'model-charts'

    def tearDown(self):
        self.temp_dir.cleanup()

    def fake_mapper(self, name, behavior, has_processor=True):
        src = self.root / name
        (src / 'hydra').mkdir(parents=True)
        if has_processor:
            inference_dir = src / 'osuT5' / 'osuT5' / 'inference'
            inference_dir.mkdir(parents=True)
            for package in (src / 'osuT5', src / 'osuT5' / 'osuT5', inference_dir):
                (package / '__init__.py').write_text('')
            (inference_dir / 'processor.py').write_text(FAKE_PROCESSOR)
        (src / 'omegaconf').mkdir()
        (src / 'hydra' / '__init__.py').write_text(FAKE_HYDRA)
        (src / 'torch').mkdir()
        (src / 'torch' / '__init__.py').write_text(FAKE_TORCH)
        (src / 'omegaconf' / '__init__.py').write_text(FAKE_OMEGACONF)
        (src / 'inference.py').write_text(FAKE_INFERENCE)
        (src / 'behavior.txt').write_text(behavior)
        return src

    def run_models(self, src, generator_version='rhythm-3', path_of=str, model='v32', ensomi_path=None):
        model_args = (
            ['--ensomi-python', sys.executable]
            if model == 'ensomi'
            else ['--mapper-python', sys.executable, '--mapper-src', path_of(src)]
        )
        if ensomi_path is not None:
            model_args = [*model_args, '--ensomi-python', sys.executable]
        ensomi_env = {} if ensomi_path is None else {'PYTHONPATH': str(ensomi_path)}
        return subprocess.run(
            [
                sys.executable,
                SCRIPT,
                '--model',
                model,
                '--analysis',
                path_of(self.analysis_dir),
                '--audio-dir',
                path_of(self.audio_dir),
                '--calibration',
                path_of(self.calibration),
                '--out',
                path_of(self.out),
                *model_args,
                '--generator-version',
                generator_version,
                '--readings',
                str(self.readings),
            ],
            cwd=REPO_ROOT,
            env={**os.environ, 'HF_HUB_CACHE': str(self.hub), **ensomi_env},
            capture_output=True,
            text=True,
            check=False,
        )

    def write_readings(self, reading):
        self.readings.write_text(json.dumps({**READING, **reading}) + '\n')

    def chart(self, name):
        return json.loads((self.out / 'songA' / name).read_text())

    def calls(self, src):
        return [json.loads(line) for line in (src / 'calls.jsonl').read_text().splitlines()]

    def test_runs_v32_per_key_count_and_difficulty_and_converts_its_charts(self):
        src = self.fake_mapper('mapper', 'good')

        completed = self.run_models(src)

        self.assertEqual(completed.returncode, 0, completed.stderr)
        for key_count in KEY_COUNTS:
            timing = (self.out / 'songA' / f'timing-{key_count}k.osu').read_text()
            self.assertIn(f'CircleSize:{key_count}', timing)
            for header in ('AudioFilename: vid-a.wav', 'Title:', 'Artist:', 'Creator:', 'Version:', 'HPDrainRate:', 'OverallDifficulty:'):
                self.assertIn(header, timing)
            self.assertIn('1700,500,3,1,0,100,1,0', timing)
            self.assertIn('5200,400,4,1,0,100,1,0', timing)
            self.assertIn('9200,500,2,1,0,100,1,0', timing)
            self.assertIn('13200,510,2,1,0,100,1,0', timing)
            self.assertEqual(timing.split('[HitObjects]')[1].strip(), '')
        calls = self.calls(src)
        self.assertEqual(len(calls), len(KEY_COUNTS) * len(DIFFICULTIES))
        first = calls[0]
        self.assertEqual(
            first[4],
            f"model_path='{self.hub / 'models--OliBomby--Mapperatorinator-v32' / 'snapshots' / V32_REVISION / 'gamemode=3'}'",
        )
        self.assertEqual(
            first[5:],
            [
                'gamemode=3',
                'keycount=4',
                f"difficulty={STAR_TARGETS['easy']}",
                f"hold_note_ratio={HOLD_RATIO_TARGETS['easy']}",
                'seed=0',
                'device=mps',
                'precision=fp32',
                'in_context=[TIMING]',
                'output_type=[MAP]',
                'max_batch_size=1',
                'num_beams=1',
                'super_timing=false',
                'generate_positions=false',
                'use_server=false',
                'parallel=false',
                'start_time=0',
                'end_time=10000',
            ],
        )
        self.assertEqual(first[0], '--config-name=v32')
        self.assertTrue(first[1].endswith('vid-a.wav'))
        self.assertTrue(first[2].startswith('beatmap_path=') and first[2].endswith('timing-4k.osu'))
        self.assertTrue(first[3].startswith('output_path=') and '/runs/v32-4k-easy-' in first[3])
        for key_count in KEY_COUNTS:
            chart = self.chart(f'v32-{key_count}k-hard.json')
            self.assertEqual(chart['status'], 'ok')
            self.assertEqual((chart['keyCount'], chart['device'], chart['precision']), (key_count, 'mps', 'fp32'))
            self.assertIsNone(chart['fallback'])
            self.assertEqual(
                (chart['resources']['mpsAllocatedPeakBytes'], chart['resources']['mpsDriverPeakBytes']), (1024, 2048)
            )
            self.assertEqual(chart['modelConditions']['status'], 'encoded')
            self.assertEqual(
                chart['modelConditions']['classVectors'],
                [
                    {
                        'config': {
                            'gamemode': 3,
                            'keycount': key_count,
                            'difficulty': STAR_TARGETS['hard'],
                            'hold_note_ratio': HOLD_RATIO_TARGETS['hard'],
                            'scroll_speed_ratio': None,
                            'hitsounded': None,
                            'mapper_id': None,
                            'descriptors': None,
                        },
                        'tokenIds': [key_count, int(STAR_TARGETS['hard'] * 10), -1],
                        'tokens': [f'token{key_count}', f"token{int(STAR_TARGETS['hard'] * 10)}", None],
                    }
                ],
            )
            self.assertEqual(
                {
                    name: chart['modelConditions']['checkedArgs'][name]
                    for name in ('keycount', 'difficulty', 'holdNoteRatio')
                },
                {
                    'keycount': str(key_count),
                    'difficulty': str(STAR_TARGETS['hard']),
                    'holdNoteRatio': str(HOLD_RATIO_TARGETS['hard']),
                },
            )
            self.assertEqual(
                chart['modelConditions']['conditionTokensEnabled'],
                {'keycount': True, 'difficulty': True, 'difficultyEmbed': False, 'holdNoteRatio': True},
            )
            self.assertEqual(chart['revision'], V32_REVISION)
            self.assertEqual(chart['files'][0]['path'], 'gamemode=3/model.safetensors')
            self.assertEqual(
                chart['conversion'],
                {'hitObjects': 5, 'outsideRange': 1, 'holds': 3, 'zeroLengthHolds': 1, 'reversedHolds': 1},
            )
            self.assertEqual(
                chart['notes'],
                [
                    {'timeMs': 1500, 'lane': 0, 'endTimeMs': None},
                    {'timeMs': 2000, 'lane': key_count - 1, 'endTimeMs': 2500},
                    {'timeMs': 3000, 'lane': 0, 'endTimeMs': None},
                    {'timeMs': 4000, 'lane': 0, 'endTimeMs': None},
                ],
            )

        unchanged = self.run_models(src)
        other_version = self.run_models(src, generator_version='rhythm-4')

        self.assertEqual((unchanged.returncode, other_version.returncode), (0, 0))
        self.assertEqual(len(self.calls(src)), len(KEY_COUNTS) * len(DIFFICULTIES))
        self.assertEqual(self.chart('v32-5k-normal.json')['generatorVersion'], 'rhythm-3')

    def test_a_4k_v32_request_falls_back_to_ensomi_when_every_mapper_step_fails(self):
        src = self.fake_mapper('mapper', 'fails')
        snapshot = self.hub / 'models--sed-i--ensomi-r2' / 'snapshots' / ENSOMI_REVISION
        snapshot.mkdir(parents=True)
        (snapshot / 'model.safetensors').write_bytes(b'weights')
        ensomi_path = self.root / 'ensomi'
        make_dir = ensomi_path / 'ensomi_model' / 'system'
        make_dir.mkdir(parents=True)
        for package in (make_dir.parent, make_dir):
            (package / '__init__.py').write_text('')
        (make_dir / 'make.py').write_text(FAKE_ENSOMI_MAKE)

        completed = self.run_models(src, ensomi_path=ensomi_path)

        self.assertEqual(completed.returncode, 1, completed.stderr)
        for difficulty in DIFFICULTIES:
            with self.subTest(difficulty=difficulty):
                chart = self.chart(f'v32-ensomi-4k-{difficulty}.json')
                self.assertEqual((chart['status'], chart['model']), ('ok', 'ensomi'), chart['reason'])
                self.assertEqual(
                    [step['model'] for step in chart['fallback']], ['v32', 'v32-cpu', 'v32-mini', 'v32-mini']
                )
                self.assertEqual([note['timeMs'] for note in chart['notes']], [1500, 2000, 3000])
                for key_count in (5, 6):
                    self.assertEqual(self.chart(f'v32-{key_count}k-{difficulty}.json')['status'], 'failed')

    def test_falls_back_to_cpu_and_records_the_failed_mps_step(self):
        src = self.fake_mapper('mapper', 'mpsfails')

        completed = self.run_models(src)

        self.assertEqual(completed.returncode, 0, completed.stderr)
        chart = self.chart('v32-cpu-4k-easy.json')
        self.assertEqual((chart['status'], chart['device']), ('ok', 'cpu'))
        self.assertEqual([(step['model'], step['device']) for step in chart['fallback']], [('v32', 'mps')])
        self.assertIsNone(chart['resources']['mpsAllocatedPeakBytes'])
        self.assertFalse((self.out / 'songA' / 'v32-4k-easy.json').exists())

    def test_refuses_arguments_that_load_a_separate_timing_model_before_running(self):
        src = self.fake_mapper('mapper', 'checkargs')

        completed = self.run_models(src)

        self.assertEqual(completed.returncode, 1)
        self.assertFalse((src / 'calls.jsonl').exists())
        self.assertIn('separate timing model', self.chart('v32-4k-easy.json')['fallback'][0]['reason'])

    def test_a_failed_precheck_leaves_the_request_pending_without_a_file(self):
        self.write_readings({'pressureLevel': 2})

        completed = self.run_models(self.fake_mapper('mapper', 'good'))

        self.assertEqual(completed.returncode, 1)
        self.assertFalse((self.out / 'songA' / 'v32-4k-easy.json').exists())
        self.assertIn('left pending', completed.stderr)
        self.assertFalse((self.root / 'mapper' / 'imports.txt').exists())

    def test_a_pending_rerun_with_new_inputs_drops_the_old_chart(self):
        src = self.fake_mapper('mapper', 'good')
        self.run_models(src)
        self.calibration.write_text(
            json.dumps({'starTargets': {**STAR_TARGETS, 'easy': 1.6}, 'holdRatioTargets': HOLD_RATIO_TARGETS})
        )
        self.write_readings({'pressureLevel': 2})

        rerun = self.run_models(src)

        self.assertEqual(rerun.returncode, 1)
        self.assertFalse((self.out / 'songA' / 'v32-4k-easy.json').exists())

    def test_reruns_a_request_whose_file_came_from_another_request(self):
        src = self.fake_mapper('mapper', 'good')
        self.run_models(src)
        path = self.out / 'songA' / 'v32-4k-easy.json'
        chart = json.loads(path.read_text())
        path.write_text(json.dumps({**chart, 'requestCacheKey': {'model': 'ensomi'}}))

        rerun = self.run_models(src)

        self.assertEqual(rerun.returncode, 0, rerun.stderr)
        self.assertEqual(len(self.calls(src)), len(KEY_COUNTS) * len(DIFFICULTIES) + 1)
        self.assertEqual(self.chart('v32-4k-easy.json')['requestCacheKey'], chart['requestCacheKey'])

    def test_a_cache_file_that_is_not_an_object_is_rerun_and_the_other_requests_still_run(self):
        song_dir = self.out / 'songA'
        song_dir.mkdir(parents=True)
        (song_dir / 'v32-4k-easy.json').write_text('[]')

        completed = self.run_models(self.fake_mapper('mapper', 'good'))

        self.assertEqual(completed.returncode, 0, completed.stderr)
        for key_count in KEY_COUNTS:
            for difficulty in DIFFICULTIES:
                self.assertEqual(self.chart(f'v32-{key_count}k-{difficulty}.json')['status'], 'ok')

    def test_a_refused_v32_request_keeps_the_chart_of_a_separate_ensomi_request(self):
        song_dir = self.out / 'songA'
        song_dir.mkdir(parents=True)
        ensomi_path = song_dir / 'ensomi-4k-easy.json'
        ensomi_chart = {'status': 'ok', 'cacheKey': {'model': 'ensomi'}, 'requestCacheKey': {'model': 'ensomi'}}
        ensomi_path.write_text(json.dumps(ensomi_chart))
        self.write_readings({'pressureLevel': 2})

        completed = self.run_models(self.fake_mapper('mapper', 'good'))

        self.assertEqual(completed.returncode, 1)
        self.assertIn('left pending', completed.stderr)
        self.assertEqual(json.loads(ensomi_path.read_text()), ensomi_chart)

    def test_a_failed_ensomi_request_keeps_the_ensomi_fallback_of_a_v32_request(self):
        song_dir = self.out / 'songA'
        song_dir.mkdir(parents=True)
        fallback_path = song_dir / 'v32-ensomi-4k-easy.json'
        fallback_chart = {'status': 'ok', 'model': 'ensomi', 'cacheKey': {'model': 'ensomi'}, 'requestCacheKey': {'model': 'v32'}}
        fallback_path.write_text(json.dumps(fallback_chart))

        completed = self.run_models(None, model='ensomi')

        self.assertEqual(completed.returncode, 1)
        self.assertEqual(self.chart('ensomi-4k-easy.json')['status'], 'failed')
        self.assertEqual(json.loads(fallback_path.read_text()), fallback_chart)

    def test_v32_and_ensomi_requests_never_share_a_chart_file(self):
        sys.path.insert(0, str(REPO_ROOT / 'pocketbase' / 'seed' / 'chartgen'))
        import model_charts

        request = {'song': {'outDir': self.out / 'songA'}, 'keyCount': model_charts.ENSOMI_KEY_COUNT, 'difficulty': 'easy'}

        def paths_of(model):
            context = {'args': types.SimpleNamespace(model=model)}
            return {model_charts.chart_path(request, step) for step in model_charts.ladder(context, request['keyCount'])}

        self.assertEqual(paths_of('v32') & paths_of('ensomi'), set())

    def test_a_mapper_without_the_processor_hook_records_the_conditions_as_unverified(self):
        completed = self.run_models(self.fake_mapper('mapper', 'good', has_processor=False))

        self.assertEqual(completed.returncode, 0, completed.stderr)
        conditions = self.chart('v32-4k-easy.json')['modelConditions']
        self.assertEqual(conditions['status'], 'unverified')
        self.assertIsNone(conditions['classVectors'])
        self.assertEqual(conditions['checkedArgs']['keycount'], '4')

    @unittest.skipUnless(
        MAPPER_PYTHON.is_file() and REAL_MAPPER_SRC.is_dir() and REAL_V32_SNAPSHOT.is_dir(),
        'needs the mapper venv, source and v32 weights from setup_models.sh',
    )
    def test_the_real_mapper_accepts_the_timing_osu_as_written(self):
        self.run_models(self.fake_mapper('mapper', 'good'))
        sys.path.insert(0, str(REPO_ROOT / 'pocketbase' / 'seed' / 'chartgen'))
        import model_charts

        for key_count in KEY_COUNTS:
            with self.subTest(key_count=key_count):
                overrides = [
                    f"audio_path={self.audio_dir / 'vid-a.wav'}",
                    f"beatmap_path={self.out / 'songA' / f'timing-{key_count}k.osu'}",
                    f"output_path={self.root / 'real-out'}",
                    f"model_path='{REAL_V32_SNAPSHOT / 'gamemode=3'}'",
                    'gamemode=3',
                    f'keycount={key_count}',
                    'difficulty=3.5',
                    'hold_note_ratio=0.15',
                    'device=cpu',
                    'in_context=[TIMING]',
                    'output_type=[MAP]',
                ]
                checked = subprocess.run(
                    [str(MAPPER_PYTHON), '-c', model_charts.CHECK_ARGS_SOURCE, str(REAL_MAPPER_SRC), 'v32', json.dumps(overrides)],
                    env={**os.environ, 'HF_HUB_OFFLINE': '1'},
                    capture_output=True,
                    text=True,
                    check=False,
                )

                self.assertEqual(checked.returncode, 0, checked.stderr[-2000:])
                result = json.loads(checked.stdout.split(model_charts.CHECK_ARGS_MARKER)[-1].splitlines()[0])
                self.assertEqual(result['conditions']['keycount'], key_count)

    def test_records_a_separate_timing_model_or_a_wrong_key_count_as_failed(self):
        cases = {'timing': 'separate timing model', 'circle': 'CircleSize 6, expected 5'}
        for behavior, reason in cases.items():
            with self.subTest(behavior=behavior):
                completed = self.run_models(self.fake_mapper(f'mapper-{behavior}', behavior))

                self.assertEqual(completed.returncode, 1)
                chart = self.chart('v32-5k-expert.json')
                self.assertEqual(chart['status'], 'failed')
                self.assertEqual(chart['notes'], [])
                self.assertIn(reason, chart['fallback'][0]['reason'])
                self.assertEqual(
                    [step['model'] for step in chart['fallback']], ['v32', 'v32-cpu', 'v32-mini', 'v32-mini']
                )
                self.assertFalse((self.out / 'songA' / 'v32-cpu-5k-expert.json').exists())

    def test_fails_a_request_without_hits_in_range_or_with_an_unreadable_time_and_runs_the_rest(self):
        cases = {'outside': 'inside the analysis range', 'overflow': 'OverflowError'}
        for behavior, reason in cases.items():
            with self.subTest(behavior=behavior):
                completed = self.run_models(self.fake_mapper(f'mapper-{behavior}', behavior))

                self.assertEqual(completed.returncode, 1)
                for key_count in KEY_COUNTS:
                    for difficulty in DIFFICULTIES:
                        chart = self.chart(f'v32-{key_count}k-{difficulty}.json')
                        self.assertEqual(chart['status'], 'failed')
                        self.assertEqual(chart['notes'], [])
                        self.assertIn(reason, chart['fallback'][0]['reason'])

    def test_runs_the_mapper_with_relative_input_and_output_paths(self):
        src = self.fake_mapper('mapper', 'paths')

        completed = self.run_models(src, path_of=lambda path: os.path.relpath(path, REPO_ROOT))

        self.assertEqual(completed.returncode, 0, completed.stderr)
        for key_count in KEY_COUNTS:
            for difficulty in DIFFICULTIES:
                self.assertEqual(self.chart(f'v32-{key_count}k-{difficulty}.json')['status'], 'ok')


if __name__ == '__main__':
    unittest.main()
