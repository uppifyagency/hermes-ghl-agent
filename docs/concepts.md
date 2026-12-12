# Concepts

[Italiano](it/concepts.md) · [Docs index](README.md)

Six ideas explain how the system works and why it can be trusted with a client's CRM.

![The seven engine stages](../assets/pipeline.svg)

## Brief

The **strategic brief** is a Markdown file that says what the client wants, in the words
the client used. It has one section per pipeline and one per standalone automation. Each
pipeline has its stages in order, and each stage has its actions.

Every action ends with a source reference: the transcript timestamp (`[@12:40]`) or the
line of a notes file (`[@L3]`). Every fact a spec needs and the meeting did not give
(a channel, a wait, an assignee, a calendar) becomes a numbered question in
**To confirm**. A brief with open questions is still a complete deliverable: the list goes
to the client.

The [`meeting-to-brief`](meeting-to-brief.md) skill writes the brief. Its checker,
`check-brief.mjs`, rejects a brief with an action that has no reference, a placeholder
outside To confirm, or a question id that does not exist.

## Spec

The **spec** is a JSON file that the engine compiles. It names a client, a run label
(`A`, `AI1`...), the source document and its SHA-256, the setup objects (pipelines, tags,
lost reasons, custom fields, calendars, forms) and the workflows (one trigger, a list of
steps, branches). The [spec reference](spec-reference.md) documents every field.

A model can write the spec, but the spec does not reach the CRM until it compiles. The
compiler:

- refuses a step or trigger type that its registry does not know. Registered types are
  backed by write receipts in `engine/knowledge/`; nothing is guessed from the browser;
- refuses a step that lacks a field its type requires. No default sender, recipient, wait
  or channel is invented;
- resolves every name (pipeline, stage, tag, user, calendar, form, custom field) against
  the location's inventory. An unknown name is an error that proposes the closest names;
- checks the shape of the graph: branches that never rejoin, `goto` only backwards and only
  with a wait in the loop, two or more messages on one path only with an exit condition.

## Draft only

The engine writes workflows as **drafts** and never publishes them. `--publish` is
refused. Publishing would need `allowWrite` and `allowPublish` ratified by a person in the
allowlist, and the automatic path never sets them (`assertPublishAllowed` in
`engine/src/ghl/guard.mjs`).

A draft is inert: it enrolls no contact and sends no message. A person reads the delivery
report, checks the drafts in the GoHighLevel editor, and publishes.

## Read-back proof

A `200` response proves that the server accepted a request, not that it stored what you
meant. So the engine saves each workflow in the same three steps the GoHighLevel builder
uses (`PUT`, then `auto-save`, then `commit-auto-save`), reads the workflow and its
triggers back, and compares them with the plan, type by type and field by field
(`engine/src/run/review.mjs`). Only an object whose read-back matches counts as verified.

The delivery report says which objects are verified, which are not, and why. What the
engine cannot verify (for example the time zone of a date condition, or an OR branch
nobody has seen fire) is listed as **NOT VERIFIED** in the checklist.

## Allowlist and the run lock

No write leaves the engine unless its target location is in `locations.allow.json`,
ratified by hand. Every write checks method, URL, location and company against it. If the
file is missing, every write is blocked. A spec is bound to the location it was written
for and cannot be applied to another one.

Only one process writes to a client at a time: `apply` takes the client lock, and refuses
while maintenance holds the barrier. The lock uses `flock(1)` and `/proc`, so writes run on
Linux.

## Re-run gate

Running the same spec twice must not destroy a client's work. Before it rewrites a
workflow that already exists, the engine takes a snapshot of it and decides
(`decidiRiscrittura` in `engine/src/run/rirun.mjs`):

| The workflow on the server | What happens |
|---|---|
| is **published** | stop. The pipeline writes drafts only. `--skip-drifted` leaves it as it is. |
| exists with content, but **no receipt** shows this pipeline wrote it | stop. It may be someone's manual work. `--adopt` takes it over; `--skip-drifted` leaves it. |
| has a **different ID** from the one remembered | stop. It may have been deleted and re-created. `--adopt` is required. |
| has an incomplete snapshot | stop. No rewrite without a full read-back. |
| was written by this pipeline and is still a draft | rewrite, then read back. |

## Aftercare

After delivery, people edit workflows in the GoHighLevel editor. `ghl controlla-consegna`
compares the apply receipt with what the server has now, using GET requests only:
workflows edited or deleted, custom field options that changed while a branch still tests
the old value, notifications still assigned to the service user. It reports and corrects
nothing: the fix is a re-run or a person.

## Where to go next

- [Spec reference](spec-reference.md)
- [Agent](agent.md): the same chain, run by a worker from a queue
- [Install](install.md)
