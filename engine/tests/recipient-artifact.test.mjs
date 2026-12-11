import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createRecipientResolutionArtifact,
  hashJson,
  inventoryFingerprint,
  resolutionFingerprint,
  reusableResolution,
  validateRecipientResolutionArtifact,
} from '../src/run/recipient-resolution.mjs';

const inventory = {
  location: { id: 'loc-1', companyId: 'co-1' },
  _meta: { usersLocationScoped: true, locationId: 'loc-1' },
  users: [{ id: 'u-1', name: 'Marta Rossi', email: 'marta@example.test', role: 'commerciale', locationIds: ['loc-1'] }],
};

const current = {
  outcome: 'accepted',
  selected: {
    userId: 'u-1',
    email: 'marta@example.test',
    role: 'commerciale',
    membership: { confirmed: true },
  },
};

test('resolution artifact: schema, provenance e fingerprint sono presenti', () => {
  const artifact = createRecipientResolutionArtifact({
    client: 'client',
    locationId: 'loc-1',
    run: 'A',
    manifestId: 'manifest-1',
    specSha256: 'a'.repeat(64),
    inventorySha256: inventoryFingerprint(inventory),
    resolverVersion: '2.0.0',
    entries: [{
      path: '/workflows/0/steps/0',
      outcome: 'accepted',
      intent: { name: 'Marta Rossi' },
      selected: current.selected,
      evidence: ['user_id_exists', 'location_membership'],
    }],
  });
  assert.equal(artifact.artifactType, 'ghl-recipient-resolution');
  assert.equal(artifact.entries.length, 1);
  assert.deepEqual(validateRecipientResolutionArtifact(artifact, {
    client: 'client',
    locationId: 'loc-1',
    run: 'A',
    manifestId: 'manifest-1',
    specSha256: 'a'.repeat(64),
    resolverVersion: '2.0.0',
  }), []);
  assert.equal(resolutionFingerprint(artifact), resolutionFingerprint(JSON.parse(JSON.stringify(artifact))));
  assert.equal(hashJson({ a: 1, b: 2 }), hashJson({ b: 2, a: 1 }));
});

test('resolution artifact: rerun riusa solo la stessa identità verificata', () => {
  const previous = {
    outcome: 'accepted',
    userId: 'u-1',
    email: 'marta@example.test',
    role: 'commerciale',
  };
  assert.equal(reusableResolution(previous, current), true);
  assert.equal(reusableResolution(previous, { ...current, selected: { ...current.selected, email: 'other@example.test' } }), false);
  assert.equal(reusableResolution(previous, { ...current, selected: { ...current.selected, userId: 'u-2' } }), false);
  assert.equal(reusableResolution({ ...previous, outcome: 'needs_approval' }, current), false);
});

test('resolution artifact: inventory hash diverso è diagnosticato', () => {
  const artifact = createRecipientResolutionArtifact({
    client: 'client', locationId: 'loc-1', run: 'A', specSha256: 'a'.repeat(64),
    inventorySha256: 'old-hash', resolverVersion: '2.0.0', entries: [],
  });
  const errors = validateRecipientResolutionArtifact(artifact, { inventorySha256: 'new-hash' });
  assert.ok(errors.some((error) => /inventorySha256/.test(error)));
});
