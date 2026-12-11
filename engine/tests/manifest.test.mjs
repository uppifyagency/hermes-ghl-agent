import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyCurrent,
  initializeManifest,
  loadManifest,
  recordPhase,
  validateManifest,
  writeArtifactJson,
} from '../src/run/manifest.mjs';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'run-manifest-'));
  const artifactsDir = join(root, 'artifacts', 'client');
  mkdirSync(artifactsDir, { recursive: true });
  const specPath = join(root, 'spec.json');
  const spec = {
    client: 'Client',
    source_doc: 'source.md',
    source_sha256: null,
    run: 'A',
    workflows: [{ name: 'Workflow uno' }],
  };
  writeFileSync(specPath, JSON.stringify(spec));
  return { root, artifactsDir, specPath, spec };
}

function args(f) {
  return {
    root: f.root,
    artifactsDir: f.artifactsDir,
    client: 'client',
    location: 'LOCATION_FIXTURE_001',
    run: 'A',
    specPath: f.specPath,
    spec: f.spec,
    workflowNames: ['[A] Workflow uno'],
  };
}

test('manifest: init e fase plan hashata sono validi e privati', () => {
  const f = fixture();
  const init = initializeManifest(args(f));
  const file = init.file;
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(init.manifest.expectedWorkflowCount, 1);

  const plan = join(f.artifactsDir, 'plan.run-A.json');
  writeArtifactJson(plan, {
    client: 'client',
    run: 'A',
    locationId: 'LOCATION_FIXTURE_001',
    manifestId: init.manifest.manifestId,
    specSha256: init.manifest.specSha256,
    plan: [{ name: '[A] Workflow uno' }],
    errors: [],
  });
  recordPhase({
    root: f.root,
    manifestFilePath: file,
    phase: 'plan',
    artifactFile: plan,
    status: 'passed',
  });
  const loaded = loadManifest(file);
  assert.deepEqual(validateManifest(loaded, {
    root: f.root,
    requiredPhases: ['plan'],
    client: 'client',
    location: 'LOCATION_FIXTURE_001',
    run: 'A',
    specSha256: init.manifest.specSha256,
    workflowNames: ['[A] Workflow uno'],
  }), []);
});

test('manifest: passed senza evidence presente è invalido', () => {
  const f = fixture();
  const init = initializeManifest(args(f));
  const broken = loadManifest(init.file);
  broken.phases.plan = { status: 'passed', evidence: { present: false } };
  writeFileSync(init.file, JSON.stringify(broken));
  const errors = validateManifest(loadManifest(init.file), { root: f.root, requiredPhases: ['plan'] });
  assert.match(errors.join('\n'), /passata senza evidence/);
});

function consegnata(f) {
  const init = initializeManifest(args(f));
  const record = (phase, file, value) => {
    const path = join(f.artifactsDir, file);
    writeArtifactJson(path, value);
    recordPhase({ root: f.root, manifestFilePath: init.file, phase, artifactFile: path, status: 'passed' });
    return loadManifest(init.file);
  };
  record('plan', 'plan.run-A.json', { manifestId: init.manifest.manifestId, specSha256: init.manifest.specSha256, plan: [] });
  const applied = record('apply', 'applied.run-A.json', [{ id: 'wf', name: '[A] Workflow uno', ok: true }]);
  record('review', 'review.run-A.json', { manifestId: applied.manifestId, specSha256: applied.specSha256,
    planSha256: applied.phases.plan.evidence.sha256, appliedSha256: applied.phases.apply.evidence.sha256 });
  const delivered = record('delivery', 'delivery.run-A.md', { stato: '1/1 conformi' });
  const complete = (m) => validateManifest(m, { root: f.root, requiredPhases: ['plan', 'apply', 'review', 'delivery'] });
  assert.deepEqual(complete(delivered), []);
  return { init, record, delivered, complete };
}

test('manifest: apply porta lo sha del piano da cui e\' stata scritta', () => {
  const f = fixture();
  const { delivered } = consegnata(f);
  assert.equal(delivered.phases.apply.planSha256, delivered.phases.plan.evidence.sha256);
  assert.equal(applyCurrent(delivered), true);
});

test('manifest: un piano cambiato rende apply non valida ma ne tiene la ricevuta', () => {
  const f = fixture();
  const { init, record, delivered, complete } = consegnata(f);
  const after = record('plan', 'plan.run-A.json', { manifestId: init.manifest.manifestId, specSha256: init.manifest.specSha256, plan: ['changed'] });
  assert.equal(applyCurrent(after), false);
  assert.match(complete(after).join('\n'), /fase apply scritta da un piano diverso da quello corrente/);
  // la ricevuta resta com'era: e' la memoria della ri-run
  assert.equal(after.phases.apply.status, 'passed');
  assert.deepEqual(after.phases.apply.evidence, delivered.phases.apply.evidence);
  assert.equal(after.phases.apply.planSha256, delivered.phases.plan.evidence.sha256);
  assert.equal(after.phases.apply.previous, undefined);
  assert.equal(after.phases.review.status, 'not_run');
  assert.equal(after.phases.delivery.status, 'not_run');
});

test('manifest: lo stesso piano registrato di nuovo lascia valide apply, review e consegna', () => {
  const f = fixture();
  const { init, record, delivered, complete } = consegnata(f);
  const after = record('plan', 'plan.run-A.json', { manifestId: init.manifest.manifestId, specSha256: init.manifest.specSha256, plan: [] });
  assert.equal(after.phases.plan.evidence.sha256, delivered.phases.plan.evidence.sha256);
  assert.deepEqual(complete(after), []);
  for (const phase of ['apply', 'review', 'delivery']) assert.deepEqual(after.phases[phase], delivered.phases[phase], phase);
});

test('manifest: un setup nuovo non tocca la ricevuta di apply, la rende solo non corrente', () => {
  const f = fixture();
  const { record, delivered, complete } = consegnata(f);
  const after = record('setup', 'setup.run-A.json', { tags: [] });
  assert.equal(after.phases.plan.status, 'not_run');
  assert.deepEqual(after.phases.apply, delivered.phases.apply);
  assert.equal(applyCurrent(after), false);
  assert.match(complete(after).join('\n'), /fase plan non provata/);
});

/*
 * Una ri-run registra un piano nuovo, riscrive applied.json e si ferma prima di registrare
 * apply. Col vecchio azzeramento la riga era not_run e la run dopo partiva; ora la ricevuta
 * resta, e il suo artifact cambiato non deve fermare per sempre la run successiva.
 */
test('manifest: una ricevuta apply non corrente con artifact cambiato si sana, una corrente blocca', () => {
  const f = fixture();
  const { init, record } = consegnata(f);
  writeArtifactJson(join(f.artifactsDir, 'applied.run-A.json'), [{ id: 'wf', name: '[A] Workflow uno', ok: true, riscritto: true }]);
  assert.throws(() => initializeManifest(args(f)), /manifest esistente incoerente.*artifact fase apply cambiato/);

  record('plan', 'plan.run-A.json', { manifestId: init.manifest.manifestId, specSha256: init.manifest.specSha256, plan: ['nuovo'] });
  const { manifest } = initializeManifest(args(f));
  assert.equal(manifest.phases.apply.status, 'not_run');
  assert.match(manifest.phases.apply.resetBecause.join('\n'), /artifact fase apply cambiato/);
  assert.equal(manifest.phases.plan.status, 'passed');
});

// Fino al 04/10/2026 registrare una fase azzerava apply e ne copiava la ricevuta in
// `previous`. Quei manifest (e gli archivi di recovery) si leggono ancora.
test('manifest: una riga apply di prima del binding vale per il piano registrato', () => {
  const f = fixture();
  const { init, delivered, complete } = consegnata(f);
  const legacy = structuredClone(delivered);
  delete legacy.phases.apply.planSha256;
  writeFileSync(init.file, JSON.stringify(legacy));
  const loaded = loadManifest(init.file);
  assert.equal(loaded.phases.apply.planSha256, delivered.phases.plan.evidence.sha256);
  assert.deepEqual(complete(loaded), []);
});

test('manifest: una ricevuta apply azzerata col vecchio formato torna riga, senza valere per il piano', () => {
  const f = fixture();
  const { init, delivered } = consegnata(f);
  const legacy = structuredClone(delivered);
  const { planSha256: _binding, ...receipt } = legacy.phases.apply;
  legacy.phases.apply = { status: 'not_run', evidence: { present: false }, invalidatedBy: 'plan',
    invalidatedAt: '2026-10-03T21:09:17.292Z', previous: { status: receipt.status, evidence: receipt.evidence, recordedAt: receipt.recordedAt } };
  writeFileSync(init.file, JSON.stringify(legacy));
  const apply = loadManifest(init.file).phases.apply;
  assert.equal(apply.status, 'passed');
  assert.deepEqual(apply.evidence, delivered.phases.apply.evidence);
  assert.equal(apply.planSha256, null);
  assert.equal(apply.previous, undefined);
  assert.equal(applyCurrent(loadManifest(init.file)), false);
});

test('manifest: la riga verify di un manifest vecchio non conta piu\', nemmeno rotta o fallita', () => {
  const f = fixture();
  const init = initializeManifest(args(f));
  const record = (phase, file, value) => {
    const path = join(f.artifactsDir, file);
    writeArtifactJson(path, value);
    recordPhase({ root: f.root, manifestFilePath: init.file, phase, artifactFile: path, status: 'passed' });
  };
  record('plan', 'plan.run-A.json', { plan: [] });
  record('apply', 'applied.run-A.json', [{ id: 'wf', name: '[A] Workflow uno', ok: true }]);
  const current = loadManifest(init.file);
  record('review', 'review.run-A.json', { planSha256: current.phases.plan.evidence.sha256, appliedSha256: current.phases.apply.evidence.sha256 });
  const legacy = loadManifest(init.file);
  legacy.phases.verify = { status: 'failed', recordedAt: '2026-10-03T00:00:00Z',
    evidence: { path: 'artifacts/client/verify.run-A.json', present: true, sha256: 'a'.repeat(64) } };
  writeFileSync(init.file, JSON.stringify(legacy));
  record('delivery', 'delivery.run-A.md', { stato: '1/1 conformi' });
  assert.deepEqual(validateManifest(loadManifest(init.file), { root: f.root, requiredPhases: ['plan', 'apply', 'review', 'delivery'] }), []);
  assert.equal(loadManifest(init.file).phases.verify.status, 'failed', 'la riga storica resta com\'era');
  assert.throws(() => record('verify', 'verify.run-A.json', {}), /fase manifest non valida: verify/);
});

test('manifest: artifact alterato e fase obbligatoria mancante bloccano', () => {
  const f = fixture();
  const init = initializeManifest(args(f));
  const plan = join(f.artifactsDir, 'plan.run-A.json');
  writeArtifactJson(plan, { plan: [] });
  recordPhase({ root: f.root, manifestFilePath: init.file, phase: 'plan', artifactFile: plan, status: 'passed' });
  writeFileSync(plan, JSON.stringify({ plan: ['tampered'] }));
  const loaded = loadManifest(init.file);
  const errors = validateManifest(loaded, {
    root: f.root,
    requiredPhases: ['plan', 'apply'],
    client: 'client',
    location: 'LOCATION_FIXTURE_001',
    run: 'A',
    specSha256: init.manifest.specSha256,
  });
  assert.match(errors.join('\n'), /artifact fase plan cambiato/);
  assert.match(errors.join('\n'), /fase apply non provata/);
});

test('manifest: stesso run con spec modificato non viene riusato', () => {
  const f = fixture();
  initializeManifest(args(f));
  writeFileSync(f.specPath, readFileSync(f.specPath, 'utf8') + '\nmodificato');
  assert.throws(() => initializeManifest(args(f)), /manifest esistente incoerente.*specSha256/);
});

/*
 * Il ramo `sanabili` decide se una manomissione ferma o no una run, ed era coperto da
 * zero test: ne' a76e527 («Un identity lanciato a mano non rifiuta piu' la run») ne' il
 * suo seguito sulle fasi failed ne avevano portato uno. Il 21/09/2026 il manifest di
 * test-location run-A e' stato guarito proprio da qui, e solo allora si e' visto che
 * `resetBecause` teneva un errore su due e `previous` lasciava cadere actorId.
 */
function identityRotta(f) {
  const init = initializeManifest(args(f));
  const idFile = join(f.artifactsDir, 'identity.run-A.json');
  writeArtifactJson(idFile, {
    status: 'PASS', manifestId: init.manifest.manifestId, client: 'client',
    locationId: 'LOCATION_FIXTURE_001', companyId: 'COMPANY_1', actorId: 'ACTOR_1',
  });
  recordPhase({
    root: f.root, manifestFilePath: init.file, phase: 'identity', artifactFile: idFile,
    status: 'passed', extra: { manifestId: init.manifest.manifestId, locationId: 'LOCATION_FIXTURE_001', companyId: 'COMPANY_1', actorId: 'ACTOR_1' },
  });
  // Un preflight lanciato a mano riscrive il file sigillato con manifestId null:
  // e' il guasto reale del 14/09/2026.
  writeArtifactJson(idFile, {
    status: 'PASS', manifestId: null, client: 'client',
    locationId: 'LOCATION_FIXTURE_001', companyId: 'COMPANY_1', actorId: 'ACTOR_1',
  });
  return init;
}

test('manifest: identity riscritta a mano viene sanata, non rifiutata', () => {
  const f = fixture();
  const init = identityRotta(f);
  const prima = loadManifest(init.file);
  const errori = validateManifest(prima, { ...args(f), specSha256: prima.specSha256 });
  assert.ok(errori.length >= 2, `attesi almeno due errori, visti: ${errori.length}`);

  const { manifest } = initializeManifest(args(f));
  assert.equal(manifest.phases.identity.status, 'not_run');
  assert.equal(validateManifest(manifest, { ...args(f), specSha256: manifest.specSha256 }).length, 0);
});

test('manifest: il reset tiene TUTTI i motivi, non solo l\'ultimo', () => {
  const f = fixture();
  identityRotta(f);
  const { manifest } = initializeManifest(args(f));
  const motivi = manifest.phases.identity.resetBecause;
  assert.ok(Array.isArray(motivi), 'resetBecause deve essere una lista');
  // quello che raccontava la manomissione era il primo, e veniva sovrascritto dal secondo
  assert.match(motivi.join('\n'), /artifact fase identity cambiato dopo la registrazione/);
  assert.match(motivi.join('\n'), /non legata a client\/location\/company\/actor/);
});

test('manifest: previous conserva i campi su cui si regge il sigillo', () => {
  const f = fixture();
  identityRotta(f);
  const { manifest } = initializeManifest(args(f));
  const prev = manifest.phases.identity.previous;
  assert.equal(prev.status, 'passed');
  // companyId e actorId sono quelli che evidenceErrors confronta: perderli
  // significa non poter piu' dimostrare chi aveva firmato la fase
  assert.equal(prev.companyId, 'COMPANY_1');
  assert.equal(prev.actorId, 'ACTOR_1');
  assert.ok(prev.evidence.sha256, 'la sha originale resta la prova della manomissione');
  assert.equal(prev.previous, undefined, 'previous non deve annidarsi su se stesso');
});

test('manifest: un errore NON sanabile blocca anche se identity e sanabile', () => {
  const f = fixture();
  identityRotta(f);
  // lo spec cambia sotto i piedi: non e' una fase, quindi non e' sanabile
  writeFileSync(f.specPath, JSON.stringify({ ...f.spec, workflows: [{ name: 'Altro' }] }));
  assert.throws(
    () => initializeManifest({ ...args(f), spec: { ...f.spec, workflows: [{ name: 'Altro' }] } }),
    /manifest esistente incoerente/,
  );
});

/*
 * Il 21/09/2026 il rapporto di salute diceva «9 manifest, 0 falliti» mentre uno dei nove
 * citava uno spec che non esisteva piu' su disco: la sua specSha256 non era confrontabile
 * con niente e la run che descriveva non era piu' riproducibile. Un manifest che punta al
 * vuoto non e' valido, e' solo internamente non contraddittorio.
 */
test('manifest: uno spec sparito e un errore, non un silenzio', () => {
  const f = fixture();
  const init = initializeManifest(args(f));
  const m = loadManifest(init.file);
  // con lo spec al suo posto il manifest e' valido
  assert.equal(validateManifest(m, { root: f.root }).length, 0);
  // se sparisce, deve dirlo e deve nominare il percorso
  rmSync(f.specPath);
  const errori = validateManifest(m, { root: f.root });
  assert.equal(errori.length, 1, `atteso un solo errore, visti: ${errori.join(' | ')}`);
  assert.match(errori[0], /spec citato dal manifest non esiste piu'/);
  assert.match(errori[0], /spec\.json/);
});

test('manifest: senza root il controllo dello spec non spara a vuoto', () => {
  const f = fixture();
  const init = initializeManifest(args(f));
  const m = loadManifest(init.file);
  rmSync(f.specPath);
  // chi valida senza radice non puo' risolvere il percorso: non deve inventare un errore
  assert.equal(validateManifest(m, {}).length, 0);
});

test('manifest: uno specPath che esce dalla radice e bloccato', () => {
  const f = fixture();
  const init = initializeManifest(args(f));
  const m = { ...loadManifest(init.file), specPath: '../fuori/spec.json' };
  const errori = validateManifest(m, { root: f.root });
  assert.match(errori.join('\n'), /spec citato dal manifest non esiste piu'/);
});
