// The engine's public entry point (index.mjs): what the agent may import. Every name it
// exports resolves, and it re-exports only the engine's own modules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as engine from '../index.mjs';

test('index.mjs: every exported name resolves to a value', () => {
  const names = Object.keys(engine);
  assert.ok(names.length >= 60, `${names.length} exports`);
  for (const name of names) assert.notEqual(engine[name], undefined, name);
});

test('index.mjs: re-exports only from ./src, never from the agent', () => {
  const source = readFileSync(new URL('../index.mjs', import.meta.url), 'utf8');
  const from = [...source.matchAll(/from\s+'([^']+)'/g)].map(m => m[1]);
  assert.ok(from.length > 0);
  for (const path of from) assert.match(path, /^\.\/src\//, path);
});

test('package.json: the package root is index.mjs', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.main, './index.mjs');
  assert.equal(pkg.exports['.'], './index.mjs');
});
