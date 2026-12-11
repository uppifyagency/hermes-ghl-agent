import test from 'node:test';
import assert from 'node:assert/strict';
import { submissionCoverage, storicoVivoRisolto, withUnresolvedEvidence, fondiReferto } from '../src/run/askai-esito.mjs';

const NUOVO = '65da6484-ba2c-4e88-ab0a-69a0b060cb6b';
const VECCHIO = 'b7b9cc5c-2d36-4af6-8916-f5b6da1fa870';
const NOME = '[AI-bis] 04.1 Preventivo - Follow-up del giovedì';
const H1 = 'a'.repeat(64);
const H2 = 'b'.repeat(64);

function casoConStorico() {
  const esito = {
    attempted: true, ok: true, id: NUOVO, steps: 11, nomeRichiesto: NOME,
    evidenceCoverage: { schema: 1, levels: [{ path: '.', files: [{ name: 'esito.json', sha256: H1 }] }] },
  };
  const storico = { attempted: true, ok: false, idNuovi: [VECCHIO], submissionState: 'uncertain', causa: 'incerta' };
  return submissionCoverage([
    { path: '.', files: [{ name: 'esito.json', sha256: H1 }], rows: [esito], outcome: esito, invalid: [] },
    { path: 'history/1793100302520', files: [{ name: 'esito.json', sha256: H2 }], rows: [storico], outcome: storico, invalid: [], historical: true },
  ]);
}

test('uno storico incerto il cui workflow non esiste piu e nessun doppione: la voce riletta resta ok', () => {
  const coverage = casoConStorico();
  assert.equal(coverage.unresolved.length, 1, 'il caso riproduce lo storico non coperto');
  const vivi = [{ id: NUOVO, name: NOME }];
  assert.equal(storicoVivoRisolto(coverage, { id: NUOVO, nome: NOME, vivi }).unresolved.length, 0);
});

test('il workflow archiviato ancora vivo tiene la voce incerta', () => {
  const vivi = [{ id: NUOVO, name: NOME }, { id: VECCHIO, name: NOME }];
  assert.equal(storicoVivoRisolto(casoConStorico(), { id: NUOVO, nome: NOME, vivi }).unresolved.length, 1);
});

test('un doppione con lo stesso nome tiene la voce incerta anche se l\'id archiviato non c\'e', () => {
  const vivi = [{ id: NUOVO, name: NOME }, { id: 'altro-id', name: NOME }];
  assert.equal(storicoVivoRisolto(casoConStorico(), { id: NUOVO, nome: NOME, vivi }).unresolved.length, 1);
});

test('se il workflow nuovo non compare nella lista non si risolve nulla', () => {
  assert.equal(storicoVivoRisolto(casoConStorico(), { id: NUOVO, nome: NOME, vivi: [] }).unresolved.length, 1);
});

const ORFANO = '11111111-2222-4333-8444-555555555555';

function casoUcciso(traffic) {
  const esito = {
    attempted: true, ok: true, id: NUOVO, steps: 11, nomeRichiesto: NOME,
    evidenceCoverage: { schema: 1, levels: [{ path: '.', files: [{ name: 'esito.json', sha256: H1 }] }] },
  };
  return submissionCoverage([
    { path: '.', files: [{ name: 'esito.json', sha256: H1 }], rows: [esito], outcome: esito, invalid: [] },
    { path: 'history/1793100302520', files: [{ name: 'prompt.txt', sha256: H2 }], rows: [], outcome: null, invalid: [], historical: true },
    { path: 'history/1793100302520/tentativo-1', files: [{ name: 'submission.json', sha256: H2 }, { name: 'traffic.json', sha256: H2 }],
      rows: [{ invioIniziato: true }, { traffic }], outcome: null, invalid: [], historical: true },
  ]);
}

const catturato = (id) => [{ id: 1, method: 'POST', url: `https://backend.leadconnectorhq.com/workflow/LOC/${id}/auto-save`, requestBody: '{}', response: { status: 200, body: '{}' } }];

test('una run uccisa il cui workflow vive con un nome scelto da Ask AI tiene la voce incerta', () => {
  const traffic = catturato(ORFANO.toUpperCase());
  const vivi = [{ id: NUOVO, name: NOME }, { id: ORFANO, name: 'Email Open Notification' }];
  assert.equal(storicoVivoRisolto(casoUcciso(traffic), { id: NUOVO, nome: NOME, vivi }).unresolved.length, 2);
});

test('uno storico avviato senza alcun id registrato non si risolve', () => {
  const vivi = [{ id: NUOVO, name: NOME }];
  assert.equal(storicoVivoRisolto(casoUcciso([]), { id: NUOVO, nome: NOME, vivi }).unresolved.length, 2);
});

test('la run uccisa il cui workflow non esiste piu si risolve', () => {
  const traffic = catturato(ORFANO);
  const vivi = [{ id: NUOVO, name: NOME }];
  assert.equal(storicoVivoRisolto(casoUcciso(traffic), { id: NUOVO, nome: NOME, vivi }).unresolved.length, 0);
});

test('un doppione che differisce solo per maiuscole e spazi tiene la voce incerta', () => {
  const vivi = [{ id: NUOVO, name: NOME }, { id: 'altro-id', name: ` ${NOME.toUpperCase()} ` }];
  assert.equal(storicoVivoRisolto(casoConStorico(), { id: NUOVO, nome: NOME, vivi }).unresolved.length, 1);
});

test('uno storico con prove illeggibili non si risolve anche se un altro file nomina un id', () => {
  const esito = {
    attempted: true, ok: true, id: NUOVO, steps: 11, nomeRichiesto: NOME,
    evidenceCoverage: { schema: 1, levels: [{ path: '.', files: [{ name: 'esito.json', sha256: H1 }] }] },
  };
  const coverage = submissionCoverage([
    { path: '.', files: [{ name: 'esito.json', sha256: H1 }], rows: [esito], outcome: esito, invalid: [] },
    { path: 'history/1793100302520', files: [{ name: 'esito.json', sha256: H2 }, { name: 'traffic.json', sha256: H2 }],
      rows: [{ traffic: catturato(VECCHIO) }], outcome: null, invalid: ['esito.json'], historical: true },
  ]);
  const vivi = [{ id: NUOVO, name: NOME }, { id: ORFANO, name: 'Email Open Notification' }];
  assert.equal(storicoVivoRisolto(coverage, { id: NUOVO, nome: NOME, vivi }).unresolved.length, 1);
});


test('la fusione conserva la riconciliazione live del tentativo nuovo ok', () => {
  const coverage = casoConStorico();
  const row = { n: 1, attempted: true, ok: true, esito: 'ok', id: NUOVO, steps: 11, nomeRichiesto: NOME, evidenceCoverage: coverage };
  const resolved = storicoVivoRisolto(coverage, { id: NUOVO, nome: NOME, vivi: [{ id: NUOVO, name: NOME }] });
  const fresh = withUnresolvedEvidence(row, resolved);
  const meta = { generatore: 'ask-ai', client: 'harbor-sofas', run: 'AI-bisR', promptsFile: 'prompts.md' };
  const merged = fondiReferto({ ...meta, workflows: [{ ...row, ok: false, esito: 'incerta' }] }, { ...meta, workflows: [fresh] });
  assert.equal(merged.workflows[0].ok, true);
  assert.equal(merged.workflows[0].esito, 'ok');
  assert.deepEqual(merged.workflows[0].evidenceCoverage.unresolved, []);
});
