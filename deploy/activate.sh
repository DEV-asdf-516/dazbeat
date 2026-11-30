#!/usr/bin/env bash
set -uo pipefail

script_path="${BASH_SOURCE[0]}"
case "$script_path" in
  */*) script_dir="${script_path%/*}" ;;
  *) script_dir="." ;;
esac
. "$script_dir/validate.sh"

deploy_root="${DAZBEAT_DEPLOY_ROOT:-/srv/dazbeat}"
data_root="${DAZBEAT_DATA_ROOT:-/var/lib/dazbeat}"
env_file="${DAZBEAT_ENV_FILE:-/etc/dazbeat/.env}"
health_timeout_sec="${DAZBEAT_HEALTH_TIMEOUT_SEC:-180}"
health_interval_sec="${DAZBEAT_HEALTH_INTERVAL_SEC:-3}"
current_link="$deploy_root/current"
previous_link="$deploy_root/previous"
lock_dir="$deploy_root/.deploy.lock"
pb_data="$data_root/pb_data"
backup_dir=""
failed_data_dir=""

usage() {
  echo "Usage: bash activate.sh <releaseId> | --rollback" >&2
  exit 1
}

read_assignment() {
  local file="$1"
  local key="$2"
  local line
  line="$(grep "^${key}=" "$file" | sed -n '$p' || true)"
  printf '%s' "${line#*=}"
}

read_release_value() {
  local file="$1"
  local key="$2"
  local line
  local value
  line="$(grep "^[[:space:]]*\"${key}\":[[:space:]]*" "$file" | sed -n '1p' || true)"
  [ -n "$line" ] || return 1
  value="${line#*:}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%,}"
  value="${value%"${value##*[![:space:]]}"}"
  case "$value" in
    \"*\")
      value="${value#\"}"
      value="${value%\"}"
      ;;
    *) return 1 ;;
  esac
  printf '%s' "$value"
}

compose() {
  local release_dir="$1"
  shift
  docker compose -p dazbeat -f "$release_dir/deploy/compose.yml" --env-file "$env_file" "$@"
}

cleanup_lock() {
  rm -rf "$lock_dir"
}

acquire_lock() {
  if ! mkdir "$lock_dir" 2>/dev/null; then
    echo "Deployment lock exists: $lock_dir" >&2
    echo "Confirm no deployment is running, then remove the lock manually." >&2
    return 1
  fi
  trap cleanup_lock EXIT
}

load_environment() {
  if [ ! -f "$env_file" ]; then
    echo "Environment file not found: $env_file" >&2
    return 1
  fi
  server_environment="$(read_assignment "$env_file" DAZBEAT_ENVIRONMENT)"
  site_address="$(read_assignment "$env_file" DAZBEAT_SITE_ADDRESS)"
  acme_email="$(read_assignment "$env_file" DAZBEAT_ACME_EMAIL)"
  google_client_id="$(read_assignment "$env_file" DAZBEAT_GOOGLE_CLIENT_ID)"
  google_client_secret="$(read_assignment "$env_file" DAZBEAT_GOOGLE_CLIENT_SECRET)"
  rejoin_key="$(read_assignment "$env_file" DAZBEAT_REJOIN_BLOCK_HMAC_KEY)"
  allowed_client_ips="$(read_assignment "$env_file" DAZBEAT_ALLOWED_CLIENT_IPS)"
  sign_in_allowed_emails="$(read_assignment "$env_file" DAZBEAT_SIGN_IN_ALLOWED_EMAILS)"
}

validate_release() {
  local release_dir="$1"
  local expected_release_id="$2"
  local release_environment
  local release_origin
  local release_id

  if ! release_environment="$(read_release_value "$release_dir/release.json" environment)" ||
    ! release_origin="$(read_release_value "$release_dir/release.json" siteOrigin)" ||
    ! release_id="$(read_release_value "$release_dir/release.json" releaseId)"; then
    echo "Invalid release metadata: $release_dir/release.json" >&2
    return 1
  fi
  if [ "$server_environment" != test ] && [ "$server_environment" != production ]; then
    echo "DAZBEAT_ENVIRONMENT must be test or production." >&2
    return 1
  fi
  require_site_address "$site_address" || return 1
  if [ "$release_environment" != "$server_environment" ]; then
    echo "Release environment does not match the server environment." >&2
    return 1
  fi
  if [ "$release_origin" != "https://${site_address}" ]; then
    echo "Release site origin does not match the server site address." >&2
    return 1
  fi
  if [ "$release_id" != "$expected_release_id" ]; then
    echo "Release metadata id does not match the release directory." >&2
    return 1
  fi
  if [ "$server_environment" = test ]; then
    if [ -z "$allowed_client_ips" ] || [ -z "$sign_in_allowed_emails" ]; then
      echo "Test servers require both access allowlists." >&2
      return 1
    fi
  elif [ -n "$allowed_client_ips" ] || [ -n "$sign_in_allowed_emails" ]; then
    echo "Production servers must not use test access allowlists." >&2
    return 1
  fi
  if [ -z "$acme_email" ] || [ -z "$google_client_id" ] || [ -z "$google_client_secret" ] ||
    [ -z "$rejoin_key" ]; then
    echo "Required server credentials are missing." >&2
    return 1
  fi
  return 0
}

atomic_link() {
  local link_path="$1"
  local target="$2"
  rm -f "${link_path}.next" || return 1
  ln -s "$target" "${link_path}.next" || return 1
  perl -e 'rename($ARGV[0], $ARGV[1]) or die "$!\n"' "${link_path}.next" "$link_path"
}

check_health() {
  local started_at_sec
  local now_sec
  started_at_sec="$(date -u +%s)"
  while :; do
    if curl -fsS --max-time 10 http://127.0.0.1:8090/api/health >/dev/null &&
      curl -fsSk --max-time 10 --resolve "${site_address}:443:127.0.0.1" \
        "https://${site_address}/" >/dev/null &&
      curl -fsSk --max-time 10 --resolve "${site_address}:443:127.0.0.1" \
        "https://${site_address}/api/health" >/dev/null; then
      return 0
    fi
    now_sec="$(date -u +%s)"
    if [ $((now_sec - started_at_sec)) -ge "$health_timeout_sec" ]; then
      return 1
    fi
    sleep "$health_interval_sec"
  done
}

reload_caddy() {
  compose "$1" exec -T caddy caddy reload \
    --config /srv/dazbeat/current/deploy/Caddyfile --adapter caddyfile
}

print_recovery() {
  local release_dir="$1"
  echo "Automatic recovery failed. Manual recovery is required." >&2
  if [ -n "$backup_dir" ]; then
    echo "Database backup: $backup_dir/pb_data" >&2
  fi
  if [ -n "$failed_data_dir" ]; then
    echo "Failed deployment data: $failed_data_dir" >&2
  fi
  echo "Inspect and run: docker compose -p dazbeat -f $release_dir/deploy/compose.yml --env-file $env_file up -d" >&2
}

run_release() {
  local release_id="$1"
  local release_dir="$deploy_root/releases/$release_id"
  local old_target=""
  local old_release_dir=""
  local timestamp
  local deployment_ok=true
  local new_migrations
  local old_migrations

  if ! compose "$release_dir" run --rm --no-deps caddy caddy validate \
    --config "/srv/dazbeat/releases/${release_id}/deploy/Caddyfile" --adapter caddyfile; then
    echo "Caddy validation failed." >&2
    return 1
  fi
  if [ -L "$current_link" ] && [ "$(readlink "$current_link")" = "releases/$release_id" ]; then
    echo "Release $release_id is already active."
    return 0
  fi
  if ! compose "$release_dir" build pocketbase || ! compose "$release_dir" pull caddy; then
    echo "Image preparation failed." >&2
    return 1
  fi

  if [ -L "$current_link" ]; then
    old_target="$(readlink "$current_link")"
    old_release_dir="$deploy_root/$old_target"
    if ! compose "$old_release_dir" stop pocketbase; then
      echo "Could not stop PocketBase for backup." >&2
      return 1
    fi
    timestamp="$(date -u +%Y%m%d%H%M%S)"
    backup_dir="$data_root/backups/${timestamp}-${release_id}"
    if ! mkdir -p "$backup_dir" || ! cp -a "$pb_data" "$backup_dir/pb_data"; then
      compose "$old_release_dir" start pocketbase || true
      echo "Database backup failed." >&2
      return 1
    fi
  fi

  if ! atomic_link "$current_link" "releases/$release_id"; then
    if [ -n "$old_release_dir" ]; then
      compose "$old_release_dir" start pocketbase || true
    fi
    print_recovery "${old_release_dir:-$release_dir}"
    return 3
  fi
  if ! compose "$release_dir" up -d; then
    deployment_ok=false
  elif ! reload_caddy "$release_dir"; then
    deployment_ok=false
  elif ! check_health; then
    deployment_ok=false
  fi

  if [ "$deployment_ok" = true ]; then
    if [ -n "$old_target" ] && ! atomic_link "$previous_link" "$old_target"; then
      print_recovery "$release_dir"
      return 3
    fi
    echo "Activated release $release_id."
    return 0
  fi

  if [ -z "$old_target" ]; then
    print_recovery "$release_dir"
    return 3
  fi
  if ! atomic_link "$current_link" "$old_target"; then
    print_recovery "$old_release_dir"
    return 3
  fi

  new_migrations="$(ls -1 "$release_dir/pb_migrations")"
  old_migrations="$(ls -1 "$old_release_dir/pb_migrations")"
  if [ "$new_migrations" != "$old_migrations" ]; then
    if ! compose "$release_dir" stop pocketbase; then
      print_recovery "$old_release_dir"
      return 3
    fi
    failed_data_dir="$data_root/pb_data.failed-$(date -u +%Y%m%d%H%M%S)"
    if ! mv "$pb_data" "$failed_data_dir" || ! cp -a "$backup_dir/pb_data" "$pb_data"; then
      print_recovery "$old_release_dir"
      return 3
    fi
  fi

  if ! compose "$old_release_dir" build pocketbase ||
    ! compose "$old_release_dir" up -d ||
    ! reload_caddy "$old_release_dir" ||
    ! check_health; then
    print_recovery "$old_release_dir"
    return 3
  fi
  echo "Activation failed; restored release ${old_target##*/}." >&2
  return 2
}

run_manual_rollback() {
  local previous_target
  local previous_release_id
  local previous_release_dir
  local current_target

  if [ ! -L "$previous_link" ]; then
    echo "No previous release is available." >&2
    return 1
  fi
  previous_target="$(readlink "$previous_link")"
  previous_release_id="${previous_target##*/}"
  previous_release_dir="$deploy_root/$previous_target"

  acquire_lock || return 1
  load_environment || return 1
  validate_release "$previous_release_dir" "$previous_release_id" || return 1
  if ! compose "$previous_release_dir" build pocketbase; then
    echo "Previous PocketBase image build failed." >&2
    return 1
  fi

  current_target="$(readlink "$current_link")"
  if ! atomic_link "$current_link" "$previous_target" ||
    ! atomic_link "$previous_link" "$current_target"; then
    print_recovery "$previous_release_dir"
    return 3
  fi
  if ! compose "$previous_release_dir" up -d ||
    ! reload_caddy "$previous_release_dir" ||
    ! check_health; then
    print_recovery "$previous_release_dir"
    return 3
  fi
  echo "Rolled back to release $previous_release_id."
  return 0
}

if [ "$#" -ne 1 ]; then
  usage
fi
if [ "$1" = --rollback ]; then
  run_manual_rollback
  exit $?
fi

release_id="$1"
require_release_id "$release_id" || exit 1
release_dir="$deploy_root/releases/$release_id"
if [ ! -d "$release_dir" ]; then
  echo "Release directory not found: $release_dir" >&2
  exit 1
fi
acquire_lock || exit 1
load_environment || exit 1
validate_release "$release_dir" "$release_id" || exit 1
run_release "$release_id"
exit $?
