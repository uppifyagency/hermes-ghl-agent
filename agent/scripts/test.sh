#!/bin/sh
# Offline suite of the agent. Never calls GoHighLevel, Drive, Slack or a model: tests use
# fixtures, PATH shims and local mock servers.
#
# - AGENT_CONFIG points at tests/fixtures/agent-config.yaml: an operator's agent/config.yaml
#   must not change what the tests see. The suite's language is Italian because most fixtures
#   assert the Italian texts; tests/i18n.test.mjs checks English.
# - GHL_*, HERMES_*, AGENT_* and ENGINE_* variables from an operator shell are unset.
# - On macOS os.tmpdir() is a symlink (/var -> /private/var): the real path keeps comparisons honest.
set -e
TMPDIR=$(cd "${TMPDIR:-/tmp}" && pwd -P)
export TMPDIR
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$ROOT"
drop=$(env | sed -n -e 's/^\(GHL_[A-Za-z0-9_]*\)=.*/-u \1/p' -e 's/^\(HERMES_[A-Za-z0-9_]*\)=.*/-u \1/p' -e 's/^\(AGENT_[A-Za-z0-9_]*\)=.*/-u \1/p' -e 's/^\(ENGINE_[A-Za-z0-9_]*\)=.*/-u \1/p')
[ $# -gt 0 ] || set -- tests/*.test.mjs
# shellcheck disable=SC2086
exec env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u GIT_PREFIX -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT $drop \
  AGENT_CONFIG="$ROOT/tests/fixtures/agent-config.yaml" node --test --test-reporter=tap "$@"
