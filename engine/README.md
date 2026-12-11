# GHL engine

The deterministic core of hermes-ghl-agent. It takes a client spec (JSON written from the
client's operating document) and turns it into GoHighLevel setup and workflows, written as
**drafts only**, then proves each one by reading it back from the server.

The engine has no LLM in its write path. It is a CLI (`ghl ...`) and a Node library. The
autonomous agent (`agent/`) builds on it; the engine never imports from the agent, and a
test enforces that (`tests/engine-boundary.test.mjs`).

Identifiers and most comments are Italian for now (the team's working language). The CLI
help, the top-level errors and this README are English.

## Requirements

- Node.js 20.12 or newer (`.node-version` pins the version the suite runs on).
- Linux for runs that write (`apply`, `implement --apply`): the client lock uses `flock(1)`
  and `/proc`. `plan`, `author-check` and the offline suite also run on macOS.
- `npm install` (Playwright, used only by `ghl session` to log in through a browser).

## Configure

1. Copy `clients/example.env.example` to `clients/<slug>.env`, one file per client.
2. Copy `locations.allow.example.json` to `locations.allow.json` and ratify each location
   by hand. Nothing writes without an entry here.
3. Optional: put the agent identity (login email, password, OTP mailbox) in
   `~/.config/ghl-engine/identity.env` (see `clients/identity.env.example`).

Engine-level settings (not per client) use the `ENGINE_` prefix:

| Variable | Default | Purpose |
|---|---|---|
| `ENGINE_LOGIN_PROFILE_DIR` | `~/.cache/ghl-engine/login-profile` | Chromium profile used by `ghl session` |
| `ENGINE_ANSWERER_COMMAND` | none | external LLM file writer for the Ask AI lane (`src/askai/rispondente.mjs`) |
| `ENGINE_AUTHOR_MAX_TURNS`, `ENGINE_AUTHOR_SECONDS` | 40, 1200 | author budget written into the author packet |
| `AGENT_IDENTITY_FILE` | `~/.config/ghl-engine/identity.env` | where `ghl` loads the agent identity from |

## Commands

```
ghl <command> --client <slug> [options]
```

| Command | What it does | Writes to the CRM |
|---|---|---|
| `clients` | list configured clients | no |
| `session` | capture the admin session (browser login, optional OTP mailbox) | no |
| `identity` | preflight of account, location and actor | no |
| `discover` | inventory of the location and the real trigger shapes | no |
| `propose` | recipient proposal against the inventory | no |
| `mappa` | every action and trigger the server offers, with its definition | no |
| `author-packet` | write the local packet a spec author needs | no |
| `author-check` | validate and bind an authored spec | no |
| `setup` | tags, fields, pipelines and values the workflows reference; dry-run without `--apply` | with `--apply` |
| `plan` | compile the plan | no |
| `apply` | write the workflows as drafts | yes, drafts only |
| `review` | compare the plan with the server, field by field | no |
| `deliver` | delivery document for the client | no |
| `implement` | the chain above in one command; plan only without `--apply` | with `--apply` |
| `controlla-consegna` | aftercare: what changed in the CRM after delivery | no |
| `workflow-leggi` | print one workflow of the location (`--condizioni` for branch conditions) | no |
| `learn` | local report of the learning cycle | no |

Typical run:

```
ghl discover  --client acme-dental
ghl author-packet --client acme-dental        # then write specs/acme-dental.run-<RUN>.json
ghl author-check  --client acme-dental
ghl implement --client acme-dental --spec specs/acme-dental.run-A.json            # plan only
ghl implement --client acme-dental --spec specs/acme-dental.run-A.json --apply    # drafts + read-back
```

## Safety guarantees

Each guarantee is code, and each has a test that fails if it breaks.

| Guarantee | Where | Test |
|---|---|---|
| **Draft only, no publish.** Publishing needs `allowWrite` and `allowPublish` ratified by a person; the automatic path never sets them, and `--publish` is refused. | `assertPublishAllowed` in `src/ghl/guard.mjs`; `src/run/run.mjs` | `tests/publish-gate.test.mjs`, `tests/regola-draft.test.mjs` |
| **Allowlist guard.** Every write checks method, URL, location and company against `locations.allow.json`; a missing file blocks every write. | `assertWriteAllowed`, `loadAllowlist` in `src/ghl/guard.mjs` | `tests/guard-target.test.mjs`, `tests/path-guard.test.mjs` |
| **Spec bound to its location.** A spec for one client cannot be applied to another location. | `assertSpecMatchesLocation` in `src/ghl/guard.mjs` | `tests/guard-target.test.mjs` |
| **Read-back proof by type.** After the save, each workflow and trigger is read back and compared with the plan, field by field; a `200` alone is not proof. | `src/run/review.mjs`, `src/run/run.mjs` | `tests/riletture-apply.test.mjs`, `tests/review-apply-binding.test.mjs` |
| **No guessed type strings.** A step or trigger type the registry does not know stops compilation; registered types are backed by receipts in `knowledge/`. | `src/compile/compile.mjs`, `src/compile/registro.mjs` | `tests/registro-voci.test.mjs`, `tests/vincoli-compilatore.test.mjs` |
| **Required fields.** Each action and trigger declares the minimum it needs; a step without it does not compile. No sender or recipient is invented. | `requisiti` in `src/compile/azioni/*`, `src/compile/buchi.mjs` | `tests/compile-partial.test.mjs`, `tests/ambiguous-recipient.test.mjs` |
| **One writer per client.** `apply` takes the client lock and refuses while maintenance holds the barrier. | `src/run/run-lock.mjs`, `src/run/locks.mjs` | `tests/run-lock.test.mjs`, `tests/lock-interface.test.mjs` |

The `Lock` interface in `src/run/locks.mjs` (`run`, `read`, `alive`) lets an embedding
application supply its own lock; `fileLock(root)` is the default.

## Tests

```
npm test
```

The suite is offline: it never calls GoHighLevel. It unsets `GHL_*` variables and resolves
`TMPDIR` to its real path (macOS `/var` is a symlink). Tests that take the real client lock
are skipped on non-Linux hosts; run the full suite on Linux, for example:

```
docker run --rm -v "$PWD":/src:ro node:26-bookworm sh -c 'cp -r /src /e && cd /e && sh scripts/test.sh'
```

Two Ask AI capture tests need a local Chrome (`npx playwright install chromium`); they are
skipped without one.
