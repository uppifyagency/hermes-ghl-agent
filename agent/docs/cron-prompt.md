# The implementation turn (Hermes cron job)

The Hermes job `ghl-agent-tick` (`agent/hermes/cron/jobs.json.tmpl`) runs every five minutes
in `--no-agent` mode. Its script `ghl-agent-tick.sh` starts the deterministic runner
`agent/scripts/turno-tick.mjs`. No model conversation is opened to look at an empty queue.

The worker takes one of two slots and runs `node agent/scripts/turno.mjs prepara`: selection
barrier, source scan (Google Drive or a local folder, see `source` in `agent/config.example.yaml`),
intake, live identity and membership check, draft authorization, onboarding and inventory.
The worker holds the client lock until the end of the run: two different clients can work at
the same time, the same client never. A live barrier, two busy slots or a folder that is not
ready end the tick without calling a model. The runner alternates new intakes from the
to-do stage with eligible resumptions in the in-progress stage, and checks past deliveries in
the done stage that still lack receipts. Checkpoints and current proofs decide a resumption,
not the end of a process.

## Author and reviewer

The packet holds the full source brief, NOTE, inventory, schema and verified examples. The
author uses only file tools confined to its assigned output: no code, login, CRM, Drive or
Slack. Provider, model and reasoning come from `author` in the agent config; the turn limit is
40 by default (12 to 40 with `ENGINE_AUTHOR_MAX_TURNS`), the budget `author.author_seconds`.
The author never loads other clients' context.

The local preflight binds source, client, location and spec. A separate reviewer compares
source and spec (budget `author.review_seconds`). A malformed review, a review not bound to the
current spec, or a blocking issue prevents apply. The author starts with two persisted
attempts; two more are granted only when both saved partial checkpoints bound to the same
source with verified growth of unique workflows, four at most. A partial spec is never
applied. After a reviewer timeout the next attempt resumes the review of the spec already
written; it grants no extra attempts.

The location may be brand new. Sender, channels and integrations still to configure are
notes for the human review after the draft delivery. The flow from brief to delivery asks no
human decision. A workflow that is published, changed after our write, or not created by the
pipeline stays untouched and goes into the report. The compiler keeps requirements and
explicit placeholders; it invents no real assets and never bypasses identity, membership or
the allowlist.

## Implementation

Only after these checks does the worker run `node agent/scripts/turno.mjs implementa --client <slug>`
in the foreground: one draft implementation (setup and workflows), read-back, field-by-field
API review and the delivery document. Identity, membership and allowlist are re-read before
every mutation; no authorization is cached.

An automatic resumption after an apply was already requested uses `recover` on the same spec.
The planner re-reads ID, draft status, version and fingerprint before it reuses proofs, and
selects only missing or partial workflows with proven ownership. An uncertain POST without ID,
a foreign draft, drift or publication stay protected. Never an automatic `--adopt` or
`--publish`. A failed recovery retries by itself for the same fingerprint: 15 minutes, doubled
up to 6 hours. A changed input (code, spec, source, NOTE, access block) restarts it at once.
After 24 hours or 8 attempts the recovery stops: partial delivery of what is left if the plan
allows it, otherwise the client leaves the queue with one alert to the operator.
`touch artifacts/<slug>/recovery-force` brings the attempt forward.
`node agent/scripts/turno.mjs stato` shows state, last phase, attempts, next attempt and block
of every client.

Location status signals (`activeStatusDetails.isActive === false` or
`suspendedInfo.paused === true`) are recorded in `artifacts/<slug>/recovery-access.json`.
API or auth denials, a missing identity and unknown or corrupt records keep blocking. After
72 hours of API block the client leaves the queue with one alert and no review message.

## Delivery and notifications

Promotion to the done stage needs every current proof of the manifest, the re-read source file
and the receipts of the review notifier (channel and direct message). The review message goes
through `notify.review` (Slack Web API, a webhook or stdout), with checkpoints and
reconciliation of uncertain messages. Recipient: the technical owner named in the brief or in
NOTE, otherwise the strategic consultant, with a unique match among the Slack people. If the
recipient is missing or cannot be reached directly, the limitation shows in the review and in
the channel. A normal delivery sends no operator alert. Errors are alerted through
`notify.alerts`, once every 24 hours per client, run, state and cause.

## Verdicts

The runner reads these verdicts of `turno.mjs`; no model recites commands:
`SILENZIO` (nothing to do), `BLOCCATO` (blocked, report written), `GUASTO` (code or system
fault), `RIPRESA_RIFIUTATA` (an expected refusal of a resumption: not a fault, no alert),
`SCRIVI_SPEC` (packet ready for the author), `SPEC_ERRATO` (the authored spec failed the
preflight), `AVVIATO` (implementation started), `RIPRENDI_CONSEGNA` (a delivery to resume).

## Authorization

Putting a client folder in the to-do stage authorizes draft work. The turn verifies live ID,
company, service account and membership, then records the binding in `locations.allow.json`
and creates the client env if missing. The registry stays the boundary every mutation
re-reads. It does not authorize publication, probes or copies between locations. Never
`--publish` or automatic membership changes. Removing the assigned user after delivery is an
operator task.
