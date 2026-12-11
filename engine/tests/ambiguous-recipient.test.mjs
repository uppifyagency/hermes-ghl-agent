// D4: un nome che corrisponde a piu' utenti reali segue la via provvisoria della
// persona mancante. La run non sceglie fra i candidati: li nomina e passa al servizio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

process.env.GHL_LOCATION_ID = 'FIXTURELOCATION0001';
const ROOT = join(process.cwd(), 'tests');
const base = JSON.parse(readFileSync(join(ROOT, 'fixtures/inventory.json'), 'utf8'));
const { compile } = await import('../src/compile/compile.mjs');
const { buchiDelPiano } = await import('../src/compile/buchi.mjs');
const { preflightRecipients } = await import('../src/run/recipient-preflight.mjs');

const SERVICE = 'FkVv6tSVW7JnZZDxUzpH';
const MARIO_UNO = 'MarioRossiUno000001';
const MARIO_DUE = 'MarioRossiDue000002';
const mario = (id, email) => ({
  id, name: 'Mario Rossi', email, role: 'user',
  companyId: base.location.companyId, locationIds: [base.location.id],
});
const inventory = {
  ...base,
  users: [...base.users, mario(MARIO_UNO, 'mario.uno@example.invalid'), mario(MARIO_DUE, 'mario.due@example.invalid')],
};
const policy = { allowUniqueFuzzy: false, serviceAssigneeUserId: SERVICE };
const senzaServizio = { allowUniqueFuzzy: false };
const CANDIDATI = 'Mario Rossi \\(mario.uno@example.invalid\\), Mario Rossi \\(mario.due@example.invalid\\)';

const workflows = (recipient) => [{
  name: 'Lead caldo',
  steps: [
    { type: 'task-notification', name: 'Chiama', title: 'Chiama il lead', body: 'B', recipient },
    { type: 'internal_notification', name: 'Avviso', subject: 'Nuovo lead', body: 'B', recipient },
    { type: 'assign_opportunity', name: 'Owner', recipient },
    { type: 'add_notes', name: 'Nota', body: 'nota' },
  ],
}];
const spec = (recipient, recipientPolicy, extra = {}) => ({
  client: 'Fixture', run: 'A', recipient_policy: recipientPolicy, workflows: workflows(recipient), ...extra,
});
const compila = (s, recipientPolicy) => compile(s, inventory, {
  fromName: 'Fixture', fromEmail: 'fixture@example.invalid', recipientPolicy,
});

test('nome ambiguo con GHL_USER_ID: task e notifica al servizio, marca coi candidati, assign tolto', () => {
  const c = compila(spec('Mario Rossi', policy), policy);
  assert.equal(c.globalErrors.length, 0);
  assert.equal(c.plan.length, 1, 'il workflow resta');
  const res = c.workflowResults[0];
  assert.equal(res.applicable, true);
  assert.equal(res.provisionalRecipients, 2);
  assert.equal(res.droppedSteps, 1);
  const json = JSON.stringify(c.plan[0].steps);
  assert.ok(json.includes(`"${SERVICE}"`), 'assegnato al servizio');
  assert.doesNotMatch(json, new RegExp(`${MARIO_UNO}|${MARIO_DUE}`), 'nessun candidato scelto');
  assert.match(json, new RegExp(`\\[\\[DA CONFERMARE: destinatario \\\\"Mario Rossi\\\\" ambiguo \\(candidati: ${CANDIDATI}\\), provvisorio a Automation Acme Agency\\]\\]`));
  const buchi = buchiDelPiano(c.plan);
  assert.equal(buchi.length, 2, 'una marca per il task e una per la notifica');
  assert.ok(buchi.every((b) => /ambiguo \(candidati: /.test(b.cosa)));
  const provvisori = c.recipientResolutions.filter((e) => e.code === 'service_assignee_fallback');
  assert.equal(provvisori.length, 2);
  assert.ok(provvisori.every((e) => e.requestedCode === 'multiple_candidates' && e.candidates.length === 2));
  assert.match(c.manual.join('\n'), new RegExp(`Mario Rossi.*non identifica un solo utente.*${CANDIDATI}`));
  assert.match(c.manual.join('\n'), /TOLTO.*Mario Rossi.*non identifica un solo utente/);
});

test('preflight e compilatore dicono la stessa cosa sul nome ambiguo', () => {
  const s = spec('Mario Rossi', policy);
  const pre = preflightRecipients({ spec: s, inventory, policy });
  assert.equal(pre.hasBlockers, false);
  assert.equal(pre.summary.provisional, 2);
  assert.equal(pre.summary.dropped, 1);
  assert.ok(pre.provisional.every((e) => e.requestedCode === 'multiple_candidates' && e.selected.userId === SERVICE));
  assert.match(pre.provisional[0].reason, /non identifica un solo utente/);
  const forma = (entries) => entries
    .map((e) => `${e.path} ${e.code} ${e.requestedCode ?? ''} ${e.stepDropped === true}`)
    .sort();
  assert.deepEqual(forma(pre.entries), forma(compila(s, policy).recipientResolutions));
});

test('nome parziale con candidati: stessa via provvisoria, nessuno scelto', () => {
  const c = compila(spec('Mario', policy), policy);
  assert.equal(c.plan.length, 1);
  assert.ok(c.recipientResolutions
    .filter((e) => e.code === 'service_assignee_fallback')
    .every((e) => e.requestedCode === 'fuzzy_match_requires_approval'));
  assert.match(JSON.stringify(c.plan[0].steps), /destinatario \\"Mario\\" ambiguo \(candidati: Mario Rossi/);
  assert.equal(preflightRecipients({ spec: spec('Mario', policy), inventory, policy }).hasBlockers, false);
});

test('senza GHL_USER_ID il nome ambiguo resta un blocco', () => {
  const c = compila(spec('Mario Rossi', senzaServizio), senzaServizio);
  assert.equal(c.plan.length, 0);
  assert.equal(c.workflowResults[0].outcome, 'needs_approval');
  const pre = preflightRecipients({ spec: spec('Mario Rossi', senzaServizio), inventory, policy: senzaServizio });
  assert.equal(pre.hasBlockers, true);
  assert.ok(pre.blocked.every((e) => e.code === 'multiple_candidates'));
});

test('un ambiguo risolto da setup.user_map resta risolto, senza marca', () => {
  const s = spec('Mario Rossi', policy, { setup: { user_map: { 'Mario Rossi': MARIO_DUE } } });
  const c = compila(s, policy);
  assert.equal(c.plan.length, 1);
  assert.equal(c.workflowResults[0].outcome, 'accepted');
  assert.equal(c.workflowResults[0].droppedSteps ?? 0, 0);
  assert.ok(JSON.stringify(c.plan[0].steps).includes(`"${MARIO_DUE}"`));
  assert.equal(buchiDelPiano(c.plan).length, 0);
  assert.equal(preflightRecipients({ spec: s, inventory, policy }).summary.provisional, 0);
});
