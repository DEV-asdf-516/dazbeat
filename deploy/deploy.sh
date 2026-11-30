#!/usr/bin/env bash
set -uo pipefail

script_path="${BASH_SOURCE[0]}"
case "$script_path" in
  */*) script_dir="${script_path%/*}" ;;
  *) script_dir="." ;;
esac
case "$script_dir" in
  */*) repo_root="${script_dir%/*}" ;;
  *) repo_root="." ;;
esac
. "$script_dir/validate.sh"

if [ "$#" -ne 2 ]; then
  echo "Usage: bash deploy/deploy.sh <test|production> <runId>" >&2
  exit 1
fi
environment="$1"
run_id="$2"
if [ "$environment" != test ] && [ "$environment" != production ]; then
  echo "Environment must be test or production." >&2
  exit 1
fi
if ! [[ "$run_id" =~ ^[0-9]+$ ]]; then
  echo "Run id must be numeric." >&2
  exit 1
fi

env_file="${DEPLOY_ENV_FILE:-$repo_root/.env}"
read_assignment() {
  local key="$1"
  local line
  line="$(grep "^${key}=" "$env_file" | sed -n '$p' || true)"
  printf '%s' "${line#*=}"
}
if [ ! -f "$env_file" ]; then
  echo "Deployment environment file not found: $env_file" >&2
  exit 1
fi
if [ "$environment" = test ]; then
  ssh_target="$(read_assignment DEPLOY_TEST_SSH_TARGET)"
  site_address="$(read_assignment DEPLOY_TEST_SITE_ADDRESS)"
else
  ssh_target="$(read_assignment DEPLOY_PRODUCTION_SSH_TARGET)"
  site_address="$(read_assignment DEPLOY_PRODUCTION_SITE_ADDRESS)"
fi
if [ -z "$ssh_target" ]; then
  echo "SSH target is required." >&2
  exit 1
fi
require_site_address "$site_address" || exit 1

if ! run_details="$(gh run view "$run_id" --json conclusion,headBranch,workflowName \
  --jq '[.conclusion,.headBranch,.workflowName]|@tsv')"; then
  echo "Could not read GitHub Actions run $run_id." >&2
  exit 1
fi
IFS=$'\t' read -r conclusion head_branch workflow_name <<< "$run_details"
if [ "$conclusion" != success ] || [ "$workflow_name" != build ]; then
  echo "The selected run is not a successful build workflow." >&2
  exit 1
fi
if [ "$environment" = production ] && [ "$head_branch" != main ]; then
  echo "Production deployments require a main branch run." >&2
  exit 1
fi

work_dir="$(mktemp -d)" || exit 1
trap 'rm -rf "$work_dir"' EXIT
if ! gh run download "$run_id" -n "dazbeat-${environment}" -D "$work_dir"; then
  echo "Could not download the release artifact." >&2
  exit 1
fi
release_json="$work_dir/release.json"
if ! release_details="$(node -e '
const fs = require("node:fs");
const value = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
process.stdout.write([value.environment, value.siteOrigin, value.releaseId].join("\t"));
' "$release_json")"; then
  echo "Could not read release.json." >&2
  exit 1
fi
IFS=$'\t' read -r release_environment release_origin release_id <<< "$release_details"
if [ "$release_environment" != "$environment" ]; then
  echo "Release environment does not match the deployment target." >&2
  exit 1
fi
if [ "$release_origin" != "https://${site_address}" ]; then
  echo "Release origin does not match the deployment target." >&2
  exit 1
fi
require_release_id "$release_id" || exit 1

bundle_path="$(grep -Eo '/bundle/[^"[:space:]<>]+\.js' "$work_dir/site/index.html" | sed -n '1p' || true)"
if [ -z "$bundle_path" ]; then
  echo "No bundle JavaScript reference found in site/index.html." >&2
  exit 1
fi
bundle_name="${bundle_path##*/}"

if [ "$environment" = production ]; then
  echo "Type the production site address to continue: $site_address" >&2
  IFS= read -r confirmation || confirmation=""
  if [ "$confirmation" != "$site_address" ]; then
    echo "Production confirmation did not match." >&2
    exit 1
  fi
fi

remote_release="/srv/dazbeat/releases/$release_id"
ssh "$ssh_target" test -d "$remote_release"
remote_status=$?
if [ "$remote_status" -eq 1 ]; then
  if ! rsync -az --delete "$work_dir/" "$ssh_target:${remote_release}.partial/"; then
    echo "Release upload failed." >&2
    exit 1
  fi
  if ! ssh "$ssh_target" mv "${remote_release}.partial" "$remote_release"; then
    echo "Could not finalize the uploaded release." >&2
    exit 1
  fi
elif [ "$remote_status" -ne 0 ]; then
  echo "Could not check the remote release directory." >&2
  exit 1
fi

ssh "$ssh_target" bash "$remote_release/deploy/activate.sh" "$release_id"
activation_status=$?
if [ "$activation_status" -ne 0 ]; then
  exit "$activation_status"
fi
if ! bash "$script_dir/check-site.sh" "https://${site_address}" --expect-index "$bundle_name"; then
  exit 1
fi
