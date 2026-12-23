# Agent

[Italiano](it/agent.md) · [Docs index](README.md)

The agent (`agent/`) runs the engine without a person at the keyboard. It takes a brief
from a queue, has a model write the spec, has a second model review it, runs the engine in
draft, writes the delivery report next to the brief and sends the review message. A person
still reads the report and publishes.

![Architecture](../assets/architecture.svg)

## One turn

Hermes runs the job `ghl-agent-tick` every five minutes in `--no-agent` mode: a shell
script starts `agent/scripts/turno-tick.mjs`, and no model is called to look at an empty
queue. When a slot is free, the worker:

1. **Prepares.** Scans the source, runs intake (document conversion, identity), checks the
   service user's live identity and membership on the location, checks the allowlist,
   refreshes the inventory. Two clients can run at the same time; the same client never.
2. **Authors.** Writes the author packet (`ghl author-packet`) and has the model write the
   spec. The author can only write its one output file: no code, login, CRM, Drive or
   Slack. `ghl author-check` validates the result offline.
3. **Reviews.** A separate model compares the brief with the spec. A malformed review, a
   review not bound to the current spec, or a blocking issue prevents apply. A partial spec
   is never applied.
4. **Implements.** `ghl implement --apply`: setup, workflows as drafts, read-back, review,
   delivery report. Identity, membership and allowlist are read again before every write.
5. **Delivers.** Copies the delivery report next to the brief, moves the folder to the
   done stage, and sends the review message to the technical reviewer named in the brief
   (or the strategic consultant).

Even when the brief omits tracking, `implement --apply` prepares five fields for
UTM Source, Medium, Campaign, Term, and Content on both the contact and the opportunity. It also creates the **Vendite e
acquisizione** dashboard for location administrators. The dashboard uses HighLevel's
first attribution. Check that forms and integrations populate those fields.
The report flags missing sales stages and unexpected permissions. Stage counts show
current positions for opportunities created in the selected period.

The same run creates the sales KPIs: conversion, no-answer rate, leads without UTM, and
results per source and campaign. They come from `KPI` custom fields that four or five
`[KPI]` workflows fill in. The workflows are written as drafts, so the KPI charts stay
empty until a person publishes them, and they count only leads that arrive afterwards.
Five minutes after an opportunity is created, its UTM values are read once: from the
opportunity if it has any, otherwise from the contact.
When more than one pipeline could be the sales pipeline, the engine writes no KPI and the
delivery report says so. Details are in
[dashboard.md](../engine/knowledge/api/dashboard.md) (Italian).

If a run stops after apply started, the next turn resumes it with `ghl recover` on the same
spec. Recovery re-reads ID, draft status, version and fingerprint, and rewrites only missing
or partial workflows that this pipeline provably owns. It never adopts or publishes. It
retries after 15 minutes, doubling up to 6 hours, and gives up after 24 hours or 8
attempts with one alert. The full turn is described in
[agent/docs/cron-prompt.md](../agent/docs/cron-prompt.md).

## Adapters

**Source** (`source.kind`): where client folders arrive. Each folder moves through three
stages: to do, in progress, done.

| Kind | Stages (default names) | Needs |
|---|---|---|
| `local` | `inbox/`, `in-progress/`, `done/` under `source.local.path` | nothing |
| `drive` | `01-todo`, `02-in-progress`, `03-done` under `source.drive.root` | `rclone` with a remote named `source.drive.remote` |

**Notify**: who reads the result.

| Channel | Kinds | Body |
|---|---|---|
| `notify.review`: the delivery, for the reviewers | `slack`, `webhook`, `stdout` | webhook JSON `{"kind": "review", "text": "..."}` |
| `notify.alerts`: the operator (stuck run, failed tick, expired login) | `slack`, `webhook`, `stdout`, `hermes` | webhook JSON `{"kind": "alert", "text": "..."}` |

Slack uses the Web API with a bot token (scopes `chat:write`, `users:read`, `im:write`,
`channels:history`). `hermes` runs `hermes send --to <target>`, so alerts can reach any
platform the Hermes gateway is connected to. Alerts are sent once every 24 hours per
client, run, state and cause.

## Configuration

Copy [`agent/config.example.yaml`](../agent/config.example.yaml) to `agent/config.yaml`
(git-ignored), or point `AGENT_CONFIG` at your copy. Every key is optional. Secrets never go
in the file: a key ending in `_env` names the environment variable that holds the secret.
`agent/tests/config.test.mjs` fails if a key exists in code and not in the example, or the
other way round.

| Key | Default | Meaning |
|---|---|---|
| `workspace` | the engine directory | data root shared with the engine: `clients/`, `specs/`, `artifacts/`, `client-docs/`, `locations.allow.json` |
| `language` | `en` | language of messages people read: `en` or `it`. Documents for the CRM keep the brief's language |
| `timezone` | `UTC` | IANA time zone for dates in messages and for the cron schedule |
| `app_origin` | `app.gohighlevel.com` | GoHighLevel app host. White-label agencies put their domain here |
| `service_account.email` | none, required for intake | the GoHighLevel user the agent logs in as. Intake refuses a location where this user is not an admin member |
| `queue.started_at` | empty | ISO date-time. Done folders older than this without a checkpoint count as delivered by hand |
| `host.display` | empty | X display for a headful browser login on a VM, for example `:99` |
| `source.kind` | `local` | `local` or `drive` |
| `source.stages.todo` / `.doing` / `.done` | see Adapters | stage folder names |
| `source.drive.remote` / `.root` | `gdrive` / `""` | rclone remote and base folder |
| `source.local.path` | `queue` | directory of the three stage folders, relative to the workspace |
| `notify.review.kind` | `stdout` | `slack`, `webhook` or `stdout` |
| `notify.review.slack.channel` | empty | reviewers' channel ID (`C…`, `G…`, `D…`) |
| `notify.review.slack.token_env` | `SLACK_BOT_TOKEN` | variable that holds the bot token |
| `notify.review.slack.api_base` | `https://slack.com/api` | Slack API base URL |
| `notify.review.slack.dm` | `true` | also send a direct message to the reviewer named in the brief |
| `notify.review.webhook.url_env` | `AGENT_REVIEW_WEBHOOK_URL` | variable that holds the webhook URL |
| `notify.alerts.kind` | `stdout` | `slack`, `webhook`, `stdout` or `hermes` |
| `notify.alerts.slack.*` | as for review | channel, token variable, API base |
| `notify.alerts.webhook.url_env` | `AGENT_ALERT_WEBHOOK_URL` | variable that holds the webhook URL |
| `notify.alerts.hermes.bin` / `.profile` / `.target` | empty / `default` / required | `hermes -p <profile> send --to <target>` |
| `author.provider` / `.model` / `.reasoning` | `openai-codex` / `gpt-6.3-astra` / `medium` | the model that writes and reviews the spec, run through Hermes. Credentials stay in Hermes |
| `author.hermes_profile` / `.hermes_home` | `ghl` / `~/.hermes/profiles/ghl` | Hermes profile and its home |
| `author.python` | `/usr/bin/python3` | Python that runs `agent/scripts/hermes-file-writer.py` |
| `author.author_seconds` / `.review_seconds` | `1200` / `720` | time budgets. `ENGINE_AUTHOR_SECONDS` and `ENGINE_REVIEW_SECONDS` override them |

The author model defaults are the values of the deployment the agent was extracted from.
Any provider Hermes supports works; measure cost and quality on your own briefs before you
change it.

## Hermes

The agent runs on [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous
Research (MIT), installed from upstream at a pinned version (`v0.23.6`) and never vendored.
`node agent/scripts/hermes-render.mjs` renders the Hermes profile (seven toolsets, no MCP
servers, the skills in `agent/hermes/skills/`), `SOUL.md`, the cron job and the tick script
from your config. Setup steps: [agent/docs/hermes.md](../agent/docs/hermes.md). Pin and
license: [agent/hermes/UPSTREAM.md](../agent/hermes/UPSTREAM.md).

## What the agent never does

No publish, no adopt, no write outside the allowlisted location, no guessed type strings.
Those guards live in the engine and run on every write; the agent cannot bypass them. The
agent adds its own: a draft-only implementation command, the author confined to one output
file, a review before apply, one alert per cause every 24 hours.

## Tests

```sh
cd agent && npm ci && npm test
```

1,097 offline tests: fixtures, PATH shims and local mock servers stand in for GoHighLevel,
Drive, Slack and the model. The worker's locks need Linux, so run the full suite in Docker
(`node:26-bookworm` with `pandoc`, `poppler-utils`, `catdoc`, as a non-root user,
`--network none`). `agent/tests/e2e-offline.test.mjs` walks one fictional brief from a
local inbox to the delivery report and the review message on stdout.

## Recovering an unfinished Ask AI reserve

This distribution prepares prompts but has no Ask AI UI writer. Even with
`laneAskAi: true`, the worker leaves existing drafts and reserve receipts in place.
It does not reopen an accepted handoff to retry the UI.

For an unresolved reserve, look for `RECOVERY_LIMIT askai-ui-unavailable` and
`ripresaAskAi.riprendi: false` in the recovery output. Review each outstanding item
against its draft and recorded evidence before completing it manually. A missing
draft is not proof of completion. The worker can deliver a partial report when at
least one compiled workflow matches its recorded write, all remaining blockers
can be skipped and the apply receipt is bound to the current plan. A `wait` plan
does not authorize delivery. A zero exit code alone does not prove completion.
