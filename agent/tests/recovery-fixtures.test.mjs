import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as recovery from '../../engine/src/run/recovery.mjs';
import { recordedAccessBlock } from '../../engine/src/run/access-block.mjs';
import { recoveryFingerprint } from '../src/turno/lifecycle.mjs';

const FIXTURES = join(import.meta.dirname, '..', '..', 'engine', 'tests', 'fixtures', 'recovery');
const read = name => JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));

test('Solare AI1: i tre workflow mancanti restano apply_selected con le stesse chiavi di budget, gli altri 40 vanno a review e consegna', () => {
  const f = read('sunrise-energy.AI1.json');
  const plan = recovery.planRecovery({ spec: f.spec, manifest: f.manifest, applied: f.applied, live: f.live,
    liveSnapshots: f.liveSnapshots, budget: f.budget, policyVersion: f.recorded.policyVersion,
    dependencyIds: f.dependencyIds, desiredHashes: f.desiredHashes, now: Date.parse('2026-10-04T12:00:00Z') });
  const recordedApply = f.recorded.decisions.filter(row => row.action === 'apply_selected');
  assert.equal(recordedApply.length, 3);
  assert.deepEqual(plan.selected, recordedApply.map(row => row.name));
  for (const row of recordedApply) {
    const decision = plan.decisions.find(d => d.name === row.name);
    assert.equal(decision.key, row.key, `${row.name}: la chiave del budget non deve cambiare`);
    assert.equal(decision.due, true);
  }
  const rest = plan.decisions.filter(d => !plan.selected.includes(d.name));
  assert.equal(rest.length, 40);
  assert.deepEqual([...new Set(rest.map(d => d.action))], ['reuse']);
  assert.deepEqual(plan.blocked, []);
  assert.equal(plan.action, 'apply_selected');
});

test('Solare AI1 dopo i tre apply: tutto riuso e la recovery passa a review e consegna', () => {
  const f = read('sunrise-energy.AI1.json');
  const missing = f.recorded.decisions.filter(row => row.action === 'apply_selected').map(row => row.name);
  const written = missing.map((name, i) => ({ name, id: `written-${i}`, ok: true, nostro: true, impronta: `content-${i}`, version: 1 }));
  const plan = recovery.planRecovery({ spec: f.spec, manifest: f.manifest,
    applied: [...f.applied.filter(row => !missing.includes(row.name)), ...written],
    live: [...f.live, ...written.map(row => ({ name: row.name, id: row.id, status: 'draft' }))],
    liveSnapshots: { ...f.liveSnapshots, ...Object.fromEntries(written.map(row => [row.id, { impronta: row.impronta, version: row.version }])) },
    budget: f.budget, policyVersion: f.recorded.policyVersion, dependencyIds: f.dependencyIds, desiredHashes: f.desiredHashes });
  assert.deepEqual(plan.selected, []);
  assert.deepEqual([...new Set(plan.decisions.map(d => d.action))], ['reuse']);
  assert.equal(plan.action, 'deliver');
});

test('Oak Street Bakery: il redirect UI storico non ferma la recovery API', t => {
  const root = mkdtempSync(join(tmpdir(), 'oak-street-bakery-access-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifacts = join(root, 'artifacts', 'oak-street-bakery'), file = join(artifacts, 'recovery-access.json');
  mkdirSync(artifacts, { recursive: true });
  const binding = { client: 'oak-street-bakery', locationId: 'LOC00000000000000006' };
  const turno = { slug: binding.client, run: 'B7', intake: { locationId: binding.locationId }, drive: { originale: 'doc.docx' } };
  const fingerprint = () => recoveryFingerprint({ root, turno, remoteFiles: [] });
  const free = fingerprint();
  copyFileSync(join(FIXTURES, 'oak-street-bakery.recovery-access.json'), file);
  assert.equal(recordedAccessBlock(artifacts, binding), false);
  assert.equal(recordedAccessBlock(artifacts, {...binding,surface:'ui'}), false, 'schema 2 location metadata is advisory for UI too: only an observed UI failure (schema 1) limits UI');
  assert.equal(recordedAccessBlock(artifacts, { ...binding, client: 'altro-cliente' }), false);
  assert.equal(recordedAccessBlock(artifacts, { ...binding, locationId: 'altra-location' }), false);
  assert.equal(fingerprint(), free, 'il vincolo UI non blocca il turno API');

  const access = read('oak-street-bakery.recovery-access.json');
  const spec = { run: 'B7', workflows: [{ name: 'Lead' }] };
  const manifest = { manifestId: 'manifest-dance', client: 'oak-street-bakery', run: 'B7', expectedWorkflowNames: ['[B7] Lead'] };
  const inputs = { spec, manifest, applied: [{ name: '[B7] Lead', id: access.workflowId, ok: true, nostro: true, impronta: 'content', version: 2 }],
    live: [{ name: '[B7] Lead', id: access.workflowId, status: 'draft' }], liveSnapshots: { [access.workflowId]: { impronta: 'content', version: 2 } } };
  const waiting = recovery.planRecovery({ ...inputs, accessBlocked: recordedAccessBlock(artifacts, binding) });
  assert.deepEqual(waiting.decisions.map(d => [d.action, d.errorCode]), [['reuse', null]]);
  assert.equal(waiting.action, 'deliver');

  rmSync(file);
  assert.equal(recordedAccessBlock(artifacts, binding), false);
  assert.equal(fingerprint(), free);
  assert.equal(recovery.planRecovery({ ...inputs, accessBlocked: recordedAccessBlock(artifacts, binding) }).action, 'deliver');
});

test('Un vero blocco API ferma anche un workflow da riscrivere, cosi implement non parte', () => {
  const access = read('oak-street-bakery.recovery-access.json');
  const spec = { run: 'B7', workflows: [{ name: 'Lead' }, { name: 'Nuovo' }] };
  const manifest = { manifestId: 'manifest-dance', client: 'oak-street-bakery', run: 'B7', expectedWorkflowNames: ['[B7] Lead', '[B7] Nuovo'] };
  const plan = recovery.planRecovery({ spec, manifest,
    applied: [{ name: '[B7] Lead', id: access.workflowId, ok: true, nostro: true, impronta: 'content', version: 2 }],
    live: [{ name: '[B7] Lead', id: access.workflowId, status: 'draft' }],
    liveSnapshots: { [access.workflowId]: { impronta: 'content', version: 2 } }, accessBlocked: true });
  assert.deepEqual(plan.selected, []);
  assert.deepEqual(plan.decisions.map(d => d.action), ['wait_external', 'wait_external']);
  assert.equal(plan.action, 'wait');
});
