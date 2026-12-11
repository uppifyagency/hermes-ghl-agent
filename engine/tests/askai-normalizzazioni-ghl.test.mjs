import { confrontaSostanza, SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyAskAi } from '../src/askai/protocol.mjs';
import { osserva } from '../src/askai/dialogo.mjs';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/askai-v3/${name}.json`, import.meta.url)));

for (const [nome, voce] of [
  ['antica-facebook-select', 'AI1R 01.2, pagina null -> "" e form [] -> ["select"]'],
  ['bakery-form-select', 'AI-bisR 10, form [] -> ["select"]'],
  ['antica-wait-loop', 'AI1R 04.2, wait loopIdentified true -> false'],
  ['bakery-wait-loop', 'AI-bisR 15, wait loopIdentified true -> false'],
]) {
  test(`${voce}: la rilettura normalizzata da GHL e' conforme al candidato`, () => {
    const { exchange, readback } = fixture(nome);
    const osservazione = osserva({ richiesta: SENZA_RICHIESTA, exchange, readback });
    assert.equal(osservazione.kind, 'parziale');
    assert.equal(osservazione.conforme, true);
  });
}

test('AI1R 05.1, 6 azioni attese e 0 template salvati: resta non conforme', () => {
  const { exchange, readback } = fixture('antica-salvato-vuoto');
  assert.equal(classifyAskAi(exchange).expected.actions.length, 6);
  assert.equal(readback.templates.length, 0);
  assert.equal(osserva({ richiesta: SENZA_RICHIESTA, exchange, readback }).conforme, false);
});

test('derivato: un form vuoto nel candidato scelto dal server e\' una lezione', () => {
  const { exchange, readback } = fixture('bakery-form-select');
  const scelto = structuredClone(readback);
  scelto.triggers[0].conditions[0].value = ['form-scelto-in-review'];
  const confronto = confrontaSostanza(classifyAskAi(exchange).expected, scelto, SENZA_RICHIESTA);
  assert.equal(confronto.esito, 'conforme');
  assert.ok(confronto.differenze.some(d => d.regola === 'deciso-dal-server' && d.percorso === 'conditions[0].value'));
});

test('derivato: un form chiesto nel candidato cambiato dal server resta una perdita', () => {
  const { exchange, readback } = fixture('bakery-form-select');
  const expected = structuredClone(classifyAskAi(exchange).expected);
  expected.triggers[0].conditions[0].value = ['form-chiesto'];
  const diverso = structuredClone(readback);
  diverso.triggers[0].conditions[0].value = ['form-diverso'];
  assert.equal(confrontaSostanza(expected, diverso, SENZA_RICHIESTA).esito, 'perdita');
});

test('derivato: le normalizzazioni valgono in una sola direzione', () => {
  const { exchange, readback } = fixture('antica-wait-loop');
  const expected = structuredClone(classifyAskAi(exchange).expected);
  const i = expected.actions.findIndex(a => a.attributes?.loopIdentified === true);
  expected.actions[i].attributes.loopIdentified = false;
  const server = structuredClone(readback);
  server.templates[i].attributes.loopIdentified = true;
  assert.equal(confrontaSostanza(expected, server, SENZA_RICHIESTA).esito, 'perdita');
});
