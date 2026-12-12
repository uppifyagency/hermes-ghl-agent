// install/system-deps.txt is the one list of system packages: the Dockerfile, init and doctor
// read it, the docs point at it. These tests fail when code starts a program that no listed
// package provides, or when a consumer stops reading the list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { REPO, nodeVersion, systemDeps } from '../lib/setup.mjs';

const CODE_DIRS = ['agent/src', 'agent/scripts', 'engine/src', 'engine/scripts', 'engine/bin'];
// Programs the code starts that are not system packages: configured paths, never a literal.
const CALL = /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|command)\(\s*'([A-Za-z0-9_.-]+)'/g;

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (name === 'node_modules') return [];
    return statSync(path).isDirectory() ? files(path) : /\.(mjs|js)$/.test(name) ? [path] : [];
  });
}

/** Every literal program name passed to spawn/exec (and the intake's `command(...)` helper). */
export function spawnedPrograms(repo = REPO) {
  const found = new Map();
  for (const file of CODE_DIRS.flatMap((d) => files(join(repo, d)))) {
    for (const m of readFileSync(file, 'utf8').matchAll(CALL)) {
      if (!found.has(m[1])) found.set(m[1], relative(repo, file));
    }
  }
  return found;
}

test('every program the code starts comes from a package in install/system-deps.txt', () => {
  const provided = new Set(systemDeps().flatMap((d) => d.commands));
  const programs = spawnedPrograms();
  // The scan must see the converters: if it found none, the pattern broke, not the code.
  for (const known of ['pdftotext', 'catdoc', 'pandoc', 'flock', 'prlimit']) assert.ok(programs.has(known), `scan lost ${known}`);
  const missing = [...programs].filter(([name]) => !provided.has(name)).map(([name, file]) => `${name} (${file})`);
  assert.deepEqual(missing, [], 'add a line to install/system-deps.txt for each');
});

test('the list is well formed: one package per line, known commands, no duplicates', () => {
  const deps = systemDeps();
  assert.ok(deps.length >= 10);
  assert.equal(new Set(deps.map((d) => d.pkg)).size, deps.length);
  for (const d of deps) {
    assert.match(d.pkg, /^[a-z0-9][a-z0-9+.-]+$/, d.pkg);
    for (const c of d.commands) assert.match(c, /^[a-z0-9_.-]+$/, `${d.pkg}: ${c}`);
    assert.ok(d.why, `${d.pkg}: say what uses it`);
  }
});

test('the Dockerfile installs the list and runs the Node of engine/.node-version', () => {
  const dockerfile = readFileSync(join(REPO, 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /COPY install\/system-deps\.txt /);
  assert.match(dockerfile, /awk '!\/\^#\/ && NF \{print \$1\}' \/tmp\/system-deps\.txt/);
  assert.equal(dockerfile.match(/^ARG NODE_VERSION=(.+)$/m)?.[1], nodeVersion());
  assert.match(dockerfile, /^FROM node:\$\{NODE_VERSION\}-/m);
});

test('the installer and the docs read the same list', () => {
  const sh = readFileSync(join(REPO, 'install', 'hermes-ghl-agent'), 'utf8');
  assert.match(sh, /awk '!\/\^#\/ && NF \{print \$1\}' "\$REPO\/install\/system-deps\.txt"/);
  for (const doc of ['docs/install.md', 'docs/it/install.md']) {
    const text = readFileSync(join(REPO, doc), 'utf8');
    assert.match(text, /install\/system-deps\.txt/, doc);
  }
});

test('private queues and client inputs are excluded from Git and Docker', async () => {
  const { execFileSync } = await import('node:child_process');
  const patterns = readFileSync(join(REPO, '.dockerignore'), 'utf8').split('\n');
  for (const path of ['/queue/', '/engine/queue/', '/engine/client-docs/', '/engine/specs/', '/engine/locations.allow.json']) {
    const file = path.slice(1) + (path.endsWith('/') ? 'inbox/example.md' : '');
    assert.equal(execFileSync('git', ['check-ignore', '--no-index', file], { cwd: REPO, encoding: 'utf8' }).trim(), file);
    assert.ok(patterns.includes(path), path);
  }
});
