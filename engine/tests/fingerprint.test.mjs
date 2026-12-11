import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = 'fixture-location-for-fingerprint';
const { impronta } = await import('../src/ghl/wf.mjs');

const templates = [
  { id: 'step-a', type: 'sms', name: 'A', attributes: { body: 'ciao' }, next: 'step-b', parentKey: null, order: 0, nodeType: 'action', active: true, deleted: false },
  { id: 'step-b', type: 'wait', name: 'B', attributes: { value: 1 }, parentKey: 'step-a', order: 1, nodeType: 'action', active: true, deleted: false },
];
const triggers = [{
  type: 'contact_tag', name: 'Tag', conditions: [{ id: 'condition-random', operator: '==', value: 'x' }],
  actions: [{ type: 'add_to_workflow', workflow_id: 'workflow-1' }],
  workflowId: 'workflow-1', status: 'draft', active: false, deleted: false,
}];

const hash = (steps = templates, trigs = triggers) => impronta({
  templates: steps,
  triggers: trigs,
  workflowId: 'workflow-1',
});

test('fingerprint: wiring e stato fanno parte del drift', () => {
  const original = hash();
  const mutations = [
    templates.map((s) => s.id === 'step-a' ? { ...s, next: null } : s),
    templates.map((s) => s.id === 'step-b' ? { ...s, parentKey: null } : s),
    templates.map((s) => s.id === 'step-b' ? { ...s, order: 7 } : s),
    templates.map((s) => s.id === 'step-a' ? { ...s, nodeType: 'condition-node' } : s),
    templates.map((s) => s.id === 'step-a' ? { ...s, active: false } : s),
    templates.map((s) => s.id === 'step-a' ? { ...s, deleted: true } : s),
    triggers.map((t) => ({ ...t, workflowId: 'other-workflow' })),
    templates.map((s) => s.id === 'step-a' ? { ...s, workflowsActionType: 'EXTERNAL' } : s),
    triggers.map((t) => ({ ...t, masterType: 'different' })),
    triggers.map((t) => ({ ...t, schedule_config: { at: '09:00' } })),
    triggers.map((t) => ({ ...t, actions: [{ type: 'add_to_workflow' }] })),
  ];
  for (const mutation of mutations) assert.notEqual(hash(mutation), original);
});

test('fingerprint: rotazione degli id tecnici con wiring equivalente non è drift', () => {
  const rotated = templates.map((s) => ({
    ...s,
    id: s.id === 'step-a' ? 'new-a' : 'new-b',
    next: s.next === 'step-b' ? 'new-b' : s.next,
    parentKey: s.parentKey === 'step-a' ? 'new-a' : s.parentKey,
  }));
  const rotatedTrigger = triggers.map((t) => ({
    ...t,
    conditions: [{ ...t.conditions[0], id: 'condition-other' }],
  }));
  assert.equal(hash(rotated, rotatedTrigger), hash());
});
