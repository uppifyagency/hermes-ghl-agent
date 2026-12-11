import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inventario.location.id;
const { preflightSpec } = await import(join(ROOT, 'src/compile/compile.mjs'));
const { erroriEventoContatto, gruppiStessoTrigger } = await import(join(ROOT, 'src/compile/eventi-contatto.mjs'));

const leggi = (file) => JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/degeneri', file), 'utf8'));
const DOPPIONI = /^trigger pipeline_stage_entered .*workflow scrivono al contatto nello stesso istante/;

test('Manfrini: tre workflow che scrivono all ingresso della stessa fase sono un errore', () => {
  const spec = leggi('evento-doppioni-al-contatto.json');
  // Il controllo per workflow non lo vede: ogni workflow da solo e' valido.
  assert.deepEqual(preflightSpec(spec), []);
  const errori = erroriEventoContatto(spec);
  assert.equal(errori.length, 1, errori.join('\n'));
  assert.match(errori[0], DOPPIONI);
  assert.match(errori[0], /3 workflow/);
  for (const nome of ['Prima visita prenotata', 'Prima visita - Privacy', 'Prima visita - Anamnesi']) {
    assert.ok(errori[0].includes(`"${nome}"`), `${nome} non e' fra gli scrittori: ${errori[0]}`);
  }
  assert.ok(!errori[0].includes('Reminder privacy'), 'un workflow che comincia con un attesa non scrive all ingresso');
});

for (const [file, caso] of [
  ['evento-messaggio-unico.json', 'un solo workflow sull evento (forma E)'],
  ['evento-aiutanti-manual.json', 'aiutanti manual avviati con add_to_workflow (forma C)'],
  ['evento-operazioni-interne.json', 'secondo workflow senza messaggi al contatto'],
  ['evento-separato-motivato.json', 'secondo workflow con evento_separato motivato'],
]) {
  test(`${caso}: nessun errore`, () => {
    const spec = leggi(file);
    assert.deepEqual(preflightSpec(spec), []);
    assert.deepEqual(erroriEventoContatto(spec), []);
  });
}

test('evento_separato senza motivo non vale come eccezione', () => {
  const spec = leggi('evento-separato-motivato.json');
  spec.workflows[1].evento_separato = { reason: ' ' };
  assert.match(erroriEventoContatto(spec)[0] ?? '', DOPPIONI);
});

test('un aiutante avviato all ingresso porta i suoi messaggi nel workflow che lo avvia', () => {
  const spec = leggi('evento-operazioni-interne.json');
  spec.workflows[1].steps.push({ type: 'add_to_workflow', name: 'Avvia benvenuto', workflow: 'Benvenuto' });
  spec.workflows.push({ name: 'Benvenuto', trigger: { kind: 'manual' }, steps: [{ type: 'sms', name: 'Ciao', body: 'Benvenuto' }] });
  assert.match(erroriEventoContatto(spec)[0] ?? '', /"Prima visita - operazioni interne" 1/);
});

test('trigger diversi, o scheduler e manual, non fanno un gruppo', () => {
  const spec = leggi('evento-doppioni-al-contatto.json');
  spec.workflows[1].trigger = { ...spec.workflows[1].trigger, stage: 'Nuovo lead' };
  spec.workflows[3].trigger = { kind: 'scheduler_trigger', cron: '0 9 * * *' };
  assert.deepEqual(erroriEventoContatto(spec), []);
});

test('opportunity_changed si distingue per il primo router della catena', () => {
  const ramo = (campo) => ({ type: 'if_else', name: `Controlla ${campo}`, branches: [
    { name: 'Si', conditions: [{ opportunityField: campo, operator: 'selected', value: 'si' }], steps: [{ type: 'sms', name: `Avviso ${campo}`, body: campo }] },
    { name: 'No', steps: [] }] });
  const spec = { workflows: [
    { name: 'Privacy', trigger: { kind: 'opportunity_changed' }, steps: [ramo('Privacy firmata')] },
    { name: 'Anamnesi', trigger: { kind: 'opportunity_changed' }, steps: [ramo('Anamnesi compilata')] },
  ] };
  assert.deepEqual(erroriEventoContatto(spec), []);
  spec.workflows[1].steps = [ramo('Privacy firmata')];
  assert.match(erroriEventoContatto(spec)[0] ?? '', /^trigger opportunity_changed router=.*2 workflow/);
});

test('opportunity_changed: lo stesso primo ramo in AND e in OR non fa un gruppo, in AND esplicito si\'', () => {
  const conditions = [{ opportunityStatus: 'won' }, { tag: 'vip' }];
  const workflow = (name, extra) => ({ name, trigger: { kind: 'opportunity_changed' }, steps: [{ type: 'if_else', branches: [
    { name: 'Si', conditions, ...extra, steps: [{ type: 'sms', name: 'Ciao', body: 'x' }] },
    { name: 'No', notHasTag: 'vip', steps: [] },
  ] }] });
  assert.deepEqual(gruppiStessoTrigger({ workflows: [workflow('E', {}), workflow('O', { match: 'any' })] }), []);
  assert.equal(gruppiStessoTrigger({ workflows: [workflow('E', {}), workflow('E2', { match: 'all' })] }).length, 1);
});
