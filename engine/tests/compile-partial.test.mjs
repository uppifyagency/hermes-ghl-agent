import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.GHL_LOCATION_ID = 'FIXTURELOCATION0001';
const ROOT = join(process.cwd(), 'tests');
const inventory = JSON.parse(readFileSync(join(ROOT, 'fixtures/inventory.json'), 'utf8'));
const { compile } = await import('../src/compile/compile.mjs');
const { RECIPIENT_RESOLVER_VERSION } = await import('../src/compile/recipient-resolver.mjs');
const { createRecipientResolutionArtifact, inventoryFingerprint } = await import('../src/run/recipient-resolution.mjs');

const common = {
  client: 'Fixture',
  run: 'A',
  recipient_policy: { allowUniqueFuzzy: false },
};

function compileSpec(workflows) {
  return compile({ ...common, workflows }, inventory, {
    fromName: 'Fixture',
    fromEmail: 'fixture@example.invalid',
  });
}

test('partial compile: workflow valido continua e quello bloccato non emette step', () => {
  const c = compileSpec([
    {
      name: 'Valido',
      steps: [
        { type: 'task-notification', name: 'Task', title: 'Chiama', body: 'Contatta {{contact.name}}', recipient: { userId: 'FkVv6tSVW7JnZZDxUzpH', email: 'automation.agency@example.invalid' } },
        { type: 'add_notes', name: 'Nota', body: 'nota' },
      ],
    },
    {
      name: 'Bloccato',
      steps: [
        { type: 'add_notes', name: 'Prima', body: 'prima' },
        { type: 'task-notification', name: 'Task ambiguo', title: 'Chiama', body: 'Contatta', recipient: 'Persona inesistente' },
        { type: 'add_notes', name: 'Dopo', body: 'dopo' },
      ],
    },
  ]);

  assert.equal(c.globalErrors.length, 0);
  assert.equal(c.plan.length, 1);
  assert.equal(c.plan[0].name, 'Valido');
  assert.deepEqual(c.plan[0].steps.map((step) => step.type), ['task-notification', 'add_notes']);
  assert.equal(c.workflowResults.length, 2);
  assert.equal(c.workflowResults[0].outcome, 'accepted');
  assert.equal(c.workflowResults[0].applicable, true);
  assert.equal(c.workflowResults[1].outcome, 'blocked');
  assert.equal(c.workflowResults[1].applicable, false);
  assert.equal(c.workflowResults[1].recipientResolutions[0].selected, null);
  assert.match(c.workflowResults[1].errors.join('\n'), /Persona inesistente/);
});

test('compile: errori globali dello spec bloccano l intero piano', () => {
  const invalid = compile({
    workflows: [{ name: 'Non applicabile', steps: [{ type: 'add_notes', name: 'N', body: 'B' }] }],
  }, inventory, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid' });
  assert.equal(invalid.plan.length, 0);
  assert.equal(invalid.workflowResults[0].applicable, false);
  assert.ok(invalid.globalErrors.length > 0);
});

test('compile: duplicati e forme workflow malformate non producono piano', () => {
  const duplicate = compile({
    client: 'Fixture',
    run: 'A',
    workflows: [
      { name: 'D', steps: [{ type: 'add_notes', body: 'B' }] },
      { name: 'd', steps: [{ type: 'add_notes', body: 'B' }] },
    ],
  }, inventory, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid' });
  assert.equal(duplicate.plan.length, 0);
  assert.ok(duplicate.globalErrors.some((error) => /duplicato/.test(error)));

  for (const malformed of [null, 'bad', 42]) {
    const result = compile({ client: 'Fixture', run: 'A', workflows: [malformed] }, inventory, {
      fromName: 'Fixture', fromEmail: 'fixture@example.invalid',
    });
    assert.equal(result.plan.length, 0);
    assert.equal(result.workflowResults[0].applicable, false);
  }
  assert.doesNotThrow(() => compile(null, inventory));
  assert.equal(compile(null, inventory).plan.length, 0);
});

test('partial compile: ruolo unico è warning applicabile, ruolo multiplo è approval', () => {
  const c = compileSpec([
    {
      name: 'Warning',
      steps: [{ type: 'internal_notification', name: 'Amministrazione', subject: 'S', body: 'B', recipient_role: 'admin' }],
    },
    {
      name: 'Approval',
      steps: [{ type: 'internal_notification', name: 'Commerciale', subject: 'S', body: 'B', recipient_role: 'admin' }],
    },
  ]);
  // Il fixture ha due admin, quindi entrambi sono ambigui: nessun ID viene scelto.
  assert.equal(c.plan.length, 0);
  assert.equal(c.workflowResults[0].outcome, 'needs_approval');
  assert.equal(c.workflowResults[1].outcome, 'needs_approval');
});

test('partial compile: recipient nuovo non modifica i campi legacy del payload', () => {
  const c = compileSpec([{
    name: 'Owner',
    steps: [{
      type: 'assign_user',
      name: 'Proprietario',
      recipient: { userId: 'FkVv6tSVW7JnZZDxUzpH', name: 'Automation Acme Agency' },
    }],
  }]);
  assert.equal(c.errors.length, 0);
  assert.equal(c.plan[0].steps[0].attributes.user, 'FkVv6tSVW7JnZZDxUzpH');
  assert.equal(c.recipientResolutions[0].selected.userId, 'FkVv6tSVW7JnZZDxUzpH');
});

test('assign_contact: email o ruolo nuovo non emettono una lista utenti vuota', () => {
  const byEmail = compileSpec([{
    name: 'Email rotation',
    steps: [{ type: 'assign_contact', name: 'Assegna', recipient_email: 'automation.agency@example.invalid' }],
  }]);
  assert.equal(byEmail.errors.length, 0);
  assert.deepEqual(byEmail.plan[0].steps[0].attributes.user_list, ['FkVv6tSVW7JnZZDxUzpH']);

  const byRole = compileSpec([{
    name: 'Role rotation',
    steps: [{ type: 'assign_contact', name: 'Assegna', recipient_role: 'admin' }],
  }]);
  assert.equal(byRole.plan.length, 0);
  assert.equal(byRole.workflowResults[0].outcome, 'needs_approval');
});

test('compile: recipient array e forme legacy conflittuali sono bloccanti', () => {
  const arrayRecipient = compileSpec([{
    name: 'Array recipient',
    steps: [{ type: 'task-notification', name: 'Task', title: 'T', body: 'B', recipient: ['Automation Acme Agency'] }],
  }]);
  assert.equal(arrayRecipient.plan.length, 0);
  assert.match(arrayRecipient.workflowResults[0].errors.join('\n'), /array/);

  const mixedContact = compileSpec([{
    name: 'Mixed contact',
    steps: [{ type: 'assign_contact', name: 'Assegna', recipient_email: 'automation.agency@example.invalid', users: ['Automation Acme Agency'] }],
  }]);
  assert.equal(mixedContact.plan.length, 0);
  assert.match(mixedContact.workflowResults[0].errors.join('\n'), /users/);
});

test('resolution reuse: email o ruolo cambiati rendono la decisione stale', () => {
  const spec = {
    ...common,
    workflows: [{ name: 'Stable', steps: [{
      type: 'task-notification', title: 'T', body: 'B', recipient: 'Automation Acme Agency',
    }] }],
  };
  const first = compile(spec, inventory, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid' });
  const changedInventory = {
    ...inventory,
    users: [{ ...inventory.users[0], email: 'changed@example.invalid', role: 'owner' }, inventory.users[1]],
  };
  const second = compile(spec, changedInventory, {
    fromName: 'Fixture',
    fromEmail: 'fixture@example.invalid',
    resolutionArtifact: createRecipientResolutionArtifact({
      client: 'Fixture',
      locationId: 'FIXTURELOCATION0001',
      companyId: 'FkmT3QvX4WxbXHDN9vtR',
      run: 'A',
      manifestId: 'manifest-fixture-A',
      specSha256: 'a'.repeat(64),
      inventorySha256: inventoryFingerprint(changedInventory),
      resolverVersion: RECIPIENT_RESOLVER_VERSION,
      entries: first.recipientResolutions,
    }),
    client: 'Fixture',
    manifestId: 'manifest-fixture-A',
  });
  assert.equal(second.plan.length, 0);
  assert.equal(second.workflowResults[0].outcome, 'needs_approval');
  assert.match(second.workflowResults[0].errors.join('\n'), /resolution_stale/);
});
