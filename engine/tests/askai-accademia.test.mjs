import { SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { avanza, apriDialogo, limitiDialogo, registraPrompt, registraMossa, osserva, parseMossa } from '../src/askai/dialogo.mjs';
const f = JSON.parse(readFileSync(new URL('./fixtures/askai-v3/accademia-trigger-continuation.json', import.meta.url)));
const now = 1000000;
const nuovo = (limiti = {}) => registraPrompt(apriDialogo({ voce: { nome: 'Accademia' }, limiti: { ...limitiDialogo({ laneDeadline: now + 3600000, generazioniMax: 6 }), ...limiti } }), { at: 'x' });
const domanda = { lecite: ['scegli', 'chiudi'], osservazione: f.card };
test('card reale DLGL1 rifiuta solo nome per testo e mapping, conserva nome e trigger', () => {
  const card = JSON.parse(readFileSync(new URL('./fixtures/askai-v3/card-passi-disabilitati.json', import.meta.url)));
  const q = card.domande[0];
  const scegli = opzione => parseMossa({ kind: 'scegli', risposte: [{ domandaId: q.id, opzione }] }, { ...domanda, osservazione: card });
  for (const opzione of ['name_only', 'Solo nome del workflow in bozza']) assert.equal(scegli(opzione).ok, false);
  assert.equal(scegli('name_and_trigger_only').ok, true);
});
for (const option of f.card.domande[0].opzioni.slice(0, 3).filter((_, i) => i !== 1)) {
  for (const opzione of [option.testo, option.mapping]) test(`card reale rifiuta omissione trigger ${opzione}`, () => {
    const result = parseMossa({ kind: 'scegli', risposte: [{ domandaId: f.card.domande[0].id, opzione }] }, domanda);
    assert.equal(result.ok, false);
    assert.match(result.motivo, /trigger|avvio/);
  });
}
test('card reale ammette la costruzione dell avvio; lecito chiudere per fonte incompatibile', () => {
  assert.equal(parseMossa({ kind: 'scegli', risposte: [{ domandaId: f.card.domande[0].id, opzione: 'unfiltered_opportunity_changes' }] }, domanda).ok, true);
  assert.equal(parseMossa({ kind: 'chiudi', perche: 'Il trigger senza filtro contraddice la fonte.' }, domanda).ok, true);
});
test('controllo continuation_required catturato e riletto da inspect e pendente anche con DONE', () => {
  const o = osserva({ richiesta: SENZA_RICHIESTA, inspect: f['344'] });
  assert.equal(o.kind, 'pendente');
  assert.ok(o.runId);
});
test('fermo incerta con rilettura riapre e Continue una volta, senza nuovo prompt', () => {
  let d = nuovo();
  let p = avanza(d, f.finale, { now });
  assert.deepEqual(p.mossa, { kind: 'riapri' });
  d = registraMossa(p.dialogo, p.mossa, { at: 'x' });
  p = avanza(d, { ...osserva({ richiesta: SENZA_RICHIESTA, inspect: f['344'] }), lettura: f.finale.lettura }, { now });
  assert.equal(p.mossa.kind, 'riprendi');
  d = registraMossa(p.dialogo, p.mossa, { at: 'x' });
  p = avanza(d, f.finale, { now });
  assert.equal(p.kind, 'fine');
  assert.equal(p.esito.motivo, 'senza-progresso');
});
test('recupero incerta richiede rilettura stessa identita e rispetta limiti', () => {
  assert.equal(avanza(nuovo(), { ...f.finale, lettura: null }, { now }).kind, 'fine');
  assert.equal(avanza({ ...nuovo(), workflowId: 'altro' }, f.finale, { now }).kind, 'fine');
  assert.equal(avanza(nuovo({ generazioniMax: 1 }), f.finale, { now }).esito.motivo, 'budget-voce');
  assert.equal(avanza(nuovo({ scadenzaMs: now - 1 }), f.finale, { now }).esito.motivo, 'tempo');
  for (const causa of ['rate-limit', 'budget-giornaliero']) assert.equal(avanza(nuovo(), { ...f.finale, causa }, { now }).esito.motivo, causa);
});
test('Continue conserva deadline e budget, non ripete lo stesso runId', () => {
 const o = { ...osserva({ richiesta: SENZA_RICHIESTA, inspect: f['344'] }), lettura: f.finale.lettura };
 assert.equal(avanza(nuovo({ scadenzaMs: now + 1 }), o, { now }).esito.motivo, 'tempo');
 assert.equal(avanza(nuovo({ generazioniMax: 1 }), o, { now }).esito.motivo, 'budget-voce');
 const p = avanza(nuovo(), o, { now });
 const d = registraMossa(p.dialogo, p.mossa, { at: 'x' });
 assert.equal(avanza(d, o, { now }).esito.motivo, 'senza-progresso');
});
