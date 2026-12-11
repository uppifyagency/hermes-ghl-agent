// Destinatario di servizio e passi tolti: una persona che non e' utente GHL non
// ferma piu' il workflow (retro 14/09/2026 §4, modifica #4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.GHL_LOCATION_ID = 'FIXTURELOCATION0001';
const ROOT = join(process.cwd(), 'tests');
const inventory = JSON.parse(readFileSync(join(ROOT, 'fixtures/inventory.json'), 'utf8'));
const { compile } = await import('../src/compile/compile.mjs');
const { buchiDelPiano } = await import('../src/compile/buchi.mjs');
const { preflightRecipients } = await import('../src/run/recipient-preflight.mjs');
const { createRecipientResolutionArtifact, inventoryFingerprint } = await import('../src/run/recipient-resolution.mjs');
const { RECIPIENT_RESOLVER_VERSION } = await import('../src/compile/recipient-resolver.mjs');

const SERVICE = 'FkVv6tSVW7JnZZDxUzpH'; // Automation Acme Agency nel fixture
const policy = { allowUniqueFuzzy: false, serviceAssigneeUserId: SERVICE };
const common = { client: 'Fixture', run: 'A', recipient_policy: policy };

function compileSpec(workflows, extra = {}) {
  return compile({ ...common, workflows }, inventory, {
    fromName: 'Fixture',
    fromEmail: 'fixture@example.invalid',
    recipientPolicy: policy,
    ...extra,
  });
}

test('task a persona inesistente: assegnato al servizio, marca nel titolo, workflow in piedi', () => {
  const c = compileSpec([{
    name: 'Onboarding',
    steps: [
      { type: 'task-notification', name: 'Task', title: 'Chiama il cliente', body: 'Contatta', recipient: 'Clara Bianchi' },
      { type: 'add_notes', name: 'Nota', body: 'nota' },
    ],
  }]);
  assert.equal(c.globalErrors.length, 0);
  assert.equal(c.plan.length, 1);
  const task = c.plan[0].steps[0];
  assert.ok(JSON.stringify(task).includes(`"${SERVICE}"`), 'il task e\' assegnato all\'utente di servizio');
  assert.match(JSON.stringify(task), /\[\[DA CONFERMARE: destinatario \\"Clara Bianchi\\"/);
  const res = c.workflowResults[0];
  assert.equal(res.applicable, true);
  assert.equal(res.outcome, 'accepted_with_warning');
  assert.equal(res.provisionalRecipients, 1);
  assert.equal(res.recipientResolutions[0].code, 'service_assignee_fallback');
  assert.equal(res.recipientResolutions[0].selected.userId, SERVICE);
  assert.equal(res.recipientResolutions[0].requestedCode, 'user_not_found');
  assert.match(c.manual.join('\n'), /Clara Bianchi.*provvisoria/);
  // La marca e' un buco: --publish resta bloccato.
  assert.equal(buchiDelPiano(c.plan).length, 1);
});

test('senza destinatario di servizio dichiarato il comportamento resta il blocco', () => {
  const c = compile({ ...common, recipient_policy: { allowUniqueFuzzy: false }, workflows: [{
    name: 'Bloccato',
    steps: [{ type: 'task-notification', name: 'Task', title: 'T', body: 'B', recipient: 'Clara Bianchi' }],
  }] }, inventory, { fromName: 'F', fromEmail: 'f@example.invalid' });
  assert.equal(c.plan.length, 0);
  assert.equal(c.workflowResults[0].outcome, 'blocked');
});

test('assegnazione di proprieta a persona inesistente: passo tolto, workflow resta', () => {
  const c = compileSpec([{
    name: 'Nuovo lead',
    steps: [
      { type: 'assign_opportunity', name: 'Owner', user: 'Tecnico incaricato' },
      { type: 'add_notes', name: 'Nota', body: 'nota' },
    ],
  }]);
  assert.equal(c.plan.length, 1);
  assert.deepEqual(c.plan[0].steps.map((s) => s.type), ['add_notes']);
  assert.equal(c.workflowResults[0].applicable, true);
  assert.equal(c.workflowResults[0].droppedSteps, 1);
  assert.equal(c.workflowResults[0].recipientResolutions[0].stepDropped, true);
  assert.match(c.manual.join('\n'), /TOLTO.*Tecnico incaricato/);
  assert.equal(buchiDelPiano(c.plan).length, 0);
});

test('workflow con il solo passo tolto resta fuori, con la causa', () => {
  const c = compileSpec([{
    name: 'Solo owner',
    steps: [{ type: 'assign_opportunity', name: 'Owner', user: 'Nessuno' }],
  }]);
  assert.equal(c.plan.length, 0);
  assert.equal(c.workflowResults[0].applicable, false);
  assert.match(c.workflowResults[0].errors.join('\n'), /resta senza passi/);
});

test('rotazione: chi non esiste esce dalla rotazione, gli altri restano', () => {
  const c = compileSpec([{
    name: 'Rotazione',
    steps: [{ type: 'assign_contact', name: 'Giro', users: ['Piero t', 'Fantasma'] }],
  }]);
  assert.equal(c.plan.length, 1);
  assert.equal(c.plan[0].steps.length, 1);
  assert.doesNotMatch(JSON.stringify(c.plan[0].steps[0]), /Fantasma/);
  assert.match(c.manual.join('\n'), /Fantasma.*tolto dalla rotazione/);
});

test('ri-run: il nome vero arrivato con user_map sostituisce il provvisorio senza chiedere approvazione', () => {
  const primo = compileSpec([{
    name: 'Onboarding',
    steps: [{ type: 'task-notification', name: 'Task', title: 'T', body: 'B', recipient: 'Clara Bianchi' }],
  }]);
  const artifact = createRecipientResolutionArtifact({
    client: 'Fixture', locationId: 'FIXTURELOCATION0001', companyId: inventory.location.companyId, run: 'A',
    manifestId: 'manifest-1', specSha256: 'a'.repeat(64), inventorySha256: inventoryFingerprint(inventory),
    resolverVersion: RECIPIENT_RESOLVER_VERSION, entries: primo.recipientResolutions,
  });
  assert.equal(artifact.entries[0].serviceFallback, true);
  const secondo = compile({
    ...common,
    setup: { user_map: { 'Clara Bianchi': 'Piero t' } },
    workflows: [{ name: 'Onboarding', steps: [{ type: 'task-notification', name: 'Task', title: 'T', body: 'B', recipient: 'Clara Bianchi' }] }],
  }, inventory, { fromName: 'F', fromEmail: 'f@example.invalid', recipientPolicy: policy, resolutionArtifact: artifact, client: 'Fixture', manifestId: 'manifest-1' });
  assert.equal(secondo.plan.length, 1);
  assert.equal(secondo.workflowResults[0].outcome, 'accepted');
  assert.equal(secondo.recipientResolutions[0].selected.userId, 'Fk3xrwWQmHf67aYvEG3m');
  assert.equal(buchiDelPiano(secondo.plan).length, 0);
});

test('preflight: stessa scala del compilatore, nessun blocker per una persona assente', () => {
  const result = preflightRecipients({
    inventory,
    policy,
    spec: {
      ...common,
      workflows: [
        { name: 'Task', steps: [{ type: 'task-notification', title: 'T', body: 'B', recipient: 'Clara Bianchi' }] },
        { name: 'Owner', steps: [{ type: 'assign_opportunity', name: 'O', user: 'Tecnico incaricato' }] },
      ],
    },
  });
  assert.equal(result.hasBlockers, false);
  assert.equal(result.summary.provisional, 1);
  assert.equal(result.summary.dropped, 1);
  assert.equal(result.provisional[0].selected.userId, SERVICE);
  assert.equal(result.dropped[0].stepDropped, true);
});

test('policy condivisa: setup riceve GHL_USER_ID e marca il fallback servizio come provvisorio', async () => {
  const { buildRecipientPolicy } = await import('../src/run/recipient-preflight.mjs');
  assert.equal(typeof buildRecipientPolicy, 'function');
  const spec = { client: 'Fixture', run: 'A', recipient_policy: { allowUniqueFuzzy: false }, workflows: [
    { name: 'Task', steps: [{ type: 'task-notification', title: 'T', body: 'B', recipient: 'Persona assente' }] },
  ] };
  const recipientPolicy = buildRecipientPolicy({ spec, env: { GHL_USER_ID: SERVICE }, allowlistRule: {} });
  const result = preflightRecipients({ spec, inventory, policy: recipientPolicy });
  assert.equal(result.summary.blocked, 0);
  assert.equal(result.summary.provisional, 1);
  assert.equal(result.provisional[0].selected.userId, SERVICE);
});
