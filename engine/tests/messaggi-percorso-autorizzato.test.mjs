import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadAllowlist } from '../src/ghl/guard.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));

test('client.mjs senza GHL_LOCATION_ID indica bin/ghl.mjs --client, non --env-file', () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_')));
  const url = pathToFileURL(join(project, 'src/ghl/client.mjs')).href;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`],
    { cwd: tmpdir(), env, encoding: 'utf8' });
  assert.notEqual(r.status, 0);
  const message = r.stderr.match(/Error: (GHL_LOCATION_ID[^\n]*)/)?.[1];
  assert.ok(message, r.stderr);
  assert.doesNotMatch(message, /--env-file/);
  assert.match(message, /node bin\/ghl\.mjs .*--client <slug>/);
});

test('missing allowlist: the message names the example file and a human ratification, not the agent queue', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ghl-allowlist-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const error = (() => { try { loadAllowlist(root); } catch (e) { return e; } })();
  assert.ok(error instanceof Error, 'loadAllowlist senza file deve fermarsi');
  assert.match(error.message, /No write is allowed/);
  assert.match(error.message, /locations\.allow\.example\.json/);
  assert.match(error.message, /ratify each location by hand/);
  assert.doesNotMatch(error.message, /turno|Drive|resolve-client/, 'the engine does not know the agent queue');
});

const sorgenti = (dir) => readdirSync(join(project, dir)).flatMap((name) => {
  const rel = join(dir, name);
  if (statSync(join(project, rel)).isDirectory()) return sorgenti(rel);
  return /\.(mjs|js|sh)$/.test(name) ? [rel] : [];
});

test('nessuna riga di codice in src, scripts e bin suggerisce --env-file', () => {
  const righe = ['src', 'scripts', 'bin'].flatMap(sorgenti).flatMap((file) => readFileSync(join(project, file), 'utf8')
    .split('\n').map((line, i) => ({ where: `${file}:${i + 1}`, line })))
    .filter(({ line }) => line.includes('--env-file') && !/^\s*(\/\/|\*|\/\*|#)/.test(line));
  assert.deepEqual(righe.map(({ where }) => where), []);
});
