import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync, writeFileSync, linkSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { convertToMarkdownSync, DOCUMENT_LIMITS } from '../src/intake/document-identity.mjs';
import { officeZip, odt, pdf, doc } from './helpers/intake-documents.mjs';

const docx = readFileSync(new URL('./fixtures/documents/oak-street-bakery.docx', import.meta.url));
const formats = { docx, pdf: pdf(), doc: doc(), text: Buffer.from('Documento operativo\r\n'),
  rtf: Buffer.from('{\\rtf1\\ansi Documento operativo\\par}'), odt: await odt(), html: Buffer.from('<!DOCTYPE html><html><body><p>Documento operativo</p></body></html>') };
for (const [format, bytes] of Object.entries(formats)) {
  test(`byte converter: ${format} con nomi contraddittori produce lo stesso contenuto`, () => {
    const canonical = convertToMarkdownSync(bytes, 'documento');
    assert.equal(canonical.format, format);
    assert.match(canonical.markdown, /Documento operativo|Oak Street/i);
    for (const name of ['documento.pdf', 'documento.bin', 'documento.txt', 'DOCUMENTO.DOCX', 'nested/documento.md']) {
      assert.deepEqual(convertToMarkdownSync(bytes, name), canonical);
    }
  });
}
test('testo: UTF-8 BOM e newline storici, UTF-16 BOM in entrambi gli ordini', () => {
  const utf8 = Buffer.from('\uFEFFtesto\r\n');
  assert.equal(convertToMarkdownSync(utf8, 'file').markdown, utf8.toString());
  const le = Buffer.from('\uFEFFtesto\r\n', 'utf16le');
  const be = Buffer.from(le).swap16();
  for (const bytes of [le, be]) assert.equal(convertToMarkdownSync(bytes, 'file').markdown, 'testo\r\n');
  assert.throws(() => convertToMarkdownSync(Buffer.from([0xc0, 0xaf]), 'file.txt'), /UTF-8|encoded|supportato/i);
});
test('testo: prefissi stampabili PK e MZ non bastano a dichiarare un binario', () => {
  for (const text of ['PK documento operativo\n', 'MZ documento operativo\n']) {
    assert.equal(convertToMarkdownSync(Buffer.from(text), 'source').markdown, text);
  }
  const executable = Buffer.alloc(128); executable.write('MZ'); executable.writeUInt32LE(64, 60); executable.write('PE\x00\x00', 64);
  assert.throws(() => convertToMarkdownSync(executable, 'source.txt'), /eseguibile/);
});
test('binari e documenti bloccati hanno diagnosi esplicita indipendente dal nome', async () => {
  for (const bytes of [Buffer.from([0x7f, 69, 76, 70]), Buffer.from('MZ\x00header'), await officeZip({ 'file.bin': 'file' })]) {
    assert.throws(() => convertToMarkdownSync(bytes, 'file.txt'), /binario|ZIP|supportato/i);
  }
  assert.throws(() => convertToMarkdownSync(Buffer.from('89504e470d0a1a0a', 'hex'), 'file'), /OCR/);
  assert.throws(() => convertToMarkdownSync(pdf(''), 'file'), /OCR/);
  assert.throws(() => convertToMarkdownSync(docx.subarray(0, -10), 'file'), /ZIP/);
  assert.throws(() => convertToMarkdownSync(Buffer.from('{\\rtf1 non chiuso'), 'file'), /RTF/);
  assert.throws(() => convertToMarkdownSync(Buffer.from('<html><body>non chiuso'), 'file'), /HTML/);
  assert.throws(() => convertToMarkdownSync(Buffer.alloc(DOCUMENT_LIMITS.source + 1), 'file'), /limite/i);
});
test('ZIP: traversal, XML malformato, DTD, macro e decompressione limitata', async () => {
  const cases = [
    [{ '../bad.xml': '<a/>' }, /Percorso/],
    [{ 'bad.xml': '<a><b></a>' }, /XML/],
    [{ 'bad.xml': '<!DOCTYPE a [<!ENTITY b SYSTEM "file:///etc/passwd">]><a>&b;</a>' }, /DTD/],
    [{ 'word/vbaProject.bin': 'macro' }, /Macro/],
    [{ 'large': Buffer.alloc(DOCUMENT_LIMITS.source + 1, 65) }, /decompressione/i],
  ];
  for (const [parts, pattern] of cases) {
    const bytes = await officeZip(parts);
    assert.throws(() => convertToMarkdownSync(bytes, 'file'), pattern);
  }
});
test('CLI: nessuna scrittura sugli alias input/output, anche hardlink', t => {
  const stage = mkdtempSync(join(tmpdir(), 'intake-cli-content-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  const input = join(stage, 'source');
  writeFileSync(input, formats.text);
  const alias = join(stage, 'alias.md'); linkSync(input, alias);
  for (const output of [input, alias]) {
    const r = spawnSync(process.execPath, ['scripts/docx2md.mjs', input, output], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.deepEqual(readFileSync(input), formats.text);
  }
  const target = join(stage, 'new.md');
  const r = spawnSync(process.execPath, ['scripts/docx2md.mjs', input, target], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.equal(existsSync(target), true);
});
