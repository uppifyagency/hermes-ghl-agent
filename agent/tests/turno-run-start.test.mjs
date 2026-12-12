import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beginIntakeRun, previousWorkflowNote, isHistoricalFolder } from '../src/turno/run-start.mjs';

function fixture(t) {
  const root = mkdtempSync(join(resolve('artifacts'), '_run-start-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const client = 'fixture';
  for (const path of ['specs', 'client-docs/fixture', 'artifacts/fixture']) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), 'old source');
  writeFileSync(join(root, 'client-docs/fixture/NOTE.md'), 'old notes');
  writeFileSync(join(root, 'specs/fixture.run-AI1.json'), 'old spec');
  writeFileSync(join(root, 'specs/fixture.run-AI1R.json'), 'reserve spec');
  writeFileSync(join(root, 'artifacts/fixture/run-manifest.run-AI1.json'), 'old manifest');
  writeFileSync(join(root, 'artifacts/fixture/recovery-history.json'), 'old history');
  const previous = { slug: client, run: 'AI1', reviewFileId: 'review', intake: { locationId: 'aBcDeFgHiJkLmNoPqRsT' }, esito: { pulito: true },
    fasi: { slack: { status: 'sent' }, consegna: { sha256: 'review-hash' }, drive03: {} },
    slackDelivery: { recipient: { id: 'user' }, messages: { channel: { status: 'sent', ts: '1.1' }, dm: { status: 'sent', ts: '1.2' } } } };
  writeFileSync(join(root, 'artifacts/fixture/turno.json'), JSON.stringify(previous));
  const receipt = { locationId: previous.intake.locationId, remoteFolder: 'Cliente aBcDeFgHiJkLmNoPqRsT', markdownSha256: 'hash' };
  const args = { root, client, previous, receipt, folderId: 'drive-id', fingerprint: 'request' };
  return { root, previous, receipt, args, start: () => beginIntakeRun(args) };
}

test('redo preserves a replay root, all slug specs and recovery history without credentials', t => {
  const f = fixture(t);
  mkdirSync(join(f.root, 'clients'));
  writeFileSync(join(f.root, 'clients/fixture.env'), 'SECRET');
  writeFileSync(join(f.root, 'locations.allow.json'), 'REGISTRY');
  const start = f.start();
  assert.equal(start.run, 'AI-bis');
  const tree = join(f.root, start.snapshotRoot);
  assert.equal(readFileSync(join(tree, 'client-docs/fixture/NOTE.md'), 'utf8'), 'old notes');
  assert.equal(readFileSync(join(tree, 'specs/fixture.run-AI1R.json'), 'utf8'), 'reserve spec');
  assert.equal(readFileSync(join(tree, 'artifacts/fixture/recovery-history.json'), 'utf8'), 'old history');
  assert.equal(existsSync(join(tree, 'clients')), false);
  assert.equal(existsSync(join(tree, 'locations.allow.json')), false);
  assert.equal(existsSync(join(tree, 'artifacts/fixture/run-history')), false);
});

test('retry after archive but before checkpoint keeps run and snapshot, a terminal reinsertion with the same ID allocates third and fourth', t => {
  const f = fixture(t);
  const second = f.start();
  assert.deepEqual(f.start(), second);
  f.args.previous = { ...f.previous, run: second.run, redo: second };
  writeFileSync(join(f.root, 'artifacts/fixture/turno.json'), JSON.stringify(f.args.previous));
  const third = f.start();
  assert.equal(third.run, 'AI-bis3');
  f.args.previous = { ...f.previous, run: third.run, redo: third };
  writeFileSync(join(f.root, 'artifacts/fixture/turno.json'), JSON.stringify(f.args.previous));
  assert.equal(f.start().run, 'AI-bis4');
});

test('reserve namespace collision skips a code before changing the checkpoint', t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'specs/fixture.run-AI-bisR.json'), 'existing reserve');
  assert.equal(f.start().run, 'AI-bis3');
  assert.equal(JSON.parse(readFileSync(join(f.root, 'artifacts/fixture/turno.json'))).run, 'AI1');
});

test('a crash after snapshot before journal allows a corrected intake with the same checkpoint bytes', t => {
  const f = fixture(t);
  const first = f.start();
  const archivedCheckpoint = join(f.root, first.snapshotRoot, 'artifacts/fixture/turno.json');
  const archivedBytes = readFileSync(archivedCheckpoint);
  rmSync(join(f.root, 'artifacts/turni/intake-fixture.json'));
  f.args.receipt = { ...f.receipt, markdownSha256: 'corrected-source-hash' };

  const retried = f.start();

  assert.equal(retried.run, first.run);
  assert.equal(retried.snapshotRoot, first.snapshotRoot);
  assert.notEqual(retried.request, first.request);
  assert.deepEqual(readFileSync(archivedCheckpoint), archivedBytes);
  assert.deepEqual(readFileSync(join(f.root, 'artifacts/fixture/turno.json')), archivedBytes);
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'artifacts/turni/intake-fixture.json'))), retried);
});

test('without a journal an archived snapshot rejects a checkpoint with different bytes', t => {
  const f = fixture(t);
  const first = f.start();
  rmSync(join(f.root, 'artifacts/turni/intake-fixture.json'));
  const checkpoint = join(f.root, 'artifacts/fixture/turno.json');
  writeFileSync(checkpoint, JSON.stringify(f.previous, null, 2));

  assert.throws(f.start, error => error.name === 'IntakeConflict' && /archivio|snapshot/i.test(error.message));
  assert.equal(existsSync(join(f.root, 'artifacts/turni/intake-fixture.json')), false);
  assert.equal(readFileSync(join(f.root, first.snapshotRoot, 'artifacts/fixture/turno.json'), 'utf8'), JSON.stringify(f.previous));
});

test('without a journal a matching checkpoint cannot reuse a corrupt snapshot', t => {
  const f = fixture(t);
  const first = f.start();
  rmSync(join(f.root, 'artifacts/turni/intake-fixture.json'));
  writeFileSync(join(f.root, first.snapshotRoot, 'client-docs/fixture/NOTE.md'), 'corrupt archive');

  assert.throws(f.start, error => error.name === 'IntakeConflict' && /Snapshot storico incompleto o modificato/.test(error.message));
  assert.equal(existsSync(join(f.root, 'artifacts/turni/intake-fixture.json')), false);
});

test('a pending journal resumes after its nonterminal checkpoint has advanced beyond the snapshot', t => {
  const f = fixture(t);
  const first = f.start();
  f.args.previous = { ...f.previous, run: first.run, redo: first, reviewFileId: null,
    fasi: { ...f.previous.fasi, inventario: { discoverExit: 0 } } };
  const checkpoint = join(f.root, 'artifacts/fixture/turno.json');
  writeFileSync(checkpoint, JSON.stringify(f.args.previous));
  const advancedBytes = readFileSync(checkpoint);

  assert.deepEqual(f.start(), first);
  assert.deepEqual(readFileSync(checkpoint), advancedBytes);
  assert.equal(JSON.parse(readFileSync(join(f.root, first.snapshotRoot, 'artifacts/fixture/turno.json'))).run, 'AI1');
});

test('an interrupted staging copy is rebuilt, but a committed snapshot with changed bytes refuses retry', t => {
  const f = fixture(t);
  const interrupted = join(f.root, 'artifacts/fixture/run-history/AI1.pending/root');
  mkdirSync(interrupted, { recursive: true });
  writeFileSync(join(interrupted, 'incomplete'), 'partial copy');
  const start = f.start();
  assert.equal(existsSync(join(interrupted, 'incomplete')), false);
  const source = join(f.root, start.snapshotRoot, 'client-docs/fixture/documento-operativo.md');
  assert.equal(readFileSync(source, 'utf8'), 'old source');
  writeFileSync(source, 'changed historical bytes');
  assert.throws(f.start, error => error.name === 'IntakeConflict' && /Snapshot storico incompleto o modificato/.test(error.message));
  assert.equal(JSON.parse(readFileSync(join(f.root, 'artifacts/fixture/turno.json'))).run, 'AI1');
});

test('an open recovery retains its run and creates no history', t => {
  const f = fixture(t);
  f.args.previous = { ...f.previous, reviewFileId: null, run: 'AI-bis' };
  assert.equal(f.start().run, 'AI-bis');
  assert.equal(existsSync(join(f.root, 'artifacts/fixture/run-history')), false);
});

test('delivered_partial, not the worker label, starts a new run', t => {
  const f = fixture(t);
  const hash = 'source';
  Object.assign(f.previous, { esito: {}, worker: { status: 'blocked' },
    intake: { ...f.previous.intake, markdownSha256: hash },
    humanHandoff: { type: 'human-partial-handoff', status: 'accepted', binding: { client: 'fixture', locationId: f.receipt.locationId, run: 'AI1', sourceSha256: hash }, reportSha256: 'review-hash' } });
  f.previous.fasi.drive03 = { kind: 'human_handoff', reviewFileId: 'review', reviewSha256: 'review-hash', sourceSha256: hash };
  assert.equal(f.start().run, 'AI-bis');
});

test('delivery lists only earlier prefixes actually read in the canonical inventory', t => {
  const f = fixture(t);
  const redo = f.start();
  const turno = { ...f.previous, run: redo.run, redo };
  turno.fasi.inventario = { discoverExit: 0, previousWorkflows: { locationId: f.receipt.locationId, rows: [
    { id: 'old', name: '[AI1] Manual modified', status: 'published' },
    { id: 'reserve', name: '[AI1R] Reserve', status: 'draft' },
    { id: 'new', name: '[AI-bis] New', status: 'draft' },
    { id: 'manual', name: 'Manual', status: 'draft' },
  ] } };
  const text = previousWorkflowNote(turno);
  assert.match(text, /\[AI1\] Manual modified \(old\): published/);
  assert.match(text, /\[AI1R\] Reserve/);
  assert.match(text, /persona in review decide quali cancellare/);
  assert.doesNotMatch(text, /\[AI-bis\] New|\(manual\)/);
});

test('fallback delivery never treats stale shared discovery as read evidence for the new run', t => {
  const f = fixture(t);
  const redo = f.start();
  const turno = { ...f.previous, run: redo.run, redo };
  writeFileSync(join(f.root, 'artifacts/fixture/discovery-stale.json'), JSON.stringify({ workflowsPublic: [{ id: 'stale', name: '[AI1] Old' }] }));
  const text = previousWorkflowNote(turno);
  assert.match(text, /Elenco.*non verificato in questa run/);
  assert.doesNotMatch(text, /stale|Nessun workflow|\[AI1\] Old/);
});

test('redo policy conflicts identify unsafe symlinks and a different location', t => {
  const f = fixture(t);
  f.args.receipt = { ...f.receipt, locationId: 'different-location' };
  assert.throws(f.start, error => error.name === 'IntakeConflict' && /location diversa/.test(error.message));
  f.args.receipt = f.receipt;
  symlinkSync(join(f.root, 'client-docs/fixture/documento-operativo.md'), join(f.root, 'artifacts/fixture/link'));
  assert.throws(f.start, error => error.name === 'IntakeConflict' && /symlink/.test(error.message));
});

// Un reset che lascia spec o artifact con un codice run non rende il cliente nuovo: un codice
// occupato non si riusa. Il journal vecchio non resuscita il suo redo e il suo archivio.
for (const reset of ['checkpoint', 'client artifacts']) {
  test(`a journal without previous ${reset} cannot resurrect a redo`, t => {
    const f = fixture(t);
    const old = f.start();
    assert.equal(old.run, 'AI-bis');
    rmSync(join(f.root, reset === 'checkpoint' ? 'artifacts/fixture/turno.json' : 'artifacts/fixture'), { recursive: true });
    f.args.previous = null;
    const fresh = f.start();
    assert.notEqual(fresh.run, 'AI1');
    assert.match(fresh.previousRun, /^tracce-[0-9a-f]{12}$/);
    assert.notEqual(fresh.snapshotRoot, old.snapshotRoot);
    assert.equal(readFileSync(join(f.root, fresh.snapshotRoot, 'specs/fixture.run-AI1.json'), 'utf8'), 'old spec');
  });
}

test('a reset that removes every run code gives a first run AI1 and drops the old journal', t => {
  const f = fixture(t);
  f.start();
  for (const path of ['artifacts/fixture', 'specs/fixture.run-AI1.json', 'specs/fixture.run-AI1R.json']) rmSync(join(f.root, path), { recursive: true });
  f.args.previous = null;
  assert.deepEqual(f.start(), { run: 'AI1', remoteFolder: f.receipt.remoteFolder });
  assert.equal(existsSync(join(f.root, 'artifacts/turni/intake-fixture.json')), false);
});

test('after a reset and a fresh completed AI1, an old journal cannot bypass allocation or revive its snapshot', t => {
  const f = fixture(t);
  const old = f.start();
  writeFileSync(join(f.root, 'specs/fixture.run-AI-bis.json'), 'occupied previous redo');
  rmSync(join(f.root, 'artifacts/fixture'), { recursive: true });
  f.args.previous = null;
  const afterReset = f.start();
  assert.equal(afterReset.run, 'AI-bis3');
  assert.notEqual(afterReset.snapshotRoot, old.snapshotRoot);
  const fresh = { ...f.previous, resetGeneration: 'fresh' };
  mkdirSync(join(f.root, 'artifacts/fixture'), { recursive: true });
  writeFileSync(join(f.root, 'artifacts/fixture/turno.json'), JSON.stringify(fresh));
  f.args.previous = fresh;
  const redo = f.start();
  assert.equal(redo.run, 'AI-bis3');
  assert.equal(JSON.parse(readFileSync(join(f.root, redo.snapshotRoot, 'artifacts/fixture/turno.json'))).resetGeneration, 'fresh');
});

test('a historical folder requires an exact archived Drive ID, a name alone cannot hide a lost checkpoint', t => {
  const f = fixture(t);
  f.previous.drive = { cartella: f.receipt.remoteFolder, id: 'historical-folder' };
  writeFileSync(join(f.root, 'artifacts/fixture/turno.json'), JSON.stringify(f.previous));
  const redo = f.start();
  const args = { root: f.root, states: [{ slug: 'fixture', redo }], folder: { Name: f.receipt.remoteFolder, ID: 'historical-folder' } };
  assert.equal(isHistoricalFolder(args), true);
  assert.equal(isHistoricalFolder({ ...args, folder: { ...args.folder, ID: 'different-folder' } }), false);
  delete f.previous.drive.id;
  writeFileSync(join(f.root, redo.snapshotRoot, 'artifacts/fixture/turno.json'), JSON.stringify(f.previous));
  assert.equal(isHistoricalFolder(args), false);
});

test('malformed snapshot JSON remains an operational SyntaxError', t => {
  const f = fixture(t);
  f.start();
  writeFileSync(join(f.root, 'artifacts/fixture/run-history/AI1/snapshot.json'), '{');
  assert.throws(f.start, { name: 'SyntaxError' });
});

test('delivery includes an earlier AI2 read live even when the redo checkpoint only records AI1', t => {
  const f = fixture(t);
  const turno = { ...f.previous, run: 'AI-bis', redo: { previousRuns: ['AI1', 'A'] } };
  turno.fasi.inventario = { discoverExit: 0, previousWorkflows: { locationId: f.receipt.locationId, rows: [
    { id: 'legacy', name: '[A] Run storica', status: 'draft' },
    { id: 'second', name: '[AI2] Seconda run', status: 'draft' },
    { id: 'second-reserve', name: '[AI2R] Riserva precedente', status: 'draft' },
    { id: 'previous-redo', name: '[AI-bis3] Terza run precedente', status: 'draft' },
    { id: 'current', name: '[AI-bis] Corrente', status: 'draft' },
    { id: 'reserve', name: '[AI-bisR] Riserva corrente', status: 'draft' },
    { id: 'manual', name: 'Manuale', status: 'draft' },
  ] } };
  const text = previousWorkflowNote(turno);
  assert.match(text, /\[A\] Run storica \(legacy\): draft/);
  assert.match(text, /\[AI2\] Seconda run \(second\): draft/);
  assert.match(text, /\[AI2R\] Riserva precedente/);
  assert.match(text, /\[AI-bis3\] Terza run precedente/);
  assert.doesNotMatch(text, /\(current\)|\(reserve\)|\(manual\)/);
});

test('a reset of only the checkpoint cannot reuse the earlier cycle archive', t => {
  const f = fixture(t);
  const first = f.start();
  const archivedCheckpoint = join(f.root, first.snapshotRoot, 'artifacts/fixture/turno.json');
  const archivedBytes = readFileSync(archivedCheckpoint, 'utf8');
  rmSync(join(f.root, 'artifacts/fixture/turno.json'));
  f.args.previous = null;
  assert.notEqual(f.start().snapshotRoot, first.snapshotRoot);
  const fresh = { ...f.previous, resetGeneration: 'fresh' };
  writeFileSync(join(f.root, 'artifacts/fixture/turno.json'), JSON.stringify(fresh));
  writeFileSync(join(f.root, 'client-docs/fixture/documento-operativo.md'), 'new cycle source');
  f.args.previous = fresh;
  assert.throws(f.start, error => error.name === 'IntakeConflict' && /archivio|snapshot/i.test(error.message));
  assert.equal(readFileSync(archivedCheckpoint, 'utf8'), archivedBytes);
  assert.equal(JSON.parse(readFileSync(join(f.root, 'artifacts/fixture/turno.json'))).resetGeneration, 'fresh');
});
