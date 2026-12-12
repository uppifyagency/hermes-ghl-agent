// hermes-ghl-agent doctor: checks what init set up and prints, for each missing piece, how to
// fix it. FAIL means the agent cannot run; WARN means a manual step is still open. Exit 0 when
// nothing FAILs. Never prints a secret value.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { loadConfig } from '../../agent/src/config.mjs';
import { renderAll } from '../../agent/scripts/hermes-render.mjs';
import { REPO, UNITS, hermesPin, manualServices, nodeVersion, paths, readEnvFile, secretNames, systemDeps, unitFiles } from './setup.mjs';

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const onPath = (cmd) => run('sh', ['-c', `command -v ${cmd}`]).status === 0;
const mode = (file) => statSync(file).mode & 0o777;
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

export function doctor({ env = process.env, log = console.log } = {}) {
  const p = paths(env);
  // The rendered tick script exports AGENT_CONFIG; compare against a render with the same value.
  process.env.AGENT_CONFIG = p.configFile;
  const results = [];
  const check = (name, status, detail = '') => results.push({ name, status, detail });
  const state = JSON.parse(read(p.stateFile) ?? '{}');

  const os = read('/etc/os-release') ?? '';
  const osId = `${os.match(/^ID=(.*)$/m)?.[1] ?? '?'} ${os.match(/^VERSION_ID="?([^"\n]*)/m)?.[1] ?? '?'}`;
  check('OS', osId === 'ubuntu 24.04' ? 'ok' : 'warn', osId === 'ubuntu 24.04' ? 'Ubuntu 24.04' : `${osId}: only Ubuntu 24.04 is tested`);

  const missingPkgs = [], missingCmds = [];
  for (const d of systemDeps()) {
    if (run('dpkg-query', ['-W', '-f=${db:Status-Abbrev}', d.pkg]).stdout !== 'ii ') missingPkgs.push(d.pkg);
    for (const cmd of d.commands) if (!onPath(cmd)) missingCmds.push(cmd);
  }
  check('system packages', missingPkgs.length || missingCmds.length ? 'fail' : 'ok',
    missingPkgs.length || missingCmds.length ? `missing ${[...missingPkgs, ...missingCmds].join(', ')}: run init` : 'install/system-deps.txt');

  const want = nodeVersion();
  check('Node', process.versions.node === want ? 'ok' : 'fail', process.versions.node === want ? `${want} (${process.execPath})` : `running ${process.versions.node}, engine/.node-version says ${want}: run init`);

  for (const d of ['engine', 'agent']) {
    const lock = createHash('sha256').update(readFileSync(join(REPO, d, 'package-lock.json'))).digest('hex');
    const ok = read(join(REPO, d, 'node_modules', '.hermes-ghl-agent-lock.sha256'))?.trim() === lock;
    check(`npm packages (${d})`, ok ? 'ok' : 'fail', ok ? '' : 'missing or older than package-lock.json: run init');
  }

  let c = null;
  if (!existsSync(p.configFile)) check('config', 'fail', `${p.configFile} missing: run init`);
  else {
    try {
      c = loadConfig({ ...env, AGENT_CONFIG: p.configFile, AGENT_WORKSPACE: '' });
      check('config', c.service_account.email ? 'ok' : 'fail', c.service_account.email ? p.configFile : 'service_account.email is empty');
      if (mode(p.configFile) & 0o077) check('config mode', 'warn', `${p.configFile} is readable by others`);
    } catch (error) { check('config', 'fail', error.message); }
  }
  if (!c) return report(results, log);

  const names = secretNames(c);
  if (names.length) {
    if (!existsSync(p.secretsFile)) check('secrets', 'fail', `${p.secretsFile} missing: run init`);
    else {
      const values = readEnvFile(p.secretsFile);
      const empty = names.filter(n => !values[n]);
      if (mode(p.secretsFile) & 0o077) check('secrets mode', 'fail', `chmod 600 ${p.secretsFile}`);
      check('secrets', empty.length ? 'fail' : 'ok', empty.length ? `empty in ${p.secretsFile}: ${empty.join(', ')}` : names.join(', '));
    }
  } else check('secrets', 'ok', 'this config needs none');

  const id = readEnvFile(p.identityFile);
  if (!existsSync(p.identityFile)) check('login identity', 'fail', `${p.identityFile} missing: run init`);
  else if (id.GHL_EMAIL !== c.service_account.email) check('login identity', 'fail', `GHL_EMAIL in ${p.identityFile} is not ${c.service_account.email}`);
  else if (mode(p.identityFile) & 0o077) check('login identity', 'fail', `chmod 600 ${p.identityFile}`);
  else check('login identity', id.GHL_PASSWORD ? 'ok' : 'warn', id.GHL_PASSWORD ? c.service_account.email : 'GHL_PASSWORD empty: use HEADED=1 with a display for manual login');

  if (c.source.kind === 'local') {
    const missing = Object.values(c.source.stages).filter(s => !existsSync(join(c.source.local.path, s)));
    check('queue', missing.length ? 'fail' : 'ok', missing.length ? `missing in ${c.source.local.path}: ${missing.join(', ')}` : c.source.local.path);
  } else {
    const remotes = run('rclone', ['listremotes']).stdout ?? '';
    check('queue', remotes.split('\n').includes(`${c.source.drive.remote}:`) ? 'ok' : 'warn', `rclone remote ${c.source.drive.remote}:${remotes.includes(`${c.source.drive.remote}:`) ? '' : ' not configured: rclone config'}`);
  }

  const pin = hermesPin();
  const head = run('git', ['-C', p.hermesDir, 'rev-parse', 'HEAD']).stdout?.trim();
  if (head === pin.commit && existsSync(p.hermesBin)) {
    const v = run(p.hermesBin, ['--version'], { timeout: 60_000 });
    check('Hermes', v.status === 0 ? 'ok' : 'fail', v.status === 0 ? `${pin.version} at ${p.hermesDir}` : `${p.hermesBin} --version failed: ${(v.stderr || v.stdout || '').trim().split('\n').at(-1)}`);
  } else if (state.hermes === 'skipped') check('Hermes', 'warn', 'skipped with --skip-hermes: the spec author cannot run');
  else check('Hermes', 'fail', head ? `${p.hermesDir} is at ${head.slice(0, 8)}, pinned ${pin.commit.slice(0, 8)}: run init` : 'not installed: run init');
  if (!c.author.key_env) check('LLM login', 'warn', `not checkable offline: log in with \`hermes -p ${c.author.hermes_profile} model\` (${c.author.provider})`);

  const rendered = renderAll(c);
  const drift = Object.entries(rendered).filter(([rel]) => rel !== 'cron/jobs.json').filter(([rel, text]) => read(join(c.author.hermes_home, rel)) !== text).map(([rel]) => rel);
  check('Hermes profile', drift.length ? 'fail' : 'ok', drift.length ? `missing or out of date in ${c.author.hermes_home}: ${drift.join(', ')}: run init` : c.author.hermes_home);

  const chromium = run(process.execPath, ['-e', 'process.stdout.write(require("playwright").chromium.executablePath())'], { cwd: join(REPO, 'engine') }).stdout;
  if (chromium && existsSync(chromium)) check('Chromium', 'ok', chromium);
  else check('Chromium', state.browser === 'skipped' ? 'warn' : 'fail', `missing: \`ghl session\` cannot log in${state.browser === 'skipped' ? ' (skipped with --skip-browser)' : ': run init'}`);

  if (state.systemd) {
    const units = unitFiles({ p, c });
    const stale = Object.entries(units).filter(([name, text]) => read(join(p.unitDir, name)) !== text).map(([name]) => name);
    if (stale.length) check('systemd units', 'fail', `missing or out of date: ${stale.join(', ')}: run init`);
    const active = (u) => run('systemctl', ['--user', 'is-active', u]).stdout.trim();
    const timer = active(UNITS.timer);
    check(UNITS.timer, timer === 'active' ? 'ok' : 'fail', timer === 'active' ? 'active' : `${timer}: systemctl --user enable --now ${UNITS.timer}`);
    if (state.hermes === 'installed') {
      const gateway = active(UNITS.gateway);
      check(UNITS.gateway, gateway === 'active' ? 'ok' : 'fail', gateway === 'active' ? 'active' : `${gateway}: journalctl --user -u ${UNITS.gateway}`);
    }
  } else check('services', 'warn', `no systemd: run them yourself:\n${manualServices({ p, c }).map(l => `      ${l}`).join('\n')}`);

  check('first login', existsSync(join(c.workspace, '.ghl-session.json')) ? 'ok' : 'warn', existsSync(join(c.workspace, '.ghl-session.json')) ? '' : 'no session yet: `hermes-ghl-agent login --location-id <id>`');
  const allow = read(join(c.workspace, 'locations.allow.json'));
  const located = allow ? Object.keys(JSON.parse(allow)).filter(k => !k.startsWith('_')).length : 0;
  check('authorized locations', located ? 'ok' : 'warn', located ? `${located} in locations.allow.json` : 'none yet: `hermes-ghl-agent authorize`, then ratify locations.allow.json');
  return report(results, log);
}

function report(results, log) {
  const tag = { ok: ' ok ', warn: 'WARN', fail: 'FAIL' };
  for (const r of results) log(`[${tag[r.status]}] ${r.name}${r.detail ? `: ${r.detail}` : ''}`);
  const fails = results.filter(r => r.status === 'fail').length, warns = results.filter(r => r.status === 'warn').length;
  log(`\ndoctor: ${fails} fail, ${warns} warn, ${results.length - fails - warns} ok`);
  return fails === 0;
}
