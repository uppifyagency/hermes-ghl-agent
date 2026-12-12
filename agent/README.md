# agent/

The autonomous layer on top of the engine: it takes a strategic brief from a queue, has a
model write the CRM spec, runs the engine in draft, delivers the report next to the brief and
tells the reviewers.

```
queue (Drive or a local folder)
  01 todo ──► intake ──► 02 in progress ──► author (Hermes) ──► review ──► engine implement (draft)
                                                                              │
  03 done ◄── delivery report + review message (Slack / webhook / stdout) ◄──┘
```

## Layout

| Path | What |
|---|---|
| `scripts/turno-tick.mjs` | the cron entry: starts a worker when a slot is free |
| `scripts/turno-worker.mjs`, `scripts/turno.mjs` | one turn: prepare, author, implement, deliver, recover |
| `scripts/authoring.mjs build` | run the spec author by hand for one client |
| `scripts/hermes-render.mjs` | render the Hermes profile and cron job from the config |
| `src/turno/`, `src/intake/` | the worker's state machine, intake and delivery logic |
| `src/adapters/` | source (Drive, local folder) and notify (Slack, webhook, stdout, Hermes send) |
| `src/config.mjs`, `config.example.yaml` | the only place for operator choices |
| `src/i18n.mjs` | review and alert texts, English and Italian |
| `hermes/` | profile and cron templates, skills, `UPSTREAM.md` |
| `docs/` | `hermes.md` (setup), `cron-prompt.md` (the turn), `turno-worker.md` (operations, Italian) |

## Rules

- The agent imports the engine only as `@hermes-ghl-agent/engine` (`engine/index.mjs`) or runs
  the `ghl` CLI. The engine never imports the agent. `tests/agent-boundary.test.mjs` and
  `engine/tests/engine-boundary.test.mjs` enforce both directions.
- Every operator choice is in `agent/config.yaml` (git-ignored). Secrets are environment
  variables named in the config, never values in it.
- The engine's guards (draft only, no publish, allowlist, read-back proof, no guessed type
  strings, required fields) are code in the engine; the agent never bypasses them.

## Tests

```sh
cd agent && npm ci && npm test
```

The suite is offline: fixtures, PATH shims and local mock servers stand in for GoHighLevel,
Drive, Slack and the model. The worker locks use `flock` and `/proc`, so the CLI tests skip
on macOS; run the full suite in the repository's Docker image (system packages from
`install/system-deps.txt`, non-root user): `docker build -t hermes-ghl-agent . && docker run
--rm --network none hermes-ghl-agent`.
`tests/e2e-offline.test.mjs` walks one fictional brief from a local inbox to the delivery and
the stdout review message.
