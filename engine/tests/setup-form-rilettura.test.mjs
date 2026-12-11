import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID ||= 'FIXTURELOCATION0004';
const { rileggiFormCreato } = await import('../src/setup/setup.mjs');

const ID = 'Fkdd4wMMXCKjQQNQpD3m';
const NOME = 'Form di profilazione';
const LOC = 'LOCFORMTEST';

function server(risposteSingola, lista = []) {
  const chiamate = [];
  const pit = async (method, path) => {
    chiamate.push(`${method} ${path}`);
    if (path.startsWith(`/forms/${ID}`)) return risposteSingola.shift() ?? risposteSingola.ultima;
    if (path.startsWith('/forms/?')) return { status: 200, ok: true, data: { forms: lista } };
    throw new Error(`chiamata inattesa ${method} ${path}`);
  };
  return { pit, chiamate };
}

const CORPO_400 = {
  statusCode: 400,
  message: 'The token in Authorization header is not valid!',
  utente: 'agent@example.com',
  token: 'eyJhbGciOi.segreto',
};
const quattrocento = () => ({ status: 400, ok: false, data: { ...CORPO_400 } });
const trovato = () => ({ status: 200, ok: true, data: { form: { _id: ID, name: NOME } } });

function orologio() {
  const attese = [];
  return { attese, attendi: async (ms) => { attese.push(ms); } };
}

test('400 persistente con il form in lista: fallito, con la lista come diagnosi e il corpo redatto', async () => {
  const risposte = [];
  risposte.ultima = quattrocento();
  const { pit, chiamate } = server(risposte, [{ _id: ID, name: NOME }, { _id: 'altro', name: 'Altro' }]);
  const { attese, attendi } = orologio();

  const esito = await rileggiFormCreato(pit, { id: ID, name: NOME, location: LOC }, { attendi });

  assert.equal(esito.letto, null, 'la lista non rende verificato un form che non si rilegge');
  assert.equal(esito.fallito.kind, 'form-readback');
  assert.equal(esito.fallito.status, 400);
  assert.equal(esito.fallito.vistoInLista, true);
  assert.match(esito.fallito.error, /in lista/, 'la diagnosi deve arrivare anche a chi legge solo il messaggio');
  assert.match(esito.fallito.corpo, /Authorization header is not valid/);
  assert.doesNotMatch(esito.fallito.corpo, /service-agent@gmail\.com|eyJhbGciOi/, 'il referto non porta email ne\' token');
  assert.equal(chiamate.filter((c) => c.startsWith(`GET /forms/${ID}`)).length, attese.length + 1);
  assert.ok(attese.reduce((a, b) => a + b, 0) > 6000, 'l\'attesa totale deve superare i 6 s di prima');
});

test('400 persistente con il form assente dalla lista: fallito, e la diagnosi lo dice', async () => {
  const risposte = [];
  risposte.ultima = quattrocento();
  const { pit } = server(risposte, [{ _id: 'altro', name: NOME }]);
  const esito = await rileggiFormCreato(pit, { id: ID, name: NOME, location: LOC }, orologio());
  assert.equal(esito.letto, null);
  assert.equal(esito.fallito.vistoInLista, false, 'stesso nome con un altro id non e\' il nostro form');
});

test('400 e poi 200: il form e\' verde dopo il secondo tentativo', async () => {
  const { pit } = server([quattrocento(), trovato()]);
  const { attese, attendi } = orologio();
  const esito = await rileggiFormCreato(pit, { id: ID, name: NOME, location: LOC }, { attendi });
  assert.equal(esito.fallito, null);
  assert.equal(esito.letto._id, ID);
  assert.deepEqual(attese, [1500], 'il primo ritardo resta quello di prima');
});

test('200 al primo colpo: nessuna attesa', async () => {
  const { pit, chiamate } = server([trovato()]);
  const { attese, attendi } = orologio();
  const esito = await rileggiFormCreato(pit, { id: ID, name: NOME, location: LOC }, { attendi });
  assert.equal(esito.letto.name, NOME);
  assert.deepEqual(attese, []);
  assert.deepEqual(chiamate, [`GET /forms/${ID}?locationId=${LOC}`], 'niente lista quando la rilettura passa');
});
