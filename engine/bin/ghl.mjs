#!/usr/bin/env node
// Single entry point of the engine, per client.
//
//   ghl discover --client acme-dental
//   ghl plan     --client acme-dental --spec specs/acme-dental.run-a.json
//   ghl apply    --client acme-dental --spec specs/acme-dental.run-a.json   (draft only: --publish is refused)
//   ghl clients                                                             lists configured clients
//
// Each client is a file `clients/<slug>.env` with its location id and token
// (see clients/example.env.example). The environment is loaded HERE, once, and passed
// to the child script: children never know which file it came from.
//
// The session (`.ghl-session.json`) belongs to the service user that the agency adds to
// each client location, so one file serves every client. `GHL_SESSION_FILE` in a client
// file separates it when a client needs its own identity.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import util from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertClientSlug, assertExistingPathInside } from '../src/paths.mjs';

const ROOT = resolve(fileURLToPath(new URL('../', import.meta.url)));
const CLIENTS_DIR = join(ROOT, 'clients');
const log = (...a) => console.log('[ghl]', ...a);
const sessionPath = () => process.env.GHL_SESSION_FILE
  ? assertExistingPathInside(ROOT, resolve(ROOT, process.env.GHL_SESSION_FILE), 'GHL_SESSION_FILE')
  : join(ROOT, '.ghl-session.json');

export const COMMANDS = {
  session:   { script: 'src/ghl/session.mjs', descr: 'capture the admin session (browser login, optional OTP mailbox)' },
  identity:  { script: 'scripts/preflight-identity.mjs', descr: 'read-only preflight of account, location and actor' },
  discover:  { script: 'src/ghl/discover.mjs', descr: 'read-only inventory of the location and real trigger shapes' },
  propose:   { script: 'src/proposal/proposal.mjs', descr: 'read-only recipient proposal against the inventory' },
  mappa:     { script: 'scripts/mappa-capacita.mjs', descr: 'read-only list of every action and trigger the server offers' },
  setup:     { script: 'src/setup/setup.mjs', descr: 'tags, fields, pipelines and values the workflows reference (dry-run without --apply)' },
  plan:      { script: 'src/run/run.mjs', descr: 'compile the plan; writes nothing to the CRM' },
  apply:     { script: 'src/run/run.mjs', descr: 'write the workflows as drafts', extra: ['--apply'] },
  review:    { script: 'src/run/review.mjs', descr: 'compare the plan with the server, field by field' },
  deliver:   { script: 'src/run/deliver.mjs', descr: 'delivery document for the client' },
  implement: { script: 'src/run/implement.mjs', descr: 'the whole chain in one command (plan only without --apply)' },
  learn:     { script: 'src/run/learning.mjs', descr: 'local report of the learning cycle' },
  'controlla-consegna': { script: 'scripts/controlla-consegna.mjs', descr: 'read-only aftercare: what changed in the CRM after delivery' },
  'workflow-leggi': { script: 'scripts/workflow-leggi.mjs', descr: 'print one workflow of the location, read-only (--condizioni for branch conditions)' },
  'author-packet': { script: 'scripts/authoring.mjs', extra: ['packet'], descr: 'write the local packet a spec author needs (offline)' },
  'author-check': { script: 'scripts/authoring.mjs', extra: ['check'], descr: 'offline preflight of an authored spec (no CRM requests)' },
  recover:   { script: 'scripts/recover-client.mjs', descr: 'diagnose a run and re-write only missing or partial drafts with proven ownership' },
  'deliver-askai': { script: 'src/run/deliver-askai.mjs', descr: 'delivery and reviewer to-do list for the Ask AI lane' },
};

// The learning report is collected even when the child phase fails. A dry plan writes no
// run, so the report would describe someone else's artifacts as its own.
const LEARNING_AFTER = new Set(['apply', 'review', 'deliver', 'implement']);
const collectLearning = (command, args) => LEARNING_AFTER.has(command) && (command !== 'implement' || args.includes('--apply'));

function argValue(args, flag, def = null) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
}

/** Locations listed in the token claim. A stale snapshot: not an authorization (the guard is src/ghl/guard.mjs). */
function tokenLocations() {
  const f = sessionPath();
  if (!existsSync(f)) return null;
  try {
    const s = JSON.parse(readFileSync(f, 'utf8'));
    const jwt = s['token-id'];
    if (!jwt) return null;
    const claim = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString());
    return { locations: Array.isArray(claim.locations) ? claim.locations : [], type: claim.type ?? null,
      expired: typeof claim.exp === 'number' && Date.now() > claim.exp * 1000 };
  } catch {
    return null;
  }
}

const readEnvFile = (file) => util.parseEnv(readFileSync(file, 'utf8'));

/*
 * The agent identity (login email, password, OTP mailbox) is the same for every client.
 * It lives outside the repo (default ~/.config/ghl-engine/identity.env, mode 600) so it
 * cannot end up in a commit. It is loaded AFTER the shell/client check below: otherwise
 * it would trip the check itself, and a GHL_PASSWORD typed into the shell would pass.
 */
const IDENTITY_KEYS = ['GHL_EMAIL', 'GHL_PASSWORD', 'GHL_OTP_EMAIL', 'GHL_OTP_APP_PASSWORD'];
const IDENTITY_FILE = process.env.AGENT_IDENTITY_FILE || join(homedir(), '.config', 'ghl-engine', 'identity.env');

function loadIdentity() {
  if (!existsSync(IDENTITY_FILE)) return;
  const fromFile = readEnvFile(IDENTITY_FILE);
  const ignored = Object.keys(fromFile).filter((k) => !IDENTITY_KEYS.includes(k));
  if (ignored.length) log(`identity: ignored unexpected keys (${ignored.join(', ')})`);
  const set = [];
  for (const k of IDENTITY_KEYS) {
    if (fromFile[k] === undefined || k in process.env) continue;
    process.env[k] = fromFile[k];
    set.push(k);
  }
  if (set.length) log(`agent identity from ${IDENTITY_FILE}: ${set.join(', ')}`);
}

/** An error message must not print a token in full: enough to recognise it, not to read it. */
function maskSecret(key, value) {
  const v = String(value ?? '');
  if (!/PIT|TOKEN|PASSWORD|SECRET|KEY/i.test(key)) return v || '(empty)';
  return v ? `${v.slice(0, 6)}…${v.slice(-4)} (${v.length} chars)` : '(empty)';
}

function configuredClients() {
  if (!existsSync(CLIENTS_DIR)) return [];
  return readdirSync(CLIENTS_DIR).filter((f) => f.endsWith('.env')).map((f) => f.slice(0, -4)).sort();
}

function help() {
  console.log('\nUsage: ghl <command> --client <slug> [options]\n');
  for (const [name, c] of Object.entries(COMMANDS)) console.log(`  ${name.padEnd(19)} ${c.descr}`);
  console.log(`  ${'clients'.padEnd(19)} list configured clients\n`);
  const clients = configuredClients();
  console.log(clients.length ? `Clients: ${clients.join(', ')}\n` : `No client in ${CLIENTS_DIR}\n`);
}

/** Explicit --client, or GHL_CLIENT. With exactly one configured client it uses it and says so. */
function resolveClient(argv) {
  const i = argv.indexOf('--client');
  if (i >= 0 && argv[i + 1]) return assertClientSlug(argv[i + 1]);
  if (process.env.GHL_CLIENT) return assertClientSlug(process.env.GHL_CLIENT);
  const clients = configuredClients();
  if (clients.length === 1) {
    log(`--client not given: using the only configured client, "${clients[0]}".`);
    return clients[0];
  }
  console.error(clients.length
    ? `\nMissing --client. Configured clients: ${clients.join(', ')}\n`
    : `\nMissing --client, and ${CLIENTS_DIR} has no client.\nCreate one by copying clients/example.env.example to clients/<slug>.env\n`);
  process.exit(2);
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (!command || command === '--help' || command === '-h') { help(); return; }
  if (command === 'clients') {
    const clients = configuredClients();
    if (!clients.length) { console.log(`no client in ${CLIENTS_DIR}`); return; }
    console.log('');
    for (const slug of clients) {
      let loc = '(location not readable)';
      try { loc = readFileSync(join(CLIENTS_DIR, `${slug}.env`), 'utf8').match(/^GHL_LOCATION_ID=(.+)$/m)?.[1]?.trim() || loc; }
      catch { /* shown in the column */ }
      console.log(`  ${slug.padEnd(24)} ${loc}`);
    }
    const tok = tokenLocations();
    console.log(tok
      ? `\n  token type "${tok.type}"${tok.expired ? ', expired (refresh renews it)' : ''}; the claim lists ${tok.locations.length} location(s) and is not an authorization\n`
      : '\n  no session: `ghl session --client <slug>`\n');
    return;
  }
  const conf = COMMANDS[command];
  if (!conf) { console.error(`unknown command: ${command}`); help(); process.exit(2); }

  // The shared session precedes the first client binding. Only the session
  // command may use this path. It creates no client or allowlist entry.
  if (command === 'session' && argv.includes('--location-id')) {
    const [, flag, id, hostFlag, host] = argv;
    if (argv.length !== 5 || flag !== '--location-id' || !/^[a-zA-Z0-9]{20}$/.test(id)
        || hostFlag !== '--host' || !/^[a-z0-9.-]+$/i.test(host)) {
      throw new Error('expected session --location-id <20 alphanumeric characters> --host <host>');
    }
    if (Object.keys(process.env).some(k => k.startsWith('GHL_'))) throw new Error('unset GHL_* shell variables before first login');
    loadIdentity();
    const r = spawnSync(process.execPath, [join(ROOT, conf.script)], {
      cwd: ROOT, stdio: 'inherit', env: { ...process.env, GHL_LOCATION_ID: id, GHL_APP_ORIGIN: 'https://' + host },
    });
    process.exit(r.status ?? 1);
  }

  const slug = resolveClient(argv);
  const envFile = join(CLIENTS_DIR, `${slug}.env`);
  if (!existsSync(envFile)) {
    console.error(`\nclient "${slug}": missing ${envFile}\nConfigured clients: ${configuredClients().join(', ') || '(none)'}\n`);
    process.exit(2);
  }

  // `--lock`: re-run the command under `flock` on `.<slug>.lock`, for schedulers that refuse
  // `flock ... node ...` as a command line. Without `--lock` nothing changes.
  if (argv.includes('--lock') && !process.env.ENGINE_LOCK_HELD) {
    const lockFile = join(ROOT, `.${slug}.lock`);
    const withoutLock = argv.filter((a) => a !== '--lock');
    const r = spawnSync('flock', [lockFile, process.execPath, fileURLToPath(import.meta.url), ...withoutLock],
      { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ENGINE_LOCK_HELD: lockFile } });
    if (r.error) { console.error(`--lock: flock not runnable (${r.error.message})`); process.exit(1); }
    process.exit(r.status ?? 1);
  }

  if (typeof process.loadEnvFile !== 'function') {
    console.error(`Node >= 20.12 is required for process.loadEnvFile (found ${process.version})`);
    process.exit(2);
  }
  /*
   * process.loadEnvFile does NOT override a variable already in the environment. A GHL_*
   * left exported in the shell would silently win over the client file: inventory read
   * from one location, writes sent to another. So compare first, and stop on any
   * divergence or on any GHL_* the client file does not declare.
   */
  const fromFile = readEnvFile(envFile);
  const diverging = [];
  for (const [k, v] of Object.entries(fromFile)) {
    if (k in process.env && process.env[k] !== v) diverging.push({ k, env: process.env[k], file: v });
  }
  // Process-level variables, set by the engine or its lock owner, not by the client.
  const PROCESS_VARS = new Set(['GHL_CLIENT', 'GHL_RUN_LOCK_OWNER', 'GHL_RUN_LOCK_MARKER_PID', 'GHL_RUN_LOCK_MARKER_TOKEN', 'GHL_CRON_OWNER', 'GHL_CRON_LOCK_FILE', 'GHL_CRON_WORKER_PID', 'GHL_IMPLEMENTATION_DEADLINE_AT']);
  const intruders = Object.keys(process.env).filter((k) => k.startsWith('GHL_') && !PROCESS_VARS.has(k) && !(k in fromFile));

  if (diverging.length || intruders.length) {
    console.error(`\n✗ the shell environment contradicts clients/${slug}.env, and the shell would win.\n`);
    for (const d of diverging) console.error(`  ${d.k}\n      env:  ${maskSecret(d.k, d.env)}\n      file: ${maskSecret(d.k, d.file)}`);
    for (const k of intruders) console.error(`  ${k}\n      env:  ${maskSecret(k, process.env[k])}\n      file: (not declared)`);
    console.error(`\n  Remove them from the shell:\n\n      unset ${[...diverging.map((d) => d.k), ...intruders].join(' ')}\n`);
    process.exit(2);
  }

  if (process.env.GHL_IMPLEMENTATION_DEADLINE_AT) {
    try {
      const { parseDeadlineAt } = await import('../src/run/askai-lane.mjs');
      parseDeadlineAt(process.env.GHL_IMPLEMENTATION_DEADLINE_AT);
    } catch (error) { console.error(error.message); process.exit(2); }
  }
  process.loadEnvFile(envFile);
  process.env.GHL_CLIENT = slug;
  loadIdentity();

  const passing = argv.slice(1).filter((a, n, arr) => a !== '--client' && arr[n - 1] !== '--client' && a !== '--lock');
  log(`client "${slug}" · location ${process.env.GHL_LOCATION_ID} · artifacts/${slug}/`);

  const r = spawnSync(process.execPath, [join(ROOT, conf.script), ...(conf.extra || []), ...passing],
    { cwd: ROOT, stdio: 'inherit', env: process.env });
  const exitCode = r.status ?? 1;
  if (collectLearning(command, passing)) {
    const learningArgs = [join(ROOT, 'src/run/learning.mjs'), '--command', command, '--exit-code', String(exitCode)];
    const spec = argValue(passing, '--spec');
    const run = argValue(passing, '--run') || process.env.RUN;
    if (spec) learningArgs.push('--spec', spec);
    if (run) learningArgs.push('--run', run);
    if (r.signal) learningArgs.push('--signal', r.signal);
    const learning = spawnSync(process.execPath, learningArgs, { cwd: ROOT, stdio: 'inherit', env: process.env });
    if (learning.status !== 0) log(`⚠ learning report failed (exit ${learning.status ?? 1}); the run outcome is unchanged.`);
  }
  process.exit(exitCode);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((e) => { console.error(`\n✗ ${e?.message ?? e}\n`); process.exit(1); });
}
