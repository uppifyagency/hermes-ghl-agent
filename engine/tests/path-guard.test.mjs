import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertClientSlug, assertExistingPathInside, resolveRepoPath } from '../src/paths.mjs';

const root = mkdtempSync(join(tmpdir(), 'path-guard-'));
mkdirSync(join(root, 'specs'), { recursive: true });
writeFileSync(join(root, 'specs', 'ok.json'), '{}');
const outside = mkdtempSync(join(tmpdir(), 'path-outside-'));
writeFileSync(join(outside, 'secret.json'), '{}');
mkdirSync(join(outside, 'nested'), { recursive: true });
symlinkSync(join(outside, 'secret.json'), join(root, 'specs', 'link.json'));
symlinkSync(join(outside, 'nested'), join(root, 'linkdir'), 'dir');

for (const slug of ['../escape', 'a/b', 'a b', '', '.']) {
  test(`client slug rifiuta ${JSON.stringify(slug)}`, () => assert.throws(() => assertClientSlug(slug), /slug non valido/));
}

test('client slug valido e spec repo-local risolvono', () => {
  assert.equal(assertClientSlug('bluebird-movers_2'), 'bluebird-movers_2');
  assert.equal(resolveRepoPath(root, 'specs/ok.json', '--spec'), join(root, 'specs', 'ok.json'));
});

test('spec assoluto o traversal fuori root sono bloccati', () => {
  assert.throws(() => resolveRepoPath(root, '../outside.json', '--spec'), /esce dalla radice|non esiste/);
  assert.throws(() => resolveRepoPath(root, join(outside, 'secret.json'), '--spec'), /percorso relativo/);
  assert.throws(() => assertExistingPathInside(root, join(outside, 'secret.json'), 'session'), /esce dalla radice/);
});

test('symlink verso fuori root è bloccato', () => {
  assert.throws(() => resolveRepoPath(root, 'specs/link.json', '--spec'), /symlink/);
  assert.throws(() => resolveRepoPath(root, 'linkdir/new-session.json', '--session', { mustExist: false }), /symlink/);
  assert.throws(() => assertExistingPathInside(root, 'linkdir/new-artifact.json', '--artifact'), /symlink/);
});
