// Difetto F (revisione avversariale del 23/09/2026): `fileDellaRun` agganciava
// setup.run-<RUN>.json a una run per sola esistenza del file (client+location
// combacianti), anche se veniva da un TENTATIVO DIVERSO con la stessa lettera di
// run. Scenario del revisore: un tentativo della pipeline si ferma dopo il setup
// (niente applied.run-<RUN>.json), poi una run Ask AI riusa la stessa lettera — Ask
// AI non scrive mai un setup, quindi il file che reset-owned troverebbe e' sempre
// quello vecchio, di un tentativo estraneo.
//
// `setupProvato` (src/run/proprieta-run.mjs) e' il legame provato via
// run-manifest.run-<RUN>.json: ogni fase vi registra l'impronta (sha256) del proprio
// artifact. Questo file lo prova con cartelle temporanee letterali, senza un
// account vero, nello stile di tests/reset-owned-askai.test.mjs (stesso modulo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDellaRun } from '../src/run/proprieta-run.mjs';

const CLIENT = 'fixture';
const LOC = 'LocFixture0000000001';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function cartellaCliente(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'proprieta-run-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Scrive esattamente come JSON.stringify(dati), senza pretty-print: e' la forma
  // di cui si calcola il sha256, per far combaciare (o no, di proposito) l'evidenza
  // del manifest col file vero sul disco.
  const scrivi = (rel, dati) => {
    const testo = typeof dati === 'string' ? dati : JSON.stringify(dati);
    writeFileSync(join(dir, rel), testo);
    return sha256(testo);
  };
  return { dir, scrivi };
}

const faseOk = (path, hash) => ({ status: 'passed', evidence: { path, present: true, sha256: hash } });
const faseAssente = { status: 'not_run', evidence: { present: false } };

test('setup e applied, manifest coerente su entrambe le fasi: provato', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const hApplied = scrivi('applied.run-A.json', { client: CLIENT, locationId: LOC, run: 'A', workflows: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001' }] });
  const hSetup = scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC, run: 'A', tags: ['prova-lead-caldo'] });
  scrivi('run-manifest.run-A.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm1', run: 'A', client: CLIENT, locationId: LOC,
    phases: {
      setup: faseOk('artifacts/fixture/setup.run-A.json', hSetup),
      apply: faseOk('artifacts/fixture/applied.run-A.json', hApplied),
    },
  });
  const r = fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC });
  assert.equal(r.setupProvato, true);
});

test('run fermata dopo il setup, senza applied: provato solo con la fase setup', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const hSetup = scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC, run: 'A', tags: ['prova-lead-caldo'] });
  scrivi('run-manifest.run-A.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm1', run: 'A', client: CLIENT, locationId: LOC,
    phases: { setup: faseOk('artifacts/fixture/setup.run-A.json', hSetup), apply: faseAssente },
  });
  const r = fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC });
  assert.equal(r.applied, null);
  assert.equal(r.setupProvato, true);
});

test('nessun run-manifest.run-<RUN>.json: mai provato, anche con setup e applied a posto', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  scrivi('applied.run-A.json', { client: CLIENT, locationId: LOC, run: 'A', workflows: [] });
  scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC, run: 'A', tags: ['prova-lead-caldo'] });
  const r = fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC });
  assert.equal(r.setupProvato, false);
});

test('lo scenario del revisore: tentativo pipeline fermo dopo il setup, poi Ask AI riusa la lettera — non provato', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  // Il tentativo pipeline: scrive il setup e lo registra nel manifest. Si ferma li'.
  const hSetupVecchio = scrivi('setup.run-PER.json', {
    client: CLIENT, locationId: LOC, run: 'PER',
    pipelines: [{ id: 'pipe-vecchia', name: 'Pipeline del tentativo pipeline' }],
    tags: ['tag-del-tentativo-pipeline'],
  });
  scrivi('run-manifest.run-PER.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm-pipeline', run: 'PER', client: CLIENT, locationId: LOC,
    phases: { setup: faseOk('artifacts/fixture/setup.run-PER.json', hSetupVecchio), apply: faseAssente },
  });
  // La run Ask AI riusa la lettera PER: scrive il proprio applied (niente setup —
  // Ask AI non lo scrive mai), e il suo initializeManifest fallisce la validazione
  // (specSha256 diverso: il file dei prompt, non lo spec della pipeline) e viene
  // inghiottito da askai-run.mjs (try/catch): il manifest NON si aggiorna, resta
  // quello di prima, ancora "passed" e ancora combaciante sul setup.
  scrivi('applied.run-PER.json', { client: CLIENT, locationId: LOC, run: 'PER', generatore: 'ask-ai', workflows: [{ id: 'bbbbbbbb-0000-4000-8000-000000000002' }] });
  // (run-manifest.run-PER.json NON viene riscritto: rimane quello del tentativo pipeline)

  const r = fileDellaRun({ artifacts: dir, run: 'PER', client: CLIENT, locationId: LOC });
  assert.equal(r.lane, 'askai');
  assert.deepEqual(r.setup.pipelines, [{ id: 'pipe-vecchia', name: 'Pipeline del tentativo pipeline' }], 'il file c\'e\' ancora: il contenuto si legge');
  // Ma il legame NON e' provato: il manifest non conferma che QUESTO applied (ask-ai)
  // sia la stessa run del setup che ha lasciato la pipeline/il tag.
  assert.equal(r.setupProvato, false, 'senza questo, reset-owned cancellerebbe la pipeline/il tag di un tentativo estraneo');
});

test('setup combacia ma applied e\' cambiato dopo (contenuto diverso da quello registrato): non provato', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const hSetup = scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC, run: 'A', tags: ['x'] });
  const hAppliedRegistrato = sha256(JSON.stringify({ client: CLIENT, locationId: LOC, run: 'A', workflows: [{ id: 'vecchio' }] }));
  scrivi('run-manifest.run-A.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm1', run: 'A', client: CLIENT, locationId: LOC,
    phases: { setup: faseOk('artifacts/fixture/setup.run-A.json', hSetup), apply: faseOk('artifacts/fixture/applied.run-A.json', hAppliedRegistrato) },
  });
  // Il file applied sul disco adesso e' un ALTRO contenuto (un tentativo diverso ha
  // scritto sopra senza passare da recordPhase, o il manifest e' rimasto indietro).
  scrivi('applied.run-A.json', { client: CLIENT, locationId: LOC, run: 'A', workflows: [{ id: 'nuovo-diverso' }] });
  const r = fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC });
  assert.equal(r.setupProvato, false);
});
