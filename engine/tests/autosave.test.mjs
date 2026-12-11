import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = 'fixture-location';

const { classificaAutoSave, classificaCommit, classificaValidate } = await import('../src/ghl/wf.mjs');
const { esitoRiga } = await import('../src/run/deliver.mjs');

test('auto-save 200: esito normale', () => {
  assert.deepEqual(
    classificaAutoSave({ status: 200, ok: true, data: { saved: true } }),
    { status: 200, ok: true, kind: 'ok', message: '{"saved":true}' },
  );
});

test('auto-save 422 not draft: marker atteso, non successo', () => {
  const esito = classificaAutoSave({
    status: 422,
    ok: false,
    data: { msg: 'Cannot auto save workflow which is not draft' },
  });
  assert.equal(esito.status, 422);
  assert.equal(esito.ok, false);
  assert.equal(esito.expected, true);
  assert.equal(esito.kind, 'not-draft');
  assert.match(esito.message, /not draft/);
});

test('auto-save 422 diverso: rifiuto inatteso', () => {
  const esito = classificaAutoSave({
    status: 422,
    ok: false,
    data: { msg: 'Workflow version is stale' },
  });
  assert.equal(esito.ok, false);
  assert.equal(esito.expected, false);
  assert.equal(esito.kind, 'rejected');
});

test('auto-save 500: rifiuto inatteso', () => {
  const esito = classificaAutoSave({
    status: 500,
    ok: false,
    data: 'backend unavailable',
  });
  assert.equal(esito.ok, false);
  assert.equal(esito.expected, false);
  assert.equal(esito.kind, 'rejected');
});

test('commit: solo 200 con messaggio canonico è successo', () => {
  const ok = classificaCommit({
    status: 200,
    ok: true,
    data: { msg: 'Workflow committed successfully' },
  });
  assert.deepEqual(ok, {
    status: 200,
    ok: true,
    kind: 'ok',
    message: 'Workflow committed successfully',
  });

  assert.equal(classificaCommit({
    status: 201,
    ok: true,
    data: { msg: 'Workflow committed successfully' },
  }).ok, false);
  assert.equal(classificaCommit({
    status: 200,
    ok: true,
    data: { msg: 'accepted' },
  }).ok, false);
  const already = classificaCommit({
    status: 200,
    ok: true,
    data: { msg: 'Already committed auto saved workflow with session id: undefined' },
  });
  assert.equal(already.ok, true);
  assert.equal(already.kind, 'ok');
});

test('validator: 200 senza valid true non è successo', () => {
  assert.equal(classificaValidate({ status: 200, ok: true, data: {} }).ok, false);
  assert.equal(classificaValidate({ status: 200, ok: true, data: { valid: false } }).ok, false);
  assert.equal(classificaValidate({ status: 200, ok: true, data: { valid: true } }).ok, true);
  assert.equal(classificaValidate({ status: 200, ok: true, data: { valid: true, assetWarnings: ['ASSET_TAG_NOT_FOUND'] } }).ok, false);
  assert.equal(classificaValidate({ status: 200, ok: true, data: { valid: true, assetWarnings: [{ code: 'WRONG_LOCATION', severity: 'error' }] } }).ok, false);
});

test('deliver espone il marker not-draft come salvataggio non confermato', () => {
  const esito = esitoRiga({
    name: 'W',
    ok: false,
    save: {
      autoSave: {
        status: 422,
        ok: false,
        kind: 'not-draft',
      },
    },
  }, null);
  assert.equal(esito.simbolo, '✗');
  assert.match(esito.testo, /^auto-save 422 not draft: salvataggio dell'editor non confermato$/);
});
