#!/usr/bin/env bash
set -u

usage='Usage: bash pocketbase/seed/chartgen/run_chartgen.sh --data <seed data dir> --out <dir> --calibration <file> --audio-dir <dir> [--python-analysis <python>] [--python-mapper <python>] [--mapper-src <dir>] [--python-ensomi <python>] [--no-models] [--baseline <data dir>] [--attack-truth <dir>] [--write] [--allow-real-seed] [--resume] [songKey...]'
chartgen_dir="$(cd "$(dirname "$0")" && pwd -P)"
repo_root="$(cd "$chartgen_dir/../../.." && pwd -P)"
ts_loader="$repo_root/pocketbase/seed/resolveTsImports.mjs"
data=''
out=''
calibration=''
audio_dir=''
python_analysis="$repo_root/.venv-chartgen/bin/python"
python_mapper=''
mapper_src=''
python_ensomi=''
mapper_explicit=0
ensomi_explicit=0
use_models=1
baseline=''
attack_truth=''
is_writing=0
allow_real_seed=0
generate_flags=()
song_keys=()

while [ "$#" -gt 0 ]; do
  case "$1" in
    --data | --out | --calibration | --audio-dir | --python-analysis | --python-mapper | --mapper-src | --python-ensomi | --baseline | --attack-truth)
      if [ "$#" -lt 2 ]; then
        echo "$usage" >&2
        exit 2
      fi
      case "$1" in
        --data) data="$2" ;;
        --out) out="$2" ;;
        --calibration) calibration="$2" ;;
        --audio-dir) audio_dir="$2" ;;
        --python-analysis) python_analysis="$2" ;;
        --python-mapper) python_mapper="$2"; mapper_explicit=1 ;;
        --mapper-src) mapper_src="$2"; mapper_explicit=1 ;;
        --python-ensomi) python_ensomi="$2"; ensomi_explicit=1 ;;
        --baseline) baseline="$2" ;;
        --attack-truth) attack_truth="$2" ;;
      esac
      shift 2
      ;;
    --no-models) use_models=0; shift ;;
    --write) is_writing=1; generate_flags+=(--write); shift ;;
    --allow-real-seed) allow_real_seed=1; generate_flags+=(--allow-real-seed); shift ;;
    --resume) generate_flags+=(--resume); shift ;;
    --*) echo "$usage" >&2; exit 2 ;;
    *) song_keys+=("$1"); shift ;;
  esac
done
if [ -z "$data" ] || [ -z "$out" ] || [ -z "$calibration" ] || [ -z "$audio_dir" ]; then
  echo "$usage" >&2
  exit 2
fi

resolve_path() {
  local resolved part parts
  case "$1" in
    /*) resolved='' ;;
    *) resolved="$(pwd -P)" ;;
  esac
  IFS=/ read -ra parts <<< "$1"
  for part in "${parts[@]+"${parts[@]}"}"; do
    case "$part" in
      '' | .) ;;
      ..) resolved="${resolved%/*}" ;;
      *)
        if [ -d "$resolved/$part" ]; then
          resolved="$(cd "$resolved/$part" && pwd -P)"
        else
          resolved="$resolved/$part"
        fi
        ;;
    esac
  done
  echo "${resolved:-/}"
}
real_seed="$(resolve_path "$repo_root/pocketbase/seed/data")"
out_path="$(resolve_path "$out")"
case "$out_path/" in
  "$real_seed"/*)
    echo 'Refusing --out inside pocketbase/seed/data; put the run output outside the real seed.' >&2
    exit 2
    ;;
esac
case "$real_seed/" in
  "$out_path"/*)
    echo 'Refusing --out that contains pocketbase/seed/data; put the run output outside the real seed.' >&2
    exit 2
    ;;
esac
out="$out_path"

if [ "$is_writing" -eq 1 ]; then
  if [ -z "$baseline" ]; then
    echo 'Refusing --write without --baseline: the generator needs the current charts in a separate dir.' >&2
    exit 2
  fi
  if [ ! -d "$data" ]; then
    echo "No such data dir: $data" >&2
    exit 2
  fi
  if [ "$(resolve_path "$data")" = "$real_seed" ] && [ "$allow_real_seed" -eq 0 ]; then
    echo 'Refusing --write into pocketbase/seed/data without --allow-real-seed; write into a seed copy instead.' >&2
    exit 2
  fi
fi

generator_version="$(node --import "$ts_loader" --input-type=module \
  -e "import { CHARTGEN_VERSION } from '$chartgen_dir/generateCharts.ts'; console.log(CHARTGEN_VERSION);")"
if [ -z "$generator_version" ]; then
  echo 'Could not read CHARTGEN_VERSION from generateCharts.ts.' >&2
  exit 1
fi

if [ "${#song_keys[@]}" -eq 0 ]; then
  while IFS= read -r key; do
    song_keys+=("$key")
  done < <(node -e "for (const song of JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')).songs) console.log(song.key);" "$data/manifest.json")
  if [ "${#song_keys[@]}" -eq 0 ]; then
    echo "No songs in $data/manifest.json" >&2
    exit 1
  fi
fi

sources="$out/sources"
analysis="$out/analysis"
envelopes="$out/envelopes"
model_charts="$out/model-charts"
stage_log="$out/stages.tsv"
mkdir -p "$out" || exit 1
printf 'songKey\tstage\tstatus\n' > "$stage_log" || exit 1

status=0
analyzed_keys=()
log_stage() {
  printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$stage_log"
  [ "$3" != failed ] || status=1
}

if [ "$use_models" -eq 1 ]; then
  model_root="$HOME/.cache/dazbeat-chartgen"
  if [ "$mapper_explicit" -eq 0 ]; then
    if DAZBEAT_SETUP_PYTHON="$python_analysis" bash "$chartgen_dir/setup_models.sh" "$model_root" mapper; then
      python_mapper="$model_root/venv-mapper/bin/python"
      mapper_src="$model_root/src/Mapperatorinator"
      log_stage '*' v32-setup ok
    else
      echo 'V32/V32-mini preparation failed; continuing without newly generated Mapperatorinator charts.' >&2
      log_stage '*' v32-setup failed
    fi
  elif [ -z "$python_mapper" ] || [ -z "$mapper_src" ]; then
    echo 'Mapperatorinator custom paths need both --python-mapper and --mapper-src; skipping V32/V32-mini setup.' >&2
  fi
  if [ "$ensomi_explicit" -eq 0 ]; then
    if DAZBEAT_SETUP_PYTHON="$python_analysis" bash "$chartgen_dir/setup_models.sh" "$model_root" ensomi; then
      python_ensomi="$model_root/venv-ensomi/bin/python"
      log_stage '*' ensomi-setup ok
    else
      echo 'Ensomi preparation failed; continuing without newly generated Ensomi charts.' >&2
      log_stage '*' ensomi-setup failed
    fi
  fi
fi
ensomi_flags=()
[ -z "$python_ensomi" ] || ensomi_flags=(--ensomi-python "$python_ensomi")

for key in "${song_keys[@]}"; do
  if ! "$python_analysis" -B "$chartgen_dir/analyze_audio.py" --manifest "$data/manifest.json" \
    --audio-dir "$audio_dir" --calibration "$calibration" --stage all --sources "$sources" --out "$analysis" \
    --generator-version "$generator_version" "$key"; then
    log_stage "$key" analysis failed
    continue
  fi
  log_stage "$key" analysis ok
  analyzed_keys+=("$key")

  if "$python_analysis" -B "$chartgen_dir/onset_envelope.py" --manifest "$data/manifest.json" \
    --audio-dir "$audio_dir" --out "$envelopes" "$key"; then
    log_stage "$key" envelope ok
  else
    log_stage "$key" envelope failed
  fi

  if [ "$use_models" -eq 0 ]; then
    continue
  fi
  if [ -n "$python_mapper" ] && [ -n "$mapper_src" ]; then
    if "$python_analysis" -B "$chartgen_dir/model_charts.py" --model v32 --analysis "$analysis" \
      --audio-dir "$audio_dir" --calibration "$calibration" --out "$model_charts" \
      --mapper-python "$python_mapper" --mapper-src "$mapper_src" "${ensomi_flags[@]+"${ensomi_flags[@]}"}" \
      --generator-version "$generator_version" "$key"; then
      log_stage "$key" v32 ok
    else
      log_stage "$key" v32 failed
    fi
  else
    log_stage "$key" v32 skipped
  fi
  if [ -n "$python_ensomi" ]; then
    if "$python_analysis" -B "$chartgen_dir/model_charts.py" --model ensomi --analysis "$analysis" \
      --audio-dir "$audio_dir" --calibration "$calibration" --out "$model_charts" \
      --ensomi-python "$python_ensomi" --generator-version "$generator_version" "$key"; then
      log_stage "$key" ensomi ok
    else
      log_stage "$key" ensomi failed
    fi
  else
    log_stage "$key" ensomi skipped
  fi
done

if [ "${#analyzed_keys[@]}" -eq 0 ]; then
  echo "No song passed analysis; see $stage_log" >&2
  exit 1
fi

model_flags=()
[ "$use_models" -eq 0 ] || model_flags=(--model-charts "$model_charts")
baseline_flags=()
[ -z "$baseline" ] || baseline_flags=(--baseline "$baseline")
run_id="$(node -e "console.log(crypto.randomUUID())")"
node --import "$ts_loader" "$chartgen_dir/generateCharts.ts" \
  --data "$data" --features "$analysis" --out "$out/reports" --calibration "$calibration" --envelopes "$envelopes" \
  --run-id "$run_id" \
  "${baseline_flags[@]+"${baseline_flags[@]}"}" "${model_flags[@]+"${model_flags[@]}"}" \
  "${generate_flags[@]+"${generate_flags[@]}"}" "${analyzed_keys[@]}" || status=1

generated_keys=()
while IFS= read -r key; do
  generated_keys+=("$key")
done < <(node -e "const fs = require('fs'); const [file, runId] = process.argv.slice(1); const run = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}; if (run.runId === runId) for (const key of [...run.generatedSongKeys, ...run.resumedSongKeys]) console.log(key);" \
  "$out/reports/run.json" "$run_id")
if [ "${#generated_keys[@]}" -eq 0 ]; then
  echo "No song was generated or resumed in this run; skipped the comparison" >&2
  exit 1
fi

candidates="$out/reports/candidates"
variant_flags=(--variant "new=$candidates")
[ -z "$baseline" ] || variant_flags=(--variant "baseline=$baseline" --variant "new=$candidates" --base baseline)
truth_flags=()
[ -z "$attack_truth" ] || truth_flags=(--attack-truth "$attack_truth")
rm -f "$out/compare/evaluation.json"
node --import "$ts_loader" "$chartgen_dir/measureCharts.ts" \
  --data "$data" --features "$analysis" --envelopes "$envelopes" --out "$out/compare" \
  --lanes 4,5,6 --difficulties easy,normal,hard,expert "${variant_flags[@]}" \
  "${truth_flags[@]+"${truth_flags[@]}"}" "${generated_keys[@]}" || status=1
evaluation="$(node -e "const fs = require('fs'); const file = process.argv[1]; console.log(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).independentEvaluation : 'unverified');" "$out/compare/evaluation.json")"
log_stage '*' independent-evaluation "$evaluation"
[ "$evaluation" = measured ] || echo 'Independent evaluation unverified: no attack truth file (--attack-truth) for the measured songs; the envelope scores in compare/ are diagnostics.' >&2
exit "$status"
