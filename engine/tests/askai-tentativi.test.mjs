// Ownership, cancella-e-ritenta, fusione del referto e rinomina della lane Ask AI,
// senza rete: finti tentativi, finta cancellazione, finto `ghl()`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.GHL_LOCATION_ID = 'fixture-location';

const { idsDalTraffico, idNostri, eseguiTentativi, fondiReferto, rigaRiepilogo } = await import('../src/run/askai-esito.mjs');
const { allineaWorkflowCon } = await import('../src/ghl/wf.mjs');

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'askai-stream');
const ID = '3b86907e-86d0-40a8-a733-5c4359da2b3d';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

test('l\'id del workflow esce dal traffico vero del tentativo (test-location, 23/09)', () => {
  const traffico = JSON.parse(readFileSync(join(DIR, 'traffico-domanda-risolta.test-location.json'), 'utf8'));
  assert.deepEqual([...idsDalTraffico(traffico)], [ID]);
  assert.deepEqual(idNostri([ID, A], traffico), [ID], 'un id solo in lista non e\' nostro');
  assert.deepEqual(idNostri([A], traffico), []);
});

test('le tre fonti: URL, _id nel corpo di validate, risposta del POST di creazione', () => {
  const ids = idsDalTraffico([
    { f: 'req', m: 'POST', u: `https://b/workflow/LOC/${A}/validate-workflows`, b: '' },
    { f: 'req', m: 'POST', u: 'https://b/workflow/LOC/validate-workflows', b: `{"_id":"${B}"}` },
    { f: 'res', m: 'POST', s: 201, u: 'https://b/workflow/LOC', b: `{"id":"${C}"}` },
    { f: 'res', s: 200, u: 'https://b/workflow/LOC/auto-save/settings', b: `{"_id":"6a72f00521febbf761be237f"}` },
    { f: 'res', m: 'POST', s: 200, u: 'https://b/workflow/LOC/validate-assets', b: `{"id":"${ID}"}` },
  ]);
  assert.deepEqual([...ids].sort(), [A, B, C].sort());
});

const tentativoFinto = (esiti) => async (k) => ({ k, ...esiti[k - 1] });

test('guscio nostro: cancellato e ritentato; al terzo riesce', async () => {
  const cancellati = [];
  const { tentativi, finale } = await eseguiTentativi({
    tentativiMax: 3,
    tentativo: tentativoFinto([
      { ok: false, id: A, idNuovi: [A], idNostri: [A], causa: 'domanda-non-risolta' },
      { ok: false, id: B, idNuovi: [B], idNostri: [B], causa: 'auto-save-fallito' },
      { ok: true, id: C, idNuovi: [C], idNostri: [C], causa: null },
    ]),
    cancellaGuscio: async (id) => { cancellati.push(id); },
  });
  assert.equal(tentativi.length, 3);
  assert.equal(finale.id, C);
  assert.deepEqual(cancellati, [A, B]);
});

test('l\'ultimo guscio nostro si cancella anche lui; l\'esito resta vuoto con causa', async () => {
  const cancellati = [];
  const { tentativi, finale } = await eseguiTentativi({
    tentativiMax: 2,
    tentativo: tentativoFinto([
      { ok: false, id: A, idNuovi: [A], idNostri: [A], causa: 'domanda-non-risolta' },
      { ok: false, id: B, idNuovi: [B], idNostri: [B], causa: 'salvataggio-ui-assente' },
    ]),
    cancellaGuscio: async (id) => { cancellati.push(id); },
  });
  assert.equal(tentativi.length, 2);
  assert.equal(finale.ok, false);
  assert.equal(finale.causa, 'salvataggio-ui-assente');
  assert.deepEqual(cancellati, [A, B]);
  assert.deepEqual(finale.gusciCancellati, [B]);
});

test('un workflow nuovo che non e\' nel traffico non si cancella mai, e si registra', async () => {
  const cancellati = [];
  const { finale } = await eseguiTentativi({
    tentativiMax: 1,
    tentativo: tentativoFinto([{ ok: false, id: null, idNuovi: [A], idNostri: [], causa: 'nessun-workflow' }]),
    cancellaGuscio: async (id) => { cancellati.push(id); },
  });
  assert.deepEqual(cancellati, []);
  assert.deepEqual(finale.idEstranei, [A]);
});

test('riuscito: si puliscono solo gli altri gusci nostri, non gli estranei ne\' il buono', async () => {
  const cancellati = [];
  const { finale } = await eseguiTentativi({
    tentativiMax: 3,
    tentativo: tentativoFinto([{ ok: true, id: A, idNuovi: [A, B, C], idNostri: [A, B], causa: null }]),
    cancellaGuscio: async (id) => { cancellati.push(id); },
  });
  assert.deepEqual(cancellati, [B]);
  assert.deepEqual(finale.idEstranei, [C]);
});

test('causa ui: usa tutti i tentativi perche\' il reload puo\' essere transitorio', async () => {
  let giri = 0;
  await eseguiTentativi({
    tentativiMax: 3,
    tentativo: async (k) => { giri += 1; return { k, ok: false, idNuovi: [], idNostri: [], causa: 'ui' }; },
    cancellaGuscio: async () => {},
  });
  assert.equal(giri, 3);

  const rimasti = [];
  const { tentativi } = await eseguiTentativi({
    tentativiMax: 2,
    tentativo: tentativoFinto([
      { ok: false, id: A, idNuovi: [A], idNostri: [A], causa: 'timeout' },
      { ok: true, id: B, idNuovi: [B], idNostri: [B] },
    ]),
    cancellaGuscio: async () => { throw new Error('workflow non è vuoto'); },
    suGuscioRimasto: (t, id) => { rimasti.push([t.k, id]); },
  });
  assert.deepEqual(rimasti, [[1, A]]);
  assert.match(tentativi[0].gusciRimasti[0].errore, /non è vuoto/);
  assert.equal(tentativi.length, 2, 'si ritenta comunque');
});

test('salvataggio-ui-assente: dopo una generazione completa si passa subito alla voce successiva', async () => {
  let invii = 0;
  const { tentativi, finale } = await eseguiTentativi({
    tentativiMax: 3,
    tentativo: async (k) => {
      invii += 1;
      return {
        k, ok: false, id: A, idNuovi: [A], idNostri: [A], steps: 0,
        causa: 'salvataggio-ui-assente',
        stream: [{ completo: true, azioniGenerate: 4 }],
      };
    },
    cancellaGuscio: async () => {},
  });
  assert.equal(invii, 1);
  assert.equal(tentativi.length, 1);
  assert.equal(finale.causa, 'salvataggio-ui-assente');
});

test('rifiuto auto-save sconosciuto: il messaggio passa al prompt successivo', async () => {
  const prompts = [];
  const { tentativi, finale } = await eseguiTentativi({
    tentativiMax: 3,
    tentativo: async (k, precedente) => {
      prompts.push(precedente?.validationErrors?.[0]?.message || null);
      if (k === 1) return {
        k, ok: false, id: A, idNuovi: [A], idNostri: [A], causa: 'auto-save-fallito',
        validationErrors: [{ message: 'Color: Expected string, received null', stepId: 'S1', stepType: 'add_notes' }],
      };
      return { k, ok: true, id: B, idNuovi: [B], idNostri: [B], steps: 1 };
    },
    cancellaGuscio: async () => {},
  });
  assert.deepEqual(prompts, [null, 'Color: Expected string, received null']);
  assert.equal(tentativi.length, 2);
  assert.equal(finale.id, B);
});

test('rilancio --da 7 --a 7: il referto fonde per numero di prompt', () => {
  const base = { client: 'era', run: 'AI1', generatore: 'ask-ai', promptsFile: 'p.md' };
  const esistente = { ...base, workflows: [
    { n: 6, ok: true, steps: 3, nomeRispettato: true },
    { n: 7, ok: false, esito: 'vuoto', causa: 'domanda-non-risolta' },
    { n: 8, ok: false },
  ] };
  const r = fondiReferto(esistente, { ...base, workflows: [{ n: 7, ok: true, esito: 'ok', steps: 2, nomeRispettato: true }] });
  assert.deepEqual(r.workflows.map((w) => [w.n, w.ok]), [[6, true], [7, true], [8, false]]);
  assert.equal(r.eseguiti, 3);
  assert.equal(r.riusciti, 2);
  assert.equal(r.stepGenerati, 5);
  assert.deepEqual(r.fusione.tenuti, [6, 8]);
  assert.equal(r.riepilogo, 'esito askai: 2/3 con passi; vuoti: 08');

  const altro = fondiReferto({ ...esistente, promptsFile: 'altro.md' }, { ...base, workflows: [{ n: 7, ok: true, esito: 'ok' }] });
  assert.equal(altro.workflows.length, 1, 'file dei prompt diverso: non si fonde');
  assert.equal(altro.fusione.con, null);
  assert.equal(rigaRiepilogo([{ n: 1, ok: true }, { n: 2, ok: false }]), 'esito askai: 1/2 con passi; vuoti: 02', 'righe vecchie senza campo esito');

  const vuoto = fondiReferto({ ...base, workflows: [] }, {
    ...base,
    workflows: [{
      n: 7, ok: false, esito: 'vuoto', causa: 'salvataggio-ui-assente', tentativi: 1,
      dettaglioTentativi: [{ k: 1, stream: [{ completo: true, azioniGenerate: 8 }] }],
    }],
  });
  assert.equal(vuoto.workflows[0].dettaglioTentativi[0].stream[0].azioniGenerate, 8,
    'il referto conserva le azioni generate anche per il tentativo vuoto');
});

/*
 * Un server finto per `allineaWorkflowCon`: tiene un documento, applica il PUT come
 * REPLACE (cio' che il corpo non porta sparisce), incrementa la version, e registra
 * le chiamate. `tradisci` simula un server che perde un campo.
 */
function serverFinto({ doc, triggers = [{ id: 'T1' }], validoPrima = true, validoDopo = true, tradisci = null, versionDopoIlPrimoValidate = false, cambiaDopoLaLettura = null, normalizza = false } = {}) {
  const stato = { doc: structuredClone(doc), chiamate: [], rinominato: false, validate: 0, letture: 0 };
  const chiama = async (method, path, { body: corpoPronto, corpo, raw } = {}) => {
    // Come muta(): un corpo funzione riceve il documento letto subito prima della scrittura.
    const body = corpo ? corpo({ doc: structuredClone(stato.doc) }) : corpoPronto;
    stato.chiamate.push({ method, path, body });
    const ok = (data) => (raw ? { ok: true, status: 200, data } : data);
    if (method === 'GET' && /\/trigger\?/.test(path)) return ok({ triggers });
    if (method === 'GET') {
      const letto = structuredClone(stato.doc);
      if (cambiaDopoLaLettura && stato.letture++ === 0) stato.doc = cambiaDopoLaLettura(stato.doc);
      return letto;
    }
    if (method === 'PUT' && /\/auto-save$/.test(path)) {
      if (body.version !== stato.doc.version) return { ok: false, status: 422, data: { msg: 'stale version' } };
      stato.doc = { ...stato.doc, version: stato.doc.version + 1 };
      return ok({ saved: true });
    }
    if (method === 'PUT') {
      if (body.version !== stato.doc.version) throw new Error('PUT -> 422 stale version');
      const { _id, __v, createdAt, updatedAt } = stato.doc;
      stato.doc = { _id, __v, createdAt, updatedAt, ...body, version: stato.doc.version + 1 };
      if (normalizza) stato.doc.workflowData = { ...stato.doc.workflowData, templates: stato.doc.workflowData.templates.map((t) => ({ ...t, aggiuntoDalServer: true })) };
      if (tradisci) delete stato.doc[tradisci];
      stato.rinominato = true;
      return {};
    }
    if (/commit-auto-save$/.test(path)) return ok({ msg: 'Workflow committed successfully' });
    if (/validate-workflows$/.test(path)) {
      if (versionDopoIlPrimoValidate && stato.validate++ === 0) stato.doc = { ...stato.doc, version: stato.doc.version + 1 };
      const valid = stato.rinominato ? validoDopo : validoPrima;
      return { ok: valid, status: valid ? 200 : 400, data: { valid, message: valid ? 'ok' : 'Validation unsuccessful' } };
    }
    throw new Error(`chiamata inattesa ${method} ${path}`);
  };
  return { stato, chiama };
}

const DOC = {
  _id: ID, id: ID, __v: 0, createdAt: 'c', updatedAt: 'u',
  name: 'Contact Tag Reminder', status: 'draft', version: 1, dataVersion: 7,
  parentId: 'cartella-1', permission: 380, allowMultiple: true, timezone: 'account',
  creationSource: 'workflow_ai', type: 'workflow', meta: { advanceCanvasMeta: { enabled: true } },
  workflowData: { templates: [{ id: 's1', type: 'wait' }, { id: 's2', type: 'internal_notification' }] },
};
const OPZ = { location: 'LOC', user: 'U1' };

test('allineaWorkflow: rimanda il documento intero, fa il ciclo completo, conserva ogni campo', async () => {
  const { stato, chiama } = serverFinto({ doc: DOC });
  const r = await allineaWorkflowCon(chiama, ID, 'Prova AskAI', OPZ);
  assert.equal(r.name, 'Prova AskAI');
  assert.equal(stato.doc.name, 'Prova AskAI');
  for (const k of ['parentId', 'permission', 'dataVersion', 'allowMultiple', 'creationSource', 'meta']) {
    assert.deepEqual(stato.doc[k], DOC[k], `campo ${k} perso dal PUT`);
  }
  const put = stato.chiamate.find((c) => c.method === 'PUT' && !/auto-save/.test(c.path));
  for (const k of ['_id', '__v', 'createdAt', 'updatedAt']) assert.equal(k in put.body, false, `${k} non va rimandato`);
  assert.equal(put.body.version, 1);
  assert.equal(put.body.status, 'draft');
  const sequenza = stato.chiamate.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path.split('/').pop()}`);
  assert.deepEqual(sequenza, [
    'POST validate-workflows', `PUT ${ID}`, 'PUT auto-save', 'POST commit-auto-save', 'POST validate-workflows',
  ]);
  assert.equal(stato.chiamate.find((c) => /auto-save$/.test(c.path)).body.version, 2, 'auto-save con la version riletta');
  assert.equal(stato.chiamate.find((c) => /commit-auto-save$/.test(c.path)).body.version, 3, 'commit con la version riletta');
});

test('allineaWorkflow: un campo perso alla rilettura e\' un errore, non un successo', async () => {
  const { chiama } = serverFinto({ doc: DOC, tradisci: 'parentId' });
  await assert.rejects(allineaWorkflowCon(chiama, ID, 'Prova AskAI', OPZ), /campi cambiati alla rilettura: parentId/);
});

test('allineaWorkflow con le spunte: le accende nello stesso salvataggio e conserva il resto', async () => {
  const spente = { ...DOC, allowMultiple: false, allowMultipleOpportunity: false, stopOnResponse: true };
  const { stato, chiama } = serverFinto({ doc: spente });
  const r = await allineaWorkflowCon(chiama, ID, DOC.name, OPZ);
  assert.equal(stato.doc.allowMultiple, true);
  assert.equal(stato.doc.allowMultipleOpportunity, true);
  assert.equal(stato.doc.stopOnResponse, true, 'le altre impostazioni restano come le ha lasciate il builder');
  assert.deepEqual(r.impostazioniCambiate, ['allowMultiple', 'allowMultipleOpportunity']);
});

test('allineaWorkflow con le spunte: un server che non le tiene e\' un errore', async () => {
  const { chiama } = serverFinto({ doc: { ...DOC, allowMultiple: false }, tradisci: 'allowMultiple' });
  await assert.rejects(allineaWorkflowCon(chiama, ID, DOC.name, OPZ),
    /impostazioni non applicate alla rilettura: allowMultiple/);
});

test('allineaWorkflow: validate che peggiora alza; gia\' invalido prima si riporta e basta', async () => {
  await assert.rejects(
    allineaWorkflowCon(serverFinto({ doc: DOC, validoDopo: false }).chiama, ID, 'X', OPZ),
    /validate-workflows non superato dopo la rinomina/,
  );
  const r = await allineaWorkflowCon(serverFinto({ doc: DOC, validoPrima: false, validoDopo: false }).chiama, ID, 'X', OPZ);
  assert.equal(r.validoPrima, false);
  assert.equal(r.validoDopo, false);
});

test('allineaWorkflow: la version del PUT e quella del documento letto prima della scrittura', async () => {
  const { stato, chiama } = serverFinto({ doc: DOC, versionDopoIlPrimoValidate: true });
  const r = await allineaWorkflowCon(chiama, ID, 'Prova AskAI', OPZ);
  assert.equal(r.name, 'Prova AskAI');
  assert.equal(stato.chiamate.find((c) => c.method === 'PUT' && !/auto-save/.test(c.path)).body.version, 2);
});

test('allineaWorkflow: un documento cambiato fra la lettura e il PUT ferma la rinomina, senza scrivere contenuto vecchio', async () => {
  const conPasso = (doc) => ({ ...doc, version: doc.version + 1, workflowData: { templates: [...doc.workflowData.templates, { id: 's3', type: 'wait' }] } });
  const { stato, chiama } = serverFinto({ doc: DOC, cambiaDopoLaLettura: conPasso });
  await assert.rejects(allineaWorkflowCon(chiama, ID, 'Prova AskAI', OPZ), /version diversa da quella attesa \(1 -> 2\)/);
  assert.deepEqual(stato.chiamate.filter((c) => c.method === 'PUT'), [], 'nessun PUT con il contenuto letto prima');
  assert.deepEqual(stato.doc.workflowData.templates.map((t) => t.id), ['s1', 's2', 's3']);
});

test('allineaWorkflow: passi cambiati alla stessa version fermano il PUT, con un messaggio loro', async () => {
  const soloPassi = (doc) => ({ ...doc, workflowData: { templates: [...doc.workflowData.templates, { id: 's3', type: 'wait' }] } });
  const { stato, chiama } = serverFinto({ doc: DOC, cambiaDopoLaLettura: soloPassi });
  await assert.rejects(allineaWorkflowCon(chiama, ID, 'Prova AskAI', OPZ), /template diversi da quelli letti/);
  assert.deepEqual(stato.chiamate.filter((c) => c.method === 'PUT'), []);
});

test('allineaWorkflow: i passi riscritti dal server dopo il PUT non lasciano il PUT senza auto-save', async () => {
  const { stato, chiama } = serverFinto({ doc: DOC, normalizza: true });
  const r = await allineaWorkflowCon(chiama, ID, 'Prova AskAI', OPZ);
  assert.equal(r.autoSave.ok, true);
  const sequenza = stato.chiamate.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path.split('/').pop()}`);
  assert.deepEqual(sequenza, ['POST validate-workflows', `PUT ${ID}`, 'PUT auto-save', 'POST commit-auto-save', 'POST validate-workflows']);
});

test('allineaWorkflow: auto-save e commit portano il documento letto nella loro attesa, col solo nome cambiato', async () => {
  const { stato, chiama } = serverFinto({ doc: DOC });
  await allineaWorkflowCon(chiama, ID, 'Prova AskAI', OPZ);
  const autoSave = stato.chiamate.find((c) => /auto-save$/.test(c.path) && c.method === 'PUT');
  assert.equal(autoSave.body.version, 2);
  assert.equal(autoSave.body.name, 'Prova AskAI');
  assert.deepEqual(autoSave.body.workflowData.templates, DOC.workflowData.templates);
});

// L'asimmetria del merge: i fatti sul CRM si ereditano, i giudizi no. Senza l'id la
// ripresa rigenera un workflow che esiste gia'; ereditando il verdetto la consegna
// direbbe riuscita una voce che questa esecuzione ha declassato.
test('referto: un verdetto declassato eredita id e provenienza, mai il giudizio', () => {
  const base = { client: 'bakery', run: 'AI-bisR', generatore: 'ask-ai', promptsFile: 'p.md' };
  const provenienza = { schema: 1, workflowId: 'W6', outcome: 'complete', esito: 'ok', causa: null, errore: null };
  const esistente = { ...base, workflows: [{ n: 6, ok: true, esito: 'ok', id: 'W6', steps: 4, generationOutcome: provenienza }] };
  const r = fondiReferto(esistente, { ...base, workflows: [
    { n: 6, ok: false, esito: 'vuoto', id: null, attempted: true, causa: 'budget-non-tentato', submissionState: 'uncertain' },
  ] });
  const riga = r.workflows[0];
  assert.equal(riga.id, 'W6', 'senza l\'id la ripresa fa un doppione');
  assert.deepEqual(riga.generationOutcome, provenienza, 'la provenienza segue l\'id a cui e\' legata');
  assert.equal(riga.ok, false);
  assert.equal(riga.esito, 'vuoto');
  assert.equal(riga.causa, 'budget-non-tentato');
  assert.equal(r.riusciti, 0, 'il merge non promuove nessuna voce');

  const conIdProprio = fondiReferto(esistente, { ...base, workflows: [
    { n: 6, ok: false, esito: 'vuoto', id: 'W6bis', attempted: true, causa: 'incerta' },
  ] });
  assert.equal(conIdProprio.workflows[0].id, 'W6bis');
  assert.equal(conIdProprio.workflows[0].generationOutcome, undefined,
    'una riga con un id suo non prende la provenienza di un altro workflow');
});
