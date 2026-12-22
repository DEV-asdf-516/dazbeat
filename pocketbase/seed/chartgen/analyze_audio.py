import argparse
import importlib.util
import json
import math
import os
import sys
from pathlib import Path

import numpy as np
import torch

import audio_events
import audio_sources
import tempo_map
from hashing import sha256_file, sha256_json

ANALYZER_VERSION = 3
TORCH_THREADS = 4
STAGES = ('sources', 'fuse', 'all')
MODELS_PATH = Path(__file__).resolve().parent / 'models.json'
SOURCE_MODELS = ('beat_this', 'demucs', 'basic_pitch', 'adtof', 'ddc_onset')
WEIGHT_ROOTS = {
    'torchHub': lambda weights: Path(torch.hub.get_dir()),
    'home': lambda weights: Path.home(),
    'package': lambda weights: package_dir(weights['package']),
}
SOURCES_FILE = 'sources.json'
ARRAYS_FILE = 'arrays.npz'


class SourceCacheError(Exception):
    pass


def main():
    parser = argparse.ArgumentParser(description='Analyze song audio into analysis v3 JSON.')
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--audio-dir', required=True, type=Path)
    parser.add_argument('--calibration', required=True, type=Path)
    parser.add_argument('--stage', choices=STAGES, default='all')
    parser.add_argument('--sources', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--audio-offset-ms', type=int, default=0)
    parser.add_argument('--generator-version', required=True)
    parser.add_argument('--force', action='store_true')
    parser.add_argument('song_keys', nargs='*')
    args = parser.parse_args()

    with args.manifest.open(encoding='utf-8') as file:
        songs = json.load(file)['songs']
    known_keys = {song['key'] for song in songs}
    unknown_keys = [key for key in args.song_keys if key not in known_keys]
    if unknown_keys:
        print(f'No songs with these keys in manifest: {", ".join(unknown_keys)}', file=sys.stderr)
        return 2
    timing = read_timing_calibration(args.calibration)
    if timing is None:
        print(
            'Calibration has no finite, non-negative tempoCorrectionMargin or no finite detectorBiasMs: '
            f'{args.calibration}',
            file=sys.stderr,
        )
        return 2

    torch.set_num_threads(TORCH_THREADS)
    models = resolve_models()
    if args.stage != 'fuse' and any(file['sha256'] is None for model in models for file in model['files']):
        audio_sources.load_models()
        models = resolve_models()
    settings_sha256 = sha256_json(audio_sources.SETTINGS)
    fuse_settings_sha256 = sha256_json({'tempoMap': tempo_map.SETTINGS, 'events': audio_events.SETTINGS})
    calibration_sha256 = sha256_json(timing)
    model_manifest_sha256 = sha256_json(models)

    args.sources.mkdir(parents=True, exist_ok=True)
    args.out.mkdir(parents=True, exist_ok=True)
    has_failure = False
    for song in songs:
        if args.song_keys and song['key'] not in args.song_keys:
            continue
        audio_path = args.audio_dir / f"{song['youtubeVideoId']}.wav"
        if not audio_path.is_file():
            print(f"Audio not found, skipped: {song['key']}: {audio_path}", file=sys.stderr)
            has_failure = True
            continue
        range_ms = {
            'startMs': song['gameStartMs'] - args.audio_offset_ms,
            'endMs': song['gameEndMs'] - args.audio_offset_ms,
        }
        source_key = {
            'analyzerVersion': ANALYZER_VERSION,
            'wavSha256': sha256_file(audio_path),
            'audioToVideoOffsetMs': args.audio_offset_ms,
            'rangeMs': range_ms,
            'modelManifestSha256': model_manifest_sha256,
            'settingsSha256': settings_sha256,
        }
        analysis_key = {
            **source_key,
            'fuseSettingsSha256': fuse_settings_sha256,
            'calibrationSha256': calibration_sha256,
        }
        source_dir = args.sources / song['key']
        out_path = args.out / f"{song['key']}.json"
        if args.stage == 'all' and not args.force and read_cache_key(out_path) == analysis_key:
            print(f"Already analyzed, skipped: {song['key']}", file=sys.stderr)
            continue

        if args.stage != 'fuse':
            if not args.force and read_cache_key(source_dir / SOURCES_FILE) == source_key:
                print(f"Sources cached, skipped: {song['key']}", file=sys.stderr)
            else:
                print(f"Analyzing sources: {song['key']}", file=sys.stderr)
                (source_dir / SOURCES_FILE).unlink(missing_ok=True)
                cache = audio_sources.write_source_cache(audio_path, range_ms, source_dir)
                cache['audio'] = {
                    'fileName': cache['audio']['fileName'],
                    'sha256': source_key['wavSha256'],
                    'durationMs': cache['audio']['durationMs'],
                    'sampleRate': cache['audio']['sampleRate'],
                }
                write_json(
                    source_dir / SOURCES_FILE,
                    {'generatorVersion': args.generator_version, 'cacheKey': source_key, **cache},
                )
        if args.stage == 'sources':
            continue

        if args.stage == 'fuse' and not args.force and read_cache_key(out_path) == analysis_key:
            print(f"Already analyzed, skipped: {song['key']}", file=sys.stderr)
            continue
        try:
            sources = audio_events.correct_onsets(
                read_source_cache(source_dir, source_key), timing['detectorBiasMs']
            )
        except SourceCacheError as error:
            print(f"Source cache unusable, failed: {song['key']}: {error}", file=sys.stderr)
            has_failure = True
            continue
        print(f"Fusing: {song['key']}", file=sys.stderr)
        song_tempo_map = tempo_map.build_tempo_map(sources, timing['tempoCorrectionMargin'])
        fused = audio_events.fuse_events(
            sources,
            song_tempo_map,
            timing['detectorBiasMs'][audio_events.MIX_SOURCE],
            timing['detectorBiasMs'][audio_events.DDC_SOURCE],
        )
        write_json(
            out_path,
            {
                'analyzerVersion': ANALYZER_VERSION,
                'generatorVersion': args.generator_version,
                'cacheKey': analysis_key,
                'songKey': song['key'],
                'audio': {
                    'fileName': sources['audio']['fileName'],
                    'sha256': sources['audio']['sha256'],
                    'durationMs': sources['audio']['durationMs'],
                },
                'audioToVideoOffsetMs': args.audio_offset_ms,
                'rangeMs': range_ms,
                'models': [
                    {
                        'name': model['name'],
                        'version': model['version'],
                        'revision': model['revision'],
                        'files': model['files'],
                        'license': model['license'],
                        'attribution': model['attribution'],
                        'status': sources['status'][model['name']]['status'],
                        'reason': sources['status'][model['name']]['reason'],
                    }
                    for model in models
                ],
                'timing': fused['timing'],
                'tempoMap': song_tempo_map,
                'mixAttacks': fused['mixAttacks'],
                'events': fused['events'],
            },
        )
    return 1 if has_failure else 0


def read_timing_calibration(path):
    try:
        calibration = json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        return None
    if not isinstance(calibration, dict):
        return None
    margin = calibration.get('tempoCorrectionMargin')
    bias_ms = calibration.get('detectorBiasMs')
    if not is_finite_number(margin) or margin < 0 or not isinstance(bias_ms, dict):
        return None
    if not all(is_finite_number(bias_ms.get(detector)) for detector in audio_events.DETECTOR_ARRAYS):
        return None
    return {
        'tempoCorrectionMargin': float(margin),
        'detectorBiasMs': {detector: float(bias_ms[detector]) for detector in audio_events.DETECTOR_ARRAYS},
    }


def is_finite_number(value):
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def resolve_models():
    entries = json.loads(MODELS_PATH.read_text(encoding='utf-8'))['models']
    resolved = []
    for entry in entries:
        if entry['name'] not in SOURCE_MODELS:
            continue
        root = WEIGHT_ROOTS[entry['weights']['root']](entry['weights'])
        files = []
        for relative in entry['weights']['files']:
            path = root / relative
            files.append(
                {
                    'path': relative,
                    'sha256': sha256_file(path) if path.is_file() else None,
                }
            )
        resolved.append(
            {
                'name': entry['name'],
                'version': entry['version'],
                'revision': entry['revision'],
                'files': files,
                'license': entry['license'],
                'attribution': entry['attribution'],
            }
        )
    return resolved


def package_dir(package):
    spec = importlib.util.find_spec(package)
    if spec is None:
        return Path(package)
    return Path(spec.origin).parent


def read_cache_key(path):
    try:
        cached = json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, ValueError):
        return None
    return cached.get('cacheKey') if isinstance(cached, dict) else None


def read_source_cache(source_dir, source_key):
    try:
        sources = json.loads((source_dir / SOURCES_FILE).read_text(encoding='utf-8'))
    except FileNotFoundError as error:
        raise SourceCacheError(f'missing {SOURCES_FILE} in {source_dir}') from error
    except ValueError as error:
        raise SourceCacheError(f'unreadable {SOURCES_FILE} in {source_dir}') from error
    if sources.get('cacheKey') != source_key:
        raise SourceCacheError(f'{SOURCES_FILE} in {source_dir} was built for different inputs')
    try:
        with np.load(source_dir / ARRAYS_FILE) as arrays:
            sources['arrays'] = {name: arrays[name] for name in arrays.files}
    except (FileNotFoundError, ValueError, OSError) as error:
        raise SourceCacheError(f'missing or unreadable {ARRAYS_FILE} in {source_dir}') from error
    return sources


def write_json(path, value):
    tmp_path = path.with_name(f'{path.name}.tmp')
    tmp_path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    os.replace(tmp_path, path)


if __name__ == '__main__':
    sys.exit(main())
