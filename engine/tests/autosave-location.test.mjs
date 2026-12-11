import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertWriteAllowed, classificaScrittura } from '../src/ghl/guard.mjs';
import { attivaAutoSave, rigaManualeAutoSave, rottaAutoSave } from '../src/setup/autosave.mjs';

const LOC = 'aBcDeFgHiJkLmNoPqRsT';
const OTHER = 'zYxWvUtSrQpOnMlKjIhG';

const finto = (stato) => async (method, url, { body } = {}) => {
  stato.chiamate.push({ method, url, body });
  if (method === 'GET') return stato.leggi ?? { ok: true, status: 200, data: stato.letto };
  if (!stato.sordo) stato.letto = { ...stato.letto, ...body };
  return { ok: true, status: 200, data: { ...stato.letto, ...body } };
};

test('autosave: spento, lo accende con PUT {isActive:true} e lo prova con la rilettura', async () => {
  const stato = { letto: { isActive: false, locationId: LOC }, chiamate: [] };
  const esito = await attivaAutoSave({ ghl: finto(stato), location: LOC, apply: true });
  assert.equal(esito.esito, 'attivo');
  assert.deepEqual(stato.chiamate.map((c) => c.method), ['GET', 'PUT', 'GET']);
  assert.equal(stato.chiamate[1].url, `https://backend.leadconnectorhq.com/workflow/${LOC}/auto-save/settings`);
  assert.deepEqual(stato.chiamate[1].body, { isActive: true });
  assert.equal(rigaManualeAutoSave(esito), null);
});

test('autosave: gia acceso non scrive', async () => {
  const stato = { letto: { isActive: true }, chiamate: [] };
  const esito = await attivaAutoSave({ ghl: finto(stato), location: LOC, apply: true });
  assert.equal(esito.esito, 'attivo');
  assert.deepEqual(stato.chiamate.map((c) => c.method), ['GET']);
});

test('autosave: senza impostazione salvata (risposta vuota) scrive', async () => {
  const stato = { letto: {}, chiamate: [] };
  assert.equal((await attivaAutoSave({ ghl: finto(stato), location: LOC, apply: true })).esito, 'attivo');
  assert.equal(stato.chiamate[1].method, 'PUT');
});

test('autosave: senza apply legge e basta', async () => {
  const stato = { letto: { isActive: false }, chiamate: [] };
  const esito = await attivaAutoSave({ ghl: finto(stato), location: LOC });
  assert.equal(esito.esito, 'dry-run');
  assert.deepEqual(stato.chiamate.map((c) => c.method), ['GET']);
  assert.equal(rigaManualeAutoSave(esito), null);
});

test('autosave: un 200 che la rilettura smentisce diventa una riga per il revisore', async () => {
  const stato = { letto: { isActive: false }, chiamate: [], sordo: true };
  const esito = await attivaAutoSave({ ghl: finto(stato), location: LOC, apply: true });
  assert.equal(esito.esito, 'fallito');
  assert.match(rigaManualeAutoSave(esito), /Global Workflow Settings > Auto save/);
});

test('autosave: errore di lettura o di rete non lancia', async () => {
  const http = await attivaAutoSave({ ghl: finto({ chiamate: [], leggi: { ok: false, status: 401, data: {} } }), location: LOC, apply: true });
  assert.equal(http.esito, 'fallito');
  assert.match(http.motivo, /HTTP 401/);
  const rete = await attivaAutoSave({ ghl: async () => { throw new Error('ECONNRESET'); }, location: LOC, apply: true });
  assert.match(rigaManualeAutoSave(rete), /ECONNRESET/);
});

test('guardia: l impostazione autosave e della location, non una scrittura di workflow', () => {
  assert.equal(classificaScrittura('PUT', rottaAutoSave(LOC)), null);
  assert.equal(classificaScrittura('DELETE', rottaAutoSave(LOC))?.tipo, 'workflow');
  const root = mkdtempSync(join(tmpdir(), 'autosave-guard-'));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({
    [LOC]: { client: 'Acme Sailing', allowWrite: true },
    [OTHER]: { client: 'Altro Cliente', allowWrite: true },
  }));
  assert.doesNotThrow(() => assertWriteAllowed(root, 'PUT', rottaAutoSave(LOC), LOC, { isActive: true }));
  assert.throws(() => assertWriteAllowed(root, 'PUT', rottaAutoSave(OTHER), LOC, { isActive: true }), /target location incoerente/);
});
