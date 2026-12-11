import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { confrontaSostanza, passiDi, salvato, SENZA_RICHIESTA, VERSIONE_CONFRONTO } from '../src/askai/sostanza.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/askai/sostanza/codice-filtri-regressioni.json', import.meta.url)));
const codice = code => ({ id: 'codice', type: 'custom_code', name: 'Calcolo', attributes: { code, language: 'javascript' } });
const confronta = (actions, templates, triggers = [], serverTriggers = triggers, richiesta = SENZA_RICHIESTA) =>
  confrontaSostanza({ actions, triggers }, { status: 'draft', templates, triggers: serverTriggers }, richiesta);

for (const caso of fixture.codice) {
  test(`custom_code conserva ${caso.nome}`, () => {
    const c = confronta([codice(caso.candidato)], [codice(caso.server)]);
    assert.equal(c.esito, 'perdita');
    assert.equal(salvato(c), false);
    assert.ok(c.differenze.some(d => d.percorso === 'code' && d.regola === 'contenuto-cambiato'));
  });
}

test('custom_code identico conserva il salvataggio', () => {
  const azione = codice(fixture.codice[0].candidato);
  assert.equal(confronta([azione], [structuredClone(azione)]).esito, 'conforme');
});

test('un nuovo id con codice semanticamente diverso non sostituisce il passo storico', () => {
  const nota = { id: 'nota', type: 'add_notes', attributes: { html: 'Avvio' }, next: 'vecchio' };
  const vecchio = { ...codice(fixture.codice[0].candidato), id: 'vecchio', parentKey: 'nota', parent: 'nota' };
  const nuovo = { ...codice(fixture.codice[0].server), id: 'nuovo', parentKey: 'nota', parent: 'nota' };
  const actions = [{ ...nota, next: 'nuovo' }, nuovo];
  const c = confronta(actions, structuredClone(actions), [], [],
    { ...SENZA_RICHIESTA, passiVisti: passiDi({ actions: [nota, vecchio] }) });
  assert.equal(c.esito, 'perdita');
  assert.ok(c.differenze.some(d => d.regola === 'passo-tolto'));
  assert.equal(c.differenze.some(d => d.regola === 'passo-sostituito'), false);
});

for (const [nome, modifica] of [
  ['cambiati', t => { t.filters = ['status = Draft']; }],
  ['rimossi', t => { delete t.filters; }],
  ['aggiunti', t => { t.filters.push('total > 100'); }],
  ['aggiunti a un candidato senza filters', (t, candidato) => { delete candidato.filters; }],
]) test(`trigger filters ${nome} impediscono il falso verde anche con conditions intatte`, () => {
  const candidato = structuredClone(fixture.trigger);
  const server = structuredClone(candidato);
  modifica(server, candidato);
  const azione = codice('return 1;');
  const c = confronta([azione], [azione], [candidato], [server]);
  assert.equal(c.esito, 'perdita');
  assert.equal(salvato(c), false);
  assert.ok(c.differenze.some(d => d.elemento === 'trigger' && d.percorso.startsWith('filters') && d.classe === 'perdita'));
});

test('trigger filters identici conservano il salvataggio', () => {
  const azione = codice('return 1;');
  const c = confronta([azione], [azione], [fixture.trigger], [structuredClone(fixture.trigger)]);
  assert.equal(c.esito, 'conforme');
  assert.equal(salvato(c), true);
});

test('trigger filters con spazi dentro una stringa conservano il valore letterale', () => {
  const candidato = { ...structuredClone(fixture.trigger), filters: ["name = 'a  b'"] };
  const server = { ...structuredClone(candidato), filters: ["name = 'a b'"] };
  const azione = codice('return 1;');
  const c = confronta([azione], [azione], [candidato], [server]);
  assert.equal(c.esito, 'perdita');
  assert.equal(salvato(c), false);
});

test('i testi dei messaggi continuano a normalizzare gli spazi', () => {
  const azione = { id: 'sms', type: 'sms', attributes: { body: 'Ciao  cliente' } };
  const server = { ...azione, attributes: { body: 'Ciao cliente' } };
  assert.equal(confronta([azione], [server]).esito, 'conforme');
});

test('la versione invalida le prove precedenti alla correzione di codice e filtri', () => {
  assert.notEqual(VERSIONE_CONFRONTO, 'sostanza-v4-b21ae79f');
});
