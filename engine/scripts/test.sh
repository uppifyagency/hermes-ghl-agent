#!/bin/sh
# Offline suite. Never calls GoHighLevel: tests run against fixtures and fakes.
#
# - git exports GIT_DIR/GIT_INDEX_FILE to hooks: a test that runs git in a scratch dir would
#   inherit them and write into the real repo, so they are unset.
# - GHL_* variables from an operator shell would change behaviour, so they are unset too.
# - On macOS os.tmpdir() is a symlink (/var -> /private/var): tests comparing paths would see
#   two names for one folder. The real path makes them agree; on Linux nothing changes.
set -e
TMPDIR=$(cd "${TMPDIR:-/tmp}" && pwd -P)
export TMPDIR
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$ROOT"
ghl_env=$(env | sed -n -e 's/^\(GHL_[A-Za-z0-9_]*\)=.*/-u \1/p' -e 's/^\(HERMES_[A-Za-z0-9_]*\)=.*/-u \1/p')
[ $# -gt 0 ] || set -- tests/*.test.mjs
# shellcheck disable=SC2086
exec env -u GIT_DIR -u GIT_INDEX_FILE -u GIT_WORK_TREE -u GIT_PREFIX -u GIT_CONFIG_PARAMETERS -u GIT_CONFIG_COUNT $ghl_env node --experimental-vm-modules --test --test-reporter=tap "$@"
