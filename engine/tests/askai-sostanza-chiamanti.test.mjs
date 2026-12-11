import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

process.env.GHL_LOCATION_ID = 'location-sostanza';
const { classifyAskAi } = await import('../src/askai/protocol.mjs');
const { osserva, chiusura, esitoDialogo, letturaDa } = await import('../src/askai/dialogo.mjs');
const { VERSIONE_CONFRONTO } = await import('../src/askai/sostanza.mjs');

const richiesta = () => ({ destinatariAmmessi: [], servizio: null, passiVisti: [] });
const sms = { id: 'sms-1', type: 'sms', name: 'Messaggio', attributes: { body: 'Ciao' } };
const notifica = { id: 'notifica-1', type: 'internal_notification', name: 'Notifica al titolare',
  attributes: { type: 'notification', notification: { title: 'Promemoria', body: 'Richiama il contatto', userType: 'user', selectedUser: ['utente-estraneo'] } } };
const voce = { n: 1, nome: 'Prova sostanza', richiedeTrigger: false };
const finalizzazione = (pendenze = []) => ({ workflowId: 'workflow-sostanza', outcome: 'complete', pendenze, triggerAttesi: [] });
const scelta = { elemento: 'azione', indice: 0, tipo: 'internal_notification', percorso: 'notification.selectedUser', ruolo: 'destinatario', regola: 'vuoto-sul-server' };
const pendenza = { id: 'req-1', testo: 'Configurare il mittente', disposizione: 'setup_required', motivo: 'Indirizzo da confermare' };

function scena(azioni = [sms], requirements = [], triggers = []) {
  const expected = { actions: structuredClone(azioni), triggers: structuredClone(triggers), name: voce.nome, settings: {} };
  const risultato = {
    contractVersion: 'workflow-authoring-result-v2',
    target: { workflowId: 'workflow-sostanza', locationId: 'location-sostanza' },
    outcome: 'complete', requirements,
    candidate: { name: expected.name, workflowData: { templates: expected.actions }, triggers: expected.triggers },
  };
  const frames = [
    { type: 'tool-input-start', toolCallId: 'finale', toolName: 'finalizeWorkflow' },
    { type: 'tool-output-available', toolCallId: 'finale', output: risultato },
    { type: 'finish', finishReason: 'stop' },
  ];
  return {
    expected,
    exchange: { method: 'POST', url: 'https://offline/workflow/location-sostanza/v3/ai/message',
      response: { status: 200, complete: true, body: frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n' } },
    readback: { id: risultato.target.workflowId, locationId: risultato.target.locationId, status: 'draft', version: 1,
      name: expected.name, templates: structuredClone(expected.actions), triggers: structuredClone(expected.triggers), settings: {} },
  };
}

test('U3 protocollo: una finalizzazione completa conserva la sostanza dopo la normalizzazione di wait', () => {
  const f = scena([{ id: 'wait-1', type: 'wait', name: 'Attendi', attributes: { type: 'time', loopIdentified: true } }]);
  f.readback.templates[0].attributes.loopIdentified = false;
  const esito = classifyAskAi(f.exchange, f.readback, richiesta());
  assert.deepEqual({ kind: esito.kind, esito: esito.confronto?.esito, versione: esito.confronto?.versione },
    { kind: 'finito', esito: 'conforme', versione: VERSIONE_CONFRONTO });
});

test('U3 protocollo: candidato e server uguali con destinatario non ammesso restano parziali', () => {
  const f = scena([notifica]);
  const esito = classifyAskAi(f.exchange, f.readback, richiesta());
  assert.deepEqual({ kind: esito.kind, esito: esito.confronto?.esito }, { kind: 'parziale', esito: 'perdita' });
  assert.match(esito.reason, /destinatario-non-ammesso/);
});

test('U3 osserva: il server puo\' scegliere un form lasciato vuoto, ma conserva un form chiesto', () => {
  const trigger = value => ({ type: 'form_submission', name: 'Modulo inviato', conditions: [{ field: 'form.id', operator: '==', value }] });
  const vuoto = scena([sms], [], [trigger([])]);
  vuoto.readback.triggers[0].conditions[0].value = ['form-deciso-dal-server'];
  const scelto = osserva({ ...vuoto, richiesta: richiesta() });
  assert.equal(scelto.conforme, true);
  assert.equal(scelto.sostanza?.esito, 'conforme');
  assert.equal((scelto.sostanza?.lezioni ?? []).some(l => l.elemento === 'trigger' && l.percorso === 'conditions[0].value' && l.regola === 'deciso-dal-server'), true);

  const chiesto = scena([sms], [], [trigger(['form-chiesto'])]);
  chiesto.readback.triggers[0].conditions[0].value = ['form-diverso'];
  const cambiato = osserva({ ...chiesto, richiesta: richiesta() });
  assert.equal(cambiato.conforme, false);
  assert.equal(cambiato.sostanza?.esito, 'perdita');
});

test('U3 osserva: la richiesta e\' obbligatoria anche se il giornale ne contiene una', () => {
  const f = scena();
  assert.equal(osserva({ ...f, richiesta: richiesta() }).conforme, true);
  assert.throws(() => osserva({ ...f, dialogo: { voce: { ...voce, richiesta: richiesta() }, giri: [] } }), /richiesta.*obbligatoria/);
});

test('U3 osserva: i destinatari vengono dalla richiesta esplicita, non da quella nel giornale', () => {
  const f = scena([notifica]);
  const nelGiornale = { ...richiesta(), destinatariAmmessi: ['utente-estraneo'] };
  const dialogo = { voce: { ...voce, richiesta: nelGiornale }, giri: [] };
  const osservazione = osserva({ ...f, dialogo, richiesta: richiesta() });
  assert.equal(osservazione.conforme, false);
  assert.match(osservazione.sostanza?.perdite ?? '', /destinatario-non-ammesso/);
  assert.equal(osserva({ ...f, dialogo, richiesta: nelGiornale }).conforme, true);
});

test('U3 osserva: passi e impronta del candidato stanno fuori dalla finalizzazione', () => {
  const f = scena();
  const osservazione = osserva({ ...f, richiesta: richiesta() });
  assert.deepEqual(osservazione.finalizzazione, finalizzazione());
  assert.deepEqual(osservazione.passi, [{ id: 'sms-1', name: 'Messaggio', type: 'sms', predecessore: null, idsDelGiro: ['sms-1'],
    contenuto: { id: 'sms-1', type: 'sms', name: 'Messaggio', attributes: { body: 'Ciao' } } }]);
  assert.deepEqual(osservazione.candidato, { sha: createHash('sha256').update(JSON.stringify(f.expected)).digest('hex') });
});

test('U3 chiusura: i campi da scegliere si aggiungono alle pendenze della finalizzazione', () => {
  const f = scena();
  const sostanza = { esito: 'conforme', versione: VERSIONE_CONFRONTO, perdite: 'conforme', daScegliere: [scelta], lezioni: [] };
  const esito = chiusura({ lettura: letturaDa(f.readback), finalizzazione: finalizzazione([pendenza]), conforme: true, voce, sostanza });
  assert.equal(esito.stato, 'chiusa-con-pendenze');
  assert.deepEqual(esito.pendenze, [pendenza, {
    id: null, testo: 'azione internal_notification notification.selectedUser', disposizione: 'setup_required', motivo: 'da scegliere in review',
  }]);
});

test('U3 esitoDialogo: lezioni, scelte e requisiti vengono dall ultima finalizzazione ricontrollata', () => {
  const azioni = [
    { id: 'wait-1', type: 'wait', name: 'Attendi', attributes: { type: 'time', startAfter: { when: 'now', type: 'days', value: 1 }, loopIdentified: true } },
    { id: 'notifica-1', type: 'internal_notification', name: 'Avviso', attributes: {
      type: 'notification', notification: { title: 'Avviso', body: 'Configurare il destinatario', userType: 'user', selectedUser: [] },
    } },
  ];
  const requisito = (id, sourceText) => ({ id, disposition: 'setup_required', sourceText, reason: 'Da scegliere in review' });
  const f = scena(azioni, [requisito('precedente', 'Configurazione precedente')]);
  f.readback.templates[0].attributes.loopIdentified = false;
  const prima = osserva({ ...f, richiesta: richiesta() });
  assert.equal(prima.conforme, true);
  assert.deepEqual(prima.sostanza.lezioni.map(l => l.regola), ['derivato:wait-loopIdentified']);
  const dopo = structuredClone(azioni);
  dopo[0].attributes.loopIdentified = false;
  const finale = scena(dopo, [requisito('ultima', 'Configurare il destinatario')]);
  const ultima = osserva({ ...finale, richiesta: richiesta() });
  const dialogo = { schema: 1, voce, workflowId: finale.readback.id, inizioPassaggio: 0, fine: { motivo: 'chiudi' },
    giri: [{ osservazione: prima, mossa: { kind: 'prompt' } }, { osservazione: ultima, mossa: { kind: 'chiudi' } }] };
  const esito = esitoDialogo(dialogo);
  assert.equal(esito.stato, 'chiusa-con-pendenze');
  assert.deepEqual(esito.lezioni, []);
  assert.deepEqual(esito.daScegliere, [{ elemento: 'azione', indice: 1, tipo: 'internal_notification',
    percorso: 'notification.selectedUser', ruolo: 'destinatario', regola: 'vuoto-sul-server' }]);
  assert.deepEqual(esito.pendenze.map(p => p.id), ['ultima', null]);
  assert.deepEqual(esito.pendenze.map(p => p.testo), ['Configurare il destinatario', 'azione internal_notification notification.selectedUser']);
});

test('U3 chiusura: una perdita descrive il campo perso al posto del motivo generico', () => {
  const f = scena();
  const sostanza = { esito: 'perdita', versione: VERSIONE_CONFRONTO, perdite: 'contenuto-perso azione[sms].body', daScegliere: [], lezioni: [] };
  const esito = chiusura({ lettura: letturaDa(f.readback), finalizzazione: finalizzazione(), conforme: false, voce, sostanza });
  assert.equal(esito.stato, 'incompleta');
  assert.equal(esito.perche, 'contenuto-perso azione[sms].body');
});

test('U3 osserva: un passo tolto dichiarato usa le pendenze della stessa finalizzazione', async () => {
  const requirements = [{ id: 'req-risentire', disposition: 'setup_required', sourceText: 'Risentire il proprietario', reason: 'Passo tolto, da rimettere in review' }];
  const f = scena([sms], requirements);
  const domanda = { ...richiesta(), pendenzeAperte: ['Una pendenza vecchia senza relazione'],
    passiVisti: [{ id: 'task-tolta', name: 'Risentire il proprietario', type: 'add_task', predecessore: null, idsDelGiro: ['sms-1', 'task-tolta'] }] };
  const osservazione = osserva({ ...f, richiesta: domanda });
  assert.equal(osservazione.conforme, true);
  assert.deepEqual((osservazione.sostanza?.daScegliere ?? []).filter(p => p.regola === 'passo-tolto-dichiarato').map(p => [p.tipo, p.regola]),
    [['add_task', 'passo-tolto-dichiarato']]);
  // Il dialogo chiude (un messaggio non lo rimette), ma il passo tolto e' logica mancante, non configurazione.
  const verdetto = chiusura({ lettura: osservazione.lettura, finalizzazione: osservazione.finalizzazione, conforme: true, voce, sostanza: osservazione.sostanza });
  assert.deepEqual([verdetto.stato, verdetto.pendenze.map(p => p.disposizione)], ['chiusa-con-pendenze', ['setup_required', 'passo-tolto']]);
  const { esitiRiserva } = await import('../src/run/riserva-askai.mjs');
  const [riga] = esitiRiserva({ items: [{ name: 'V' }] }, { workflows: [{ nomeRichiesto: 'V', ok: true, attempted: true, id: 'workflow-sostanza', steps: 1, status: 'draft', pendenze: verdetto.pendenze }] });
  assert.equal(riga.chiusa, false, 'un passo tolto non consegna la voce come chiusa');
  assert.match(riga.motivo, /non ha costruito 1 requisiti della fonte: \(passo-tolto\) "Risentire il proprietario" tolto/);
  assert.deepEqual(riga.pendenze.map(p => p.disposizione), ['setup_required']);
  const soddisfatta = scena([sms], [{ ...requirements[0], disposition: 'satisfied' }]);
  const dopo = osserva({ ...soddisfatta, richiesta: domanda });
  assert.equal(dopo.conforme, false);
  assert.match(dopo.sostanza?.perdite ?? '', /passo-tolto/);
});
