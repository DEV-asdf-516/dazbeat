# shellcheck shell=bash
require_site_address() {
  local address="$1"

  if ! [[ "$address" =~ ^[a-z0-9][a-z0-9.-]*[a-z0-9]$ ]] || [[ "$address" != *.* ]]; then
    echo "Invalid site address: ${address}" >&2
    return 1
  fi
  case "$address" in
    *..* | *.-* | *-.*)
      echo "Invalid site address: ${address}" >&2
      return 1
      ;;
  esac
  if [[ "$address" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "IP addresses are not allowed: ${address}" >&2
    return 1
  fi
  case "$address" in
    example.com | *.example.com | example.net | *.example.net | example.org | *.example.org)
      echo "Example domains are not allowed: ${address}" >&2
      return 1
      ;;
    invalid | *.invalid | test | *.test | localhost | *.localhost | example | *.example)
      echo "Reserved domains are not allowed: ${address}" >&2
      return 1
      ;;
  esac
  return 0
}

require_release_id() {
  if [[ "$1" =~ ^[0-9]{14}-[0-9a-f]{7}$ ]]; then
    return 0
  fi
  echo "Invalid release id: $1" >&2
  return 1
}
