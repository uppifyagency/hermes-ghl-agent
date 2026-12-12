// `init --non-interactive` against a scratch HOME, without the parts that need root or network
// (apt, Node download, Hermes, Chromium, systemd): config, secrets, identity, queue, Hermes
// profile, state. Then a second run must change nothing, and doctor must see what init did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REPO, UNITS, hermesPin, manualServices, paths, secretNames, unitFiles, withNames } from '../lib/setup.mjs';
import { parseConfig } from '../../agent/src/config.mjs';

const MAIN = join(REPO, 'install', 'lib', 'main.mjs');
const { parse } = createRequire(join(REPO, 'agent', 'package.json'))('yaml');
const ANSWERS = `language: it
timezone: Europe/Rome
service_account:
  email: agent@northwind-tours.example
author:
  provider: openrouter
  model: example/model-1
  key_env: OPENROUTER_API_KEY
source:
  kind: local
  local:
    path: ~/ghl-queue
notify:
  review:
    kind: slack
    slack:
      channel: C0000000001
  alerts:
    kind: stdout
`;

function scratch(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hga-init-')));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const answers = join(home, 'answers.yaml');
  writeFileSync(answers, ANSWERS);
  const env = { PATH: process.env.PATH, HOME: home, USER: 'operator', LANG: 'C' };
  const main = (...args) => spawnSync(process.execPath, [MAIN, ...args], { env, encoding: 'utf8' });
  return { home, answers, env, main, p: paths(env) };
}

const OFFLINE = ['--skip-hermes', '--skip-browser', '--no-systemd'];
const snapshot = (files) => Object.fromEntries(files.map((f) => [f, existsSync(f) ? readFileSync(f, 'utf8') : null]));

test('init --non-interactive writes config, secrets names, identity, queue and profile outside the repo', (t) => {
  const { home, answers, main, p } = scratch(t);
  const r = main('init', '--non-interactive', '--config', answers, ...OFFLINE);
  assert.equal(r.status, 0, r.stdout + r.stderr);

  assert.ok(p.configFile.startsWith(home) && !p.configFile.startsWith(REPO));
  const c = parseConfig(parse(readFileSync(p.configFile, 'utf8')), { baseDir: p.configDir });
  assert.equal(c.service_account.email, 'agent@northwind-tours.example');
  for (const stage of ['inbox', 'in-progress', 'done']) assert.ok(existsSync(join(home, 'ghl-queue', stage)), stage);

  // Secrets: the names the config needs, no values; mode 600.
  assert.equal(readFileSync(p.secretsFile, 'utf8').split('\n').filter((l) => /^[A-Z]/.test(l)).sort().join(','), 'OPENROUTER_API_KEY=,SLACK_BOT_TOKEN=');
  assert.equal(statSync(p.secretsFile).mode & 0o777, 0o600);
  assert.match(readFileSync(p.identityFile, 'utf8'), /^GHL_EMAIL=agent@northwind-tours\.example$/m);
  assert.match(readFileSync(p.identityFile, 'utf8'), /^GHL_PASSWORD=$/m);
  assert.equal(statSync(p.identityFile).mode & 0o777, 0o600);

  // Hermes profile rendered from this config; no Hermes cron job (the timer owns the tick).
  const profile = join(home, '.hermes', 'profiles', 'ghl');
  assert.match(readFileSync(join(profile, 'config.yaml'), 'utf8'), /^ {2}provider: openrouter$/m);
  assert.match(readFileSync(join(profile, 'scripts', 'ghl-agent-tick.sh'), 'utf8'), new RegExp(`AGENT_CONFIG="${p.configFile}"`));
  assert.equal(existsSync(join(profile, 'cron', 'jobs.json')), false);

  assert.deepEqual(JSON.parse(readFileSync(p.stateFile, 'utf8')), { hermes: 'skipped', browser: 'skipped', systemd: false });
  assert.match(r.stdout, /Next steps/);
  assert.match(r.stdout, /login --location-id <id>/);
  assert.match(main('login', '--location-id', 'invalid').stderr, /Location ID/);
  // A manual authorization must reach the shared session check without an inbox
  // receipt. Isolate the workspace so this can never use a real session.
  const auth = spawnSync(process.execPath, [MAIN, 'authorize', '--slug', 'northwind', '--location-id', 'A'.repeat(20)],
    { env: { HOME: home, PATH: process.env.PATH, AGENT_WORKSPACE: home }, encoding: 'utf8' });
  assert.equal(auth.status, 1);
  assert.match(auth.stderr, /sessione assente/);
  assert.ok(!existsSync(join(home, 'locations.allow.json')));
  assert.match(r.stdout, /add agent@northwind-tours\.example to every client location/);
  assert.match(r.stdout, /authorize --slug <slug> --location-id <id>/);
  assert.match(r.stdout, /gateway run/, 'without systemd it prints the manual alternative');
});

test('init is idempotent: a second run changes no file and keeps values the operator filled', (t) => {
  const { answers, main, p, home } = scratch(t);
  assert.equal(main('init', '--non-interactive', '--config', answers, ...OFFLINE).status, 0);
  writeFileSync(p.secretsFile, readFileSync(p.secretsFile, 'utf8').replace('SLACK_BOT_TOKEN=', 'SLACK_BOT_TOKEN=fixture-value'));
  const files = [p.configFile, p.secretsFile, p.identityFile, p.stateFile, join(home, '.hermes', 'profiles', 'ghl', 'config.yaml')];
  const before = snapshot(files);
  const again = main('init', '--non-interactive', ...OFFLINE);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.deepEqual(snapshot(files), before);
  assert.match(again.stdout, /ok: unchanged/);
  assert.doesNotMatch(again.stdout + again.stderr, /fixture-value/, 'a secret value is never printed');
});

test('init refuses a bad config with the key that is wrong, and needs --config the first time', (t) => {
  const { home, main } = scratch(t);
  const first = main('init', '--non-interactive', ...OFFLINE);
  assert.notEqual(first.status, 0);
  assert.match(first.stderr, /--non-interactive needs --config/);
  const bad = join(home, 'bad.yaml');
  writeFileSync(bad, 'service_account:\n  email: agent@acme-dental.example\nnotify:\n  review:\n    kind: slack\n');
  const r = main('init', '--non-interactive', '--config', bad, ...OFFLINE);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /notify\.review\.slack\.channel/);
  const none = join(home, 'none.yaml');
  writeFileSync(none, 'language: en\n');
  assert.match(main('init', '--non-interactive', '--config', none, ...OFFLINE).stderr, /service_account\.email is required/);
});

test('doctor reports what init did and what is still open, without printing secret values', { skip: process.platform !== 'linux' && 'doctor reads dpkg and /proc' }, (t) => {
  const { answers, main } = scratch(t);
  assert.equal(main('init', '--non-interactive', '--config', answers, ...OFFLINE).status, 0);
  const r = main('doctor');
  const line = (name) => r.stdout.split('\n').find((l) => l.includes(`] ${name}`)) ?? '';
  assert.match(line('config'), /^\[ ok \]/);
  assert.match(line('queue'), /^\[ ok \]/);
  assert.match(line('Hermes profile'), /^\[ ok \]/);
  assert.match(line('Hermes'), /^\[WARN\] Hermes: skipped/);
  assert.match(line('secrets'), /^\[FAIL\] secrets: empty in .*OPENROUTER_API_KEY, SLACK_BOT_TOKEN/);
  assert.match(line('services'), /^\[WARN\]/);
  assert.equal(r.status, 1, 'empty secrets are a FAIL');
});

test('the Hermes pin comes from agent/hermes/UPSTREAM.md and the install script is fetched at that commit', () => {
  const pin = hermesPin();
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.equal(pin.installScript, `https://raw.githubusercontent.com/NousResearch/hermes-agent/${pin.commit}/scripts/install.sh`);
  assert.match(readFileSync(MAIN, 'utf8'), /'--commit', pin\.commit/);
});

test('units: the tick runs the rendered script, survives its detached worker, loads the secrets file', () => {
  const p = paths({ HOME: '/home/op' });
  const c = parseConfig({ service_account: { email: 'agent@acme-dental.example' } });
  const units = unitFiles({ p, c });
  assert.deepEqual(Object.keys(units).sort(), Object.values(UNITS).sort());
  assert.match(units[UNITS.tick], /^KillMode=process$/m);
  assert.match(units[UNITS.tick], new RegExp(`^ExecStart=/bin/sh ${c.author.hermes_home}/scripts/ghl-agent-tick\\.sh$`, 'm'));
  assert.match(units[UNITS.gateway], /^ExecStart=\/home\/op\/\.local\/bin\/hermes -p ghl gateway run --replace$/m);
  for (const u of [units[UNITS.tick], units[UNITS.gateway]]) assert.match(u, /^EnvironmentFile=-\/home\/op\/\.config\/hermes-ghl-agent\/secrets\.env$/m);
  assert.match(units[UNITS.timer], /^OnCalendar=\*:0\/5$/m);
  assert.equal(manualServices({ p, c }).length, 3);
});

test('secret names follow the config, and adding names never touches existing values', () => {
  const c = parseConfig({ notify: { review: { kind: 'webhook' }, alerts: { kind: 'slack', slack: { channel: 'C1' } } } });
  assert.deepEqual(secretNames(c).sort(), ['AGENT_REVIEW_WEBHOOK_URL', 'SLACK_BOT_TOKEN']);
  const text = withNames('# h\nSLACK_BOT_TOKEN=fixture-one\n', ['SLACK_BOT_TOKEN', 'AGENT_REVIEW_WEBHOOK_URL'], '# h');
  assert.equal(text, '# h\nSLACK_BOT_TOKEN=fixture-one\nAGENT_REVIEW_WEBHOOK_URL=\n');
  assert.equal(withNames(text, ['SLACK_BOT_TOKEN'], '# h'), text);
});
