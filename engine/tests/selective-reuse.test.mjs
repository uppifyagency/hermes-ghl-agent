import test from 'node:test';
import assert from 'node:assert/strict';
process.env.GHL_LOCATION_ID = 'fixture-location';
const { revisionaReadback, expectedReuseTemplates } = await import('../src/run/review.mjs');
const { chain } = await import('../src/ghl/wf.mjs');

const oldIds = ['9a77c834-a1e3-47c6-aa8e-f57e2024ee12', '6366045e-e1c6-433f-8544-9b72fa9cc1bc'];
const newIds = ['0c8af01b-ffd5-49a5-b495-c9039bc40eb6', '45bce548-4632-428f-a332-cb32b71ef4f7'];
function fixture() {
  const steps = ids => [
    { id: ids[0], type: 'sms', name: 'Thanks', attributes: { body: 'Thank you', attachments: [] } },
    { id: ids[1], type: 'wait', name: 'Wait', attributes: { value: 3, unit: 'days' } },
  ];
  const plan = { name: '[AI1] Nuova Richiesta', steps: steps(newIds), triggers: [] };
  const templates = chain(steps(oldIds));
  const prior = { id: 'workflow-id', name: plan.name, status: 'draft', riusato: true,
    save: { templates, autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } };
  const live = { name: plan.name, allowMultiple: true, allowMultipleOpportunity: true, workflowData: { templates: structuredClone(templates) } };
  return { plan, prior, live };
}
const read = (f, triggers = [], validate = { ok: true }) => revisionaReadback(f.plan, f.prior, f.live, triggers, { validate });

test('selective reuse checks the actual saved IDs and unchanged fields against live readback', () => {
  const f = fixture();
  assert.equal(read(f).ok, true);
  assert.equal(expectedReuseTemplates(f.plan, f.prior)[0].id, oldIds[0]);
  assert.equal(f.plan.steps[0].id, newIds[0]);
  const fresh = revisionaReadback(f.plan, { ...f.prior, riusato: false }, f.live, [], { validate: { ok: true } });
  assert.equal(fresh.ok, false);
  assert.ok(fresh.differenze.some(d => d.percorso === 'steps[0].id'));
});

test('a workflow written before the settings were on is not conformant: the review names each setting', () => {
  const f = fixture();
  delete f.live.allowMultiple;
  f.live.allowMultipleOpportunity = false;
  const esito = read(f);
  assert.equal(esito.ok, false);
  assert.deepEqual(esito.differenze.map(d => d.percorso), ['allowMultiple', 'allowMultipleOpportunity']);
});

test('saved payload must match the current plan semantics before IDs can be reused', () => {
  for (const change of [
    f => { f.plan.steps[0].attributes.body = 'Changed'; },
    f => { f.plan.steps[1].attributes.value = 4; },
    f => { f.prior.save.templates[1].parentKey = null; },
    f => { f.prior.save.templates[0].next = oldIds[0]; },
    f => { f.prior.save.templates[0].name = 'Changed'; },
    f => { delete f.prior.save.templates; },
    f => { f.prior.save.commit.ok = false; },
  ]) {
    const f = fixture(); change(f);
    assert.equal(read(f).ok, false);
  }
});

test('live node replacement, rewiring, disabled steps, changed fields and extra triggers stay rejected', () => {
  for (const change of [
    f => { f.live.workflowData.templates[0].id = newIds[0]; },
    f => { f.live.workflowData.templates[0].attributes.body = 'Changed'; },
    f => { f.live.workflowData.templates[0].next = oldIds[0]; },
    f => { f.live.workflowData.templates[1].parentKey = null; },
    f => { f.live.workflowData.templates[0].active = false; },
    f => { f.live.workflowData.templates[0].deleted = true; },
  ]) {
    const f = fixture(); change(f);
    assert.equal(read(f).ok, false);
  }
  assert.equal(read(fixture(), [{ type: 'unexpected' }]).ok, false);
  assert.equal(read(fixture(), [], { ok: false }).ok, false);
});

test('semantic body and asset UUIDs equal to generated node IDs are always literal', () => {
  for (const field of ['body', 'html', 'subject', 'userId', 'pipeline_id', 'tagId']) {
    const f = fixture();
    f.plan.steps[0].attributes[field] = newIds[0];
    f.prior.save.templates[0].attributes[field] = oldIds[0];
    f.live.workflowData.templates[0].attributes[field] = oldIds[0];
    assert.equal(read(f).ok, false, field);
    f.plan.steps[0].attributes[field] = oldIds[0];
    assert.equal(read(f).ok, true, `${field} unchanged literally`);
  }
});

test('router branch aliases and wait transitions preserve the saved graph identity', () => {
  const branchIds = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
  const newBranchIds = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
  function steps(ids, branches, kind) {
    if (kind === 'router') return [{ id: ids[0], type: 'router', name: 'Choose', nomeCondizione: 'Choose', nomeRamoNessuno: 'None',
      rami: branches.map((id, i) => ({ id, nome: `Branch ${i}`, passi: [],
        segmenti: [{ id: `${i}segment`, operator: 'and', conditions: [{ id: `${i}condition`, field: 'tags', operator: 'contains', value: 'tag-real-id' }] }] })) }];
    return [{ id: ids[0], type: 'wait', name: 'Wait reply',
      attributes: { transitions: branches.map(id => ({ id, name: 'Next' })) },
      percorsi: branches.map(id => ({ nodo: { id, type: 'transition', name: 'Next', attributes: { type: 'wait_timeout' } }, passi: [] })) }];
  }
  for (const kind of ['router', 'wait']) {
    const f = fixture();
    f.plan.steps = steps(newIds, newBranchIds, kind);
    f.prior.save.templates = chain(steps(oldIds, branchIds, kind));
    f.live.workflowData.templates = structuredClone(f.prior.save.templates);
    assert.equal(read(f).ok, true, kind);
    f.live.workflowData.templates[1].id = newBranchIds[0];
    assert.equal(read(f).ok, false, `${kind}: changed saved node`);
  }
});

test("ids the compiler regenerates on every compile do not block reuse; their values still do", () => {
  const steps = (ids, op, exit) => [
    { id: ids[0], type: "math_operation", name: "Calcola", attributes: { field: "contact.x", operators: [{ operator: "add", value: 3, __id: op }] } },
    { id: ids[1], type: "wait", name: "Attendi", attributes: { value: 3, unit: "days", exits: [{ name: "met", id: exit }] } },
  ];
  const plan = { name: "[AI1] Revisione Conforme", steps: steps(newIds, "c30a8f69-071c-4678-82ac-82f4608b52cf", "11111111-2222-4333-8444-555555555555"), triggers: [] };
  const prior = { id: "workflow-id", name: plan.name, status: "draft", riusato: true,
    save: { templates: chain(steps(oldIds, "9e01ec59-e7ad-4d93-ad56-c1951c27d5b5", "66666666-7777-4888-8999-aaaaaaaaaaaa")),
      autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } };
  assert.equal(expectedReuseTemplates(plan, prior)[0].attributes.operators[0].__id, "9e01ec59-e7ad-4d93-ad56-c1951c27d5b5");
  plan.steps[0].attributes.operators[0].value = 4;
  assert.throws(() => expectedReuseTemplates(plan, prior), /differ from current plan/);
});
