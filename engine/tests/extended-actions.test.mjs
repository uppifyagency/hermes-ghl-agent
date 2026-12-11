import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventory = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
const golden = JSON.parse(readFileSync(join(ROOT, 'tests/golden/extended-actions.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inventory.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));

const spec = (steps) => ({
  client: 'fixture-client',
  run: 'EXTENDED',
  workflows: [{ name: 'Extended actions', steps }],
});

const compileSteps = (steps) => compile(spec(steps), inventory, {
  fromName: 'Fixture',
  fromEmail: 'fixture@example.invalid',
});

test('extended actions: compila i quattro adapter con id e involucro corretti', () => {
  const c = compileSteps([
    {
      type: 'update_contact_field',
      fields: [{ field: 'Destinazione', value: 'Roma' }],
    },
    { type: 'dnd_contact', mode: 'enable' },
    { type: 'contact_engagement_score', operator: 'Add', points: 3 },
    { type: 'generate_booking_link', calendar: 'consulenza spot' },
  ]);

  assert.deepEqual(c.errors, []);
  const steps = c.plan[0].steps;
  assert.deepEqual(steps.map((s) => s.type), [
    'update_contact_field',
    'dnd_contact',
    'contact_engagement_score',
    'calendars_generate_one_time_booking_link',
  ]);
  const normalized = steps.map((s) => ({
    type: s.type,
    workflowsActionType: s.workflowsActionType ?? null,
    attributes: s.attributes,
  }));
  assert.deepEqual({ name: c.plan[0].name, steps: normalized }, golden);
  assert.deepEqual(steps[0].attributes.fields, [{
    field: 'FkgPicCmS4nfzd7B4AdV',
    value: 'Roma',
    title: 'Destinazione',
    type: 'TEXT',
  }]);
  assert.deepEqual(steps[1].attributes, { type: 'dnd_contact', dnd_contact: 'enable' });
  assert.equal(steps[2].workflowsActionType, 'INTERNAL');
  assert.deepEqual(steps[2].attributes, { operator: 'Add', points: 3 });
  assert.equal(steps[3].workflowsActionType, 'INTERNAL');
  assert.deepEqual(steps[3].attributes, { calendarId: 'Fk6A7KfTygpa6AdzayhN' });
});

test('update_contact_field: campo mancante si ferma prima della rete', () => {
  const c = compileSteps([{ type: 'update_contact_field', fields: [] }]);
  assert.ok(c.errors.some((e) => /update_contact_field senza "fields"/.test(e)));
});

test('update_contact_field: checkbox vuoto si ferma prima della rete', () => {
  const c = compileSteps([{
    type: 'update_contact_field',
    fields: [{ field: 'Errore email rilevato', value: [] }],
  }]);
  assert.ok(c.errors.some((e) => /CHECKBOX: il valore e' una sola opzione/.test(e)), JSON.stringify(c.errors));
});

// Il campo a opzioni come lo restituisce discover: `options` presenti.
const conOpzioni = structuredClone(inventory);
conOpzioni.customFields.push(
  { id: 'OpzSingola0000000001', name: 'esito Offerta', dataType: 'SINGLE_OPTIONS', model: 'contact', options: ['Offerta Rifiutata', 'Contratto Firmato'] },
  { id: 'OpzCaselle0000000001', name: 'Interessi', dataType: 'CHECKBOX', model: 'contact', options: ['Uno', 'Due'] },
);
const compilaConOpzioni = (field, value) => compile(spec([{ type: 'update_contact_field', fields: [{ field, value }] }]), conOpzioni, {
  fromName: 'Fixture',
  fromEmail: 'fixture@example.invalid',
});

// Forma provata su test-location il 04/10/2026: l'array prende 400 dal validatore, la stringa passa.
for (const [field, value, atteso] of [
  ['esito Offerta', ['Contratto Firmato'], 'Contratto Firmato'],
  ['esito Offerta', 'Offerta Rifiutata', 'Offerta Rifiutata'],
  ['Interessi', ['Uno'], 'Uno'],
  ['Interessi', 'Due', 'Due'],
]) {
  test(`update_contact_field: ${JSON.stringify(value)} su ${field} esce come stringa`, () => {
    const c = compilaConOpzioni(field, value);
    assert.deepEqual(c.errors, []);
    assert.equal(c.plan[0].steps[0].attributes.fields[0].value, atteso);
  });
}

test('update_contact_field: due opzioni su SINGLE_OPTIONS si fermano', () => {
  const c = compilaConOpzioni('esito Offerta', ['Offerta Rifiutata', 'Contratto Firmato']);
  assert.equal(c.plan.length, 0);
  assert.ok(c.errors.some((e) => /SINGLE_OPTIONS: il valore e' una sola opzione/.test(e)), JSON.stringify(c.errors));
});

test('update_contact_field: un valore fuori dalle opzioni del campo si ferma', () => {
  const c = compilaConOpzioni('esito Offerta', ['Firmato']);
  assert.equal(c.plan.length, 0);
  assert.ok(c.errors.some((e) => /"Firmato" non e' fra le opzioni del campo \(Offerta Rifiutata, Contratto Firmato\)/.test(e)), JSON.stringify(c.errors));
});

test('dnd_contact: modalita specifica non ancora governata', () => {
  const c = compileSteps([{ type: 'dnd_contact', mode: 'enable_specific' }]);
  assert.ok(c.errors.some((e) => /dnd_contact con "mode" non governato/.test(e)));
});

test('contact_engagement_score: enum e punti sono chiusi', () => {
  const c = compileSteps([{ type: 'contact_engagement_score', operator: 'Multiply', points: 0 }]);
  assert.ok(c.errors.some((e) => /contact_engagement_score con operator non confermato/.test(e)));
});

test('generate_booking_link: calendario inesistente si ferma', () => {
  const c = compileSteps([{ type: 'generate_booking_link', calendar: 'Calendario inesistente' }]);
  assert.ok(c.errors.some((e) => /calendario "Calendario inesistente" non esiste/.test(e)));
});

test('opportunity custom fields: trigger, condizione, aggiornamento e data relativa', () => {
  const inv = structuredClone(inventory);
  inv.customFields.push(
    { id: 'OppCheckFixture0001', name: 'Check opportunita', dataType: 'CHECKBOX', model: 'opportunity', options: ['Pronto'] },
    { id: 'OppDateFixture0001', name: 'Data opportunita', dataType: 'DATE', model: 'opportunity' },
    { id: 'ContactCheckFixture1', name: 'Check contatto', dataType: 'CHECKBOX', model: 'contact', options: ['No'] },
  );
  const c = compile({
    client: 'fixture-client', run: 'OPP',
    workflows: [{
      name: 'Opportunity custom fields',
      trigger: { kind: 'opportunity_changed' },
      steps: [
        { type: 'find_opportunity', branches: [
          { when: 'found', steps: [{ type: 'if_else', branches: [
            { name: 'Pronto', conditions: [{ opportunityField: 'Check opportunita', operator: 'selected', value: 'Pronto' }], steps: [{ type: 'update_opportunity_field', field: 'Check opportunita', value: ['Pronto'] }] },
            { name: 'Non pronto', conditions: [{ opportunityField: 'Check opportunita', operator: 'not_selected', value: 'Pronto' }], steps: [{ type: 'event_start_date', opportunityField: 'Data opportunita' }] },
          ] }] },
          { when: 'not_found', steps: [] },
        ] },
      ],
    }],
  }, inv, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid' });
  assert.deepEqual(c.errors, []);
  assert.equal(c.plan[0].triggers[0].type, 'opportunity_changed');
  const router = c.plan[0].steps[0].percorsi[0].passi[0];
  const condition = router.rami[0].condizioni[0];
  assert.deepEqual({ type: condition.conditionType, subType: condition.conditionSubType, operator: condition.conditionOperator, value: condition.conditionValue }, {
    type: 'opportunities', subType: 'OppCheckFixture0001', operator: 'index-of-true', value: ['Pronto'],
  });
  assert.equal(router.rami[0].passi[0].attributes.__customInputFields__[0].filterField, 'custom_fields.OppCheckFixture0001');
  assert.equal(router.rami[1].passi[0].attributes.value, '{{opportunity.custom_fields.OppDateFixture0001}}');
});

test('opportunity custom fields: campo o valore mancante si ferma prima della rete', () => {
  const inv = structuredClone(inventory);
  inv.customFields.push({ id: 'OppCheckFixture0002', name: 'Check opportunita 2', dataType: 'CHECKBOX', model: 'opportunity', options: ['Pronto'] });
  const missing = compileSteps([{ type: 'update_opportunity_field', value: ['Pronto'] }]);
  assert.ok(missing.errors.some((e) => /update_opportunity_field senza "field"/.test(e)));
  const wrong = compile(spec([{ type: 'update_opportunity_field', field: 'Check opportunita 2', value: ['Errato'] }]), inv, {
    fromName: 'Fixture', fromEmail: 'fixture@example.invalid',
  });
  assert.ok(wrong.errors.some((e) => /non e' fra le opzioni/.test(e)), JSON.stringify(wrong.errors));
});

test('wait_condition: puo aspettare un checkbox dell opportunita con timeout', () => {
  const inv = structuredClone(inventory);
  inv.customFields.push({ id: 'OppWaitFixture0001', name: 'Check attesa', dataType: 'CHECKBOX', model: 'opportunity', options: ['Pronto'] });
  const c = compile(spec([{
    type: 'wait_condition', opportunityField: 'Check attesa', operator: 'selected', value: 'Pronto',
    timeout: { value: 3, unit: 'days' },
    branches: [
      { when: 'met', steps: [{ type: 'add_notes', body: 'ok' }] },
      { when: 'timeout', steps: [{ type: 'add_notes', body: 'timeout' }] },
    ],
  }]), inv, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid' });
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.plan[0].steps[0].attributes.condition.branches[0].segments[0].conditions[0], {
    conditionType: 'opportunities', conditionSubType: 'OppWaitFixture0001', conditionOperator: 'index-of-true', conditionValue: ['Pronto'], isWait: true,
  });
  assert.ok(c.manual.some((x) => x.includes('NON VERIFICATO') && x.includes('"Check attesa"')), JSON.stringify(c.manual));
});

test('wait_condition su campo custom del contatto: id nudo e scelta singola come la UI', () => {
  // Forma catturata dalla UI: knowledge/azioni/condizione-campo-custom.md (02/12/2026).
  const inv = structuredClone(inventory);
  inv.customFields.push({ id: 'ContWaitFixture001', name: 'Scopo attesa', dataType: 'SINGLE_OPTIONS', model: 'contact', options: ['investire', 'vendere'] });
  inv.customFields.push({ id: 'ContWaitFixture002', name: 'Testo attesa', dataType: 'TEXT', model: 'contact' });
  const attesa = (cond) => compile(spec([{
    type: 'wait_condition', ...cond, timeout: { value: 3, unit: 'days' },
    branches: [
      { when: 'met', steps: [{ type: 'add_notes', body: 'ok' }] },
      { when: 'timeout', steps: [{ type: 'add_notes', body: 'timeout' }] },
    ],
  }]), inv, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid' });
  const condizione = (c) => (assert.deepEqual(c.errors, []), c.plan[0].steps[0].attributes.condition.branches[0].segments[0].conditions[0]);
  assert.deepEqual(condizione(attesa({ contactField: 'Scopo attesa', operator: 'not_selected', value: 'investire' })), {
    conditionType: 'contact_detail', conditionSubType: 'ContWaitFixture001', conditionOperator: '!=', conditionValue: 'investire', isWait: true,
  });
  assert.deepEqual(condizione(attesa({ contactField: 'Testo attesa', operator: 'has_value' })), {
    conditionType: 'contact_detail', conditionSubType: 'ContWaitFixture002', conditionOperator: 'has_value', conditionValue: undefined, isWait: true,
  });
  const due = attesa({ contactField: 'Scopo attesa', operator: 'selected', value: ['investire', 'vendere'] });
  assert.ok(due.errors.some((e) => /scelta singola vuole un solo valore/.test(e)), JSON.stringify(due.errors));
  const vuoto = attesa({ contactField: 'Testo attesa', operator: '==', value: '' });
  assert.ok(vuoto.errors.some((e) => /senza "value"/.test(e)), JSON.stringify(vuoto.errors));
});
