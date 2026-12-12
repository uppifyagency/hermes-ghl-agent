#!/bin/sh
# The install, proven in a fresh ubuntu:24.04 container (no VM, no cloud):
#
#   sh install/tests/docker-ubuntu.sh [log-dir]
#
# 1. A non-root user with sudo runs `init --non-interactive` with fictional answers. The network
#    is on: apt, nodejs.org and the Hermes upstream installer need it.
# 2. `init` again: the second run must change nothing.
# 3. The network is cut. `doctor` must exit 0; the offline end-to-end test and the full suite
#    (engine, agent, skills, install) run with the installed Node.
# The container has no systemd: init must detect it and print the manual alternative.
# SKIP_HERMES=1 / SKIP_BROWSER=1 pass --skip-hermes / --skip-browser (faster, less proven).
set -eu
REPO=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
LOGS=${1:-$(mktemp -d "${TMPDIR:-/tmp}/hga-ubuntu.XXXXXX")}
mkdir -p "$LOGS"
NAME=hga-ubuntu-$$
FLAGS=""
[ "${SKIP_HERMES:-}" = 1 ] && FLAGS="$FLAGS --skip-hermes"
[ "${SKIP_BROWSER:-}" = 1 ] && FLAGS="$FLAGS --skip-browser"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
as_op() { docker exec -u op -w /home/op/hermes-ghl-agent "$NAME" bash -lc "$1"; }
phase() { printf '\n### %s\n' "$1"; }

phase "container ubuntu:24.04 ($NAME), logs in $LOGS"
docker run -d --init --name "$NAME" ubuntu:24.04 sleep infinity >/dev/null
# The base image has no sudo; a real server has it. The operator is a normal user with sudo.
docker exec "$NAME" sh -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sudo git >/dev/null \
  && useradd -m -s /bin/bash op && echo "op ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/op'
# The checkout: the working tree without node_modules, as a fresh git repository (a clone).
# Only committed files enter the test machine, never operator data from the checkout.
docker exec "$NAME" install -d -o op -g op /home/op/hermes-ghl-agent
git -C "$REPO" archive HEAD | docker exec -i -u op "$NAME" tar -xf - -C /home/op/hermes-ghl-agent
as_op 'git init -q && git add -A && git -c user.email=op@localhost -c user.name=op commit -qm checkout'

phase "init --non-interactive$FLAGS (network on)"
as_op "install/hermes-ghl-agent init --non-interactive --config install/tests/fixtures/answers.ci.yaml$FLAGS" > "$LOGS/init-1.log" 2>&1 \
  || { tail -40 "$LOGS/init-1.log"; exit 1; }
grep -E '^(== |ok|installed|written|skipped|no systemd|  |[0-9]+\. )' "$LOGS/init-1.log" | grep -v '%' | tail -45

phase "init again: nothing to change"
as_op "install/hermes-ghl-agent init --non-interactive$FLAGS" > "$LOGS/init-2.log" 2>&1 || { tail -40 "$LOGS/init-2.log"; exit 1; }
if grep -E '^(installed|written)' "$LOGS/init-2.log"; then echo "second run changed something"; exit 1; fi
grep -c '^ok' "$LOGS/init-2.log" | sed 's/^/ok lines: /'

phase "network cut"
docker network disconnect bridge "$NAME"
as_op 'curl -sS -m 5 https://nodejs.org >/dev/null 2>&1 && echo "network still up" && exit 1 || echo "no network"'

phase "doctor"
as_op 'hermes-ghl-agent doctor' > "$LOGS/doctor.log" 2>&1 || { cat "$LOGS/doctor.log"; exit 1; }
cat "$LOGS/doctor.log"

NODE='PATH=$(ls -d ~/.local/share/hermes-ghl-agent/node-v*/bin):$PATH'
phase "offline end-to-end (local inbox -> stub author -> engine check -> delivery -> stdout)"
as_op "$NODE; cd agent && sh scripts/test.sh tests/e2e-offline.test.mjs" > "$LOGS/e2e.tap" 2>&1 || { tail -60 "$LOGS/e2e.tap"; exit 1; }
grep -E '^(ok|not ok)|^# (tests|pass|fail)' "$LOGS/e2e.tap"

phase "full suite with the installed Node"
as_op "$NODE; TEST_LOG_DIR=/tmp/tap npm test" > "$LOGS/npm-test.log" 2>&1 || { cat "$LOGS/npm-test.log"; exit 1; }
cat "$LOGS/npm-test.log"
echo "UBUNTU-E2E: OK"
