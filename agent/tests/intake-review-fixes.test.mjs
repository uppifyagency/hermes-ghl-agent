import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { convertToMarkdownSync, assertSameDocument } from '../src/intake/document-identity.mjs';
import { readInboxAuthorization } from '../src/intake/authorize-location.mjs';
import { stageIntakeSources } from '../src/intake/stage-sources.mjs';
import { prepareIntakeFiles } from '../src/intake/prepare-intake.mjs';
import { officeZip } from './helpers/intake-documents.mjs';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
test('review: declared ANSI RTF bytes use their declared codepage, not UTF-8', () => {
  const raw = Buffer.concat([Buffer.from('{\\rtf1\\ansi\\ansicpg1252 Documento operativo '), Buffer.from([0xe8]), Buffer.from('}')]);
  const escaped = Buffer.from("{\\rtf1\\ansi\\ansicpg1252 Documento operativo \\'e8}");
  const output = convertToMarkdownSync(raw, 'sorgente');
  assert.equal(output.markdown, 'Documento operativo è\n');
  assert.equal(output.markdown, convertToMarkdownSync(escaped, 'sorgente.txt').markdown);
});
test('review: exact legacy text proof precedes a new HTML parser refusal', () => {
  const bytes = Buffer.from('<html><body><p>Documento operativo\n');
  const receipt = { sourceSha256: sha(bytes), markdownSha256: sha(bytes) };
  assert.equal(assertSameDocument({ bytes, fileName: 'originale.txt', intake: receipt }), receipt.markdownSha256);
  assert.throws(() => assertSameDocument({ bytes, fileName: 'originale.txt', intake: { ...receipt, conversionPolicy: 'content-v1' } }));
  assert.throws(() => assertSameDocument({ bytes, fileName: 'NOTE.md', intake: receipt }));
  assert.throws(() => assertSameDocument({ bytes: Buffer.concat([bytes, Buffer.from('\n')]), fileName: 'originale.txt', intake: receipt }));
});
test('review: legacy retained local text stays readable to the authorization gate', t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-legacy-receipt-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bytes = Buffer.from('<html><body><p>Documento operativo\n');
  const directory = join(root, 'client-docs', 'cliente'), artifacts = join(root, 'artifacts', 'cliente');
  mkdirSync(directory, { recursive: true }); mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(directory, 'documento-operativo.txt'), bytes);
  writeFileSync(join(directory, 'documento-operativo.md'), bytes);
  const id = 'AcmeLoc0000000000002';
  const receipt = { slug: 'cliente', locationId: id, sourceStage: '01-da-implementare', remoteFolder: `Cliente - ${id}`,
    originalFile: 'originale.txt', sourceSha256: sha(bytes), markdownSha256: sha(bytes) };
  writeFileSync(join(artifacts, 'intake.json'), JSON.stringify(receipt));
  assert.equal(readInboxAuthorization(root, 'cliente', id).originalFile, 'originale.txt');
});
test('review: preserving a legacy rendering across a renamed DOCX keeps a verifiable receipt', async t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-legacy-upgrade-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const raw = Buffer.from('<html><body><p>Documento operativo\n'), id = 'AcmeLoc0000000000002';
  const directory = join(root, 'client-docs', 'cliente'), artifacts = join(root, 'artifacts', 'cliente');
  mkdirSync(directory, { recursive: true }); mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(directory, 'documento-operativo.txt'), raw); writeFileSync(join(directory, 'documento-operativo.md'), raw);
  const old = { slug: 'cliente', locationId: id, remoteFolder: `Cliente - ${id}`, originalFile: 'originale.txt',
    sourceStage: '01-da-implementare', sourceSha256: sha(raw), markdownSha256: sha(raw) };
  writeFileSync(join(artifacts, 'intake.json'), JSON.stringify(old));
  const incoming = await officeZip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>&lt;html&gt;&lt;body&gt;&lt;p&gt;Documento operativo</w:t></w:r></w:p></w:body></w:document>',
  });
  const converted = convertToMarkdownSync(incoming, 'nuovo.docx');
  assert.equal(converted.markdown, raw.toString());
  const sourceFile = join(root, 'nuovo.docx'), documentFile = join(root, 'incoming.md');
  writeFileSync(sourceFile, incoming); writeFileSync(documentFile, converted.markdown);
  prepareIntakeFiles({ root, sourceFile, documentFile, receipt: { ...old, originalFile: 'nuovo.docx', sourceSha256: sha(incoming) } });
  const saved = readInboxAuthorization(root, 'cliente', id);
  assert.equal(saved.originalFile, 'nuovo.docx');
  assert.equal(saved.sourceSha256, sha(raw));
  assert.equal(saved.conversionPolicy, 'legacy-text-v1');
  assert.equal(assertSameDocument({ bytes: incoming, fileName: 'nuovo.docx', intake: saved }), sha(raw));
});
for (const reverse of [false, true]) test(`review: planned source/note ancestor collisions refuse all writes, reverse=${reverse}`, t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-plan-conflict-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const content = { 'NOTE.md/source': Buffer.from('hello'), 'NOTE.md': Buffer.from('note') };
  const entries = Object.entries(content).map(([rel, bytes]) => ({ rel, size: bytes.length }));
  assert.throws(() => stageIntakeSources({ stage: root, folderName: 'Cliente', entries: reverse ? entries.reverse() : entries,
    read: name => content[name] }));
  assert.equal(existsSync(join(root, 'NOTE.md')), false);
});
