import { planWorkflowLayout } from '../../engine/src/run/workflow-layout.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRecipientResolutionArtifact, inventoryFingerprint, resolutionFingerprint, validateRecipientResolutionArtifact } from '../../engine/src/run/recipient-resolution.mjs';
import { RECIPIENT_RESOLVER_VERSION } from '../../engine/src/compile/recipient-resolver.mjs';
import { sha256File } from '../../engine/src/run/manifest.mjs';

process.env.GHL_LOCATION_ID = 'loc-1';
const { compile } = await import('../../engine/src/compile/compile.mjs');
const { refreshRecoveryPrerequisites, rebindPartialRecoveryApply } = await import('../../engine/src/run/recovery-prerequisites.mjs');
const { planRecovery, recoveryDesiredHash } = await import('../../engine/src/run/recovery.mjs');
const { azionePiano } = await import('../src/turno/attese.mjs');

const PROJECT = resolve(import.meta.dirname, '..');
const read = path => JSON.parse(readFileSync(path, 'utf8'));
function fixture(t, { math = false, older = false, archived = false, laterWorkflow = false, proofStatus = 'partial', stamped = false, legacyLayout = false } = {}) {
  mkdirSync(join(PROJECT, 'artifacts'), { recursive: true });
  const root = mkdtempSync(join(PROJECT, 'artifacts', '_recovery-prerequisites-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = 'fixture', artifactsDir = join(root, 'artifacts', client), run = 'A';
  const put = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value)); };
  const sourcePath = join(root, 'client-docs/fixture/documento-operativo.md');
  put(sourcePath, '# Fixture source');
  const spec = { client: 'Fixture', run, source_doc: 'client-docs/fixture/documento-operativo.md', source_sha256: sha256File(sourcePath),
    workflows: [{ name: 'Lead', trigger: { kind: 'manual' }, steps: [
      { type: 'task', title: 'Follow up', body: 'Call lead', assignTo: 'Claudia Rossi' },
      { type: 'update_contact_field', field: 'Source', value: 'Lead' },
      ...(math ? [{ type: 'math_operation', field: 'Visits', operator: 'add', value: 1 }] : []),
    ] }, ...(laterWorkflow ? [{ name: 'Nurture', trigger: { kind: 'manual' }, steps: [
      { type: 'update_contact_field', field: 'Source', value: 'Nurture' }] }] : [])] };
  const specPath = join(root, 'specs/fixture.json'); put(specPath, spec);
  const inventory = { location: { id: 'loc-1', companyId: 'co-1', name: 'Fixture' },
    _meta: { usersLocationScoped: true, usersCompanyScoped: true, locationId: 'loc-1', observedAt: 'old' },
    users: [{ id: 'u-1', name: 'Claudia Rossi', email: 'claudia@example.test', role: 'admin', locationIds: ['loc-1'] }],
    tags: [], pipelines: [], customFields: [{ id: 'field-1', name: 'Source', model: 'contact', dataType: 'TEXT' },
      ...(math ? [{ id: 'field-visits', name: 'Visits', model: 'contact', dataType: 'NUMERICAL' }] : [])], workflowsPublic: [] };
  const binding = { client, locationId: 'loc-1', companyId: 'co-1', run, manifestId: 'manifest-fixture', specSha256: sha256File(specPath), resolverVersion: RECIPIENT_RESOLVER_VERSION };
  const workflowLayout = legacyLayout ? planWorkflowLayout(spec,{priorManifest:{expectedWorkflowNames:spec.workflows.map(w=>'[A] '+w.name)}}) : null;
  const c = compile(spec, inventory, { client, manifestId: binding.manifestId, workflowLayout });
  assert.equal(c.plan.length, laterWorkflow ? 2 : 1, JSON.stringify(c.errors));
  const resolution = createRecipientResolutionArtifact({ ...binding, inventorySha256: inventoryFingerprint(inventory), policy: {}, entries: c.recipientResolutions });
  const plan = { ...c, ...binding, plan: c.plan.map(w => ({ ...w, name: legacyLayout ? w.name : `[A] ${w.name}` })),
    inventorySha256: resolution.inventorySha256, resolutionSha256: resolutionFingerprint(resolution) };
  // An older receipt was written from a plan compiled earlier: fresh generated IDs, same meaning.
  const earlier = compile(spec, inventory, { client, manifestId: binding.manifestId });
  const applied = [{ id: 'workflow-1', name: '[A] Lead', ok: true, nostro: true, status: 'draft', impronta: 'fixture-fingerprint', version: 3,
    save: { templates: [{ id: 'saved-1', type: 'task' }] },
    ...(stamped ? { desiredHash: recoveryDesiredHash({ ...earlier.plan[0], name: '[A] Lead' }) } : {}) }];
  const paths = { plan: join(artifactsDir, 'plan.run-A.json'), resolution: join(artifactsDir, 'recipient-resolution.run-A.json'),
    apply: join(artifactsDir, 'applied.run-A.json'), manifest: join(artifactsDir, 'run-manifest.run-A.json') };
  for (const [phase, value] of Object.entries({ plan, resolution, apply: applied })) put(paths[phase], value);
  const manifest = { schemaVersion: 2, ...binding, sourceSha256: spec.source_sha256, expectedWorkflowNames: c.plan.map(w => legacyLayout ? w.name : `[A] ${w.name}`),
    phases: { identity: { status: 'passed' }, ...Object.fromEntries(['plan', 'resolution', 'apply'].map(phase => [phase, {
      status: 'passed', evidence: { present: true, sha256: sha256File(paths[phase]), path: `artifacts/fixture/${paths[phase].split('/').at(-1)}` },
    }])) } };
  let archive = null;
  if (older) {
    // Dimora AI1, 03/10: a recovery re-ran identity/setup/plan, then threw before apply.
    // The receipt is still the apply row, bound to the plan it was written from.
    const recordedAt = '2026-10-03T18:38:20.328Z';
    manifest.phases.apply = { ...manifest.phases.apply, status: proofStatus, recordedAt, planSha256: 'e'.repeat(64) };
    if (archived) {
      // What cbe485b restored from: a recovery archive holding the plan that receipt was written from.
      const archiveRoot = 'artifacts/fixture/history/recovery-00000000-0000-4000-8000-000000000001';
      const archivedDir = join(root, archiveRoot, 'artifacts', client);
      archive = { root: archiveRoot, plan: join(archivedDir, 'plan.run-A.json'), manifest: join(archivedDir, 'run-manifest.run-A.json') };
      put(archive.plan, { ...plan, plan: earlier.plan.map(w => ({ ...w, name: legacyLayout ? w.name : `[A] ${w.name}` })) });
      put(join(archivedDir, 'applied.run-A.json'), applied);
      put(archive.manifest, { ...manifest, phases: { ...manifest.phases,
        plan: { status: 'passed', evidence: { present: true, sha256: sha256File(archive.plan), path: 'artifacts/fixture/plan.run-A.json' } },
        apply: { status: proofStatus, evidence: manifest.phases.apply.evidence, recordedAt, planSha256: sha256File(archive.plan) } } });
      manifest.specRevision = { previousManifestId: binding.manifestId, previousSpecSha256: binding.specSha256,
        archiveRoot, kind: 'policy_recovery', policyVersion: 'workflow-recovery-v1' };
    }
  }
  put(paths.manifest, manifest);
  const fresh = structuredClone(inventory); fresh._meta.observedAt = 'new';
  return { root, paths, spec, plan, applied, fresh, binding, archive, put, run: () => refreshRecoveryPrerequisites({ root, artifactsDir, client, locationId: 'loc-1', companyId: 'co-1', specPath, inventory: fresh, policy: {} }) };
}

test('fresh inventory with same recipient and assets refreshes resolution while preserving saved payload/IDs and apply receipt', t => {
  const f = fixture(t), priorApply = readFileSync(f.paths.apply, 'utf8');
  const result = f.run();
  assert.equal(result.refreshed, true);
  const resolution = read(f.paths.resolution), plan = read(f.paths.plan), manifest = read(f.paths.manifest);
  assert.deepEqual(validateRecipientResolutionArtifact(resolution, { ...f.binding, inventorySha256: inventoryFingerprint(f.fresh) }), []);
  assert.deepEqual(plan.plan, JSON.parse(JSON.stringify(f.plan.plan)));
  assert.equal(plan.resolutionSha256, resolutionFingerprint(resolution));
  assert.equal(manifest.phases.apply.status, 'passed');
  assert.equal(manifest.phases.apply.evidence.sha256, sha256File(f.paths.apply));
  assert.equal(manifest.phases.apply.planSha256, sha256File(f.paths.plan), 'the receipt follows the refreshed plan it already covers');
  assert.equal(manifest.phases.apply.rebound, undefined);
  assert.equal(readFileSync(f.paths.apply, 'utf8'), priorApply);
  assert.equal(manifest.phases.plan.readOnlyRecovery, true);
});

for (const [name, change] of [
  ['recipient user', inventory => { inventory.users[0].id = 'u-2'; }],
  ['recipient email', inventory => { inventory.users[0].email = 'changed@example.test'; }],
  ['resolved field asset', inventory => { inventory.customFields[0].id = 'field-2'; }],
  ['recipient membership', inventory => { inventory.users[0].locationIds = ['other-location']; }],
]) test(`${name} change is protected before writing refreshed artifacts`, t => {
  const f = fixture(t), before = Object.fromEntries(Object.entries(f.paths).map(([phase, path]) => [phase, readFileSync(path, 'utf8')]));
  change(f.fresh);
  assert.throws(f.run, /recovery prerequisites protected/);
  for (const [phase, path] of Object.entries(f.paths)) assert.equal(readFileSync(path, 'utf8'), before[phase]);
});

test('math_operation regenerated by the fresh compile is the same payload, so the refresh proceeds', t => {
  const f = fixture(t, { math: true });
  assert.equal(f.run().refreshed, true);
  assert.deepEqual(read(f.paths.plan).plan, JSON.parse(JSON.stringify(f.plan.plan)), 'saved operator IDs are kept');
});

test('a receipt written from an older plan is not rebound by an archive: rows without a payload stay protected', t => {
  const f = fixture(t, { math: true, older: true, archived: true });
  assert.ok(existsSync(join(f.root, f.archive.root, 'artifacts/fixture/applied.run-A.json')), 'the archive cbe485b would have restored from is there');
  const before = Object.fromEntries(Object.entries(f.paths).map(([phase, path]) => [phase, readFileSync(path, 'utf8')]));
  assert.throws(f.run, /recovery prerequisites protected: apply evidence/);
  for (const [phase, path] of Object.entries(f.paths)) assert.equal(readFileSync(path, 'utf8'), before[phase]);
});

// Corte AI1, 04/10: a manual `implement --apply --adopt --only-workflow` re-planned and threw
// inside apply. The receipt rows say which resolved payload each was written from.
test('a receipt written from an older plan is rebound to the current plan when its rows name the current payload', t => {
  const f = fixture(t, { math: true, older: true, stamped: true }), priorApply = readFileSync(f.paths.apply, 'utf8');
  assert.equal(f.run().refreshed, true);
  const manifest = read(f.paths.manifest), apply = manifest.phases.apply;
  assert.equal(apply.status, 'partial');
  assert.equal(apply.planSha256, manifest.phases.plan.evidence.sha256);
  assert.equal(apply.evidence.sha256, sha256File(f.paths.apply));
  assert.equal(apply.recordedAt, '2026-10-03T18:38:20.328Z');
  assert.deepEqual(apply.rebound, { fromPlanSha256: 'e'.repeat(64), missing: [] });
  assert.equal(readFileSync(f.paths.apply, 'utf8'), priorApply);
});

test('a rebound receipt that never covered a workflow of the current plan is only partial', t => {
  const f = fixture(t, { older: true, stamped: true, laterWorkflow: true, proofStatus: 'passed' });
  f.run();
  const apply = read(f.paths.manifest).phases.apply;
  assert.equal(apply.status, 'partial');
  assert.deepEqual(apply.rebound.missing, ['[A] Nurture']);
});

test('a rebound receipt with the same workflows keeps its status', t => {
  const f = fixture(t, { older: true, stamped: true, proofStatus: 'passed' });
  f.run();
  const apply = read(f.paths.manifest).phases.apply;
  assert.equal(apply.status, 'passed');
  assert.deepEqual(apply.rebound.missing, []);
});

function partialRecoveryProof(f) {
  const manifest = read(f.paths.manifest), { name, id, status, impronta, version } = f.applied[0];
  const desiredHashes = Object.fromEntries(f.plan.plan.map(w => [w.name, recoveryDesiredHash(w)]));
  const planned = planRecovery({ spec: f.spec, manifest, applied: f.applied, live: [{ name, id, status }],
    liveSnapshots: { [id]: { impronta, version } }, applicableNames: new Set([name]), desiredHashes });
  return { root: f.root, manifestPath: f.paths.manifest, run: manifest.run, desiredHashes, plan: { ...planned, action: azionePiano(planned) } };
}

test('partial recovery rebinds a stale apply using matching saved payloads and live proof without rewriting the receipts', t => {
  const f = fixture(t, { older: true, stamped: true, laterWorkflow: true });
  const before = [f.paths.plan, f.paths.apply, f.paths.resolution].map(p => readFileSync(p, 'utf8'));
  rebindPartialRecoveryApply(partialRecoveryProof(f));
  const m = read(f.paths.manifest);
  assert.equal(m.phases.apply.status, 'partial');
  assert.equal(m.phases.apply.planSha256, m.phases.plan.evidence.sha256);
  assert.equal(m.phases.apply.rebound.fromPlanSha256, 'e'.repeat(64));
  assert.deepEqual([f.paths.plan, f.paths.apply, f.paths.resolution].map(p => readFileSync(p, 'utf8')), before);
});

test('partial recovery cannot rebind a stale apply without exact live readback, saved payload and fresh compilation', t => {
  for (const [hashMatches, liveMatches, freshMatches, refusal] of [
    [false, true, true, /apply evidence written from an older plan/],
    [true, false, true, /partial recovery live readback not proved/],
    [true, true, false, /partial recovery fresh payload changed/],
  ]) {
    const f = fixture(t, { older: true, stamped: hashMatches, laterWorkflow: true });
    const proof = partialRecoveryProof(f);
    if (!liveMatches) proof.plan.decisions[0].id = 'foreign-id';
    if (!freshMatches) proof.desiredHashes['[A] Lead'] = 'f'.repeat(64);
    const before = readFileSync(f.paths.manifest, 'utf8');
    assert.throws(() => rebindPartialRecoveryApply(proof), refusal);
    assert.equal(readFileSync(f.paths.manifest, 'utf8'), before);
  }
});

const reRegister = (f, rows) => {
  f.put(f.paths.apply, rows);
  const m = read(f.paths.manifest); m.phases.apply.evidence.sha256 = sha256File(f.paths.apply); f.put(f.paths.manifest, m);
};
for (const [name, change] of [
  ['applied file changed after the receipt was recorded', f => f.put(f.paths.apply, [{ ...f.applied[0], desiredHash: 'f'.repeat(64) }])],
  ['a row was written from a different resolved payload', f => reRegister(f, [{ ...f.applied[0], desiredHash: 'f'.repeat(64) }])],
  ['a row names a workflow the current plan dropped', f => reRegister(f, [...f.applied, { ...f.applied[0], name: '[A] Dropped' }])],
  ['two rows claim the same workflow', f => reRegister(f, [f.applied[0], { ...f.applied[0], id: 'workflow-2' }])],
  ['every row failed, even one naming the current payload', f => reRegister(f, [{ ...f.applied[0], ok: false, cleanedUp: true }])],
  ['the receipt is not a list of rows', f => reRegister(f, { rows: f.applied })],
  ['the receipt had failed', f => {
    const m = read(f.paths.manifest); m.phases.apply.status = 'failed'; f.put(f.paths.manifest, m);
  }],
]) test(`receipt bound by its own rows stays protected: ${name}`, t => {
  const f = fixture(t, { math: true, older: true, stamped: true });
  change(f);
  const before = Object.fromEntries(Object.entries(f.paths).map(([phase, path]) => [phase, readFileSync(path, 'utf8')]));
  assert.throws(f.run, /recovery prerequisites protected: apply evidence/);
  for (const [phase, path] of Object.entries(f.paths)) assert.equal(readFileSync(path, 'utf8'), before[phase]);
});

const evidenceDir = resolve(PROJECT, '../recovery-evidence-20261003');
const producerDir = join(evidenceDir, 'producer-source');
test('cached producer artifacts refresh all 32 workflows without replacing applied evidence or IDs', {
  skip: !existsSync(join(producerDir, 'applied.run-B7.json')),
}, t => {
  const root = mkdtempSync(join(PROJECT, 'artifacts', '_recovery-prerequisites-producer-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifest = read(join(evidenceDir, 'oak-street-bakery.manifest-blocked.json'));
  const resolution = read(join(evidenceDir, 'oak-street-bakery.resolution-blocked.json'));
  const artifactsDir = join(root, 'artifacts/oak-street-bakery');
  mkdirSync(artifactsDir, { recursive: true });
  const copy = (source, destination) => { mkdirSync(dirname(destination), { recursive: true }); cpSync(source, destination); };
  const specPath = join(root, manifest.specPath);
  copy(join(producerDir, 'oak-street-bakery.run-B7.json'), specPath);
  copy(join(producerDir, 'documento-operativo.md'), join(root, manifest.sourceDoc));
  copy(join(producerDir, 'plan.run-B7.json'), join(artifactsDir, 'plan.run-B7.json'));
  copy(join(producerDir, 'applied.run-B7.json'), join(artifactsDir, 'applied.run-B7.json'));
  copy(join(evidenceDir, 'oak-street-bakery.resolution-blocked.json'), join(artifactsDir, 'recipient-resolution.run-B7.json'));
  copy(join(evidenceDir, 'oak-street-bakery.manifest-blocked.json'), join(artifactsDir, 'run-manifest.run-B7.json'));
  const originalPlan = read(join(artifactsDir, 'plan.run-B7.json'));
  const appliedHash = sha256File(join(artifactsDir, 'applied.run-B7.json'));
  const result = refreshRecoveryPrerequisites({ root, artifactsDir, client: manifest.client, locationId: manifest.locationId,
    companyId: manifest.companyId, specPath, inventory: read(join(producerDir, 'inventory.json')), policy: resolution.policy });
  assert.equal(result.refreshed, true);
  assert.equal(originalPlan.plan.length, 32);
  assert.deepEqual(read(join(artifactsDir, 'plan.run-B7.json')).plan, originalPlan.plan);
  assert.equal(sha256File(join(artifactsDir, 'applied.run-B7.json')), appliedHash);
  const refreshed = read(join(artifactsDir, 'recipient-resolution.run-B7.json'));
  assert.equal(refreshed.inventorySha256, inventoryFingerprint(read(join(producerDir, 'inventory.json'))));
});


test('piano da ri-run storica resta recuperabile senza aggiungere metadata cartella',t=>{
 const f=fixture(t,{legacyLayout:true});
 assert.equal(read(f.paths.manifest).workflowLayout,undefined);
 assert.equal(f.run().refreshed,true);
 assert.deepEqual(read(f.paths.plan).plan.map(w=>w.name),['[A] Lead']);
});
