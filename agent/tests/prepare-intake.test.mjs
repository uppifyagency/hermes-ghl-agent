import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, rmSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { prepareIntakeFiles } from '../src/intake/prepare-intake.mjs';
import { convertToMarkdownSync } from '../src/intake/document-identity.mjs';
const SOURCE = readFileSync(new URL('./fixtures/documents/oak-street-bakery.docx', import.meta.url));
const UPDATED = readFileSync(new URL('./fixtures/documents/acme-sailing.docx', import.meta.url));
const THIRD = readFileSync(new URL('./fixtures/documents/test-location.docx', import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');

const ID = 'Fk3Qm8Zt2Lp9Wx4Rv7Nc';
const receipt = { slug: 'oak-street-bakery', locationId: ID, remoteFolder: `oak street bakery-${ID}`, originalFile: `docTecnico-Oak Street Bakery-${ID}.docx`, sourceSha256: 'fixture', markdownSha256: 'fixture' };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-intake-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'stage'));
  const sourceFile = join(root, 'stage', receipt.originalFile);
  const documentFile = join(root, 'stage', 'documento-operativo.md');
  const markdown = convertToMarkdownSync(SOURCE, receipt.originalFile).markdown;
  writeFileSync(sourceFile, SOURCE);
  writeFileSync(documentFile, markdown);
  return { root, sourceFile, documentFile, receipt: { ...receipt, sourceSha256: digest(SOURCE), markdownSha256: digest(markdown) } };
}

test('prepare intake: spazi e maiuscole remoti restano verbatim, file locali normalizzati', t => {
  const args = fixture(t);
  const result = prepareIntakeFiles(args);
  assert.deepEqual(readFileSync(result.sourceFile), SOURCE);
  assert.equal(readFileSync(result.documentFile, 'utf8'), convertToMarkdownSync(SOURCE, receipt.originalFile).markdown);
  assert.equal(JSON.parse(readFileSync(result.intakeFile, 'utf8')).remoteFolder, receipt.remoteFolder);
  assert.ok(result.sourceFile.endsWith('oak-street-bakery/documento-operativo.docx'));
  assert.deepEqual(prepareIntakeFiles(args), result);
});

test('prepare intake: binding preesistente diverso blocca senza sovrascrivere', t => {
  const args = fixture(t);
  prepareIntakeFiles(args);
  assert.throws(() => prepareIntakeFiles({ ...args, receipt: { ...args.receipt, locationId: 'TESTLOC0000000000001' } }), /collisione/i);
});

test('prepare intake: rinomina remota dello stesso sorgente conserva la storia', t => {
  const args = fixture(t);
  prepareIntakeFiles({ ...args, receipt: { ...args.receipt } });
  const result = prepareIntakeFiles({ ...args, receipt: { ...args.receipt, remoteFolder: 'oak-street-bakery' } });
  const saved = JSON.parse(readFileSync(result.intakeFile, 'utf8'));
  assert.equal(saved.remoteFolder, 'oak-street-bakery');
  assert.deepEqual(saved.remoteFolderHistory, [receipt.remoteFolder]);
});

test('prepare intake: stessa location e documento nuovo diventa una revisione, non un blocco', t => {
  const args = fixture(t);
  const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex');
  args.receipt = { ...receipt, sourceSha256: hash(args.sourceFile), markdownSha256: hash(args.documentFile) };
  const before = prepareIntakeFiles(args);
  const previousSource = readFileSync(before.sourceFile);
  const previousDocument = readFileSync(before.documentFile);
  const previousReceipt = readFileSync(before.intakeFile);
  writeFileSync(args.sourceFile, UPDATED);
  writeFileSync(args.documentFile, convertToMarkdownSync(UPDATED, receipt.originalFile).markdown);
  const result = prepareIntakeFiles({ ...args, receipt: { ...args.receipt, remoteFolder: 'oak-street-bakery', sourceSha256: hash(args.sourceFile), markdownSha256: hash(args.documentFile) } });
  assert.equal(result.revised, true);
  const saved = JSON.parse(readFileSync(result.intakeFile));
  const [revision] = saved.revisions;
  assert.equal(revision.previousSourceSha256, args.receipt.sourceSha256);
  const snapshot = join(args.root, revision.snapshotDirectory);
  assert.deepEqual(readFileSync(join(snapshot, 'documento-operativo.docx')), previousSource);
  assert.deepEqual(readFileSync(join(snapshot, 'documento-operativo.md')), previousDocument);
  assert.deepEqual(readFileSync(join(snapshot, 'intake.json')), previousReceipt);
  assert.deepEqual(readFileSync(result.sourceFile), UPDATED);
  assert.deepEqual(saved.remoteFolderHistory, [receipt.remoteFolder]);
});

test('prepare intake: documento nuovo su una location diversa blocca', t => {
  const args = fixture(t);
  prepareIntakeFiles(args);
  const markdown = convertToMarkdownSync(UPDATED, receipt.originalFile).markdown;
  writeFileSync(args.sourceFile, UPDATED); writeFileSync(args.documentFile, markdown);
  assert.throws(() => prepareIntakeFiles({ ...args, receipt: { ...args.receipt, locationId: 'TESTLOC0000000000001',
    sourceSha256: digest(UPDATED), markdownSha256: digest(markdown) } }), /location diversa/i);
});

test('prepare intake: documento preesistente diverso viene conservato prima di essere sostituito', t => {
  const args = fixture(t);
  mkdirSync(join(args.root, 'client-docs', 'oak-street-bakery'), { recursive: true });
  const target = join(args.root, 'client-docs', 'oak-street-bakery', 'documento-operativo.docx');
  writeFileSync(target, 'different existing document');
  const result = prepareIntakeFiles(args);
  assert.equal(result.unattributed.length, 1);
  assert.equal(readFileSync(join(args.root, result.unattributed[0]), 'utf8'), 'different existing document');
  assert.match(result.unattributed[0], /revisioni\/senza-ricevuta\/[0-9a-f]{12}-documento-operativo\.docx$/);
  assert.deepEqual(readFileSync(target), SOURCE);
  assert.deepEqual(JSON.parse(readFileSync(result.intakeFile, 'utf8')).senzaRicevuta.map(v => v.file), result.unattributed);
});

test('prepare intake: una copia senza ricevuta che non coincide blocca senza sovrascrivere', t => {
  const args = fixture(t);
  const directory = join(args.root, 'client-docs', 'oak-street-bakery');
  mkdirSync(join(directory, 'revisioni', 'senza-ricevuta'), { recursive: true });
  const target = join(directory, 'documento-operativo.docx');
  writeFileSync(target, 'different existing document');
  writeFileSync(join(directory, 'revisioni', 'senza-ricevuta', `${digest('different existing document').slice(0, 12)}-documento-operativo.docx`), 'altro');
  assert.throws(() => prepareIntakeFiles(args), /senza ricevuta non provata.*Non sovrascrivo/);
  assert.equal(readFileSync(target, 'utf8'), 'different existing document');
  assert.ok(!existsSync(join(args.root, 'artifacts', 'oak-street-bakery', 'intake.json')));
});

test('prepare intake: symlink locale bloccato prima di ogni scrittura', t => {
  const args = fixture(t);
  mkdirSync(join(args.root, 'client-docs'));
  symlinkSync(join(args.root, 'stage'), join(args.root, 'client-docs', 'oak-street-bakery'));
  assert.throws(() => prepareIntakeFiles(args), /symlink/i);
});

/** Il tentativo con `bytes` muore dopo i file nuovi e prima di intake.json: la cartella artifacts non si scrive. */
function revisioneMorta(args, bytes) {
  const markdown = convertToMarkdownSync(bytes, receipt.originalFile).markdown;
  writeFileSync(args.sourceFile, bytes); writeFileSync(args.documentFile, markdown);
  const request = { ...args.receipt, sourceSha256: digest(bytes), markdownSha256: digest(markdown) };
  const artifacts = join(args.root, 'artifacts', 'oak-street-bakery');
  chmodSync(artifacts, 0o500);
  try { assert.throws(() => prepareIntakeFiles({ ...args, receipt: { ...request } }), /EACCES/); }
  finally { chmodSync(artifacts, 0o700); }
  return request;
}
const fotografia = root => ['client-docs/oak-street-bakery/documento-operativo.docx', 'client-docs/oak-street-bakery/documento-operativo.md', 'artifacts/oak-street-bakery/intake.json']
  .map(file => digest(readFileSync(join(root, file))));

test('prepare intake: un tentativo morto fra i file nuovi e la ricevuta si completa in avanti al ritentativo', t => {
  const args = fixture(t);
  const first = prepareIntakeFiles(args);
  const previousReceipt = readFileSync(first.intakeFile);
  const previousDocument = readFileSync(first.documentFile);
  const request = revisioneMorta(args, UPDATED);
  assert.deepEqual(readFileSync(first.sourceFile), UPDATED, 'the dead attempt left the new source with the old receipt');
  assert.deepEqual(readFileSync(first.intakeFile), previousReceipt);

  const result = prepareIntakeFiles({ ...args, receipt: { ...request } });
  assert.equal(result.revised, true);
  const saved = JSON.parse(readFileSync(result.intakeFile, 'utf8'));
  assert.deepEqual([saved.sourceSha256, saved.markdownSha256], [request.sourceSha256, request.markdownSha256]);
  assert.equal(saved.revisions.length, 1);
  const snapshot = join(args.root, saved.revisions[0].snapshotDirectory);
  assert.deepEqual(readFileSync(join(snapshot, 'documento-operativo.docx')), SOURCE, 'the old revision is kept');
  assert.deepEqual(readFileSync(join(snapshot, 'documento-operativo.md')), previousDocument);
  assert.deepEqual(readFileSync(join(snapshot, 'intake.json')), previousReceipt);
  assert.deepEqual(readFileSync(result.sourceFile), UPDATED);
  const completed = readFileSync(result.intakeFile);
  assert.equal(prepareIntakeFiles({ ...args, receipt: { ...request } }).revised, false);
  assert.deepEqual(readFileSync(result.intakeFile), completed, 'the completed revision is stable');
});

for (const [versione, incoming] of [['terza fonte', THIRD], ['ritorno ad A', SOURCE]]) {
  test(`prepare intake: una revisione B interrotta conserva B e riparte con ${versione}`, t => {
    const args = fixture(t);
    const a = prepareIntakeFiles(args);
    const ricevutaA = readFileSync(a.intakeFile);
    const richiestaB = revisioneMorta(args, UPDATED);
    const mdB = readFileSync(a.documentFile);
    const markdown = convertToMarkdownSync(incoming, receipt.originalFile).markdown;
    writeFileSync(args.sourceFile, incoming);
    writeFileSync(args.documentFile, markdown);
    const richiesta = { ...args.receipt, sourceSha256: digest(incoming), markdownSha256: digest(markdown) };
    const risultato = prepareIntakeFiles({ ...args, receipt: { ...richiesta } });
    assert.deepEqual(readFileSync(risultato.sourceFile), incoming);
    assert.equal(readFileSync(risultato.documentFile, 'utf8'), markdown);
    const salvata = JSON.parse(readFileSync(risultato.intakeFile));
    assert.equal(salvata.sourceSha256, richiesta.sourceSha256);
    const scarti = salvata.senzaRicevuta.map(f => readFileSync(join(args.root, f.file)));
    assert.ok(scarti.some(buf => digest(buf) === richiestaB.sourceSha256));
    assert.ok(scarti.some(buf => buf.equals(mdB)));
    const vecchia = join(args.root, 'client-docs/oak-street-bakery/revisioni', digest(SOURCE).slice(0,12));
    assert.deepEqual(readFileSync(join(vecchia, 'intake.json')), ricevutaA);
    const prima = fotografia(args.root);
    prepareIntakeFiles({ ...args, receipt: { ...richiesta } });
    assert.deepEqual(fotografia(args.root), prima);
    if (versione === 'ritorno ad A') {
      writeFileSync(args.sourceFile, THIRD);
      const c = convertToMarkdownSync(THIRD, receipt.originalFile).markdown;
      writeFileSync(args.documentFile, c);
      const revisione = prepareIntakeFiles({ ...args, receipt: { ...richiesta, sourceSha256: digest(THIRD), markdownSha256: digest(c) } });
      assert.deepEqual(readFileSync(revisione.sourceFile), THIRD);
      assert.deepEqual(readFileSync(join(vecchia, 'intake.json')), ricevutaA);
    }
  });
}
