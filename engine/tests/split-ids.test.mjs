import test from 'node:test';
import assert from 'node:assert/strict';
process.env.GHL_LOCATION_ID ||= 'fixture-location';
const { sameCompiledWorkflow } = await import('../src/run/spec-revision.mjs');
const { expectedReuseTemplates } = await import('../src/run/review.mjs');
const { chain } = await import('../src/ghl/wf.mjs');

const split = (step, a, b, pa = 50) => ({
  id: step, type: 'workflow_split', name: 'A-B', cat: 'multi-path', convertToMultipath: true,
  attributes: { name: 'A-B', cat: 'multi-path', type: 'workflow_split', condition: 'random-split',
    transitions: [{ id: a, name: 'A', condition: 'A' }, { id: b, name: 'B', condition: 'B' }],
    paths: [{ name: 'A', id: a }, { name: 'B', id: b }],
    extras: { weightDistribution: { [a]: pa, [b]: 100 - pa } } },
  percorsi: [{ nodo: { id: a, name: 'A', type: 'transition' }, passi: [] }, { nodo: { id: b, name: 'B', type: 'transition' }, passi: [] }],
});
const ids1 = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333'];
const ids2 = ['44444444-4444-4444-8444-444444444444', '55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'];

test('uno split ricompilato con id nuovi resta lo stesso workflow; le percentuali contano', () => {
  const wf = (ids, pa) => ({ name: '[AI1] Appuntamento Prenotato', steps: [split(ids[0], ids[1], ids[2], pa)], triggers: [] });
  assert.equal(sameCompiledWorkflow(wf(ids1, 50), wf(ids2, 50)), true);
  assert.equal(sameCompiledWorkflow(wf(ids1, 50), wf(ids2, 60)), false);
});

test('il riuso dei template salvati riconosce uno split con id nuovi; le percentuali contano', () => {
  const plan = { name: '[AI1] Appuntamento Prenotato', steps: [split(ids1[0], ids1[1], ids1[2])], triggers: [] };
  const prior = { id: 'w', name: plan.name, status: 'draft', riusato: true,
    save: { templates: chain([split(ids2[0], ids2[1], ids2[2])]), autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } };
  assert.equal(expectedReuseTemplates(plan, prior)[0].id, ids2[0]);
  plan.steps[0].attributes.extras.weightDistribution[ids1[1]] = 70;
  assert.throws(() => expectedReuseTemplates(plan, prior), /differ from current plan/);
});
