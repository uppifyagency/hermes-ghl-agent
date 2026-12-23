<p align="center">
  <img src="assets/hero.svg" alt="Hermes GHL Agent: a requirements meeting becomes a brief, the brief becomes a compiled spec, the spec becomes a GoHighLevel CRM written as drafts and read back from the server." width="100%">
</p>

<p align="center">
  <b>English</b> · <a href="README.it.md">Italiano</a> ·
  <a href="docs/README.md">Docs</a> ·
  <a href="docs/install.md">Install</a> ·
  <a href="site/index.html">Landing page</a>
</p>

# Hermes GHL Agent

Hermes GHL Agent takes a client's requirements meeting or document and configures their
GoHighLevel CRM from it: pipelines, tags, custom fields, calendars, forms and workflows. It
writes everything as a **draft**. It reads each object back from the server and compares it
with the plan, type by type and field by field. A person reads the delivery report and then
publishes. A deterministic compiler sits between the model and your CRM: the model writes a
spec, and the compiler refuses any step it cannot prove.

Built for GoHighLevel partner agencies. The source is public to read. Use is reserved to partners under a written agreement ([LICENSE](LICENSE)).

## How it works

<p align="center"><img src="assets/pipeline.svg" alt="The seven engine stages: discover, author, setup, plan, apply with the PUT, auto-save, commit and read-back loop, review, deliver; then aftercare." width="100%"></p>

1. **Meeting to brief.** The [`meeting-to-brief`](skills/meeting-to-brief/SKILL.md) skill
   turns a transcript or notes into a strategic brief. Every action carries the timestamp
   where the client said it (`[@12:40]`). Every fact the meeting did not give becomes a
   question in **To confirm**. A checker (`check-brief.mjs`) rejects a brief with an
   action that has no source reference.
2. **Brief to spec.** A model writes the spec JSON from the brief, using the author packet
   the engine prepares (`ghl author-packet`). `ghl author-check` validates it offline
   against the location's inventory.
3. **Spec to CRM.** The engine runs setup, plan, apply, review and deliver
   (`ghl implement`). Apply saves each workflow with `PUT` → `auto-save` →
   `commit-auto-save`, then reads it back. A `200` response is not proof.
4. **Delivery.** The report lists what was written, what was verified, what needs a
   person (a manual checklist), and what the run could not verify.
5. **Aftercare.** `ghl controlla-consegna` compares the delivery receipt with the CRM as it
   is now: workflows edited or deleted, fields changed, conditions that no longer match.
   It only reads.

## What makes it different

Many GoHighLevel automation repositories ship snapshot templates, or code that sends type
strings someone guessed from the browser. This one compiles a spec, checks it, and proves
the result.

| | |
|---|---|
| **A compiler with gates** | Each stage is a gate. If a stage fails, the chain stops and says what to do (`engine/src/run/implement.mjs`). |
| **Required-field checks** | Each action and trigger declares the minimum it needs. A step without it does not compile, and no sender or recipient is invented. |
| **No guessed type strings** | The registry knows 73 action types and 23 trigger types. An unknown type stops compilation. 72 of the 73 actions and 22 of the 23 triggers are backed by our own write receipts in `engine/knowledge/` ([build log 01](docs/build-log/01-engine.md)). |
| **Read-back proof** | Every workflow and trigger is read back from the server and compared with the plan, field by field. |
| **Re-run gate** | A second run never rewrites a published workflow, or one this pipeline did not write, unless a person passes an explicit flag (`decidiRiscrittura` in `engine/src/run/rirun.mjs`). |
| **Allowlist per location** | No write leaves the engine unless the location is ratified by hand in `locations.allow.json`. |
| **Aftercare** | After delivery, a read-only check reports what changed in the CRM. |
| **Offline test suite** | The initial build recorded The initial build recorded 3,144 offline tests: 2,031 engine, 1,097 agent, 16 meeting-to-brief ([build log 03](docs/build-log/03-agent.md), [02](docs/build-log/02-meeting-to-brief.md)). |
| **An autonomous agent** | A worker on [Hermes Agent](https://github.com/NousResearch/hermes-agent) takes briefs from a queue, runs the engine and posts the review message. |

## Safety guarantees

<p align="center"><img src="assets/safety.svg" alt="Eight gates in order: required fields, no guessed type strings, spec bound to its location, allowlist guard, one writer per client, re-run gate, draft only, read-back proof." width="100%"></p>

Each guarantee is code, and each has a test that fails if it breaks. The full table, with
the file and the test for each guarantee, is in [engine/README.md](engine/README.md#safety-guarantees).

- **Draft only.** `--publish` is refused. Publishing needs `allowWrite` and `allowPublish`
  ratified by a person in the allowlist, and the automatic path never sets them.
- **Allowlist guard.** Every write checks method, URL, location and company. If the
  allowlist file is missing, every write is blocked.
- **Spec bound to its location.** A spec for one client cannot be applied to another
  location.
- **Read-back proof by type.** After the save, the engine reads each object back and
  compares it with the plan.
- **No guessed type strings, required fields.** See the table above.
- **One writer per client.** Apply takes the client lock and refuses while maintenance
  holds the barrier.
- **Re-run gate.** Published, foreign or re-created workflows stop the run.

## Three ways to use it

<p align="center"><img src="assets/architecture.svg" alt="Architecture: Hermes schedules the agent; the agent takes briefs from Drive or a local folder, runs the engine and notifies through Slack, a webhook or stdout; the engine writes drafts to GoHighLevel and reads them back." width="100%"></p>

**1. CLI.** Run each stage by hand and read every artifact.

```sh
ghl discover      --client acme-dental
ghl author-packet --client acme-dental   # a person or a model writes the spec
ghl author-check  --client acme-dental
ghl implement     --client acme-dental --spec specs/acme-dental.run-A.json           # plan only
ghl implement     --client acme-dental --spec specs/acme-dental.run-A.json --apply   # drafts + read-back
```

**2. Node library.** Embed the compiler in your own tools.

```js
import { preflightSpec, compile } from '@hermes-ghl-agent/engine/compile';

const problems = preflightSpec(spec);              // string[], offline
const { plan, errors, manual, unverified } = compile(spec, inventory);
```

**3. Autonomous agent.** Drop a brief in a Google Drive folder or a local `inbox/`. The
worker, scheduled by Hermes every five minutes, authors the spec, has it reviewed, runs the
engine in draft, writes the delivery report next to the brief and posts the review message
to Slack, a webhook or stdout. See [docs/agent.md](docs/agent.md).

## Quickstart

On Ubuntu 24.04, as the user that will run the agent:

```sh
git clone https://github.com/uppifyagency/hermes-ghl-agent.git ~/hermes-ghl-agent
~/hermes-ghl-agent/install/hermes-ghl-agent init     # later runs: hermes-ghl-agent init
~/.local/bin/hermes-ghl-agent doctor
```

Requirements, the manual steps after `init`, and `doctor` are in **[docs/install.md](docs/install.md)**.

## Limits

Read this before you buy, deploy or promise anything to a client.

- **Internal API, not the public API.** The engine uses GoHighLevel's internal web-app API
  with the admin session of a service user (captured by `ghl session` through a browser
  login). It does not use the public OAuth API. A change in the GoHighLevel web app can
  break a stage until the engine is updated.
- **Linux only for writes.** The client lock needs `flock(1)` and `/proc`. On macOS you can
  run `plan`, `author-check` and the offline suite, not `apply`.
- **Never publishes.** The output is drafts and a report. A person publishes.
- **Ask AI lane not shipped.** The GoHighLevel Ask AI UI lane was left out of the engine.
  A recovery plan that picks `resume_askai` fails with "unknown command"
  ([build log 03](docs/build-log/03-agent.md)).
- **meeting-to-brief is not measured on real meetings.** The fixtures prove the format and
  the checker, not the quality of the brief. The comparison against consultant-written
  documents for real clients is not done yet ([build log 02](docs/build-log/02-meeting-to-brief.md)).
- **Two types without our own write probe.** `workflow_ai_generate_image` and
  `reputation_review_received` rest on an Ask AI read-back and the server catalogue.
- **WhatsApp is prepared as an SMS node.** GoHighLevel message nodes carry a text body
  only: no buttons, no quick replies.
- **Italian inside.** Engine identifiers, comments and most of `engine/knowledge/` are in
  Italian. The CLI help, top-level errors and these docs are in English.
- **Hermes pinned to v0.23.6.** Later versions, including v1.0.0, are not tested yet.

## Documentation

[docs/README.md](docs/README.md) is the index: [concepts](docs/concepts.md),
[spec reference](docs/spec-reference.md), [agent](docs/agent.md),
[meeting-to-brief](docs/meeting-to-brief.md), [FAQ](docs/faq.md). Italian pages are in
[docs/it/](docs/it/README.md).

## License

Proprietary. Copyright holder and terms in [LICENSE](LICENSE). Access is granted only to partner agencies
under a separate written agreement.

## Credits

- [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research, MIT
  License. Installed from upstream at a pinned version and never vendored. Its license
  and the pin are in [agent/hermes/UPSTREAM.md](agent/hermes/UPSTREAM.md). Nous Research
  does not endorse and is not affiliated with this project.
- GoHighLevel and HighLevel are trademarks of their owner. This project is not affiliated
  with or endorsed by HighLevel.
