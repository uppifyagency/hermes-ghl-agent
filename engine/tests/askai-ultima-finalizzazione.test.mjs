import test from 'node:test';
import assert from 'node:assert/strict';
import { osserva, esitoDialogo } from '../src/askai/dialogo.mjs';

const voce = { n: 1, nome: 'Ultima finalizzazione', richiedeTrigger: false };
const richiesta = () => ({ destinatariAmmessi: [], servizio: null, passiVisti: [] });
const sms = (id, body) => ({ id, type: 'sms', name: id, attributes: { body } });
const readback = (templates, settings = {}) => ({ id: 'wf', locationId: 'L', name: voce.nome, version: 1, status: 'draft', templates, triggers: [], settings });

function exchange(actions, { settings = {}, requirements = [] } = {}) {
  const finalization = { contractVersion: 'workflow-authoring-result-v2', target: { workflowId: 'wf', locationId: 'L' }, outcome: 'complete', requirements,
    candidate: { ...settings, name: voce.nome, workflowData: { templates: actions }, triggers: [] } };
  const frames = [
    { type: 'tool-input-start', toolCallId: 'f', toolName: 'finalizeWorkflow' },
    { type: 'tool-output-available', toolCallId: 'f', output: finalization },
    { type: 'finish', finishReason: 'stop' },
  ];
  return { method: 'POST', url: 'https://offline/workflow/L/v3/ai/message', response: { status: 200, complete: true,
    body: frames.map(f => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n' } };
}

const dialogo = osservazioni => ({ schema: 1, voce, workflowId: 'wf', inizioPassaggio: 0, fine: { motivo: 'chiudi' },
  giri: osservazioni.map((osservazione, i) => ({ n: i + 1, osservazione, mossa: { kind: i ? 'chiudi' : 'prompt' } })) });

test('ultima finalizzazione: un secondo SMS non salvato non eredita il verde del giro precedente', () => {
  const primo = sms('sms-1', 'Primo messaggio');
  const back = readback([primo]);
  const prima = osserva({ exchange: exchange([primo]), readback: back, richiesta: richiesta() });
  const requirement = { id: 'r2', disposition: 'setup_required', sourceText: 'Confermare il mittente del secondo messaggio', reason: 'Da scegliere in review' };
  const ultima = osserva({ exchange: exchange([{ ...primo, next: 'sms-2' }, { ...sms('sms-2', 'Secondo messaggio richiesto'), parentKey: 'sms-1' }],
    { requirements: [requirement] }), readback: back, richiesta: richiesta() });
  assert.equal(prima.conforme, true);
  assert.equal(ultima.conforme, false);
  assert.equal(prima.lettura.impronta, ultima.lettura.impronta);
  assert.match(ultima.sostanza.perdite, /numero-azioni/);
  const esito = esitoDialogo(dialogo([prima, ultima]));
  assert.equal(esito.stato, 'incompleta');
  assert.match(esito.perche, /numero-azioni/);
  assert.deepEqual(esito.pendenze, ultima.finalizzazione.pendenze);
});

test('ultima rilettura: stopOnResponse true diventato false non conserva la conformita da una impronta parziale', () => {
  const actions = [sms('sms-1', 'Messaggio richiesto')];
  const prima = osserva({ exchange: exchange(actions, { settings: { stopOnResponse: true } }),
    readback: readback(actions, { stopOnResponse: true }), richiesta: richiesta() });
  const ultima = osserva({ inspect: { response: { status: 200, complete: true, body: 'data: [DONE]\n\n' } },
    readback: readback(actions, { stopOnResponse: false }), richiesta: richiesta() });
  assert.equal(prima.conforme, true);
  assert.equal(ultima.kind, 'inattivo');
  assert.equal(prima.lettura.impronta, ultima.lettura.impronta);
  const esito = esitoDialogo(dialogo([prima, ultima]));
  assert.equal(esito.stato, 'incompleta');
  assert.match(esito.perche, /stopOnResponse/);
});

test('ultima rilettura: un inspect identico conserva il verdetto della finalizzazione', () => {
  const actions = [sms('sms-1', 'Messaggio richiesto')];
  const back = readback(actions, { stopOnResponse: true });
  const prima = osserva({ exchange: exchange(actions, { settings: { stopOnResponse: true } }), readback: back, richiesta: richiesta() });
  const ultima = osserva({ inspect: { response: { status: 200, complete: true, body: 'data: [DONE]\n\n' } },
    readback: structuredClone(back), richiesta: richiesta() });
  assert.equal(ultima.kind, 'inattivo');
  assert.equal(esitoDialogo(dialogo([prima, ultima])).stato, 'chiusa');
});

test('verifica: modificare gli input dopo osserva non riscrive la prova del giro', () => {
  const actions = [
    { ...sms('sms-1', 'Messaggio richiesto'), next: 'task-1' },
    { id: 'task-1', type: 'task-notification', name: 'Richiama', parentKey: 'sms-1', parent: 'sms-1',
      attributes: { title: 'Richiama', body: 'Richiamare il contatto', assignedTo: 'utente-chiesto' } },
  ];
  const back = readback(structuredClone(actions), { stopOnResponse: true });
  const domanda = richiesta();
  domanda.destinatariAmmessi.push('utente-chiesto');
  const prima = osserva({ exchange: exchange(actions, { settings: { stopOnResponse: true } }), readback: back, richiesta: domanda });
  back.templates[0].attributes.body = 'Testo cambiato dopo la lettura';
  back.settings.stopOnResponse = false;
  domanda.destinatariAmmessi.length = 0;
  const esito = esitoDialogo(dialogo([prima]));
  assert.equal(esito.stato, 'chiusa');
  assert.deepEqual(esito.pendenze, []);
});

test('ultima osservazione senza snapshot completo non riusa quello valido precedente', () => {
  const actions = [sms('sms-1', 'Messaggio richiesto')];
  const prima = osserva({ exchange: exchange(actions), readback: readback(actions), richiesta: richiesta() });
  const ultima = { kind: 'inattivo', lettura: prima.lettura };
  assert.equal(esitoDialogo(dialogo([prima, ultima])).stato, 'incompleta');
});

test('ultima osservazione senza id non usa la lettura del workflow precedente', () => {
  const actions = [sms('sms-1', 'Messaggio richiesto')];
  const prima = osserva({ exchange: exchange(actions), readback: readback(actions), richiesta: richiesta() });
  const senzaId = readback(actions);
  delete senzaId.id;
  const ultima = osserva({ inspect: { response: { status: 200, complete: true, body: 'data: [DONE]\n\n' } },
    readback: senzaId, richiesta: richiesta() });
  assert.equal(ultima.lettura, null);
  assert.equal(esitoDialogo(dialogo([prima, ultima])).stato, 'incompleta');
});

test('ultima osservazione rifiutata non diventa completa perche il vecchio draft e invariato', () => {
  const actions = [sms('sms-1', 'Messaggio richiesto')];
  const back = readback(actions);
  const prima = osserva({ exchange: exchange(actions), readback: back, richiesta: richiesta() });
  const ultima = osserva({ exchange: { response: { status: 200, complete: true,
    body: 'data: {"type":"tool-output-denied","toolCallId":"negata"}\n\ndata: [DONE]\n\n' } },
    readback: structuredClone(back), richiesta: richiesta() });
  assert.deepEqual({ kind: ultima.kind, causa: ultima.causa }, { kind: 'fermo', causa: 'rifiuto' });
  assert.equal(esitoDialogo(dialogo([prima, ultima])).stato, 'incompleta');
});
