import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordedAccessBlock, recordAccountSuspension } from '../src/run/access-block.mjs';

const binding = { client: 'oak-street-bakery', locationId: 'LOC00000000000000006' };
const metadata = JSON.parse(readFileSync(new URL('./fixtures/recovery/oak-street-bakery.recovery-access.json', import.meta.url)));
const dance = JSON.parse(readFileSync(new URL('./fixtures/recovery/rhythm-studio.recovery-access.json', import.meta.url)));
function fixture(t, record) {
  const dir = mkdtempSync(join(tmpdir(), 'surface-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'recovery-access.json');
  const bytes = typeof record === 'string' ? record : JSON.stringify(record);
  writeFileSync(file, bytes);
  return { dir, file, bytes };
}

test('schema1 redirect vincola UI; schema2 metadata e solo advisory, senza migrazione', t => {
  for (const record of [dance, metadata]) {
    const f = fixture(t, record), b = { client: record.client, locationId: record.locationId };
    assert.equal(recordedAccessBlock(f.dir, b), false);
    assert.equal(recordedAccessBlock(f.dir, { ...b, surface: 'ui' }), record.schemaVersion === 1);
    assert.equal(recordAccountSuspension(f.dir, { ...b, location: { id: b.locationId, suspendedInfo: { paused: true } } }), false);
    assert.equal(readFileSync(f.file, 'utf8'), f.bytes);
  }
});

test('dinieghi API, record misti, sconosciuti, corrotti o senza identita restano fail closed', t => {
  for (const record of [
    { ...metadata, surface: 'api', httpStatus: 403 },
    { ...metadata, httpStatus: 401 }, { ...metadata, evidence: 'MEMBERSHIP_DENIED' },
    { ...metadata, source: 'PUT /workflows/wf', httpStatus: 403 },
    { ...metadata, schemaVersion: 99 }, { ...metadata, at: 'invalid' },
    { ...metadata, source: 'GET /locations/other-location' },
    { ...metadata, client: undefined }, { ...metadata, locationId: undefined },
    { ...metadata, state: 'unknown' },
    { ...metadata, observed: {activeStatusDetails: {isActive:false}, suspendedInfo:{paused:'invalid'}} }, null, [], '{bad',
  ]) {
    const f = fixture(t, record);
    assert.equal(recordedAccessBlock(f.dir, binding), true, JSON.stringify(record));
    assert.equal(recordedAccessBlock(f.dir, { ...binding, surface: 'ui' }), true);
    assert.equal(recordAccountSuspension(f.dir, { ...binding, location: { id: binding.locationId, suspendedInfo: { paused: true } } }), true);
    assert.equal(readFileSync(f.file, 'utf8'), f.bytes, 'metadata cannot replace any denial');
  }
});

test('identita diversa resta isolata; location chiamante assente resta conservativa', t => {
  const f = fixture(t, metadata);
  for (const b of [{ ...binding, client: 'other' }, { ...binding, locationId: 'other' }]) {
    assert.equal(recordedAccessBlock(f.dir, b), false);
    assert.equal(recordedAccessBlock(f.dir, { ...b, surface: 'ui' }), false);
    recordAccountSuspension(f.dir, { ...b, location: { id: b.locationId, suspendedInfo: { paused: true } } });
    assert.equal(readFileSync(f.file, 'utf8'), f.bytes);
  }
  assert.equal(recordedAccessBlock(f.dir, { client: binding.client }), true);
});

test('un record UI dichiarato non nasconde un diniego nella prova storica', t => {
  for (const record of [{ ...dance, blockedProof: { ...dance.blockedProof, httpStatus: 403 } },
    { ...metadata, observed: { ...metadata.observed, httpStatus: 403 } }]) {
    const f = fixture(t, record);
    assert.equal(recordedAccessBlock(f.dir, { client: record.client, locationId: record.locationId }), true);
  }
});

test('schema1 valida gli identificatori opzionali a ogni profondita della prova', t => {
  const b = { client: dance.client, locationId: dance.locationId };
  const valid = fixture(t, dance);
  assert.equal(recordedAccessBlock(valid.dir, b), false);
  assert.equal(recordedAccessBlock(valid.dir, { ...b, surface: 'ui' }), true);
  const invalid = [123, null, {}, [], '', ' ', { httpStatus: 403, evidence: 'MEMBERSHIP_DENIED', source: 'PUT /workflows/wf' }];
  for (const value of invalid) {
    for (const depth of [0, 1, 2]) {
      const record = structuredClone(dance);
      let target = record;
      for (let i = 0; i < depth; i += 1) {
        target.blockedProof ??= structuredClone(dance.blockedProof);
        target = target.blockedProof;
      }
      target.blockedGenerationId = value;
      const f = fixture(t, record);
      assert.equal(recordedAccessBlock(f.dir, b), true, JSON.stringify({ value, depth }));
      assert.equal(recordedAccessBlock(f.dir, { ...b, surface: 'ui' }), true);
      assert.equal(recordAccountSuspension(f.dir, { ...b, location: { id: b.locationId, suspendedInfo: { paused: true } } }), true);
      assert.equal(readFileSync(f.file, 'utf8'), f.bytes);
    }
  }
});

test('metadata da una location diversa o senza id non crea evidenza autorizzante', t => {
  const dir=mkdtempSync(join(tmpdir(),'surface-writer-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  for (const location of [{id:'other',suspendedInfo:{paused:true}},{suspendedInfo:{paused:true}}]) {
    assert.throws(()=>recordAccountSuspension(dir,{...binding,location}),/identity mismatch/);
  }
});
