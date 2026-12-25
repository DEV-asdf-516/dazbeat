import argparse
import fcntl
import json
import os
import subprocess
import sys
import tempfile
from fnmatch import fnmatchcase
from pathlib import Path

import resource_guard

MODELS_PATH = Path(__file__).resolve().parent / 'models.json'
FAMILIES = {
    'mapper': ('mapperatorinator_v32', 'mapperatorinator_v32_mini'),
    'ensomi': ('ensomi_r2',),
}
PYTHON_VERSION = '3.10'
MAPPER_TORCH = 'torch==2.10.0'
RECEIPT_VERSION = 1

ENVIRONMENT_PROBE = """
import hashlib
import importlib.metadata
import importlib.util
import json
import sys

modules = ['huggingface_hub', *(
    ['torch', 'hydra', 'omegaconf'] if sys.argv[1] == 'mapper' else ['ensomi_model']
)]
if any(importlib.util.find_spec(name) is None for name in modules):
    sys.exit('Required model module missing')
packages = {}
for dist in importlib.metadata.distributions():
    files = []
    for file in dist.files or ():
        if file.suffix == '.pyc':
            continue
        path = dist.locate_file(file)
        files.append((str(file), path.stat().st_size if path.is_file() else None))
    packages[dist.metadata['Name']] = {
        'version': dist.version,
        'source': dist.read_text('direct_url.json'),
        'files': hashlib.sha256(json.dumps(sorted(files)).encode()).hexdigest(),
    }
print(json.dumps({'python': list(sys.version_info[:2]), 'packages': packages}, sort_keys=True))
"""


def read_entries(family):
    entries = {entry['name']: entry for entry in json.loads(MODELS_PATH.read_text(encoding='utf-8'))['models']}
    return [entries[name] for name in FAMILIES[family]]


def hub_directory():
    if 'HF_HUB_CACHE' in os.environ:
        return Path(os.environ['HF_HUB_CACHE']).absolute()
    if 'HF_HOME' in os.environ:
        return (Path(os.environ['HF_HOME']) / 'hub').absolute()
    return Path.home() / '.cache' / 'huggingface' / 'hub'


def python_path(root, family):
    return root / f'venv-{family}' / 'bin' / 'python'


def mapper_source(root):
    return root / 'src' / 'Mapperatorinator'


def git_output(source, *args):
    return subprocess.check_output(['git', '-C', str(source), *args], text=True).strip()


def environment_fingerprint(root, family, entries):
    python = python_path(root, family)
    if not python.is_file() or not os.access(python, os.X_OK):
        raise RuntimeError(f'No executable Python: {python}')
    result = json.loads(subprocess.check_output([str(python), '-B', '-c', ENVIRONMENT_PROBE, family], text=True))
    if result['python'] != [int(part) for part in PYTHON_VERSION.split('.')]:
        raise RuntimeError(f'{python} must use Python {PYTHON_VERSION}')
    packages = {name.lower().replace('_', '-'): info for name, info in result['packages'].items()}
    if family == 'mapper':
        if packages['torch']['version'].split('+', 1)[0] != MAPPER_TORCH.split('==')[1]:
            raise RuntimeError('Wrong Mapperatorinator torch version')
        source = mapper_source(root)
        revision = entries[0]['codeRevision']
        if git_output(source, 'rev-parse', 'HEAD') != revision or git_output(source, 'status', '--porcelain', '--untracked-files=no'):
            raise RuntimeError('Mapperatorinator source is not the clean pinned revision')
    else:
        direct = json.loads(packages['ensomi-model']['source'] or '{}')
        if direct.get('vcs_info', {}).get('commit_id') != entries[0]['codeRevision']:
            raise RuntimeError('Wrong Ensomi code revision')
    return result


def receipt_spec(family, entries):
    return {'version': RECEIPT_VERSION, 'family': family, 'models': entries, 'hub': str(hub_directory())}


def weights_are_present(files):
    return bool(files) and all(Path(name).is_file() and Path(name).stat().st_size == size for name, size in files.items())


def backbones_are_pinned(entries):
    for entry in entries:
        for backbone in entry['weights'].get('backboneConfigs', []):
            ref = hub_directory() / f"models--{backbone['repository'].replace('/', '--')}" / 'refs' / 'main'
            if ref.read_text(encoding='utf-8').strip() != backbone['revision']:
                return False
    return True


def reusable_environment(root, family, entries, saved):
    try:
        return (
            saved['spec'] == receipt_spec(family, entries)
            and saved['environment'] == environment_fingerprint(root, family, entries)
        )
    except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.CalledProcessError):
        return False


def read_receipt(receipt):
    try:
        saved = json.loads(receipt.read_text(encoding='utf-8'))
        return saved if isinstance(saved, dict) else {}
    except (OSError, ValueError):
        return {}


def complete_weights(entries, saved):
    try:
        return weights_are_present(saved['weights']) and backbones_are_pinned(entries)
    except (OSError, ValueError, TypeError, KeyError, AttributeError):
        return False


def run_install(command):
    env = {
        **os.environ,
        'UV_CONCURRENT_BUILDS': '1',
        'UV_CONCURRENT_INSTALLS': '1',
        'UV_CONCURRENT_DOWNLOADS': '2',
    }
    checked = resource_guard.run_guarded([str(part) for part in command], env, resource_guard.open_readings(None))
    if checked['log']:
        print(checked['log'], file=sys.stderr, end='')
    if checked['status'] != 'ok':
        reason = '; '.join(checked['precheck']['failures']) or checked['stopReason'] or checked['status']
        raise RuntimeError(f'{command[0]} failed: {reason} (exit {checked["exitCode"]})')


def install_environment(root, family, entries):
    python = python_path(root, family)
    venv = python.parent.parent
    if venv.resolve() != venv or venv.is_symlink():
        raise RuntimeError(f'Refusing to modify linked model environment: {venv}')
    if family == 'mapper':
        source = mapper_source(root)
        if source.resolve() != source or source.is_symlink():
            raise RuntimeError(f'Refusing to modify linked model source: {source}')
        entry = entries[0]
        source.parent.mkdir(parents=True, exist_ok=True)
        if not source.exists():
            with tempfile.TemporaryDirectory(dir=source.parent) as temporary:
                checkout = Path(temporary) / 'checkout'
                run_install(['git', 'clone', entry['codeRepository'], checkout])
                checkout.rename(source)
        if git_output(source, 'remote', 'get-url', 'origin') != entry['codeRepository']:
            raise RuntimeError(f'Unexpected Mapperatorinator repository: {source}')
        if git_output(source, 'status', '--porcelain', '--untracked-files=no'):
            raise RuntimeError(f'Refusing to overwrite changed Mapperatorinator source: {source}')
        if git_output(source, 'rev-parse', 'HEAD') != entry['codeRevision']:
            run_install(['git', '-C', source, 'fetch', 'origin', entry['codeRevision']])
            run_install(['git', '-C', source, 'checkout', '--detach', entry['codeRevision']])
        requirements = [MAPPER_TORCH, '-r', source / 'requirements.txt']
    else:
        entry = entries[0]
        requirements = [f"ensomi-model[mps] @ git+{entry['codeRepository']}@{entry['codeRevision']}", 'huggingface-hub']
    if not python.is_file() or not os.access(python, os.X_OK):
        run_install(['uv', 'venv', '--python', PYTHON_VERSION, '--allow-existing', venv])
    version = subprocess.check_output([str(python), '-B', '-c', "import sys; print('.'.join(map(str, sys.version_info[:2])))"], text=True).strip()
    if version != PYTHON_VERSION:
        raise RuntimeError(f'Refusing to modify {python}: expected Python {PYTHON_VERSION}, found {version}')
    run_install(['uv', 'pip', 'install', '--python', python, *requirements])
    run_install(['uv', 'pip', 'check', '--python', python])


def download_weights(entries):
    from huggingface_hub import HfApi, hf_hub_download, snapshot_download

    hub = hub_directory()
    files = {}
    backbones = set()
    for entry in entries:
        weights = entry['weights']
        info = HfApi().model_info(weights['repository'], revision=entry['revision'], files_metadata=True)
        if info.sha != entry['revision']:
            raise RuntimeError(f"Unexpected model revision for {entry['name']}: {info.sha}")
        expected = {
            item.rfilename: item.size
            for item in info.siblings
            if any(fnmatchcase(item.rfilename, pattern) for pattern in weights['download'])
        }
        if not expected or any(size is None for size in expected.values()):
            raise RuntimeError(f"Incomplete pinned file listing for {entry['name']}")
        snapshot = Path(snapshot_download(
            repo_id=weights['repository'], revision=entry['revision'],
            allow_patterns=weights['download'], cache_dir=str(hub), max_workers=2,
        ))
        checkpoint_prefix = weights['directory'].rstrip('/')
        if not any(not checkpoint_prefix or name.startswith(checkpoint_prefix + '/') for name in expected):
            raise RuntimeError(f"No model files required under {snapshot / checkpoint_prefix}")
        downloaded = {str(snapshot / name): size for name, size in expected.items()}
        if not weights_are_present(downloaded):
            raise RuntimeError(f"Incomplete pinned snapshot for {entry['name']}: {snapshot}")
        files.update(downloaded)
        for backbone in weights.get('backboneConfigs', []):
            key = (backbone['repository'], backbone['revision'], backbone['file'])
            if key in backbones:
                continue
            backbones.add(key)
            repository, revision, filename = key
            pinned = Path(hf_hub_download(
                repo_id=repository, revision=revision, filename=filename, cache_dir=str(hub),
            ))
            ref = hub / f"models--{repository.replace('/', '--')}" / 'refs' / 'main'
            # Upstream requests the backbone by its bare repository name in offline inference.
            # Do not rewrite the shared cache's main ref to pretend a different revision is current.
            if not ref.is_file() or ref.read_text(encoding='utf-8').strip() != revision:
                hf_hub_download(repo_id=repository, revision='main', filename=filename, cache_dir=str(hub))
            if not ref.is_file() or ref.read_text(encoding='utf-8').strip() != revision:
                raise RuntimeError(f'{repository} main is not the pinned revision {revision}')
            json.loads(pinned.read_text(encoding='utf-8'))
            files[str(pinned)] = pinned.stat().st_size
            files[str(ref)] = ref.stat().st_size
    return files


def prepare(root, family):
    entries = read_entries(family)
    root.mkdir(parents=True, exist_ok=True)
    receipt = root / f'{family}-ready.json'
    with (root / f'{family}.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        saved = read_receipt(receipt)
        environment_ready = reusable_environment(root, family, entries, saved)
        if environment_ready and complete_weights(entries, saved):
            print(f'{family}: reusing complete pinned model installation', file=sys.stderr)
            return
        print(f'{family}: preparing pinned models in {root}', file=sys.stderr)
        if not environment_ready:
            install_environment(root, family, entries)
        with tempfile.TemporaryDirectory(dir=root) as temporary:
            weights_path = Path(temporary) / 'weights.json'
            python = python_path(root, family)
            run_install([python, '-B', Path(__file__), root, family, '--download-manifest', weights_path])
            weights = json.loads(weights_path.read_text(encoding='utf-8'))
            if not weights_are_present(weights):
                raise RuntimeError(f'{family}: downloaded files are incomplete')
            saved = {
                'spec': receipt_spec(family, entries),
                'environment': environment_fingerprint(root, family, entries),
                'weights': weights,
            }
            pending = Path(temporary) / 'ready.json'
            pending.write_text(json.dumps(saved, sort_keys=True), encoding='utf-8')
            pending.replace(receipt)
        print(f'{family}: pinned model installation ready', file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description='Prepare or reuse the pinned chart model environments.')
    parser.add_argument('root', nargs='?', type=Path, default=Path.home() / '.cache' / 'dazbeat-chartgen')
    parser.add_argument('family', nargs='?', choices=('all', *FAMILIES), default='all')
    parser.add_argument('--download-manifest', type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.download_manifest is not None:
        args.download_manifest.write_text(json.dumps(download_weights(read_entries(args.family))), encoding='utf-8')
        return 0
    failed = False
    for family in FAMILIES if args.family == 'all' else (args.family,):
        try:
            prepare(args.root.expanduser().resolve(), family)
        except (OSError, ValueError, KeyError, TypeError, RuntimeError, subprocess.CalledProcessError) as error:
            print(f'{family}: model preparation failed: {error}', file=sys.stderr)
            failed = True
    return int(failed)


if __name__ == '__main__':
    sys.exit(main())
