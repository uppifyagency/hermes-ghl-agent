import { confrontaSostanza, SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyAskAi } from '../src/askai/protocol.mjs';
import { osserva } from '../src/askai/dialogo.mjs';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/askai-v3/${name}.json`, import.meta.url)));

test('AI1R 04.1: [DONE] dopo finalizeWorkflow v2 senza finish e una generazione conclusa', () => {
  const { exchange, readback } = fixture('antica-done-senza-finish-350');
  const esito = classifyAskAi(exchange);
  assert.equal(esito.kind, 'generato');
  assert.equal(esito.terminal, true);
  assert.equal(confrontaSostanza(esito.expected, readback, SENZA_RICHIESTA).esito, 'conforme');
  const osservazione = osserva({ richiesta: SENZA_RICHIESTA, exchange, readback });
  assert.equal(osservazione.kind, 'finito');
  assert.equal(osservazione.conforme, true);
});

for (const id of [275, 361]) {
  test(`AI1R 04.1, exchange di controllo ${id}: [DONE] senza finalizzazione resta non terminale`, () => {
    const esito = classifyAskAi(fixture(`antica-done-senza-finish-${id}`).exchange);
    assert.equal(esito.kind, 'incerto');
    assert.equal(esito.terminal, false);
  });
}
