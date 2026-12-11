// Famiglia 2 (tempo, date, calcoli): i controlli che il banco dei golden non copre.
//
// Il banco (tests/banco-voci.test.mjs) confronta un caso per variante col golden Ask AI.
// Qui stanno le regole della voce che nessun golden mostra: i limiti degli offset, la
// conversione dell'ora in 12 ore, il tempo "distribuito", i tipi dei campi di
// math_operation, e update_custom_value, che il banco non puo' compilare perche'
// l'inventario condiviso (e test-location) non ha nessun custom value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const base = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = base.location.id;
const { compilaCaso, caricaGolden, specDelCaso } = await import(join(ROOT, 'src/compile/casi-voce.mjs'));
const { preflightSpec } = await import(join(ROOT, 'src/compile/compile.mjs'));
const { confrontaTemplates, bilancio } = await import(join(ROOT, 'src/compile/forma.mjs'));
const { copertura } = await import(join(ROOT, 'src/compile/registro.mjs'));

const CV = { id: 'CustomValueFixture0001', name: 'Link prenotazione' };
const inventario = { ...base, customValues: [CV] };

/*
 * Il trigger che la variante pretende (compile.mjs: wait appointment vuole un trigger di
 * appuntamento, overdue la fattura, array_functions un custom_code prima): senza, il
 * compilatore si ferma prima della regola che il test vuole guardare.
 */
const triggerPer = (passo) => (passo.appointment ? { kind: 'appointment', calendar: base.calendars[0].name, status: 'confirmed' }
  : passo.overdue ? { kind: 'invoice', status: 'paid' }
    : passo.opportunityDate ? { kind: 'opportunity_created', pipeline: base.pipelines[0].name } : undefined);
const CODICE = { type: 'custom_code', name: 'Array di prova', code: "output = { items: [{ nome: 'a', prezzo: 10 }] };" };

/** Compila un passo solo e restituisce errori e attributi dello step della voce. */
function uno(passo, inv = inventario) {
  const passi = passo.type === 'array_functions' ? [CODICE, passo] : [passo];
  const trigger = triggerPer(passo);
  const { esito, pezzo } = compilaCaso({ voce: passo.type, tipo: 'azione', passi, ...(trigger ? { trigger } : {}) }, inv);
  return { errori: esito.errors, step: pezzo?.[0] ?? null, pezzo };
}

test('famiglia 2: il registro copre le varianti di wait e le voci nuove', () => {
  const { action } = copertura();
  for (const g of ['wait:time', 'wait:appointment', 'wait:overdue', 'wait:specific_date', 'wait:condition',
    'event_start_date', 'update_appointment_status', 'math_operation', 'datetime_formatter',
    'number_formatter', 'update_custom_value', 'array_functions']) {
    assert.ok(action[g], `${g} non coperto`);
  }
});

test('wait: due varianti nello stesso passo sono un errore, non una scelta del compilatore', () => {
  const { errori } = uno({ type: 'wait', appointment: { when: 'before', value: 1, unit: 'days' }, date: '2026-12-31', time: '10:00', ifPassed: 'next' });
  assert.ok(errori.some((e) => e.includes("piu' varianti insieme")), errori.join('\n'));
});
test('wait time rejects fractional hours before any CRM write',()=>{
  assert.match(uno({type:'wait',value:47.5,unit:'hours'}).errori.join('\n'),/durata frazionaria/);
  const corrected=uno({type:'wait',value:2850,unit:'minutes'});
  assert.deepEqual(corrected.errori,[]);
  assert.equal(corrected.step.attributes.startAfter.value,2850);
});

test('wait appointment: offset, unita\' e limite dei 30 giorni', () => {
  const casi = [
    [{ when: 'during', value: 1, unit: 'days' }, 'usa before o after'],
    [{ when: 'before', value: 0, unit: 'days' }, 'senza durata utile'],
    [{ when: 'before', value: 1.5, unit: 'hours' }, 'senza durata utile'],
    [{ when: 'before', value: 2, unit: 'weeks' }, 'non confermata'],
    [{ when: 'before', value: 31, unit: 'days' }, 'oltre 30 giorni'],
  ];
  for (const [appointment, atteso] of casi) {
    const { errori } = uno({ type: 'wait', appointment, ifPassed: 'next' });
    assert.ok(errori.some((e) => e.includes(atteso)), `${JSON.stringify(appointment)}: ${errori.join('\n')}`);
  }
  const { errori } = uno({ type: 'wait', appointment: { when: 'before', value: 1, unit: 'days' }, ifPassed: 'specific-step' });
  assert.ok(errori.some((e) => e.includes('senza "ifPassed" valido')), errori.join('\n'));
});

test('wait appointment: distributed spezza l\'offset in giorni, ore e minuti entro i limiti della UI', () => {
  const d = (value, unit) => uno({ type: 'wait', appointment: { when: 'after', value, unit }, ifPassed: 'skip' })
    .step.attributes.appointmentStartAfter.distributed;
  assert.deepEqual(d(90, 'minutes'), { months: 0, days: 0, hours: 1, minutes: 30 });
  assert.deepEqual(d(48, 'hours'), { months: 0, days: 2, hours: 0, minutes: 0 });
  assert.deepEqual(d(3, 'days'), { months: 0, days: 3, hours: 0, minutes: 0 });
});

test('wait overdue: un task e\' scaduto solo dopo la scadenza', () => {
  const { errori } = uno({ type: 'wait', overdue: { when: 'before', value: 1, unit: 'hours' }, ifPassed: 'skip' });
  assert.ok(errori.some((e) => e.includes('usa after')), errori.join('\n'));
});

test('wait a data: ora in 12 ore come la UI, data e ora validate', () => {
  const ora = (time) => {
    const a = uno({ type: 'wait', date: '2026-12-31', time, ifPassed: 'next' }).step.attributes;
    return [a.specificTimeHour, a.specificTimeMinute, a.specificTimePeriod];
  };
  assert.deepEqual(ora('00:30'), [12, 30, 'AM']);
  assert.deepEqual(ora('12:00'), [12, 0, 'PM']);
  assert.deepEqual(ora('13:05'), [1, 5, 'PM']);
  assert.deepEqual(ora('10:00'), [10, 0, 'AM']);
  for (const [passo, atteso] of [
    [{ date: '31/12/2026', time: '10:00' }, 'senza "date" valida'],
    [{ date: '2026-12-31', time: '24:00' }, 'senza "time" valido'],
    [{ date: '2026-12-31', time: '9:00' }, 'senza "time" valido'],
  ]) {
    const { errori } = uno({ type: 'wait', ...passo, ifPassed: 'next' });
    assert.ok(errori.some((e) => e.includes(atteso)), errori.join('\n'));
  }
});

test('wait: tutte le varianti usano cat "action" negli attributes e nessun cat sullo step, come Ask AI', () => {
  const { step } = uno({ type: 'wait', value: 2, unit: 'hours' });
  assert.equal(step.attributes.type, 'time');
  assert.equal(step.attributes.startAfter.value, 2);
  assert.equal(step.attributes.cat, 'action');
  const app = uno({ type: 'wait', appointment: { when: 'before', value: 1, unit: 'days' }, ifPassed: 'next' }).step;
  assert.equal(app.attributes.cat, 'action');
  assert.equal(app.cat, undefined);
});

test('wait: senza ifPassed salta le comunicazioni in uscita, con ifPassed vale quello dichiarato', () => {
  const app = (extra) => uno({ type: 'wait', appointment: { when: 'before', value: 1, unit: 'days' }, ...extra });
  assert.deepEqual(app({}).errori, []);
  assert.equal(app({}).step.attributes.appointmentCondition, 'skip');
  assert.equal(app({ ifPassed: 'next' }).step.attributes.appointmentCondition, 'next');
  const data = uno({ type: 'wait', date: '2026-12-31', time: '10:00' });
  assert.deepEqual(data.errori, []);
  assert.equal(data.step.attributes.specificDatePassed, 'skip');
});

test('wait a data dell\'opportunita\': gli attributi che Ask AI ha salvato e il server ha riletto', () => {
  const golden = caricaGolden('askai-v3-wait-data-opportunita.json').templates[0].attributes;
  const prima = uno({ type: 'wait', opportunityDate: { field: 'forecast_expected_close_date', when: 'before', days: 7 }, ifPassed: 'next' });
  assert.deepEqual(prima.errori, []);
  for (const k of ['type', 'specificDateInputMode', 'dynamicSpecificDate', 'specificDateProceed', 'specificDateOffsetDays', 'specificDatePassed']) {
    assert.equal(prima.step.attributes[k], golden[k], k);
  }
  const giorno = uno({ type: 'wait', opportunityDate: { field: 'forecast_expected_close_date', when: 'on' } }).step.attributes;
  assert.equal(giorno.specificDateProceed, 'on');
  assert.equal(giorno.specificDateOffsetDays, undefined);
  assert.equal(giorno.specificDatePassed, 'skip');
});

test('wait a data dell\'opportunita\': campo custom, quando, giorni e ifPassed fuori dal provato si fermano', () => {
  const campo = 'forecast_expected_close_date';
  for (const [opportunityDate, atteso, extra = {}] of [
    [{ field: 'Data evento', when: 'before', days: 7 }, 'provato solo forecast_expected_close_date'],
    [{ field: campo, when: 'after', days: 1 }, 'usa before o on'],
    [{ field: campo, when: 'before' }, 'before senza "days" utile'],
    [{ field: campo, when: 'before', days: 0 }, 'before senza "days" utile'],
    [{ field: campo, when: 'before', days: 1.5 }, 'before senza "days" utile'],
    [{ field: campo, when: 'before', days: 366 }, 'oltre 365 giorni'],
    [{ field: campo, when: 'on', days: 2 }, 'on con "days"'],
    [{ field: campo, when: 'on' }, 'senza "ifPassed" valido', { ifPassed: 'specific-step' }],
    ['domani', 'senza oggetto'],
  ]) {
    const { errori } = uno({ type: 'wait', opportunityDate, ...extra });
    assert.ok(errori.some((e) => e.includes(atteso)), `${atteso}\n${errori.join('\n')}`);
  }
});

test('wait a data dell\'opportunita\': un trigger che non porta un\'opportunita\' e\' un errore', () => {
  const { esito } = compilaCaso({
    voce: 'wait',
    tipo: 'azione',
    trigger: { kind: 'contact_created' },
    passi: [{ type: 'wait', opportunityDate: { field: 'forecast_expected_close_date', when: 'on' }, ifPassed: 'next' }],
  }, inventario);
  assert.ok(esito.errors.some((e) => e.includes("senza un'opportunita' in contesto")), esito.errors.join('\n'));
});

test('wait a data dell\'opportunita\': conta la pratica in contesto, cioe\' il ramo del find, non solo il trigger', () => {
  const attesa = { type: 'wait', name: 'Prima della chiusura', opportunityDate: { field: 'forecast_expected_close_date', when: 'on' }, ifPassed: 'next' };
  const conFind = (trigger, ramo) => compilaCaso({
    voce: 'wait',
    tipo: 'azione',
    trigger,
    passi: [{ type: 'find_opportunity', name: 'Cerca', branches: [
      { when: 'found', steps: ramo === 'found' ? [attesa] : [] },
      { when: 'not_found', steps: ramo === 'not_found' ? [attesa] : [] },
    ] }],
  }, inventario).esito.errors.filter((e) => e.includes('Prima della chiusura'));
  assert.deepEqual(conFind({ kind: 'contact_created' }, 'found'), []);
  const perso = conFind({ kind: 'opportunity_created', pipeline: base.pipelines[0].name }, 'not_found');
  assert.ok(perso.some((e) => e.includes("senza un'opportunita' in contesto")), perso.join('\n'));
});

test('event_start_date: il valore e\' una variabile, mai un nome di campo', () => {
  const { errori } = uno({ type: 'event_start_date', value: 'Data Evento' });
  assert.ok(errori.some((e) => e.includes('serve una variabile')), errori.join('\n'));
});

test('math_operation: su una data somma giorni, e i tipi di sorgente e destinazione devono coincidere', () => {
  const data = uno({ type: 'math_operation', field: 'Scadenza Rata', operator: 'add', value: { days: 7 } });
  assert.deepEqual(data.errori, []);
  assert.equal(data.step.attributes.selectFieldtype, 'date');
  assert.deepEqual(data.step.attributes.operators[0].value, { days: 7, months: 0, years: 0 });
  assert.ok(uno({ type: 'math_operation', field: 'Scadenza Rata', operator: 'mul', value: { days: 7 } })
    .errori.some((e) => e.includes('solo add o sub')));
  assert.ok(uno({ type: 'math_operation', field: 'Numero Rata', operator: 'add', value: 1, updateField: 'Scadenza Rata' })
    .errori.some((e) => e.includes('non sono dello stesso tipo')));
  assert.ok(uno({ type: 'math_operation', field: 'Destinazione', operator: 'add', value: 1 })
    .errori.some((e) => e.includes('non un numero o una data')));
  assert.ok(uno({ type: 'math_operation', field: 'Numero Rata', operator: 'div', value: 0 })
    .errori.some((e) => e.includes('divisione per zero')));
  assert.ok(uno({ type: 'math_operation', field: 'Numero Rata', operator: 'add', value: { days: 1 } })
    .errori.some((e) => e.includes('deve essere un numero')));
  assert.ok(uno({ type: 'math_operation', field: 'Campo che non esiste', operator: 'add', value: 1 })
    .errori.some((e) => e.includes('non esiste sulla location')));
});

test('datetime_formatter: toFormat fuori dall\'elenco della UI e\' un errore', () => {
  const { errori } = uno({ type: 'datetime_formatter', action: 'format_date', from: 'current_date', fromFormat: 'YYYY-MM-DD', toFormat: 'DD.MM.YYYY' });
  assert.ok(errori.some((e) => e.includes("fuori dall'elenco")), errori.join('\n'));
  const dt = uno({ type: 'datetime_formatter', action: 'format_datetime', from: '{{appointment.start_time}}', fromFormat: 'YYYY-MM-DD HH:mm', toFormat: 'DD/MM/YYYY HH:mm' });
  assert.deepEqual(dt.errori, []);
  assert.equal(dt.step.attributes.format.type, 'datetime');
});

test('number_formatter: ogni azione pretende le sue opzioni', () => {
  const f = uno({ type: 'number_formatter', action: 'string_to_formatted_number', from: '{{contact.phone}}', decimalMark: 'comma', outputFormat: 'g:period_d:comma' });
  assert.deepEqual(f.errori, []);
  assert.deepEqual(f.step.attributes.format, {
    fromField: '{{contact.phone}}', fromFieldType: 'string', toFieldType: 'number',
    options: { inputDecimalMark: 'comma', outputNumberFormat: 'g:period_d:comma' },
  });
  const r = uno({ type: 'number_formatter', action: 'random_number', min: 1, max: 10, decimals: 0 });
  assert.deepEqual(r.step.attributes, { type: 'number_formatter', action: 'random_number', random: { min: 1, max: 10, decimalPlaces: 0 } });
  for (const [passo, atteso] of [
    [{ action: 'string_to_number', from: '{{contact.x}}' }, 'senza "decimalMark"'],
    [{ action: 'number_to_phone', from: '{{contact.phone}}', phoneFormat: 'E164' }, 'number_to_phone vuole'],
    [{ action: 'random_number', min: 5, max: 5, decimals: 0 }, 'max > min'],
    [{ action: 'number_to_currency', from: 'Valore', currencyLocale: 'it-IT', currencyCode: 'EUR_IT' }, 'senza "from"'],
  ]) {
    const { errori } = uno({ type: 'number_formatter', ...passo });
    assert.ok(errori.some((e) => e.includes(atteso)), `${JSON.stringify(passo)}: ${errori.join('\n')}`);
  }
});

test('update_custom_value: id del custom value, non il nome; confronto col golden Ask AI (rifiutato)', () => {
  const { errori, pezzo } = uno({ type: 'update_custom_value', customValue: 'Link prenotazione', value: 'https://example.invalid' });
  assert.deepEqual(errori, []);
  assert.deepEqual(pezzo[0].attributes, { custom_value_id: CV.id, new_value: 'https://example.invalid' });
  // Il golden e' `attributes: {}`, respinto con "Custom Value is required.": le due chiavi
  // in piu' sono esattamente cio' che manca ad Ask AI.
  const differenze = confrontaTemplates(pezzo, caricaGolden('par-update_custom_value.json').templates);
  const { nonDichiarate } = bilancio(differenze, [
    { differenza: 'nodo[0].attributes.custom_value_id:', motivo: 'il campo che il server pretende ("Custom Value is required")' },
    { differenza: 'nodo[0].attributes.new_value:', motivo: 'il nuovo valore; new_value_required nel validatore della UI' },
  ]);
  assert.deepEqual(nonDichiarate, []);
  assert.ok(uno({ type: 'update_custom_value', customValue: 'Altro', value: 'x' }).errori.some((e) => e.includes('non esiste sulla location')));
  assert.ok(uno({ type: 'update_custom_value', value: 'x' }).errori.some((e) => e.includes('senza "customValue"')));
  assert.ok(uno({ type: 'update_custom_value', customValue: 'Link prenotazione' }).errori.some((e) => e.includes('senza "value"')));
  // Senza custom value in inventario (test-location oggi) la voce si ferma, non scrive un id finto.
  assert.ok(uno({ type: 'update_custom_value', customValue: 'Link prenotazione', value: 'x' }, base)
    .errori.some((e) => e.includes('non esiste sulla location')));
});

test('wait_condition: uscite met/timeout legate per id, notTag con index-of-false, e dopo non si scrive niente', () => {
  const tag = base.tags[0];
  const passo = {
    type: 'wait_condition', notTag: tag, timeout: { value: 2, unit: 'days' },
    branches: [{ when: 'timeout', steps: [{ type: 'sms', name: 'Scaduto', body: 'PROVA' }] }],
  };
  const { esito, templates } = compilaCaso({ voce: 'wait_condition', tipo: 'azione', passi: [passo] }, inventario);
  assert.deepEqual(esito.errors, []);
  const radice = templates.find((t) => t.type === 'wait');
  const ids = radice.attributes.transitions.map((t) => t.id);
  assert.deepEqual(radice.next, ids);
  const nodi = templates.filter((t) => t.type === 'transition');
  assert.deepEqual(nodi.map((n) => [n.id, n.parent, n.condition]), [[ids[0], radice.id, 'primary'], [ids[1], radice.id, 'timeout']]);
  // l'uscita met non ha passi nello spec: il nodo esiste, senza next (come Ask AI lascia Not Found)
  assert.equal(nodi[0].next, undefined);
  assert.equal(radice.attributes.condition.branches[0].segments[0].conditions[0].conditionOperator, 'index-of-false');
  assert.deepEqual(radice.attributes.startAfter, { when: 'after', type: 'days', value: 2 });

  // un passo dopo il multi-path: lo ferma il preflight, e chain() non lo scrive comunque
  const conDopo = { voce: 'wait_condition', tipo: 'azione', passi: [passo, { type: 'sms', name: 'Dopo', body: 'x' }] };
  const pre = preflightSpec(specDelCaso(conDopo, inventario));
  assert.ok(pre.some((e) => e.includes("non e' l'ultimo passo")), pre.join('\n'));
  assert.throws(() => compilaCaso(conDopo, inventario), /biforca e non e' l'ultimo/);
  for (const [rotto, atteso] of [
    [{ ...passo, tag, notTag: tag }, 'esattamente una condizione'],
    [{ ...passo, timeout: { value: 2, unit: 'weeks' } }, 'non confermata'],
    [{ ...passo, branches: [{ when: 'si', steps: [] }] }, 'deve essere met o timeout'],
    [{ ...passo, branches: [{ when: 'met', steps: [] }] }, 'nessun passo'],
    [{ ...passo, notTag: 'tag-che-non-esiste' }, 'non esiste sulla location'],
  ]) {
    const { esito: e } = compilaCaso({ voce: 'wait_condition', tipo: 'azione', passi: [rotto] }, inventario);
    assert.ok(e.errors.some((x) => x.includes(atteso)), `${atteso}: ${e.errors.join('\n')}`);
  }
});

test('array_functions: collegate solo le azioni che non dipendono dalla risposta di test', () => {
  const from = '{{custom_code.1.output.items}}';
  const ok = uno({ type: 'array_functions', action: 'find_by_index', from, index: 0 });
  assert.deepEqual(ok.errori, []);
  assert.deepEqual(ok.step.attributes, { type: 'array_functions', action: 'find_by_index', find_by_index: { fromField: from, index: 0 } });
  const m = uno({ type: 'array_functions', action: 'math_functions', from, key: 'prezzo' });
  assert.deepEqual(m.step.attributes.math_functions.operations, ['sum', 'min', 'max', 'average', 'count']);
  for (const [passo, atteso] of [
    [{ action: 'filter', from }, 'find, filter e line_items'],
    [{ action: 'find_by_index', from: 'items' }, 'senza "from"'],
    [{ action: 'find_by_index', from, index: -1 }, 'senza "index"'],
    [{ action: 'math_functions', from, key: 'p', operations: ['median'] }, '"operations" fra'],
    [{ action: 'format_as_text', from, detailField: 'nome', displayFormat: 'tabella' }, 'displayFormat'],
  ]) {
    const { errori } = uno({ type: 'array_functions', ...passo });
    assert.ok(errori.some((e) => e.includes(atteso)), `${JSON.stringify(passo)}: ${errori.join('\n')}`);
  }
});

test('wait: la rilettura segnala un valore cambiato dal server, per ogni variante', async () => {
  const { controllaRilettura } = await import(join(ROOT, 'src/compile/registro.mjs'));
  const varianti = [
    [{ type: 'wait', value: 2, unit: 'days' }, (a) => { a.startAfter.value = 99; }, 'startAfter'],
    [{ type: 'wait', appointment: { when: 'before', value: 2, unit: 'hours' }, ifPassed: 'next' }, (a) => { a.appointmentStartAfter.value = 99; }, 'appointmentStartAfter'],
    [{ type: 'wait', overdue: { when: 'after', value: 2, unit: 'hours' }, ifPassed: 'skip' }, (a) => { a.appointmentStartAfter.value = 99; }, 'appointmentStartAfter'],
    [{ type: 'wait', date: '2026-12-31', time: '02:00', ifPassed: 'next' }, (a) => { a.specificTimeHour = 99; }, 'specificTimeHour'],
    [{ type: 'wait', date: '2026-12-31', time: '02:00', ifPassed: 'next' }, (a) => { a.specificDatePassed = 'exit'; }, 'specificDatePassed'],
  ];
  for (const [passo, cambia, chiave] of varianti) {
    const { step } = uno(passo);
    assert.deepEqual(controllaRilettura(step, structuredClone(step)), [], `${chiave}: riletto identico deve passare`);
    const riletto = structuredClone(step);
    cambia(riletto.attributes);
    const problemi = controllaRilettura(step, riletto);
    assert.ok(problemi.some((p) => p.includes(chiave) && p.includes('99') || p.includes(chiave) && p.includes('exit')),
      `${step.attributes.type}/${chiave}: ${JSON.stringify(problemi)}`);
  }
  // e la variante stessa: un wait appointment riletto come time
  const { step } = uno({ type: 'wait', appointment: { when: 'before', value: 2, unit: 'hours' }, ifPassed: 'next' });
  const riletto = structuredClone(step);
  riletto.attributes.type = 'time';
  assert.ok(controllaRilettura(step, riletto).some((p) => p.includes('variante appointment riletta come time')));
});
