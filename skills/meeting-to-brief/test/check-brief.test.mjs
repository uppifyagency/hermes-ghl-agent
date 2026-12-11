import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { checkBrief } from "../check-brief.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const skill = join(here, "..");
const read = (p) => readFileSync(join(skill, p), "utf8");
const CLI = join(skill, "check-brief.mjs");

const EN_BRIEF = read("fixtures/northwind-tours.brief.md");
const EN_TRANSCRIPT = read("fixtures/northwind-tours.transcript.txt");
const IT_BRIEF = read("fixtures/studio-aurora.brief.md");
const IT_TRANSCRIPT = read("fixtures/studio-aurora.transcript.txt");

const CLOSED_EN = `Acme Dental

Strategic document

Last revision: 2026-12-01

Strategic consultant: Sam Ortega [@L1]

Source: Notes from a call, 2026-12-01

# Introduction

Acme Dental is a fictional clinic. [@L2]

# Patients

## Purpose

Track new patients. [@L3]

## Process owner

Ann Lee (front desk) [@L4]

## Key steps

### 1. New patient

Actions:

- Send a welcome email when the website form is submitted. [@L5]

# To confirm

None.
`;

const NOTES = "line1\nline2\nline3\nline4\nline5\n";
const messages = (r) => r.errors.map((e) => e.message).join("\n");

function runCli(args) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "check-brief-")));
  const files = {};
  for (const [name, text] of Object.entries(args.files)) {
    files[name] = join(dir, name);
    writeFileSync(files[name], text);
  }
  const argv = args.argv.map((a) => files[a] ?? a);
  return spawnSync(process.execPath, [CLI, ...argv], { encoding: "utf8" });
}

test("English fixture brief is valid against its transcript, with open questions", () => {
  const r = checkBrief(EN_BRIEF, { transcripts: [EN_TRANSCRIPT] });
  assert.equal(r.lang, "en");
  assert.deepEqual(r.errors, []);
  assert.equal(r.openQuestions.length, 23);
  assert.equal(r.openQuestions[0].id, "Q1");
});

test("Italian fixture brief is valid against its transcript, with open questions", () => {
  const r = checkBrief(IT_BRIEF, { transcripts: [IT_TRANSCRIPT] });
  assert.equal(r.lang, "it");
  assert.deepEqual(r.errors, []);
  assert.equal(r.openQuestions.length, 17);
});

test("fixture question ids are numbered 1..n in order", () => {
  for (const brief of [EN_BRIEF, IT_BRIEF]) {
    const ids = checkBrief(brief).openQuestions.map((q) => q.id);
    assert.deepEqual(ids, ids.map((_, i) => `Q${i + 1}`));
  }
});

test("a closed brief has no errors and no open questions", () => {
  const r = checkBrief(CLOSED_EN, { transcripts: [NOTES] });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.openQuestions, []);
});

test("placeholders outside To confirm are rejected, inside are allowed", () => {
  const body = checkBrief(CLOSED_EN.replace("Track new patients.", "Track new patients, owner TBD."));
  assert.match(messages(body), /placeholder TBD/);
  const slot = checkBrief(CLOSED_EN.replace("Track new patients.", "Track <what> patients."));
  assert.match(messages(slot), /placeholder <\.\.\.> slot/);
  const it = checkBrief(IT_BRIEF.replace("tre poltrone", "poltrone da definire"));
  assert.match(messages(it), /placeholder da definire/);
  const inside = checkBrief(CLOSED_EN.replace("None.", "- [Q1] Which TBD [[x]] <y> value?"));
  assert.deepEqual(inside.errors, []);
});

test("a missing process sub-section is reported", () => {
  const r = checkBrief(CLOSED_EN.replace("## Process owner\n\nAnn Lee (front desk) [@L4]\n", ""));
  assert.match(messages(r), /"# Patients" is missing "## Process owner"/);
});

test("sub-sections out of order are reported", () => {
  const swapped = CLOSED_EN.replace("## Purpose\n\nTrack new patients. [@L3]\n\n## Process owner\n\nAnn Lee (front desk) [@L4]",
    "## Process owner\n\nAnn Lee (front desk) [@L4]\n\n## Purpose\n\nTrack new patients. [@L3]");
  assert.match(messages(checkBrief(swapped)), /in this order/);
});

test("an action without a source reference is reported", () => {
  const r = checkBrief(CLOSED_EN.replace(" submitted. [@L5]", " submitted."));
  assert.match(messages(r), /action without a source reference/);
});

test("a step without Actions and a malformed step heading are reported", () => {
  const noActions = checkBrief(CLOSED_EN.replace("Actions:\n", "Steps:\n"));
  assert.match(messages(noActions), /has no "Actions:"/);
  const heading = checkBrief(CLOSED_EN.replace("### 1. New patient", "### New patient"));
  assert.match(messages(heading), /step heading must be/);
});

test("a question id used in the body must exist in To confirm", () => {
  const r = checkBrief(CLOSED_EN.replace("submitted. [@L5]", "submitted. [Q9] [@L5]"));
  assert.match(messages(r), /\[Q9\] is not in "To confirm"/);
});

test("source references must exist in the transcript", () => {
  const ts = checkBrief(EN_BRIEF.replace("[@00:00:15]", "[@00:00:16]"), { transcripts: [EN_TRANSCRIPT] });
  assert.match(messages(ts), /\[@00:00:16\] is not a timestamp/);
  const mmss = checkBrief(IT_BRIEF, { transcripts: [IT_TRANSCRIPT] });
  assert.deepEqual(mmss.errors, [], "mm:ss refs match mm:ss transcript stamps");
  const line = checkBrief(CLOSED_EN.replace("[@L5]", "[@L99]"), { transcripts: [NOTES] });
  assert.match(messages(line), /\[@L99\] is past the end/);
});

test("To confirm must be last, unique, and either None. or question items", () => {
  const notLast = checkBrief(CLOSED_EN + "\n# Extra\n\n## Purpose\n\nx [@L1]\n");
  assert.match(messages(notLast), /must be the last section/);
  const empty = checkBrief(CLOSED_EN.replace("None.\n", ""));
  assert.match(messages(empty), /is empty/);
  const both = checkBrief(CLOSED_EN.replace("None.", "None.\n- [Q1] Who?"));
  assert.match(messages(both), /together with open questions/);
  const prose = checkBrief(CLOSED_EN.replace("None.", "We still need the owner."));
  assert.match(messages(prose), /accepts only/);
  const dup = checkBrief(CLOSED_EN.replace("None.", "- [Q1] Who?\n- [Q1] When?"));
  assert.match(messages(dup), /duplicate question id Q1/);
  const missing = checkBrief(CLOSED_EN.replace("# To confirm\n\nNone.\n", ""));
  assert.match(messages(missing), /missing final section/);
});

test("header lines are required", () => {
  const r = checkBrief(CLOSED_EN.replace("Source: Notes from a call, 2026-12-01\n", ""));
  assert.match(messages(r), /header is missing "Source: \.\.\."/);
});

test("the templates use exactly the headings the checker expects", () => {
  for (const file of ["references/brief-template.md", "references/brief-template.it.md"]) {
    const block = read(file).match(/```markdown\n([\s\S]*?)```/)[1];
    const r = checkBrief(block);
    // Slots like [@<mm:ss>] are not real references yet, so those two messages are expected.
    const structural = r.errors.filter((e) => !/^(placeholder|action without a source reference)/.test(e.message));
    assert.deepEqual(structural, [], `${file}: only slot placeholders may fail`);
    assert.ok(r.errors.length > 0, `${file}: unfilled slots must fail`);
  }
});

test("CLI exit codes: 2 open, 0 with --accept-open, 0 closed, 1 invalid, 64 usage", () => {
  const files = { "brief.md": EN_BRIEF, "t.txt": EN_TRANSCRIPT, "closed.md": CLOSED_EN, "bad.md": "nothing\n" };
  assert.equal(runCli({ files, argv: ["brief.md", "--transcript", "t.txt"] }).status, 2);
  assert.equal(runCli({ files, argv: ["brief.md", "--transcript", "t.txt", "--accept-open"] }).status, 0);
  assert.equal(runCli({ files, argv: ["closed.md"] }).status, 0);
  const bad = runCli({ files, argv: ["bad.md"] });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /CHECK-BRIEF: INVALID/);
  assert.equal(runCli({ files, argv: [] }).status, 64);
  assert.equal(runCli({ files, argv: ["brief.md", "--bogus"] }).status, 64);
});

test("CLI --json reports exit, language and open questions", () => {
  const files = { "brief.md": IT_BRIEF };
  const out = runCli({ files, argv: ["brief.md", "--json"] });
  assert.equal(out.status, 2);
  const report = JSON.parse(out.stdout);
  assert.equal(report.exit, 2);
  assert.equal(report.lang, "it");
  assert.equal(report.openQuestions.length, 17);
});
