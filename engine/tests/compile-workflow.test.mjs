// stepIndex e coerenza fra passi e trigger: i due controlli che guardano il workflow
// intero invece del passo solo (controllaWorkflow in src/compile/compile.mjs), e la
// numerazione dei passi che chain() assegna come la UI (assegnaStepIndex in wf.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inv = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inv.location.id;
const { compilaCaso } = await import(join(ROOT, 'src/compile/casi-voce.mjs'));
const { assegnaStepIndex } = await import(join(ROOT, 'src/ghl/wf.mjs'));

const codice = (name) => ({ type: 'custom_code', name, code: 'output = { n: 1 };' });
const sms = (name, body = 'PROVA') => ({ type: 'sms', name, body });
const caso = (passi, trigger = { kind: 'contact_created' }) => compilaCaso({ voce: passi[0].type, tipo: 'azione', trigger, passi }, inv);
const ramo = (name, cond, steps) => ({ name, [cond]: '{{inv.tag}}', steps });

test('stepIndex: un contatore per tipo da 1, nell\'ordine del documento, anche dentro i rami', () => {
  const { templates, esito } = caso([
    codice('uno'),
    { type: 'task', name: 'compito', title: 'Richiama', body: 'Dettagli', assignTo: '{{inv.utente}}' },
    codice('due'),
    {
      type: 'if_else',
      name: 'Tag?',
      branches: [
        ramo('Si', 'hasTag', [codice('tre'), sms('ramo si')]),
        ramo('No', 'notHasTag', [codice('quattro')]),
      ],
    },
  ]);
  assert.deepEqual(esito.errors, []);
  const per = Object.fromEntries(templates.map((t) => [t.name, t.stepIndex]));
  assert.deepEqual([per.uno, per.due, per.tre, per.quattro], [1, 2, 3, 4]);
  assert.equal(per.compito, 1, 'task-notification ha il suo contatore');
  assert.equal(per['ramo si'], undefined, 'sms non e\' fra i tipi numerati dalla UI');
  assert.equal(per['Tag?'], undefined);
});

test('stepIndex: uno gia\' presente si tiene, i nuovi partono dal massimo', () => {
  const out = assegnaStepIndex([
    { id: 'a', type: 'custom_code' },
    { id: 'b', type: 'custom_code', stepIndex: 5 },
    { id: 'c', type: 'math_operation' },
    { id: 'd', type: 'slack_message', isMarketplaceAction: true },
  ]);
  assert.deepEqual(out.map((t) => t.stepIndex), [6, 5, 1, 1]);
});

test('variabili fra passi: un riferimento a un passo che c\'e\' e viene prima passa', () => {
  const { esito } = caso([codice('calcolo'), sms('usa', 'Totale {{custom_code.1.output.n}}')]);
  assert.deepEqual(esito.errors, []);
});

test('variabili fra passi: numero assente, passo dopo, ramo accanto sono errori bloccanti', () => {
  const assente = caso([codice('calcolo'), sms('usa', 'Totale {{custom_code.2.output.n}}')]);
  assert.ok(assente.esito.errors.some((e) => e.includes("il custom_code numero 2, che nel workflow non c'e'")), assente.esito.errors.join('\n'));
  assert.equal(assente.workflow, null);

  const dopo = caso([sms('usa', '{{custom_code.1.output.n}}'), codice('calcolo')]);
  assert.ok(dopo.esito.errors.some((e) => e.includes('non viene prima di questo passo')), dopo.esito.errors.join('\n'));

  const accanto = caso([{
    type: 'if_else',
    name: 'Tag?',
    branches: [
      ramo('Si', 'hasTag', [codice('calcolo')]),
      ramo('No', 'notHasTag', [sms('usa', '{{custom_code.1.output.n}}')]),
    ],
  }]);
  assert.ok(accanto.esito.errors.some((e) => e.includes('in un altro ramo')), accanto.esito.errors.join('\n'));
});

test('variabili fra passi: i prefissi che non sono tipi numerati non si controllano', () => {
  const { esito } = caso([sms('usa', 'Ciao {{contact.first_name}} {{inboundWebhookRequest.1.x}}')]);
  assert.deepEqual(esito.errors, []);
});

const attesaAppuntamento = { type: 'wait', name: 'prima', appointment: { when: 'before', value: 1, unit: 'days' }, ifPassed: 'next' };
const attesaFattura = { type: 'wait', name: 'dopo', overdue: { when: 'after', value: 1, unit: 'days' }, ifPassed: 'next' };

test('wait su appuntamento: senza un trigger di appuntamento e\' un errore bloccante', () => {
  for (const trigger of [{ kind: 'contact_created' }, { kind: 'task_added' }, undefined]) {
    const { esito, workflow } = caso([attesaAppuntamento, sms('dopo')], trigger);
    assert.ok(esito.errors.some((e) => e.includes('aspetta l\'appuntamento del trigger')), `${trigger?.kind}: ${esito.errors.join('\n')}`);
    assert.equal(workflow, null);
  }
  for (const trigger of [
    { kind: 'appointment', calendar: '{{inv.calendario}}', status: 'confirmed' },
    { kind: 'customer_appointment', calendar: '{{inv.calendario}}' },
  ]) {
    const { esito } = caso([attesaAppuntamento, sms('dopo')], trigger);
    assert.ok(!esito.errors.some((e) => e.includes('aspetta')), `${trigger.kind}: ${esito.errors.join('\n')}`);
  }
});

test('wait overdue: e\' la scadenza di una fattura, vuole il trigger invoice', () => {
  const task = caso([attesaFattura, sms('dopo')], { kind: 'task_added' });
  assert.ok(task.esito.errors.some((e) => e.includes('la fattura del trigger') && e.includes('Serve un trigger invoice')), task.esito.errors.join('\n'));
  const fattura = caso([attesaFattura, sms('dopo')], { kind: 'invoice', status: 'paid' });
  assert.deepEqual(fattura.esito.errors, []);
});

test('coerenza nel ramo: un wait su appuntamento annidato si controlla lo stesso', () => {
  const { esito } = caso([{
    type: 'if_else',
    name: 'Tag?',
    branches: [ramo('Si', 'hasTag', [attesaAppuntamento]), ramo('No', 'notHasTag', [sms('no')])],
  }]);
  assert.ok(esito.errors.some((e) => e.includes('aspetta l\'appuntamento del trigger')), esito.errors.join('\n'));
});

test('vincoli della sola UI (IVR, commenti): avviso, non errore', () => {
  const { esito, workflow } = caso([{ type: 'ivr_say', name: 'Saluto', message: 'Ciao', language: 'it-IT' }]);
  assert.ok(workflow, esito.errors.join('\n'));
  assert.ok(esito.warnings.some((w) => w.includes('ivr_incoming_call')), esito.warnings.join('\n'));
});

const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));

test('ctx: run e fratelli arrivano alle voci, add_to_workflow trova il fratello come [RUN] Nome', () => {
  const spec = (inventarioWorkflow) => [{
    client: 'fixture',
    run: 'A',
    workflows: [
      { name: 'Primo', trigger: { kind: 'contact_created' }, steps: [{ type: 'add_to_workflow', name: 'al secondo', workflow: 'Secondo' }] },
      { name: 'Secondo', trigger: { kind: 'contact_created' }, steps: [sms('ciao')] },
    ],
  }, { ...inv, workflowsPublic: inventarioWorkflow }, { fromName: 'F', fromEmail: 'f@example.invalid' }];

  const scritto = compile(...spec([
    { id: 'id-secondo', name: '[A] Secondo', status: 'draft' },
    { id: 'id-omonimo', name: 'Secondo', status: 'draft' },
  ]));
  assert.deepEqual(scritto.errors, []);
  assert.equal(scritto.plan[0].steps[0].attributes.workflow_id, 'id-secondo', 'il fratello col prefisso, non l\'omonimo del cliente');

  const primaScrittura = compile(...spec([{ id: 'id-omonimo', name: 'Secondo', status: 'draft' }]));
  assert.ok(primaScrittura.errors.some((e) => e.includes('non esiste ancora')), primaScrittura.errors.join('\n'));

  const giro = compile({
    client: 'fixture',
    run: 'A',
    workflows: [{ name: 'Primo', trigger: { kind: 'contact_created' }, steps: [{ type: 'add_to_workflow', name: 'giro', workflow: 'Primo' }] }],
  }, { ...inv, workflowsPublic: [{ id: 'id-primo', name: '[A] Primo', status: 'draft' }] }, { fromName: 'F', fromEmail: 'f@example.invalid' });
  assert.ok(giro.errors.some((e) => e.includes('verso se stesso')), giro.errors.join('\n'));
});
