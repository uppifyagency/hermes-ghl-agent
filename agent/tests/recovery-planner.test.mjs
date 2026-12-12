import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRecovery, beginCorrectiveAttempt, correctiveDue, recoveryAttemptKey, recoveryDesiredHash } from '../../engine/src/run/recovery.mjs';
import { azionePiano } from '../src/turno/attese.mjs';
const spec = { run: 'R', workflows: [{ name: 'Valid' }, { name: 'Missing' }] };
const manifest = { manifestId: 'manifest1', client: 'client1', run: 'R', specSha256: 'spec1', expectedWorkflowNames: ['[R] Valid', '[R] Missing'] };
const applied = [{ name: '[R] Valid', id: 'one', ok: true, nostro: true, impronta: 'content1', version: 3 }];
const live = [{ name: '[R] Valid', id: 'one', status: 'draft' }];
const liveSnapshots = { one: { id: 'one', status: 'draft', impronta: 'content1', version: 3 } };
test('missing work is selected while valid work is reused', () => {
  const p = planRecovery({ spec, manifest, applied, live, liveSnapshots });
  assert.deepEqual(p.selected, ['[R] Missing']);
  assert.equal(p.decisions[0].action, 'reuse');
  assert.equal(p.action, 'apply_selected');
});
test('published work is protected and cannot be selected', () => {
  const p = planRecovery({ spec, manifest, applied, live: [{ ...live[0], status: 'published' }] });
  assert.equal(p.decisions[0].action, 'needs_human');
  assert.deepEqual(p.selected, ['[R] Missing']);
});
test('foreign existing draft requires ownership reconciliation', () => {
  const p = planRecovery({ spec, manifest, applied: [], live });
  assert.equal(p.decisions[0].action, 'reconcile_remote');
});
test('corrective budget stops two identical failures; reports cannot reset it', () => {
  const key = recoveryAttemptKey({ name: 'A', action: 'apply_selected', desiredHash: 'payload1', errorCode: 'server' });
  let b = beginCorrectiveAttempt({}, key, { now: '2026-10-02T18:00:00Z' });
  b = beginCorrectiveAttempt(b, key, { now: '2026-10-02T18:05:00Z' });
  assert.equal(correctiveDue(b, key, Date.parse('2026-10-02T19:00:00Z')), false);
  assert.throws(() => beginCorrectiveAttempt(b, key), /exhausted/);
  assert.equal(correctiveDue(b, recoveryAttemptKey({ name: 'A', action: 'apply_selected', desiredHash: 'payload2', errorCode: 'server' })), true);
});
test('a bound coverage mismatch is rejected', () => {
  assert.throws(() => planRecovery({ spec, manifest: { ...manifest, expectedWorkflowNames: ['[R] Valid'] } }), /expected names/);
});

test('an owned partial draft can resume, while an unknown draft cannot', () => {
  const inputs = { spec, manifest, live, liveSnapshots, applied: [{ ...applied[0], ok: false }] };
  assert.equal(planRecovery(inputs).decisions[0].action, 'reconcile_remote');
  const plan = planRecovery({ ...inputs, trustedWriteNames: new Set(['[R] Valid']) });
  assert.deepEqual(plan.selected, ['[R] Valid', '[R] Missing']);
  assert.equal(plan.decisions[0].errorCode, 'owned_partial');
});

test('a workflow excluded by the current compiler is not retried and a verified draft can be delivered partially', () => {
  const missing = { name: '[R] Missing', id: 'shell', status: 'draft' };
  const p = planRecovery({ spec, manifest, applied, live: [...live, missing], liveSnapshots,
    trustedWriteNames: new Set([missing.name]), applicableNames: new Set([live[0].name]) });
  assert.deepEqual(p.selected, []);
  assert.equal(p.decisions[0].action, 'reuse');
  assert.equal(p.blocked[0].errorCode, 'compiler_not_applicable');
  assert.equal(azionePiano(p), 'deliver_partial');
  const withoutProof = planRecovery({ spec, manifest, live: [missing], applicableNames: new Set() });
  assert.deepEqual(withoutProof.selected, []);
  assert.equal(azionePiano(withoutProof), 'wait');
});

test('a transitive identity reservation cannot reach a compiler-excluded workflow', () => {
  const graph = { run: 'R', workflows: [
    { name: 'A', steps: [{ type: 'add_to_workflow', workflow: 'B' }] },
    { name: 'B', steps: [{ type: 'remove_from_workflow', workflowIds: ['C'] }] },
    { name: 'C' }, { name: 'Independent' },
  ] };
  const m = { ...manifest, expectedWorkflowNames: graph.workflows.map(w => `[R] ${w.name}`) };
  const p = planRecovery({ spec: graph, manifest: m, applicableNames: new Set(['[R] A', '[R] B', '[R] Independent']) });
  assert.deepEqual(p.selected, ['[R] Independent']);
  assert.deepEqual(p.blocked.map(row => row.name), ['[R] A', '[R] B', '[R] C']);
});

test('missing observations and manual content or version drift protect a historic pass', () => {
  const inputs = { spec, manifest, applied, live };
  assert.equal(planRecovery({ ...inputs, liveSnapshots }).decisions[0].action, 'reuse');
  for (const snapshots of [{}, { one: { ...liveSnapshots.one, impronta: 'manual' } },
    { one: { ...liveSnapshots.one, version: 4 } }]) {
    assert.equal(planRecovery({ ...inputs, liveSnapshots: snapshots }).decisions[0].errorCode, 'drift');
  }
});

test('cosmetic metadata and unrelated edits do not reset an apply budget', () => {
  const inputs = { spec, manifest, applied, live: [] };
  const key = planRecovery(inputs).decisions[0].key;
  let budget = beginCorrectiveAttempt({}, key);
  budget = beginCorrectiveAttempt(budget, key);
  const edited = { ...spec, workflows: [{ generated_by: 'new', source_section: 'renumbered', name: 'Valid' },
    { name: 'Missing', steps: [{ type: 'wait', value: 2 }] }] };
  const row = planRecovery({ ...inputs, spec: edited, budget }).decisions[0];
  assert.equal(row.key, key);
  assert.equal(row.due, false);
  assert.notEqual(planRecovery({ ...inputs, dependencyIds: { '[R] Valid': { target: 'changed-id' } } }).decisions[0].key, key);
});

test('a complete ledger receipt does not turn a valid workflow into a corrective apply', () => {
  const inputs = { spec, manifest, applied, live, liveSnapshots, trustedWriteNames: new Set(['[R] Valid']) };
  assert.equal(planRecovery(inputs).decisions[0].action, 'reuse');
  assert.equal(planRecovery({ ...inputs, liveSnapshots: { one: { ...liveSnapshots.one, impronta: 'manual' } } }).decisions[0].errorCode, 'drift');
});

test('resolved payload changes reopen an apply budget while generated UUID changes do not', () => {
  const node = '00000000-0000-4000-8000-000000000001';
  const next = '00000000-0000-4000-8000-000000000002';
  const resolved = { name: 'Valid', steps: [{ id: node, type: 'task-notification', attributes: { assignedTo: 'user1' } }] };
  const original = recoveryDesiredHash(resolved);
  assert.equal(recoveryDesiredHash({ ...resolved, steps: [{ ...resolved.steps[0], id: next }] }), original);
  const changed = recoveryDesiredHash({ ...resolved, steps: [{ ...resolved.steps[0], attributes: { assignedTo: 'user2' } }] });
  assert.notEqual(changed, original);
  const inputs = { spec, manifest, applied, live: [], desiredHashes: { '[R] Valid': original } };
  const key = planRecovery(inputs).decisions[0].key;
  let budget = beginCorrectiveAttempt({}, key); budget = beginCorrectiveAttempt(budget, key);
  assert.equal(planRecovery({ ...inputs, budget }).decisions[0].due, false);
  assert.equal(planRecovery({ ...inputs, budget, desiredHashes: { '[R] Valid': changed } }).decisions[0].due, true);
});

test('an unsafe execution cycle is a reviewed repair before any missing identity apply', () => {
  const loopingSpec = { run: 'R', workflows: [{ name: 'Loop', steps: [{ type: 'add_to_workflow', workflow: 'Loop' }] }] };
  const plan = planRecovery({ spec: loopingSpec, manifest: { ...manifest, expectedWorkflowNames: ['[R] Loop'] } });
  assert.deepEqual(plan.selected, []);
  assert.equal(plan.blocked[0].action, 'repair_spec');
  assert.equal(plan.blocked[0].errorCode, 'execution_cycle_unsafe');
});


test('unknown status remains protected without an exact incomplete reservation proof', () => {
  const inputs = { spec, manifest, live: [{ ...live[0], status: undefined }], trustedWriteNames: new Set(['[R] Valid']) };
  for (const proof of [undefined, { id: 'other', recoveryIncomplete: true }, { id: 'one', recoveryReserved: true }]) {
    assert.equal(planRecovery({ ...inputs, trustedIncompleteReservations: { '[R] Valid': proof } }).decisions[0].action, 'needs_human');
  }
  const proof = { id: 'one', recoveryIncomplete: true };
  assert.equal(planRecovery({ ...inputs, trustedIncompleteReservations: { '[R] Valid': proof } }).decisions[0].action, 'repair_identity');
  assert.equal(planRecovery({ ...inputs, live: [{ ...live[0], status: 'published' }],
    trustedIncompleteReservations: { '[R] Valid': proof } }).decisions[0].action, 'needs_human');
});

test('with a failed review the live Ask AI lane still waits, an unclosed reservation does not', () => {
  const soloValid = { spec: { run: 'R', workflows: [{ name: 'Valid' }] }, manifest: { ...manifest, expectedWorkflowNames: ['[R] Valid'] }, applied, live, liveSnapshots };
  const inCorso = [{ name: '[R] Riserva', attesa: 'askai_in_corso' }];
  const nonChiusa = [{ name: '[R] Riserva', attesa: 'askai_non_chiusa' }];
  assert.equal(planRecovery({ ...soloValid, riserva: inCorso, reviewFallita: true }).action, 'wait');
  assert.equal(planRecovery({ ...soloValid, riserva: nonChiusa, reviewFallita: true }).action, 'deliver');
  assert.equal(planRecovery({ ...soloValid, riserva: nonChiusa }).action, 'wait');
});
