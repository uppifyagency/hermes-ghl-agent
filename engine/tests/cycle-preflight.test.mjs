import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const inventory = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url), 'utf8'));
process.env.GHL_LOCATION_ID = inventory.location.id;
const { preflightSpec } = await import('../src/compile/compile.mjs');

const spec = workflows => ({ client: 'Fixture', run: 'A', workflows });
const member = (name, target) => ({ name, steps: [{ type: 'add_to_workflow', workflow: target }] });
const guardedMember = (name, target) => ({ name, steps: [
  { type: 'wait', value: 1, unit: 'days' },
  { type: 'if_else', branches: [
    { name: 'Open', conditions: [{ opportunityStatus: 'open' }],
      steps: [{ type: 'add_to_workflow', workflow: target }] },
    { name: 'Closed', conditions: [{ opportunityStatus: 'open', operator: '!=' }], steps: [] },
  ] },
] });

test('writer preflight blocks unsafe reciprocal enrollment even with known destination IDs', () => {
  const input = spec([member('A', '[A] B'), member('B', 'A')]);
  input.workflows[0].id = 'existing-a';
  input.workflows[1].id = 'existing-b';
  assert.deepEqual(preflightSpec(input), [
    'Execution cycle [A] B -> [A] A requires a positive wait and a current exit guard on the re-enrollment path.',
    'Execution cycle [A] A -> [A] B requires a positive wait and a current exit guard on the re-enrollment path.',
  ]);
});

test('writer preflight accepts waits followed by exit guards on each reciprocal edge', () => {
  assert.deepEqual(preflightSpec(spec([guardedMember('A', 'B'), guardedMember('B', 'A')])), []);
});

for (const type of ['goal', 'workflow_goal']) {
  test(`writer preflight blocks a guarded cycle with ${type} control flow`, () => {
    const workflows = [guardedMember('A', 'B'), guardedMember('B', 'A')];
    workflows[0].steps.unshift({ type, tag: 'done', whenUnmet: 'exit' });
    assert.deepEqual(preflightSpec(spec(workflows)), [
      'Execution cycle [A] A -> [A] B requires a positive wait and a current exit guard on the re-enrollment path.',
    ]);
  });
}

test('malformed dependency inputs keep spec diagnostics instead of throwing', () => {
  assert.deepEqual(preflightSpec(null), ["lo spec non e' un oggetto JSON."]);
  for (const [input, expected] of [
    [spec([null]), /workflows\[0\] non e' un oggetto/],
    [spec([{ steps: [{ type: 'add_to_workflow', workflow: 'A' }] }]), /senza "name"/],
    [spec([{ name: 12, steps: [{ type: 'add_notes', body: 'Note' }] }]), /senza "name"/],
    [spec([member('A', 'B'), member(' a ', 'A')]), /nome workflow duplicato/],
    [{ client: 'Fixture', workflows: [member('A', 'A')] }, /manca "run"/],
    [spec([member('A', 'B'), { name: 'B', steps: null }]), /steps deve essere un array/],
  ]) {
    const errors = preflightSpec(input);
    assert.ok(errors.some(error => expected.test(error)), JSON.stringify(errors));
    assert.ok(errors.every(error => !error.startsWith('Execution cycle')), JSON.stringify(errors));
  }
});
