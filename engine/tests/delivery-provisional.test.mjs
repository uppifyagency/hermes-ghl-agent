// La delivery spiega i meccanismi ai revisori: destinatari provvisori e passi tolti
// devono comparire con nome del workflow, del passo e della persona chiesta.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initializeManifest, recordPhase, writeArtifactJson } from '../src/run/manifest.mjs';
import { createRecipientResolutionArtifact, inventoryFingerprint, resolutionFingerprint } from '../src/run/recipient-resolution.mjs';
import { RECIPIENT_RESOLVER_VERSION } from '../src/compile/recipient-resolver.mjs';

process.env.GHL_CLIENT = 'provisional-fixture';
process.env.GHL_LOCATION_ID = 'FIXTURELOCATION0001';
process.env.GHL_COMPANY_ID = 'FkmT3QvX4WxbXHDN9vtR';
process.env.GHL_USER_ID = 'FkVv6tSVW7JnZZDxUzpH';
process.env.GHL_EXPECTED_USER_EMAIL = 'automation.agency@example.invalid';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ARTIFACTS = join(ROOT, 'artifacts', 'provisional-fixture');
const inventory = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
const { deliver } = await import('../src/run/deliver.mjs');

after(() => rmSync(ARTIFACTS, { recursive: true, force: true }));

test('delivery: sezione "Come leggere" e tabella delle persone sconosciute', () => {
  process.exitCode = 0;
  rmSync(ARTIFACTS, { recursive: true, force: true });
  mkdirSync(join(ARTIFACTS, 'discovery'), { recursive: true });
  writeFileSync(join(ARTIFACTS, 'discovery', 'inventory.json'), JSON.stringify(inventory));
  const specPath = join(ARTIFACTS, 'spec-A.json');
  const spec = {
    client: 'Fixture Client', source_doc: 'fixture-source.md', run: 'A',
    workflows: [
      { name: 'Onboarding', steps: [{ type: 'task-notification', name: 'Chiama Caterina', title: 'T', body: 'B', recipient: 'Clara Bianchi' }] },
      { name: 'Nuovo lead', steps: [{ type: 'assign_opportunity', name: 'Owner tecnico', user: 'Tecnico incaricato' }, { type: 'add_notes', body: 'n' }] },
    ],
  };
  writeFileSync(specPath, JSON.stringify(spec));
  const m = initializeManifest({
    root: ROOT, artifactsDir: ARTIFACTS, client: 'provisional-fixture', location: process.env.GHL_LOCATION_ID,
    run: 'A', specPath, spec, workflowNames: ['[A] Onboarding', '[A] Nuovo lead'],
  });
  const resolution = createRecipientResolutionArtifact({
    client: 'provisional-fixture', locationId: process.env.GHL_LOCATION_ID, companyId: process.env.GHL_COMPANY_ID, run: 'A',
    manifestId: m.manifest.manifestId, specSha256: m.manifest.specSha256, inventorySha256: inventoryFingerprint(inventory),
    resolverVersion: RECIPIENT_RESOLVER_VERSION,
    entries: [
      { path: '/workflows/0/steps/0', outcome: 'accepted_with_warning', code: 'service_assignee_fallback', reason: 'r', intent: { name: 'Clara Bianchi' },
        selected: { userId: 'FkVv6tSVW7JnZZDxUzpH', name: 'Automation Acme Agency' }, serviceFallback: true, requestedIntent: { name: 'Clara Bianchi' }, requestedCode: 'user_not_found' },
      { path: '/workflows/1/steps/0', outcome: 'blocked', code: 'user_not_found', reason: 'r', intent: { name: 'Tecnico incaricato' }, stepDropped: true, requestedIntent: { name: 'Tecnico incaricato' } },
    ],
  });
  const resolutionFile = join(ARTIFACTS, 'recipient-resolution.run-A.json');
  writeArtifactJson(resolutionFile, resolution);
  recordPhase({ root: ROOT, manifestFilePath: m.file, phase: 'resolution', artifactFile: resolutionFile, status: 'passed' });
  const planFile = join(ARTIFACTS, 'plan.run-A.json');
  writeArtifactJson(planFile, {
    client: 'provisional-fixture', run: 'A', locationId: process.env.GHL_LOCATION_ID,
    manifestId: m.manifest.manifestId, specSha256: m.manifest.specSha256, resolutionSha256: resolutionFingerprint(resolution),
    plan: [
      { name: '[A] Onboarding', steps: [{ type: 'task-notification', name: 'Chiama Caterina', attributes: { title: '[[DA CONFERMARE: destinatario "Clara Bianchi" — provvisorio a Automation Acme Agency]] T' } }], triggers: [] },
      { name: '[A] Nuovo lead', steps: [{ type: 'add_notes' }], triggers: [] },
    ],
    errors: [], warnings: [], unverified: [], openQuestions: [],
    manual: ['"Nuovo lead" — passo "Owner tecnico" TOLTO: "Tecnico incaricato" non e\' un utente GHL di questa location [user_not_found]'],
  });
  recordPhase({ root: ROOT, manifestFilePath: m.file, phase: 'plan', artifactFile: planFile, status: 'passed' });

  const output = deliver({ specPath });
  // Solo piano, nessuna scrittura: deliver segna exit 1 di proposito. Qui conta il testo.
  process.exitCode = 0;
  assert.equal(output, join(ARTIFACTS, 'delivery.run-A.md'));
  const md = readFileSync(output, 'utf8');
  assert.match(md, /## Come leggere questa consegna/);
  assert.match(md, /Destinatari provvisori \(1\)/);
  assert.match(md, /Passi tolti \(1\)/);
  assert.match(md, /## Persone che il CRM non conosce \(2\)/);
  assert.match(md, /\| Onboarding \| Chiama Caterina \| Clara Bianchi \| Automation Acme Agency \(provvisorio\) \| user_not_found \|/);
  assert.match(md, /Nuovo lead · passo «Owner tecnico» → "Tecnico incaricato" \[user_not_found\]/);
  assert.match(md, /## Da riempire prima di pubblicare \(1\)/);
  assert.match(md, /## Da fare a mano \(1\)/);
});

test('delivery: un destinatario ambiguo ha la riga con i candidati e la marca da riempire', async () => {
  const { compile } = await import('../src/compile/compile.mjs');
  process.exitCode = 0;
  rmSync(ARTIFACTS, { recursive: true, force: true });
  mkdirSync(join(ARTIFACTS, 'discovery'), { recursive: true });
  const mario = (id, email) => ({ id, name: 'Mario Rossi', email, role: 'user', companyId: process.env.GHL_COMPANY_ID, locationIds: [process.env.GHL_LOCATION_ID] });
  const inv = { ...inventory, users: [...inventory.users, mario('MarioRossiUno000001', 'mario.uno@example.invalid'), mario('MarioRossiDue000002', 'mario.due@example.invalid')] };
  writeFileSync(join(ARTIFACTS, 'discovery', 'inventory.json'), JSON.stringify(inv));
  const specPath = join(ARTIFACTS, 'spec-A.json');
  const spec = {
    client: 'Fixture Client', source_doc: 'fixture-source.md', run: 'A',
    workflows: [{ name: 'Lead caldo', steps: [
      { type: 'task-notification', name: 'Chiama Mario', title: 'T', body: 'B', recipient: 'Mario Rossi' },
      { type: 'assign_opportunity', name: 'Owner', recipient: 'Mario Rossi' },
      { type: 'add_notes', body: 'n' },
    ] }],
  };
  writeFileSync(specPath, JSON.stringify(spec));
  const c = compile(spec, inv, {
    fromName: 'F', fromEmail: 'f@example.invalid',
    recipientPolicy: { allowUniqueFuzzy: false, serviceAssigneeUserId: process.env.GHL_USER_ID },
  });
  assert.equal(c.plan.length, 1);
  const m = initializeManifest({
    root: ROOT, artifactsDir: ARTIFACTS, client: 'provisional-fixture', location: process.env.GHL_LOCATION_ID,
    run: 'A', specPath, spec, workflowNames: ['[A] Lead caldo'],
  });
  const resolution = createRecipientResolutionArtifact({
    client: 'provisional-fixture', locationId: process.env.GHL_LOCATION_ID, companyId: process.env.GHL_COMPANY_ID, run: 'A',
    manifestId: m.manifest.manifestId, specSha256: m.manifest.specSha256, inventorySha256: inventoryFingerprint(inv),
    resolverVersion: RECIPIENT_RESOLVER_VERSION, entries: c.recipientResolutions,
  });
  const resolutionFile = join(ARTIFACTS, 'recipient-resolution.run-A.json');
  writeArtifactJson(resolutionFile, resolution);
  recordPhase({ root: ROOT, manifestFilePath: m.file, phase: 'resolution', artifactFile: resolutionFile, status: 'passed' });
  const planFile = join(ARTIFACTS, 'plan.run-A.json');
  writeArtifactJson(planFile, {
    client: 'provisional-fixture', run: 'A', locationId: process.env.GHL_LOCATION_ID,
    manifestId: m.manifest.manifestId, specSha256: m.manifest.specSha256, resolutionSha256: resolutionFingerprint(resolution),
    plan: c.plan.map((w) => ({ ...w, name: `[A] ${w.name}` })),
    errors: [], warnings: [], unverified: [], openQuestions: [], manual: c.manual,
  });
  recordPhase({ root: ROOT, manifestFilePath: m.file, phase: 'plan', artifactFile: planFile, status: 'passed' });

  const md = readFileSync(deliver({ specPath }), 'utf8');
  process.exitCode = 0;
  const candidati = 'Mario Rossi \\(mario.uno@example.invalid\\), Mario Rossi \\(mario.due@example.invalid\\)';
  assert.match(md, /## Persone che il CRM non conosce \(2\)/);
  assert.match(md, new RegExp(`\\| Lead caldo \\| Chiama Mario \\| Mario Rossi \\| Automation Acme Agency \\(provvisorio\\) \\| ambiguo, candidati: ${candidati} \\\\\\[multiple_candidates\\\\\\] \\|`));
  assert.match(md, new RegExp(`Lead caldo · passo «Owner» → "Mario Rossi" ambiguo, candidati: ${candidati} \\\\\\[multiple_candidates\\\\\\]`));
  assert.match(md, /## Da riempire prima di pubblicare \(1\)/);
});
