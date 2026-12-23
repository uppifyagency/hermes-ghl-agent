# FAQ

[Italiano](it/faq.md) · [Docs index](README.md)

### Does it publish workflows?

No. It writes drafts only, and `--publish` is refused. Publishing would need `allowWrite`
and `allowPublish` ratified by a person in the allowlist; the automatic path never sets
them. A person reads the delivery report and publishes in GoHighLevel.

### Can it break a client's live automations?

The engine writes only to locations you ratified in `locations.allow.json`. Before it
rewrites an existing workflow, the re-run gate stops on a published workflow, on one this
pipeline did not write, and on one whose ID changed. See
[Concepts: re-run gate](concepts.md#re-run-gate).

### Does it use the official GoHighLevel API?

No. It uses GoHighLevel's internal web-app API with the admin session of a service user,
the same requests the GoHighLevel builder sends. The cost: a change in the GoHighLevel web app can break a stage until the engine is
updated. The read-back proof is what tells you when that happens.

### Which GoHighLevel objects does it configure?

Pipelines and stages, tags, lost reasons, custom fields (contact and opportunity),
calendars, forms, and workflows with their triggers, steps and branches. See the
[spec reference](spec-reference.md).

### How do you know a workflow was saved correctly?

The engine reads each workflow and its triggers back from the server after the save, and
compares them with the plan field by field. The delivery report says what was verified and
what was not.

### Which action and trigger types are supported?

The compiler's registry has 73 action types and 23 trigger types. An unknown type stops
compilation. 72 of the actions and 22 of the triggers are backed by our own write
receipts; the other two rest on a server read-back
([build log 01](build-log/01-engine.md)).

### Which model writes the spec?

Any model Hermes supports, set in `author.provider` and `author.model`. A second model
reviews the spec before apply. The model never writes to the CRM: the compiler does, and it
refuses what it cannot prove.

### Do I need the agent?

No. There are three levels: the `ghl` CLI by hand, the engine as a Node library, or the
autonomous agent on Hermes. Each builds on the one before. See
[README: three ways to use it](../README.md#three-ways-to-use-it).

### Does it run on macOS or Windows?

Writes need Linux: the client lock uses `flock(1)` and `/proc`. On macOS you can run
`plan`, `author-check` and the offline tests. Windows is not tested.

### Does it work with a white-label domain?

Yes. Set `app_origin` in the agent config, or `GHL_APP_ORIGIN` for the engine, to your
domain. Workflow links in deliveries use it.

### Is client data stored in the repository?

No. `clients/`, `artifacts/`, `tmp/` and the session file are git-ignored. Test fixtures
use fictional clients.

### How many tests are there, and do they call GoHighLevel?

The initial build recorded 3,144 offline tests: 2,031 engine, 1,097 agent, 16 meeting-to-brief. None calls
GoHighLevel, Drive, Slack or a model; mocks and fixtures stand in for them. Counts from
[build log 03](build-log/03-agent.md) and [02](build-log/02-meeting-to-brief.md).

### What is Hermes, and is this a Nous Research product?

[Hermes Agent](https://github.com/NousResearch/hermes-agent) is an open-source agent
runtime by Nous Research, MIT licensed. This project installs it from upstream at a pinned
version and uses it to schedule the worker and run the author model. Nous Research does not
endorse and is not affiliated with this project.

### How do I get access?

The source is public to read. Use is reserved to GoHighLevel partner agencies under a written agreement.
Write to the address on the [landing page](../site/index.html).
