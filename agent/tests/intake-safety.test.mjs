import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync, symlinkSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { convertToMarkdownSync, assertSameDocument, markdownSha256, DOCUMENT_LIMITS } from '../src/intake/document-identity.mjs';
import { stageIntakeSources } from '../src/intake/stage-sources.mjs';
import { officeZip, odt, pdf, doc } from './helpers/intake-documents.mjs';

test('Office: cifratura, macro e compound non Word non diventano testo', async () => {
  assert.throws(() => convertToMarkdownSync(pdf('Documento operativo', true), 'source'), /cifrat/i);
  const encryptedDoc = doc(); encryptedDoc.writeUInt16LE(0x100, 512 + 10);
  assert.throws(() => convertToMarkdownSync(encryptedDoc, 'source'), /cifrat/i);
  const nonWord = doc();
  const dir = 17 * 512 + 128;
  nonWord.fill(0, dir, dir + 64); nonWord.write('Workbook', dir, 'utf16le'); nonWord.writeUInt16LE(18, dir + 64);
  assert.throws(() => convertToMarkdownSync(nonWord, 'source.txt'), /non Word/);
  const archive = await JSZip.loadAsync(await odt());
  archive.file('META-INF/manifest.xml', '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:encryption-data/></manifest:manifest>');
  const encryptedOdt = await archive.generateAsync({ type: 'nodebuffer' });
  assert.throws(() => convertToMarkdownSync(encryptedOdt, 'source'), /cifrat/i);
  archive.file('META-INF/manifest.xml', '<manifest/>'); archive.file('Scripts/macro.py', 'print(1)');
  const macro = await archive.generateAsync({ type: 'nodebuffer' });
  assert.throws(() => convertToMarkdownSync(macro, 'source'), /Macro/);
});
test('ZIP: duplicate paths, CRC and entry-count limits are enforced before extraction', async () => {
  const zip = await officeZip({ 'a.xml': '<a/>', 'b.xml': '<b/>' });
  const duplicate = Buffer.from(zip);
  for (let i = 0; i < duplicate.length - 5; i++) if (duplicate.subarray(i, i + 5).toString() === 'b.xml') duplicate.write('a.xml', i);
  assert.throws(() => convertToMarkdownSync(duplicate, 'file'), /duplicata/);
  const corrupt = Buffer.from(zip);
  const index = corrupt.indexOf(Buffer.from('504b0102', 'hex'));
  corrupt.writeUInt32LE(0, index + 16);
  assert.throws(() => convertToMarkdownSync(corrupt, 'file'), /ZIP|CRC/);
  const many = await officeZip(Object.fromEntries(Array.from({ length: DOCUMENT_LIMITS.entries + 1 }, (_, i) => [`entry${i}`, ''])));
  assert.throws(() => convertToMarkdownSync(many, 'file'), /numero entry/i);
  assert.throws(() => convertToMarkdownSync(Buffer.alloc(DOCUMENT_LIMITS.output + 1, 65), 'file'), /output/i);
});
test('staging: nested symlink cannot write outside capture root', t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-effect-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'stage'), outside = join(root, 'outside');
  mkdirSync(stage); mkdirSync(outside); symlinkSync(outside, join(stage, 'nested'));
  assert.throws(() => stageIntakeSources({ stage, folderName: 'cliente', entries: [{ rel: 'nested/source', size: 5 }], read: () => Buffer.from('testo') }), /symlink/i);
  assert.equal(existsSync(join(outside, 'source')), false);
});
test('staging refuses a symlink in an ancestor of the root before any write', t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-root-link-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'real')); mkdirSync(join(root, 'real', 'stage'));
  symlinkSync(join(root, 'real'), join(root, 'link'));
  assert.throws(() => stageIntakeSources({ stage: join(root, 'link', 'stage'), folderName: 'cliente',
    entries: [{ rel: 'source', size: 5 }], read: () => Buffer.from('testo') }), /symlink/i);
  assert.equal(existsSync(join(root, 'real', 'stage', 'source')), false);
});
test('parser effects: external file/HTTP references do not read canaries or fetch', { skip: process.platform !== 'linux' }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-canary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const marker = 'CANARY_PRIVATE_CONTENT_9157';
  const local = join(root, 'private.txt'); writeFileSync(local, marker);
  const server = new Worker(`const { parentPort } = require('node:worker_threads');
    const http = require('node:http');
    http.createServer((req,res) => { parentPort.postMessage('REQUEST'); res.end('${marker}'); }).listen(0, '127.0.0.1', function() { parentPort.postMessage(this.address().port); });`, { eval: true });
  t.after(() => server.terminate());
  const [port] = await once(server, 'message'); let requests = 0;
  server.on('message', () => requests++);
  const url = `http://127.0.0.1:${port}/private`;
  const html = Buffer.from(`<html><body><p>Documento operativo</p><img src="file://${local}"><img src="${url}"><iframe src="${url}"></iframe><script src="${url}"></script></body></html>`);
  const rtf = Buffer.from(`{\\rtf1 Documento operativo {\\field{\\*\\fldinst INCLUDETEXT "${local}"}}}`);
  const docx = await officeZip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="image" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="file://${local}" TargetMode="External"/><Relationship Id="remote" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${url}" TargetMode="External"/></Relationships>`,
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:v="urn:schemas-microsoft-com:vml"><w:body><w:p><w:r><w:t>Documento operativo</w:t></w:r><w:r><w:pict><v:imagedata r:id="image"/></w:pict></w:r><w:r><w:pict><v:imagedata r:id="remote"/></w:pict></w:r></w:p></w:body></w:document>',
  });
  const zip = await JSZip.loadAsync(await odt());
  zip.file('content.xml', `<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p>Documento operativo</text:p><text:section text:name="external"><text:section-source xlink:href="file://${local}"/></text:section></office:text></office:body></office:document-content>`);
  const inputs = [html, rtf, docx, await zip.generateAsync({ type: 'nodebuffer' })];
  const sources = [];
  for (const [index, bytes] of inputs.entries()) {
    const source = join(root, `reference-${index}`); writeFileSync(source, bytes); sources.push(source);
    const result = convertToMarkdownSync(bytes, 'source');
    assert.match(result.markdown, /Documento operativo/);
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
  const audit = spawnSync('python3', [fileURLToPath(new URL('./helpers/file-access-audit.py', import.meta.url))], {
    input: JSON.stringify({ canary: local, sources, node: process.execPath,
      root: fileURLToPath(new URL('../', import.meta.url)), cli: fileURLToPath(new URL('../scripts/docx2md.mjs', import.meta.url)) }),
    encoding: 'utf8', timeout: 90_000,
  });
  assert.equal(audit.status, 0, audit.stderr);
  const observed = JSON.parse(audit.stdout);
  assert.ok(observed.positive.opens > 0 && observed.positive.accesses > 0);
  assert.deepEqual(observed.cases.map(({ opens, accesses }) => [opens, accesses]), [[0, 0], [0, 0], [0, 0], [0, 0]]);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(requests, 0);
  assert.equal(readFileSync(local, 'utf8'), marker);
});
test('historical text rendering is accepted only for its exact original bytes', () => {
  const bytes = Buffer.from('<html><body><p>Documento operativo</p></body></html>');
  const intake = { sourceSha256: markdownSha256(bytes), markdownSha256: markdownSha256(bytes.toString()) };
  assert.equal(assertSameDocument({ bytes, fileName: 'old.txt', intake }), intake.markdownSha256);
  assert.throws(() => assertSameDocument({ bytes: Buffer.from(bytes.toString() + '\n'), fileName: 'old.txt', intake }), /diverso/);
  assert.throws(() => assertSameDocument({ bytes, fileName: 'old.txt', intake: { ...intake, conversionPolicy: 'content-v1' } }), /diverso/);
  assert.throws(() => convertToMarkdownSync(pdf('').subarray(0, -8), 'source'), /PDF/);
});

test('converter timeout terminates parser descendants as well as its direct child', { skip: process.platform !== 'linux' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-timeout-'));
  const pidFile = join(root, 'pid');
  const previousPath = process.env.PATH, previousPid = process.env.INTAKE_CHILD_PID;
  t.after(() => {
    process.env.PATH = previousPath;
    if (previousPid === undefined) delete process.env.INTAKE_CHILD_PID; else process.env.INTAKE_CHILD_PID = previousPid;
    if (existsSync(pidFile)) { try { process.kill(Number(readFileSync(pidFile)), 'SIGKILL'); } catch {} }
    rmSync(root, { recursive: true, force: true });
  });
  const program = join(root, 'pandoc');
  writeFileSync(program, '#!/bin/sh\nsleep 60 &\necho $! > "$INTAKE_CHILD_PID"\nwait\n'); chmodSync(program, 0o700);
  process.env.PATH = `${root}:${previousPath}`; process.env.INTAKE_CHILD_PID = pidFile;
  const before = Date.now();
  assert.throws(() => convertToMarkdownSync(Buffer.from('<html><p>testo</p></html>'), 'source'), /ETIMEDOUT|risorse|limite/i);
  assert.ok(Date.now() - before < DOCUMENT_LIMITS.timeout + 5000);
  const pid = Number(readFileSync(pidFile));
  const stat = `/proc/${pid}/stat`;
  if (existsSync(stat)) assert.equal(readFileSync(stat, 'utf8').split(') ')[1][0], 'Z', 'a sleeping descendant survived conversion failure');
});

test('native readers have enforced address-space and output limits', { skip: process.platform !== 'linux' }, t => {
  const root = mkdtempSync(join(tmpdir(), 'intake-memory-'));
  const previousPath = process.env.PATH;
  t.after(() => { process.env.PATH = previousPath; rmSync(root, { recursive: true, force: true }); });
  const program = join(root, 'pandoc');
  process.env.PATH = `${root}:${previousPath}`;
  for (const [code, pattern] of [['bytearray(2147483648)', /MemoryError/], ['import sys; sys.stdout.write("x"*16777216)', /ENOBUFS|output|limite/i]]) {
    writeFileSync(program, `#!/bin/sh\nexec python3 -c '${code}'\n`); chmodSync(program, 0o700);
    assert.throws(() => convertToMarkdownSync(Buffer.from('<html><p>testo</p></html>'), 'source'), pattern);
  }
});
