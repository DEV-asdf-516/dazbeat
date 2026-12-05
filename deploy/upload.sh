#!/usr/bin/env bash
set -uo pipefail

script_path="${BASH_SOURCE[0]}"
case "$script_path" in
  */*) script_dir="${script_path%/*}" ;;
  *) script_dir="." ;;
esac
. "$script_dir/validate.sh"

if [ "$#" -ne 4 ]; then
  echo "Usage: bash deploy/upload.sh <test|production> <release-directory> <ssh-target> <site-address>" >&2
  exit 1
fi
environment="$1"
release_dir="$2"
ssh_target="$3"
site_address="$4"
if [ -z "$ssh_target" ]; then
  echo "SSH target is required." >&2
  exit 1
fi
require_site_address "$site_address" || exit 1

release_json="$release_dir/release.json"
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
bundle_path="$(grep -Eo '/bundle/[^"[:space:]<>]+\.js' "$release_dir/site/index.html" | sed -n '1p' || true)"
if [ -z "$bundle_path" ]; then
  echo "No bundle JavaScript reference found in site/index.html." >&2
  exit 1
fi
bundle_name="${bundle_path##*/}"

remote_release="/srv/dazbeat/releases/$release_id"
ssh "$ssh_target" test -d "$remote_release"
remote_status=$?
if [ "$remote_status" -eq 1 ]; then
  if ! rsync -az --delete "$release_dir/" "$ssh_target:${remote_release}.partial/"; then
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
