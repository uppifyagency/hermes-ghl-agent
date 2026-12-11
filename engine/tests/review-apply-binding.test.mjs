// review.mjs rilegge il server contro il piano registrato: una ricevuta di apply scritta da un
// altro piano non autorizza il confronto, anche se il suo stato e' passed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeManifest, loadManifest, recordPhase, writeArtifactJson } from '../src/run/manifest.mjs';

const PROJECT = resolve(import.meta.dirname, '..');
const NEGATO = 'fase apply scritta da un piano diverso da quello corrente: review non autorizzata';

function applicata(t) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-review-binding-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['src', 'knowledge']) cpSync(join(PROJECT, folder), join(root, folder), { recursive: true });
  const dir = join(root, 'artifacts/fixture');
  mkdirSync(dir, { recursive: true });
  mkdirSync(join(root, 'specs'));
  writeFileSync(join(root, 'deny-network.mjs'), "globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN_IN_REVIEW_TEST'); };");
  writeFileSync(join(root, '.ghl-session.json'), '{}');
  const spec = { client: 'Fixture', run: 'B',
    workflows: [{ name: 'Nota', trigger: { kind: 'manual' }, steps: [{ type: 'add_notes', name: 'Nota', body: 'Promemoria' }] }] };
  const specPath = join(root, 'specs/fixture.json');
  writeFileSync(specPath, JSON.stringify(spec));
  const init = initializeManifest({ root, artifactsDir: dir, client: 'fixture', location: 'LOCATION_FIXTURE', run: 'B',
    specPath, spec, workflowNames: ['[B] Nota'] });
  writeArtifactJson(init.file, { ...init.manifest, companyId: 'COMPANY_FIXTURE' });
  const record = (phase, file, value, extra) => {
    writeArtifactJson(join(dir, file), value);
    recordPhase({ root, manifestFilePath: init.file, phase, artifactFile: join(dir, file), status: 'passed', extra });
  };
  const sigillo = { manifestId: init.manifest.manifestId, companyId: 'COMPANY_FIXTURE', actorId: 'actor' };
  record('identity', 'identity.run-B.json', { status: 'PASS', client: 'fixture', locationId: 'LOCATION_FIXTURE', ...sigillo }, sigillo);
  record('plan', 'plan.run-B.json', { plan: [{ name: '[B] Nota' }] });
  record('apply', 'applied.run-B.json', [{ name: '[B] Nota', id: 'wf-1', ok: true }]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_')));
  Object.assign(env, { GHL_CLIENT: 'fixture', GHL_LOCATION_ID: 'LOCATION_FIXTURE', GHL_COMPANY_ID: 'COMPANY_FIXTURE' });
  const review = () => spawnSync(process.execPath, ['--import', './deny-network.mjs', 'src/run/review.mjs', '--spec', 'specs/fixture.json'],
    { cwd: root, env, encoding: 'utf8' });
  return { record, review, manifest: () => loadManifest(init.file) };
}

test('review con la ricevuta legata al piano corrente supera il cancello del manifest', t => {
  const f = applicata(t);
  const result = f.review();
  assert.doesNotMatch(result.stderr, /review bloccata: manifest/, result.stdout + result.stderr);
});

test('review dopo un piano cambiato: non autorizzata, exit 1', t => {
  const f = applicata(t);
  f.record('plan', 'plan.run-B.json', { plan: [{ name: '[B] Nota', cambiato: true }] });
  assert.equal(f.manifest().phases.apply.status, 'passed');
  const result = f.review();
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /review bloccata: manifest\/provenienza non verificabili/);
  assert.deepEqual(result.stderr.split('\n').filter(line => line.startsWith('  - ')), [`  - ${NEGATO}`]);
});
