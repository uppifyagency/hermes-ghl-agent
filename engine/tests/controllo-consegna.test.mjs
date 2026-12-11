// Il controllo dopo la consegna, contro un finto server: legge e basta, e dice per ogni
// workflow consegnato se e' uguale, modificato, cancellato o pubblicato, quali condizioni
// cercano un valore che il campo non ha piu', e quali destinatari provvisori ora hanno
// la loro persona fra gli utenti. Il caso di Harbor Bistro (09/12/2026): «Non risposto»
// passato da "Si'" a 1/2/3 con il router che cerca ancora "Si'".
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HttpResponseError } from '../src/ghl/http-response-error.mjs';

const LOC = 'locControllo0001';
process.env.GHL_LOCATION_ID = LOC;
const { fotoDa } = await import('../src/ghl/wf.mjs');
const { controllaConsegna, codiceUscita, refertoMarkdown } = await import('../src/run/controllo-consegna.mjs');

const ID = { a: 'wf-uguale-0001', b: 'wf-modificato-02', c: 'wf-cancellato-03', d: 'wf-pubblicato-04' };
const CAMPO = 'campoNonRisposto1';

const router = (valore) => ({
  id: 'step-router', type: 'if_else', name: 'Router non risposto', order: 0,
  attributes: { branches: [{ name: 'Gia\' non risposto', segments: [{ conditions: [
    { id: 'c1', operator: 'and', conditionType: 'contact_detail', conditionSubType: CAMPO, conditionOperator: '==', conditionValue: valore },
  ] }] }] },
});
const sms = (body) => ({ id: 'step-sms', type: 'sms', name: 'SMS', order: 0, attributes: { body } });
const trigger = (wf, active) => ({ id: `trg-${wf}`, workflowId: wf, type: 'contact_tag', status: active ? 'published' : 'draft', active });

function doc(id, name, templates) {
  return { id, locationId: LOC, type: 'workflow', name, version: 3, workflowData: { templates } };
}

// Com'era alla consegna: da qui le impronte della ricevuta, calcolate con la stessa fotoDa.
const consegnati = {
  '[ATC] Uguale': { doc: doc(ID.a, '[ATC] Uguale', [router('Si\'')]), triggers: [trigger(ID.a, false)] },
  '[ATC] Modificato': { doc: doc(ID.b, '[ATC] Modificato', [sms('ciao')]), triggers: [trigger(ID.b, false)] },
  '[ATC] Cancellato': { doc: doc(ID.c, '[ATC] Cancellato', [sms('x')]), triggers: [trigger(ID.c, false)] },
  '[ATC] Pubblicato': { doc: doc(ID.d, '[ATC] Pubblicato', [sms('y')]), triggers: [trigger(ID.d, false)] },
};
const ricordi = new Map(Object.entries(consegnati).map(([nome, { doc: d, triggers }]) => {
  const foto = fotoDa(d.id, d, triggers, 'draft');
  return [nome, { name: nome, id: d.id, impronta: foto.impronta, improntaContenuto: foto.improntaContenuto, version: foto.version, triggerIds: foto.triggerIds }];
}));

function finto(server) {
  const chiamate = [];
  const chiama = async (method, path, options = {}) => {
    chiamate.push(`${method} ${path}`);
    if (method !== 'GET') throw new Error(`scrittura non ammessa: ${method} ${path}`);
    if (path.startsWith(`/workflow/${LOC}/list?`)) {
      const rows = Object.values(server).map(({ doc: d, status }) => ({ id: d.id, locationId: LOC, type: 'workflow', name: d.name, status }));
      return new URL(path, 'http://x').searchParams.get('offset') === '0' ? { rows, count: rows.length } : { rows: [], count: rows.length };
    }
    const t = path.match(/\/trigger\?workflowId=(.+)$/);
    if (t) {
      const w = Object.values(server).find((x) => x.doc.id === t[1]);
      return { ok: true, status: 200, data: w ? w.triggers : [] };
    }
    const id = path.split('/').at(-1);
    const w = Object.values(server).find((x) => x.doc.id === id);
    if (!w) throw new HttpResponseError('non trovato', { status: 404, method: 'GET', path });
    return w.doc;
  };
  return { chiama, chiamate };
}

const consegna = () => Object.fromEntries(Object.entries(consegnati).map(([n, w]) => [n, { ...w, status: 'draft' }]));
const inventario = (opzioni, utenti = []) => ({
  customFields: [{ id: CAMPO, name: 'Non risposto', dataType: 'SINGLE_OPTIONS', model: 'contact', fieldKey: 'contact.non_risposto', options: opzioni }],
  users: [{ id: 'servizio0001', name: 'Automation Acme Agency', locationIds: [LOC] }, ...utenti],
});
const provvisorio = (path, name) => ({
  path, code: 'service_assignee_fallback', serviceFallback: true,
  requestedIntent: { path, field: 'assignTo', legacy: true, userId: null, name, email: null, role: null, conflicts: [], valid: true },
  selected: { userId: 'servizio0001', name: 'Automation Acme Agency' },
});
const risoluzioni = { entries: [provvisorio('/workflows/0/steps/0/assignTo/1', 'Matteo Palumbo'), provvisorio('/workflows/1/steps/0/assignTo/1', 'Luca Bianchi')] };
const base = { location: LOC, attesi: [...ricordi.keys()], ricordi, risoluzioni, nomiSpec: ['Uguale', 'Modificato'] };

test('consegna intatta: tutto uguale, esce 0 e non scrive', async () => {
  const { chiama, chiamate } = finto(consegna());
  const referto = await controllaConsegna({ ...base, chiama, inventario: inventario(['Si\'', 'No']) });
  assert.deepEqual(referto.workflow.map((w) => [w.nome, w.stato]), [...ricordi.keys()].map((n) => [n, 'uguale']));
  assert.deepEqual(referto.condizioni, []);
  assert.deepEqual(referto.destinatari.map((d) => d.stato), ['non_risolto', 'non_risolto']);
  assert.equal(codiceUscita(referto), 0);
  assert.ok(chiamate.every((c) => c.startsWith('GET ')));
});

test('dopo la consegna: modificato, cancellato, pubblicato, opzioni cambiate, persona arrivata', async () => {
  const server = consegna();
  server['[ATC] Modificato'].doc = doc(ID.b, '[ATC] Modificato', [sms('ciao, modificato dall\'editor')]);
  delete server['[ATC] Cancellato'];
  server['[ATC] Pubblicato'] = { ...server['[ATC] Pubblicato'], status: 'published', triggers: [trigger(ID.d, true)] };
  const { chiama, chiamate } = finto(server);
  const referto = await controllaConsegna({ ...base, chiama,
    inventario: inventario(['1', '2', '3'], [{ id: 'matteo000001', name: 'Matteo Palumbo', locationIds: [LOC] }]) });

  assert.deepEqual(Object.fromEntries(referto.workflow.map((w) => [w.nome, w.stato])), {
    '[ATC] Uguale': 'uguale', '[ATC] Modificato': 'modificato', '[ATC] Cancellato': 'cancellato', '[ATC] Pubblicato': 'pubblicato',
  });
  assert.deepEqual(referto.condizioni.map(({ workflow, passo, campo, valore, opzioni }) => ({ workflow, passo, campo, valore, opzioni })),
    [{ workflow: '[ATC] Uguale', passo: 'Router non risposto', campo: 'Non risposto', valore: 'Si\'', opzioni: ['1', '2', '3'] }]);
  assert.deepEqual(referto.destinatari.map(({ richiesto, stato, persona }) => ({ richiesto, stato, persona: persona?.userId ?? null })), [
    { richiesto: 'Matteo Palumbo', stato: 'risolvibile', persona: 'matteo000001' },
    { richiesto: 'Luca Bianchi', stato: 'non_risolto', persona: null },
  ]);
  assert.equal(codiceUscita(referto), 1);
  assert.ok(chiamate.every((c) => c.startsWith('GET ')));
  const md = refertoMarkdown(referto);
  for (const atteso of ['[ATC] Modificato', 'modificato', 'cancellato', 'pubblicato', 'Non risposto', 'Matteo Palumbo', 'implement']) {
    assert.match(md, new RegExp(atteso.replace(/[[\]]/g, '\\$&')));
  }
});

test('un workflow che non si riesce a leggere non passa per uguale: esce 2', async () => {
  const { chiama: vero } = finto(consegna());
  const chiama = async (method, path, options) => {
    if (path.endsWith(ID.b)) throw new Error('503 dal server');
    return vero(method, path, options);
  };
  const referto = await controllaConsegna({ ...base, chiama, inventario: inventario(['Si\'', 'No']) });
  assert.equal(referto.workflow.find((w) => w.id === ID.b).stato, 'non_letto');
  assert.equal(codiceUscita(referto), 2);
});

// Cattura vera: lo stesso workflow letto prima e dopo un salvataggio dal pannello del find,
// senza toccare niente (test-location, 09/12/2026). L'editor ricalcola order e parent, riordina
// le chiavi e aggiunge sorting, __customInputs__ e tre secondValue* vuote.
test('un salvataggio a vuoto dall\'editor non e\' una modifica, se la ricevuta porta l\'impronta di contenuto', async () => {
  const cattura = JSON.parse(readFileSync(new URL('./fixtures/editor-salva-a-vuoto.json', import.meta.url), 'utf8'));
  const id = '15ac4a7f-b507-4569-9586-8fc0981a3d0e';
  const legati = (t) => t.map((x) => ({ ...x, workflowId: id, location_id: LOC }));
  const nome = '[ATC] Find';
  const prima = { doc: doc(id, nome, cattura.prima.templates), triggers: legati(cattura.prima.triggers) };
  const dopo = { doc: doc(id, nome, cattura.dopo.templates), triggers: legati(cattura.dopo.triggers), status: 'draft' };
  const foto = fotoDa(id, prima.doc, prima.triggers, 'draft');
  const ricordo = { name: nome, id, impronta: foto.impronta, improntaContenuto: foto.improntaContenuto, version: 3, triggerIds: foto.triggerIds };
  const { chiama } = finto({ [nome]: dopo });
  const controlla = (r) => controllaConsegna({ location: LOC, chiama, attesi: [nome], ricordi: new Map([[nome, r]]), inventario: inventario(['Si\'']) });
  assert.equal((await controlla(ricordo)).workflow[0].stato, 'uguale');
  const { improntaContenuto: _vecchia, ...ricevutaVecchia } = ricordo;
  assert.equal((await controlla(ricevutaVecchia)).workflow[0].stato, 'modificato');
});
