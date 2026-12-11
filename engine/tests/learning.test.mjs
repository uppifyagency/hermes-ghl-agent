import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { collectLearning, writeLearningReport } from '../src/run/learning.mjs';
import { initializeManifest, loadManifest, recordPhase } from '../src/run/manifest.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ghl-learning-'));
  const artifactsDir = join(root, 'artifacts', 'acme');
  mkdirSync(artifactsDir, { recursive: true });
  writeFileSync(join(root, 'spec.json'), JSON.stringify({ client: 'Acme', run: 'A', workflows: [{}] }));
  return { root, artifactsDir, specPath: 'spec.json', location: 'fixture-location' };
}

function json(dir, name, value) {
  writeFileSync(join(dir, name), JSON.stringify(value, null, 2));
}

function completeArtifacts(dir) {
  json(dir, 'plan.run-A.json', {
    plan: [{ name: '[A] W', steps: [], triggers: [] }],
    errors: [],
    warnings: [],
    unverified: [],
    manual: [],
    openQuestions: [],
  });
  json(dir, 'applied.run-A.json', [{ name: '[A] W', ok: true, status: null }]);
  json(dir, 'review.run-A.json', {
    totale: 1,
    conformi: 1,
    esiti: [{ name: '[A] W', ok: true }],
  });
  writeFileSync(join(dir, 'delivery.run-A.md'), '# Consegna\n');
  const root = resolve(dir, '..', '..');
  const specPath = join(root, 'spec.json');
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const manifest = initializeManifest({
    root,
    artifactsDir: dir,
    client: 'acme',
    location: 'fixture-location',
    run: 'A',
    specPath,
    spec,
    workflowNames: ['[A] W'],
  });
  const identity = join(dir, 'identity.run-A.json');
  json(dir, 'identity.run-A.json', { status: 'PASS', client: 'acme', manifestId: manifest.manifest.manifestId, locationId: 'fixture-location', companyId: 'company-fixture', actorId: 'actor-fixture' });
  recordPhase({ root, manifestFilePath: manifest.file, phase: 'identity', artifactFile: identity, status: 'passed', extra: { manifestId: manifest.manifest.manifestId, locationId: 'fixture-location', companyId: 'company-fixture', actorId: 'actor-fixture' } });
  const planFile = join(dir, 'plan.run-A.json');
  recordPhase({ root, manifestFilePath: manifest.file, phase: 'plan', artifactFile: planFile, status: 'passed' });
  const appliedFile = join(dir, 'applied.run-A.json');
  recordPhase({ root, manifestFilePath: manifest.file, phase: 'apply', artifactFile: appliedFile, status: 'passed' });
  let current = loadManifest(manifest.file);
  const reviewFile = join(dir, 'review.run-A.json');
  const reviewData = JSON.parse(readFileSync(reviewFile, 'utf8'));
  reviewData.planSha256 = current.phases.plan.evidence.sha256;
  reviewData.appliedSha256 = current.phases.apply.evidence.sha256;
  json(dir, 'review.run-A.json', reviewData);
  recordPhase({ root, manifestFilePath: manifest.file, phase: 'review', artifactFile: reviewFile, status: 'passed' });
  recordPhase({ root, manifestFilePath: manifest.file, phase: 'delivery', artifactFile: join(dir, 'delivery.run-A.md'), status: 'passed' });
}

test('implement completato senza verifica visuale: verified, prove hashate e nessuna lezione candidata', () => {
  const f = fixture();
  completeArtifacts(f.artifactsDir);
  const report = collectLearning({
    ...f,
    client: 'acme',
    command: 'implement',
    exitCode: 0,
    attemptId: 'one',
  });

  assert.equal(report.outcome, 'verified');
  assert.equal(report.phases.plan.status, 'passed');
  assert.equal(report.phases.apply.status, 'passed');
  assert.equal(report.phases.review.status, 'passed');
  assert.equal(report.phases.delivery.status, 'passed');
  assert.deepEqual(report.failures, []);
  assert.equal(report.lessonCandidates.length, 0);
  assert.equal(report.worked.length, 4);
  assert.match(report.input.spec.sha256, /^[0-9a-f]{64}$/);
  assert.match(report.phases.review.evidence.sha256, /^[0-9a-f]{64}$/);
});

test('trigger non materializzato: candidato API, prova e ricorrenza', () => {
  const f = fixture();
  json(f.artifactsDir, 'plan.run-A.json', { plan: [{ name: '[A] W' }], errors: [], warnings: [], unverified: [] });
  json(f.artifactsDir, 'applied.run-A.json', [{ name: '[A] W', ok: false, error: 'trigger non materializzato dopo POST 200' }]);

  const first = writeLearningReport({
    ...f,
    client: 'acme',
    command: 'apply',
    exitCode: 1,
    attemptId: 'one',
  });
  assert.equal(first.report.outcome, 'failed');
  assert.equal(first.report.lessonCandidates[0].fingerprint, 'api.trigger.materialization.missing');
  assert.equal(first.report.lessonCandidates[0].recurrence.attempts, 1);

  const second = writeLearningReport({
    ...f,
    client: 'acme',
    command: 'apply',
    exitCode: 1,
    attemptId: 'two',
  });
  assert.equal(second.report.lessonCandidates[0].recurrence.attempts, 2);
  assert.equal(second.report.lessonCandidates[0].recurrence.recurring, true);
  assert.equal(statSync(second.archiveJson).mode & 0o777, 0o600);
  assert.match(readFileSync(second.latestMd, 'utf8'), /api\.trigger\.materialization\.missing/);
});

test('un rifiuto di validate-workflows dopo un piano pulito diventa una regola mancante del compilatore', () => {
  const f = fixture();
  json(f.artifactsDir, 'plan.run-A.json', { plan: [{ name: '[A] W' }], errors: [], warnings: [], unverified: [] });
  json(f.artifactsDir, 'applied.run-A.json', [{ name: '[A] W', ok: false,
    error: 'validate-workflows non superato per wf-1: Remove Go To and Goal steps from the Router branch' }]);
  const { report, latestMd } = writeLearningReport({ ...f, client: 'acme', command: 'apply', exitCode: 1, attemptId: 'validate' });
  const [lesson] = report.lessonCandidates;
  assert.equal(lesson.fingerprint, 'compile.offline.rule.missing');
  assert.equal(lesson.category, 'compiler');
  assert.match(readFileSync(latestMd, 'utf8'), /regola: Regola mancante/);
});

test('errore di compilazione: candidato locale senza inventare una causa API', () => {
  const f = fixture();
  json(f.artifactsDir, 'plan.run-A.json', {
    plan: [],
    errors: [
      'sms senza "body": campo obbligatorio mancante',
      'SMS vuoto: nessuno step compilabile',
    ],
    warnings: [],
    unverified: [],
  });
  const report = collectLearning({
    ...f,
    client: 'acme',
    command: 'plan',
    exitCode: 1,
    attemptId: 'compile-error',
  });

  assert.equal(report.outcome, 'failed');
  assert.equal(report.failures[0].phase, 'plan');
  assert.equal(report.lessonCandidates[0].category, 'compiler');
  assert.match(report.lessonCandidates[0].regressionTest, /test/i);
});

test('review non conforme diventa un candidato di review, anche con un vecchio referto visuale sul disco', () => {
  const f = fixture();
  json(f.artifactsDir, 'plan.run-A.json', { plan: [{ name: '[A] W' }], errors: [], warnings: [], unverified: [] });
  json(f.artifactsDir, 'applied.run-A.json', [{ name: '[A] W', ok: true }]);
  json(f.artifactsDir, 'review.run-A.json', {
    totale: 1,
    conformi: 0,
    esiti: [{ name: '[A] W', ok: false, differenze: [{ perche: 'valore diverso' }] }],
  });
  json(f.artifactsDir, 'verify.run-A.json', {
    esito: 'failed',
    totali: { workflow: 1, passati: 0 },
    esiti: [{ name: '[A] W', ok: false, motivo: 'canvas vuoto' }],
  });

  const report = collectLearning({
    ...f,
    client: 'acme',
    command: 'implement',
    exitCode: 1,
    attemptId: 'review-ui',
  });
  const fingerprints = report.lessonCandidates.map((x) => x.fingerprint);
  assert.ok(fingerprints.includes('review.plan.server.mismatch'));
  assert.ok(!fingerprints.includes('verification.visual.report.failed'));
  assert.equal(report.failures.some((x) => x.phase === 'verify'), false);
});

test('i messaggi delle prove non propagano bearer token o email nel referto', () => {
  const f = fixture();
  json(f.artifactsDir, 'plan.run-A.json', { plan: [], errors: [], warnings: [], unverified: [] });
  json(f.artifactsDir, 'applied.run-A.json', [{
    name: '[A] W',
    ok: false,
    error: 'Authorization: Bearer super-secret-token user@example.com',
  }]);
  const report = collectLearning({
    ...f,
    client: 'acme',
    command: 'apply',
    exitCode: 1,
    attemptId: 'redaction',
  });
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /super-secret-token/);
  assert.doesNotMatch(text, /user@example\.com/);
  assert.match(text, /REDACTED|\[EMAIL\]/);
});

test('una review con workflow conformi ma non validati e parziale, non verificata', () => {
  const f = fixture();
  json(f.artifactsDir, 'plan.run-A.json', { plan: [{ name: '[A] W' }], errors: [], warnings: [], unverified: [] });
  json(f.artifactsDir, 'applied.run-A.json', [{ name: '[A] W', ok: true }]);
  json(f.artifactsDir, 'review.run-A.json', {
    totale: 1,
    conformi: 0,
    nonValidati: 1,
    esiti: [{ name: '[A] W', ok: null, validate: { ok: null, motivo: 'errore di sistema' } }],
  });
  const report = collectLearning({ ...f, client: 'acme', command: 'review', exitCode: 3, attemptId: 'non-validata' });
  assert.equal(report.phases.review.status, 'partial');
  assert.equal(report.outcome, 'partial');
});

for (const error of [
  'validate-workflows non superato per wf-1: ASSET_INTEGRATION_NOT_CONNECTED',
  'validate-workflows non superato per wf-1: Referenced asset(s) missing',
  'rinomina wf-1: validate-workflows non superato dopo la rinomina: valid=true non restituito',
]) test(`configurazione della location e rinomina non sono una regola mancante: ${error.slice(0, 50)}`, () => {
  const f = fixture();
  json(f.artifactsDir, 'plan.run-A.json', { plan: [{ name: '[A] W' }], errors: [], warnings: [], unverified: [] });
  json(f.artifactsDir, 'applied.run-A.json', [{ name: '[A] W', ok: false, error }]);
  const { report } = writeLearningReport({ ...f, client: 'acme', command: 'apply', exitCode: 1, attemptId: 'config' });
  assert.ok(!report.lessonCandidates.some(lesson => lesson.fingerprint === 'compile.offline.rule.missing'));
  assert.equal(report.lessonCandidates[0].fingerprint, 'review.plan.server.mismatch');
});
