#!/usr/bin/env bash
set -uo pipefail

usage() {
  echo "Usage: bash deploy/check-site.sh <origin> [--insecure] [--expect-index <bundle-file>]" >&2
  exit 2
}

[ "$#" -ge 1 ] || usage
origin="$1"
shift

case "$origin" in
  https://* | http://127.0.0.1:*) ;;
  *) usage ;;
esac

insecure=false
expected_index=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --insecure)
      insecure=true
      shift
      ;;
    --expect-index)
      [ "$#" -ge 2 ] || usage
      expected_index="$2"
      shift 2
      ;;
    *) usage ;;
  esac
done

work_dir="$(mktemp -d)" || exit 2
trap 'rm -rf "$work_dir"' EXIT
headers_path="$work_dir/headers"
body_path="$work_dir/body"
response_status=""
response_cache_control=""
response_cf_cache_status=""
failures=0

read_header() {
  local name="$1"
  local line
  local value
  line="$(grep -i "^${name}:" "$headers_path" | sed -n '$p' || true)"
  value="${line#*:}"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

request() {
  local method="$1"
  local path="$2"
  local data="${3-}"
  local curl_args=(-sS -D "$headers_path" -o "$body_path" -w '%{http_code}' -X "$method")

  : > "$headers_path"
  : > "$body_path"
  if [ "$insecure" = true ]; then
    curl_args+=(--insecure)
  fi
  if [ -n "$data" ]; then
    curl_args+=(-H 'Content-Type: application/json' --data "$data")
  fi
  if ! response_status="$(curl "${curl_args[@]}" "${origin}${path}")"; then
    response_status="curl-error"
  fi
  response_cache_control="$(read_header 'Cache-Control')"
  response_cf_cache_status="$(read_header 'CF-Cache-Status')"
}

response_note() {
  if [ -n "$response_cf_cache_status" ]; then
    printf ' cf-cache-status=%s' "$response_cf_cache_status"
  fi
}

pass() {
  printf 'PASS %s%s\n' "$1" "$(response_note)"
}

fail() {
  failures=$((failures + 1))
  printf 'FAIL %s: %s%s\n' "$1" "$2" "$(response_note)"
}

check_current() {
  local label="$1"
  local expected_status="$2"
  local expected_cache="$3"
  local problem=""

  if [ "$response_status" != "$expected_status" ]; then
    problem="status ${response_status}, expected ${expected_status}"
  fi
  if [ "$expected_cache" != '-' ] && [ "$response_cache_control" != "$expected_cache" ]; then
    if [ -n "$problem" ]; then
      problem="${problem}; "
    fi
    problem="${problem}Cache-Control '${response_cache_control}', expected '${expected_cache}'"
  fi
  if [ -n "$problem" ]; then
    fail "$label" "$problem"
  else
    pass "$label"
  fi
}

first_bundle_path() {
  grep -Eo '/bundle/[^"[:space:]<>]+\.js' "$body_path" | sed -n '1p' || true
}

request GET /
check_current entry 200 no-cache
bundle_path="$(first_bundle_path)"
if [ -z "$bundle_path" ]; then
  fail entry-bundle 'no /bundle/*.js reference'
elif [ -n "$expected_index" ] && [ "${bundle_path##*/}" != "$expected_index" ]; then
  fail entry-bundle "bundle '${bundle_path##*/}', expected '${expected_index}'"
else
  pass entry-bundle
fi

request GET /__check-site/spa
check_current spa-fallback 200 no-cache
spa_bundle_path="$(first_bundle_path)"
if [ -n "$bundle_path" ] && [ "$spa_bundle_path" = "$bundle_path" ]; then
  pass spa-bundle
else
  fail spa-bundle "bundle '${spa_bundle_path}', expected '${bundle_path}'"
fi

if [ -n "$bundle_path" ]; then
  request GET "$bundle_path"
  check_current bundle 200 'public, max-age=31536000, immutable'
else
  fail bundle 'entry bundle path is unavailable'
fi

request GET /bundle/__check-site-missing.js
check_current missing-bundle 404 -

request GET '/assets/ui/google-g.svg?v=check-site'
check_current versioned-asset 200 'public, max-age=31536000, immutable'

request GET /assets/ui/google-g.svg
check_current fixed-asset 200 no-cache

request GET /api/health
check_current api-health 200 'private, no-store'

request GET /_/
check_current oauth-complete 200 no-store
if grep -F 'window.close()' "$body_path" >/dev/null; then
  pass oauth-close
else
  fail oauth-close 'window.close() not found'
fi

request GET /_/assets/index.js
check_current dashboard-asset 404 -

admin_paths=(
  /api/collections/_superusers/auth-with-password
  /api/collections/_SUPERUSERS/auth-with-password
  /api/collections/%5Fsuperusers/auth-with-password
  /api/collections/pbc_3142635823/auth-with-password
)
for path in "${admin_paths[@]}"; do
  request POST "$path" '{}'
  check_current "admin ${path}" 404 -
done

if [ "$failures" -ne 0 ]; then
  exit 1
fi
