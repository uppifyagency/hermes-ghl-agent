import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accountSuspension, recordAccountSuspension, recordedAccessBlock } from '../src/run/access-block.mjs';

// Campi letti da GET /locations/{id} il 05/10/2026, in artifacts/<slug>/discovery/inventory.json.
const DANCE_LIFE = { id: 'LOC00000000000000009', name: 'Rhythm Studio',
  activeStatusDetails: { isActive: false, updatedAt: '2026-08-19T16:16:12.978Z', reason: 'stripe subscription webhook' },
  suspendedInfo: { restricted: false, approvalState: 'APPROVED', reason: 'stripe subscription webhook', paused: true } };
const SANE = {
  'test-location': { id: 'loc-test', activeStatusDetails: { reason: 'INITIAL LOCATION CREATION', isActive: true } },
  'northwind-realty': { id: 'loc-era', activeStatusDetails: { isActive: true }, suspendedInfo: { restricted: true } },
  'pine-hill-studio': { id: 'loc-fv', activeStatusDetails: { isActive: true }, suspendedInfo: { restricted: false, paused: false } },
};

function dir(t) {
  const root = mkdtempSync(join(tmpdir(), 'account-suspension-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('a suspended location read by the API is recorded as advisory metadata for that client', t => {
  const root = dir(t);
  assert.ok(accountSuspension(DANCE_LIFE));
  assert.equal(recordAccountSuspension(root, { client: 'rhythm-studio', locationId: DANCE_LIFE.id, location: DANCE_LIFE, at: '2026-10-05T10:00:00.000Z' }), false);
  const access = JSON.parse(readFileSync(join(root, 'recovery-access.json'), 'utf8'));
  assert.equal(access.schemaVersion, 3);
  assert.equal(access.surface, 'ui');
  assert.equal(recordedAccessBlock(root, { client: 'rhythm-studio', locationId: DANCE_LIFE.id, surface: 'ui' }), false);
  assert.equal(access.state, 'blocked');
  assert.equal(access.evidence, 'ACCOUNT_SUSPENDED');
  assert.equal(access.at, '2026-10-05T10:00:00.000Z');
  assert.deepEqual(access.observed, { activeStatusDetails: DANCE_LIFE.activeStatusDetails, suspendedInfo: DANCE_LIFE.suspendedInfo });
  assert.equal(recordedAccessBlock(root, { client: 'rhythm-studio', locationId: DANCE_LIFE.id }), false, 'API access is not denied by metadata');
  assert.equal(recordedAccessBlock(root, { client: 'other', locationId: DANCE_LIFE.id }), false, 'the record is bound to its client');
});

test('either signal alone is a suspension', () => {
  assert.ok(accountSuspension({ activeStatusDetails: { isActive: false } }));
  assert.ok(accountSuspension({ activeStatusDetails: { isActive: true }, suspendedInfo: { paused: true } }));
});

test('a healthy location records nothing, restricted or not', t => {
  for (const [client, location] of Object.entries(SANE)) {
    const root = dir(t);
    assert.equal(accountSuspension(location), null, client);
    assert.equal(recordAccountSuspension(root, { client, locationId: location.id, location }), false, client);
    assert.equal(existsSync(join(root, 'recovery-access.json')), false, client);
  }
});

test('a location that could not be read, or came back without status fields, is not a suspension', t => {
  for (const location of [null, undefined, {}, { id: 'x' }, { activeStatusDetails: null, suspendedInfo: null }, { activeStatusDetails: {} }, 'Service Unavailable']) {
    const root = dir(t);
    assert.equal(accountSuspension(location), null, JSON.stringify(location));
    assert.equal(recordAccountSuspension(root, { client: 'x', locationId: 'x', location }), false, JSON.stringify(location));
    assert.equal(existsSync(join(root, 'recovery-access.json')), false, JSON.stringify(location));
  }
});

test('an access block already recorded is kept byte for byte', t => {
  const root = dir(t), file = join(root, 'recovery-access.json');
  const old = readFileSync(new URL('./fixtures/recovery/rhythm-studio.recovery-access.json', import.meta.url), 'utf8');
  writeFileSync(file, old);
  assert.equal(recordAccountSuspension(root, { client: 'rhythm-studio', locationId: DANCE_LIFE.id, location: DANCE_LIFE }), false);
  assert.equal(readFileSync(file, 'utf8'), old);
  assert.equal(recordAccountSuspension(root, { client: 'rhythm-studio', locationId: DANCE_LIFE.id, location: { ...DANCE_LIFE, activeStatusDetails: { isActive: true }, suspendedInfo: null } }), false,
    'a healthy API read does not erase historical UI evidence');
  assert.equal(readFileSync(file, 'utf8'), old);
});
