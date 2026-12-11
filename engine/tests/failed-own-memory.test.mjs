import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeManifest, recordPhase, writeArtifactJson, loadManifest } from '../src/run/manifest.mjs';
import { memoriaPrecedente, decidiRiscrittura, trigCancellabili } from '../src/run/rirun.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'failed-owned-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const outDir = join(root, 'artifacts', 'fixture');
  mkdirSync(outDir, { recursive: true });
  const names = Array.from({ length: 21 }, (_, index) => '[B4] Workflow ' + (index + 1));
  const spec = { client: 'Fixture', run: 'B4', workflows: names.map(name => ({ name })) };
  const specPath = join(root, 'spec.json');
  writeFileSync(specPath, JSON.stringify(spec));
  const init = initializeManifest({ root, artifactsDir: outDir, specPath, spec,
    client: 'fixture', location: 'location', run: 'B4', workflowNames: names });
  const identityFile = join(outDir, 'identity.run-B4.json');
  writeArtifactJson(identityFile, { status: 'PASS', client: 'fixture', locationId: 'location',
    manifestId: init.manifest.manifestId, companyId: 'company', actorId: 'actor' });
  recordPhase({ root, manifestFilePath: init.file, phase: 'identity', artifactFile: identityFile, status: 'passed',
    extra: { manifestId: init.manifest.manifestId, companyId: 'company', actorId: 'actor' } });
  const planFile = join(outDir, 'plan.run-B4.json');
  writeArtifactJson(planFile, { plan: names.map(name => ({ name })) });
  recordPhase({ root, manifestFilePath: init.file, phase: 'plan', artifactFile: planFile, status: 'passed' });
  const rows = names.map((name, index) => ({ name, id: 'wf-' + index, nostro: true, scritto: true,
    ok: index < 20, impronta: 'a'.repeat(32), version: 3, triggerIds: ['trigger-' + index],
    save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } },
    ...(index === 20 ? { error: 'principal read unavailable', cleanup: true } : {}) }));
  const applied = join(outDir, 'applied.run-B4.json');
  const saveApply = (data = rows) => {
    writeArtifactJson(applied, data);
    recordPhase({ root, manifestFilePath: init.file, phase: 'apply', artifactFile: applied, status: 'failed' });
  };
  saveApply();
  return { root, outDir, names, rows, init, applied, planFile, saveApply };
}

test('apply failed conserva20successi provati e non il workflowfallito senza --adopt', t => {
  const f = fixture(t);
  const memory = memoriaPrecedente(f.outDir, 'B4');
  assert.equal(memory.size, 20);
  assert.equal(memory.has(f.names[20]), false);
  const remembered = memory.get(f.names[0]);
  const current = { id: remembered.id, status: 'draft', steps: 4, triggerIds: remembered.triggerIds,
    impronta: remembered.impronta, version: remembered.version };
  assert.equal(decidiRiscrittura(f.names[0], current, remembered).via, 'scrivi');
  assert.deepEqual(trigCancellabili({ esiste: true, ricordo: remembered,
    foto: { ...current, triggerIds: [...current.triggerIds, 'operator-added'] } }), remembered.triggerIds);
  assert.equal(decidiRiscrittura(f.names[0], { ...current, impronta: 'b'.repeat(32) }, remembered).via, 'ferma');
});

test('setup e plan nuovi conservano la prova failed hashata prima della memoria20', t => {
  const f = fixture(t);
  const setup = join(f.outDir, 'setup.run-B4.json');
  writeArtifactJson(setup, {});
  recordPhase({ root: f.root, manifestFilePath: f.init.file, phase: 'setup', artifactFile: setup, status: 'passed' });
  recordPhase({ root: f.root, manifestFilePath: f.init.file, phase: 'plan', artifactFile: f.planFile, status: 'passed' });
  const manifest = loadManifest(f.init.file);
  assert.equal(manifest.phases.apply.status, 'failed');
  assert.equal(manifest.phases.apply.evidence.present, true);
  assert.equal(memoriaPrecedente(f.outDir, 'B4').size, 20);
  writeFileSync(f.applied, JSON.stringify(f.rows.map(row => ({ ...row, id: 'tampered' }))));
  assert.equal(memoriaPrecedente(f.outDir, 'B4').size, 0);
});

test('failed con sottoinsieme19 di21 conserva solo le19righecomplete presenti', t => {
  const f = fixture(t);
  f.saveApply(f.rows.slice(0, 19));
  assert.equal(memoriaPrecedente(f.outDir, 'B4').size, 19);
});

for (const invalid of ['autoSave', 'commit', 'validate', 'written', 'ownership', 'fingerprint', 'duplicate', 'path', 'digest']) {
  test('failed evidence non autorizza righe senza prova ' + invalid, t => {
    const f = fixture(t);
    const rows = structuredClone(f.rows);
    if (['autoSave', 'commit', 'validate'].includes(invalid)) rows[0].save[invalid].ok = false;
    if (invalid === 'written') rows[0].scritto = false;
    if (invalid === 'ownership') rows[0].nostro = false;
    if (invalid === 'fingerprint') rows[0].impronta = '';
    if (invalid === 'duplicate') rows[1].name = rows[0].name;
    f.saveApply(rows);
    if (invalid === 'path' || invalid === 'digest') {
      const manifest = loadManifest(f.init.file);
      if (invalid === 'path') manifest.phases.apply.evidence.path = 'artifacts/fixture/other.json';
      else manifest.phases.apply.evidence.sha256 = '0'.repeat(64);
      writeArtifactJson(f.init.file, manifest);
    }
    assert.equal(memoriaPrecedente(f.outDir, 'B4').size, 0);
  });
}

test('status apply modificato failed a passed non autorizza autoSave negativo', t => {
  const f = fixture(t);
  const rows = structuredClone(f.rows);
  rows[0].save.autoSave.ok = false;
  f.saveApply(rows);
  recordPhase({ root: f.root, manifestFilePath: f.init.file, phase: 'plan', artifactFile: f.planFile, status: 'passed' });
  const manifest = loadManifest(f.init.file);
  assert.equal(manifest.phases.apply.status, 'failed');
  manifest.phases.apply.status = 'passed';
  writeArtifactJson(f.init.file, manifest);
  assert.equal(memoriaPrecedente(f.outDir, 'B4').size, 0);
});

for (const invalid of ['autoSave', 'commit', 'validate', 'path', 'digest', 'present']) {
  test('passed precedente mantiene requisiti forti indipendenti dallo status ' + invalid, t => {
    const f = fixture(t);
    const rows = structuredClone(f.rows);
    if (['autoSave', 'commit', 'validate'].includes(invalid)) rows[0].save[invalid].ok = false;
    f.saveApply(rows);
    recordPhase({ root: f.root, manifestFilePath: f.init.file, phase: 'plan', artifactFile: f.planFile, status: 'passed' });
    const manifest = loadManifest(f.init.file);
    manifest.phases.apply.status = 'passed';
    if (invalid === 'path') manifest.phases.apply.evidence.path = 'artifacts/fixture/other.json';
    if (invalid === 'digest') manifest.phases.apply.evidence.sha256 = '0'.repeat(64);
    if (invalid === 'present') manifest.phases.apply.evidence.present = false;
    writeArtifactJson(f.init.file, manifest);
    assert.equal(memoriaPrecedente(f.outDir, 'B4').size, 0);
  });
}
