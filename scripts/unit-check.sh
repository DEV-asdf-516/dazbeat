#!/usr/bin/env bash
# feature 러너의 UNIT_CHECK_CMD 가 unit 마다 targeted test 앞에서 부른다. 종료 코드는 그 계약을 따른다: 0 위반 없음, 1 규칙 위반, 그 외 실행 오류.
# unit 이 자기 범위에서 고칠 수 있는 검사만 둔다. 프로젝트 전체 검사(tsc, call-depth)는 unit 범위 밖 오류로 재시도를 써 버리므로 convention-check.sh 가 맡는다.
set -u

root="${UNIT_CHECK_ROOT:-$(git rev-parse --show-toplevel)}" || exit 2
cd "$root" || exit 2

eslint="node_modules/.bin/eslint"
prettier="node_modules/.bin/prettier"
if [ ! -x "$eslint" ] || [ ! -x "$prettier" ]; then
  echo "unit-check: eslint or prettier not found in $root/node_modules/.bin; run npm ci" >&2
  exit 127
fi

lint_targets=()
format_targets=()
if [ -n "${UNIT_CHECK_CHANGED_FILES:-}" ]; then
  if [ ! -r "$UNIT_CHECK_CHANGED_FILES" ]; then
    echo "unit-check: cannot read UNIT_CHECK_CHANGED_FILES=$UNIT_CHECK_CHANGED_FILES" >&2
    exit 2
  fi
  while IFS= read -r path || [ -n "$path" ]; do
    [ -f "$path" ] || continue
    format_targets+=("$path")
    case "$path" in
      *.ts | *.js | *.mjs | *.cjs) lint_targets+=("$path") ;;
    esac
  done < "$UNIT_CHECK_CHANGED_FILES"
else
  lint_targets=(.)
  format_targets=(.)
fi

status=0
if [ "${#lint_targets[@]}" -gt 0 ]; then
  "$eslint" --no-warn-ignored --max-warnings 0 -- "${lint_targets[@]}"
  eslint_status=$?
  [ "$eslint_status" -le 1 ] || exit "$eslint_status"
  [ "$eslint_status" -eq 0 ] || status=1
fi
if [ "${#format_targets[@]}" -gt 0 ]; then
  "$prettier" --check --ignore-unknown --log-level warn -- "${format_targets[@]}"
  prettier_status=$?
  [ "$prettier_status" -le 1 ] || exit "$prettier_status"
  [ "$prettier_status" -eq 0 ] || status=1
fi
exit "$status"
