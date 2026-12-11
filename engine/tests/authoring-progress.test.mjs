import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';
const inventory = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url)));
process.env.GHL_LOCATION_ID = inventory.location.id;
const { preflightSpec, compile } = await import('../src/compile/compile.mjs');
const spec = { client: 'Fixture', run: 'B', workflows: [{ name: 'Workflow',
  steps: [{ type: 'add_notes', name: 'Nota', body: 'Test' }] }] };

test('spec parziale non passa preflight e non produce piano applicabile', () => {
  const partial = { ...spec, authoring_progress: { complete: false } };
  assert.deepEqual(preflightSpec(partial), ['authoring_progress.complete deve essere true: spec parziale, nessuna implementazione ammessa.']);
  const result = compile(partial, inventory);
  assert.deepEqual(result.plan, []);
  assert.deepEqual(result.globalErrors, ['authoring_progress.complete deve essere true: spec parziale, nessuna implementazione ammessa.']);
});

test('legacy senza progress e spec completato restano compilabili', () => {
  assert.deepEqual(preflightSpec(spec), []);
  assert.deepEqual(preflightSpec({ ...spec, authoring_progress: { complete: true } }), []);
  assert.equal(compile({ ...spec, authoring_progress: { complete: true } }, inventory).plan.length, 1);
});

test('implement --apply rifiuta progress parziale prima di manifest setup e rete', { skip: SOLO_LINUX }, t => {
  const project = fileURLToPath(new URL('../', import.meta.url));
  const root = mkdtempSync(join(tmpdir(), 'ghl-partial-gate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['src', 'knowledge']) cpSync(join(project, folder), join(root, folder), { recursive: true });
  mkdirSync(join(root, 'scripts'));
  cpSync(join(project, 'scripts/lock.sh'), join(root, 'scripts/lock.sh'));
  for (const folder of ['specs', 'client-docs/fixture']) mkdirSync(join(root, folder), { recursive: true });
  const source = '# Fixture, workflow di prova.';
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), source);
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ [inventory.location.id]: { client: 'Fixture', allowWrite: true } }));
  const partial = { ...spec, setup: { tags: ['Nessun tag da creare'] },
    source_doc: 'client-docs/fixture/documento-operativo.md',
    source_sha256: createHash('sha256').update(source).digest('hex'),
    authoring_progress: { complete: false } };
  writeFileSync(join(root, 'specs/partial.json'), JSON.stringify(partial));
  writeFileSync(join(root, 'deny-network.mjs'), "globalThis.fetch = () => { throw new Error('NETWORK_MUST_NOT_RUN'); };");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GHL_')));
  Object.assign(env, { GHL_CLIENT: 'fixture', GHL_LOCATION_ID: inventory.location.id });
  const child = spawnSync(process.execPath, ['--import', './deny-network.mjs', 'src/run/implement.mjs',
    '--spec', 'specs/partial.json', '--apply'], { cwd: root, env, encoding: 'utf8' });
  assert.equal(child.status, 1, child.stdout + child.stderr);
  assert.match(child.stderr, /authoring_progress.complete deve essere true/);
  assert.doesNotMatch(child.stdout + child.stderr, /NETWORK_MUST_NOT_RUN|cattura sessione/);
  assert.equal(existsSync(join(root, 'artifacts/fixture/run-manifest.run-B.json')), false);
  assert.equal(existsSync(join(root, 'artifacts/fixture/setup.run-B.json')), false);
});
