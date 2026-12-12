import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { cartelle } from '../src/turno/cartelle.mjs';
import { assertSameDocument, convertToMarkdownSync } from '../src/intake/document-identity.mjs';
import { transitionIntakeDrive } from '../src/intake/drive-transition.mjs';
import { prepareIntakeFiles } from '../src/intake/prepare-intake.mjs';
import { validateIntakeSource } from '../src/intake/source-path.mjs';
import { verificaChiuso } from '../src/turno/chiuso.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const ID = 'AcmeLoc0000000000002';
const SOURCE = readFileSync(join(ROOT, 'tests', 'fixtures', 'documents', 'oak-street-bakery.docx'));
const SOURCE_DIFFERENT = readFileSync(join(ROOT, 'tests', 'fixtures', 'documents', 'acme-sailing.docx'));
const sha = value => createHash('sha256').update(value).digest('hex');

// Cambia soltanto i timestamp DOS degli header ZIP: mammoth vede lo stesso XML,
// mentre i byte esportati da Drive sono diversi.
function sameTextDifferentZip(bytes) {
  const result = Buffer.from(bytes);
  for (let offset = 0; offset <= result.length - 4; offset += 1) {
    const signature = result.readUInt32LE(offset);
    if (signature === 0x04034b50) {
      result.writeUInt16LE(0x1234, offset + 10);
      result.writeUInt16LE(0x5a3b, offset + 12);
    } else if (signature === 0x02014b50) {
      result.writeUInt16LE(0x1234, offset + 12);
      result.writeUInt16LE(0x5a3b, offset + 14);
    }
  }
  return result;
}

const SOURCE_B = sameTextDifferentZip(SOURCE);
const FILE = `documento-${ID}.docx`;
const FOLDER = `Oak Street Bakery-${ID}`;
const MARKDOWN = convertToMarkdownSync(SOURCE, FILE).markdown;
const INTAKE = {
  locationId: ID,
  remoteFolder: FOLDER,
  originalFile: FILE,
  sourceSha256: sha(SOURCE),
  markdownSha256: sha(MARKDOWN),
};

function driveFixture(differing = false) {
  let source = true;
  let destination = false;
  const calls = [];
  const run = args => {
    calls.push(args);
    if (args[0] === 'lsjson') {
      const present = args[1].includes('01-da-implementare') ? source : destination;
      return JSON.stringify(present ? [{ Name: FOLDER, ID: 'folder-id' }] : []);
    }
    if (args[0] === 'cat') return differing ? SOURCE_DIFFERENT : SOURCE_B;
    if (args[0] === 'move') {
      source = false;
      destination = true;
      return '';
    }
    throw new Error(`comando inatteso: ${args[0]}`);
  };
  return { run, calls };
}

test('un Google Doc esportato due volte con ZIP diversi passa la transizione Drive', () => {
  const drive = driveFixture();
  const result = transitionIntakeDrive({ intake: INTAKE, from: '01-da-implementare', to: '02-in-corso', run: drive.run });
  assert.equal(result.status, 'moved_verified');
  assert.equal(drive.calls.filter(args => args[0] === 'move').length, 1);
});

test('un contenuto remoto davvero diverso conserva il blocco storico', () => {
  const drive = driveFixture(true);
  assert.throws(
    () => transitionIntakeDrive({ intake: INTAKE, from: '01-da-implementare', to: '02-in-corso', run: drive.run }),
    /Documento Drive diverso dal sorgente intake\./,
  );
  assert.equal(drive.calls.some(args => args[0] === 'move'), false);
});

test('la chiusura usa il markdown e non riapre per un nuovo ZIP dello stesso testo', t => {
  const root = mkdtempSync(join(tmpdir(), 'ghl-closed-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'client-docs', 'cliente'), { recursive: true });
  writeFileSync(join(root, 'client-docs', 'cliente', 'documento-operativo.md'), MARKDOWN);
  const review = Buffer.from('# Consegna\n');
  const folder = { Name: 'Cliente - ID', ID: 'folder-id' };
  const remote = name => `fonte:03-fatto/${folder.Name}/${name}`;
  const contents = new Map([[remote('review.run-AI1.md'), review], [remote(FILE), SOURCE_B]]);
  const tState = {
    slug: 'cliente',
    reviewFileId: 'review-id',
    reviewRecipientSourceSha256: sha(`${MARKDOWN}\n`),
    drive: { originale: FILE },
    intake: { sourceSha256: sha(SOURCE), markdownSha256: sha(MARKDOWN) },
    fasi: { consegna: { file: 'artifacts/cliente/review.run-AI1.md', sha256: sha(review) } },
  };
  const files = [
    { Name: 'review.run-AI1.md', ID: 'review-id', Size: review.length, ModTime: '2026-10-01T10:00:00.000Z', IsDir: false },
    { Name: FILE, ID: 'source-id', Size: SOURCE_B.length, ModTime: '2026-10-01T10:00:00.000Z', IsDir: false },
  ];
  const downloaded = [];
  const saved = [];
  const result = verificaChiuso(tState, '03-fatto', folder, files, {
    root,
    cat: path => { downloaded.push(path); return contents.get(path); },
    salva: state => saved.push(structuredClone(state)),
  });
  assert.equal(result, null);
  assert.equal(saved.length, 1);
  assert.equal(tState.closedProof.expected[2], sha(MARKDOWN));
  assert.ok(downloaded.includes(remote(FILE)));
});

test('la presa in carico non crea una revisione né sovrascrive i byte locali se cambia solo lo ZIP', t => {
  const root = mkdtempSync(join(tmpdir(), 'ghl-intake-identity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'stage');
  mkdirSync(stage, { recursive: true });
  const sourceFile = join(stage, FILE);
  const documentFile = join(stage, 'documento-operativo.md');
  writeFileSync(sourceFile, SOURCE);
  writeFileSync(documentFile, MARKDOWN);
  const receipt = { slug: 'oak-street-bakery', ...INTAKE, at: '2026-10-06T10:00:00.000Z' };
  const first = prepareIntakeFiles({ root, receipt, sourceFile, documentFile });
  writeFileSync(sourceFile, SOURCE_B);
  const second = prepareIntakeFiles({
    root,
    receipt: { ...receipt, sourceSha256: sha(SOURCE_B), markdownSha256: sha(MARKDOWN) },
    sourceFile,
    documentFile,
  });
  const saved = JSON.parse(readFileSync(second.intakeFile, 'utf8'));
  assert.equal(first.revised, false);
  assert.equal(second.revised, false);
  assert.deepEqual(readFileSync(second.sourceFile), SOURCE);
  assert.equal(saved.sourceSha256, sha(SOURCE));
  assert.equal(existsSync(join(root, 'client-docs', 'oak-street-bakery', 'revisioni')), false);
});

test('la presa in carico ammette doc, txt e md, ma NOTE.md da sola resta senza documento', () => {
  const names = ['manuale.doc', 'manuale.txt', 'manuale.md'];
  const stage = mkdtempSync(join(tmpdir(), 'ghl-formati-'));
  for (const name of names) {
    writeFileSync(join(stage, name), 'fixture');
    assert.equal(cartelle([{ Path: `cliente/${name}`, Size: 1, ModTime: '2026-09-01T10:00:00.000Z', IsDir: false }])[0].stato, 'pronta');
    assert.equal(validateIntakeSource({ stage, folderName: 'cliente', fileName: name }).originalFile, name);
  }
  rmSync(stage, { recursive: true, force: true });
  assert.equal(cartelle([{ Path: 'cliente/NOTE.md', Size: 1, ModTime: '2026-09-01T10:00:00.000Z', IsDir: false }])[0].stato, 'senza-documento');
});

test('assertSameDocument confronta l impronta del markdown convertito', () => {
  assert.equal(assertSameDocument({ bytes: SOURCE_B, fileName: FILE, intake: INTAKE }), sha(MARKDOWN));
  assert.throws(
    () => assertSameDocument({ bytes: Buffer.from('altro'), fileName: 'manuale.txt', intake: { markdownSha256: sha(MARKDOWN) } }),
    /Documento Drive diverso dal sorgente intake\./,
  );
});
