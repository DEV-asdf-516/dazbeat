import argparse
import hashlib
import json
import math
import os
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

import resource_guard
from hashing import sha256_file, sha256_json

MODEL_CHART_VERSION = 3
MODELS_PATH = Path(__file__).resolve().parent / 'models.json'
KEY_COUNTS = (4, 5, 6)
DIFFICULTIES = ('easy', 'normal', 'hard', 'expert')
ENSOMI_KEY_COUNT = 4
ENSOMI_STAR_RANGE = (2, 5.99)
SEED = 0
OSU_WIDTH = 512
OSU_HIT_OBJECT_FIELDS = {'x': 0, 'y': 1, 'time': 2, 'type': 3, 'hitSound': 4, 'objectParams': 5}
HOLD_TYPE = 128
DEFAULT_METER = 4
TIMING_ANCHOR_BARS = 4
TIMING_OSU_DEFAULTS = {'hpDrainRate': 5, 'overallDifficulty': 8, 'approachRate': 9}
ENCODED_CONDITIONS_ENV = 'DAZBEAT_ENCODED_CONDITIONS_PATH'
SEPARATE_TIMING_LOG = 'Using base model for timing'
MODEL_ENTRIES = {
    'v32': 'mapperatorinator_v32',
    'v32-mini': 'mapperatorinator_v32_mini',
    'ensomi': 'ensomi_r2',
}
MANIA_SUBFOLDER = 'gamemode=3'
CHECK_ARGS_MARKER = 'CHECK_ARGS_RESULT '
CHECK_ARGS_SOURCE = (
    f"MARKER = {CHECK_ARGS_MARKER!r}\n"
    + """
import json, os, sys
src, config_name, overrides = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
os.chdir(src)
sys.path.insert(0, src)
sys.argv = ['inference.py']
from hydra import compose, initialize_config_dir
from omegaconf import OmegaConf
import inference
with initialize_config_dir(config_dir=os.path.join(src, 'configs', 'inference'), version_base='1.1'):
    cfg = compose(config_name=config_name, overrides=overrides)
args = OmegaConf.to_object(cfg) if OmegaConf.is_config(cfg) else cfg
inference.compile_args(args)
print(MARKER + json.dumps({
    'device': str(args.device),
    'precision': str(args.precision),
    'separateTimingModel': bool(inference.should_load_separate_timing_model(args)),
    'conditions': {
        'gamemode': args.gamemode,
        'keycount': args.keycount,
        'difficulty': args.difficulty,
        'holdNoteRatio': args.hold_note_ratio,
        'seed': args.seed,
    },
    'conditionTokensEnabled': {
        'keycount': bool(args.train.data.add_keycount_token),
        'difficulty': bool(args.train.data.add_diff_token),
        'difficultyEmbed': bool(args.train.model.do_difficulty_embed),
        'holdNoteRatio': bool(args.train.data.add_hold_note_ratio_token),
    },
}, default=str))
"""
)


MPS_PEAKS_WRAPPER_SOURCE = """
import json, os, runpy, sys, threading
script = sys.argv[1]
sys.argv = [script, *sys.argv[2:]]
sys.path.insert(0, os.path.dirname(script))
peaks = {'mpsAllocatedPeakBytes': None, 'mpsDriverPeakBytes': None}
stopped = threading.Event()


def sample_mps():
    import torch

    if not torch.backends.mps.is_available():
        return
    while True:
        peaks['mpsAllocatedPeakBytes'] = max(peaks['mpsAllocatedPeakBytes'] or 0, torch.mps.current_allocated_memory())
        peaks['mpsDriverPeakBytes'] = max(peaks['mpsDriverPeakBytes'] or 0, torch.mps.driver_allocated_memory())
        if stopped.wait(SAMPLE_INTERVAL_S):
            return


encoded = []
try:
    from osuT5.osuT5.inference import processor as mapper_processor
except ImportError:
    mapper_processor = None
if mapper_processor is not None:
    get_class_vector = mapper_processor.Processor.get_class_vector

    def record_class_vector(self, config, *rest, **options):
        tokens = get_class_vector(self, config, *rest, **options)
        token_ids = [int(token) for token in tokens.flatten().tolist()]
        names = []
        for token_id in token_ids:
            try:
                names.append(str(self.tokenizer.decode(token_id)))
            except ValueError:
                names.append(None)
        fields = (
            'gamemode', 'keycount', 'difficulty', 'hold_note_ratio', 'scroll_speed_ratio', 'hitsounded', 'mapper_id', 'descriptors'
        )
        encoded.append({
            'config': {field: getattr(config, field, None) for field in fields},
            'tokenIds': token_ids,
            'tokens': names,
        })
        return tokens

    mapper_processor.Processor.get_class_vector = record_class_vector

sampler = threading.Thread(target=sample_mps, daemon=True)
if 'device=mps' in sys.argv:
    sampler.start()
try:
    runpy.run_path(script, run_name='__main__')
finally:
    stopped.set()
    if sampler.is_alive():
        sampler.join()
    with open(os.environ[MPS_PEAKS_ENV], 'w', encoding='utf-8') as peaks_file:
        json.dump(peaks, peaks_file)
    with open(os.environ[ENCODED_CONDITIONS_ENV], 'w', encoding='utf-8') as encoded_file:
        json.dump({'hooked': mapper_processor is not None, 'classVectors': encoded}, encoded_file, default=str)
""".replace('SAMPLE_INTERVAL_S', str(resource_guard.SAMPLE_INTERVAL_MS / resource_guard.MS_PER_S)).replace(
    'MPS_PEAKS_ENV', repr(resource_guard.MPS_PEAKS_ENV)
).replace('ENCODED_CONDITIONS_ENV', repr(ENCODED_CONDITIONS_ENV))


class StepFailure(Exception):
    pass


class PrecheckRefused(Exception):
    pass


def absolute_path(text):
    return Path(text).absolute()


def executable_path(text):
    return absolute_path(text) if os.sep in text else Path(text)


def main():
    parser = argparse.ArgumentParser(description='Run chart models per song, key count and difficulty.')
    parser.add_argument('--model', required=True, choices=('v32', 'ensomi'))
    parser.add_argument('--analysis', required=True, type=absolute_path)
    parser.add_argument('--audio-dir', required=True, type=absolute_path)
    parser.add_argument('--calibration', required=True, type=absolute_path)
    parser.add_argument('--out', required=True, type=absolute_path)
    parser.add_argument('--mapper-python', type=executable_path)
    parser.add_argument('--mapper-src', type=absolute_path)
    parser.add_argument('--ensomi-python', type=executable_path)
    parser.add_argument('--generator-version', required=True)
    parser.add_argument('--readings', type=absolute_path)
    parser.add_argument('song_keys', nargs='*')
    args = parser.parse_args()
    if args.model == 'v32' and (args.mapper_python is None or args.mapper_src is None):
        parser.error('--model v32 needs --mapper-python and --mapper-src')
    if args.model == 'ensomi' and args.ensomi_python is None:
        parser.error('--model ensomi needs --ensomi-python')

    calibration_bytes = args.calibration.read_bytes()
    calibration = json.loads(calibration_bytes)
    context = {
        'args': args,
        'calibration': calibration,
        'calibrationSha256': hashlib.sha256(calibration_bytes).hexdigest(),
        'models': resolve_models(),
    }
    song_keys = args.song_keys or sorted(path.stem for path in args.analysis.glob('*.json'))
    has_failure = False
    for song_key in song_keys:
        try:
            song = load_song(args, song_key)
            for key_count in KEY_COUNTS:
                if args.model == 'ensomi' and key_count != ENSOMI_KEY_COUNT:
                    continue
                timing_osu_path = args.out / song_key / f'timing-{key_count}k.osu'
                timing_osu_sha256 = write_timing_osu(
                    song['analysis']['tempoMap'], key_count, song['wavPath'].name, timing_osu_path
                )
                for difficulty in DIFFICULTIES:
                    request = {
                        'song': song,
                        'keyCount': key_count,
                        'difficulty': difficulty,
                        'timingOsuPath': timing_osu_path,
                        'timingOsuSha256': timing_osu_sha256,
                    }
                    try:
                        status = run_request(context, request)
                    except Exception as error:
                        request_name = f'{song_key} {key_count}k {difficulty}'
                        print(f'Model chart request failed: {request_name}: {error!r}', file=sys.stderr)
                        status = 'failed'
                    print(f'{song_key} {key_count}k {difficulty}: {status}', file=sys.stderr)
                    has_failure = has_failure or status in ('failed', 'pending')
        except Exception as error:
            print(f'Model charts failed: {song_key}: {error!r}', file=sys.stderr)
            has_failure = True
    return 1 if has_failure else 0


def load_song(args, song_key):
    analysis_path = args.analysis / f'{song_key}.json'
    try:
        analysis_bytes = analysis_path.read_bytes()
        analysis = json.loads(analysis_bytes)
        if analysis.get('analyzerVersion') != 3:
            raise StepFailure(f"{analysis_path} has analyzerVersion {analysis.get('analyzerVersion')}, expected 3")
        wav_path = args.audio_dir / analysis['audio']['fileName']
        wav_sha256 = sha256_file(wav_path)
    except (OSError, ValueError, KeyError) as error:
        raise StepFailure(f'cannot read the analysis or audio of {song_key}: {error!r}') from error
    if wav_sha256 != analysis['audio']['sha256']:
        raise StepFailure(f"{wav_path} has SHA-256 {wav_sha256}, the analysis names {analysis['audio']['sha256']}")
    return {
        'key': song_key,
        'analysis': analysis,
        'analysisSha256': hashlib.sha256(analysis_bytes).hexdigest(),
        'wavPath': wav_path,
        'wavSha256': wav_sha256,
        'outDir': args.out / song_key,
    }


def resolve_models():
    entries = {entry['name']: entry for entry in json.loads(MODELS_PATH.read_text(encoding='utf-8'))['models']}
    if 'HF_HUB_CACHE' in os.environ:
        hub_dir = Path(os.environ['HF_HUB_CACHE'])
    elif 'HF_HOME' in os.environ:
        hub_dir = Path(os.environ['HF_HOME']) / 'hub'
    else:
        hub_dir = Path.home() / '.cache' / 'huggingface' / 'hub'
    resolved = {}
    for model, name in MODEL_ENTRIES.items():
        entry = entries[name]
        weights = entry['weights']
        snapshot = (
            hub_dir
            / f"models--{weights['repository'].replace('/', '--')}"
            / 'snapshots'
            / entry['revision']
        )
        directory = snapshot / weights['directory']
        files = [
            {
                'path': path.relative_to(snapshot).as_posix(),
                'sha256': sha256_file(path),
            }
            for path in sorted(directory.rglob('*'))
            if path.is_file()
        ]
        resolved[model] = {'entry': entry, 'snapshot': snapshot, 'files': files}
    return resolved


def write_timing_osu(tempo_map, key_count, audio_file_name, out_path):
    lines = [
        'osu file format v14',
        '',
        '[General]',
        f'AudioFilename: {audio_file_name}',
        'Mode: 3',
        '',
        '[Metadata]',
        'Title:Unknown Title',
        'Artist:Unknown Artist',
        'Creator:Mapperatorinator',
        'Version:timing',
        '',
        '[Difficulty]',
        f"HPDrainRate:{TIMING_OSU_DEFAULTS['hpDrainRate']}",
        f'CircleSize:{key_count}',
        f"OverallDifficulty:{TIMING_OSU_DEFAULTS['overallDifficulty']}",
        f"ApproachRate:{TIMING_OSU_DEFAULTS['approachRate']}",
        '',
        '[TimingPoints]',
    ]
    for segment in tempo_map['segments']:
        beats_ms = segment['beatsMs']
        if segment['kind'] != 'gridded' or len(beats_ms) < 2:
            continue
        meter = segment['beatsPerBar'] or DEFAULT_METER
        anchors_ms = segment['downbeatsMs'][::TIMING_ANCHOR_BARS] or [beats_ms[0]]
        for anchor_ms, next_ms in zip(anchors_ms, [*anchors_ms[1:], math.inf]):
            span_ms = [beat_ms for beat_ms in beats_ms if anchor_ms <= beat_ms <= next_ms]
            if len(span_ms) < 2:
                span_ms = beats_ms
            beat_length_ms = (span_ms[-1] - span_ms[0]) / (len(span_ms) - 1)
            lines.append(f'{format_number(anchor_ms)},{format_number(beat_length_ms)},{meter},1,0,100,1,0')
    lines += ['', '[HitObjects]', '']
    text = '\n'.join(lines)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if not out_path.is_file() or out_path.read_text(encoding='utf-8') != text:
        out_path.write_text(text, encoding='utf-8')
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def format_number(value):
    return f'{round(float(value), 3):.3f}'.rstrip('0').rstrip('.')


def convert_osu(osu_path, key_count, range_ms):
    section = None
    general = {}
    notes = []
    conversion = {'hitObjects': 0, 'outsideRange': 0, 'holds': 0, 'zeroLengthHolds': 0, 'reversedHolds': 0}
    for raw_line in Path(osu_path).read_text(encoding='utf-8-sig').splitlines():
        line = raw_line.strip()
        if line.startswith('[') and line.endswith(']'):
            section = line[1:-1]
            continue
        if not line or line.startswith('//'):
            continue
        if section in ('General', 'Difficulty') and ':' in line:
            name, value = line.split(':', 1)
            general[name.strip()] = value.strip()
        if section != 'HitObjects':
            continue
        fields = line.split(',')
        conversion['hitObjects'] += 1
        time_ms = int(float(fields[OSU_HIT_OBJECT_FIELDS['time']]))
        if not range_ms['startMs'] <= time_ms <= range_ms['endMs']:
            conversion['outsideRange'] += 1
            continue
        is_hold = int(fields[OSU_HIT_OBJECT_FIELDS['type']]) & HOLD_TYPE != 0
        x = float(fields[OSU_HIT_OBJECT_FIELDS['x']])
        hold_end_ms = int(float(fields[OSU_HIT_OBJECT_FIELDS['objectParams']].split(':')[0])) if is_hold else None
        if hold_end_ms is not None:
            conversion['holds'] += 1
            conversion['zeroLengthHolds'] += hold_end_ms == time_ms
            conversion['reversedHolds'] += hold_end_ms < time_ms
        notes.append(
            {
                'timeMs': time_ms,
                'lane': min(key_count - 1, int(x * key_count // OSU_WIDTH)),
                'endTimeMs': hold_end_ms if hold_end_ms is not None and hold_end_ms > time_ms else None,
            }
        )
    return {
        'mode': int(general.get('Mode', '0')),
        'circleSize': float(general.get('CircleSize', '0')),
        'conversion': conversion,
        'notes': notes,
    }


def ladder(context, key_count):
    args = context['args']
    if args.model == 'ensomi':
        return [{'model': 'ensomi', 'device': None, 'file': 'ensomi'}]
    steps = [
        {'model': 'v32', 'config': 'v32', 'device': 'mps', 'file': 'v32'},
        {'model': 'v32-cpu', 'config': 'v32', 'device': 'cpu', 'file': 'v32-cpu'},
        {'model': 'v32-mini', 'config': 'v32-mini', 'device': 'mps', 'file': 'v32-mini'},
        {'model': 'v32-mini', 'config': 'v32-mini', 'device': 'cpu', 'file': 'v32-mini'},
    ]
    if key_count == ENSOMI_KEY_COUNT:
        steps.append({'model': 'ensomi', 'device': None, 'file': 'v32-ensomi'})
    return steps


def run_request(context, request):
    steps = ladder(context, request['keyCount'])
    planned = [(step, plan_step(context, request, step)) for step in steps]
    first_step, first_plan = planned[0]
    request_cache_key = first_plan['cacheKey']
    cached_by_step = [read_json(chart_path(request, step)) for step, _ in planned]
    for (step, plan), cached in zip(planned, cached_by_step):
        if (
            isinstance(cached, dict)
            and cached.get('status') == 'ok'
            and cached.get('cacheKey') == plan['cacheKey']
            and cached.get('requestCacheKey') == request_cache_key
        ):
            return 'cached'
    for step, _ in planned:
        chart_path(request, step).unlink(missing_ok=True)
    fallback = []
    last = None
    for step, plan in planned:
        try:
            outcome = run_step(context, request, step, plan)
        except PrecheckRefused as error:
            print(f"Pre-check failed, left pending: {request['song']['key']}: {error}", file=sys.stderr)
            return 'pending'
        except StepFailure as error:
            fallback.append({'model': step['model'], 'device': step['device'], 'reason': str(error)})
            last = (step, plan)
            continue
        if step['device'] is not None and outcome['device'] != step['device']:
            fallback.append(
                {
                    'model': step['model'],
                    'device': step['device'],
                    'reason': f"ran on {outcome['device']} instead of {step['device']}",
                }
            )
        write_chart(
            context,
            request,
            step,
            plan,
            {**outcome, 'status': 'ok', 'reason': None, 'fallback': fallback, 'requestCacheKey': request_cache_key},
        )
        return 'ok'
    write_chart(
        context,
        request,
        first_step,
        first_plan,
        {
            'status': 'failed',
            'reason': f'every step failed, last {last[0]["model"]}' if last else 'no step ran',
            'fallback': fallback,
            'device': None,
            'precision': None,
            'modelConditions': None,
            'resources': None,
            'conversion': None,
            'notes': [],
            'requestCacheKey': request_cache_key,
        },
    )
    return 'failed'


def plan_step(context, request, step):
    song = request['song']
    model = context['models']['v32' if step['model'] == 'v32-cpu' else step['model']]
    difficulty = request['difficulty']
    star_target = context['calibration']['starTargets'][difficulty]
    hold_ratio_target = context['calibration']['holdRatioTargets'][difficulty]
    range_ms = song['analysis']['rangeMs']
    if step['model'] == 'ensomi':
        star_requested = min(max(star_target, ENSOMI_STAR_RANGE[0]), ENSOMI_STAR_RANGE[1])
        settings = {'model': 'ensomi', 'star': star_requested, 'seed': SEED}
        timing_osu_sha256 = None
        overrides = []
    else:
        star_requested = star_target
        overrides = [
            'gamemode=3',
            f"keycount={request['keyCount']}",
            f'difficulty={star_target}',
            f'hold_note_ratio={hold_ratio_target}',
            f'seed={SEED}',
            f"device={step['device']}",
            'precision=fp32',
            'in_context=[TIMING]',
            'output_type=[MAP]',
            'max_batch_size=1',
            'num_beams=1',
            'super_timing=false',
            'generate_positions=false',
            'use_server=false',
            'parallel=false',
            f"start_time={range_ms['startMs']}",
            f"end_time={range_ms['endMs']}",
        ]
        settings = {'model': step['model'], 'config': step['config'], 'overrides': overrides}
        timing_osu_sha256 = request['timingOsuSha256']
    settings_sha256 = sha256_json(settings)
    return {
        'model': model,
        'overrides': overrides,
        'starTarget': star_target,
        'starRequested': star_requested,
        'holdRatioTarget': hold_ratio_target,
        'settingsSha256': settings_sha256,
        'timingOsuSha256': timing_osu_sha256,
        'cacheKey': {
            'modelChartVersion': MODEL_CHART_VERSION,
            'wavSha256': song['wavSha256'],
            'analysisSha256': song['analysisSha256'],
            'calibrationSha256': context['calibrationSha256'],
            'keyCount': request['keyCount'],
            'difficulty': difficulty,
            'seed': SEED,
            'revision': model['entry']['revision'],
            'files': model['files'],
            'timingOsuSha256': timing_osu_sha256,
            'settingsSha256': settings_sha256,
        },
    }


def run_step(context, request, step, plan):
    args = context['args']
    song = request['song']
    model = plan['model']
    if not model['files']:
        raise StepFailure(f"model files not found under {model['snapshot']}")
    runs_dir = song['outDir'] / 'runs'
    runs_dir.mkdir(parents=True, exist_ok=True)
    run_dir = Path(
        tempfile.mkdtemp(prefix=f"{step['model']}-{request['keyCount']}k-{request['difficulty']}-", dir=runs_dir)
    )
    readings = resource_guard.open_readings(args.readings)
    env = {**os.environ, 'HF_HUB_OFFLINE': '1'}
    if step['model'] == 'ensomi':
        if args.ensomi_python is None:
            raise StepFailure('no --ensomi-python given')
        osz_path = run_dir / 'chart.osz'
        command = [
            str(args.ensomi_python),
            '-m',
            'ensomi_model.system.make',
            '--model-dir',
            str(model['snapshot']),
            '--audio',
            str(song['wavPath']),
            '--star',
            str(plan['starRequested']),
            '--seed',
            str(SEED),
            '--out',
            str(osz_path),
        ]
        result = guard_step(command, env, readings, None)
        try:
            osu_path = extract_osz(osz_path, run_dir)
        except zipfile.BadZipFile as error:
            raise StepFailure(f'unreadable .osz output: {error}') from error
        checked = {'device': None, 'precision': None}
        model_conditions = {
            'status': 'unverified',
            'reason': 'the Ensomi command reports no resolved conditions',
        }
    else:
        overrides = [
            f"audio_path={song['wavPath']}",
            f"beatmap_path={request['timingOsuPath']}",
            f'output_path={run_dir}',
            f"model_path='{model['snapshot'] / MANIA_SUBFOLDER}'",
            *plan['overrides'],
        ]
        checked = check_args(args, step['config'], overrides, env, readings)
        command = [
            str(args.mapper_python),
            '-c',
            MPS_PEAKS_WRAPPER_SOURCE,
            str(args.mapper_src / 'inference.py'),
            f"--config-name={step['config']}",
            *overrides,
        ]
        encoded_path = run_dir / 'encoded-conditions.json'
        result = guard_step(command, {**env, ENCODED_CONDITIONS_ENV: str(encoded_path)}, readings, args.mapper_src)
        if SEPARATE_TIMING_LOG in result['log']:
            raise StepFailure(f"the run loaded a separate timing model ('{SEPARATE_TIMING_LOG}')")
        encoded = read_json(encoded_path)
        class_vectors = encoded.get('classVectors') if isinstance(encoded, dict) else None
        model_conditions = {
            'status': 'encoded' if class_vectors else 'unverified',
            'reason': None if class_vectors else 'the inference run recorded no condition tokens',
            'checkedArgs': checked['conditions'],
            'conditionTokensEnabled': checked['conditionTokensEnabled'],
            'classVectors': class_vectors or None,
        }
        osu_paths = sorted(run_dir.rglob('*.osu'))
        if not osu_paths:
            raise StepFailure(f'no .osu output in {run_dir}')
        osu_path = osu_paths[0]
    try:
        converted = convert_osu(osu_path, request['keyCount'], song['analysis']['rangeMs'])
    except (ValueError, IndexError, OverflowError, OSError) as error:
        raise StepFailure(f'unreadable .osu output: {error!r}') from error
    if converted['mode'] != 3:
        raise StepFailure(f"output Mode {converted['mode']}, expected 3")
    if converted['circleSize'] != request['keyCount']:
        raise StepFailure(f"output CircleSize {converted['circleSize']:g}, expected {request['keyCount']}")
    if converted['conversion']['hitObjects'] == 0:
        raise StepFailure('output has no hit objects')
    if not converted['notes']:
        raise StepFailure('output has no hit objects inside the analysis range')
    return {
        'device': checked['device'],
        'precision': checked['precision'],
        'modelConditions': model_conditions,
        'resources': {
            'elapsedMs': result['elapsedMs'],
            'peakRssMb': result['peakRssMb'],
            'mpsAllocatedPeakBytes': result['mpsAllocatedPeakBytes'],
            'mpsDriverPeakBytes': result['mpsDriverPeakBytes'],
            'swapGrowthMb': result['swapGrowthMb'],
            'stopReason': result['stopReason'],
        },
        'conversion': converted['conversion'],
        'notes': converted['notes'],
    }


def check_args(args, config_name, overrides, env, readings):
    command = [
        str(args.mapper_python),
        '-c',
        CHECK_ARGS_SOURCE,
        str(args.mapper_src),
        config_name,
        json.dumps(overrides),
    ]
    log = guard_step(command, env, readings, None)['log']
    lines = [line for line in log.splitlines() if line.startswith(CHECK_ARGS_MARKER)]
    if not lines:
        raise StepFailure(f'argument check printed no result: {log.strip()[-500:]}')
    checked = json.loads(lines[-1].removeprefix(CHECK_ARGS_MARKER))
    if checked['separateTimingModel']:
        raise StepFailure('the arguments would load a separate timing model')
    return checked


def guard_step(command, env, readings, cwd):
    result = resource_guard.run_guarded(command, env, readings, cwd=cwd)
    if result['status'] == 'refused':
        raise PrecheckRefused('; '.join(result['precheck']['failures']))
    if result['status'] == 'stopped':
        raise StepFailure(f"stopped: {result['stopReason']}")
    if result['status'] != 'ok':
        exit_text = f"signal {result['signal']}" if result['signal'] is not None else f"exit {result['exitCode']}"
        raise StepFailure(f"failed with {exit_text}: {result['log'].strip()[-500:]}")
    return result


def extract_osz(osz_path, run_dir):
    if not osz_path.is_file():
        raise StepFailure(f'no .osz output at {osz_path}')
    with zipfile.ZipFile(osz_path) as archive:
        names = sorted(name for name in archive.namelist() if name.endswith('.osu'))
        if not names:
            raise StepFailure(f'no .osu inside {osz_path}')
        osu_path = run_dir / 'chart.osu'
        osu_path.write_bytes(archive.read(names[0]))
    return osu_path


def chart_path(request, step):
    return request['song']['outDir'] / f"{step['file']}-{request['keyCount']}k-{request['difficulty']}.json"


def write_chart(context, request, step, plan, outcome):
    song = request['song']
    model = plan['model']
    value = {
        'modelChartVersion': MODEL_CHART_VERSION,
        'generatorVersion': context['args'].generator_version,
        'cacheKey': plan['cacheKey'],
        'requestCacheKey': outcome['requestCacheKey'],
        'songKey': song['key'],
        'model': step['model'],
        'revision': model['entry']['revision'],
        'license': model['entry']['license'],
        'files': model['files'],
        'keyCount': request['keyCount'],
        'difficulty': request['difficulty'],
        'starTarget': plan['starTarget'],
        'starRequested': plan['starRequested'],
        'holdRatioTarget': plan['holdRatioTarget'],
        'seed': SEED,
        'settingsSha256': plan['settingsSha256'],
        'timingOsuSha256': plan['timingOsuSha256'],
        'wavSha256': song['wavSha256'],
        'analysisSha256': song['analysisSha256'],
        'calibrationSha256': context['calibrationSha256'],
        'audioToVideoOffsetMs': song['analysis']['audioToVideoOffsetMs'],
        'device': outcome['device'],
        'precision': outcome['precision'],
        'modelConditions': outcome['modelConditions'],
        'status': outcome['status'],
        'reason': outcome['reason'],
        'fallback': outcome['fallback'] or None,
        'resources': outcome['resources'],
        'conversion': outcome['conversion'],
        'notes': outcome['notes'],
    }
    path = chart_path(request, step)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f'{path.name}.tmp')
    tmp_path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(tmp_path, path)


def read_json(path):
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        return None


if __name__ == '__main__':
    sys.exit(main())
