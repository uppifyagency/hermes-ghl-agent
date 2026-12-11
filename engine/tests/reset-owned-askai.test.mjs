// reset-owned sulle run della lane Ask AI: gli id vengono da applied e dalle cartelle di
// cattura dei prompt, senza setup.run-<RUN>.json (src/run/proprieta-run.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileDellaRun, idDaEsito, idDaTraffico, workflowDellaRun } from '../src/run/proprieta-run.mjs';

const CLIENT = 'fixture';
const LOC = 'LocFixture0000000001';
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

function cartellaCliente(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'reset-owned-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // Scrive esattamente come JSON.stringify(dati) (senza pretty-print), e ritorna il
  // sha256 di quel testo esatto: serve per far combaciare l'evidenza di manifest con
  // il file scritto qui, com'e' `sha256File` in src/run/manifest.mjs.
  const scrivi = (rel, dati) => {
    mkdirSync(join(dir, rel, '..'), { recursive: true });
    const testo = typeof dati === 'string' ? dati : JSON.stringify(dati);
    writeFileSync(join(dir, rel), testo);
    return sha256(testo);
  };
  return { dir, scrivi };
}

const faseOk = (path, hash) => ({ status: 'passed', evidence: { path, present: true, sha256: hash } });

const traffico = (id) => [
  { u: `https://backend.leadconnectorhq.com/workflow/${LOC}/list?parentId=root` },
  { u: `https://backend.leadconnectorhq.com/workflow/${LOC}/${id}/validate-workflows`, b: '{}' },
];

test('lane askai: applied, readback, traffico, tentativi e history; niente dai testi d\'errore', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const applied = {
    client: CLIENT, locationId: LOC, run: 'PAR', generatore: 'ask-ai',
    workflows: [
      { id: 'aaaaaaaa-0000-4000-8000-000000000001', n: 1 },
      { id: null, n: 2, errore: 'lista workflow sovrapposta: ID duplicato ffffffff-0000-4000-8000-00000000dead' },
    ],
  };
  scrivi('applied.run-PAR.json', applied);
  scrivi('askai/PAR/01-uno/readback.json', { id: 'aaaaaaaa-0000-4000-8000-000000000001' });
  scrivi('askai/PAR/02-due/tentativo-1/traffico.json', traffico('bbbbbbbb-0000-4000-8000-000000000002'));
  scrivi('askai/PAR/02-due/history/1790000000000/readback.json', { id: 'cccccccc-0000-4000-8000-000000000003' });
  scrivi('askai/PAR/02-due/history/1790000000001-tentativo-1/traffico.json', traffico('dddddddd-0000-4000-8000-000000000004'));
  scrivi('askai/ALTRA/01-uno/readback.json', { id: 'eeeeeeee-0000-4000-8000-000000000005' });

  const { applied: letto, setup, lane } = fileDellaRun({ artifacts: dir, run: 'PAR', client: CLIENT, locationId: LOC });
  assert.equal(lane, 'askai');
  assert.deepEqual(setup, {}, 'la lane askai non ha setup.run e non si ferma per questo');
  const { workflows } = workflowDellaRun({ artifacts: dir, run: 'PAR', applied: letto });
  const ids = workflows.map((w) => w.id).sort();
  assert.deepEqual(ids, [
    'aaaaaaaa-0000-4000-8000-000000000001',
    'bbbbbbbb-0000-4000-8000-000000000002',
    'cccccccc-0000-4000-8000-000000000003',
    'dddddddd-0000-4000-8000-000000000004',
  ]);
  const primo = workflows.find((w) => w.id.startsWith('aaaa'));
  assert.deepEqual(primo.fonti, ['applied.run-PAR.json', 'askai/PAR/01-uno/readback.json']);
});

// harbor-sofas, 27/10/2026: la UI ha creato il guscio e non ha mai aperto il builder.
// Nessun readback, nessuna validate-workflows: la sola ricevuta e' idNostri in esito.json.
test('lane askai: il guscio con la sola ricevuta di creazione in esito.json resta della run', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const applied = { client: CLIENT, locationId: LOC, run: 'GUS', generatore: 'ask-ai', workflows: [{ id: null, n: 1 }] };
  scrivi('applied.run-GUS.json', applied);
  scrivi('askai/GUS/01-uno/history/1790000000000/esito.json', {
    idNuovi: ['bbbbbbbb-0000-4000-8000-000000000002', 'ffffffff-0000-4000-8000-00000000dead'],
    idNostri: ['bbbbbbbb-0000-4000-8000-000000000002'],
  });
  scrivi('askai/GUS/01-uno/history/1790000000000/tentativo-1/esito.json', { idNostri: ['bbbbbbbb-0000-4000-8000-000000000002', 'non un id', 7] });

  const { workflows } = workflowDellaRun({ artifacts: dir, run: 'GUS', applied });
  assert.deepEqual(workflows, [{ id: 'bbbbbbbb-0000-4000-8000-000000000002', fonti: [
    'askai/GUS/01-uno/history/1790000000000/esito.json',
    'askai/GUS/01-uno/history/1790000000000/tentativo-1/esito.json',
  ] }], 'idNuovi senza ricevuta (un workflow creato da altri nel frattempo) non entra');
  assert.deepEqual(idDaEsito(join(dir, 'askai/GUS/01-uno/history/1790000000000/tentativo-1/esito.json')), ['bbbbbbbb-0000-4000-8000-000000000002']);
  assert.deepEqual(idDaEsito(join(dir, 'assente.json')), []);
});

/*
 * Difetto (revisione del banco di prova, 23/09/2026): la lane pipeline scrive
 * applied.run-<RUN>.json come ARRAY nudo (`daScrivere`, src/run/run.mjs), mai come
 * {client, locationId, workflows}. Questo test prima usava la busta — la stessa che
 * usa Ask AI — e per questo passava sempre: nessun test esercitava mai la forma
 * reale, e reset-owned si fermava con "e' di undefined/undefined" su OGNI run vera
 * della pipeline (`applied.client` su un array e' undefined). L'identita' adesso
 * viene dal manifest, non dal documento.
 */
test('lane pipeline: applied e\' un array senza busta, l\'identita\' viene dal manifest', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const hApplied = scrivi('applied.run-A.json', [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', name: '[A] uno', nostro: true },
  ]);
  scrivi('askai/A/01-uno/readback.json', { id: 'bbbbbbbb-0000-4000-8000-000000000002' });
  assert.throws(() => fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC }), /manca setup\.run-A\.json/);

  const hSetup = scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC, customValues: [{ id: 'cv1', name: 'Link' }] });
  // Il setup c'e', ma senza run-manifest.run-A.json l'array non ha nessuna prova di
  // identita': fail-closed, non si indovina il proprietario di un documento senza busta.
  assert.throws(
    () => fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC }),
    /run-manifest\.run-A\.json non conferma/,
  );

  scrivi('run-manifest.run-A.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm1', run: 'A', client: CLIENT, locationId: LOC,
    phases: {
      setup: faseOk('artifacts/fixture/setup.run-A.json', hSetup),
      apply: faseOk('artifacts/fixture/applied.run-A.json', hApplied),
    },
  });
  const { applied, setup, lane } = fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC });
  assert.equal(lane, 'pipeline');
  assert.deepEqual(setup.customValues, [{ id: 'cv1', name: 'Link' }]);
  // Le cartelle askai non contano per la lane pipeline.
  assert.deepEqual(workflowDellaRun({ artifacts: dir, run: 'A', applied }).workflows.map((w) => w.id), ['aaaaaaaa-0000-4000-8000-000000000001']);
});

test('lane pipeline: manifest di un altro client/location non prova l\'array', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const hApplied = scrivi('applied.run-A.json', [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', nostro: true }]);
  const hSetup = scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC });
  scrivi('run-manifest.run-A.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm1', run: 'A', client: 'altro-client', locationId: LOC,
    phases: {
      setup: faseOk('artifacts/fixture/setup.run-A.json', hSetup),
      apply: faseOk('artifacts/fixture/applied.run-A.json', hApplied),
    },
  });
  assert.throws(
    () => fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC }),
    /run-manifest\.run-A\.json non conferma/,
  );
});

test('lane pipeline: applied cambiato dopo la registrazione (sha diverso da quello del manifest) non e\' provato', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const hRegistrato = sha256(JSON.stringify([{ id: 'vecchio', nostro: true }]));
  const hSetup = scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC });
  scrivi('run-manifest.run-A.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm1', run: 'A', client: CLIENT, locationId: LOC,
    phases: {
      setup: faseOk('artifacts/fixture/setup.run-A.json', hSetup),
      apply: faseOk('artifacts/fixture/applied.run-A.json', hRegistrato),
    },
  });
  // Il file sul disco ADESSO e' un altro contenuto: un tentativo diverso ha
  // sovrascritto applied.run-A.json senza passare da recordPhase.
  scrivi('applied.run-A.json', [{ id: 'nuovo-diverso', nostro: true }]);
  assert.throws(
    () => fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC }),
    /non e' provato da run-manifest\.run-A\.json/,
  );
});

/*
 * Una riga dell'array con `nostro: false` e' un workflow che esisteva gia' con lo
 * stesso nome e che la run ha lasciato stare (nessuna memoria di lui): porta
 * comunque un `id` (lo snapshot del workflow altrui), e sarebbe un bersaglio di
 * cancellazione sbagliato se `workflowDellaRun` lo contasse.
 */
test('lane pipeline: una riga con nostro:false non e\' un bersaglio, anche se ha un id', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  const hApplied = scrivi('applied.run-A.json', [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', name: '[A] scritto da noi', nostro: true },
    { id: 'bbbbbbbb-0000-4000-8000-000000000002', name: '[A] preesistente, non toccato', nostro: false },
  ]);
  const hSetup = scrivi('setup.run-A.json', { client: CLIENT, locationId: LOC });
  scrivi('run-manifest.run-A.json', {
    schemaVersion: 2, type: 'ghl-run-manifest', manifestId: 'm1', run: 'A', client: CLIENT, locationId: LOC,
    phases: {
      setup: faseOk('artifacts/fixture/setup.run-A.json', hSetup),
      apply: faseOk('artifacts/fixture/applied.run-A.json', hApplied),
    },
  });
  const { applied } = fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC });
  const { workflows } = workflowDellaRun({ artifacts: dir, run: 'A', applied });
  assert.deepEqual(workflows.map((w) => w.id), ['aaaaaaaa-0000-4000-8000-000000000001']);
});

test('lane pipeline: solo setup (senza applied) e\' accettato, niente workflow da resettare', (t) => {
  // Una run fermata dopo il setup, prima di apply: prima "manca applied.run-X.json"
  // era un errore secco anche qui, e le pipeline/tag che il setup aveva gia' creato
  // restavano irraggiungibili da reset-owned.
  const { dir, scrivi } = cartellaCliente(t);
  scrivi('setup.run-A.json', {
    client: CLIENT, locationId: LOC,
    pipelines: [{ name: 'Pipeline di prova', id: 'pipe1', stages: ['Nuovo lead'] }],
    tags: ['prova-lead-caldo'],
  });
  const { applied, setup, lane } = fileDellaRun({ artifacts: dir, run: 'A', client: CLIENT, locationId: LOC });
  assert.equal(applied, null);
  assert.equal(lane, 'pipeline');
  assert.deepEqual(setup.pipelines, [{ name: 'Pipeline di prova', id: 'pipe1', stages: ['Nuovo lead'] }]);
  assert.deepEqual(setup.tags, ['prova-lead-caldo']);
  // Senza applied non c'e' nessun workflow provato: zero, non un errore.
  assert.deepEqual(workflowDellaRun({ artifacts: dir, run: 'A', applied }).workflows, []);
});

test('busta: applied o setup di un altro cliente o location fermano il reset', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  scrivi('applied.run-PAR.json', { client: 'altro', locationId: LOC, generatore: 'ask-ai', workflows: [] });
  assert.throws(() => fileDellaRun({ artifacts: dir, run: 'PAR', client: CLIENT, locationId: LOC }), /e' di altro/);
  scrivi('applied.run-PAR.json', { client: CLIENT, locationId: LOC, generatore: 'ask-ai', workflows: [] });
  scrivi('setup.run-PAR.json', { client: CLIENT, locationId: 'AltraLocation00000001' });
  assert.throws(() => fileDellaRun({ artifacts: dir, run: 'PAR', client: CLIENT, locationId: LOC }), /setup\.run-PAR\.json e' di/);
  assert.throws(() => fileDellaRun({ artifacts: dir, run: 'NO', client: CLIENT, locationId: LOC }), /manca applied\.run-NO\.json/);
});

test('idDaTraffico: l\'id dalla validate-workflows, dal percorso o dal corpo', (t) => {
  const { dir, scrivi } = cartellaCliente(t);
  scrivi('a.json', traffico('aaaaaaaa-0000-4000-8000-000000000001'));
  scrivi('b.json', [{ u: `https://x/workflow/${LOC}/validate-workflows?x=1`, b: '{"_id":"bbbbbbbb-0000-4000-8000-000000000002"}' }]);
  scrivi('c.json', 'non json');
  assert.equal(idDaTraffico(join(dir, 'a.json')), 'aaaaaaaa-0000-4000-8000-000000000001');
  assert.equal(idDaTraffico(join(dir, 'b.json')), 'bbbbbbbb-0000-4000-8000-000000000002');
  assert.equal(idDaTraffico(join(dir, 'c.json')), null);
  assert.equal(idDaTraffico(join(dir, 'assente.json')), null);
});
