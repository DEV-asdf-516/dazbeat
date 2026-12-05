#!/usr/bin/env bash
set -euo pipefail

script_path="${BASH_SOURCE[0]}"
case "$script_path" in
  */*) script_dir="${script_path%/*}" ;;
  *) script_dir="." ;;
esac
. "$script_dir/validate.sh"

if [ "$#" -ne 2 ]; then
  echo "Usage: bash deploy/package.sh <test|production> <output-directory>" >&2
  exit 1
fi

environment="$1"
output_dir="$2"
site_origin="${VITE_POCKETBASE_URL:-}"
commit="${GITHUB_SHA:-}"
ref="${GITHUB_REF:-}"
run_id="${GITHUB_RUN_ID:-}"

if [ "$environment" != test ] && [ "$environment" != production ]; then
  echo "Environment must be test or production." >&2
  exit 1
fi
case "$site_origin" in
  https://*) site_address="${site_origin#https://}" ;;
  *)
    echo "VITE_POCKETBASE_URL must be an HTTPS origin." >&2
    exit 1
    ;;
esac
case "$site_address" in
  */* | *\?* | *\#*)
    echo "VITE_POCKETBASE_URL must not contain a path, query, or fragment." >&2
    exit 1
    ;;
esac
require_site_address "$site_address" || exit 1
if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "GITHUB_SHA must be a 40 character hexadecimal commit." >&2
  exit 1
fi
if ! [[ "$ref" =~ ^refs/(heads|tags)/.+ ]]; then
  echo "GITHUB_REF must name a branch or tag." >&2
  exit 1
fi
if ! [[ "$run_id" =~ ^[0-9]+$ ]]; then
  echo "GITHUB_RUN_ID must be numeric." >&2
  exit 1
fi
if [ "$environment" = production ]; then
  case "$ref" in
    refs/heads/main | refs/tags/v*) ;;
    *)
      echo "Production packages must be built from refs/heads/main or a version tag." >&2
      exit 1
      ;;
  esac
elif [[ "$ref" != refs/heads/* ]]; then
  echo "Test packages must be built from a branch." >&2
  exit 1
fi
if [ -e "$output_dir" ]; then
  if [ ! -d "$output_dir" ] || [ -n "$(ls -A "$output_dir")" ]; then
    echo "Output directory must be empty: $output_dir" >&2
    exit 1
  fi
fi

npm run build:hooks
npm run build

mkdir -p "$output_dir"
cp -R dist "$output_dir/site"
cp -R pocketbase/pb_hooks "$output_dir/pb_hooks"
cp -R pocketbase/pb_migrations "$output_dir/pb_migrations"
mkdir -p "$output_dir/pocketbase"
cp pocketbase/Dockerfile "$output_dir/pocketbase/Dockerfile"
cp -R deploy "$output_dir/deploy"

built_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
release_id="$(date -u +%Y%m%d%H%M%S)-${commit:0:7}"
node -e '
const [environment, siteOrigin, commit, ref, runId, releaseId, builtAt] = process.argv.slice(1);
process.stdout.write(`${JSON.stringify({ environment, siteOrigin, commit, ref, runId, releaseId, builtAt }, null, 2)}\n`);
' "$environment" "$site_origin" "$commit" "$ref" "$run_id" "$release_id" "$built_at" \
  > "$output_dir/release.json"
