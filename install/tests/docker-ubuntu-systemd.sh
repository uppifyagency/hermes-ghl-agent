#!/bin/sh
# The systemd part of init, in an ubuntu:24.04 container booted with systemd as PID 1:
#
#   sh install/tests/docker-ubuntu-systemd.sh [log-dir]
#
# init runs with --skip-hermes --skip-browser (docker-ubuntu.sh proves those steps): this run
# proves systemd detection, the user units, `enable --now` of the tick timer, linger, a tick
# that runs through systemd, and doctor reading the unit state. Needs a privileged container.
set -eu
REPO=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd -P)
LOGS=${1:-$(mktemp -d "${TMPDIR:-/tmp}/hga-systemd.XXXXXX")}
mkdir -p "$LOGS"
NAME=hga-systemd-$$
IMAGE=hga-ubuntu-systemd:24.04

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT
USER_ENV='XDG_RUNTIME_DIR=/run/user/1000 DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus'
as_op() { docker exec -u op -w /home/op/hermes-ghl-agent "$NAME" env $USER_ENV bash -lc "$1"; }
phase() { printf '\n### %s\n' "$1"; }

phase "image $IMAGE (ubuntu:24.04 + systemd), logs in $LOGS"
printf 'FROM ubuntu:24.04\nRUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq systemd systemd-sysv dbus dbus-user-session sudo git >/dev/null \\\n && useradd -m -s /bin/bash -u 1000 op 2>/dev/null || { userdel -r ubuntu; useradd -m -s /bin/bash -u 1000 op; }\nRUN echo "op ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/op\nCMD ["/sbin/init"]\n' \
  | docker build -q -t "$IMAGE" - >/dev/null
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw "$IMAGE" >/dev/null
docker exec "$NAME" sh -c 'for i in $(seq 60); do systemctl is-system-running 2>/dev/null | grep -qE "running|degraded" && exit 0; sleep 1; done; exit 1'
# Only committed files enter the test machine, never operator data from the checkout.
docker exec "$NAME" install -d -o op -g op /home/op/hermes-ghl-agent
git -C "$REPO" archive HEAD | docker exec -i -u op "$NAME" tar -xf - -C /home/op/hermes-ghl-agent
as_op 'git init -q && git add -A && git -c user.email=op@localhost -c user.name=op commit -qm checkout'
# A login session would start the user manager; here linger does (init must notice it is on).
docker exec "$NAME" sh -c 'loginctl enable-linger op; for i in $(seq 30); do [ -S /run/user/1000/bus ] && exit 0; sleep 1; done; exit 1'

phase "init --non-interactive --skip-hermes --skip-browser (network on)"
as_op 'install/hermes-ghl-agent init --non-interactive --config install/tests/fixtures/answers.ci.yaml --skip-hermes --skip-browser' > "$LOGS/init.log" 2>&1 \
  || { tail -40 "$LOGS/init.log"; exit 1; }
sed -n '/== Services/,/== Next/p' "$LOGS/init.log"

docker network disconnect bridge "$NAME"
phase "units"
as_op 'systemctl --user list-timers hermes-ghl-tick.timer --all --no-pager; systemctl --user is-enabled hermes-ghl-tick.timer; systemctl --user is-active hermes-ghl-tick.timer'

phase "one tick through systemd"
as_op 'systemctl --user start hermes-ghl-tick.service; systemctl --user show hermes-ghl-tick.service -p Result -p ExecMainStatus; journalctl --user -u hermes-ghl-tick.service --no-pager -n 15 2>/dev/null || true'
as_op 'systemctl --user show hermes-ghl-tick.service -p Result | grep -q "Result=success"'

phase "doctor (network cut)"
as_op 'hermes-ghl-agent doctor' > "$LOGS/doctor.log" 2>&1 || { cat "$LOGS/doctor.log"; exit 1; }
cat "$LOGS/doctor.log"
grep -q '^\[ ok \] hermes-ghl-tick.timer' "$LOGS/doctor.log"
echo "UBUNTU-SYSTEMD-E2E: OK"
