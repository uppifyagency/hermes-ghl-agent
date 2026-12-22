import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { applyCurrent, initializeManifest, loadManifest, recordPhase, writeArtifactJson } from '../src/run/manifest.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { reserveCliEnv } from '../src/run/askai-reserve.mjs';

const project = fileURLToPath(new URL('../', import.meta.url));

function sandbox(t) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-preview-preservation-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['src', 'knowledge']) cpSync(join(project, folder), join(root, folder), { recursive: true });
  for (const folder of ['specs', 'tests/fixtures', 'artifacts/fixture']) mkdirSync(join(root, folder), { recursive: true });
  const inv = JSON.parse(readFileSync(join(project, 'tests/fixtures/inventory.json')));
  writeFileSync(join(root, 'tests/fixtures/inventory.json'), JSON.stringify(inv));
  writeFileSync(join(root, 'src/ghl/discover.mjs'), [
    "import { readFileSync } from 'node:fs';",
    "export async function inventory() { return JSON.parse(readFileSync(new URL('../../tests/fixtures/inventory.json', import.meta.url))); }",
  ].join('\n'));
  writeFileSync(join(root, 'deny-network.mjs'), "globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN_IN_PREVIEW_TEST'); };");
  const dir = join(root, 'artifacts/fixture');
  mkdirSync(join(dir, 'discovery'));
  writeFileSync(join(dir, 'discovery/inventory.json'), JSON.stringify(inv));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ [inv.location.id]: { client: 'Fixture', allowWrite: false } }));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GHL_')));
  Object.assign(env, { GHL_CLIENT: 'fixture', GHL_LOCATION_ID: inv.location.id, GHL_FROM_NAME: 'Fixture', GHL_FROM_EMAIL: 'fixture@example.invalid' });
  const spec = { client: 'Fixture', run: 'B',
    setup: { tags: ['Tag futuro'] },
    workflows: [{ name: 'Nuovo draft', trigger: { kind: 'manual' }, steps: [{ type: 'add_notes', name: 'Nota', body: 'Test della preview' }] }] };
  const node = (...args) => spawnSync(process.execPath, ['--import', './deny-network.mjs', ...args], { cwd: root, env, encoding: 'utf8' });
  return { root, dir, inv, spec, node };
}

test('preview CLI conserva byte per byte gli artifact canonici di una apply precedente', t => {
  const { root, dir, inv, spec, node } = sandbox(t);
  const oldArtifacts = {
    'run-manifest.run-B.json': JSON.stringify({ schemaVersion: 2, manifestId: 'previous-delivery', expectedWorkflowNames:['[B] Nuovo draft'], phases: {} }),
    'plan.run-B.json': JSON.stringify({ previous: 'plan' }),
    'applied.run-B.json': JSON.stringify([{ name: '[B] Precedente', id: 'old-id', ok: true }]),
    'setup.run-B.json': JSON.stringify({ previous: 'setup' }),
    'delivery.run-B.md': '# Consegna precedente verificata\n',
    'identity.run-B.json': JSON.stringify({ previous: 'identity' }),
    'review.run-B.json': JSON.stringify({ previous: 'review' }),
    'verify.run-B.json': JSON.stringify({ previous: 'verify' }),
  };
  for (const [name, bytes] of Object.entries(oldArtifacts)) writeFileSync(join(dir, name), bytes);
  writeFileSync(join(root, 'specs/preview.json'), JSON.stringify(spec));
  const child = node('src/run/run.mjs', '--spec', 'specs/preview.json');
  assert.equal(child.status, 0, child.stdout + child.stderr);
  for (const [name, bytes] of Object.entries(oldArtifacts)) assert.equal(readFileSync(join(dir, name), 'utf8'), bytes, name);
  const preview = JSON.parse(readFileSync(join(dir, 'preview-plan.run-B.json')));
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.client, 'fixture');
  assert.equal(preview.locationId, inv.location.id);
  assert.equal(preview.plan[0].name, '[B] Nuovo draft');
  assert.deepEqual(preview.plannedResources.map(row => ({ kind: row.kind, name: row.name })), [{ kind: 'tag', name: 'Tag futuro' },
    ...['Source', 'Medium', 'Campaign', 'Term', 'Content'].map(n => ({ kind: 'custom_field', name: 'UTM ' + n }))]);
  assert.match(readFileSync(join(dir, 'preview.run-B.md'), 'utf8'), /Workflow pianificati: 1/);
  const implemented = node('src/run/implement.mjs', '--spec', 'specs/preview.json');
  assert.equal(implemented.status, 0, implemented.stdout + implemented.stderr);
  for (const [name, bytes] of Object.entries(oldArtifacts)) assert.equal(readFileSync(join(dir, name), 'utf8'), bytes, name + ' dopo implement dry-run');
  assert.match(implemented.stdout, /consegne precedenti conservate/);
});

test('plan di prova dopo un apply riuscito: manifest, piano e ricevuta restano byte per byte', t => {
  const { root, dir, spec, node } = sandbox(t);
  writeFileSync(join(root, 'specs/provato.json'), JSON.stringify(spec));
  const init = initializeManifest({ root, artifactsDir: dir, client: 'fixture', location: 'LOCATION_FIXTURE',
    run: 'B', specPath: join(root, 'specs/provato.json'), spec, workflowNames: ['[B] Nuovo draft'] });
  const record = (phase, file, value) => {
    writeArtifactJson(join(dir, file), value);
    recordPhase({ root, manifestFilePath: init.file, phase, artifactFile: join(dir, file), status: 'passed' });
  };
  record('plan', 'plan.run-B.json', { plan: [{ name: '[B] Nuovo draft' }] });
  record('apply', 'applied.run-B.json', [{ name: '[B] Nuovo draft', id: 'wf-1', ok: true }]);
  assert.equal(applyCurrent(loadManifest(init.file)), true);
  const before = Object.fromEntries(['run-manifest.run-B.json', 'plan.run-B.json', 'applied.run-B.json']
    .map(name => [name, readFileSync(join(dir, name), 'utf8')]));

  const plan = node('src/run/run.mjs', '--spec', 'specs/provato.json');
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  for (const [name, bytes] of Object.entries(before)) assert.equal(readFileSync(join(dir, name), 'utf8'), bytes, name);
  const manifest = loadManifest(init.file);
  assert.equal(manifest.phases.apply.status, 'passed');
  assert.equal(applyCurrent(manifest), true);
  assert.equal(JSON.parse(readFileSync(join(dir, 'preview-plan.run-B.json'))).plan[0].name, '[B] Nuovo draft');
  assert.equal(existsSync(join(dir, 'recipient-resolution.run-B.json')), false);
});

test('bootstrap della riserva riceve configurazione e ownership senza binding della run API', () => {
  const source = { GHL_CLIENT: 'fixture', GHL_LOCATION_ID: 'L', GHL_CRON_OWNER: 'owner',
    GHL_RUN_LOCK_OWNER: 'owner', GHL_RUN_LOCK_MARKER_PID: '123', GHL_FROM_NAME: 'Fixture',
    GHL_MANIFEST_ID: 'api-manifest', GHL_SPEC_SHA256: 'api-spec', GHL_EMAIL: 'agent@example.invalid',
    GHL_PASSWORD: 'secret', GHL_OTP_EMAIL: 'otp@example.invalid', GHL_OTP_APP_PASSWORD: 'app-secret',
    RUN: 'B', PATH: '/bin' };
  assert.deepEqual(reserveCliEnv(source), { GHL_CLIENT: 'fixture', GHL_LOCATION_ID: 'L',
    GHL_CRON_OWNER: 'owner', GHL_RUN_LOCK_OWNER: 'owner', GHL_RUN_LOCK_MARKER_PID: '123',
    GHL_FROM_NAME: 'Fixture', PATH: '/bin' });
  assert.equal(source.RUN, 'B');
  assert.equal(source.GHL_MANIFEST_ID, 'api-manifest');
});
