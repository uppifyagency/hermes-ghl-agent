// Il registro delle voci del compilatore (src/compile/registro.mjs): i controlli che
// impediscono a due famiglie di pestarsi, e il controllo di rilettura per voce.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inventario.location.id;
const {
  costruisciRegistro, controllaRilettura, controllaRiletturaTrigger, copertura, nomiAzioni, vociAzioni, voceAzione,
} = await import(join(ROOT, 'src/compile/registro.mjs'));
const { COMPILATORE } = await import(join(ROOT, 'scripts/parita-askai.mjs'));
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));

const voce = (spec, extra = {}) => ({ spec, ghl: [spec], requisiti: () => null, compila: () => ({}), ...extra });

test('registro: lo stesso nome in due moduli ferma il caricamento e nomina i due file', () => {
  assert.throws(
    () => costruisciRegistro([['azioni/a.mjs', { azioni: [voce('x')] }], ['azioni/b.mjs', { azioni: [voce('y', { alias: ['x'] })] }]]),
    /"x" e' dichiarato due volte, in azioni\/a\.mjs e in azioni\/b\.mjs/,
  );
});

test('registro: un\'azione senza requisiti (regola 7) o con un campo ignoto non si carica', () => {
  const { requisiti, ...senza } = voce('x');
  assert.throws(() => costruisciRegistro([['azioni/a.mjs', { azioni: [senza] }]]), /senza requisiti\(\)/);
  assert.doesNotThrow(() => costruisciRegistro([['azioni/a.mjs', { azioni: [{ ...senza, senzaRequisiti: 'nessun campo' }] }]]));
  assert.throws(() => costruisciRegistro([['azioni/a.mjs', { azioni: [voce('x', { requisito: () => null })] }]]), /campi non previsti requisito/);
});

test('registro: le voci gia\' coperte ci sono tutte, con i loro alias', () => {
  for (const nome of ['email', 'sms', 'wait', 'task', 'task-notification', 'internal_notification', 'assign_user',
    'assign_opportunity', 'assign_contact', 'goal', 'workflow_goal', 'if_else', 'create_opportunity', 'update_opportunity',
    'add_contact_tag', 'remove_contact_tag', 'update_contact_field', 'dnd_contact', 'contact_engagement_score',
    'generate_booking_link', 'add_notes', 'custom_code', 'webhook', 'remove_from_workflow']) {
    assert.ok(nomiAzioni().has(nome), nome);
  }
  assert.equal(voceAzione('assign_user'), voceAzione('assign_opportunity'));
});

test('registro: copertura() contiene ogni tipo che parita-askai dichiara coperto', () => {
  const c = copertura();
  for (const tipo of Object.keys(COMPILATORE.action).filter((t) => t !== 'if_else')) assert.ok(c.action[tipo], `azione ${tipo}`);
  for (const tipo of Object.keys(COMPILATORE.trigger)) assert.ok(c.trigger[tipo], `trigger ${tipo}`);
});

test('registro: ogni voce azione dichiara il tipo GHL che produce', () => {
  for (const v of vociAzioni()) assert.ok(v.ghl.length > 0, `${v.spec} (${v.file}) senza ghl`);
});

test('rilettura: vede un attributo sparito, un tipo riscritto e un involucro perso', () => {
  const mandato = { id: 'a', type: 'internal_update_opportunity', name: 'x', workflowsActionType: 'INTERNAL', attributes: { status: 'won', allowBackward: false } };
  assert.deepEqual(controllaRilettura(mandato, structuredClone(mandato)), []);
  const riletto = { ...structuredClone(mandato), type: 'internal_update_opportunity', workflowsActionType: undefined, attributes: { allowBackward: false } };
  const problemi = controllaRilettura(mandato, riletto);
  assert.ok(problemi.some((p) => p.includes('attributes.status sparito')));
  assert.ok(problemi.some((p) => p.includes('workflowsActionType INTERNAL')));
  assert.ok(controllaRilettura(mandato, null)[0].includes('assente'));
});

test('rilettura trigger: una condizione con un valore diverso non passa', () => {
  const t = { type: 'contact_tag', conditions: [{ field: 'tagsAdded', operator: 'index-of-true', value: 'x' }] };
  assert.deepEqual(controllaRiletturaTrigger(t, structuredClone(t)), []);
  const altro = structuredClone(t);
  altro.conditions[0].value = 'y';
  assert.equal(controllaRiletturaTrigger(t, altro).length, 1);
});

test('trigger di fase: porta gli id di pipeline e fase, non i nomi', () => {
  const p = inventario.pipelines[0];
  const c = compile({
    client: 'fixture', run: 'R',
    workflows: [{ name: 'w', trigger: { kind: 'pipeline_stage_entered', pipeline: p.name, stage: p.stages[1].name }, steps: [{ type: 'sms', body: 'x' }] }],
  }, inventario, { fromName: 'F', fromEmail: 'f@example.invalid' });
  assert.deepEqual(c.errors, []);
  const cond = Object.fromEntries(c.plan[0].triggers[0].conditions.map((x) => [x.field, x.value]));
  assert.equal(cond['opportunity.pipelineId'], p.id);
  assert.equal(cond['opportunity.pipelineStageId'], p.stages[1].id);
});

test('trigger form: "form" per nome si risolve in id; un nome che non esiste e\' un errore', () => {
  const inv = { ...inventario, forms: [{ id: 'FormFixture0000000001', name: 'Contatti' }] };
  const spec = (trigger) => ({ client: 'fixture', run: 'R', workflows: [{ name: 'w', trigger, steps: [{ type: 'sms', body: 'x' }] }] });
  const ok = compile(spec({ kind: 'form_submitted', form: 'contatti' }), inv, { fromName: 'F', fromEmail: 'f@example.invalid' });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.plan[0].triggers[0].conditions[0].value, 'FormFixture0000000001');
  const no = compile(spec({ kind: 'form_submitted', form: 'Inesistente' }), inv, { fromName: 'F', fromEmail: 'f@example.invalid' });
  assert.ok(no.errors.some((e) => e.includes('modulo "Inesistente" non esiste')));
});
