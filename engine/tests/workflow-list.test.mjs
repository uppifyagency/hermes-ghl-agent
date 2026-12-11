// Difetto D (revisione avversariale del 23/09/2026): `listWorkflows()`/`findWorkflow()`
// non passavano `allowDuplicateNames`, e un doppione ESTRANEO sulla location (una run
// Ask AI lascia "Email Open Notification" a ripetizione, il builder non rispetta i
// nomi) faceva fallire `createWorkflow` per QUALUNQUE workflow nuovo, non solo per
// quello col nome ripetuto. `src/run/run.mjs:262` ora chiama
// `createWorkflow(w.name, { allowDuplicateNames: true })`; questo file prova la parte
// pura che quella chiamata attraversa (`verificaRigheWorkflow`, `trovaRigaPerNome`,
// estratte da `listWorkflows`/`findWorkflow` in src/ghl/wf.mjs), senza un account
// vero — lo stesso stile di tests/rirun.test.mjs, che prova la stessa storia un
// livello sopra (`findWorkflowRow`, il cancello della ri-run).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = process.env.GHL_LOCATION_ID || 'FIXTURELOCATION0001';
const { verificaRigheWorkflow, trovaRigaPerNome } = await import('../src/ghl/wf.mjs');

const riga = (id, name, extra = {}) => ({ id, name, type: 'workflow', ...extra });

test('verificaRigheWorkflow: senza doppioni, passa in entrambi i modi', () => {
  const righe = [riga('1', 'A'), riga('2', 'B')];
  assert.deepEqual(verificaRigheWorkflow(righe), righe);
  assert.deepEqual(verificaRigheWorkflow(righe, { allowDuplicateNames: true }), righe);
});

test('verificaRigheWorkflow: doppioni ESTRANEI fermano la lista di default...', () => {
  // Come su test-location il 23/09/2026: tre "Email Open Notification" di run Ask AI
  // passate, nessuna relazione con lo spec che sta per scrivere un workflow nuovo.
  const righe = [riga('a1', 'Email Open Notification'), riga('a2', 'Email Open Notification'), riga('a3', 'Email Open Notification')];
  assert.throws(() => verificaRigheWorkflow(righe), /lista workflow ambigua: nome duplicato/);
});

test('...ma non con allowDuplicateNames: true (il fix del 23/09)', () => {
  const righe = [riga('a1', 'Email Open Notification'), riga('a2', 'Email Open Notification'), riga('a3', 'Email Open Notification')];
  assert.deepEqual(verificaRigheWorkflow(righe, { allowDuplicateNames: true }), righe);
});

test('verificaRigheWorkflow: le cartelle non contano ai fini del doppione', () => {
  const righe = [riga('d1', 'Cartella', { type: 'directory' }), riga('d2', 'Cartella', { type: 'directory' })];
  assert.deepEqual(verificaRigheWorkflow(righe), []);
});

test('trovaRigaPerNome: nome assente torna null (createWorkflow puo\' procedere a crearlo)', () => {
  const righe = [riga('a1', 'Email Open Notification'), riga('a2', 'Email Open Notification')];
  assert.equal(trovaRigaPerNome(righe, '[PER] Nuovo workflow'), null);
});

test('trovaRigaPerNome: un solo match torna la riga (idempotenza sul nome)', () => {
  const bersaglio = riga('c1', '[PER] Nuovo workflow');
  const righe = [riga('a1', 'Email Open Notification'), bersaglio];
  assert.equal(trovaRigaPerNome(righe, '[PER] Nuovo workflow'), bersaglio);
});

test('trovaRigaPerNome: un doppione sul nome CERCATO ferma comunque', () => {
  // allowDuplicateNames dichiara "i nomi ripetuti di ALTRI workflow non mi
  // riguardano", non "posso creare un doppione di quello che sto scrivendo": la
  // regola 4 di AGENTS.md (idempotenza sul nome) resta in piedi per il nome cercato.
  const righe = [riga('x1', '[PER] Nuovo workflow'), riga('x2', '[PER] Nuovo workflow')];
  assert.throws(() => trovaRigaPerNome(righe, '[PER] Nuovo workflow'), /ambiguo: piu' righe hanno lo stesso nome/);
});

test('scenario intero del difetto D: doppioni estranei + nome cercato assente = createWorkflow puo\' procedere', () => {
  const righe = verificaRigheWorkflow([
    riga('a1', 'Email Open Notification'),
    riga('a2', 'Email Open Notification'),
    riga('a3', 'Email Open Notification'),
    riga('b1', '[PER] 01. Nuovo lead'),
  ], { allowDuplicateNames: true });
  assert.equal(trovaRigaPerNome(righe, '[PER] 02. Preventivo inviato'), null);
  assert.equal(trovaRigaPerNome(righe, '[PER] 01. Nuovo lead').id, 'b1');
});
