// Scratch workspaces for tests that run the worker as a subprocess.
//
// The worker's scripts run from a copy of the agent inside the scratch root (the layout the
// tests were written for: root/scripts/turno.mjs, root/src/turno/...), so AGENT_DIR is the
// scratch root and nothing the test does reaches the real repo. Dependencies resolve through a
// node_modules link to the agent's own; the engine's lock.sh is copied in, because the locks
// run `<workspace>/scripts/lock.sh`.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';

export const AGENT = resolve(import.meta.dirname, '../..');
export const ENGINE = resolve(AGENT, '../engine');
export const REVIEW_CHANNEL = 'CREVIEWERS1';

/** Fixture config: Drive kind on the `drive:` remote (the PATH rclone shim), logical stage names. */
export function fixtureConfig(overrides = {}) {
  return {
    language: 'it', timezone: 'Europe/Rome', service_account: { email: 'agent@example.com' },
    source: { kind: 'drive', drive: { remote: 'drive' }, stages: { todo: '01-da-implementare', doing: '02-in-corso', done: '03-fatto' } },
    notify: { review: { kind: 'stdout' }, alerts: { kind: 'stdout' } },
    ...overrides,
  };
}

/** Copies the engine's lock script into the workspace and writes the agent config there. Returns the env. */
export function workspace(root, config = fixtureConfig()) {
  mkdirSync(join(root, 'scripts'), { recursive: true });
  cpSync(join(ENGINE, 'scripts', 'lock.sh'), join(root, 'scripts', 'lock.sh'));
  const file = join(root, 'agent-config.yaml');
  writeFileSync(file, stringify(config));
  return { AGENT_WORKSPACE: root, AGENT_CONFIG: file };
}

/** The agent's src/ and the named scripts copied into root, with node_modules linked. */
export function stageAgent(root, scripts = ['turno.mjs']) {
  cpSync(join(AGENT, 'src'), join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'scripts'), { recursive: true });
  for (const s of scripts) cpSync(join(AGENT, 'scripts', s), join(root, 'scripts', s));
  if (!existsSync(join(root, 'node_modules'))) symlinkSync(join(AGENT, 'node_modules'), join(root, 'node_modules'), 'dir');
}

/**
 * A mock Slack Web API in its own process (the worker blocks the test process with spawnSync).
 * Records every call to <root>/commands.jsonl as { tool: 'slack', name: <method>, args: <body> }.
 */
export function slackServer(root, t) {
  const portFile = join(root, 'slack.port');
  const child = spawn(process.execPath, [join(AGENT, 'tests', 'fixtures', 'turno-cli', 'slack-api.mjs'), root, portFile], { stdio: 'ignore' });
  t.after(() => child.kill());
  const deadline = Date.now() + 10_000;
  while (!existsSync(portFile)) {
    if (Date.now() > deadline) throw new Error('mock Slack server did not start');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
  }
  return `http://127.0.0.1:${readFileSync(portFile, 'utf8').trim()}`;
}

/**
 * The engine's code copied into root (src/, bin/, scripts/, knowledge/, docs/) for tests that run
 * real engine steps there: the engine's data root is the directory it is installed in, so a copy
 * in the scratch workspace writes its artifacts there and nowhere else.
 */
export function stageEngine(root) {
  for (const dir of ['src', 'bin', 'knowledge', 'docs']) cpSync(join(ENGINE, dir), join(root, dir), { recursive: true });
  // Engine scripts (authoring, recover-client, lock.sh) never replace an agent script staged first.
  cpSync(join(ENGINE, 'scripts'), join(root, 'scripts'), { recursive: true, force: false });
  // package.json and index.mjs too: the staged agent's `@hermes-ghl-agent/engine` import then
  // resolves to this copy by package self-reference, so agent and engine share one data root.
  for (const file of ['package.json', 'index.mjs']) cpSync(join(ENGINE, file), join(root, file));
  cpSync(join(ENGINE, '.node-version'), join(root, '.node-version'));
}
