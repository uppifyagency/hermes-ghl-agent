import { planWorkflowLayout, layoutNames } from '../src/run/workflow-layout.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { planWorkflowDependencies, workflowExecutionCycleErrors } from '../src/compile/workflow-dependencies.mjs';
import { ensureWorkflowIdentities, trustedReservedWorkflow, updateWorkflowLedger, workflowWriteReceipt, recordWorkflowStage } from '../src/run/workflow-ledger.mjs';
import { planRecovery } from '../src/run/recovery.mjs';
import { writeArtifactJson } from '../src/run/manifest.mjs';

function fixture(workflows) {
  const root = mkdtempSync(resolve('.workflow-ledger-test-'));
  const path = 'artifacts/client/run-manifest.run-A.json';
  mkdirSync(resolve(root, 'artifacts/client'), { recursive: true });
  writeArtifactJson(resolve(root, path), { schemaVersion: 2, manifestId: 'm', client: 'client',
    run: 'A', locationId: 'loc', specSha256: 's', sourceSha256: 'source', phases: { plan: { status: 'passed' } },
    expectedWorkflowNames: workflows.map(w => '[A] ' + w.name) });
  const store = new Map(), events = [], creates = [];
  let loseReply = false, failName = false;
  const api = {
    list: async () => [...store.values()].map(w => ({ id: w.id, name: w.name, status: w.status, parentId:w.parentId })),
    get: async id => structuredClone(store.get(id)),
    triggers: async () => [],
    name: async (id, name) => {
      events.push('name');
      if (failName) throw new Error('naming failed');
      store.set(id, { ...store.get(id), name, status: 'draft', version: store.get(id).version + 1 });
    },
    create: async (name, options) => {
      const manifest = JSON.parse(readFileSync(resolve(root, path)));
      assert.equal(manifest.workflowRecovery.workflows[name].state, 'create_intent');
      const id = 'id-' + (creates.length + 1);
      creates.push(id); events.push('create');
      store.set(id, { id, type: 'workflow', locationId: 'loc', version: 0, workflowData: { templates: [] },parentId:options.parentId ?? null });
      if (loseReply) throw new Error('lost POST response');
      const expectedShell = await options.onCreated(id);
      const receipt = JSON.parse(readFileSync(resolve(root, path))).workflowRecovery.workflows[name];
      assert.equal(receipt.id, id);
      assert.equal(expectedShell.version, store.get(id).version);
      await api.name(id, name, expectedShell);
      return id;
    },
  };
  const params = { root, client: 'client', run: 'A', spec: { run: 'A', workflows },
    inventory: { workflowsPublic: [] }, manifestPath: path, api };
  return { root, path, store, api, params, creates, events,
    loseReply: () => { loseReply = true; }, failName: value => { failName = value; },
    close: () => rmSync(root, { recursive: true, force: true }) };
}

function guardedCycleMember(name, target) {
  return { name, trigger: { kind: 'contact_created' }, steps: [
    { type: 'wait', value: 1, unit: 'days' },
    { type: 'if_else', branches: [{ name: 'Still open', conditions: [{ opportunityStatus: 'open' }],
      steps: [{ type: 'add_to_workflow', workflow: target }] },
      { name: 'Closed', conditions: [{ opportunityStatus: 'open', operator: '!=' }], steps: [] }] },
  ] };
}

test('dependencies resolve nested siblings and exact prefixed names, external stays external', () => {
  const plan = planWorkflowDependencies({ run: 'A', workflows: [
    { name: 'A', steps: [{ type: 'if_else', branches: [{ steps: [{ type: 'add_to_workflow', workflow: 'B' }] }] },
      { type: 'add_to_workflow', workflow: '[A] C' }, { type: 'add_to_workflow', workflow: '[B] B' }] },
    { name: 'B', steps: [] }, { name: 'C', steps: [] },
  ] });
  assert.deepEqual(plan.nodes[0].dependencies.map(r => r.target), ['[A] B', '[A] C']);
  assert.deepEqual(plan.nodes[0].externalReferences.map(r => r.target), ['[B] B']);
});

test('A to B and reciprocal A/B reserve all IDs before compiler binding without duplicates on restart', async () => {
  const f = fixture([guardedCycleMember('A', 'B'), guardedCycleMember('B', 'A')]);
  try {
    const first = await ensureWorkflowIdentities(f.params);
    assert.deepEqual(first.blocked, []);
    assert.equal(first.identities['[A] A'].id, 'id-1');
    assert.equal(first.identities['[A] B'].id, 'id-2');
    assert.equal(first.plan.cycles.length, 1);
    const second = await ensureWorkflowIdentities(f.params);
    assert.deepEqual(second.identities, first.identities);
    assert.equal(f.creates.length, 2);
    assert.equal(JSON.parse(readFileSync(resolve(f.root, f.path))).phases.plan.status, 'passed');
  } finally { f.close(); }
});

test('lost POST reply remains unknown across restart, never guesses unnamed object or retries', async () => {
  const f = fixture([{ name: 'A', steps: [] }]); f.loseReply();
  try {
    await ensureWorkflowIdentities(f.params);
    const resumed = await ensureWorkflowIdentities(f.params);
    assert.equal(resumed.blocked[0].code, 'create_unknown');
    assert.equal(f.creates.length, 1);
    assert.deepEqual(resumed.identities, {});
  } finally { f.close(); }
});

test('naming failure preserves POST ID, then restart completes same identity', async () => {
  const f = fixture([{ name: 'A', steps: [] }]); f.failName(true);
  try {
    const failed = await ensureWorkflowIdentities(f.params);
    assert.equal(failed.blocked.length, 1); assert.equal(f.store.size, 1);
    f.failName(false);
    const resumed = await ensureWorkflowIdentities(f.params);
    assert.equal(resumed.identities['[A] A'].id, 'id-1');
    assert.equal(f.creates.length, 1);
  } finally { f.close(); }
});

test('foreign empty same-name draft is protected', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  f.store.set('foreign', { id: 'foreign', name: '[A] A', type: 'workflow', version: 0 });
  try {
    const result = await ensureWorkflowIdentities(f.params);
    assert.equal(result.blocked[0].code, 'identity_foreign'); assert.equal(f.creates.length, 0);
  } finally { f.close(); }
});

test('reservation proof binds live shell, location and manifest source; drift is not overwritten', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  try {
    await ensureWorkflowIdentities(f.params);
    const args = { root: f.root, manifestPath: f.path, client: 'client', run: 'A', name: '[A] A',
      workflow: await f.api.get('id-1'), triggers: [], status: 'draft' };
    assert.equal(trustedReservedWorkflow(args).id, 'id-1');
    assert.equal(trustedReservedWorkflow({ ...args, status: 'published' }), null);
    f.store.get('id-1').version++;
    assert.equal(trustedReservedWorkflow({ ...args, workflow: await f.api.get('id-1') }), null);
    assert.equal((await ensureWorkflowIdentities(f.params)).blocked[0].code, 'identity_drift');
    const manifest = JSON.parse(readFileSync(resolve(f.root, f.path)));
    writeArtifactJson(resolve(f.root, f.path), { ...manifest, sourceSha256: 'other' });
    assert.throws(() => updateWorkflowLedger(f.params, '[A] A', row => row), /binding changed/);
  } finally { f.close(); }
});

test('crash after naming reply before reserved receipt reconciles exact version without duplicate', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  try {
    const original = f.api.create;
    f.api.create = async (...args) => { await original(...args); throw new Error('process crash after PUT'); };
    assert.equal((await ensureWorkflowIdentities(f.params)).blocked.length, 1);
    const resumed = await ensureWorkflowIdentities(f.params);
    assert.deepEqual(resumed.blocked, []);
    assert.equal(resumed.identities['[A] A'].id, 'id-1');
    assert.equal(f.creates.length, 1);
  } finally { f.close(); }
});

test('reserved A/B identities compile to real destination IDs and self-reference guard remains', async () => {
  const inventory = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url)));
  process.env.GHL_LOCATION_ID = inventory.location.id;
  const { compile } = await import('../src/compile/compile.mjs');
  const workflows = [guardedCycleMember('A', 'B'), guardedCycleMember('B', 'A')];
  const f = fixture(workflows);
  try {
    const identities = await ensureWorkflowIdentities({ ...f.params, inventory });
    const result = compile({ client: 'fixture', run: 'A', workflows }, identities.inventory,
      { fromName: 'F', fromEmail: 'f@example.invalid' });
    assert.deepEqual(result.errors, []);
    function destinationIds(value, ids = []) {
      if (!value || typeof value !== 'object') return ids;
      if (value.type === 'add_to_workflow' && value.attributes) ids.push(value.attributes.workflow_id);
      for (const child of Object.values(value)) if (child && typeof child === 'object') destinationIds(child, ids);
      return ids;
    }
    assert.deepEqual(destinationIds(result.plan.map(w => w.steps)), ['id-2', 'id-1']);
    assert.equal(identities.plan.cycleFacts[0].executionSafety, 'requires_source_review');
    const self = compile({ client: 'fixture', run: 'A', workflows: [{ ...workflows[0],
      steps: [{ type: 'add_to_workflow', workflow: 'A' }] }] }, identities.inventory,
      { fromName: 'F', fromEmail: 'f@example.invalid' });
    assert.ok(self.errors.some(error => error.includes('se stesso')));
  } finally { f.close(); }
});

test('unsafe cyclic consumers are blocked before any reservation while independent draft progresses', async () => {
  const f = fixture([{ name: 'A', steps: [{ type: 'add_to_workflow', workflow: 'B' }] },
    { name: 'B', steps: [{ type: 'add_to_workflow', workflow: 'A' }] },
    { name: 'Consumer', steps: [{ type: 'add_to_workflow', workflow: 'A' }] }, { name: 'Independent', steps: [] }]);
  try {
    const result = await ensureWorkflowIdentities(f.params);
    assert.deepEqual(result.blocked.map(row => [row.name, row.code]), [
      ['[A] A', 'execution_cycle_unsafe'], ['[A] B', 'execution_cycle_unsafe'],
      ['[A] Consumer', 'execution_cycle_unsafe']]);
    assert.deepEqual(Object.keys(result.identities), ['[A] Independent']);
    assert.equal(f.creates.length, 1);
    const manifest = JSON.parse(readFileSync(resolve(f.root, f.path)));
    assert.deepEqual(Object.keys(manifest.workflowRecovery.workflows), ['[A] Independent']);
  } finally { f.close(); }
});

test('execution gate requires wait and guard on every cyclic edge, not unrelated branches or later steps', () => {
  const safe = [guardedCycleMember('A', 'B'), guardedCycleMember('B', 'A')];
  assert.deepEqual(workflowExecutionCycleErrors({ run: 'A', workflows: safe }), []);
  for (const steps of [
    [{ type: 'add_to_workflow', workflow: 'B' }, ...safe[0].steps],
    [{ type: 'wait', value: 0, unit: 'days' }, safe[0].steps[1]],
    [{ type: 'wait', value: 1, unit: 'unknown' }, safe[0].steps[1]],
    [{ type: 'wait', value: 1, unit: 'days', date: '2020-01-01' }, safe[0].steps[1]],
    [{ type: 'wait', value: 1, unit: 'days', opportunityDate: { field: 'forecast_expected_close_date', when: 'on' } }, safe[0].steps[1]],
    [safe[0].steps[0], { type: 'if_else', branches: [{ name: 'Still open', match: 'any',
      conditions: [{ opportunityStatus: 'open' }, { tag: 'ready' }], steps: [{ type: 'add_to_workflow', workflow: 'B' }] }] }],
    [{ type: 'goto', target: 'Skip wait' }, ...safe[0].steps],
    [safe[0].steps[0], { type: 'add_to_workflow', workflow: 'B' }],
    [{ type: 'if_else', branches: [{ conditions: [{ opportunityStatus: 'open' }],
      steps: [safe[0].steps[0], { type: 'add_to_workflow', workflow: 'B' }] }] }],
    [{ type: 'if_else', branches: [{ hasTag: 'ready', steps: safe[0].steps },
      { steps: [{ type: 'add_to_workflow', workflow: 'B' }] }] }],
  ]) {
    const errors = workflowExecutionCycleErrors({ run: 'A', workflows: [{ ...safe[0], steps }, safe[1]] });
    assert.ok(errors.some(row => row.name === '[A] A' && row.code === 'execution_cycle_unsafe'));
  }
});

test('GET failure after persisted POST ID can reread empty owned shell and resume safely', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  const get = f.api.get;
  let failed = false;
  f.api.get = async id => { if (!failed) { failed = true; throw new Error('503 GET'); } return get(id); };
  try {
    assert.equal((await ensureWorkflowIdentities(f.params)).blocked.length, 1);
    const resumed = await ensureWorkflowIdentities(f.params);
    assert.deepEqual(resumed.blocked, []);
    assert.equal(resumed.identities['[A] A'].id, 'id-1');
    assert.equal(f.creates.length, 1);
  } finally { f.close(); }
});

test('SDK _id reservation and partial stage receipts reconcile only unchanged owned observations', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  try {
    await ensureWorkflowIdentities(f.params);
    const raw = await f.api.get('id-1'); raw._id = raw.id; delete raw.id;
    assert.equal(trustedReservedWorkflow({ ...f.params, name: '[A] A', workflow: raw, triggers: [], status: 'draft' }).id, 'id-1');
    const desired = { name: '[A] A', steps: [{ id: '11111111-1111-4111-8111-111111111111',
      type: 'sms', attributes: { body: 'test' } }], triggers: [] };
    const observation = { id: 'id-1', status: 'draft', impronta: 'f'.repeat(32), version: 3, triggerIds: [] };
    updateWorkflowLedger(f.params, '[A] A', row => ({ ...row, state: 'write_intent', desired,
      observedFingerprint: observation.impronta, observedVersion: 3,
      operations: [...row.operations, { kind: 'apply', state: 'intent' }] }));
    assert.ok(workflowWriteReceipt({ ...f.params, name: '[A] A', desired, snapshot: observation }));
    assert.equal(workflowWriteReceipt({ ...f.params, name: '[A] A', desired, snapshot: { ...observation, version: 4 } }), null);
    recordWorkflowStage(f.params, '[A] A', { stage: 'trigger_create', state: 'intent' }, observation);
    assert.equal(workflowWriteReceipt({ ...f.params, name: '[A] A', desired, snapshot: observation }), null,
      'an unknown trigger POST is never retried even if fingerprint unchanged');
    recordWorkflowStage(f.params, '[A] A', { stage: 'trigger_create', state: 'response', receipt: { id: 'owned-trigger' } });
    assert.deepEqual(workflowWriteReceipt({ ...f.params, name: '[A] A', desired, snapshot: observation }).triggerIds, ['owned-trigger']);
    for (const stage of ['auto_save','commit','validate']) {
      recordWorkflowStage(f.params, '[A] A', { stage, state: 'intent' }, observation);
      recordWorkflowStage(f.params, '[A] A', { stage, state: 'response', receipt: { ok: true } });
    }
    const complete = workflowWriteReceipt({ ...f.params, name: '[A] A', desired, snapshot: observation });
    assert.equal(complete.save.commit.ok, true);
    const regenerated = structuredClone(desired);
    regenerated.steps[0].id = '22222222-2222-4222-8222-222222222222';
    const completion = workflowWriteReceipt({ ...f.params, name: '[A] A', desired: regenerated,
      snapshot: { ...observation, version: 4 }, allowUnobservedCompletion: true });
    assert.equal(completion.completionOnly, true);
    assert.equal(completion.desired.steps[0].id, '11111111-1111-4111-8111-111111111111');
    assert.equal(regenerated.steps[0].id, '22222222-2222-4222-8222-222222222222');
    updateWorkflowLedger(f.params, '[A] A', row => ({ ...row, operations: [...row.operations, { kind: 'apply', state: 'intent' }] }));
    assert.equal(workflowWriteReceipt({ ...f.params, name: '[A] A', desired, snapshot: observation }).save.commit, null,
      'old stage proofs cannot certify the next write attempt');
  } finally { f.close(); }
});

// Revisione fixD: snapshot da' impronta null quando gli step non sono leggibili. Un ledger
// senza impronta osservata non deve combaciare con una fotografia senza impronta.
test('an unreadable observation never matches a ledger row without an observed fingerprint', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  try {
    await ensureWorkflowIdentities(f.params);
    const desired = { name: '[A] A', steps: [{ id: '11111111-1111-4111-8111-111111111111', type: 'sms', attributes: { body: 'test' } }], triggers: [] };
    updateWorkflowLedger(f.params, '[A] A', row => ({ ...row, state: 'write_intent', desired, observedFingerprint: null, observedVersion: 3,
      operations: [...row.operations, { kind: 'apply', state: 'intent' }] }));
    assert.equal(workflowWriteReceipt({ ...f.params, name: '[A] A', desired,
      snapshot: { id: 'id-1', status: 'draft', impronta: null, version: 3, triggerIds: [] } }), null);
  } finally { f.close(); }
});

test('canonical goal and its alias cannot bypass execution cycle timing', () => {
  for (const type of ['goal', 'workflow_goal']) {
    const spec = { run: 'A', workflows: [{ name: 'Loop', steps: [
      { type: 'wait', value: 1, unit: 'days' },
      { type: 'if_else', branches: [{ name: 'Continue', hasTag: 'keep-going', steps: [
        { type }, { type: 'add_to_workflow', workflow: 'Loop' }
      ] }] }
    ] }] };
    assert.equal(workflowExecutionCycleErrors(spec)[0].code, 'execution_cycle_unsafe');
  }
});

test('trusted destination receipts require fresh matching content and version', async () => {
  for (const change of [null, 'fingerprint', 'version', 'missing']) {
    const f = fixture([{ name: 'Target', steps: [] }]);
    try {
      f.store.set('owned-id', { id: 'owned-id', name: '[A] Target', status: 'draft', type: 'workflow', locationId: 'loc', version: 3 });
      const receipt = { id: 'owned-id', impronta: 'original', version: 3 };
      if (change !== 'missing') f.api.snapshot = async () => ({ id: 'owned-id',
        impronta: change === 'fingerprint' ? 'manual' : 'original', version: change === 'version' ? 4 : 3 });
      const result = await ensureWorkflowIdentities({ ...f.params, trustedReceipts: new Map([['[A] Target', receipt]]) });
      assert.equal(result.blocked.length, change === null ? 0 : 1);
      if (change) assert.equal(result.blocked[0].code, 'identity_drift');
      assert.equal(f.creates.length, 0);
    } finally { f.close(); }
  }
});


test('owned absent-status reservation is repaired as an identity and resumes without another POST', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  try {
    await ensureWorkflowIdentities(f.params);
    const list = f.api.list;
    let materialized = false;
    f.api.list = async () => (await list()).map(row => ({ ...row, status: materialized ? 'draft' : undefined }));
    const name = f.api.name;
    f.api.name = async (...args) => { await name(...args); materialized = true; };
    const manifest = JSON.parse(readFileSync(resolve(f.root, f.path)));
    const proof = trustedReservedWorkflow({ ...f.params, name: '[A] A', workflow: await f.api.get('id-1'),
      triggers: [], status: undefined, allowIncomplete: true });
    assert.equal(proof.recoveryIncomplete, true);
    assert.equal(trustedReservedWorkflow({ ...f.params, name: '[A] A', workflow: await f.api.get('id-1'), triggers: [], status: undefined }), null);
    const plan = planRecovery({ spec: f.params.spec, manifest, live: await f.api.list(),
      trustedIncompleteReservations: { '[A] A': proof } });
    assert.equal(plan.decisions[0].action, 'repair_identity');
    assert.deepEqual(plan.selected, ['[A] A']);
    const result = await ensureWorkflowIdentities({ ...f.params, onlyNames: plan.selected });
    assert.deepEqual(result.blocked, []);
    assert.equal(result.identities['[A] A'].id, 'id-1');
    assert.equal(result.identities['[A] A'].status, 'draft');
    assert.equal(f.creates.length, 1);
    assert.deepEqual((await ensureWorkflowIdentities(f.params)).blocked, []);
    assert.equal(f.creates.length, 1);
  } finally { f.close(); }
});

test('incomplete reservation rejects foreign ID, publication, active triggers, shell drift and changed binding', async () => {
  for (const change of ['foreign', 'published', 'active', 'version', 'templates', 'source', 'receipt']) {
    const f = fixture([{ name: 'A', steps: [] }]);
    try {
      await ensureWorkflowIdentities(f.params);
      f.api.list = async () => [{ id: change === 'foreign' ? 'foreign' : 'id-1', name: '[A] A', status: change === 'published' ? 'published' : undefined }];
      if (change === 'active') f.api.triggers = async () => [{ active: true }];
      if (change === 'version') f.store.get('id-1').version++;
      if (change === 'templates') f.store.get('id-1').workflowData.templates.push({ type: 'sms' });
      if (change === 'source' || change === 'receipt') {
        const manifest = JSON.parse(readFileSync(resolve(f.root, f.path)));
        if (change === 'source') manifest.sourceSha256 = 'changed';
        else manifest.workflowRecovery.workflows['[A] A'].operations = [];
        writeArtifactJson(resolve(f.root, f.path), manifest);
      }
      if (change === 'source') await assert.rejects(ensureWorkflowIdentities(f.params), /binding changed/);
      else {
        const result = await ensureWorkflowIdentities(f.params);
        assert.equal(result.blocked.length, 1, change);
        assert.deepEqual(result.identities, {}, change);
      }
      assert.equal(f.events.filter(event => event === 'name').length, 1, change);
      assert.equal(f.creates.length, 1, change);
    } finally { f.close(); }
  }
});

test('a naming 200 without explicit draft list materialization cannot certify a reservation', async () => {
  const f = fixture([{ name: 'A', steps: [] }]);
  try {
    f.api.list = async () => [...f.store.values()].map(w => ({ id: w.id, name: w.name }));
    const result = await ensureWorkflowIdentities(f.params);
    assert.equal(result.blocked[0].code, 'identity_readback');
    assert.deepEqual(result.identities, {});
    assert.equal(JSON.parse(readFileSync(resolve(f.root, f.path))).workflowRecovery.workflows['[A] A'].state, 'name_intent');
  } finally { f.close(); }
});


test('planner resumes name intent before naming and after PUT with exact same reserved ID', async () => {
  for (const scenario of ['initial-before', 'initial-after', 'repair-before', 'repair-after']) {
    const f = fixture([{ name: 'A', steps: [] }]);
    try {
      if (scenario.startsWith('repair')) {
        await ensureWorkflowIdentities(f.params);
        f.store.get('id-1').status = undefined;
      }
      const name = f.api.name;
      f.api.name = async (...args) => {
        if (scenario.endsWith('after')) await name(...args);
        throw new Error('crash during naming');
      };
      assert.equal((await ensureWorkflowIdentities(f.params)).blocked.length, 1);
      const manifest = JSON.parse(readFileSync(resolve(f.root, f.path)));
      assert.equal(manifest.workflowRecovery.workflows['[A] A'].state, 'name_intent');
      const proof = trustedReservedWorkflow({ ...f.params, name: '[A] A', workflow: await f.api.get('id-1'),
        triggers: [], status: f.store.get('id-1').status, allowIncomplete: true });
      assert.ok(proof, scenario);
      const plan = planRecovery({ spec: f.params.spec, manifest, live: await f.api.list(),
        trustedWriteNames: proof.recoveryIncomplete ? new Set() : new Set(['[A] A']),
        trustedIncompleteReservations: proof.recoveryIncomplete ? { '[A] A': proof } : {} });
      assert.equal(plan.decisions[0].action, scenario.endsWith('before') ? 'repair_identity' : 'apply_selected', scenario);
      assert.deepEqual(plan.selected, ['[A] A']);
      f.api.name = name;
      const result = await ensureWorkflowIdentities({ ...f.params, onlyNames: plan.selected });
      assert.deepEqual(result.blocked, [], scenario);
      assert.equal(result.identities['[A] A'].id, 'id-1');
      assert.equal(f.creates.length, 1, scenario);
      assert.deepEqual((await ensureWorkflowIdentities(f.params)).blocked, []);
      assert.equal(f.creates.length, 1, scenario);
    } finally { f.close(); }
  }
});

test('name intent reconciliation rejects wrong rename version, content and absent draft proof', async () => {
  for (const change of ['version', 'content', 'status', 'receipt']) {
    const f = fixture([{ name: 'A', steps: [] }]);
    try {
      const create = f.api.create;
      f.api.create = async (...args) => { await create(...args); throw new Error('crash after PUT'); };
      await ensureWorkflowIdentities(f.params);
      if (change === 'version') f.store.get('id-1').version++;
      if (change === 'content') f.store.get('id-1').workflowData.meta = { changed: true };
      if (change === 'status') f.store.get('id-1').status = undefined;
      if (change === 'receipt') updateWorkflowLedger(f.params, '[A] A', row => ({ ...row, operations: [] }));
      const proof = trustedReservedWorkflow({ ...f.params, name: '[A] A', workflow: await f.api.get('id-1'),
        triggers: [], status: f.store.get('id-1').status, allowIncomplete: true });
      assert.equal(proof, null, change);
      const result = await ensureWorkflowIdentities(f.params);
      assert.equal(result.blocked.length, 1, change);
      assert.deepEqual(result.identities, {});
      assert.equal(f.events.filter(event => event === 'name').length, 1, change);
      assert.equal(f.creates.length, 1, change);
    } finally { f.close(); }
  }
});


test('ledger riserva nomi numerati nella cartella e ri-run conserva gli ID',async()=>{
 const workflows=[{name:'Form',fase:{pipeline:'P',stage:'S'},steps:[{type:'add_notes',body:'Nota'}]}];
 const f=fixture(workflows);
 try {
  const spec={run:'A',setup:{pipelines:[{name:'P',stages:['S']}]},workflows};
  const layout=planWorkflowLayout(spec);
  const manifest=JSON.parse(readFileSync(resolve(f.root,f.path)));
  writeArtifactJson(resolve(f.root,f.path),{...manifest,workflowLayout:layout,expectedWorkflowNames:layoutNames(layout)});
  f.params.spec=spec;
  f.api.folder=async name=>{assert.equal(name,'P');return 'folder-p';};
  f.api.assertFolder=async(_name,id)=>{assert.equal(f.store.get(id).parentId,'folder-p');return 'folder-p';};
  const first=await ensureWorkflowIdentities(f.params);
  assert.deepEqual(first.blocked,[]);
  const id=first.identities['[A] 01.1 Form'].id;
  assert.equal(f.store.get(id).parentId,'folder-p');
  const second=await ensureWorkflowIdentities({...f.params,inventory:first.inventory});
  assert.deepEqual(second.blocked,[]);
  assert.equal(second.identities['[A] 01.1 Form'].id,id);
  assert.equal(f.creates.length,1);
 } finally {f.close();}
});

test('ledger completato spostato nella radice viene respinto senza creare cartelle',async()=>{
 const workflows=[{name:'Form',fase:{pipeline:'P',stage:'S'},steps:[{type:'add_notes',body:'Nota'}]}];
 const f=fixture(workflows);
 try {
  const spec={run:'A',setup:{pipelines:[{name:'P',stages:['S']}]},workflows};
  const layout=planWorkflowLayout(spec);
  const manifest=JSON.parse(readFileSync(resolve(f.root,f.path)));
  writeArtifactJson(resolve(f.root,f.path),{...manifest,workflowLayout:layout,expectedWorkflowNames:layoutNames(layout)});
  f.params.spec=spec;
  let folders=0;
  f.api.folder=async()=>{folders++;return 'folder-p';};
  f.api.assertFolder=async (_name,id)=>{
   assert.equal(f.store.get(id).parentId,'folder-p','cartella del workflow riletta');
   return 'folder-p';
  };
  const first=await ensureWorkflowIdentities(f.params);
  const id=first.identities['[A] 01.1 Form'].id;
  updateWorkflowLedger(f.params,'[A] 01.1 Form',row=>({...row,state:'applied',desired:{name:'[A] 01.1 Form'}}));
  f.store.set(id,{...f.store.get(id),parentId:null});
  const second=await ensureWorkflowIdentities(f.params);
  assert.deepEqual(second.identities,{});
  assert.equal(second.blocked.length,1);
  assert.equal(folders,1);
  assert.equal(f.creates.length,1);
 } finally {f.close();}
});
