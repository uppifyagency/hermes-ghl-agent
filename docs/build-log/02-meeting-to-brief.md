# 02 — meeting-to-brief

Skill `skills/meeting-to-brief/`: a requirements meeting (transcript, notes, chat) becomes a
strategic brief in the structure the spec author already reads, with every unstated fact in a
"To confirm" section.

## What is in the PR

- `SKILL.md` (EN): procedure, required-facts table, "never invent" rules, WhatsApp rule.
- `references/brief-template.md` (EN) and `references/brief-template.it.md` (IT).
- `check-brief.mjs`: Node, no dependencies. Exit 0 valid and closed, 1 structural errors,
  2 valid with open questions (`--accept-open` turns 2 into 0), 64 usage. `--json`,
  `--transcript <file>` (repeatable).
- `fixtures/`: two fictional transcripts (Northwind Tours, EN; Studio Dentistico Aurora, IT)
  and the briefs written from them by following the skill.
- `test/check-brief.test.mjs`: 16 tests.

## Decisions

1. **Structure source.** `client-docs/documento-operativo.md` in the source repo is a real
   client document, not a template. The structure was learned from it and from two other
   client documents (headings only: header lines, Introduction, Account materials, one H1 per
   pipeline with Purpose / Process owner / Key steps / numbered stages with Actions and
   Technical notes, standalone automations, Miscellaneous with calendars and fields), plus
   the description in `.hermes/skills/delera-ghl-prompts/SKILL.md` ("Com'è fatto un documento
   strategico Delera"). No client content was copied. Italian headings match the source
   documents (Introduzione, Scopo, Referente del processo, Passaggi chiave, Azioni, Note
   tecniche, Varie); English headings are their translation.
2. **Source references on every action** (`[@mm:ss]`, `[@hh:mm:ss]`, `[@Ln]`). This is the
   deterministic part of "extract only what was said": the checker rejects an action bullet
   without one, and with `--transcript` it rejects a timestamp that is not in the record. It
   cannot prove the bullet says what was said at that time; a human or the spec reviewer
   still reads that.
3. **Question ids `[Qn]`** link a body fact to its To confirm item; the checker rejects an id
   that is not defined. The prefix is `Q` in both languages, so one parser serves both.
4. **Exit code 2** for "valid but open": a brief with open questions is a complete
   deliverable (the list goes to the client), and a pipeline can still tell it apart from a
   broken brief.
5. **WhatsApp.** The source rule (`delera-ghl-prompts` rule 1: WhatsApp is prepared as an SMS
   node, buttons and quick replies do not exist in GHL message nodes) applies at spec time.
   The brief records "WhatsApp" as said; it asks in To confirm about the sending number and,
   when the client asked for buttons, whether plain text is acceptable.
6. **Tags sub-section** under Miscellaneous: the source documents have no fixed place for
   tags, but `knowledge/spec-setup.md` allows a tag only if the source names it, so the brief
   needs a place to record the exact text.
7. **No root `package.json`.** Other build PRs create the root layout; adding one here would
   conflict. Test command: `node --test skills/meeting-to-brief/test/`. The engine PR can
   add it to `npm test`.

## How verified

- `node --test skills/meeting-to-brief/test/` → 16/16 pass (Node v26.13.0, macOS).
- Both fixture briefs pass the checker against their transcripts: Northwind exit 2 with 23
  open questions, Aurora exit 2 with 17. Every `[@...]` reference resolves to a timestamp or
  line of its transcript.
- Mutation check: disabling the placeholder detection in `check-brief.mjs` makes 1 test fail.
- A test extracts the Markdown block of each template and checks it: the only errors are the
  unfilled slots, so templates and checker use the same headings.
- `leak-scan.sh` → `LEAK-SCAN: OK`.

## NOT done

- **The real measurement is not done.** The fixtures prove the format and the checker, not
  the skill's quality. The real test is: take the recorded requirements meeting of 3 real
  clients, run the skill, and compare the brief with the strategic document the consultant
  wrote for the same client (facts found, facts missed, facts invented, questions that the
  document answered). It needs Vlad's real recordings and must run outside this repo, since
  client data cannot be committed.
- The fixture briefs were written by the same agent that wrote the skill, from transcripts it
  also wrote: they show the skill can be followed, not that a fresh model follows it.
- No `.vtt` / `.docx` parser: the skill reads text. A Google Meet `.docx` export must be
  converted to text first.
