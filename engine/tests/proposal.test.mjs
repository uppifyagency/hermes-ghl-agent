import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecipientIntent, resolveRecipient } from '../src/compile/recipient-resolver.mjs';
import {
  buildRecipientProposal,
  extractRecipientIntents,
  proposalEntriesByPath,
  proposalFingerprint,
  validateRecipientProposal,
} from '../src/proposal/proposal.mjs';

const inventory = {
  location: { id: 'loc-1', companyId: 'co-1' },
  _meta: { usersLocationScoped: true, locationId: 'loc-1' },
  users: [
    { id: 'u-1', name: 'Marta Rossi', email: 'marta@example.test', role: 'commerciale', locationIds: ['loc-1'] },
  ],
};

const spec = {
  client: 'Client',
  run: 'A',
  workflows: [{
    name: 'W',
    steps: [
      { type: 'task-notification', title: 'T', recipient: 'Marta', recipient_role: 'commerciale' },
      { type: 'if_else', branches: [
        { name: 'yes', hasTag: 'x', steps: [{ type: 'internal_notification', recipient_email: 'marta@example.test', subject: 'S', body: 'B' }] },
        { name: 'no', notHasTag: 'x', steps: [{ type: 'add_notes', body: 'N' }] },
      ] },
    ],
  }],
};

test('proposal: estrae intenti nuovi e legacy anche dentro i rami', () => {
  const intents = extractRecipientIntents(spec);
  assert.equal(intents.length, 2);
  assert.equal(intents[0].path, '/workflows/0/steps/0');
  assert.equal(intents[0].intent.name, 'Marta');
  assert.equal(intents[1].path, '/workflows/0/steps/1/branches/0/steps/0');
  assert.equal(intents[1].intent.email, 'marta@example.test');
});

test('proposal: catalogo candidati read-only e fingerprint stabile', () => {
  const proposal = buildRecipientProposal({
    spec,
    inventory,
    client: 'Client',
    locationId: 'loc-1',
    run: 'A',
    specSha256: 'a'.repeat(64),
  });
  assert.equal(proposal.artifactType, 'ghl-recipient-proposal');
  assert.equal(proposal.entries.length, 2);
  assert.equal(proposal.entries[0].candidates[0].userId, 'u-1');
  assert.equal(proposal.entries[0].selectedUserId, null);
  assert.equal(proposal.entries[0].status, 'unreviewed');
  assert.equal(proposalFingerprint(proposal), proposalFingerprint(JSON.parse(JSON.stringify(proposal))));
  assert.equal(proposalEntriesByPath(proposal)['/workflows/0/steps/0'].approved, false);
});

test('proposal: selezione AI non approvata viene rifiutata come artifact applicabile', () => {
  const proposal = buildRecipientProposal({
    spec,
    inventory,
    client: 'Client',
    locationId: 'loc-1',
    run: 'A',
    specSha256: 'a'.repeat(64),
    suggestions: {
      '/workflows/0/steps/0': { selectedUserId: 'u-1', confidence: 0.99 },
    },
  });
  const errors = validateRecipientProposal(proposal, {
    client: 'Client', locationId: 'loc-1', run: 'A', specSha256: 'a'.repeat(64),
  });
  assert.ok(errors.some((error) => /non approvata/.test(error)));
  const entry = proposalEntriesByPath(proposal)['/workflows/0/steps/0'];
  const resolved = resolveRecipient(normalizeRecipientIntent('Marta'), inventory, {
    locationId: 'loc-1',
    proposal: entry,
  });
  assert.equal(resolved.outcome, 'needs_approval');
  assert.equal(resolved.code, 'proposal_not_approved');
});

test('proposal: selezione approvata resta una proposta verificabile, non un write', () => {
  const proposal = buildRecipientProposal({
    spec,
    inventory,
    client: 'Client',
    locationId: 'loc-1',
    run: 'A',
    specSha256: 'a'.repeat(64),
    suggestions: {
      '/workflows/0/steps/0': {
        selectedUserId: 'u-1',
        approval: { approved: true, by: 'owner', at: '2026-09-13T10:00:00Z', method: 'human' },
      },
    },
  });
  assert.deepEqual(validateRecipientProposal(proposal, {
    client: 'Client', locationId: 'loc-1', run: 'A', specSha256: 'a'.repeat(64),
  }), []);
  assert.equal(proposal.entries[0].approval.approved, true);
});
