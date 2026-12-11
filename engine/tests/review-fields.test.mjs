import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = 'review-fixture-location';
const { diff, triggerBindingErrors, reviewableAppliedRow } = await import('../src/run/review.mjs');

test('review diff confronta i campi safety-critical di trigger', () => {
  const differences = diff({
    type: 'contact_tag', masterType: 'highlevel', name: 'Tag', conditions: [], schedule_config: {},
    actions: [{ type: 'add_to_workflow', workflow_id: 'workflow-a' }],
    workflow_id: 'workflow-a', status: 'draft', active: false, deleted: false,
  }, {
    type: 'contact_tag', masterType: 'wrong', name: 'Tag', conditions: [], schedule_config: {},
    actions: [{ type: 'add_to_workflow', workflow_id: 'workflow-b' }],
    workflow_id: 'workflow-b', status: 'published', active: true, deleted: true,
  }, 'trigger', []);
  const paths = differences.map((item) => item.percorso);
  for (const field of ['masterType', 'actions[0].workflow_id', 'workflow_id', 'status', 'active', 'deleted']) {
    assert.ok(paths.includes(`trigger.${field}`), `campo non confrontato: ${field}`);
  }
});

test('review binding: camelCase/snake_case devono essere presenti e coerenti', () => {
  assert.deepEqual(triggerBindingErrors({ workflow_id: 'wf' }, 'wf'), []);
  assert.deepEqual(triggerBindingErrors({ workflowId: 'wf' }, 'wf'), []);
  assert.equal(triggerBindingErrors({}, 'wf').length, 1);
  assert.equal(triggerBindingErrors({ workflowId: 'other' }, 'wf').length, 1);
  assert.equal(triggerBindingErrors({ workflow_id: 'wf', workflowId: 'other' }, 'wf').length, 2);
});
test('review esclude un workflow saltato dal cancello della ri-run', () => {
  assert.equal(reviewableAppliedRow({ name: 'W', saltato: true }), false);
  assert.equal(reviewableAppliedRow({ name: 'W', saltato: false }), true);
  assert.equal(reviewableAppliedRow({ name: 'W' }), true);
});
test('review diff strict confronta anche i link null/root', () => {
  const differences = diff(
    { next: null, parentKey: null, parent: null, sibling: null, order: 0 },
    { next: 'foreign', parentKey: 'foreign', parent: 'foreign', sibling: ['foreign'], order: 1 },
    'step.graph', [], { strictNull: true },
  );
  assert.ok(differences.length >= 5);
});
