import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validatePrincipal, confirmIdentity } from '../src/ghl/guard.mjs';

process.env.GHL_LOCATION_ID = 'fixture-location-for-scope';
const { checkScope } = await import('../src/ghl/session.mjs');
const ROOT = mkdtempSync(join(tmpdir(), 'identity-'));
const LOCATION = 'aBcDeFgHiJkLmNoPqRsT';
const COMPANY = 'company-test';
const USER = 'user-test';
const EMAIL = 'agent@example.test';

writeFileSync(join(ROOT, 'locations.allow.json'), JSON.stringify({
  [LOCATION]: { client: 'Acme Sailing', allowWrite: true },
}, null, 2));

const expected = { userId: USER, email: EMAIL, companyId: COMPANY, locationId: LOCATION, role: 'admin' };
const principal = (overrides = {}) => ({
  id: USER,
  email: EMAIL,
  companyId: COMPANY,
  roles: { locationIds: [LOCATION] },
  role: 'admin',
  type: 'agency',
  permissions: { workflows_read_only: false },
  ...overrides,
});

const letture = (record) => ({
  leggiFattiDelToken: async () => ({ userId: record.id, companyId: record.companyId, email: record.email }),
  leggiMembership: async () => record,
});

function jwt(payload) {
  const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.signature`;
}

test('agency token con claim locations stale: il claim resta informativo', () => {
  assert.doesNotThrow(() => checkScope({
    'token-id': jwt({ role: 'admin', type: 'agency', locations: ['another-location'] }),
  }));
});

test('token workflow read-only: resta bloccato', () => {
  assert.throws(() => checkScope({
    'token-id': jwt({ role: 'user', type: 'agency', permissions: { workflows_read_only: true } }),
  }), /read-only/);
});

test('principal agency corretto con membership corrente: passa', () => {
  assert.deepEqual(validatePrincipal(principal(), expected), []);
});

test('principal con email, company o membership errate: blocca ogni mismatch', () => {
  assert.match(validatePrincipal(principal({ email: 'other@example.test' }), expected).join('; '), /email actor inattesa/);
  assert.match(validatePrincipal(principal({ companyId: 'other-company' }), expected).join('; '), /companyId atteso/);
  assert.match(validatePrincipal(principal({ roles: { locationIds: [] } }), expected).join('; '), /membership assente/);
  assert.match(validatePrincipal(principal({ permissions: { workflows_read_only: true } }), expected).join('; '), /senza permesso/);
});

test('record user non canonico o expected identity incompleto blocca', () => {
  assert.match(
    validatePrincipal(principal({ identityMismatch: ['user record id disagrees with authenticated principal'] }), expected).join('; '),
    /disagrees with authenticated/,
  );
  assert.match(
    validatePrincipal(principal(), { locationId: LOCATION }).join('; '),
    /userId actor atteso.*email actor attesa.*companyId actor atteso.*ruolo actor atteso/,
  );
});

test('confirmIdentity richiede id location/company e principal coerenti', async () => {
  await assert.doesNotReject(() => confirmIdentity(
    ROOT,
    LOCATION,
    { leggiLocation: async () => ({ id: LOCATION, companyId: COMPANY, name: 'Acme Sailing' }), ...letture(principal()) },
    expected,
  ));

  await assert.rejects(() => confirmIdentity(
    ROOT,
    LOCATION,
    { leggiLocation: async () => ({ id: 'different-location', companyId: COMPANY, name: 'Acme Sailing' }), ...letture(principal()) },
    expected,
  ), /location id letto/);

  await assert.rejects(() => confirmIdentity(
    ROOT,
    LOCATION,
    { leggiLocation: async () => ({ id: LOCATION, companyId: COMPANY, name: 'Acme Sailing' }), ...letture(principal({ roles: { locationIds: [] } })) },
    expected,
  ), /membership assente/);
});

test('workflowsEnabled false sul record ferma la scrittura come workflowsReadOnly', () => {
  assert.match(validatePrincipal(principal({ permissions: { workflowsEnabled: false, workflowsReadOnly: false } }), expected).join('; '), /senza permesso/);
  assert.deepEqual(validatePrincipal(principal({ permissions: { workflowsEnabled: true, workflowsReadOnly: false } }), expected), []);
});
