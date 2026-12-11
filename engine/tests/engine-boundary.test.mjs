// The engine is a library the agent builds on, never the other way round. Every module
// specifier and every repo path the engine's code names must stay inside engine/ and must
// not point at the agent (agent/) or at its worker and intake code (turno/, intake/).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CODE_DIRS = ['src', 'bin', 'scripts'];
const FORBIDDEN = /(^|[/\\])(agent|turno|intake)([/\\]|$)/;

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(mjs|js|sh)$/.test(name)) yield path;
  }
}

/** Specifiers in static imports, re-exports, dynamic imports and new URL(..., import.meta.url). */
export function specifiers(text) {
  const out = [];
  const patterns = [
    /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g,
    /(?:^|[\s;])import\s*['"]([^'"]+)['"]/g,
    /import\(\s*['"]([^'"]+)['"]\s*\)/g,
    /new URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url/g,
  ];
  for (const re of patterns) for (const m of text.matchAll(re)) out.push(m[1]);
  return out;
}

/** The violations in one file: a specifier leaving engine/, or naming agent/turno/intake. */
export function violations(file, text) {
  const found = [];
  for (const spec of specifiers(text)) {
    if (!spec.startsWith('.')) continue;
    const target = resolve(dirname(file), spec);
    const rel = relative(ENGINE, target);
    if (rel.startsWith('..') || isAbsolute(rel)) found.push(`${spec} leaves engine/`);
    else if (FORBIDDEN.test(rel)) found.push(`${spec} reaches ${rel}`);
  }
  // Repo paths spawned or joined as strings, e.g. join(root, 'src/turno/x.mjs').
  for (const m of text.matchAll(/['"`]((?:\.\.\/)*(?:agent|src\/turno|src\/intake|scripts\/turno)\/[^'"`\s]*)['"`]/g)) found.push(`path string ${m[1]}`);
  return found;
}

test('nothing under engine/ imports from agent/, turno/ or intake/', () => {
  const all = [];
  for (const dir of CODE_DIRS) for (const file of files(join(ENGINE, dir))) {
    for (const v of violations(file, readFileSync(file, 'utf8'))) all.push(`${relative(ENGINE, file)}: ${v}`);
  }
  assert.deepEqual(all, [], `the engine must not depend on the agent:\n${all.join('\n')}`);
});

test('the boundary check catches the edges this split removed', () => {
  const run = join(ENGINE, 'src/run/run-lock.mjs');
  assert.deepEqual(violations(run, "import { BARRIERA } from '../turno/locks.mjs';"), ['../turno/locks.mjs reaches src/turno/locks.mjs']);
  assert.deepEqual(violations(run, "const { buildAndReview } = await import('../../../agent/runtime.mjs');"),
    ['../../../agent/runtime.mjs leaves engine/', 'path string ../../../agent/runtime.mjs']);
  assert.deepEqual(violations(run, "spawnSync('node', [join(root, 'src/intake/prepare-intake.mjs')]);"), ['path string src/intake/prepare-intake.mjs']);
  assert.deepEqual(violations(run, "import { lockCliente } from './locks.mjs';"), []);
});
