import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { convertToMarkdownSync, assertSameDocument } from '../src/intake/document-identity.mjs';
import { cartelle } from '../src/turno/cartelle.mjs';
import { validateIntakeSource } from '../src/intake/source-path.mjs';

const bytes = readFileSync(new URL('./fixtures/documents/oak-street-bakery.docx', import.meta.url));
const folder = 'Cliente - Fk3Qm8Zt2Lp9Wx4Rv7Nc';
const canonical = convertToMarkdownSync(bytes, 'original.docx').markdown;
for (const name of ['documento', 'documento.pdf', 'documento.bin', 'documento.txt']) {
  test(`content intake extracts DOCX independently of input name ${name}`, () => {
    assert.equal(convertToMarkdownSync(bytes, name).markdown, canonical);
    assert.equal(assertSameDocument({ bytes, fileName: name, intake: {
      markdownSha256: createHash('sha256').update(canonical).digest('hex'),
    } }), createHash('sha256').update(canonical).digest('hex'));
  });
}
test('content intake discovery keeps extensionless document with MIME information', () => {
  const [result] = cartelle([{ Path: `${folder}/documento`, Size: bytes.length,
    MimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ModTime: '2026-01-01T00:00:00Z', IsDir: false }]);
  assert.equal(result.stato, 'pronta');
  assert.deepEqual(result.documenti, ['documento']);
});
test('content intake discovery does not discard unknown MIME before byte inspection', () => {
  const [result] = cartelle([{ Path: `${folder}/documento`, Size: bytes.length,
    MimeType: 'application/octet-stream', ModTime: '2026-01-01T00:00:00Z', IsDir: false }]);
  assert.notEqual(result.stato, 'senza-documento');
});
test('content intake staging accepts a safe extensionless regular source', t => {
  const stage = mkdtempSync(join(tmpdir(), 'intake-content-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  writeFileSync(join(stage, 'documento'), bytes);
  assert.equal(validateIntakeSource({ stage, folderName: folder, fileName: 'documento' }).originalFile, 'documento');
});
test('content intake does not turn executable bytes into text by naming them .txt', () => {
  assert.throws(() => convertToMarkdownSync(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]), 'documento.txt'));
});
test('content intake plain UTF-8 is readable without an extension', () => {
  assert.equal(convertToMarkdownSync(Buffer.from('Documento operativo\n'), 'documento').markdown, 'Documento operativo\n');
});
