# Strategic brief template (English)

Copy the block below. Words in `<angle brackets>` are slots: replace them with what the
meeting said, or remove the line and add a To confirm item. A brief that still contains
`<...>` fails the checker. Headings are exact: the checker and the spec author match them
word for word.

Section order: header, Introduction, Account materials (optional), one H1 per pipeline, one
H1 per standalone automation, Miscellaneous (optional), To confirm (always last).

```markdown
<Client name>

Strategic document

Last revision: <meeting date, YYYY-MM-DD>

Strategic consultant: <name, or "see [Q1]">

Source: <meeting type and date, for example "Google Meet requirements call, 2026-12-01">

# Introduction

<Two to four sentences: what the client does and what the CRM must handle, in the client's
words.> [@<mm:ss>]

## Account materials

- <Material the client will provide or the agency will set up, only if said> [@<mm:ss>]

# <Pipeline name, as the client said it>

<One sentence on what this pipeline tracks.> [@<mm:ss>]

## Purpose

<Why the client wants this process, as said.> [@<mm:ss>]

## Process owner

<Name (role)> [@<mm:ss>]

## Key steps

### 1. <Stage name>

<One sentence: who is in this stage and how they get here.> [@<mm:ss>]

Actions:

- <One fact per bullet: trigger, message, wait, task, move, close.> [@<mm:ss>]
- <A bullet with a missing fact carries its question id.> [Q2] [@<mm:ss>]

Technical notes:

- <Only technical facts the meeting stated: form tool, integration, fields to save.> [@<mm:ss>]

### 2. <Stage name>

Actions:

- <...> [@<mm:ss>]

# <Standalone automation: Review / Lead recovery / Seasonal / Birthday / ...>

## Purpose

<...> [@<mm:ss>]

## Process owner

<Name (role)> [@<mm:ss>]

## Key steps

### 1. <Step name>

Actions:

- <...> [@<mm:ss>]

# Miscellaneous

## Calendars

- <Calendar name>: <duration, who takes it, reminders, only if said> [@<mm:ss>]

## Opportunity fields

- <Field name> (<type and options, only if said>) [@<mm:ss>]

## Contact fields

- <Field name> (<type>) [@<mm:ss>]

## Tags

- <Exact tag text, only if said> [@<mm:ss>]

# To confirm

- [Q1] <Question to ask the client, answerable in one line.> Needed for: <section / stage>.
- [Q2] <...> Needed for: <...>.
```

## Rules the template encodes

- **Source references.** Every Actions bullet ends with `[@mm:ss]`, `[@hh:mm:ss]` or `[@Ln]`.
  Prose lines carry one too when they state a fact.
- **Question ids.** `[Qn]` in the body must exist in To confirm. Number them in order of first
  appearance.
- **Empty To confirm.** Write `None.` under the heading, nothing else.
- **No invented facts.** See `SKILL.md`, "Required facts" and "Never invent".
