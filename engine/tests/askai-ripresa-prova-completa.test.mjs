import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { esitoDialogo, letturaDa, ripresaVoce } from '../src/askai/dialogo.mjs';
import { VERSIONE_CONFRONTO } from '../src/askai/sostanza.mjs';

function scenario() {
  const candidato = { name: 'Voce', actions: [{ id: 'a', type: 'sms', attributes: { body: 'Ciao' } }], triggers: [{ type: 'contact_created', filters: { tag: 'originale' } }], settings: { stopOnResponse: true } };
  const back = { id: 'wf', locationId: 'L', name: 'Voce', status: 'draft', templates: candidato.actions, triggers: candidato.triggers, settings: candidato.settings };
  const osservazione = { kind: 'finito', conforme: true, lettura: letturaDa(back),
    candidato: { sha: createHash('sha256').update(JSON.stringify(candidato)).digest('hex') },
    finalizzazione: { workflowId: 'wf', outcome: 'complete', pendenze: [], triggerAttesi: [] },
    sostanza: { versione: VERSIONE_CONFRONTO },
    verifica: { candidato, readback: back, richiesta: { destinatariAmmessi: [], servizio: null, passiVisti: [] } } };
  return { back, dialogo: { voce: { nome: 'Voce' }, workflowId: 'wf', fine: { motivo: 'chiudi' }, giri: [{ osservazione }] } };
}

for (const [nome, muta] of [
  ['impostazione', b => { b.settings.stopOnResponse = false; }],
  ['parent', b => { b.templates[0].parent = 'manuale'; }],
  ['filters trigger', b => { b.triggers[0].filters.tag = 'diverso'; }],
]) test(`ripresa: ${nome} cambiato non eredita un verde storico`, () => {
  const { back, dialogo } = scenario();
  assert.equal(esitoDialogo(dialogo).stato, 'chiusa');
  const corrente = structuredClone(back);
  muta(corrente);
  assert.equal(ripresaVoce(dialogo, letturaDa(corrente)), 'modificata');
});

test('ripresa: status ignoto non riusa un verde storico', () => {
  const { back, dialogo } = scenario();
  assert.equal(ripresaVoce(dialogo, letturaDa({ ...back, status: null })), 'non-provata');
});

test('ripresa: pubblicato e cancellato restano intatti senza risultare ok', () => {
  const { back, dialogo } = scenario();
  assert.equal(ripresaVoce(dialogo, letturaDa({ ...back, status: 'published' })), 'protetta');
  assert.equal(ripresaVoce(dialogo, null), 'eliminata');
});

test('ripresa: lettura completa identica conserva il verde, legacy ridotto richiede rivalutazione', () => {
  const { back, dialogo } = scenario();
  assert.equal(ripresaVoce(dialogo, letturaDa(back)), 'chiusa');
  delete dialogo.giri[0].osservazione.verifica;
  delete dialogo.giri[0].osservazione.lettura.improntaCompleta;
  assert.equal(ripresaVoce(dialogo, letturaDa(back)), 'da-rivalutare');
});
