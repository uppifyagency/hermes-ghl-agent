// La fusione del registro di setup fra due esecuzioni della stessa run
// (src/setup/setup.mjs, `unisciAssetSetup`).
//
// Difetto (revisione del banco di prova, 23/09/2026): `diff()` confronta con
// l'inventario DAL VIVO, non con quello che il file di setup precedente gia' diceva.
// Rilanciare il setup della stessa run trova pipeline/campi/calendari/form/tag gia'
// creati dalla prima esecuzione, li riconosce (non li ricrea), e `res.created` per
// quella voce torna vuoto — scriverlo al posto del file precedente cancella l'unica
// prova che quegli asset sono nostri. Successo dal vivo il 23/09/2026 sulla run PER
// di test-location: 3 pipeline, 4 campi, 8 calendari, 2 form spariti dal registro.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID ||= 'FIXTURELOCATION0002';
const { unisciAssetSetup, setupPrecedenteDellaStessaRun } = await import('../src/setup/setup.mjs');

const vuoto = () => ({
  pipelines: [], stages: [], tags: [], fields: [], lostReasons: [],
  calendars: [], forms: [], customValues: [], failed: [],
});

test('primo setup crea, secondo riconosce: il file finale elenca ancora i creati', () => {
  const primo = {
    ...vuoto(),
    pipelines: [{ name: 'Acquisizione', id: 'pipe1', stages: ['Nuovo lead'] }],
    tags: ['prova-lead-caldo'],
    fields: ['contact.punteggio'],
    calendars: [{ name: 'Consulenza', id: 'cal1', slotDuration: 30, teamMembers: 1 }],
    forms: [{ name: 'Contatto', id: 'form1', fields: 3 }],
  };
  // Il secondo setup, sulla STESSA run, non trova niente da creare: `diff()` ha
  // riconosciuto tutto contro l'inventario dal vivo.
  const secondo = vuoto();
  const unito = unisciAssetSetup(primo, secondo);
  assert.deepEqual(unito.pipelines, primo.pipelines, 'la pipeline creata dal primo setup resta sua');
  assert.deepEqual(unito.tags, primo.tags);
  assert.deepEqual(unito.fields, primo.fields);
  assert.deepEqual(unito.calendars, primo.calendars);
  assert.deepEqual(unito.forms, primo.forms);
});

test('senza un precedente (prima esecuzione), il registro e\' semplicemente quello nuovo', () => {
  const nuovo = { ...vuoto(), tags: ['prova-lead-caldo'] };
  assert.deepEqual(unisciAssetSetup(null, nuovo), nuovo);
});

test('un asset creato SOLO da questa esecuzione (non nel precedente) entra comunque', () => {
  const precedente = { ...vuoto(), tags: ['vecchio'] };
  const nuovo = { ...vuoto(), tags: ['nuovo'] };
  assert.deepEqual(unisciAssetSetup(precedente, nuovo).tags, ['vecchio', 'nuovo']);
});

test('nessun doppione quando lo stesso id/nome compare in entrambi', () => {
  const precedente = { ...vuoto(), customValues: [{ id: 'cv1', name: 'Link calendario' }] };
  const nuovo = { ...vuoto(), customValues: [{ id: 'cv1', name: 'Link calendario' }] };
  assert.deepEqual(unisciAssetSetup(precedente, nuovo).customValues, [{ id: 'cv1', name: 'Link calendario' }]);
});

test('le fasi aggiunte a una pipeline (stages) si uniscono per pipeline, non si sovrascrivono', () => {
  const precedente = { ...vuoto(), stages: [{ pipeline: 'Acquisizione', id: 'pipeX', aggiunte: ['Nuovo lead'] }] };
  // La seconda esecuzione ha aggiunto un'ALTRA fase alla stessa pipeline (uno spec
  // esteso fra un tentativo e l'altro, o un'aggiunta parziale la prima volta).
  const nuovo = { ...vuoto(), stages: [{ pipeline: 'Acquisizione', id: 'pipeX', aggiunte: ['Qualifica'] }] };
  const unito = unisciAssetSetup(precedente, nuovo);
  assert.deepEqual(unito.stages, [{ pipeline: 'Acquisizione', id: 'pipeX', aggiunte: ['Nuovo lead', 'Qualifica'] }]);
});

test('i falliti sono solo quelli di questa esecuzione: un fallimento vecchio non e\' un asset da rivendicare', () => {
  const precedente = { ...vuoto(), failed: [{ kind: 'tag', name: 'x', error: 'vecchio fallimento' }] };
  const nuovo = { ...vuoto(), failed: [] };
  assert.deepEqual(unisciAssetSetup(precedente, nuovo).failed, []);
});

test('un asset che NESSUNA delle due esecuzioni ha mai creato non entra: niente inventato', () => {
  // Non e' un test che possa fallire chiamando unisciAssetSetup con dati inventati:
  // la funzione unisce solo cio' che le viene passato. La prova sta nella forma della
  // firma stessa — non legge l'inventario, non accetta altro che i due registri.
  const unito = unisciAssetSetup({ ...vuoto(), tags: ['a'] }, { ...vuoto(), tags: ['b'] });
  assert.deepEqual(unito.tags.sort(), ['a', 'b']);
  assert.equal(unito.pipelines.length, 0);
});

// setupPrecedenteDellaStessaRun: il cancello prima della fusione. Un file di setup che
// non e' della stessa run (client, location o manifestId diversi — una lettera di run
// riusata da un tentativo estraneo) non entra nella fusione: si scrive solo quello che
// QUESTA esecuzione ha visto, mai il registro di un altro cliente o di un altro spec.
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function fileTemporaneo(t, dati) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'setup-registro-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'setup.run-A.json');
  writeFileSync(file, JSON.stringify(dati));
  return file;
}

test('stesso client, location e manifestId: il precedente si prende', (t) => {
  const file = fileTemporaneo(t, { client: 'fixture', locationId: 'LOC1', run: 'A', manifestId: 'm1', tags: ['x'] });
  const r = setupPrecedenteDellaStessaRun(file, { client: 'fixture', locationId: 'LOC1', run: 'A', manifestId: 'm1' });
  assert.deepEqual(r?.tags, ['x']);
});

test('client diverso: il file non e\' della stessa run, niente fusione', (t) => {
  const file = fileTemporaneo(t, { client: 'altro', locationId: 'LOC1', run: 'A', manifestId: 'm1', tags: ['x'] });
  assert.equal(setupPrecedenteDellaStessaRun(file, { client: 'fixture', locationId: 'LOC1', run: 'A', manifestId: 'm1' }), null);
});

test('manifestId diverso: un tentativo estraneo con la stessa lettera di run, niente fusione', (t) => {
  const file = fileTemporaneo(t, { client: 'fixture', locationId: 'LOC1', run: 'A', manifestId: 'm-vecchio', tags: ['x'] });
  assert.equal(setupPrecedenteDellaStessaRun(file, { client: 'fixture', locationId: 'LOC1', run: 'A', manifestId: 'm-nuovo' }), null);
});

test('file assente: nessun precedente, non un errore', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'setup-registro-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(setupPrecedenteDellaStessaRun(join(dir, 'setup.run-A.json'), { client: 'fixture', locationId: 'LOC1', run: 'A', manifestId: 'm1' }), null);
});
