// Agent config (src/config.mjs) and the example that documents it (config.example.yaml).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { AGENT_DIR, DEFAULTS, loadConfig, parseConfig } from '../src/config.mjs';
import { ENGINE_ROOT } from '@hermes-ghl-agent/engine';

const example = parse(readFileSync(join(AGENT_DIR, 'config.example.yaml'), 'utf8'));

const leaves = (o, prefix = '') => Object.entries(o).flatMap(([k, v]) =>
  v && typeof v === 'object' && !Array.isArray(v) ? leaves(v, `${prefix}${k}.`) : [`${prefix}${k}`]);

test('config.example.yaml documents every key the code knows, and only those', () => {
  assert.deepEqual(leaves(example).sort(), leaves({ ...DEFAULTS, source: { ...DEFAULTS.source, stages: { todo: 1, doing: 1, done: 1 } } }).sort());
});

test('config.example.yaml parses and holds no secret value, only variable names', () => {
  const c = parseConfig(example, { baseDir: AGENT_DIR });
  assert.equal(c.source.kind, 'local');
  for (const key of leaves(example).filter(k => /token|secret|password|key|url/i.test(k) && !k.endsWith('_env'))) assert.fail(`secret-looking key ${key}`);
  // An empty *_env key is allowed (author.key_env: the provider login can live in Hermes instead).
  for (const key of leaves(example).filter(k => k.endsWith('_env'))) {
    const value = key.split('.').reduce((o, k) => o[k], example);
    if (value !== null) assert.match(value, /^[A-Z][A-Z0-9_]*$/, key);
  }
});

test('defaults: the workspace is the engine root, English, UTC, local queue, stdout notifications', () => {
  const c = parseConfig({});
  assert.equal(c.workspace, ENGINE_ROOT);
  assert.deepEqual([c.language, c.timezone, c.source.kind, c.notify.review.kind, c.notify.alerts.kind], ['en', 'UTC', 'local', 'stdout', 'stdout']);
  assert.deepEqual(c.source.stages, { todo: 'inbox', doing: 'in-progress', done: 'done' });
  assert.deepEqual(parseConfig({ source: { kind: 'drive' } }).source.stages, { todo: '01-todo', doing: '02-in-progress', done: '03-done' });
});

test('the spec author model is config: provider, model and reasoning reach the Hermes flags', async () => {
  const { writerArgs } = await import('../src/turno/runtime.mjs');
  const author = parseConfig({ author: { provider: 'anthropic', model: 'claude-opus-5-5', reasoning: 'high', hermes_profile: 'ghl-test' } }).author;
  const args = writerArgs({ queryFile: '/q', cwd: '/w', author });
  assert.deepEqual(args.slice(0, 3), ['-p', 'ghl-test', 'chat']);
  const flag = name => args[args.indexOf(name) + 1];
  assert.deepEqual([flag('--provider'), flag('--model'), flag('--reasoning'), flag('--toolsets')], ['anthropic', 'claude-opus-5-5', 'high', 'file']);
});

test('invalid values fail at load with the key that is wrong', () => {
  for (const [raw, key] of [
    [{ language: 'fr' }, 'language'], [{ timezone: 'Mars/Base' }, 'timezone'], [{ source: { kind: 'ftp' } }, 'source.kind'],
    [{ source: { stages: { todo: 'a', doing: 'a', done: 'b' } } }, 'source.stages'], [{ source: { stages: { todo: 'a/b' } } }, 'source.stages.todo'],
    [{ notify: { review: { kind: 'slack' } } }, 'notify.review.slack.channel'], [{ notify: { alerts: { kind: 'hermes' } } }, 'notify.alerts.hermes.target'],
    [{ author: { reasoning: 'extreme' } }, 'author.reasoning'], [{ author: { key_env: 'sk-live' } }, 'author.key_env'], [{ author: { review_seconds: 0 } }, 'author.review_seconds'],
    [{ service_account: { email: 'nobody' } }, 'service_account.email'], [{ app_origin: 'https://x' }, 'app_origin'],
    [{ host: { display: '99' } }, 'host.display'], [{ queue: { started_at: 'yesterday' } }, 'queue.started_at'],
  ]) assert.throws(() => parseConfig(raw), new RegExp(`agent config: ${key.replaceAll('.', '\\.')} `), key);
});

test('AGENT_WORKSPACE overrides the file and moves the local queue with it', () => {
  const c = loadConfig({ AGENT_CONFIG: join(AGENT_DIR, 'config.example.yaml'), AGENT_WORKSPACE: '/tmp/ws' });
  assert.equal(c.workspace, '/tmp/ws');
  assert.equal(c.source.local.path, '/tmp/ws/queue');
});
