import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_LOCATION_ID = 'fixture-location-for-client-policy';
const { retryBudget, canonicalPrincipal } = await import('../src/ghl/client.mjs');

test('retryBudget: solo le letture possono essere ritentate', () => {
  assert.equal(retryBudget('GET'), 4);
  assert.equal(retryBudget('HEAD', 7), 7);
  assert.equal(retryBudget('OPTIONS', 3), 3);
  assert.equal(retryBudget('POST'), 1);
  assert.equal(retryBudget('PUT', 9), 1);
  assert.equal(retryBudget('DELETE', 9), 1);
});

test('canonicalPrincipal usa l email del principal autenticato e segnala il conflitto', () => {
  const principal = canonicalPrincipal(
    { userId: 'authenticated-A', companyId: 'company-A', role: 'admin', email: 'auth@example.test' },
    { id: 'authenticated-A', email: 'record@example.test', companyId: 'company-A', roles: { locationIds: ['loc'] } },
    'authenticated-A',
  );
  assert.equal(principal.email, 'auth@example.test');
  assert.equal(principal.authenticatedEmail, 'auth@example.test');
  assert.equal(principal.recordEmail, 'record@example.test');
  assert.ok(principal.identityMismatch.includes('current/user email disagree'));
});

test('canonicalPrincipal non sostituisce actor corrente con record user diverso', () => {
  const principal = canonicalPrincipal(
    { userId: 'authenticated-A', companyId: 'company-A', role: 'admin' },
    { id: 'record-B', email: 'wrong@example.test', companyId: 'company-B', roles: { locationIds: ['loc'] } },
    'authenticated-A',
  );
  assert.equal(principal.id, 'authenticated-A');
  assert.equal(principal.recordUserId, 'record-B');
  assert.ok(principal.identityMismatch.length >= 2);
});
