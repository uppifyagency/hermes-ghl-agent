# Spec reference

[Docs index](README.md) · English only

The spec is the JSON file that `ghl setup` and `ghl implement` read. This page is the
English reference. The sources of truth are the engine's own knowledge files,
[`engine/knowledge/spec-setup.md`](../engine/knowledge/spec-setup.md) and
[`engine/knowledge/spec-workflow.md`](../engine/knowledge/spec-workflow.md) (Italian), and
two tests keep them honest: `engine/tests/spec-setup.test.mjs` checks that the setup example
is the fixture `engine/tests/fixtures/spec-setup/esempio.json` word for word, and
`engine/tests/spec-workflow.test.mjs` checks that every trigger and step named there exists
in the registry and that the example compiles. If this page and those files disagree, the
files win.

Some literals in the spec are Italian because the compiler reads them as written:
`[[CAMPO: …]]`, `[[DA CONFERMARE: …]]`, `fase`, `evento_separato`.

## Top level

| Field | Required | Meaning |
|---|---|---|
| `client` | yes | client name, as in `specClients` of the allowlist |
| `run` | yes | run label, for example `A` or `AI1`. Workflow names get the prefix `[RUN] ` |
| `source_doc` | yes | path of the brief or document the spec was written from |
| `source_sha256` | with `--apply` | SHA-256 of `source_doc`. A mismatch stops the run |
| `setup` | no | objects the workflows need: see [Setup](#setup) |
| `workflows` | yes | at least one workflow: see [Workflows](#workflows) |
| `askai_reserve` | no | requests for the Ask AI lane. Validated, but the lane is not shipped (see [Limits](../README.md#limits)) |

## Names

This is the rule that costs most when broken.

- An object the location already has is written exactly as in
  `artifacts/<slug>/discovery/inventory.json`, suffix in brackets included. The document
  helps you recognise it, never name it.
- Only what is missing takes its name from the document.
- If the spec asks for a pipeline whose name is almost the same as an existing one,
  `setup --apply` stops. Fix the spec, not the location.
- Names in steps become IDs: pipeline, stage, tag, user (`assignTo`, `user`), calendar,
  form, custom field, custom value, workflow (`add_to_workflow`). An unknown name is an
  error. A person who is not a user of the location goes in `setup.user_map`.
- No duplicate names in the same list.

## Setup

| Field | Shape |
|---|---|
| `setup.pipelines` | `[{ "name", "stages": [names in pipeline order] }]` |
| `setup.tags` | list of strings. A tag enters the spec only if the source names it or a step of the same spec writes it |
| `setup.lost_reasons` | list of strings |
| `setup.custom_fields` | `[{ "name", "dataType", "model", "options" }]`. `dataType`: `TEXT`, `LARGE_TEXT`, `NUMERICAL`, `DATE`, `CHECKBOX`, `SINGLE_OPTIONS`, `MULTIPLE_OPTIONS`, `PHONE`, `MONETORY`. `model`: `contact` (default) or `opportunity`. Option types and `CHECKBOX` need a non-empty `options`, or the server refuses |
| `setup.calendars` | see below |
| `setup.forms` | `[{ "name", "fields": [{ "tag", "label", "required" }] }]`. `tag` is one of `first_name`, `last_name`, `phone`, `email`, `terms_and_conditions`. Without `fields` the form is empty. Setup adds the submit button |

### Calendars

- `name`; `duration_minutes`, an integer from 5 to 480.
- `type`: `round_robin` (default; with `event` the server drops the users).
- `users`: full names as in the inventory, or keys of `setup.user_map`.
- `hours`: `{ "days": [1, 2, 3, 4, 5], "from": "09:00", "to": "18:00" }`, 1 = Monday.
- `auto_confirm`: boolean, default `true`. Bookings are then born `confirmed`, so an
  `appointment` trigger with `status: "new"` on that calendar is an error. Use
  `"status": "confirmed"`, or `"auto_confirm": false` when the source wants a person to
  confirm.
- `slug`: optional, 1–64 lowercase ASCII letters, digits and single inner hyphens. The same
  value is sent as `slug` and `widgetSlug`. Without it, setup derives a stable slug from the
  name and a hash of location and name. Collisions stop before any write. `customUrl` is
  refused.
- A reused calendar **with no users** receives the spec's `users` when they all exist in
  the location. A team that is not empty is never touched.

### Setup example

The names are fictional: copy the shape, not the names.

```json
{
  "client": "Example Client",
  "run": "AI1",
  "source_doc": "client-docs/example-client/brief.md",
  "setup": {
    "pipelines": [
      { "name": "Example Pipeline", "stages": ["New lead", "Appointment set", "Contract signed"] }
    ],
    "tags": ["example-hot-lead"],
    "custom_fields": [
      { "name": "Example notes", "dataType": "TEXT", "model": "contact" },
      { "name": "Example source", "dataType": "SINGLE_OPTIONS", "model": "contact", "options": ["website", "referral"] }
    ],
    "lost_reasons": ["Example: not interested"],
    "calendars": [
      { "name": "Example Calendar", "duration_minutes": 30, "type": "round_robin", "users": ["Example User"],
        "buffer_minutes": 0, "booking_window_days": 30,
        "hours": { "days": [1, 2, 3, 4, 5], "from": "09:00", "to": "18:00" } }
    ],
    "forms": [
      { "name": "Example Form", "fields": [
        { "tag": "first_name", "label": "First name", "required": true },
        { "tag": "email", "label": "Email", "required": true },
        { "tag": "phone", "label": "Phone" } ] }
    ]
  },
  "workflows": [
    { "name": "New lead", "steps": [{ "type": "wait", "name": "placeholder", "value": 1, "unit": "days" }] }
  ]
}
```

`setup` alone does not write workflows: a placeholder `wait` per workflow is enough.

## Workflows

A workflow has `name`, one `trigger`, and `steps` (an ordered list).

- **Message exit.** Two or more messages to the contact (email, SMS, messenger...) on the
  same path need a `goal` step at the top of the chain, or
  `"message_exit": { "mode": "none", "reason": "..." }`. The compiler does not invent the
  tag that stops a sequence. Branches are alternatives and do not add up; with a `goto`,
  every message counts.
- **Re-entry.** Every workflow is written with *Allow re-entry* and *Allow multiple
  opportunities* on. A contact with two deals goes through the workflow twice. A step that
  must not repeat is stopped with a condition in the spec.
- **One event, one workflow.** Messages the source ties to the same event (confirmation,
  documents to fill, reminders) go in one workflow on that trigger. Two workflows on the
  same trigger that both message the contact before their first wait stop `author-check`;
  if the source wants them separate, the second declares
  `"evento_separato": { "reason": "..." }`. A follow-up loop that does not fit the main
  chain goes in a workflow with a `manual` trigger, started with `add_to_workflow`.
- **Loop check.** The delivery runs a fictional contact through every workflow offline and
  reports possible loops and duplicate messages in a "re-entries and duplicates" section.
  It is a warning, not a gate.

### Triggers

| `kind` | Fields |
|---|---|
| `pipeline_stage_entered` | `pipeline`, `stage`; optional `status`: `open` (default), `won`, `lost`, `abandoned`, `any` |
| `tag_added` | `tag` |
| `form_submitted` | `form`, or `"anyForm": true` |
| `contact_created`, `payment_received` | none |
| `appointment` | `calendar` (or `"anyCalendar": true`), `status`: `new`, `confirmed`, `cancelled`, `showed`, `noshow`, `invalid`. Optional `enroll`: `contact` (default), `guests`, `contact_and_guests` |
| `customer_appointment` | `calendar` (or `"anyCalendar": true`). `enroll` is an error |
| `mailgun_email_event` | `event: "opened"` and `"any": true` |
| `contact_changed` | `field: "assignedTo"`, or the name of a contact `CHECKBOX` field with `option` and `event: "selected"` or `"deselected"`. One workflow per event |
| `opportunity_changed` | none. It fires on every change, including other workflows' changes: filter with `if_else` or `wait_condition` |
| `invoice` | `status: "paid"` |
| `reputation_review_received` | `ratingRange`: two ordered integers from 1 to 5 |
| `opportunity_created` | `pipeline` |
| `opportunity_status_changed` | `pipeline`, `status`: `open`, `won`, `lost` |
| `opportunity_decay` | `pipeline`, `days` (integer ≥ 1) |
| `birthday_reminder`, `task_due_date_reminder` | optional `daysBefore` (integer ≥ 1) |
| `custom_date_reminder` | `field` (a contact date field), optional `daysBefore` |
| `task_added`, `customer_reply` | `"any": true` |
| `trigger_link` | `linkId` |
| `scheduler_trigger` | `cron`, five fields, single minute (`"0 9 1 * *"`). Enrolls no contact: only `internal_notification`, `task`, `webhook`, `custom_webhook`, `update_custom_value` are allowed |
| `inbound_webhook` | none. URL and mapping are set in the editor (a checklist line) |
| `manual` | none. A checklist line |

`appointment_status` is an explicit error: use `appointment`. A value outside these sets
stops the run. The sets are what has been written and read back, not everything
GoHighLevel offers.

### Steps

Every step has `type` and `name`. The fields each type requires are in the `requisiti` of
its registry entry. A missing field is a blocking error, never a default. For a compilable
example of each type, open `engine/tests/fixtures/golden-askai/casi/<type>.json`.

**Recipients** (`internal_notification`, `task`):

- `"assignTo": "contact_owner"` sends to the contact owner.
- An array of names is allowed only for `internal_notification`. A task has one assignee.
- A name together with `"contact_owner"` is an error. `"task_assignee"` does not exist in
  GoHighLevel and is an error.

**Waits:**

- `{ "type": "wait", "value": 1, "unit": "days" }`.
- Until an opportunity date: `"opportunityDate": { "field": "forecast_expected_close_date",
  "when": "before", "days": 7 }` (or `"when": "on"` without `days`). It needs an
  opportunity in context. The expected close date is the only field proven.
- A `wait` on `appointment` needs an `appointment` or `customer_appointment` trigger; a
  `wait` on `overdue` needs `invoice`.
- `ifPassed` decides what happens when the moment has passed: default `skip`; `next` and
  `exit` only if the source asks.

**Custom fields in texts** (`body`, `subject`, `html`, `title`): cite them by name as
`[[CAMPO: <exact field name>]]`, never by key. The compiler writes the merge tag with the
`fieldKey` read from the location, because GoHighLevel strips accents without
transliterating and the key cannot be derived from the name. Standard merge tags stay as
written (`{{contact.first_name}}`, `{{opportunity.monetary_value}}`). A fact the source
does not give is written `[[DA CONFERMARE: ...]]`.

**Variables between steps:** `{{custom_code.1.output.x}}`, `{{math_operation.1.result}}`.
The number counts steps of that type from 1, in workflow order, into branches. It must
point to a step earlier on the same path.

### Branches

In the spec, branches are always `branches`: a list of `{ ..., "steps": [...] }`. The step
that branches is the last of its chain. Branches do not rejoin: what follows goes inside a
branch.

- **`if_else`**: at least two branches, each with `name` and `conditions` (AND), or the
  shortcuts `hasTag` / `notHasTag`. Conditions:
  - `{ "tag": "x" }`, `{ "notTag": "x" }`, `{ "pipeline": "P", "stage": "S" }`,
    `{ "opportunityStatus": "open", "operator": "!=" }`, `{ "lastAppointment": "has_no_value" }`;
  - custom fields: `{ "opportunityField" | "contactField": "...", "operator", "value" }`.
    Option fields take `selected` / `not_selected`; text and number fields take `==` / `!=`
    with the value **always as a string**; any field takes `has_value` / `has_no_value`.
    `>`, `<`, `between` on custom fields are refused until someone proves them;
  - day and time: `{ "dateTime": "day_week", "operator": "==", "value": "weekend" }`,
    `{ "dateTime": "time", "operator": "<", "value": 9 }`;
  - `"match": "any"` puts a branch's conditions in OR. OR branches and `dateTime`
    conditions are listed as NOT VERIFIED in the delivery;
  - no `goal` and no `goto` inside an `if_else` branch: the server refuses them.
- **Multi-path** with fixed exits chosen by `when`: `find_opportunity` and `find_contact`
  (`found`, `not_found`), `wait_condition` (`met`, `timeout`). `workflow_split`: branches
  with `name` and `percent`.
- **`find_opportunity`** takes the contact's latest opportunity, closed ones included.
  With `"pipeline"` and `"status": "open"` it looks only for an open one in that pipeline.
- **Empty branch:** a named branch with no steps needs `"allowEmptyExit": true` or
  `"end": true`. The workflow as a whole needs at least one step that does something.
- **`goto`**: `{ "type": "goto", "to": "<name of the target step>" }`. Only backwards, to a
  step earlier in the same workflow, as the last step of its chain. A backward loop without
  a `wait` in it is an error. Allowed in multi-path exits, not in `if_else` branches.

### Opportunity context

Stage, creation, change, status and decay triggers carry the opportunity. Other triggers
carry the contact only. For an `update_opportunity` under a trigger without context, the
compiler inserts a `find_opportunity` with the update's pipeline and `status: "open"`, and
copies what follows into both exits so no later step disappears when no opportunity
exists. The checklist records which opportunity that find picks. `update_opportunity_field`
needs context or an explicit `find_opportunity`, or it is an error.

## Workflow names and folders

- `name` holds the name from the source, without a stage number or run prefix. The engine
  computes the CRM name. Hand-numbered names such as `01. Name` are errors in new specs.
- Each pipeline numbers from `01`, by the stage's position in the CRM. The main workflow of
  a stage takes `NN. Name`; linked workflows take `NN.1 Name`, `NN.2 Name`. A workflow tied
  to a stage by another trigger declares `"fase": { "pipeline", "stage" }`.
- The run prefix stays in front: `[AI1] 01. New lead`.
- Numbered workflows are created in a folder named exactly as the pipeline; the others in
  `Altre automazioni`. Ambiguous folders with the same name stop creation.
- The run manifest freezes names and folders at the first run, so a re-run reuses them
  even if the stage order changed.

## Recipes

Recipes are ready-made spec fragments for requirements that come back often. Each compiles
offline and was saved, validated and read back on a test location. They live in
`engine/tests/fixtures/golden-askai/casi/ricetta-*.json`.

| The source asks for | Recipe |
|---|---|
| one automatic reply to messages out of hours, not repeated until the contact writes in hours | `ricetta-fuori-orario` |
| no second request if the contact already has one open | `ricetta-crea-se-non-aperta` |
| reminders that stop when the opportunity is won, lost or moved | `ricetta-ancora-aperta-dopo-attesa` |
| alerts N days before an opportunity date, and on the day | `ricetta-promemoria-data-opportunita` |
| a notification or task to the department owner chosen by an opportunity field | `ricetta-referente-per-reparto` |
| an alert if the contact has not booked (again) within a time after the link | `ricetta-nuova-prenotazione` |
| one calendar shared by several pipelines or departments | `ricetta-calendario-condiviso` |

## Workflow example

Names from the fixture `engine/tests/fixtures/inventory.json` (Italian): copy the shape,
not the names.

```json
{
  "name": "Preventivo da creare",
  "trigger": { "kind": "pipeline_stage_entered", "pipeline": "Gestione Lead Commerciali", "stage": "Preventivo da creare" },
  "steps": [
    { "type": "wait", "name": "Wait one day", "value": 1, "unit": "days" },
    {
      "type": "find_opportunity",
      "name": "Find the opportunity",
      "branches": [
        {
          "when": "found",
          "steps": [
            {
              "type": "if_else",
              "name": "Already a client?",
              "branches": [
                { "name": "Client", "conditions": [{ "tag": "cliente" }],
                  "steps": [{ "type": "task", "name": "Call back", "title": "Call the client back", "body": "Quote ready", "assignTo": "Piero t", "dueDateMinuti": 1440 }] },
                { "name": "New", "conditions": [{ "notTag": "cliente" }],
                  "steps": [{ "type": "sms", "name": "Notice", "body": "Hi {{contact.first_name}}, your quote arrives tomorrow." }] }
              ]
            }
          ]
        },
        { "when": "not_found", "steps": [{ "type": "add_contact_tag", "name": "No opportunity", "tags": ["checkup-interessato"] }] }
      ]
    }
  ]
}
```
