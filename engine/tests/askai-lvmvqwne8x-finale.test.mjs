import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  apriDialogo, registraPrompt, osserva, avanza, chiudiDialogo, limitiDialogo,
} from '../src/askai/dialogo.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/askai-v3/lvmvqwne8x-finale.json', import.meta.url)));
const NOW = 1_000_000;
const richiesta = { destinatariAmmessi: [], servizio: null, passiVisti: [] };
const nuovo = voce => registraPrompt(apriDialogo({ voce,
  limiti: limitiDialogo({ laneDeadline: NOW + 3_600_000, generazioniMax: 6 }),
}), { at: new Date(NOW).toISOString() });

test('LVmvqwne8x: la finalizzazione registrata chiude un dialogo nuovo con una generazione', () => {
  const { voce, exchange, readback } = fixture();
  const osservazione = osserva({ exchange, readback, richiesta });
  assert.equal(osservazione.kind, 'finito');
  assert.equal(osservazione.conforme, true);
  const passo = avanza(nuovo(voce), osservazione, { now: NOW });
  assert.equal(passo.kind, 'fine');
  assert.equal(passo.esito.stato, 'chiusa');
  assert.equal(passo.esito.motivo, 'finito');
  assert.equal(passo.esito.generazioni, 1);
  assert.equal(passo.esito.lettura.azioni, 1);
  assert.deepEqual(passo.esito.lettura.trigger, ['contact_created']);
});

test('LVmvqwne8x: perdere il testo della nota richiede riparazione e impedisce la chiusura conforme', () => {
  const { voce, exchange, readback } = fixture();
  readback.templates[0].attributes.html = '';
  const osservazione = osserva({ exchange, readback, richiesta });
  assert.equal(osservazione.conforme, false);
  assert.equal(osservazione.sostanza.esito, 'perdita');
  const passo = avanza(nuovo(voce), osservazione, { now: NOW });
  assert.equal(passo.kind, 'chiedi');
  assert.deepEqual(passo.domanda.lecite, ['scrivi', 'chiudi']);
  const fine = chiudiDialogo(passo.dialogo, { kind: 'chiudi' }, { now: NOW });
  assert.equal(fine.esito.stato, 'incompleta');
  assert.equal(fine.esito.generazioni, 1);
});
