// hermes-ghl-agent init | doctor | authorize, after install/hermes-ghl-agent has put the system
// packages, Node and the npm dependencies in place. Every init step checks before it acts.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { assertLocationId } from '../../agent/src/intake/client-intake.mjs';
import { loadConfig, parseConfig } from '../../agent/src/config.mjs';
import { doctor } from './doctor.mjs';
import {
  IDENTITY_HEADER, REPO, SECRETS_HEADER, UNITS, hermesPin, manualServices, paths, readEnvFile,
  secretNames, unitFiles, withNames,
} from './setup.mjs';

const { parse, stringify } = createRequire(join(REPO, 'agent', 'package.json'))('yaml');

const step = (title) => console.log(`\n== ${title}`);
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });

/** Writes `text` only when it differs; returns whether it wrote. */
function writeIfChanged(file, text, mode) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const same = existsSync(file) && readFileSync(file, 'utf8') === text;
  if (!same) writeFileSync(file, text, { mode });
  if (mode !== undefined) chmodSync(file, mode);
  return !same;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over ?? {})) out[k] = isObject(v) && isObject(base?.[k]) ? merge(base[k], v) : v;
  return out;
}
const get = (o, key) => key.split('.').reduce((x, k) => x?.[k], o);
function set(o, key, value) {
  const keys = key.split('.');
  let x = o;
  for (const k of keys.slice(0, -1)) x = (x[k] = isObject(x[k]) ? x[k] : {});
  x[keys.at(-1)] = value;
}

function systemTimezone() {
  try { return readFileSync('/etc/timezone', 'utf8').trim() || 'UTC'; } catch { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; }
}

/** The questions, in order. `when` hides a question that the earlier answers make moot. */
const QUESTIONS = [
  { key: 'language', ask: 'Language of review messages and alerts (en, it)', def: 'en' },
  { key: 'timezone', ask: 'Time zone (IANA, for example Europe/Rome)', def: systemTimezone },
  { key: 'app_origin', ask: 'GoHighLevel app host (your white-label domain, or app.gohighlevel.com)', def: 'app.gohighlevel.com' },
  { key: 'service_account.email', ask: 'Email of the GoHighLevel service user the agent logs in as', required: true },
  { key: 'author.provider', ask: 'LLM provider for the spec author, as Hermes names it', def: 'openai-codex' },
  { key: 'author.model', ask: 'LLM model', def: 'gpt-6.1-terra' },
  { key: 'author.key_env', ask: 'Variable that holds the provider API key (empty: log in with Hermes instead)', def: '' },
  { key: 'source.kind', ask: 'Where briefs arrive: local (a folder on this machine) or drive (Google Drive via rclone)', def: 'local' },
  { key: 'source.local.path', ask: 'Local queue folder (inbox/, in-progress/, done/ are created in it)', def: '~/hermes-ghl-agent-queue', when: (a) => get(a, 'source.kind') === 'local' },
  { key: 'source.drive.remote', ask: 'rclone remote name', def: 'gdrive', when: (a) => get(a, 'source.kind') === 'drive' },
  { key: 'source.drive.root', ask: 'Base folder on the remote (empty: its root)', def: '', when: (a) => get(a, 'source.kind') === 'drive' },
  { key: 'notify.review.kind', ask: 'Where review messages go: slack, webhook or stdout', def: 'stdout' },
  { key: 'notify.review.slack.channel', ask: 'Slack channel id of the reviewers (C..., G... or D...)', when: (a) => get(a, 'notify.review.kind') === 'slack', required: true },
  { key: 'notify.review.slack.token_env', ask: 'Variable that holds the Slack bot token', def: 'SLACK_BOT_TOKEN', when: (a) => get(a, 'notify.review.kind') === 'slack' },
  { key: 'notify.review.webhook.url_env', ask: 'Variable that holds the review webhook URL', def: 'AGENT_REVIEW_WEBHOOK_URL', when: (a) => get(a, 'notify.review.kind') === 'webhook' },
  { key: 'notify.alerts.kind', ask: 'Where operator alerts go: slack, webhook or stdout', def: (a) => get(a, 'notify.review.kind') },
  { key: 'notify.alerts.slack.channel', ask: 'Slack channel id for alerts', def: (a) => get(a, 'notify.review.slack.channel'), when: (a) => get(a, 'notify.alerts.kind') === 'slack', required: true },
  { key: 'notify.alerts.slack.token_env', ask: 'Variable that holds the Slack bot token', def: (a) => get(a, 'notify.review.slack.token_env') ?? 'SLACK_BOT_TOKEN', when: (a) => get(a, 'notify.alerts.kind') === 'slack' },
  { key: 'notify.alerts.webhook.url_env', ask: 'Variable that holds the alert webhook URL', def: 'AGENT_ALERT_WEBHOOK_URL', when: (a) => get(a, 'notify.alerts.kind') === 'webhook' },
];

async function askAll(existing) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answers = structuredClone(existing);
  try {
    for (const q of QUESTIONS) {
      if (q.when && !q.when(answers)) continue;
      const current = get(answers, q.key);
      const def = current ?? (typeof q.def === 'function' ? q.def(answers) : q.def) ?? '';
      for (;;) {
        const value = (await rl.question(`${q.ask}${def !== '' ? ` [${def}]` : ''}: `)).trim() || def;
        if (q.required && !value) { console.log('  required'); continue; }
        set(answers, q.key, value === '' && q.key === 'author.key_env' ? null : value);
        break;
      }
    }
  } finally { rl.close(); }
  return answers;
}

async function configStep(p, opts) {
  step(`Agent config (${p.configFile})`);
  const existing = existsSync(p.configFile) ? (parse(readFileSync(p.configFile, 'utf8')) ?? {}) : {};
  let raw;
  if (opts.config) raw = merge(existing, parse(readFileSync(opts.config, 'utf8')) ?? {});
  else if (opts['non-interactive']) {
    if (!existsSync(p.configFile)) throw new Error('--non-interactive needs --config <file> on the first run (same keys as agent/config.example.yaml)');
    raw = existing;
  } else raw = await askAll(existing);
  const c = parseConfig(raw, { baseDir: p.configDir });
  if (!c.service_account.email) throw new Error('service_account.email is required: the GoHighLevel user the agent logs in as');
  const text = `# Written by hermes-ghl-agent init; every key is documented in agent/config.example.yaml.\n# Edit it and run init again. No secret values here: *_env keys name variables in secrets.env.\n${stringify(raw)}`;
  console.log(writeIfChanged(p.configFile, text, 0o600) ? 'written' : 'ok: unchanged');
  return c;
}

function secretsStep(p, c) {
  step(`Secrets file (${p.secretsFile})`);
  const names = secretNames(c);
  const before = existsSync(p.secretsFile) ? readFileSync(p.secretsFile, 'utf8') : null;
  writeIfChanged(p.secretsFile, withNames(before, names, SECRETS_HEADER), 0o600);
  const values = readEnvFile(p.secretsFile);
  const empty = names.filter(n => !values[n]);
  console.log(names.length ? `names: ${names.join(', ')}${empty.length ? ` (to fill: ${empty.join(', ')})` : ''}` : 'no secret needed by this config');
  step(`Login identity (${p.identityFile})`);
  let text = existsSync(p.identityFile) ? readFileSync(p.identityFile, 'utf8') : `${IDENTITY_HEADER}\n`;
  const id = readEnvFile(p.identityFile);
  if (id.GHL_EMAIL === undefined) text = `${text}${text.endsWith('\n') ? '' : '\n'}GHL_EMAIL=${c.service_account.email}\n`;
  else if (id.GHL_EMAIL !== c.service_account.email) console.log(`warning: GHL_EMAIL there is ${id.GHL_EMAIL}, the config says ${c.service_account.email}; not changed`);
  writeIfChanged(p.identityFile, withNames(text, ['GHL_PASSWORD'], IDENTITY_HEADER), 0o600);
  console.log('ok');
}

function queueStep(c) {
  if (c.source.kind !== 'local') return;
  step(`Local queue (${c.source.local.path})`);
  for (const stage of Object.values(c.source.stages)) mkdirSync(join(c.source.local.path, stage), { recursive: true });
  console.log(`ok: ${Object.values(c.source.stages).join(', ')}`);
}

function hermesInstalled(p, pin) {
  const head = run('git', ['-C', p.hermesDir, 'rev-parse', 'HEAD']).stdout?.trim();
  return head === pin.commit && existsSync(p.hermesBin);
}

function hermesStep(p, opts) {
  const pin = hermesPin();
  step(`Hermes Agent ${pin.version} (${pin.commit.slice(0, 8)}, agent/hermes/UPSTREAM.md)`);
  if (opts['skip-hermes']) { console.log('skipped (--skip-hermes): the spec author cannot run until Hermes is installed'); return 'skipped'; }
  if (hermesInstalled(p, pin)) { console.log(`ok: ${p.hermesDir}`); return 'installed'; }
  // Upstream's own installer, fetched at the pinned commit (not the moving install URL), told to
  // check out that commit. Nous Research, MIT: see agent/hermes/UPSTREAM.md.
  const script = join(p.dataDir, `hermes-install-${pin.commit.slice(0, 12)}.sh`);
  mkdirSync(p.dataDir, { recursive: true });
  const got = run('curl', ['-fsSL', '--retry', '5', '--retry-all-errors', '--retry-delay', '5', pin.installScript, '-o', script], { stdio: 'inherit' });
  if (got.status !== 0) throw new Error(`could not download ${pin.installScript}`);
  const r = run('bash', [script, '--commit', pin.commit, '--non-interactive', '--skip-browser', '--skip-computer-use'], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`the Hermes installer failed (exit ${r.status}); its log: ~/.hermes/logs/install.log`);
  if (!hermesInstalled(p, pin)) throw new Error(`Hermes installed, but ${p.hermesDir} is not at ${pin.commit} or ${p.hermesBin} is missing`);
  console.log(`installed: ${p.hermesDir}`);
  return 'installed';
}

function browserStep(opts) {
  step('Chromium for the GoHighLevel login (Playwright, engine/)');
  if (opts['skip-browser']) { console.log('skipped (--skip-browser): `ghl session` needs it for the first login'); return 'skipped'; }
  const engine = join(REPO, 'engine');
  const probe = run(process.execPath, ['-e', 'const p=require("playwright").chromium.executablePath();process.exit(require("node:fs").existsSync(p)?0:1)'], { cwd: engine });
  if (probe.status === 0) { console.log('ok'); return 'installed'; }
  const npx = join(dirname(process.execPath), 'npx');
  const r = run(npx, ['playwright', 'install', '--with-deps', 'chromium'], { cwd: engine, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('playwright install --with-deps chromium failed');
  return 'installed';
}

function renderStep(p, c) {
  step(`Hermes profile and tick script (${c.author.hermes_home})`);
  const r = run(process.execPath, [join(REPO, 'agent', 'scripts', 'hermes-render.mjs'), '--out', c.author.hermes_home, '--no-cron-job'],
    { env: { ...process.env, AGENT_CONFIG: p.configFile }, stdio: 'inherit' });
  if (r.status !== 0) throw new Error('hermes-render failed');
}

export const systemdAvailable = () => run('systemctl', ['--user', 'show-environment']).status === 0;

function servicesStep(p, c, opts, hermes) {
  step('Services (systemd user units)');
  if (opts['no-systemd'] || !systemdAvailable()) {
    console.log(`${opts['no-systemd'] ? '--no-systemd' : 'no systemd user manager here'}: start these yourself instead`);
    for (const line of manualServices({ p, c })) console.log(`  ${line}`);
    return false;
  }
  const units = unitFiles({ p, c });
  let changed = false;
  for (const [name, text] of Object.entries(units)) changed = writeIfChanged(join(p.unitDir, name), text) || changed;
  if (changed) run('systemctl', ['--user', 'daemon-reload'], { stdio: 'inherit' });
  const enable = [UNITS.timer, ...(hermes === 'installed' ? [UNITS.gateway] : [])];
  const r = run('systemctl', ['--user', 'enable', '--now', ...enable], { stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`systemctl --user enable --now ${enable.join(' ')} failed`);
  const user = process.env.USER || run('id', ['-un']).stdout.trim();
  if (!/Linger=yes/.test(run('loginctl', ['show-user', user, '--property=Linger']).stdout ?? '')) {
    const linger = ['loginctl', 'enable-linger', user];
    const full = process.getuid() === 0 ? linger : ['sudo', ...(opts['non-interactive'] ? ['-n'] : []), ...linger];
    const l = run(full[0], full.slice(1), { stdio: 'inherit' });
    console.log(l.status === 0 ? 'linger on: the units run without a login session' : `warning: run \`sudo loginctl enable-linger ${user}\` or the units stop at logout`);
  }
  console.log(`ok: ${enable.join(', ')}`);
  return true;
}

function nextSteps(p, c) {
  const values = readEnvFile(p.secretsFile);
  const empty = secretNames(c).filter(n => !values[n]);
  const lines = [];
  if (empty.length) lines.push(`Put the values of ${empty.join(', ')} in ${p.secretsFile} (mode 600).`);
  if (!c.author.key_env) lines.push(`Log the LLM provider in for the profile: \`hermes -p ${c.author.hermes_profile} model\` (provider ${c.author.provider}).`);
  if (c.source.kind === 'drive') lines.push(`Configure the rclone remote: \`rclone config\` (name: ${c.source.drive.remote}).`);
  lines.push(
    `In GoHighLevel, add ${c.service_account.email} to every client location as an admin user.`,
    `First login: set GHL_PASSWORD in ${p.identityFile} or use HEADED=1 with a display. Run \`hermes-ghl-agent login --location-id <id>\`.`,
    `Authorize each location (reads it live, checks the service user, writes clients/<slug>.env): \`hermes-ghl-agent authorize --slug <slug> --location-id <id>\`, then ratify it in ${join(c.workspace, 'locations.allow.json')} by hand.`,
    c.source.kind === 'local' ? `Drop a client folder with its brief into ${join(c.source.local.path, c.source.stages.todo)}.` : `Drop a client folder with its brief into ${c.source.drive.remote}:${c.source.drive.root}/${c.source.stages.todo}.`,
    'Check everything: `hermes-ghl-agent doctor`.',
  );
  step('Next steps (by hand)');
  lines.forEach((l, i) => console.log(`${i + 1}. ${l}`));
}

async function init(argv) {
  const { values: opts } = parseArgs({ args: argv, options: {
    'non-interactive': { type: 'boolean' }, config: { type: 'string' }, 'skip-hermes': { type: 'boolean' },
    'skip-browser': { type: 'boolean' }, 'no-systemd': { type: 'boolean' },
  } });
  const p = paths();
  const c = await configStep(p, opts);
  secretsStep(p, c);
  queueStep(c);
  const hermes = hermesStep(p, opts);
  const browser = browserStep(opts);
  renderStep(p, c);
  const systemd = servicesStep(p, c, opts, hermes);
  writeIfChanged(p.stateFile, `${JSON.stringify({ hermes, browser, systemd }, null, 2)}\n`, 0o600);
  nextSteps(p, c);
}

// Manual onboarding has no inbox receipt. Use the exact-ID resolver, which checks
// membership and prints the proposed allowlist entry for human ratification.
function onboard(cmd, argv) {
  const options = { 'location-id': { type: 'string' } };
  if (cmd === 'authorize') options.slug = { type: 'string' };
  const { values } = parseArgs({ args: argv, options });
  const id = assertLocationId(values['location-id']);
  const p = paths();
  const env = { ...process.env, AGENT_CONFIG: p.configFile, AGENT_IDENTITY_FILE: p.identityFile };
  const c = loadConfig(env);
  if (!c.service_account.email) throw new Error('run init first');
  let args;
  if (cmd === 'login') {
    args = [join(REPO, 'engine/bin/ghl.mjs'), 'session', '--location-id', id, '--host', c.app_origin];
  } else {
    if (!/^[a-z0-9-]+$/.test(values.slug ?? '')) throw new Error('provide --slug with lowercase letters, digits or hyphens');
    mkdirSync(join(c.workspace, 'clients'), { recursive: true, mode: 0o700 });
    args = [join(REPO, 'agent/scripts/resolve-client.mjs'), '--slug', values.slug, '--location-id', id];
  }
  process.exitCode = run(process.execPath, args, { env, stdio: 'inherit' }).status ?? 1;
}

const [cmd, ...rest] = process.argv.slice(2);
try {
  if (cmd === 'init') await init(rest);
  else if (cmd === 'doctor') process.exitCode = doctor() ? 0 : 1;
  else if (cmd === 'authorize' || cmd === 'login') onboard(cmd, rest);
  else { console.error(`unknown command: ${cmd}`); process.exitCode = 64; }
} catch (error) {
  console.error(`\nerror: ${error.message}`);
  process.exitCode = 1;
}
