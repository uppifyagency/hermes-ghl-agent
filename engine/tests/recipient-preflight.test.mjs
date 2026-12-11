import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preflightRecipients } from '../src/run/recipient-preflight.mjs';

const inventory = {
  location: { id: 'loc-1', companyId: 'co-1' },
  _meta: { usersLocationScoped: true, usersCompanyScoped: true, locationId: 'loc-1' },
  users: [{ id: 'u-1', name: 'Marta Rossi', email: 'marta@example.test', role: 'commerciale', locationIds: ['loc-1'] }],
};

test('recipient preflight: intento mancante è locale e il resto resta eleggibile', () => {
  const result = preflightRecipients({
    inventory,
    spec: {
      client: 'Client',
      run: 'A',
      workflows: [
        { name: 'OK', steps: [{ type: 'task-notification', title: 'T', body: 'B', recipient: 'Marta Rossi' }] },
        { name: 'HOLD', steps: [{ type: 'internal_notification', subject: 'S', body: 'B' }] },
      ],
    },
  });
  assert.equal(result.summary.total, 2);
  assert.equal(result.summary.accepted, 1);
  assert.equal(result.summary.blocked, 1);
  assert.equal(result.hasBlockers, true);
  assert.equal(result.applicable[0].selected.userId, 'u-1');
  assert.equal(result.blocked[0].outcome, 'blocked');
});

test('recipient preflight: nuova forma e users legacy insieme sono bloccanti', () => {
  const result = preflightRecipients({
    inventory,
    spec: {
      client: 'Client',
      run: 'A',
      workflows: [{ name: 'Mixed', steps: [{
        type: 'assign_contact',
        recipient_email: 'marta@example.test',
        users: ['Marta Rossi'],
      }] }],
    },
  });
  assert.equal(result.entries.length, 1);
  assert.equal(result.entries[0].outcome, 'blocked');
  assert.equal(result.entries[0].code, 'recipient_shape');
  assert.match(result.entries[0].reason, /users/);
});
