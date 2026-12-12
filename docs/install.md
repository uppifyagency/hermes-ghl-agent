# Install

From an empty Ubuntu 24.04 machine to a running agent. Italian: [docs/it/install.md](it/install.md).

## Requirements

- Ubuntu 24.04, x86_64 or arm64, with systemd. Other systems: not supported (the worker locks
  need `flock` and `/proc`).
- A user that is not root and can run `sudo` (packages, `loginctl enable-linger`).
- Network access to `nodejs.org`, `github.com`, `raw.githubusercontent.com` and the Ubuntu mirrors.
- Git and read access to this repository.

## Install

```sh
git clone https://github.com/uppifyagency/hermes-ghl-agent.git ~/hermes-ghl-agent
~/hermes-ghl-agent/install/hermes-ghl-agent init
```

The first run links `~/.local/bin/hermes-ghl-agent` to that script, so later runs are
`hermes-ghl-agent init`, `hermes-ghl-agent doctor` (open a new login shell once if
`~/.local/bin` was not on `PATH` yet).

`init` asks for the language, time zone, GoHighLevel host, the service user's email, the LLM
provider and model, where briefs arrive (local folder or Google Drive) and where review
messages and alerts go (Slack, webhook or stdout). Then it:

1. Checks the OS.
2. Installs the packages in [`install/system-deps.txt`](../install/system-deps.txt), the one
   list the Dockerfile and `doctor` also use.
3. Installs Node at the version in `engine/.node-version` (official tarball, SHA-256 checked)
   into `~/.local/share/hermes-ghl-agent/`, and runs `npm ci` in `engine/` and `agent/`.
4. Writes `~/.config/hermes-ghl-agent/config.yaml` (keys: `agent/config.example.yaml`),
   `secrets.env` (variable names only) and `~/.config/ghl-engine/identity.env`, all mode 600.
5. Installs Hermes Agent from upstream at the commit pinned in
   [`agent/hermes/UPSTREAM.md`](../agent/hermes/UPSTREAM.md) (Nous Research, MIT), with
   upstream's own installer, into `~/.hermes/hermes-agent`.
6. Installs Chromium for the GoHighLevel login (Playwright, with its system libraries).
7. Renders the Hermes profile and the tick script into `~/.hermes/profiles/ghl/`.
8. Installs and starts the systemd user units `hermes-ghl-gateway.service` and
   `hermes-ghl-tick.timer` (every 5 minutes), and enables linger.

Every step checks first and changes nothing when it is done: run `init` again after you pull
or edit the config. `init` never writes a secret value and keeps credentials outside the checkout.

### Without prompts (CI, scripted installs)

```sh
~/hermes-ghl-agent/install/hermes-ghl-agent init --non-interactive --config answers.yaml
```

`answers.yaml` uses the keys of `agent/config.example.yaml`; `service_account.email` is
required. Later runs without `--config` keep the installed config.

| Flag | Effect |
|---|---|
| `--skip-hermes` | do not install Hermes (the spec author cannot run; `doctor` warns) |
| `--skip-browser` | do not install Chromium (`ghl session` cannot log in; `doctor` warns) |
| `--no-systemd` | do not install units; print the commands to start by hand |

Without a systemd user manager (containers, WSL without systemd) `init` detects it and prints
the manual alternative: run `hermes -p ghl gateway run` under tmux or screen, and add the tick
to `crontab -e`.

## After init (by hand)

1. Put the values of the variables `init` listed into `~/.config/hermes-ghl-agent/secrets.env`
   (Slack bot token, webhook URL, provider API key).
2. Without `author.key_env`: log the provider in for the profile, `hermes -p ghl model`.
3. In GoHighLevel, add the service user to every client location as an admin user.
4. Set `GHL_PASSWORD` in `~/.config/ghl-engine/identity.env` and run
   `hermes-ghl-agent login --location-id <id>` with the exact 20-character location ID.
   For manual login with a graphical display, leave the password empty and prefix the command
   with `HEADED=1`. The shared session does not authorize writes.
5. Authorize each location: `hermes-ghl-agent authorize --slug <slug> --location-id <id>`.
   It reads the location live, checks the service user and writes `clients/<slug>.env`.
   Then ratify the location in `engine/locations.allow.json` by hand: nothing writes without it.
6. Drop a client folder with its brief into the queue's `inbox/` (or Drive `01-todo/`).

## Check

```sh
hermes-ghl-agent doctor
```

One line per check: `ok`, `WARN` (a manual step is open) or `FAIL` (the agent cannot run), with
the fix. Exit 0 when nothing fails. It never prints secret values.

## Test image

```sh
docker build -t hermes-ghl-agent .
docker run --rm --network none hermes-ghl-agent        # npm test: engine, agent, skills, install
```

`install/tests/docker-ubuntu.sh` runs `init --non-interactive` in an `ubuntu:24.04` container,
then `doctor`, the offline end-to-end test and the full suite with the network cut.
