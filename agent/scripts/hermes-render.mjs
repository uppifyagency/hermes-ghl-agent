#!/usr/bin/env node
// Renders the Hermes profile, the cron job and its tick script from agent config.
//
//   node agent/scripts/hermes-render.mjs --out <HERMES_HOME of the profile> [--dry-run] [--no-cron-job]
//
// Writes config.yaml, SOUL.md, scripts/ghl-agent-tick.sh, and cron/jobs.json only when the
// profile has no job store yet (the scheduler owns that file once it exists).
// --no-cron-job leaves cron/jobs.json out: `hermes-ghl-agent init` schedules the same tick
// script with a systemd timer (or crontab), and one scheduler is enough.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { AGENT_DIR, config, configPath } from '../src/config.mjs';

const TEMPLATES = {
  'config.yaml': 'hermes/profile/config.yaml.tmpl',
  'SOUL.md': 'hermes/profile/SOUL.md.tmpl',
  'scripts/ghl-agent-tick.sh': 'hermes/cron/ghl-agent-tick.sh.tmpl',
  'cron/jobs.json': 'hermes/cron/jobs.json.tmpl',
};

/** Values the templates may name. An unknown {{key}} is an error, never an empty string. */
export function templateValues(c, { node = process.execPath } = {}) {
  return {
    'author.model': c.author.model,
    'author.provider': c.author.provider,
    timezone: c.timezone,
    workspace: c.workspace,
    repo_root: resolve(AGENT_DIR, '..'),
    node,
    config_export: configPath() ? `export AGENT_CONFIG="${configPath()}"\n` : '',
    // VM-only: a headful browser login on a virtual display (Xvfb/VNC). Off unless configured.
    display_export: c.host.display ? `export DISPLAY=${c.host.display}\n` : '',
  };
}

export function render(text, values) {
  return text.replace(/\{\{([a-z_.]+)\}\}/g, (_, key) => {
    if (!(key in values)) throw new Error(`template key without a value: ${key}`);
    return String(values[key]);
  });
}

export function renderAll(c = config(), { node } = {}) {
  const values = templateValues(c, { node });
  return Object.fromEntries(Object.entries(TEMPLATES).map(([out, tmpl]) => [out, render(readFileSync(join(AGENT_DIR, tmpl), 'utf8'), values)]));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: { out: { type: 'string' }, 'dry-run': { type: 'boolean' }, 'no-cron-job': { type: 'boolean' } } });
  if (!values.out) { console.error('usage: node agent/scripts/hermes-render.mjs --out <profile HERMES_HOME> [--dry-run] [--no-cron-job]'); process.exit(64); }
  for (const [rel, text] of Object.entries(renderAll())) {
    const file = join(resolve(values.out), rel);
    if (rel === 'cron/jobs.json' && values['no-cron-job']) continue;
    if (rel === 'cron/jobs.json' && existsSync(file)) { console.log(`kept ${file} (the scheduler owns it: add the job with hermes cron add)`); continue; }
    if (values['dry-run']) { console.log(`--- ${file}\n${text}`); continue; }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    if (rel.endsWith('.sh')) chmodSync(file, 0o755);
    console.log(`wrote ${file}`);
  }
}
