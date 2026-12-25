#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "$0")" && pwd)"
exec "${DAZBEAT_SETUP_PYTHON:-python3}" -B "$script_dir/setup_models.py" "$@"
