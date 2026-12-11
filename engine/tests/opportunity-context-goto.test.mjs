import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.GHL_LOCATION_ID = 'fixture-location';
const inventory = JSON.parse(readFileSync('tests/fixtures/inventory.json', 'utf8'));
inventory.customFields.push({ id: 'PracticeNote', name: 'Nota pratica', dataType: 'TEXT', model: 'opportunity' });
const { compile, controllaWorkflow } = await import('../src/compile/compile.mjs');
const { chain } = await import('../src/ghl/wf.mjs');
const { erroriContestoOpportunita } = await import('../src/compile/trigger/contesto-opportunita.mjs');

const note = (name) => ({ type: 'add_notes', name, body: 'Nota' });
const jump = (to, name = 'Salta') => ({ type: 'goto', to, name });
const pause = { type: 'wait', name: 'Pausa', value: 1, unit: 'days' };
const find = (found, notFound, name = 'Seleziona') => ({
  type: 'find_opportunity', name,
  branches: [{ when: 'found', steps: found }, { when: 'not_found', steps: notFound }],
});
const split = (first, second, name = 'Divisione') => ({
  type: 'workflow_split', name,
  branches: [{ name: 'A', percent: 50, steps: first }, { name: 'B', percent: 50, steps: second }],
});
const run = (kind, steps) => compile({
  client: 'fixture', run: 'R1', workflows: [{ name: 'w', trigger: typeof kind === 'string' ? { kind } : kind, steps }],
}, inventory, { fromName: 'F', fromEmail: 'f@example.invalid' });
const updates = [
  { type: 'update_opportunity', status: 'won' },
  { type: 'update_opportunity_field', field: 'Nota pratica', value: 'A' },
  { type: 'update_opportunity_custom_field', field: 'Nota pratica', value: 'A' },
].map((s) => ({ ...s, name: 'Selected update' }));

const bypasses = [
  ['direct update', (u) => find([u], [jump(u.name)])],
  ['intermediate note and next', (u) => find([note('Shared entry'), u], [jump('Shared entry')])],
  ['chained goto', (u) => find([u, pause, jump(u.name, 'Bridge')], [jump('Bridge')])],
  ['found transition', (u) => find([u], [jump('Opportunity Found')])],
  ['router entry', (u) => find([{
    type: 'if_else', name: 'Shared router', branches: [
      { name: 'Tagged', conditions: [{ tag: inventory.tags[0] }], steps: [u] },
      { name: 'Other', conditions: [{ notTag: inventory.tags[0] }], steps: [note('Other branch')] },
    ],
  }], [jump('Shared router')])],
  ['split entry and sibling join', (u) => find([
    split([u], [jump(u.name)], 'Shared split'),
  ], [jump('Shared split')])],
  ['wait condition entry', (u) => find([{
    type: 'wait_condition', name: 'Shared wait', tag: inventory.tags[0],
    timeout: { value: 1, unit: 'days' },
    branches: [{ when: 'met', steps: [u] }, { when: 'timeout', steps: [note('Timeout')] }],
  }], [jump('Shared wait')])],
  ['loop with wait', (u) => find([
    note('Loop entry'), u, pause, jump('Loop entry'),
  ], [jump('Loop entry')])],
];

for (const update of updates) {
  for (const kind of ['manual', 'opportunity_changed']) {
    for (const [shape, build] of bypasses) {
      test(`R1 ${kind} ${update.type}: rejects ${shape}`, () => {
        const result = run(kind, [build(update)]);
        // On RED this also records the real resolved goto edges, rather than
        // assuming that a textual target was actually reachable after lowering.
        const graph = result.plan[0] ? chain(result.plan[0].steps) : [];
        const edges = graph.filter((s) => s.type === 'goto').map((s) => ({
          from: s.name, to: graph.find((t) => t.id === s.attributes.targetNodeId)?.name,
        }));
        assert.equal(result.plan.length, 0, JSON.stringify({
          outcome: result.workflowResults[0].outcome, errors: result.errors, edges,
        }));
        assert.equal(result.workflowResults[0].applicable, false);
        assert.equal(result.workflowResults[0].outcome, 'blocked');
        assert.ok(result.errors.some((e) => /senza opportunita nel contesto/.test(e)), result.errors.join('\n'));
        for (const error of result.workflowResults[0].errors) assert.ok(result.errors.includes(error));
      });
    }
  }

  test(`R1 ${update.type}: a jump to a new Find establishes selection`, () => {
    for (const kind of ['manual', 'opportunity_changed']) {
      const result = run(kind, [find([
        find([update], [note('No match')], 'Reselect'),
      ], [jump('Reselect')])]);
      assert.deepEqual(result.errors, []);
      const graph = chain(result.plan[0].steps);
      const target = graph.find((s) => s.id === graph.find((s) => s.type === 'goto').attributes.targetNodeId);
      assert.equal(target.type, 'find_opportunity');
      assert.equal(target.name, 'Reselect');
      assert.equal(graph.filter((s) => s.type === 'find_opportunity').length, 2, 'only the two explicit selections');
    }
  });

  test(`R1 ${update.type}: found selection survives a loop and Create`, () => {
    const pipeline = inventory.pipelines[0];
    const result = run('manual', [find([
      { type: 'internal_create_opportunity', pipeline: pipeline.name, stage: pipeline.stages[0].name },
      update, pause, jump(update.name),
    ], [note('No match')])]);
    assert.deepEqual(result.errors, []);
    assert.equal(chain(result.plan[0].steps).filter((s) => s.type === 'find_opportunity').length, 1);
  });

  test(`R1 ${update.type}: event context survives joins and cycles without Find`, () => {
    const result = run('opportunity_changed', [split([
      note('Shared event entry'), update, pause, jump('Shared event entry'),
    ], [jump('Shared event entry')])]);
    assert.deepEqual(result.errors, []);
    const steps = result.plan[0].steps;
    const templates = chain(steps);
    assert.equal(templates.some((s) => s.type === 'find_opportunity'), false);
    const before = structuredClone({ steps, templates });
    // The same cyclic artifact is safe for an event, unsafe for a manual entry.
    // Repeated validation must terminate and leave the plan/templates unchanged.
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(erroriContestoOpportunita(steps, { triggerKind: 'opportunity_changed', templates }), []);
      assert.deepEqual(erroriContestoOpportunita(steps, { triggerKind: 'opportunity_changed' }), []);
      const errors = erroriContestoOpportunita(steps, { triggerKind: 'manual', templates });
      assert.equal(errors.length, 1);
      const failures = [];
      controllaWorkflow({ name: 'w', trigger: { kind: 'opportunity_changed' } }, steps,
        result.plan[0].triggers[0], { fail: (e) => failures.push(e), warn() {} });
      assert.deepEqual(failures, []);
    }
    assert.deepEqual({ steps, templates }, before);
  });
}

test('R1: a not_found jump to shared notes without Update remains valid', () => {
  const result = run('manual', [find([note('Shared note')], [jump('Shared note')])]);
  assert.deepEqual(result.errors, []);
  const graph = chain(result.plan[0].steps);
  assert.equal(graph.find((s) => s.type === 'goto').attributes.targetNodeId,
    graph.find((s) => s.name === 'Shared note').id);
});

const sullaPratica = (name, conditions) => ({
  type: 'if_else', name, branches: [
    { name: 'Si', conditions, steps: [note(`${name} si`)] },
    { name: 'No', conditions: [{ notTag: inventory.tags[0] }], steps: [] },
  ],
});
const condizioniPratica = [
  ['stato', [{ opportunityStatus: 'open' }]],
  ['fase', [{ pipeline: 'Gestione Lead Commerciali', stage: 'Nuovo lead' }]],
];
const risposta = { kind: 'customer_reply', any: true };
const rigaPratica = (result) => result.manual.filter((r) => r.includes('NON VERIFICATO') && r.includes('due opportunita'));

for (const [cosa, conditions] of condizioniPratica) {
  for (const trigger of [{ kind: 'customer_reply', any: true }, { kind: 'appointment', anyCalendar: true, status: 'confirmed' }, { kind: 'inbound_webhook' }]) {
    test(`D2 ${trigger.kind}: if_else su ${cosa} senza pratica in contesto compila e va in checklist come NON VERIFICATO`, () => {
      const result = run(trigger, [sullaPratica('Controlla pratica', conditions)]);
      assert.deepEqual(result.errors, []);
      assert.equal(result.workflowResults[0].applicable, true);
      const righe = rigaPratica(result);
      assert.equal(righe.length, 1, result.manual.join('\n'));
      assert.match(righe[0], /"w".*"Controlla pratica"/);
      assert.match(righe[0], new RegExp(cosa));
    });
  }

  test(`D2 ${cosa}: dopo una creazione la pratica non e' selezionata, la riga c'e'`, () => {
    const result = run(risposta, [
      { type: 'create_opportunity', name: 'Crea', pipeline: 'Gestione Lead Commerciali', stage: 'Nuovo lead', status: 'open' },
      sullaPratica('Dopo la creazione', conditions),
    ]);
    assert.equal(rigaPratica(result).length, 1, `${result.errors.join('\n')}\n${result.manual.join('\n')}`);
  });

  test(`D2 ${cosa}: con la pratica dal trigger o dal ramo found nessuna riga`, () => {
    assert.deepEqual(rigaPratica(run('opportunity_changed', [sullaPratica('Dal trigger', conditions)])), []);
    const trovata = run(risposta, [find([sullaPratica('Nel found', conditions)], [note('Nessuna')])]);
    assert.deepEqual(trovata.errors, []);
    assert.deepEqual(rigaPratica(trovata), []);
  });
}

test('D2: una condizione su un tag non nomina la pratica', () => {
  const result = run(risposta, [sullaPratica('Solo tag', [{ tag: inventory.tags[0] }])]);
  assert.deepEqual(rigaPratica(result), []);
});
