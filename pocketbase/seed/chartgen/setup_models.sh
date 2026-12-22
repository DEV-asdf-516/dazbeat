#!/usr/bin/env bash
set -euo pipefail

usage='Usage: bash pocketbase/seed/chartgen/setup_models.sh [root, default ~/.cache/dazbeat-chartgen]'
if [ "$#" -gt 1 ]; then
  echo "$usage" >&2
  exit 2
fi
root="${1:-$HOME/.cache/dazbeat-chartgen}"
script_dir="$(cd "$(dirname "$0")" && pwd)"
mapper_repository='https://github.com/OliBomby/Mapperatorinator.git'
mapper_commit='d31a634710945d74eb8efb72d54c0ea85a6d60c2'
mapper_src="$root/src/Mapperatorinator"
mapper_venv="$root/venv-mapper"
mapper_python_version='3.10'
mapper_torch='torch==2.10.0'
ensomi_repository='https://github.com/ensomi-labs/ensomi-model.git'
ensomi_commit='3afc2d0be2fd0ab98617125e986b29d2865c9b45'
ensomi_venv="$root/venv-ensomi"
ensomi_python_version='3.10'

mkdir -p "$root/src"

if [ ! -d "$mapper_src/.git" ]; then
  git clone "$mapper_repository" "$mapper_src"
fi
if [ "$(git -C "$mapper_src" rev-parse HEAD)" != "$mapper_commit" ]; then
  git -C "$mapper_src" fetch origin "$mapper_commit"
  git -C "$mapper_src" checkout --detach "$mapper_commit"
fi

if [ ! -x "$mapper_venv/bin/python" ]; then
  uv venv --python "$mapper_python_version" "$mapper_venv"
  uv pip install --python "$mapper_venv/bin/python" "$mapper_torch" -r "$mapper_src/requirements.txt"
fi

if [ ! -x "$ensomi_venv/bin/python" ]; then
  uv venv --python "$ensomi_python_version" "$ensomi_venv"
  uv pip install --python "$ensomi_venv/bin/python" "ensomi-model[mps] @ git+$ensomi_repository@$ensomi_commit"
fi

"$mapper_venv/bin/python" - "$script_dir/models.json" <<'PY'
import json
import sys

from huggingface_hub import hf_hub_download, snapshot_download

for entry in json.load(open(sys.argv[1], encoding='utf-8'))['models']:
    weights = entry['weights']
    if weights['root'] != 'huggingFace':
        continue
    path = snapshot_download(
        repo_id=weights['repository'],
        revision=entry['revision'],
        allow_patterns=weights['download'],
    )
    print(f"{entry['name']}: {path}", file=sys.stderr)
    for backbone in weights.get('backboneConfigs', []):
        config_path = hf_hub_download(repo_id=backbone['repository'], filename=backbone['file'])
        if f"/snapshots/{backbone['revision']}/" not in config_path:
            sys.exit(f"{backbone['repository']} main is not the pinned revision {backbone['revision']}: {config_path}")
        print(f"{entry['name']} backbone: {config_path}", file=sys.stderr)
PY
