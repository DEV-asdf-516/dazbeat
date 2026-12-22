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
if [ "$environment" = production ]; then
  case "$head_branch" in
    main | v*) ;;
    *)
      echo "Production deployments require a main branch or version tag run." >&2
      exit 1
      ;;
  esac
fi

work_dir="$(mktemp -d)" || exit 1
trap 'rm -rf "$work_dir"' EXIT
if ! gh run download "$run_id" -n "dazbeat-${environment}" -D "$work_dir"; then
  echo "Could not download the release artifact." >&2
  exit 1
fi

if [ "$environment" = production ]; then
  echo "Type the production site address to continue: $site_address" >&2
  IFS= read -r confirmation || confirmation=""
  if [ "$confirmation" != "$site_address" ]; then
    echo "Production confirmation did not match." >&2
    exit 1
  fi
fi

bash "$script_dir/upload.sh" "$environment" "$work_dir" "$ssh_target" "$site_address"
