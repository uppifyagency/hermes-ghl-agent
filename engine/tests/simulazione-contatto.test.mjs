import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ALIAS, EFFETTI, MESSAGGI, simulaContatto, righeRientriDoppioni } from '../src/compile/simulazione-contatto.mjs';
import { nomiAzioni, vociAzioni } from '../src/compile/registro.mjs';

const inventory = JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url), 'utf8'));
process.env.GHL_LOCATION_ID = inventory.location.id;
const { preflightSpec } = await import('../src/compile/compile.mjs');

const spec = workflows => ({ client: 'Fixture', run: 'A', workflows });
const fase = stage => ({ kind: 'pipeline_stage_entered', pipeline: 'Vendite', stage });
const sposta = stage => ({ type: 'update_opportunity', name: `In ${stage}`, pipeline: 'Vendite', stage });
const attendi = { type: 'wait', name: 'Un giorno', value: 1, unit: 'days' };
const sms = { type: 'sms', name: 'Avviso', body: 'Ciao' };
const ancora = (stage, then) => ({ type: 'if_else', name: `Ancora ${stage}?`, branches: [
  { name: 'Si', conditions: [{ pipeline: 'Vendite', stage }], steps: then },
  { name: 'No', conditions: [{ pipeline: 'Vendite', stage, operator: '!=' }], steps: [] }] });
const certi = input => simulaContatto(input).cicli.filter(c => c.certo);
const possibili = input => simulaContatto(input).cicli.filter(c => !c.certo);

const pingPongFase = pausa => spec([
  { name: 'Nuovo', trigger: fase('Nuovo'), steps: [...pausa, sposta('Trattativa')] },
  { name: 'Trattativa', trigger: fase('Trattativa'), steps: [...pausa, sposta('Nuovo')] },
]);
const pingPongTag = spec([
  { name: 'Su x', trigger: { kind: 'tag_added', tag: 'x' }, steps: [
    { type: 'remove_contact_tag', name: 'Togli x', tags: ['x'] }, { type: 'add_contact_tag', name: 'Metti y', tags: ['y'] }] },
  { name: 'Su y', trigger: { kind: 'tag_added', tag: 'y' }, steps: [
    { type: 'remove_contact_tag', name: 'Togli y', tags: ['y'] }, { type: 'add_contact_tag', name: 'Metti x', tags: ['x'] }] },
]);

test('due workflow di fase che si rimandano il contatto sono un giro certo, anche con le attese', () => {
  for (const pausa of [[], [attendi]]) {
    const [ciclo] = simulaContatto(pingPongFase(pausa)).cicli;
    assert.equal(ciclo.certo, true);
    assert.deepEqual([...ciclo.membri].sort(), ['Nuovo', 'Trattativa']);
    assert.match(ciclo.catena, /fase Trattativa -> Trattativa/);
    assert.match(ciclo.catena, /fase Nuovo -> Nuovo/);
  }
});

test('il giro certo e\' la prima riga della consegna, scritto per chi pubblica, e il preflight non si ferma', () => {
  for (const input of [pingPongFase([attendi]), pingPongTag]) {
    const [prima] = righeRientriDoppioni(input);
    assert.match(prima, /^Giro fra workflow: .+\. Controllare prima di pubblicare: con il rientro acceso il contatto continuerebbe a girare\.$/);
  }
  assert.deepEqual(preflightSpec(pingPongFase([attendi])), []);
});

test('un tag tolto e rimesso fra due workflow e\' un giro certo', () => {
  assert.deepEqual(certi(pingPongTag).map(c => [...c.membri].sort()), [['Su x', 'Su y']]);
});

test('due workflow che si rimandano lo stato dell\'opportunita\' sono un giro certo', () => {
  const input = spec([
    { name: 'Vinta', trigger: { kind: 'opportunity_status_changed', pipeline: 'Vendite', status: 'won' }, steps: [attendi, { type: 'update_opportunity', name: 'Riapri', pipeline: 'Vendite', status: 'open' }] },
    { name: 'Aperta', trigger: { kind: 'opportunity_status_changed', pipeline: 'Vendite', status: 'open' }, steps: [attendi, { type: 'update_opportunity', name: 'Vinci', pipeline: 'Vendite', status: 'won' }] },
  ]);
  assert.equal(certi(input).length, 1);
});

test('aggiungere un tag che il contatto ha gia\' non fa ripartire niente', () => {
  const input = spec([
    { name: 'Su x', trigger: { kind: 'tag_added', tag: 'x' }, steps: [{ type: 'add_contact_tag', name: 'Metti y', tags: ['y'] }] },
    { name: 'Su y', trigger: { kind: 'tag_added', tag: 'y' }, steps: [{ type: 'add_contact_tag', name: 'Metti x', tags: ['x'] }] },
  ]);
  assert.deepEqual(simulaContatto(input).cicli, []);
  assert.deepEqual(righeRientriDoppioni(input), []);
});

test('una condizione sulla fase che interrompe il giro lo rende sicuro', () => {
  const modifica = steps => ({ name: 'Modifica', trigger: { kind: 'opportunity_changed' }, steps });
  const nuovo = { name: 'Nuovo', trigger: fase('Nuovo'), steps: [sposta('Trattativa')] };
  assert.equal(certi(spec([nuovo, modifica([sposta('Nuovo')])])).length, 1);
  const guardato = modifica([{ type: 'if_else', name: 'Da Nuovo?', branches: [
    { name: 'Nuovo', conditions: [{ pipeline: 'Vendite', stage: 'Nuovo' }], steps: [sposta('Contattato')] },
    { name: 'Altro', conditions: [{ pipeline: 'Vendite', stage: 'Nuovo', operator: '!=' }], steps: [] },
  ] }]);
  assert.deepEqual(simulaContatto(spec([nuovo, guardato])).cicli, []);
});

test('due opportunita\' sullo stesso contatto non fanno da sole un ciclo', () => {
  const input = spec([
    { name: 'Form', trigger: { kind: 'form_submitted', form: 'Contatti' }, steps: [
      { type: 'internal_create_opportunity', name: 'Vendita', pipeline: 'Vendite', stage: 'Nuovo' },
      { type: 'internal_create_opportunity', name: 'Assistenza', pipeline: 'Assistenza', stage: 'Aperta' }] },
    { name: 'Nuovo', trigger: fase('Nuovo'), steps: [sms, sposta('Contattato')] },
    { name: 'Aperta', trigger: { kind: 'pipeline_stage_entered', pipeline: 'Assistenza', stage: 'Aperta' }, steps: [sms] },
  ]);
  assert.deepEqual(simulaContatto(input).cicli, []);
});

test('un workflow che crea un\'opportunita\' nella pipeline che lo fa partire non si ferma mai', () => {
  const input = spec([{ name: 'Nuova', trigger: { kind: 'opportunity_created', pipeline: 'Vendite' },
    steps: [{ type: 'internal_create_opportunity', name: 'Altra', pipeline: 'Vendite', stage: 'Nuovo' }] }]);
  assert.deepEqual(certi(input).map(c => c.membri), [['Nuova']]);
});

test('un giro che dipende da un campo che la simulazione non conosce e\' un giro possibile', () => {
  const input = spec([
    { name: 'Nuovo', trigger: fase('Nuovo'), steps: [{ type: 'if_else', name: 'Esito?', branches: [
      { name: 'Ok', conditions: [{ opportunityField: 'Esito', operator: 'selected', value: 'Ok' }], steps: [sposta('Trattativa')] },
      { name: 'No', conditions: [{ opportunityField: 'Esito', operator: 'not_selected', value: 'Ok' }], steps: [] }] }] },
    { name: 'Trattativa', trigger: fase('Trattativa'), steps: [sposta('Nuovo')] },
  ]);
  assert.equal(certi(input).length, 0);
  assert.ok(righeRientriDoppioni(input)[0].startsWith('Possibile giro fra workflow'));
});

// Le forme del revisore: ognuna era un giro certo che dipende da qualcosa che la simulazione non vede.
const richiami = calcolo => spec([
  { name: 'Ingresso', trigger: { kind: 'form_submitted', form: 'X' }, steps: [
    { type: 'update_contact_field', name: 'Zero', fields: [{ field: 'Tentativi', value: '0' }] },
    { type: 'internal_create_opportunity', name: 'Crea', pipeline: 'Vendite', stage: 'Da chiamare' }] },
  { name: 'Da chiamare', trigger: fase('Da chiamare'), steps: [calcolo, { type: 'if_else', name: 'Ancora?', branches: [
    { name: 'Si', conditions: [{ contactField: 'Tentativi', operator: '!=', value: '3' }], steps: [sposta('Richiamare')] },
    { name: 'No', conditions: [{ contactField: 'Tentativi', operator: '==', value: '3' }], steps: [sposta('Perso')] }] }] },
  { name: 'Richiamare', trigger: fase('Richiamare'), steps: [sposta('Da chiamare')] },
]);

test('un campo scritto da un passo che la simulazione non modella rende il giro solo possibile', () => {
  for (const calcolo of [
    { type: 'math_operation', name: 'Piu uno', field: 'Tentativi', operator: 'add', value: 1 },
    { type: 'create_update_contact', name: 'Aggiorna', fields: [{ field: 'Tentativi', value: '{{x}}' }] },
    { type: 'custom_code', name: 'Codice', code: 'return {}' },
  ]) {
    assert.equal(certi(richiami(calcolo)).length, 0, calcolo.type);
    assert.equal(possibili(richiami(calcolo)).length, 1, calcolo.type);
  }
});

test('un nurture che ricontrolla la fase dopo l\'attesa e\' un giro possibile, non certo', () => {
  const input = spec([
    { name: 'Nuovo', trigger: fase('Nuovo'), steps: [sms, { ...attendi, value: 7 }, ancora('Nuovo', [sposta('Da ricontattare')])] },
    { name: 'Ricontattare', trigger: fase('Da ricontattare'), steps: [{ ...attendi, value: 30 }, ancora('Da ricontattare', [sposta('Nuovo')])] },
  ]);
  assert.equal(certi(input).length, 0);
  assert.equal(possibili(input).length, 1);
});

test('un\'attesa di durata ignota sul giro lo rende possibile', () => {
  const input = spec([
    { name: 'Fissato', trigger: fase('Fissato'), steps: [sposta('Promemoria'),
      { type: 'wait', name: 'Fino all\'appuntamento', appointment: { when: 'after', value: 1, unit: 'hours' }, ifPassed: 'skip' }, sms] },
    { name: 'Promemoria', trigger: fase('Promemoria'), steps: [{ ...attendi, value: 2 }, sposta('Fissato')] },
  ]);
  assert.equal(certi(input).length, 0);
});

test('la scadenza di un\'attesa su condizione che puo\' avverarsi da fuori non fa un giro certo', () => {
  const input = spec([
    { name: 'Preventivo', trigger: fase('Preventivo'), steps: [sms, { type: 'wait_condition', name: 'Accettato?', tag: 'accettato',
      timeout: { value: 3, unit: 'days' }, branches: [{ when: 'met', steps: [sposta('Vinto')] }, { when: 'timeout', steps: [sposta('Sollecito')] }] }] },
    { name: 'Sollecito', trigger: fase('Sollecito'), steps: [sms, sposta('Preventivo')] },
  ]);
  assert.equal(certi(input).length, 0);
  assert.equal(possibili(input).length, 1);
});

test('un goto verso un ramo vicino rende incerto il giro del workflow che lo contiene', () => {
  const input = spec([
    { name: 'Nuovo', trigger: fase('Nuovo'), steps: [sposta('Trattativa'), { type: 'if_else', name: 'Dove?', branches: [
      { name: 'Qui', conditions: [{ pipeline: 'Vendite', stage: 'Trattativa' }], steps: [{ type: 'goto', name: 'Salta', to: 'Avvisa' }] },
      { name: 'Altrove', conditions: [{ pipeline: 'Vendite', stage: 'Trattativa', operator: '!=' }], steps: [{ ...sms, name: 'Avvisa' }] }] }] },
    { name: 'Trattativa', trigger: fase('Trattativa'), steps: [sposta('Nuovo')] },
  ]);
  assert.equal(certi(input).length, 0);
  assert.equal(possibili(input).length, 1);
});

test('remove_opportunity toglie quella trovata con "previous" e tutte quelle della pipeline con "all"', () => {
  const stato = () => ({ opps: [{ id: 'o1', pipeline: 'Vendite' }, { id: 'o2', pipeline: 'Assistenza' }, { id: 'o3', pipeline: 'Assistenza' }] });
  const resta = (passo, inst) => { const S = stato(); EFFETTI.remove_opportunity(passo, S, inst); return S.opps.map(o => o.id); };
  assert.deepEqual(resta({ scope: 'previous' }, { opp: 'o2' }), ['o1', 'o3']);
  assert.deepEqual(resta({ scope: 'all', pipeline: 'Assistenza' }, { opp: null }), ['o1']);
});

test('un sollecito periodico con attesa e controllo della fase non e\' un ciclo', () => {
  const ancoraAperta = then => ({ type: 'if_else', name: 'Ancora qui?', branches: [
    { name: 'Si', conditions: [{ pipeline: 'Vendite', stage: 'Trattativa' }, { opportunityStatus: 'open' }], steps: then },
    { name: 'No', conditions: [{ opportunityStatus: 'open', operator: '!=' }], steps: [] }] });
  const input = spec([
    { name: 'Trattativa', trigger: fase('Trattativa'), steps: [attendi, ancoraAperta([
      { type: 'internal_notification', name: 'Controlla', channel: 'app', title: 'T', body: 'B', assignTo: 'Piero' },
      { type: 'add_to_workflow', name: 'Ripeti', workflow: 'Controllo' }])] },
    { name: 'Controllo', trigger: { kind: 'manual' }, steps: [attendi, ancoraAperta([{ type: 'add_to_workflow', name: 'Riprendi', workflow: 'Trattativa' }])] },
  ]);
  assert.deepEqual(simulaContatto(input).cicli, []);
});

test('un workflow di messaggi che l\'evento puo\' far ripartire da fuori e\' un doppione, salvo che lo protegga un tag', () => {
  const input = spec([
    { name: 'Benvenuto', trigger: { kind: 'tag_added', tag: 'cliente' }, steps: [sms] },
    { name: 'Una volta', trigger: { kind: 'tag_added', tag: 'iscritto' }, steps: [{ type: 'if_else', name: 'Gia\' scritto?', branches: [
      { name: 'Prima volta', notHasTag: 'benvenuto-inviato', steps: [{ type: 'add_contact_tag', name: 'Segna', tags: ['benvenuto-inviato'] }, sms] },
      { name: 'Gia\' fatto', hasTag: 'benvenuto-inviato', steps: [] }] }] },
  ]);
  const { doppioni } = simulaContatto(input);
  assert.deepEqual(doppioni.map(d => [d.workflow, d.tipo]), [['Benvenuto', 'esterno']]);
  assert.deepEqual(righeRientriDoppioni(input).filter(riga => riga.includes('Benvenuto')).length, 1);
  assert.ok(!righeRientriDoppioni(input).some(riga => riga.includes('Una volta')));
});

test('un aiutante di messaggi avviato due volte nello stesso percorso e\' un doppione interno, dopo i giri', () => {
  const input = spec([
    { name: 'Promemoria', trigger: { kind: 'manual' }, steps: [sms] },
    { name: 'Su x', trigger: { kind: 'tag_added', tag: 'x' }, steps: [
      { type: 'add_to_workflow', name: 'Avvia', workflow: 'Promemoria' }, attendi, { type: 'add_contact_tag', name: 'Metti y', tags: ['y'] }] },
    { name: 'Su y', trigger: { kind: 'tag_added', tag: 'y' }, steps: [{ type: 'add_to_workflow', name: 'Avvia', workflow: 'Promemoria' }] },
  ]);
  assert.deepEqual(simulaContatto(input).doppioni.filter(d => d.tipo === 'interno').map(d => d.workflow), ['Promemoria']);
  const righe = righeRientriDoppioni(spec([...input.workflows, ...pingPongFase([]).workflows]));
  assert.match(righe[0], /^Giro fra workflow/);
  assert.ok(righe.findIndex(r => r.startsWith('Messaggi doppi')) > 0);
});

test('uno spec che esplode in percorsi finisce presto e la consegna dice che l\'analisi e\' incompleta', () => {
  const wf = i => ({ name: `W${i}`, trigger: { kind: 'opportunity_changed' }, steps: [
    { type: 'wait', name: 'w', value: i + 1, unit: 'minutes' },
    { type: 'if_else', name: 'c', branches: [
      { name: 'a', conditions: [{ opportunityField: `F${i}`, operator: 'selected', value: 'a' }, { pipeline: 'Vendite', stage: `S${i}` }],
        steps: [{ type: 'update_opportunity_field', name: 'u', field: `G${i}`, value: 'x' }, sms] },
      { name: 'b', conditions: [{ opportunityField: `F${i}`, operator: 'not_selected', value: 'a' }], steps: [sposta(`S${i + 1}`)] }] }] });
  const inizio = performance.now();
  const righe = righeRientriDoppioni(spec(Array.from({ length: 40 }, (_, i) => wf(i))));
  assert.ok(performance.now() - inizio < 20_000);
  assert.match(righe.at(-1), /^Analisi incompleta per \d+ avvii su \d+: i percorsi tagliati possono nascondere un giro, anche certo\.$/);
});

test('le tabelle della simulazione seguono il registro delle azioni', () => {
  const voci = vociAzioni();
  assert.deepEqual([...MESSAGGI].sort(), voci.filter(v => v.messaggioAlContatto).map(v => v.spec).sort());
  assert.deepEqual(Object.entries(ALIAS).sort(), voci.flatMap(v => (v.alias || []).map(a => [a, v.spec])).sort());
  const nomi = nomiAzioni();
  assert.deepEqual(Object.keys(EFFETTI).filter(tipo => !nomi.has(tipo)), []);
});

test('contact_changed su una casella parte da fuori: non finge un cambio di assegnatario', () => {
  const casella = { kind: 'contact_changed', field: 'Vuole il promemoria', option: 'Acceso', event: 'selected' };
  const assegna = { type: 'assign_contact', name: 'Assegna', user: 'Setter' };
  assert.deepEqual(simulaContatto(spec([{ name: 'Casella', trigger: casella, steps: [assegna, sms] }])).cicli, []);
  assert.ok(simulaContatto(spec([{ name: 'Casella', trigger: casella, steps: [sms] }, { name: 'Gemello', trigger: casella, steps: [sms] }])).doppioni.length > 0,
    'due workflow sulla stessa casella mandano due messaggi');
});
