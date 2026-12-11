import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { osserva, esitoDialogo, ripresaVoce } from '../src/askai/dialogo.mjs';
import { fixtureRivalutazione } from './helpers/askai-rivalutazione-fixture.mjs';

const giornale = () => JSON.parse(readFileSync(new URL('./fixtures/askai-v3/antica-anniversario-dialogo.json', import.meta.url)));

test('AI1R 07.4 legacy: i booleani e la stessa impronta non provano la conformita corrente', () => {
  const dialogo = giornale();
  const [, giro2, giro3] = dialogo.giri;
  assert.equal(giro2.osservazione.conforme, true);
  assert.equal(giro3.osservazione.conforme, false);
  assert.equal(giro3.osservazione.lettura.impronta, giro2.osservazione.lettura.impronta);
  const esito = esitoDialogo(dialogo);
  assert.equal(esito.stato, 'incompleta');
  assert.deepEqual(esito.pendenze.map(p => p.id), ['req_01', 'req_02']);
  assert.equal(esito.motivo, 'chiudi');
  assert.equal(ripresaVoce(dialogo, giro3.osservazione.lettura), 'da-rivalutare');
});

test('derivato: se la rilettura e\' cambiata dopo il giro conforme, la voce resta incompleta', () => {
  const dialogo = giornale();
  dialogo.giri[2].osservazione.lettura.impronta = 'impronta-di-un-draft-diverso';
  assert.equal(esitoDialogo(dialogo).stato, 'incompleta');
});

test('derivato: senza un giro conforme la voce resta incompleta', () => {
  const dialogo = giornale();
  dialogo.giri[1].osservazione.conforme = false;
  assert.equal(esitoDialogo(dialogo).stato, 'incompleta');
});

test('AI1R 07.4 ricalcolata: chiude con le ultime requirements e le pendenze derivate dalla rilettura', t => {
  const f = fixtureRivalutazione(t, 'antica-07-4');
  const osservazioni = f.exchanges.map(exchange => osserva({ exchange, readback: structuredClone(f.readback),
    richiesta: { ...f.destinatari, passiVisti: [] } }));
  assert.deepEqual(osservazioni.map(o => o.conforme), [true, true]);
  const dialogo = { ...f.journal, giri: osservazioni.map((osservazione, i) => ({ n: i + 1, osservazione,
    mossa: { kind: i ? 'chiudi' : 'prompt' } })) };
  const esito = esitoDialogo(dialogo);
  assert.equal(esito.stato, 'chiusa-con-pendenze');
  assert.deepEqual(esito.pendenze.filter(p => p.id !== null).map(p => p.id), ['req_01', 'req_02']);
  assert.deepEqual(esito.pendenze.filter(p => p.id === null).map(p => p.testo), [
    'azione add_associated_records_of_an_opportunity_to_workflow associatedObject',
    'trigger custom_date_reminder conditions{opportunity.customFields}.value',
    'trigger custom_date_reminder conditions',
  ]);
});
