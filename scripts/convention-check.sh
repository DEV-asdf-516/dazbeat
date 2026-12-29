#!/usr/bin/env bash
# feature 러너의 FAST_CHECK_CMD 가 리뷰 전에 부른다. 종료 코드는 그 계약을 따른다: 0 위반 없음, 1 규칙 위반, 그 외 실행 오류.
# ESLint 는 위반을 1, 설정·실행 실패를 2 로 내므로 그대로 넘기고, 검사를 시작하지 못한 경우만 여기서 구분한다.
set -u

root="${FAST_CHECK_ROOT:-$(git rev-parse --show-toplevel)}" || exit 2
cd "$root" || exit 2

eslint="node_modules/.bin/eslint"
if [ ! -x "$eslint" ]; then
  echo "convention-check: $eslint not found in $root; run npm ci" >&2
  exit 127
fi

targets=()
comment_targets=()
if [ -n "${FAST_CHECK_CHANGED_FILES:-}" ]; then
  if [ ! -r "$FAST_CHECK_CHANGED_FILES" ]; then
    echo "convention-check: cannot read FAST_CHECK_CHANGED_FILES=$FAST_CHECK_CHANGED_FILES" >&2
    exit 2
  fi
  while IFS= read -r path || [ -n "$path" ]; do
    case "$path" in
      *.ts) [ ! -f "$path" ] || targets+=("$path") ;;
    esac
    comment_targets+=("$path")
  done < "$FAST_CHECK_CHANGED_FILES"
else
  targets=(.)
fi

status=0
node scripts/new-comment-check.mjs "${comment_targets[@]+"${comment_targets[@]}"}"
comment_status=$?
[ "$comment_status" -le 1 ] || exit "$comment_status"
[ "$comment_status" -eq 0 ] || status=1

if [ "${#targets[@]}" -gt 0 ]; then
  "$eslint" --config eslint.fast-check.config.mjs --no-inline-config --no-warn-ignored --max-warnings 0 -- "${targets[@]}"
  eslint_status=$?
  [ "$eslint_status" -le 1 ] || exit "$eslint_status"
  [ "$eslint_status" -eq 0 ] || status=1
fi

UNIT_CHECK_ROOT="$root" UNIT_CHECK_CHANGED_FILES="${FAST_CHECK_CHANGED_FILES:-}" scripts/unit-check.sh
unit_status=$?
[ "$unit_status" -le 1 ] || exit "$unit_status"
[ "$unit_status" -eq 0 ] || status=1

# tsc 는 타입 오류를 2, 설정 오류를 1 로 낸다.
node_modules/.bin/tsc --noEmit -p .
tsc_status=$?
case "$tsc_status" in
  0) ;;
  2) status=1 ;;
  *) exit 2 ;;
esac

node scripts/project-check.mjs
project_status=$?
[ "$project_status" -le 1 ] || exit "$project_status"
[ "$project_status" -eq 0 ] || status=1

node scripts/folder-rules.mjs --check
rules_status=$?
[ "$rules_status" -le 1 ] || exit "$rules_status"
[ "$rules_status" -eq 0 ] || status=1

for mode in "" --controller-shape; do
  node scripts/call-depth.mjs $mode
  depth_status=$?
  [ "$depth_status" -le 1 ] || exit "$depth_status"
  [ "$depth_status" -eq 0 ] || status=1
done

node scripts/pass-through-check.mjs
pass_through_status=$?
[ "$pass_through_status" -le 1 ] || exit "$pass_through_status"
[ "$pass_through_status" -eq 0 ] || status=1

node scripts/smell-check.mjs "${comment_targets[@]+"${comment_targets[@]}"}"
smell_status=$?
[ "$smell_status" -le 1 ] || exit "$smell_status"
[ "$smell_status" -eq 0 ] || status=1
exit "$status"
