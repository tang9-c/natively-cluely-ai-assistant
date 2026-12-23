#!/usr/bin/env bash
# Only expose counts and source locations in public CI, never raw test output.
set -eu
log=$(mktemp)
trap 'rm -f "$log"' EXIT
status=0
"$@" >"$log" 2>&1 || status=$?
grep -E '^(#|ℹ) (tests|suites|pass|fail|skipped|cancelled|todo|duration_ms) [0-9.]+$|^ +[0-9]+ (passed|failed|skipped|did not run)( \([0-9.]+[a-z]+\))?$' "$log" || true
if [ "$status" -ne 0 ]; then
  grep -E '(^ +location: |^test at |^ +[0-9]+\) |^ +at )' "$log" |
    grep -Eo '(src|electron|scripts|tests)/[a-zA-Z0-9_./-]+\.(mjs|tsx?|js):[0-9]+(:[0-9]+)?' | sort -u || true
  echo "::error::Check failed ($status)"
fi
exit "$status"
