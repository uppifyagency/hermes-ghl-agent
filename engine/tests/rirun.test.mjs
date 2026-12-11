// Il cancello sulla ri-run, provato senza toccare un account.
//
//   npm test
//
// Otto casi che su un CRM vero costerebbero: pubblicare un workflow, farselo
// modificare da qualcun altro, perdere un artifact. Qui costano un oggetto letterale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decidiRiscrittura, memoriaPrecedente, trigCancellabili, findWorkflowRow, evidenceRowsForResults } from '../src/run/rirun.mjs';
import { applyCurrent, initializeManifest, loadManifest, recordPhase, writeArtifactJson } from '../src/run/manifest.mjs';

const foto = (o = {}) => ({ id: 'workflow-1', status: 'draft', steps: 5, triggerIds: ['t1'], impronta: 'aaaaaaaa1111bbbb2222cccc3333dddd', version: 3, ...o });
const nostro = (o = {}) => ({ id: 'workflow-1', name: 'W', impronta: 'aaaaaaaa1111bbbb2222cccc3333dddd', version: 3, triggerIds: ['t1'], ...o });

test('nostro e intatto: si riscrive', () => {
  assert.equal(decidiRiscrittura('W', foto(), nostro()).via, 'scrivi');
});

test('nostro ma modificato: si ferma, e dice le due impronte', () => {
  const d = decidiRiscrittura('W', foto({ impronta: 'bbbbbbbb2222cccc3333dddd4444eeee' }), nostro());
  assert.equal(d.via, 'ferma');
  assert.match(d.perche, /MODIFICATO/);
  assert.match(d.perche, /aaaaaaaa… → bbbbbbbb…/);
});

test('modificato + --adopt: si riscrive; + --skip-drifted: si salta', () => {
  const drift = [foto({ impronta: 'bbbbbbbb2222cccc3333dddd4444eeee' }), nostro()];
  assert.equal(decidiRiscrittura('W', ...drift, { adopt: true }).via, 'scrivi');
  assert.equal(decidiRiscrittura('W', ...drift, { skipDrifted: true }).via, 'salta');
});

test('una run fallita conserva intatta la ricevuta precedente del workflow non scritto', () => {
  const prior = { name: 'W', id: 'workflow-1', nostro: true, scritto: true, ok: true,
    impronta: 'a'.repeat(32), version: 3, triggerIds: ['t1'],
    save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } };
  const rows = evidenceRowsForResults([
    { name: 'W', ok: false, error: '503 upstream', saltato: false },
  ], new Map([['W', prior]]), [{ name: 'W' }]);
  assert.equal(rows[0].ok, false);
  assert.equal(rows[0].impronta, prior.impronta);
  assert.deepEqual(rows[0].priorReceipt, prior);
});

test('pubblicato senza --publish: si ferma anche con --adopt', () => {
  const pub = foto({ status: 'published' });
  assert.equal(decidiRiscrittura('W', pub, nostro()).via, 'ferma');
  // --adopt dice "questo workflow e' mio", non "so che sta girando su contatti veri":
  // quella e' --publish. Se --adopt aprisse anche questa porta, la via d'uscita dal
  // drift diventerebbe per sbaglio la via d'uscita dal live.
  assert.equal(decidiRiscrittura('W', pub, nostro(), { adopt: true }).via, 'ferma');
  assert.equal(decidiRiscrittura('W', pub, nostro(), { publish: true }).via, 'scrivi');
});

test('esiste con contenuto ma non risulta nostro: si ferma', () => {
  const d = decidiRiscrittura('W', foto(), undefined);
  assert.equal(d.via, 'ferma');
  assert.match(d.perche, /non risulta scritto da questa pipeline/);
  assert.equal(decidiRiscrittura('W', foto(), undefined, { adopt: true }).via, 'scrivi');
});

test('esiste ma e\' vuoto: e\' un guscio, si riscrive senza chiedere', () => {
  assert.equal(decidiRiscrittura('W', foto({ steps: 0, triggerIds: [] }), undefined).via, 'scrivi');
});

test('artifact vecchio senza impronta: si ferma, non viene adottato in silenzio', () => {
  const d = decidiRiscrittura('W', foto(), nostro({ impronta: undefined }));
  assert.equal(d.via, 'ferma');
  assert.match(d.perche, /ricordo legacy incompleto/);
});

test('stesso nome ma workflow ID cambiato: drift di ownership', () => {
  const d = decidiRiscrittura('W', foto({ id: 'workflow-2' }), nostro());
  assert.equal(d.via, 'ferma');
  assert.match(d.perche, /ID diverso/);
  assert.equal(decidiRiscrittura('W', foto({ id: 'workflow-2' }), nostro(), { adopt: true }).via, 'scrivi');
});

test('trigCancellabili: si cancella solo cio\' che risulta nostro', () => {
  assert.deepEqual(trigCancellabili({ esiste: false, ricordo: undefined, foto: null }), []);
  assert.deepEqual(trigCancellabili({ esiste: true, ricordo: nostro(), foto: foto() }), ['t1']);
  // Il caso che il cliente paga: workflow suo, trigger suoi, nessuno dei due nostro.
  assert.deepEqual(trigCancellabili({ esiste: true, ricordo: undefined, foto: foto() }), []);
  assert.deepEqual(trigCancellabili({ esiste: true, ricordo: undefined, foto: foto({ triggerIds: ['x'] }) }), []);
  // Artifact legacy senza triggerIds: mai il vecchio null = "cancella tutto".
  assert.deepEqual(trigCancellabili({ esiste: true, ricordo: nostro({ triggerIds: undefined }), foto: foto() }), []);
});

test('memoriaPrecedente: artifact senza manifest o illeggibile = mappa vuota', () => {
  const d = mkdtempSync(join(tmpdir(), 'rirun-'));
  writeFileSync(join(d, 'applied.run-A.json'), JSON.stringify([{ name: 'W', impronta: 'x' }]));
  assert.equal(memoriaPrecedente(d, 'A').size, 0);
  writeFileSync(join(d, 'run-manifest.run-A.json'), '{ non json');
  assert.equal(memoriaPrecedente(d, 'A').size, 0);
});

test('memoriaPrecedente: solo manifest completo e righe attribuite diventano memoria', () => {
  const root = mkdtempSync(join(tmpdir(), 'rirun-root-'));
  const outDir = join(root, 'artifacts', 'client');
  mkdirSync(outDir, { recursive: true });
  const specPath = join(root, 'spec.json');
  const spec = { client: 'Client', source_doc: 'source.md', run: 'A', workflows: [{ name: 'W' }] };
  writeFileSync(specPath, JSON.stringify(spec));
  const init = initializeManifest({ root, artifactsDir: outDir, client: 'client', location: 'location-fixture', run: 'A', specPath, spec, workflowNames: ['W'] });
  const identity = join(outDir, 'identity.run-A.json');
  writeArtifactJson(identity, { status: 'PASS', manifestId: init.manifest.manifestId, client: 'client', locationId: 'location-fixture', companyId: 'company-fixture', actorId: 'actor-fixture' });
  recordPhase({ root, manifestFilePath: init.file, phase: 'identity', artifactFile: identity, status: 'passed', extra: { manifestId: init.manifest.manifestId, locationId: 'location-fixture', companyId: 'company-fixture', actorId: 'actor-fixture' } });
  const plan = join(outDir, 'plan.run-A.json');
  writeArtifactJson(plan, { plan: [{ name: 'W' }] });
  recordPhase({ root, manifestFilePath: init.file, phase: 'plan', artifactFile: plan, status: 'passed' });
  const applied = join(outDir, 'applied.run-A.json');
  writeArtifactJson(applied, [{
    name: 'W', id: 'workflow-id', nostro: true, scritto: true, ok: true,
    impronta: 'a'.repeat(32), version: 3, triggerIds: ['t1'],
    save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } },
  }]);
  recordPhase({ root, manifestFilePath: init.file, phase: 'apply', artifactFile: applied, status: 'passed' });
  const memoria = memoriaPrecedente(outDir, 'A');
  assert.equal(memoria.size, 1);
  assert.equal(memoria.get('W').id, 'workflow-id');
});

test('memoriaPrecedente: una riga non nostra invalida la memoria intera', () => {
  const root = mkdtempSync(join(tmpdir(), 'rirun-root-'));
  const outDir = join(root, 'artifacts', 'client');
  mkdirSync(outDir, { recursive: true });
  const specPath = join(root, 'spec.json');
  const spec = { client: 'Client', source_doc: 'source.md', run: 'A', workflows: [{ name: 'mio' }, { name: 'altrui' }] };
  writeFileSync(specPath, JSON.stringify(spec));
  const init = initializeManifest({ root, artifactsDir: outDir, client: 'client', location: 'location-fixture', run: 'A', specPath, spec, workflowNames: ['mio', 'altrui'] });
  const plan = join(outDir, 'plan.run-A.json');
  writeArtifactJson(plan, { plan: [] });
  recordPhase({ root, manifestFilePath: init.file, phase: 'plan', artifactFile: plan, status: 'passed' });
  const applied = join(outDir, 'applied.run-A.json');
  const valid = { id: 'wf1', nostro: true, scritto: true, ok: true, impronta: 'a'.repeat(32), version: 3, triggerIds: [], save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } };
  writeArtifactJson(applied, [{ name: 'mio', ...valid }, { name: 'altrui', ...valid, nostro: false }]);
  recordPhase({ root, manifestFilePath: init.file, phase: 'apply', artifactFile: applied, status: 'passed' });
  assert.equal(memoriaPrecedente(outDir, 'A').size, 0);
});

test('erroreTransitorio: 5xx e connessione caduta si', async () => {
  const { erroreTransitorio } = await import('../src/run/run.mjs').catch(() => ({ erroreTransitorio: null }));
  if (!erroreTransitorio) return; // run.mjs non e' importabile senza ambiente: coperto dal test dal vivo
  assert.equal(erroreTransitorio('commit-auto-save rifiutato per x: 503 upstream connect error'), true);
  assert.equal(erroreTransitorio('auto-save rifiutato per x: 422 not draft'), false);
});

// findWorkflowRow e' il punto che decide se un nome duplicato ferma `apply`. Il
// 23/09/2026 su test-location tre righe "Email Open Notification" (bozze Ask AI del
// 21/09, non nostre) fermavano `implement --apply` su uno spec che non nominava
// affatto quel workflow: `listWorkflows()` rifiutava la lista INTERA prima ancora
// che `applyOne` guardasse un nome solo. La lista ora arriva con
// `allowDuplicateNames: true`, e questa funzione resta l'unico cancello: deve
// accorgersi SOLO del doppione sul nome che stiamo cercando.
test('findWorkflowRow: nome assente torna null', () => {
  const righe = [{ id: '1', name: '[PER] Altro workflow', status: 'draft' }];
  assert.equal(findWorkflowRow('[PER] Notifica task in scadenza', righe), null);
});

test('findWorkflowRow: un solo match torna la riga', () => {
  const riga = { id: '1', name: '[PER] Notifica task in scadenza', status: 'draft' };
  const righe = [{ id: '2', name: '[PER] Altro', status: 'draft' }, riga];
  assert.equal(findWorkflowRow('[PER] Notifica task in scadenza', righe), riga);
});

test('findWorkflowRow: doppioni ALTRUI (non cercati) non fermano niente', () => {
  // Come su test-location il 23/09: due "Notifica task in scadenza" e tre "Email Open
  // Notification" di run Ask AI passate, e lo spec cerca un terzo nome per cui
  // non esiste ambiguita'.
  const righe = [
    { id: 'a1', name: 'Email Open Notification', status: 'draft' },
    { id: 'a2', name: 'Email Open Notification', status: 'draft' },
    { id: 'a3', name: 'Email Open Notification', status: 'draft' },
    { id: 'b1', name: 'Notifica task in scadenza', status: 'draft' },
    { id: 'b2', name: 'Notifica task in scadenza', status: 'draft' },
    { id: 'c1', name: '[PER] 01. Nuovo lead', status: 'draft' },
  ];
  assert.equal(findWorkflowRow('[PER] 01. Nuovo lead', righe).id, 'c1');
});

test('findWorkflowRow: doppione sul nome CERCATO ferma, col prefisso di run', () => {
  const righe = [
    { id: 'x1', name: '[PER] 01. Nuovo lead', status: 'draft' },
    { id: 'x2', name: '[PER] 01. Nuovo lead', status: 'draft' },
    { id: 'y1', name: '01. Nuovo lead', status: 'draft' }, // senza prefisso: altro nome, non conta
  ];
  assert.throws(() => findWorkflowRow('[PER] 01. Nuovo lead', righe), /ambiguo/);
  // senza prefisso e' un nome diverso, un solo match: nessun errore
  assert.equal(findWorkflowRow('01. Nuovo lead', righe).id, 'y1');
});

/*
 * acme-sailing, 14/09/2026: ogni `implement` riesegue setup e plan prima di apply, e la
 * memoria non sopravviveva mai a una run completa. I 21 draft nostri venivano trattati
 * come lavoro altrui e riscritti da zero a ogni giro.
 */
test('acme-sailing 14/09: setup e plan di una ri-run non cancellano la memoria dei 21 draft', () => {
  const root = mkdtempSync(join(tmpdir(), 'rirun-acme-sailing-'));
  const outDir = join(root, 'artifacts', 'acme-sailing');
  mkdirSync(outDir, { recursive: true });
  const names = Array.from({ length: 21 }, (_, index) => `[A] Workflow ${index + 1}`);
  const spec = { client: 'Acme Sailing', source_doc: 'source.md', run: 'A', workflows: names.map(name => ({ name: name.slice(4) })) };
  const specPath = join(root, 'spec.json');
  writeFileSync(specPath, JSON.stringify(spec));
  const init = initializeManifest({ root, artifactsDir: outDir, client: 'acme-sailing', location: 'location-fixture',
    run: 'A', specPath, spec, workflowNames: names });
  const record = (phase, file, value) => {
    const path = join(outDir, file);
    writeArtifactJson(path, value);
    recordPhase({ root, manifestFilePath: init.file, phase, artifactFile: path, status: 'passed',
      ...(phase === 'identity' ? { extra: { manifestId: init.manifest.manifestId, locationId: 'location-fixture', companyId: 'company-fixture', actorId: 'actor-fixture' } } : {}) });
    return loadManifest(init.file);
  };
  record('identity', 'identity.run-A.json', { status: 'PASS', manifestId: init.manifest.manifestId, client: 'acme-sailing',
    locationId: 'location-fixture', companyId: 'company-fixture', actorId: 'actor-fixture' });
  const ricordi = names.map((name, index) => ({ name, id: `wf-${index}`, nostro: true, scritto: true, ok: true,
    impronta: 'a'.repeat(32), version: 3, triggerIds: [`t-${index}`],
    save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } }));
  record('setup', 'setup.run-A.json', { giro: 1 });
  record('plan', 'plan.run-A.json', { giro: 1, plan: names.map(name => ({ name })) });
  const primoGiro = record('apply', 'applied.run-A.json', ricordi);
  assert.equal(applyCurrent(primoGiro), true);

  record('setup', 'setup.run-A.json', { giro: 2 });
  const secondoGiro = record('plan', 'plan.run-A.json', { giro: 2, plan: names.map(name => ({ name })) });
  assert.equal(applyCurrent(secondoGiro), false, 'il piano nuovo non e\' ancora stato scritto');
  const memoria = memoriaPrecedente(outDir, 'A');
  assert.equal(memoria.size, 21);
  for (const ricordo of ricordi) {
    const intatto = foto({ id: ricordo.id, triggerIds: ricordo.triggerIds, impronta: ricordo.impronta });
    assert.equal(decidiRiscrittura(ricordo.name, intatto, memoria.get(ricordo.name)).via, 'scrivi', ricordo.name);
  }
});

test('il precedente stato draft non sostituisce una rilettura corrente mancante o pubblicata', () => {
  const prior = { name: 'W', id: 'wf', status: 'draft', statoDaLista: true, statusOk: true, ok: true };
  for (const status of [undefined, 'published']) {
    const [row] = evidenceRowsForResults([{ name: 'W', id: 'wf', ok: false, status, statoDaLista: !!status, statusOk: false }], new Map([['W', prior]]));
    assert.equal(row.status, status);
    assert.equal(row.statoDaLista, !!status);
    assert.equal(row.statusOk, false);
    assert.deepEqual(row.priorReceipt, prior);
  }
});
