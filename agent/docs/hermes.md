# Running the agent on Hermes

The agent is a set of Node scripts plus a Hermes profile. Hermes schedules the tick and runs
the spec author and reviewer; everything else is deterministic code. Pinned version, upstream
URL and license: `agent/hermes/UPSTREAM.md`.

## Prerequisites

`install/hermes-ghl-agent init` does all of this on Ubuntu 24.04 (see `docs/install.md`); the
steps below are what it does, for a manual setup.

- Node at the version in `engine/.node-version`, and `npm ci` in `engine/` and `agent/`.
- Hermes Agent at the pinned commit, with a model provider logged in for the profile
  (`author.provider` in the config; no key is stored in this repository).
- For the Drive source: an rclone remote named as `source.drive.remote`.
- The system packages in `install/system-deps.txt` (document converters, `flock`, `prlimit`,
  rclone, ...). The locks are Linux-only.

## Setup

1. Copy `agent/config.example.yaml` to `agent/config.yaml` and fill it. Every key is
   documented there; secrets are named by environment variable (`*_env` keys), never written.
2. Render the Hermes files:

   ```sh
   node agent/scripts/hermes-render.mjs --dry-run          # print what would be written
   node agent/scripts/hermes-render.mjs --out ~/.hermes/profiles/ghl
   ```

   This writes the profile `config.yaml` (seven toolsets, no MCP servers, the skills in
   `agent/hermes/skills/`), `SOUL.md`, `cron/jobs.json` (only when absent) and
   `scripts/ghl-agent-tick.sh`.
3. If the profile already has a job store, add the job with the Hermes CLI using the fields of
   `agent/hermes/cron/jobs.json.tmpl`: a `no_agent` script job every five minutes.
   `init` does not use the Hermes job: it renders with `--no-cron-job` and runs the same tick
   script from the systemd timer `hermes-ghl-tick.timer` (or crontab without systemd), so the
   tick does not depend on the gateway being up. Use one scheduler, not both.
4. Run one tick by hand, `sh ~/.hermes/profiles/ghl/scripts/ghl-agent-tick.sh`, and read the
   worker log under `<workspace>/artifacts/turni/`.

## Optional: a VM with a virtual display

None of this is required on a desktop or when the browser login runs headless.

- **Virtual display.** The session login can need a headful browser. On a VM without a screen
  run Xvfb (or a VNC server) on a display such as `:99` and set `host.display: ":99"`; the
  rendered tick script then exports `DISPLAY`. Leave `host.display` empty otherwise.
- **VNC.** To watch or complete a login by hand, point a VNC server at the same display and
  connect through an SSH tunnel. Nothing in the agent depends on it.
- **Terminal.** A desktop terminal on the display (for example xfce4-terminal) is only a
  convenience for the operator; the agent never opens one.

## What the agent never does

No publish, no adopt, no write outside the allowlisted location, no guessed type strings: those
guards live in the engine and run on every mutation. The agent's own guards: draft-only
implementation command, the author confined to one output file, review before apply, one
alert per cause every 24 hours.
