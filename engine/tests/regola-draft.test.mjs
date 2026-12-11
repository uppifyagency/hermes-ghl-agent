// La regola del draft come tabella: (prova, operazione, riga della lista) -> decisione.
// Ogni cella si prova per comportamento: senza documento e trigger, con un guscio
// integro, con passi, con un trigger attivo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classificaScrittura, regolaDraft } from '../src/ghl/guard.mjs';

const ID = 'wfregola001';
const LOC = 'locfixture1';
const RIGHE = {
  draft: [{ id: ID, name: 'W', status: 'draft' }],
  null: [{ id: ID, name: 'W', status: null }],
  assente: [{ id: 'wfaltro0001', name: 'Altro', status: 'draft' }],
  'senza-stato': [{ id: ID, name: 'W' }],
  altro: [{ id: ID, name: 'W', status: 'published' }],
};
const GUSCIO = { doc: { type: 'workflow', locationId: LOC, workflowData: { templates: [] } }, trigger: [] };
const CON_PASSI = { doc: { type: 'workflow', locationId: LOC, status: 'draft', workflowData: { templates: [{ id: 's1' }] } }, trigger: [{ id: 't1', active: false }] };
const ATTIVO = { doc: { type: 'workflow', locationId: LOC, workflowData: { templates: [{ id: 's1' }] } }, trigger: [{ id: 't1', active: true }] };
// Il documento dice pubblicato anche se i trigger letti sono tutti inattivi.
const DOC_PUBBLICATO = { doc: { type: 'workflow', locationId: LOC, status: 'published', workflowData: { templates: [{ id: 's1' }] } }, trigger: [{ id: 't1', active: false }] };

// a: ammesso; b: bloccato; i: integro (documento draft, nessun trigger attivo);
// v: guscio vuoto e integro; t: draft dai trigger letti.
const ATTESO = {
  nessuna: {
    salva: { draft: 'a', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    scrivi: { draft: 'a', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    valida: { draft: 'a', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    cancella: { draft: 'a', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
  },
  creato: {
    salva: { draft: 'a', null: 'i', assente: 'i', 'senza-stato': 'i', altro: 'b' },
    scrivi: { draft: 'a', null: 'i', assente: 'i', 'senza-stato': 'i', altro: 'b' },
    valida: { draft: 'a', null: 'i', assente: 'i', 'senza-stato': 'i', altro: 'b' },
    cancella: { draft: 'a', null: 'i', assente: 'i', 'senza-stato': 'i', altro: 'b' },
  },
  riserva: {
    salva: { draft: 'a', null: 'v', assente: 'b', 'senza-stato': 'v', altro: 'b' },
    scrivi: { draft: 'a', null: 'v', assente: 'b', 'senza-stato': 'v', altro: 'b' },
    valida: { draft: 'b', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    cancella: { draft: 'b', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
  },
  builder: {
    salva: { draft: 'a', null: 'i', assente: 'b', 'senza-stato': 't', altro: 'b' },
    scrivi: { draft: 'b', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    valida: { draft: 'a', null: 'i', assente: 'b', 'senza-stato': 't', altro: 'b' },
    cancella: { draft: 'b', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
  },
  'guscio-da-cancellare': {
    salva: { draft: 'b', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    scrivi: { draft: 'b', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    valida: { draft: 'b', null: 'b', assente: 'b', 'senza-stato': 'b', altro: 'b' },
    cancella: { draft: 'v', null: 'v', assente: 'b', 'senza-stato': 'v', altro: 'b' },
  },
};

const esito = (prova, operazione, riga, letture = {}) => regolaDraft({
  workflowId: ID, prova, operazione, righe: RIGHE[riga], locationId: LOC, ...letture,
}).esito;

const COMPORTAMENTO = {
  a: { senza: 'serve-evidenza', guscio: 'draft', passi: 'draft', attivo: 'bloccato', pubblicato: 'bloccato' },
  b: { senza: 'bloccato', guscio: 'bloccato', passi: 'bloccato', attivo: 'bloccato', pubblicato: 'bloccato' },
  i: { senza: 'serve-evidenza', guscio: 'draft', passi: 'draft', attivo: 'bloccato', pubblicato: 'bloccato' },
  v: { senza: 'serve-evidenza', guscio: 'draft', passi: 'bloccato', attivo: 'bloccato', pubblicato: 'bloccato' },
  t: { senza: 'serve-evidenza', guscio: 'bloccato', passi: 'draft', attivo: 'bloccato', pubblicato: 'bloccato' },
};
const LETTURE = { guscio: GUSCIO, passi: CON_PASSI, attivo: ATTIVO, pubblicato: DOC_PUBBLICATO };

for (const [prova, operazioni] of Object.entries(ATTESO)) {
  for (const [operazione, celle] of Object.entries(operazioni)) {
    for (const [riga, cella] of Object.entries(celle)) {
      test(`regola draft: ${prova} · ${operazione} · riga ${riga} -> ${cella}`, () => {
        assert.deepEqual({
          senza: esito(prova, operazione, riga),
          guscio: esito(prova, operazione, riga, GUSCIO),
          passi: esito(prova, operazione, riga, CON_PASSI),
          attivo: esito(prova, operazione, riga, ATTIVO),
          pubblicato: esito(prova, operazione, riga, DOC_PUBBLICATO),
        }, COMPORTAMENTO[cella]);
      });
    }
  }
}

test('regola draft: una prova o un operazione sconosciuta non decide niente', () => {
  assert.throws(() => esito('ignota', 'scrivi', 'draft', GUSCIO), /prova ignota/);
  assert.throws(() => esito('nessuna', 'pubblica', 'draft', GUSCIO), /operazione pubblica/);
});

test('regola draft: un guscio-da-cancellare su un PUT o un validate dice perche', () => {
  assert.match(regolaDraft({ workflowId: ID, prova: 'guscio-da-cancellare', operazione: 'salva', righe: RIGHE.null, locationId: LOC, ...GUSCIO }).perche,
    /solo per una cancellazione/);
});

// Le proprieta' della tabella, lette dal comportamento di regolaDraft e non dalla copia qui sopra.
const PROVE = ['nessuna', 'creato', 'riserva', 'builder', 'guscio-da-cancellare'];
const OPERAZIONI = ['salva', 'scrivi', 'valida', 'cancella'];
const ammette = (prova, operazione, riga) => Object.values(LETTURE).some((l) => esito(prova, operazione, riga, l) === 'draft');
const ammesseDa = (prova, operazione, riga) => Object.keys(LETTURE).filter((k) => esito(prova, operazione, riga, LETTURE[k]) === 'draft');

test('regola draft: solo la prova creato ammette una riga assente', () => {
  for (const prova of PROVE) for (const operazione of OPERAZIONI) {
    assert.equal(ammette(prova, operazione, 'assente'), prova === 'creato', `${prova} · ${operazione}`);
  }
});

test('regola draft: nessuna cella ammette una riga con altro stato', () => {
  for (const prova of PROVE) for (const operazione of OPERAZIONI) assert.equal(ammette(prova, operazione, 'altro'), false, `${prova} · ${operazione}`);
});

test('regola draft: guscio-da-cancellare ammette solo la cancellazione, builder validate e salvataggio del documento, riserva solo la scrittura', () => {
  const sole = { 'guscio-da-cancellare': ['cancella'], builder: ['valida', 'salva'], riserva: ['salva', 'scrivi'] };
  for (const [prova, operazioni] of Object.entries(sole)) {
    for (const altra of OPERAZIONI.filter((o) => !operazioni.includes(o))) {
      for (const riga of Object.keys(RIGHE)) assert.equal(ammette(prova, altra, riga), false, `${prova} · ${altra} · ${riga}`);
    }
  }
});

test('regola draft: builder non cancella mai, e dice per quali operazioni vale', () => {
  assert.match(regolaDraft({ workflowId: ID, prova: 'builder', operazione: 'cancella', righe: RIGHE.draft, locationId: LOC, ...GUSCIO }).perche,
    /la prova builder vale solo per un validate o un salvataggio del documento/);
});

test('regola draft: builder non pubblica e non scrive trigger, nemmeno su un draft', () => {
  for (const [metodo, path] of [['PUT', `/workflow/${LOC}/change-status/${ID}`], ['POST', `/workflow/${LOC}/trigger`], ['PUT', `/workflow/${LOC}/trigger/tr1`]]) {
    const { operazione } = classificaScrittura(metodo, path);
    assert.match(regolaDraft({ workflowId: ID, prova: 'builder', operazione, righe: RIGHE.draft, locationId: LOC, ...GUSCIO }).perche,
      /la prova builder vale solo per un validate o un salvataggio del documento/, `${metodo} ${path}`);
  }
});

test('classificaScrittura: solo PUT del documento, auto-save e commit-auto-save sono un salvataggio del documento', () => {
  const op = (metodo, path) => classificaScrittura(metodo, path).operazione;
  assert.deepEqual({
    put: op('PUT', `/workflow/${LOC}/${ID}`),
    autoSave: op('PUT', `/workflow/${LOC}/${ID}/auto-save`),
    commit: op('POST', `/workflow/${LOC}/${ID}/commit-auto-save`),
    stato: op('PUT', `/workflow/${LOC}/change-status/${ID}`),
    triggerNuovo: op('POST', `/workflow/${LOC}/trigger`),
    trigger: op('PUT', `/workflow/${LOC}/trigger/tr1`),
    triggerVia: op('DELETE', `/workflow/${LOC}/trigger/tr1`),
    autoSaveInPost: op('POST', `/workflow/${LOC}/${ID}/auto-save`),
    ignoto: op('POST', `/workflow/${LOC}/${ID}/qualcosa`),
    valida: op('POST', `/workflow/${LOC}/${ID}/validate-workflows`),
    cancella: op('DELETE', `/workflow/${LOC}/${ID}`),
  }, { put: 'salva', autoSave: 'salva', commit: 'salva', stato: 'scrivi', triggerNuovo: 'scrivi', trigger: 'scrivi', triggerVia: 'scrivi',
    autoSaveInPost: 'scrivi', ignoto: 'scrivi', valida: 'valida', cancella: 'cancella' });
});

test('regola draft: una riga senza stato non ammette mai piu di null nella stessa riga della tabella', () => {
  for (const prova of PROVE) for (const operazione of OPERAZIONI) {
    const senza = ammesseDa(prova, operazione, 'senza-stato');
    const nulla = ammesseDa(prova, operazione, 'null');
    assert.deepEqual(senza.filter((k) => !nulla.includes(k)), [], `${prova} · ${operazione}`);
  }
});

test('regola draft: un documento pubblicato con i trigger inattivi non vale mai draft se la cella guarda il documento', () => {
  for (const prova of PROVE) for (const operazione of OPERAZIONI) for (const riga of ['null', 'senza-stato', 'assente']) {
    assert.notEqual(esito(prova, operazione, riga, DOC_PUBBLICATO), 'draft', `${prova} · ${operazione} · ${riga}`);
  }
});

test('regola draft: il perche distingue null, senza stato e assente', () => {
  const perche = (riga) => regolaDraft({ workflowId: ID, prova: 'nessuna', operazione: 'scrivi', righe: RIGHE[riga], locationId: LOC }).perche;
  assert.match(perche('null'), /status=null \(mai pubblicato\)/);
  assert.match(perche('senza-stato'), /status=senza stato/);
  assert.match(perche('assente'), /non presente nella lista/);
});
