import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { stageIntakeSources } from '../src/intake/stage-sources.mjs';
import { prepareIntakeFiles, readRetainedIntakeSource } from '../src/intake/prepare-intake.mjs';
import { readInboxAuthorization } from '../src/intake/authorize-location.mjs';
import { cartelle } from '../src/turno/cartelle.mjs';
import { convertToMarkdownSync, assertSameDocument, DOCUMENT_LIMITS } from '../src/intake/document-identity.mjs';
import { doc, odt, pdf } from './helpers/intake-documents.mjs';
const id = 'AcmeLoc0000000000002', folderName = `Cliente - ${id}`;
const sha = value => createHash('sha256').update(value).digest('hex');
const docx = readFileSync(new URL('./fixtures/documents/oak-street-bakery.docx', import.meta.url));
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'intake-staging-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'stage'); mkdirSync(stage);
  return { root, stage };
}
function stageFiles(stage, contents, overrides = {}) {
  const entries = Object.entries(contents).map(([rel, bytes]) => ({ rel, size: bytes.length, ...overrides }));
  return stageIntakeSources({ stage, folderName, entries, read: name => contents[name] });
}
test('staging: byte authority, known attachments and all candidates before cardinality', t => {
  const { stage } = fixture(t);
  const result = stageFiles(stage, { documento: docx, 'foto.docx': Buffer.from('89504e470d0a1a0a', 'hex'), 'NOTE.md': Buffer.from('nota') });
  assert.equal(result.originalFile, 'documento'); assert.equal(result.conversion.format, 'docx');
  assert.equal(result.diagnostics.length, 1);
  for (const other of [Buffer.from('seconda fonte'), docx.subarray(0, -10)]) {
    assert.throws(() => stageFiles(stage, { documento: docx, secondo: other }), /pi[uù].*document|ambigui/i);
  }
  assert.throws(() => stageFiles(stage, { documento: docx, secondo: Buffer.from([0, 1, 2]) }), /supportato|binari/i);
});
test('staging: no writes/reads when metadata is unsafe or exceeds budgets; actual bytes bounded', t => {
  const { stage } = fixture(t);
  let reads = 0;
  for (const entries of [[{ rel: '../escape', size: 2 }], [{ rel: 'a', size: DOCUMENT_LIMITS.source + 1 }],
    Array.from({ length: DOCUMENT_LIMITS.files + 1 }, (_, i) => ({ rel: `a${i}`, size: 1 })), [{ rel: 'a', size: -1 }],
    [{ rel: 'a', size: 1 }, { rel: 'a', size: 1 }]]) {
    assert.throws(() => stageIntakeSources({ stage, folderName, entries, read: () => { reads++; return Buffer.from('a'); } }));
  }
  assert.equal(reads, 0);
  assert.throws(() => stageFiles(stage, { a: Buffer.alloc(DOCUMENT_LIMITS.source + 1, 65) }, { size: 1 }), /limite/i);
  assert.equal(existsSync(join(stage, 'a')), false);
});
const families = { docx, pdf: pdf(), doc: doc(), text: Buffer.from('PK Documento operativo\n'),
  rtf: Buffer.from('{\\rtf1 Documento operativo}'), odt: await odt(), html: Buffer.from('<html><body><p>Documento operativo</p></body></html>') };
for (const [format, bytes] of Object.entries(families)) for (const originalFile of ['documento', 'documento.txt', 'nested/documento-operativo.md']) test(`intake completo ${format}/${originalFile}: discovery, staging, receipt, local authorization, reread`, t => {
  const { root, stage } = fixture(t);
  const [candidate] = cartelle([{ Path: `${folderName}/${originalFile}`, Size: bytes.length, ModTime: '2026-01-01T00:00:00Z', MimeType: 'wrong/mime' }]);
  assert.equal(candidate.stato, 'pronta');
  const selected = stageFiles(stage, { [originalFile]: bytes, 'NOTE.md': Buffer.from('Nota separata') });
  const documentFile = join(root, 'converted.md'); writeFileSync(documentFile, selected.conversion.markdown);
  const receipt = { slug: 'cliente', locationId: id, remoteFolder: folderName, originalFile,
    sourceStage: '01-da-implementare', sourceSha256: sha(bytes), markdownSha256: sha(selected.conversion.markdown) };
  const prepared = prepareIntakeFiles({ root, receipt, sourceFile: selected.sourceFile, documentFile, noteFile: selected.noteFile });
  assert.equal(readFileSync(selected.sourceFile).equals(bytes), true);
  assert.notEqual(prepared.sourceFile, prepared.documentFile);
  assert.deepEqual(readFileSync(prepared.sourceFile), bytes);
  assert.equal(readFileSync(join(root, 'client-docs', 'cliente', 'NOTE.md'), 'utf8'), 'Nota separata');
  const saved = readInboxAuthorization(root, 'cliente', id);
  assert.equal(saved.originalFile, originalFile); assert.equal(saved.sourceFormat, format);
  assert.equal(assertSameDocument({ bytes, fileName: originalFile, intake: saved }), receipt.markdownSha256);
  assert.equal(readRetainedIntakeSource(root, saved).format, format);
});

test('legacy receipt locator proves bytes, then separates a historical raw .md collision', t => {
  const { root, stage } = fixture(t);
  const bytes = Buffer.from('# Documento operativo\n');
  const sourceFile = join(stage, 'fonte'), documentFile = join(root, 'converted.md');
  writeFileSync(sourceFile, bytes); writeFileSync(documentFile, bytes);
  const receipt = { slug: 'cliente', locationId: id, remoteFolder: folderName, originalFile: 'source.md',
    sourceStage: '01-da-implementare', sourceSha256: sha(bytes), markdownSha256: sha(bytes) };
  const first = prepareIntakeFiles({ root, receipt: { ...receipt }, sourceFile, documentFile });
  rmSync(first.sourceFile);
  writeFileSync(first.intakeFile, JSON.stringify(receipt));
  assert.equal(readInboxAuthorization(root, 'cliente', id).sourceSha256, sha(bytes));
  const next = prepareIntakeFiles({ root, receipt: { ...receipt, originalFile: 'source' }, sourceFile, documentFile });
  assert.notEqual(next.sourceFile, next.documentFile);
  assert.deepEqual(readFileSync(next.sourceFile), bytes);
  assert.equal(readInboxAuthorization(root, 'cliente', id).sourceFormat, 'text');
  const tampered = JSON.parse(readFileSync(next.intakeFile)); tampered.sourceFormat = 'docx';
  writeFileSync(next.intakeFile, JSON.stringify(tampered));
  assert.throws(() => readInboxAuthorization(root, 'cliente', id), /Formato/);
});

test('legacy wrong suffix only locates; changed local source never gains a fresh receipt', t => {
  const { root, stage } = fixture(t);
  const bytes = Buffer.from('Documento operativo\n');
  const sourceFile = join(stage, 'fonte'), documentFile = join(root, 'converted.md');
  writeFileSync(sourceFile, bytes); writeFileSync(documentFile, bytes);
  const receipt = { slug: 'cliente', locationId: id, remoteFolder: folderName, originalFile: 'old.docx',
    sourceStage: '01-da-implementare', sourceSha256: sha(bytes), markdownSha256: sha(bytes) };
  const prepared = prepareIntakeFiles({ root, receipt: { ...receipt }, sourceFile, documentFile });
  const old = join(root, 'client-docs', 'cliente', 'documento-operativo.docx');
  renameSync(prepared.sourceFile, old); writeFileSync(prepared.intakeFile, JSON.stringify(receipt));
  assert.equal(readInboxAuthorization(root, 'cliente', id).sourceSha256, sha(bytes));
  writeFileSync(old, 'modifica locale');
  const before = readFileSync(prepared.intakeFile);
  assert.throws(() => prepareIntakeFiles({ root, receipt: { ...receipt }, sourceFile, documentFile }), /Fonte intake cambiata/);
  assert.deepEqual(readFileSync(prepared.intakeFile), before);
});

test('cross-format revision preserves an unrelated canonical target before overwriting it', t => {
  const { root, stage } = fixture(t);
  const sourceFile = join(stage, 'source'), documentFile = join(root, 'converted.md');
  const prepare = bytes => {
    const conversion = convertToMarkdownSync(bytes, 'source');
    writeFileSync(sourceFile, bytes); writeFileSync(documentFile, conversion.markdown);
    return prepareIntakeFiles({ root, receipt: { slug: 'cliente', locationId: id, remoteFolder: folderName, originalFile: 'source',
      sourceSha256: sha(bytes), markdownSha256: sha(conversion.markdown) }, sourceFile, documentFile });
  };
  prepare(pdf());
  const other = join(root, 'client-docs', 'cliente', 'documento-operativo.txt'); writeFileSync(other, 'manuale');
  const second = prepare(Buffer.from('Nuovo documento\n'));
  assert.equal(second.revised, true);
  assert.deepEqual(second.unattributed.map(file => readFileSync(join(root, file), 'utf8')), ['manuale']);
  assert.equal(readFileSync(other, 'utf8'), 'Nuovo documento\n');
});
test('cross-format revisions snapshot the actual previous source and preserve it for equal Markdown', t => {
  const { root, stage } = fixture(t);
  const originalFile = 'fonte';
  const sourceFile = join(stage, originalFile), documentFile = join(root, 'converted.md');
  const prepare = bytes => {
    const converted = convertToMarkdownSync(bytes, originalFile);
    writeFileSync(sourceFile, bytes); writeFileSync(documentFile, converted.markdown);
    const receipt = { slug: 'cliente', locationId: id, remoteFolder: folderName, originalFile,
      sourceStage: '01-da-implementare', sourceSha256: sha(bytes), markdownSha256: sha(converted.markdown) };
    return prepareIntakeFiles({ root, receipt, sourceFile, documentFile });
  };
  const first = prepare(pdf());
  const same = prepare(Buffer.from('Documento operativo\n'));
  assert.equal(same.sourceFile, first.sourceFile); assert.deepEqual(readFileSync(same.sourceFile), pdf());
  const next = prepare(Buffer.from('Contenuto nuovo\n'));
  const receipt = JSON.parse(readFileSync(next.intakeFile));
  const snapshot = join(root, receipt.revisions[0].snapshotDirectory);
  assert.deepEqual(readFileSync(join(snapshot, 'documento-operativo.pdf')), pdf());
  assert.equal(existsSync(first.sourceFile), false);
  assert.equal(readInboxAuthorization(root, 'cliente', id).sourceFormat, 'text');
});
