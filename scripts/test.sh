#!/bin/sh
# Every offline suite of the repository: engine, agent, skills, installer. `npm test` runs this.
#
#   sh scripts/test.sh                # all suites
#   sh scripts/test.sh engine agent   # some of them
#
# Each suite writes its TAP to $TEST_LOG_DIR/<suite>.tap (default: a fresh temporary directory);
# this script prints one summary line per suite, the failing test names, and a total. Exit 1
# when any test fails. The suites set their own environment (see each scripts/test.sh).
# The full run needs Linux: the worker locks use flock and /proc. Reference run: the Dockerfile.
set -u
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
LOGS=${TEST_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/hermes-ghl-agent-test.XXXXXX")}
mkdir -p "$LOGS"

run_suite() {
  case "$1" in
    engine) (cd "$ROOT/engine" && sh scripts/test.sh) ;;
    agent) (cd "$ROOT/agent" && sh scripts/test.sh) ;;
    skills) (cd "$ROOT" && node --test --test-reporter=tap skills/*/test/*.test.mjs) ;;
    install) (cd "$ROOT" && node --test --test-reporter=tap install/tests/*.test.mjs) ;;
    *) echo "unknown suite: $1 (engine, agent, skills, install)" >&2; return 64 ;;
  esac
}

count() { sed -n "s/^# $1 \([0-9]*\)$/\1/p" "$2" | tail -n 1; }

[ $# -gt 0 ] || set -- engine agent skills install
total=0 pass=0 fail=0 skipped=0 status=0
for suite in "$@"; do
  tap="$LOGS/$suite.tap"
  run_suite "$suite" > "$tap" 2>&1
  code=$?
  t=$(count tests "$tap"); p=$(count pass "$tap"); f=$(count fail "$tap"); s=$(count skipped "$tap")
  if [ -z "$t" ]; then
    echo "$suite: no TAP summary (exit $code), see $tap"
    status=1
    continue
  fi
  printf '%-8s tests %5d  pass %5d  fail %3d  skipped %3d\n' "$suite" "$t" "$p" "$f" "$s"
  grep '^not ok' "$tap" | sed 's/^/  /'
  total=$((total + t)) pass=$((pass + p)) fail=$((fail + f)) skipped=$((skipped + s))
  [ "$code" -eq 0 ] && [ "$f" -eq 0 ] || status=1
done
printf '%-8s tests %5d  pass %5d  fail %3d  skipped %3d\n' total "$total" "$pass" "$fail" "$skipped"
echo "TAP logs: $LOGS"
exit $status
