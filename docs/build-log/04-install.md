# 04 — Installation

From an empty Ubuntu 24.04 machine to a working agent with one command:
`install/hermes-ghl-agent init`. Tested only in Docker on a Mac (no VM, no cloud, no live
GoHighLevel / Drive / Slack / LLM call).

## The coordinator's finding, reproduced

`verify-pr.sh <checkout> agent` (plain `node:26-bookworm`, user `node`, network cut) on this
branch before any change: **1067/1097, 28 fail, 2 skipped** (measured). Causes:

- **27 tests:** the intake's converters are missing in the plain image: `pdfinfo`/`pdftotext`
  (poppler-utils), `catdoc`, `pandoc`, all run through `prlimit`. Found by grepping every
  literal `spawn`/`exec`/`execFile` and the intake's `command(...)` in `agent/` and `engine/`.
- **runBounded group kill** (the coordinator's run, `pr3-agent-tap.txt`, line 206 of the test):
  the grandchild "still exists" 150 ms after the group SIGKILL. Cause, proven with a probe in
  the same image: the container's PID 1 is `sleep`, which never reaps; the killed grandchild is
  reparented to it and stays a **zombie** (`/proc/<pid>/stat` state `Z`, ppid 1), and
  `kill(pid, 0)` succeeds on a zombie. With `docker run --init` it is gone. `runBounded` was
  right; the test's liveness probe was not. My own run of the same script passed this test
  once, so it is timing-dependent.
- **1 more in my run only:** `git check-ignore` exits 128 because the copied worktree's `.git`
  is a file pointing at a host path. Not a product bug; the image and the installer run in a
  real repository (`git init` in the Dockerfile, a clone on a host).

## What is in the PR

- `install/system-deps.txt`: the one list of system packages (package, commands, user).
  Read by the `Dockerfile`, by `init` (apt) and by `doctor` (dpkg + `command -v`); the docs
  link it. `install/tests/system-deps.test.mjs` fails when code starts a program no line
  provides (proven: deleting the `catdoc` line turns it red, naming
  `agent/src/intake/document-identity.mjs`).
- `Dockerfile`: `node:26.7.0-bookworm-slim` (= `engine/.node-version`, checked by a test),
  the list, `tini` as PID 1, `npm ci`, runs `npm test` as user `node`.
- Root `package.json` + `scripts/test.sh`: `npm test` runs engine, agent, skills and install
  suites, one summary line each, failing names, total; TAP in `$TEST_LOG_DIR`.
- `install/hermes-ghl-agent` (POSIX sh): OS check, apt packages, Node from the official
  tarball (SHA-256 against `SHASUMS256.txt`) into `~/.local/share/hermes-ghl-agent/`, `npm ci`
  only when `package-lock.json` changed (stamp file), link `~/.local/bin/hermes-ghl-agent`,
  then `install/lib/main.mjs`.
- `install/lib/main.mjs` `init`: prompts (or `--non-interactive --config`), config at
  `~/.config/hermes-ghl-agent/config.yaml`, `secrets.env` (names only), engine
  `identity.env` (GHL_EMAIL + empty GHL_PASSWORD), all 600; local queue folders; Hermes from
  upstream; Chromium; Hermes profile render; systemd user units + linger; state file; next
  manual steps. `doctor` (`install/lib/doctor.mjs`), `authorize` (wraps
  `agent/scripts/resolve-client.mjs --location-id`).
- `install/tests/`: unit and init tests (12, in `npm test`); `docker-ubuntu.sh` and
  `docker-ubuntu-systemd.sh` (Docker e2e, not in `npm test`).
- Agent: `author.key_env` (variable name of the provider key; empty = Hermes login),
  `hermes-render.mjs --no-cron-job`; the runBounded test treats a zombie as dead.
- `docs/install.md`, `docs/it/install.md`; README quickstarts made exact (clone + path for the
  first run); `docs/it/README.md` links the Italian page.

## Decisions

1. **Hermes from upstream, not stubbed.** `init` downloads `scripts/install.sh` from
   `raw.githubusercontent.com` **at the pinned commit** (read from `agent/hermes/UPSTREAM.md`,
   the only place the pin is written) and runs it with `--commit <sha> --non-interactive
   --skip-browser --skip-computer-use`. Upstream's installer brings its own Python 3.14, uv,
   Node, ripgrep. `--skip-hermes` exists for CI and doctor reports it as WARN.
2. **`libatomic1`** is in the list: Hermes's bundled Node (and the official Node tarball)
   fail on a minimal Ubuntu without it (seen in the first container attempt).
3. **One scheduler for the tick: the systemd timer.** Hermes runs cron jobs inside its
   gateway. The tick is a `no_agent` script, so `init` renders the profile with
   `--no-cron-job` and runs the same rendered `ghl-agent-tick.sh` from
   `hermes-ghl-tick.timer` (every 5 min): the tick does not depend on the gateway being up.
   `KillMode=process` so the detached worker outlives the oneshot (verified: journald says the
   worker "remains running after unit stopped", `Result=success`).
4. **Gateway unit** runs `hermes -p ghl gateway run --replace` (upstream's help: "useful for
   systemd") with `Restart=always`, because Hermes exits 0 to hand restarts to its supervisor.
5. **Config outside the repo** (`~/.config/hermes-ghl-agent/`), `AGENT_CONFIG` exported by the
   rendered tick script and the units. The workspace stays the engine directory (01: the
   engine's data root is fixed); the local queue defaults to `~/hermes-ghl-agent-queue`.
6. **Secrets:** init never asks for or writes a value. It lists the needed names
   (`author.key_env`, Slack token, webhook URLs) in `secrets.env` (600, loaded by the units)
   and keeps existing lines. Doctor fails on an empty needed name and never prints values.
7. **No systemd** (containers, WSL): `systemctl --user show-environment` fails, init prints
   the manual alternative (gateway under tmux, crontab line); doctor WARNs with the same lines.
8. **Idempotence** is per step: check first, write only when the content differs. Proven by a
   second `init` in the container that prints no `installed`/`written` line, and by a unit
   test that snapshots every file across two runs.
9. **OS gate:** Ubuntu 24.04 only; `HERMES_GHL_ALLOW_OS=1` lets another Debian-family system
   try. init refuses to run as root (`HERMES_GHL_ALLOW_ROOT=1` overrides).

10. The interactive queue defaults outside the clone. Git and Docker also ignore
    the old queue and engine data. The Ubuntu scripts copy only committed files with
    `git archive HEAD`. A Docker build with fictional files under both queues,
    client-docs, specs and the allowlist checks the exclusions.

## How verified

Initial measurements on Docker Desktop, arm64, before the final rebase and the extra exclusion test. The PR reports the final HEAD separately.

| Run | Tests | Pass | Fail | Skipped |
|---|---|---|---|---|
| Baseline `verify-pr.sh` agent, plain `node:26-bookworm` | 1097 | 1067 | 28 | 2 |
| `Dockerfile` image, `--network none`: engine / agent / skills / install | 3155 | 3149 | 0 | 6 |
| `ubuntu:24.04` after `init` (real Hermes + Chromium), network cut, `npm test` | 3155 | 3153 | 0 | 2 |

- `install/tests/docker-ubuntu.sh` (no systemd in the container): init with real Hermes
  v0.23.6 (`a6d60eda`) and Chromium; second init changes nothing; network cut; `doctor`
  0 fail, 5 warn, 11 ok; the offline e2e (local inbox -> stub author -> engine offline check -> delivery ->
  stdout) 1/1; full suite as above. In this image the 4 engine Chrome tests run (Chromium is
  installed); the 2 agent skips need a real client document or real run artifacts.
- `install/tests/docker-ubuntu-systemd.sh` (systemd as PID 1, privileged container):
  init with `--skip-hermes --skip-browser`, timer enabled and active, one tick through
  systemd `Result=success`, doctor (network cut, `hermes-ghl-agent` by name via the link)
  0 fail, 6 warn, 10 ok.
- runBounded fix: passes under a `sleep` PID 1; mutating `runBounded` to signal only the child
  PID (not the group) makes it fail.
- `node scripts/check-links.mjs` (no `--allow`): 0 broken. `leak-scan.sh`: OK.

## NOT done

- **No real VM.** Real Ubuntu VM testing is reserved for the operator. In Docker the gateway unit was never started
  (systemd run skipped Hermes; the Hermes run had no systemd), so `gateway run --replace`
  under systemd and linger after a real logout are untested.
- **x86_64 not run:** Docker on this Mac is arm64; the x64 Node tarball path is the same code.
- First login and authorization were not run live. The new `login --location-id`
  only bootstraps the shared session. Manual `authorize` uses the exact-ID resolver
  without an inbox receipt. The operator must ratify the proposed entry.
- LLM login cannot be checked offline: doctor WARNs and names `hermes -p ghl model`.
- Upstream's install script is fetched over HTTPS from the pinned commit but not checked
  against a hash we store; Node's tarball is checked only against `SHASUMS256.txt` from the
  same origin (no GPG).
- `raw.githubusercontent.com` answered 429 once during the trials; init retries 5 times.
