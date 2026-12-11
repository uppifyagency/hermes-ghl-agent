import test from 'node:test';
import assert from 'node:assert/strict';
import { confrontaSostanza, passiDi, SENZA_RICHIESTA, VERSIONE_CONFRONTO } from '../src/askai/sostanza.mjs';
import { A } from '../src/ghl/wf-schema.mjs';

const confrontoCampo = (candidato, server, campo = 'body') => {
  const passo = { id: 'sms-1', type: 'sms', name: 'Messaggio', attributes: { body: 'Ciao', [campo]: candidato } };
  const riletto = structuredClone(passo);
  riletto.attributes[campo] = server;
  return confrontaSostanza({ actions: [passo], triggers: [] }, { status: 'draft', templates: [riletto], triggers: [] }, SENZA_RICHIESTA);
};

for (const [nome, candidato, server, campo] of [
  ['SMS da stringa a oggetto', 'Ciao', { value: 'Ciao' }, 'body'],
  ['SMS da stringa a lista con lo stesso testo', 'Ciao', ['Ciao'], 'body'],
  ['SMS da lista a stringa con lo stesso testo', ['Ciao'], 'Ciao', 'body'],
  ['SMS da stringa vuota a oggetto pieno', '', { value: 'Ciao' }, 'body'],
  ['riferimento da lista vuota a oggetto vuoto', [], {}, 'templateId'],
  ['riferimento da oggetto vuoto a lista vuota', {}, [], 'templateId'],
]) {
  test(`categoria: ${nome} e' una perdita sul campo intero`, () => {
    const c = confrontoCampo(candidato, server, campo);
    assert.equal(c.esito, 'perdita');
    assert.deepEqual(c.differenze.filter(d => d.classe === 'perdita').map(d => [d.percorso, d.ruolo, d.regola]),
      [[campo, campo === 'body' ? 'testo' : 'riferimento', 'categoria-cambiata']]);
  });
}

test('categoria: null e assenza restano vacanti, e numero e stringa conservano la stessa sostanza', () => {
  for (const [candidato, server] of [[null, ''], [null, []], [null, {}], ['', null], [[], null], [{}, null], [undefined, { value: 'scelto dal server' }], [3, '3']]) {
    assert.equal(confrontoCampo(candidato, server, 'templateId').esito, 'conforme');
  }
});

test('categoria: il destinatario stringa lasciato come select sul server resta da scegliere', () => {
  const passo = { id: 'notifica-1', type: 'internal_notification', attributes: { type: 'notification',
    notification: { title: 'Richiamare', body: 'Telefonare domani', userType: 'user', selectedUser: 'utente-chiesto' } } };
  const server = structuredClone(passo);
  server.attributes.notification.selectedUser = ['select'];
  const c = confrontaSostanza({ actions: [passo], triggers: [] }, { status: 'draft', templates: [server], triggers: [] },
    { destinatariAmmessi: ['utente-chiesto'], servizio: null, passiVisti: [] });
  assert.equal(c.esito, 'conforme');
  assert.ok(c.daScegliere.some(d => d.ruolo === 'destinatario'));
  assert.equal(c.differenze.some(d => d.regola === 'categoria-cambiata'), false);
});

test('categoria: la revisione del confronto invalida le prove precedenti alla correzione', () => {
  assert.notEqual(VERSIONE_CONFRONTO, 'sostanza-v2-b21ae79f');
});

const sostituzione = (nuovo, { legacy = false, nomeStorico = 'SMS richiesto', pendenzeAperte = [] } = {}) => {
  const prima = { actions: [
    { id: 'inizio', type: 'add_notes', name: 'Inizio', attributes: { html: 'Avvio' }, next: 'sms-vecchio' },
    { id: 'sms-vecchio', type: 'sms', name: nomeStorico, attributes: { body: 'Risentire il cliente domani' }, parentKey: 'inizio', parent: 'inizio' },
  ], triggers: [] };
  const dopo = { actions: [
    { ...structuredClone(prima.actions[0]), next: 'passo-nuovo' },
    { id: 'passo-nuovo', parentKey: 'inizio', parent: 'inizio', ...nuovo },
  ], triggers: [] };
  const visti = passiDi(prima).map(p => {
    if (!legacy) return p;
    const { contenuto, ...senzaContenuto } = p;
    return senzaContenuto;
  });
  return confrontaSostanza(dopo, { status: 'draft', templates: structuredClone(dopo.actions), triggers: [] },
    { ...SENZA_RICHIESTA, passiVisti: visti, pendenzeAperte });
};

for (const nuovo of [
  { type: 'add_contact_tag', name: 'Tag del cliente', attributes: { tags: ['richiamo'] } },
  { type: 'sms', name: 'Promemoria cliente', attributes: { body: 'Testo diverso' } },
]) test(`sostituzione dichiarata: ${nuovo.type} non equivalente resta perdita`, () => {
  const c = sostituzione(nuovo, { nomeStorico: 'Promemoria cliente', pendenzeAperte: ['Promemoria cliente da rimettere in review'] });
  assert.equal(c.esito, 'perdita');
  assert.ok(c.differenze.some(d => d.regola === 'passo-tolto'));
  assert.equal(c.daScegliere.some(d => d.regola === 'passo-tolto-dichiarato'), false);
});

for (const [nome, nuovo, opzioni] of [
  ['SMS rimpiazzato da un tag', { type: 'add_contact_tag', name: 'Tag al posto del messaggio', attributes: { tags: ['richiamo'] } }],
  ['SMS dello stesso tipo con corpo diverso', { type: 'sms', name: 'SMS riscritto', attributes: { body: 'Contenuto diverso' } }],
  ['SMS omonimo con corpo diverso', { type: 'sms', name: 'SMS richiesto', attributes: { body: 'Contenuto diverso' } }],
  ['SMS senza prova del contenuto storico', { type: 'sms', name: 'SMS riscritto', attributes: { body: 'Risentire il cliente domani' } }, { legacy: true }],
]) {
  test(`sostituzione: ${nome} resta un passo perso`, () => {
    const c = sostituzione(nuovo, opzioni);
    assert.equal(c.esito, 'perdita');
    assert.ok(c.differenze.some(d => d.regola === 'passo-tolto' && d.tipo === 'sms'));
    assert.equal(c.differenze.some(d => d.regola === 'passo-sostituito'), false);
  });
}

test('sostituzione: un nuovo id conserva il passo quando tipo e contenuto sono identici', () => {
  const c = sostituzione({ type: 'sms', name: 'SMS richiesto', attributes: { body: 'Risentire il cliente domani' } });
  assert.equal(c.esito, 'conforme');
  assert.equal(c.differenze.some(d => d.classe === 'perdita'), false);
});

test('sostituzione: i passi visti conservano lo snapshot completo senza dipendere dal candidato mutabile', () => {
  const candidato = { actions: [{ id: 'sms-1', type: 'sms', name: 'SMS', attributes: { body: 'Testo richiesto' } }] };
  const [visto] = passiDi(candidato);
  assert.deepEqual(visto.contenuto, candidato.actions[0]);
  candidato.actions[0].attributes.body = 'Testo modificato dopo lo snapshot';
  assert.equal(visto.contenuto.attributes.body, 'Testo richiesto');
});

test('sostituzione: la revisione invalida anche le prove con la sola correzione di categoria', () => {
  assert.notEqual(VERSIONE_CONFRONTO, 'sostanza-v3-b21ae79f');
});

test('sostituzione: un goal con un filtro AND aggiunto non conserva il contenuto del passo visto', () => {
  const goal = { ...A.goal({ name: 'Obiettivo lead', tag: 'lead', azione: 'exit' }),
    id: 'goal-vecchio', parentKey: 'nota', parent: 'nota' };
  const nota = { id: 'nota', type: 'add_notes', name: 'Inizio', attributes: { html: 'Avvio' }, next: goal.id };
  const prima = { actions: [nota, goal], triggers: [] };
  const nuovo = structuredClone(goal);
  nuovo.id = 'goal-nuovo';
  const filtro = structuredClone(nuovo.attributes.segments[0].conditions[0]);
  filtro.id = '00000000-0000-4000-8000-000000000002';
  filtro.extras.tags = ['vip'];
  nuovo.attributes.segments[0].conditions.push(filtro);

  const stessoId = { ...structuredClone(nuovo), id: goal.id };
  const diretto = confrontaSostanza(prima, { status: 'draft', templates: [structuredClone(nota), stessoId], triggers: [] }, SENZA_RICHIESTA);
  assert.equal(diretto.esito, 'perdita');
  assert.ok(diretto.differenze.some(d => d.regola === 'condizione-aggiunta'));

  const dopo = { actions: [{ ...structuredClone(nota), next: nuovo.id }, nuovo], triggers: [] };
  const c = confrontaSostanza(dopo, { status: 'draft', templates: structuredClone(dopo.actions), triggers: [] },
    { ...SENZA_RICHIESTA, passiVisti: passiDi(prima) });
  assert.equal(c.esito, 'perdita');
  assert.ok(c.differenze.some(d => d.regola === 'passo-tolto' && d.tipo === 'workflow_goal'));
  assert.equal(c.differenze.some(d => d.regola === 'passo-sostituito'), false);
});
