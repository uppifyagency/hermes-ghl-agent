#!/usr/bin/env node
// Structural checker for a strategic brief written with the meeting-to-brief skill.
// Usage: node check-brief.mjs <brief.md> [--transcript <file>]... [--accept-open] [--json]
// Exit: 0 valid and closed, 1 structural errors, 2 valid with open "To confirm" items.
import { readFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const LABELS = {
  en: {
    header: { title: "Strategic document", revision: "Last revision:", consultant: "Strategic consultant:", source: "Source:" },
    intro: "Introduction",
    purpose: "Purpose",
    owner: "Process owner",
    steps: "Key steps",
    actions: "Actions:",
    misc: "Miscellaneous",
    confirm: "To confirm",
    none: "None.",
  },
  it: {
    header: { title: "Documento strategico", revision: "Ultima revisione:", consultant: "Consulente strategico:", source: "Fonte:" },
    intro: "Introduzione",
    purpose: "Scopo",
    owner: "Referente del processo",
    steps: "Passaggi chiave",
    actions: "Azioni:",
    misc: "Varie",
    confirm: "Da confermare",
    none: "Nessuna.",
  },
};

const PLACEHOLDERS = [
  [/\bTBD\b/i, "TBD"],
  [/\bTODO\b/, "TODO"],
  [/\bFIXME\b/, "FIXME"],
  [/\bXXX\b/, "XXX"],
  [/\?{2,}/, "???"],
  [/\[\[[^\]]*\]\]/, "[[...]]"],
  [/<[^<>\n]{1,80}>/, "<...> slot"],
  [/\bto be (defined|decided|confirmed|determined)\b/i, "to be defined"],
  [/\bda (definire|decidere|confermare|stabilire)\b/i, "da definire"],
  [/\blorem ipsum\b/i, "lorem ipsum"],
  [/\bN\/A\b/, "N/A"],
];

const SOURCE_REF = /\[@(\d{1,2}:\d{2}(?::\d{2})?|L\d+)\]/g;
const QUESTION_REF = /\[Q(\d+)\]/g;
const STEP_HEADING = /^### \d+\.\s+\S/;
const CONFIRM_ITEM = /^- \[Q(\d+)\]\s+\S/;

function toSeconds(ts) {
  return ts.split(":").map(Number).reduce((acc, n) => acc * 60 + n, 0);
}

function transcriptIndex(texts) {
  const seconds = new Set();
  let maxLines = 0;
  for (const text of texts) {
    maxLines = Math.max(maxLines, text.split("\n").length);
    for (const m of text.matchAll(/\b(\d{1,2}:\d{2}(?::\d{2})?)\b/g)) seconds.add(toSeconds(m[1]));
  }
  return { seconds, maxLines };
}

function detectLanguage(lines) {
  for (const lang of Object.keys(LABELS)) {
    if (lines.some((l) => l.trim() === `# ${LABELS[lang].confirm}`)) return lang;
  }
  return null;
}

export function checkBrief(text, { transcripts = [] } = {}) {
  const errors = [];
  const err = (line, message) => errors.push({ line, message });
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const lang = detectLanguage(lines);
  if (!lang) {
    err(0, `missing final section "# ${LABELS.en.confirm}" (EN) or "# ${LABELS.it.confirm}" (IT)`);
    return { lang: null, errors, openQuestions: [] };
  }
  const L = LABELS[lang];

  // Split into H1 sections.
  const h1 = [];
  lines.forEach((l, i) => {
    if (/^# \S/.test(l)) h1.push({ title: l.slice(2).trim(), start: i });
  });
  h1.forEach((s, k) => (s.end = k + 1 < h1.length ? h1[k + 1].start : lines.length));

  // Header: everything before the first H1.
  const headerEnd = h1.length ? h1[0].start : lines.length;
  const header = lines.slice(0, headerEnd).map((l) => l.trim()).filter(Boolean);
  if (!header.length || header[0].startsWith("#")) err(1, "header must start with the client name");
  if (!header.includes(L.header.title)) err(1, `header is missing the line "${L.header.title}"`);
  for (const key of ["revision", "consultant", "source"]) {
    const prefix = L.header[key];
    const line = header.find((l) => l.startsWith(prefix));
    if (!line) err(1, `header is missing "${prefix} ..."`);
    else if (!line.slice(prefix.length).trim()) err(1, `header line "${prefix}" is empty`);
  }

  // H1 order.
  const titles = h1.map((s) => s.title);
  if (titles[0] !== L.intro) err(h1[0] ? h1[0].start + 1 : 1, `first section must be "# ${L.intro}"`);
  const confirmCount = titles.filter((t) => t === L.confirm).length;
  if (confirmCount !== 1) err(0, `"# ${L.confirm}" must appear exactly once (found ${confirmCount})`);
  if (titles[titles.length - 1] !== L.confirm) err(0, `"# ${L.confirm}" must be the last section`);
  const miscIdx = titles.indexOf(L.misc);
  if (miscIdx !== -1 && miscIdx !== titles.length - 2) err(h1[miscIdx].start + 1, `"# ${L.misc}" must come right before "# ${L.confirm}"`);
  const processes = h1.filter((s) => ![L.intro, L.misc, L.confirm].includes(s.title));
  if (!processes.length) err(0, "the brief describes no process (pipeline or standalone automation)");

  for (const proc of processes) checkProcess(lines, proc, L, err);

  // To confirm section.
  const confirm = h1.find((s) => s.title === L.confirm);
  const openQuestions = [];
  const ids = new Set();
  if (confirm) {
    const body = [];
    for (let i = confirm.start + 1; i < confirm.end; i++) if (lines[i].trim()) body.push(i);
    const hasNone = body.some((i) => lines[i].trim() === L.none);
    for (const i of body) {
      const line = lines[i].trim();
      if (line === L.none) continue;
      const m = line.match(CONFIRM_ITEM);
      if (!m) {
        err(i + 1, `"${L.confirm}" accepts only "- [Qn] question" items or "${L.none}"`);
        continue;
      }
      if (ids.has(m[1])) err(i + 1, `duplicate question id Q${m[1]}`);
      ids.add(m[1]);
      openQuestions.push({ id: `Q${m[1]}`, text: line.replace(/^- \[Q\d+\]\s+/, ""), line: i + 1 });
    }
    if (!body.length) err(confirm.start + 1, `"${L.confirm}" is empty: write "${L.none}" when nothing is open`);
    if (hasNone && openQuestions.length) err(confirm.start + 1, `"${L.none}" together with open questions`);
  }

  // Body-wide checks (everything outside To confirm).
  const index = transcripts.length ? transcriptIndex(transcripts) : null;
  lines.forEach((raw, i) => {
    if (confirm && i >= confirm.start) return;
    const line = raw.trim();
    if (!line) return;
    for (const [re, name] of PLACEHOLDERS) {
      if (re.test(line)) err(i + 1, `placeholder ${name} outside "${L.confirm}": move it to a question`);
    }
    for (const m of line.matchAll(QUESTION_REF)) {
      if (!ids.has(m[1])) err(i + 1, `[Q${m[1]}] is not in "${L.confirm}"`);
    }
    if (index) {
      for (const m of line.matchAll(SOURCE_REF)) {
        const ref = m[1];
        if (ref.startsWith("L")) {
          const n = Number(ref.slice(1));
          if (n < 1 || n > index.maxLines) err(i + 1, `[@${ref}] is past the end of the source`);
        } else if (!index.seconds.has(toSeconds(ref))) {
          err(i + 1, `[@${ref}] is not a timestamp in the source`);
        }
      }
    }
  });

  errors.sort((a, b) => a.line - b.line);
  return { lang, errors, openQuestions };
}

function checkProcess(lines, proc, L, err) {
  const h2 = [];
  for (let i = proc.start + 1; i < proc.end; i++) {
    if (/^## \S/.test(lines[i])) h2.push({ title: lines[i].slice(3).trim(), start: i });
  }
  h2.forEach((s, k) => (s.end = k + 1 < h2.length ? h2[k + 1].start : proc.end));
  const order = [L.purpose, L.owner, L.steps];
  const found = order.map((t) => h2.findIndex((s) => s.title === t));
  order.forEach((t, k) => {
    if (found[k] === -1) err(proc.start + 1, `"# ${proc.title}" is missing "## ${t}"`);
  });
  if (found.every((x) => x !== -1) && !(found[0] < found[1] && found[1] < found[2])) {
    err(proc.start + 1, `"# ${proc.title}": sub-sections must be ${order.map((t) => `"${t}"`).join(", ")} in this order`);
  }
  for (const k of [0, 1]) {
    if (found[k] === -1) continue;
    const s = h2[found[k]];
    if (!lines.slice(s.start + 1, s.end).some((l) => l.trim())) err(s.start + 1, `"## ${s.title}" is empty`);
  }
  if (found[2] === -1) return;
  const stepsSec = h2[found[2]];
  const steps = [];
  for (let i = stepsSec.start + 1; i < stepsSec.end; i++) {
    if (/^### /.test(lines[i])) {
      if (!STEP_HEADING.test(lines[i])) err(i + 1, `step heading must be "### N. <Stage name>"`);
      steps.push(i);
    }
  }
  if (!steps.length) err(stepsSec.start + 1, `"# ${proc.title}" has no step under "## ${L.steps}"`);
  steps.forEach((start, k) => {
    const end = k + 1 < steps.length ? steps[k + 1] : stepsSec.end;
    const a = lines.slice(start + 1, end).findIndex((l) => l.trim() === L.actions);
    if (a === -1) {
      err(start + 1, `step "${lines[start].slice(4).trim()}" has no "${L.actions}"`);
      return;
    }
    let bullets = 0;
    for (let i = start + 2 + a; i < end; i++) {
      const line = lines[i].trim();
      if (!line) continue;
      if (!line.startsWith("- ")) break;
      bullets++;
      if (!line.match(SOURCE_REF)) err(i + 1, `action without a source reference [@mm:ss] or [@Ln]`);
    }
    if (!bullets) err(start + 2 + a, `"${L.actions}" has no bullet`);
  });
}

function main(argv) {
  const args = argv.slice(2);
  const opts = { transcripts: [], acceptOpen: false, json: false, file: null };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--transcript") opts.transcripts.push(args[++i]);
    else if (a === "--accept-open") opts.acceptOpen = true;
    else if (a === "--json") opts.json = true;
    else if (!opts.file && !a.startsWith("--")) opts.file = a;
    else {
      process.stderr.write(`unknown argument: ${a}\n`);
      return 64;
    }
  }
  if (!opts.file || opts.transcripts.some((t) => !t)) {
    process.stderr.write("usage: check-brief.mjs <brief.md> [--transcript <file>]... [--accept-open] [--json]\n");
    return 64;
  }
  const report = checkBrief(readFileSync(opts.file, "utf8"), {
    transcripts: opts.transcripts.map((t) => readFileSync(t, "utf8")),
  });
  const code = report.errors.length ? 1 : report.openQuestions.length && !opts.acceptOpen ? 2 : 0;
  if (opts.json) {
    process.stdout.write(JSON.stringify({ file: opts.file, exit: code, ...report }, null, 2) + "\n");
  } else {
    for (const e of report.errors) process.stdout.write(`${opts.file}:${e.line}: ${e.message}\n`);
    for (const q of report.openQuestions) process.stdout.write(`open ${q.id}: ${q.text}\n`);
    const verdict = code === 1 ? "INVALID" : report.openQuestions.length ? `VALID, ${report.openQuestions.length} open` : "VALID, closed";
    process.stdout.write(`CHECK-BRIEF: ${verdict}\n`);
  }
  return code;
}

const self = realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && realpathSync(process.argv[1]) === self) process.exitCode = main(process.argv);
