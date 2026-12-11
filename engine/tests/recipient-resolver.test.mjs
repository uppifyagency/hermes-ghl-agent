import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RECIPIENT_OUTCOMES,
  normalizeRecipientIntent,
  recipientAssertionsForStep,
  resolveRecipient,
  recipientOutcomeIsApplicable,
} from '../src/compile/recipient-resolver.mjs';

const LOCATION = 'loc-1';
const COMPANY = 'company-1';
const inventory = {
  location: { id: LOCATION, companyId: COMPANY },
  _meta: {
    usersLocationScoped: true,
    locationId: LOCATION,
    source: `/users/?locationId=${LOCATION}`,
  },
  users: [
    {
      id: 'u-claudia',
      name: 'Marta Rossi',
      email: 'Marta@Example.test',
      role: 'responsabile_commerciale',
      companyId: COMPANY,
      locationIds: [LOCATION],
      active: true,
    },
    {
      id: 'u-valentina',
      name: 'Giulia Verdi',
      email: 'valentina@example.test',
      role: 'amministrazione',
      companyId: COMPANY,
      locationIds: [LOCATION],
      active: true,
    },
    {
      id: 'u-valentina-2',
      name: 'Giulia Valli',
      email: 'valli@example.test',
      role: 'responsabile_commerciale',
      companyId: COMPANY,
      locationIds: [LOCATION],
      active: true,
    },
  ],
};

const intent = (value, extra = {}) => normalizeRecipientIntent(value, {
  ...extra,
  path: '/workflows/0/steps/0',
});

test('recipient resolver: ID esatto + email + ruolo + membership produce accepted', () => {
  const result = resolveRecipient(intent({
    userId: 'u-claudia',
    name: 'Marta Rossi',
    email: 'marta@example.test',
    role: 'responsabile_commerciale',
  }), inventory, { locationId: LOCATION });

  assert.equal(result.outcome, RECIPIENT_OUTCOMES.ACCEPTED);
  assert.equal(result.selected.userId, 'u-claudia');
  assert.ok(result.evidence.includes('email_match'));
  assert.ok(result.evidence.includes('role_compatible'));
  assert.equal(recipientOutcomeIsApplicable(result.outcome), true);
});

test('recipient resolver: email è case-insensitive ma il record live decide l ID', () => {
  const result = resolveRecipient(intent(undefined, { email: 'MARTA@EXAMPLE.TEST' }), inventory, {
    locationId: LOCATION,
  });
  assert.equal(result.outcome, RECIPIENT_OUTCOMES.ACCEPTED);
  assert.equal(result.selected.userId, 'u-claudia');
});

test('recipient resolver: ruolo solo con un candidato produce warning', () => {
  const result = resolveRecipient(intent(undefined, { role: 'amministrazione' }), inventory, {
    locationId: LOCATION,
  });
  assert.equal(result.outcome, RECIPIENT_OUTCOMES.WARNING);
  assert.equal(result.code, 'role_only_unique');
  assert.equal(result.selected.userId, 'u-valentina');
});

test('recipient resolver: piu candidati per ruolo richiedono approval', () => {
  const result = resolveRecipient(intent(undefined, { role: 'responsabile_commerciale' }), inventory, {
    locationId: LOCATION,
  });
  assert.equal(result.outcome, RECIPIENT_OUTCOMES.APPROVAL);
  assert.equal(result.code, 'multiple_candidates');
  assert.equal(result.selected, null);
});

test('recipient resolver: approval umana seleziona un candidato tra piu match', () => {
  const result = resolveRecipient(intent(undefined, { role: 'responsabile_commerciale' }), inventory, {
    locationId: LOCATION,
    proposal: {
      selectedUserId: 'u-valentina-2',
      approval: { approved: true, by: 'owner', at: '2026-09-13T10:00:00Z', method: 'human' },
      candidates: [{ userId: 'u-claudia' }, { userId: 'u-valentina-2' }],
    },
  });
  assert.equal(result.outcome, RECIPIENT_OUTCOMES.ACCEPTED);
  assert.equal(result.code, 'approved_proposal');
  assert.equal(result.selected.userId, 'u-valentina-2');
  assert.ok(result.evidence.includes('human_approval'));
  const rootApproval = resolveRecipient(intent(undefined, { role: 'responsabile_commerciale' }), inventory, {
    locationId: LOCATION,
    proposal: {
      selectedUserId: 'u-valentina-2',
      approved: true,
      by: 'owner',
      at: '2026-09-13T10:00:00Z',
      method: 'human',
      candidates: [{ userId: 'u-claudia' }, { userId: 'u-valentina-2' }],
    },
  });
  assert.equal(rootApproval.outcome, RECIPIENT_OUTCOMES.APPROVAL);
  const nonIso = resolveRecipient(intent(undefined, { role: 'responsabile_commerciale' }), inventory, {
    locationId: LOCATION,
    proposal: {
      selectedUserId: 'u-valentina-2',
      approval: { approved: true, by: 'owner', at: 'September 13, 2026', method: 'human' },
      candidates: [{ userId: 'u-claudia' }, { userId: 'u-valentina-2' }],
    },
  });
  assert.equal(nonIso.outcome, RECIPIENT_OUTCOMES.APPROVAL);
});

test('recipient resolver: nome parziale nuovo non è fuzzy automaticamente', () => {
  const result = resolveRecipient(intent('Giulia'), inventory, { locationId: LOCATION });
  assert.equal(result.outcome, RECIPIENT_OUTCOMES.APPROVAL);
  assert.equal(result.code, 'fuzzy_match_requires_approval');
  assert.equal(result.selected, null);
});

test('recipient resolver: virgin policy consente fuzzy unico solo con warning', () => {
  const one = {
    ...inventory,
    users: inventory.users.filter((user) => user.id !== 'u-valentina-2'),
  };
  const result = resolveRecipient(intent('Giulia'), one, {
    locationId: LOCATION,
    policy: { environment: 'virgin-test', allowUniqueFuzzy: true, allowlistEnvironment: 'virgin-test' },
  });
  assert.equal(result.outcome, RECIPIENT_OUTCOMES.WARNING);
  assert.equal(result.selected.userId, 'u-valentina');
});

test('recipient resolver: conflitto email/ID o proposta AI non scavalca il record live', () => {
  const conflict = resolveRecipient(intent({ userId: 'u-claudia', email: 'valli@example.test' }), inventory, {
    locationId: LOCATION,
  });
  assert.equal(conflict.outcome, RECIPIENT_OUTCOMES.BLOCKED);
  assert.match(conflict.code, /email/);

  const aiConflict = resolveRecipient(intent('Marta Rossi'), inventory, {
    locationId: LOCATION,
    proposal: { selectedUserId: 'u-valentina', approval: { approved: true, by: 'owner', at: '2026-09-13T10:00:00Z', method: 'human' } },
  });
  assert.equal(aiConflict.outcome, RECIPIENT_OUTCOMES.BLOCKED);
  assert.equal(aiConflict.code, 'proposal_conflict');
});

test('recipient resolver: membership assente o altra location è blocked', () => {
  const other = {
    ...inventory,
    users: [{
      ...inventory.users[0],
      locationIds: ['other-location'],
    }],
  };
  const wrong = resolveRecipient(intent('Marta Rossi'), other, { locationId: LOCATION });
  assert.equal(wrong.outcome, RECIPIENT_OUTCOMES.BLOCKED);
  assert.equal(wrong.code, 'membership_wrong_location');

  const unknown = {
    location: { id: LOCATION, companyId: COMPANY },
    users: [{ ...inventory.users[0], locationIds: undefined }],
  };
  const noProof = resolveRecipient(intent('Marta Rossi'), unknown, { locationId: LOCATION });
  assert.equal(noProof.outcome, RECIPIENT_OUTCOMES.BLOCKED);
  assert.equal(noProof.code, 'membership_unknown');
  const explicitFalse = resolveRecipient(intent('Marta Rossi'), {
    ...inventory,
    users: [{ ...inventory.users[0], membership: { confirmed: false }, locationIds: [LOCATION] }],
  }, { locationId: LOCATION });
  assert.equal(explicitFalse.outcome, RECIPIENT_OUTCOMES.BLOCKED);
  assert.equal(explicitFalse.code, 'membership_unknown');
});

test('recipient resolver: user_map esatto prevale e fuzzy legacy è warning', () => {
  const mapped = resolveRecipient(intent('Marta', { }), inventory, {
    locationId: LOCATION,
    userMap: { Marta: 'u-claudia' },
  });
  assert.equal(mapped.outcome, RECIPIENT_OUTCOMES.ACCEPTED);
  assert.equal(mapped.selected.userId, 'u-claudia');
  assert.ok(mapped.evidence.includes('explicit_user_map'));

  const legacy = resolveRecipient(normalizeRecipientIntent('Giulia', { legacy: true }), {
    ...inventory,
    users: inventory.users.filter((user) => user.id !== 'u-valentina-2'),
  }, {
    locationId: LOCATION,
    policy: { environment: 'virgin-test', allowlistEnvironment: 'virgin-test' },
  });
  assert.equal(legacy.outcome, RECIPIENT_OUTCOMES.WARNING);
  assert.equal(legacy.code, 'unique_fuzzy_match');

  const badMap = resolveRecipient(normalizeRecipientIntent('Marta', { legacy: true }), inventory, {
    locationId: LOCATION,
    userMap: { Marta: 'Marta senza record' },
  });
  assert.equal(badMap.outcome, RECIPIENT_OUTCOMES.BLOCKED);
});

test('recipient resolver: user mancante non sceglie users[0]', () => {
  const result = resolveRecipient(normalizeRecipientIntent(undefined, { path: '/x' }), inventory, {
    locationId: LOCATION,
  });
  assert.equal(result.outcome, RECIPIENT_OUTCOMES.BLOCKED);
  assert.equal(result.code, 'recipient_missing');
  assert.equal(result.selected, null);
});

test('recipient shape: campi nuovi invalidi sono diagnosticati offline', () => {
  assert.deepEqual(recipientAssertionsForStep({ recipient: ['Marta'] }, 'assignTo', '/x'), [
    'recipient deve essere un nome o un oggetto, non un array',
  ]);
  assert.match(recipientAssertionsForStep({ recipient_role: ' ' }, 'assignTo', '/x').join('\n'), /recipient_role/);
  assert.deepEqual(recipientAssertionsForStep({ recipient: 'Marta' }, 'assignTo', '/x'), []);
  const conflict = normalizeRecipientIntent({ name: 'Giulia', email: 'old@example.test' }, {
    email: 'new@example.test',
  });
  assert.equal(conflict.valid, false);
  assert.match(conflict.conflicts.join(' '), /email conflittuali/);
  assert.match(recipientAssertionsForStep({ type: 'assign_contact', user: 'A', users: ['B'] }, ['user', 'users', 'assignTo']).join('\n'), /conflittuali/);
  assert.match(recipientAssertionsForStep({ type: 'task-notification', assignTo: 'A', user: 'B' }, ['assignTo', 'user', 'users']).join('\n'), /conflittuali/);
  assert.match(recipientAssertionsForStep({ recipient: 'A', recipient_role: 'role-a', recipientRole: 'role-b' }, ['assignTo']).join('\n'), /recipient_role e recipientRole/);
  assert.match(recipientAssertionsForStep({ recipient: 'A', recipient_email: 'a@example.test', recipientEmail: 'b@example.test' }, ['assignTo']).join('\n'), /recipient_email e recipientEmail/);
});
