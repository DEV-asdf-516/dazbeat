#!/usr/bin/env bash
set -euo pipefail

usage='Usage: npm run chartgen -- --audio-dir <WAV dir> --work <analysis cache dir> --out <new dir> [--data <seed data dir>] [--calibration <file>] [--analysis <finished analysis dir>] [--python-analysis <python>] [songKey...]'
chartgen_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_root="$(cd "$chartgen_dir/../../.." && pwd -P)"
ts_loader="$repo_root/pocketbase/seed/resolveTsImports.mjs"
data="$repo_root/pocketbase/seed/data"
python_analysis="$repo_root/.venv-chartgen/bin/python"
audio_dir=''
work=''
out=''
calibration=''
analysis=''
song_keys=()

fail_usage() {
  echo "$usage" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --audio-dir | --work | --out | --data | --calibration | --analysis | --python-analysis)
      [ "$#" -ge 2 ] || fail_usage
      case "$1" in
        --audio-dir) audio_dir="$2" ;;
        --work) work="$2" ;;
        --out) out="$2" ;;
        --data) data="$2" ;;
        --calibration) calibration="$2" ;;
        --analysis) analysis="$2" ;;
        --python-analysis) python_analysis="$2" ;;
      esac
      shift 2
      ;;
    --*) fail_usage ;;
    *) song_keys+=("$1"); shift ;;
  esac
done
[ -n "$audio_dir" ] && [ -n "$work" ] && [ -n "$out" ] || fail_usage
[ -n "$calibration" ] || calibration="$work/calibration.json"

if [ "${#song_keys[@]}" -eq 0 ]; then
  keys="$(node -e "for (const song of JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).songs) console.log(song.key);" "$data/manifest.json")"
  while IFS= read -r key; do song_keys+=("$key"); done <<< "$keys"
fi

mkdir "$out"
out="$(cd "$out" && pwd -P)"

if [ -z "$analysis" ]; then
  analysis="$work/analysis"
  generator_version="$(node --import "$ts_loader" --input-type=module \
    -e "import { CHARTGEN_VERSION } from '$chartgen_dir/generateCharts.ts'; console.log(CHARTGEN_VERSION);")"
  echo "[1/4] Analyzing ${#song_keys[@]} songs"
  "$python_analysis" -B "$chartgen_dir/analyze_audio.py" --manifest "$data/manifest.json" \
    --audio-dir "$audio_dir" --calibration "$calibration" --stage all --sources "$work/sources" \
    --out "$analysis" --generator-version "$generator_version" "${song_keys[@]}"
  "$python_analysis" -B "$chartgen_dir/onset_envelope.py" --manifest "$data/manifest.json" \
    --audio-dir "$audio_dir" --out "$work/envelopes" "${song_keys[@]}"
else
  echo "[1/4] Using the finished analysis in $analysis"
fi

analysis="$(cd "$analysis" && pwd -P)"
mkdir "$out/analysis"
for key in "${song_keys[@]}"; do
  ln -s "$analysis/$key.json" "$out/analysis/$key.json"
done

echo '[2/4] Preparing the arrangement input'
"$python_analysis" -B "$chartgen_dir/prepare_stage.py" --features "$out/analysis" \
  --sources "$work/sources" --calibration "$calibration" --out "$out/prepared"
echo '[3/4] Finding the attacks of each stem'
"$python_analysis" -B "$chartgen_dir/stem_windows.py" --features "$out/prepared" \
  --sources "$work/sources" --masters "$audio_dir" --out "$out/windows"
echo '[4/4] Generating charts'
node --max-old-space-size=6710 --import "$ts_loader" "$chartgen_dir/stageGenerator.ts" \
  --data "$data" --features "$out/prepared" --envelopes "$work/envelopes" \
  --calibration "$calibration" --out "$out/generated" --check-patterns "${song_keys[@]}"
echo "Charts: $out/generated/stage-charts"
