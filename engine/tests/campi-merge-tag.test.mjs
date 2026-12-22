// I campi custom nei testi liberi: [[CAMPO: nome]] diventa il merge tag con la chiave letta
// dall'inventario, e un {{contact|opportunity.x}} che la location non conosce e' un errore.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const vecchio = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = vecchio.location.id;
const { compile, preflightSpec } = await import(join(ROOT, 'src/compile/compile.mjs'));
const { previewSetupInventory } = await import(join(ROOT, 'src/run/setup-preview.mjs'));
const { buchiDelPiano } = await import(join(ROOT, 'src/compile/buchi.mjs'));
const { previewText } = await import(join(ROOT, 'src/run/preview.mjs'));

// L'inventario come lo scrive la discovery di oggi: fieldKey su ogni campo e gli standard letti.
const nuovo = {
  ...structuredClone(vecchio),
  customFields: [
    ...vecchio.customFields.map((f) => ({ ...f, fieldKey: `${f.model}.${f.name.toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/ /g, '_')}` })),
    { id: 'fld-indirizzo', name: 'Indirizzo di partenza', dataType: 'TEXT', model: 'opportunity', fieldKey: 'opportunity.indirizzo_di_partenza' },
  ],
  standardFields: {
    contact: ['first_name', 'last_name', 'email', 'phone'],
    opportunity: ['name', 'monetary_value'],
  },
};

const spec = (body, setup = {}) => ({
  client: 'Fixture', run: 'CMP', source_doc: 'fixture', setup,
  workflows: [{ name: 'Conferma ritiro', source_section: 'fixture', trigger: { kind: 'contact_created' },
    steps: [{ type: 'sms', name: 'Conferma', body }] }],
  manual_checklist: [], open_questions: [],
});
const compila = (s, inv = nuovo, opzioni = {}) => compile(s, inv, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid', ...opzioni });
const corpo = (c) => JSON.stringify(c.plan[0]?.steps ?? []);

test('un campo esistente diventa il merge tag con la chiave dell inventario', () => {
  const c = compila(spec('Ritiro in [[CAMPO: Indirizzo di partenza]], ciao {{contact.first_name}}'));
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.warnings, []);
  assert.ok(corpo(c).includes('Ritiro in {{opportunity.indirizzo_di_partenza}}, ciao {{contact.first_name}}'), corpo(c));
  assert.ok(!corpo(c).includes('[[CAMPO'));
});

test('il campo si cita anche per id, e il nome ignora maiuscole e spazi ai bordi', () => {
  const c = compila(spec('[[CAMPO:  indirizzo DI partenza ]] e [[CAMPO: fld-indirizzo]]'));
  assert.deepEqual(c.errors, []);
  assert.ok(corpo(c).includes('{{opportunity.indirizzo_di_partenza}} e {{opportunity.indirizzo_di_partenza}}'), corpo(c));
});

test('un nome su due modelli e ambiguo, nomina chiavi e id; per id si risolve', () => {
  const nicodemo = { ...nuovo, customFields: [...nuovo.customFields,
    { id: 'FkXJGGqSTw5AN6JSQqfD', name: 'Codice venditore', dataType: 'TEXT', model: 'opportunity', fieldKey: 'opportunity.codice_venditore' },
    { id: 'FkTP4fQ6SuAZjxgJ9ciW', name: 'codice venditore', dataType: 'TEXT', model: 'contact', fieldKey: 'contact.codice_venditore' }] };
  const ambiguo = compila(spec('Il tuo codice: [[CAMPO: codice venditore]]'), nicodemo);
  assert.equal(ambiguo.errors.length, 1, ambiguo.errors.join('\n'));
  assert.match(ambiguo.errors[0], /campo "codice venditore" ambiguo.*opportunity\.codice_venditore \(id FkXJGGqSTw5AN6JSQqfD\).*contact\.codice_venditore \(id FkTP4fQ6SuAZjxgJ9ciW\).*\[\[CAMPO: <id>\]\]/);
  const perId = compila(spec('Il tuo codice: [[CAMPO: FkTP4fQ6SuAZjxgJ9ciW]]'), nicodemo);
  assert.deepEqual(perId.errors, []);
  assert.ok(corpo(perId).includes('Il tuo codice: {{contact.codice_venditore}}'), corpo(perId));
});

test('un campo del setup omonimo di uno esistente non scrive un id che non ha', () => {
  const conSetup = { ...nuovo, customFields: [...nuovo.customFields,
    { id: 'planned:custom_field:0123456789abcdef', name: 'Destinazione', model: 'opportunity', previewOnly: true }] };
  const c = compila(spec('[[CAMPO: Destinazione]]'), conSetup);
  assert.match(c.errors.join('\n'), /campo "Destinazione" ambiguo.*\(dal setup, senza id prima dell'apply\)/);
  assert.doesNotMatch(c.errors.join('\n'), /undefined|planned:/);
});

test('un nome inesistente e un errore che propone i nomi vicini', () => {
  const c = compila(spec('Ritiro in [[CAMPO: Indirizzo partenza]]'));
  assert.equal(c.plan.length, 0);
  assert.equal(c.errors.length, 1, c.errors.join('\n'));
  assert.match(c.errors[0], /"Conferma ritiro" — passo "Conferma": campo "Indirizzo partenza" non esiste sulla location\. Nomi vicini: "Indirizzo di partenza"/);
});

test('un campo del setup di questa run resta un riferimento in dry-run, senza errori ne buchi', () => {
  const s = spec('Ci vediamo in [[CAMPO: Punto di imbarco]]', { custom_fields: [{ name: 'Punto di imbarco', model: 'opportunity', dataType: 'TEXT' }] });
  const c = compila(s, previewSetupInventory(s, nuovo).inventory);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.warnings, []);
  assert.ok(corpo(c).includes('Ci vediamo in [[CAMPO: Punto di imbarco]]'), corpo(c));
  assert.deepEqual(buchiDelPiano(c.plan), []);
  assert.match(previewText({ ...c, run: 'CMP' }), /## Campi risolti all'apply\n\n- \[\[CAMPO: Punto di imbarco\]\]/);
});

test('dopo il setup e la rilettura lo stesso campo diventa il merge tag', () => {
  const s = spec('Ci vediamo in [[CAMPO: Punto di imbarco]]', { custom_fields: [{ name: 'Punto di imbarco', model: 'opportunity', dataType: 'TEXT' }] });
  const dopoSetup = { ...nuovo, customFields: [...nuovo.customFields,
    { id: 'fld-imbarco', name: 'Punto di imbarco', dataType: 'TEXT', model: 'opportunity', fieldKey: 'opportunity.punto_di_imbarco' }] };
  const c = compila(s, dopoSetup);
  assert.deepEqual(c.errors, []);
  assert.ok(corpo(c).includes('Ci vediamo in {{opportunity.punto_di_imbarco}}'), corpo(c));
});

test('un merge tag grezzo che la location non conosce e un errore', () => {
  const c = compila(spec('Valore {{opportunity.inventato}}'));
  assert.equal(c.plan.length, 0);
  assert.match(c.errors.join('\n'), /\{\{opportunity\.inventato\}\} non e' un campo della location ne' uno standard opportunity\. Per un campo custom scrivi \[\[CAMPO: <nome esatto del campo>\]\]/);
});

test('un merge tag grezzo del modello sbagliato nomina il campo giusto', () => {
  const c = compila(spec('Arrivo a {{opportunity.destinazione}}'));
  assert.match(c.errors.join('\n'), /Il campo "Destinazione" e' contact: scrivi \[\[CAMPO: Destinazione\]\]/);
});

test('standard letti dalla location, il nome del contatto e le chiavi vere passano', () => {
  const c = compila(spec('{{contact.first_name}} {{contact.name}} {{opportunity.monetary_value}} {{opportunity.note_trattativa}} {{appointment.start_time}}'));
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.warnings, []);
});

test('su un inventario senza fieldKey ne standard i grezzi diventano un solo avviso, non un errore', () => {
  const c = compila(spec('{{contact.first_name}} {{opportunity.destinazione}} {{contact.name}}'), vecchio);
  assert.deepEqual(c.errors, []);
  assert.equal(c.plan.length, 1);
  assert.deepEqual(c.workflowResults[0].warnings, []);
  assert.deepEqual(c.warnings.filter((w) => w.startsWith('merge tag non verificati')),
    [c.warnings.find((w) => w.includes('{{contact.first_name}}, {{opportunity.destinazione}}.'))]);
});

test('su un inventario senza fieldKey un riferimento chiede di rilanciare la discovery', () => {
  const c = compila(spec('[[CAMPO: Destinazione]]'), vecchio);
  assert.match(c.errors.join('\n'), /campo "Destinazione" senza fieldKey nell'inventario: rilancia la discovery/);
});

test('un riferimento senza i due punti e un errore, non testo', () => {
  const c = compila(spec('Ritiro in [[CAMPO Indirizzo di partenza]]'));
  assert.match(c.errors.join('\n'), /riferimento a un campo senza i due punti\. La forma e' \[\[CAMPO: <nome esatto del campo>\]\]/);
});

test('negli spec dell autore la chiave di un campo custom scritta a mano e un errore', () => {
  const s = spec('Ritiro in {{opportunity.indirizzo_di_partenza}}');
  assert.deepEqual(compila(s).errors, [], 'lo storico con la chiave vera compila');
  assert.match(compila(s, nuovo, { campiSoloPerNome: true }).errors.join('\n'),
    /\{\{opportunity\.indirizzo_di_partenza\}\} e' il campo custom "Indirizzo di partenza": negli spec nuovi scrivi \[\[CAMPO: Indirizzo di partenza\]\]/);
});

test('un piano con un campo non risolto non arriva al PUT', async (t) => {
  const { saveWorkflow } = await import(join(ROOT, 'src/ghl/wf.mjs'));
  const s = spec('Ci vediamo in [[CAMPO: Punto di imbarco]]', { custom_fields: [{ name: 'Punto di imbarco', model: 'opportunity' }] });
  const c = compila(s, previewSetupInventory(s, nuovo).inventory);
  assert.equal(c.plan.length, 1);
  const chiamate = [];
  t.mock.method(globalThis, 'fetch', async (...args) => { chiamate.push(args); throw new Error('nessuna rete nel test'); });
  await assert.rejects(saveWorkflow('wf-fixture', c.plan[0].steps),
    /workflow wf-fixture: campi citati e non risolti \(\[\[CAMPO: Punto di imbarco\]\]\)\. Nessuna scrittura/);
  assert.equal(chiamate.length, 0);
});

test('author-check: chiave a mano e nome inventato tornano all autore come righe d inventario', async (t) => {
  const { inventoryErrors } = await import(join(ROOT, 'src/author/authoring.mjs'));
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ghl-campi-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'artifacts/fixture/discovery'), { recursive: true });
  writeFileSync(join(root, 'artifacts/fixture/discovery/inventory.json'), JSON.stringify(nuovo));
  const turno = { slug: 'fixture', intake: { locationId: nuovo.location.id } };
  const righe = async (body) => (await inventoryErrors({ root, turno, spec: spec(body) })).map((e) => e.message);
  assert.deepEqual(await righe('Ritiro in [[CAMPO: Indirizzo di partenza]]'), []);
  assert.match((await righe('Ritiro in {{opportunity.indirizzo_di_partenza}}')).join('\n'),
    /^inventario: .*negli spec nuovi scrivi \[\[CAMPO: Indirizzo di partenza\]\].*\(workflow: Conferma ritiro\)$/);
  assert.match((await righe('Ritiro in [[CAMPO: Indirizzo partenza]]')).join('\n'), /campo "Indirizzo partenza" non esiste sulla location/);
});

test('author-check: un trigger senza un campo obbligatorio arriva una volta sola, non come riga d inventario', async (t) => {
  const { inventoryErrors } = await import(join(ROOT, 'src/author/authoring.mjs'));
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ghl-campi-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'artifacts/fixture/discovery'), { recursive: true });
  writeFileSync(join(root, 'artifacts/fixture/discovery/inventory.json'), JSON.stringify(nuovo));
  const turno = { slug: 'fixture', intake: { locationId: nuovo.location.id } };
  const s = spec('Ciao');
  s.workflows[0].trigger = { kind: 'opportunity_decay', pipeline: nuovo.pipelines[0].name };
  const known = preflightSpec(s);
  assert.match(known.join('\n'), /^workflows\[0\]: trigger opportunity_decay: senza "days"/);
  assert.deepEqual(await inventoryErrors({ root, turno, spec: s, known }), []);
});

test('un UTM citato per nome e quello del contatto, anche se l\'opportunità ha lo stesso campo', () => {
  const s = spec('[[CAMPO: UTM Source]]');
  const live = { ...nuovo, customFields: [
    { id: 'opp', name: 'UTM Source', model: 'opportunity', fieldKey: 'opportunity.utm_source', dataType: 'TEXT' },
  ] };
  const { inventory } = previewSetupInventory(s, live);
  assert.deepEqual(compila(s, inventory).errors, []);
  const dopo = { ...live, customFields: [...live.customFields,
    { id: 'con', name: 'UTM Source', model: 'contact', fieldKey: 'contact.utm_source', dataType: 'TEXT' }] };
  assert.ok(corpo(compila(s, dopo)).includes('{{contact.utm_source}}'));
  assert.ok(corpo(compila(spec('[[CAMPO: opp]]'), dopo)).includes('{{opportunity.utm_source}}'));
});

test('anteprima UTM riusa la chiave contatto rinominata senza simulare un nuovo nome', () => {
  const s = spec('[[CAMPO: Origine]]', { custom_fields: [{ name: 'UTM Source', dataType: 'TEXT' }] });
  const live = { ...nuovo, customFields: [
    { id: 'src', name: 'Origine', model: 'contact', fieldKey: 'contact.utm_source', dataType: 'TEXT' },
  ] };
  const { inventory, plannedResources } = previewSetupInventory(s, live);
  assert.deepEqual(plannedResources.filter(r => r.name === 'UTM Source').map(r => r.parent), ['opportunity']);
  assert.ok(!inventory.customFields.some(f => f.name === 'UTM Source' && f.model === 'contact'));
  assert.ok(corpo(compila(s, inventory)).includes('{{contact.utm_source}}'));
});

test('anteprima UTM include il campo opportunità anche quando il contatto ha già lo stesso nome', () => {
  const s = spec('[[CAMPO: UTM Content]]', { custom_fields: [
    { name: 'UTM Content', model: 'opportunity', dataType: 'TEXT' },
  ] });
  const live = { ...nuovo, customFields: [
    { id: 'cont', name: 'UTM Content', model: 'contact', fieldKey: 'contact.utm_content', dataType: 'TEXT' },
  ] };
  const { inventory, plannedResources } = previewSetupInventory(s, live);
  assert.deepEqual(plannedResources.filter(r => r.name === 'UTM Content').map(r => r.parent), ['opportunity']);
  assert.ok(corpo(compila(s, inventory)).includes('{{contact.utm_content}}'));
  const entrambe = previewSetupInventory(s, { ...live, customFields: [] }).plannedResources.filter(r => r.name === 'UTM Content');
  assert.equal(new Set(entrambe.map(r => r.id)).size, 2);
});
