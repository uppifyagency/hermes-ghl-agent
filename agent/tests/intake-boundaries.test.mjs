import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { validateIntakeSource } from '../src/intake/source-path.mjs';
import { transitionIntakeDrive } from '../src/intake/drive-transition.mjs';
import { convertToMarkdownSync } from '../src/intake/document-identity.mjs';
const ID = 'Fk3Qm8Zt2Lp9Wx4Rv7Nc';
const fileName = `documento-${ID}.docx`;
const folderName = `oak street bakery-${ID}`;
const bytes = readFileSync(resolve(import.meta.dirname, 'fixtures', 'documents', 'oak-street-bakery.docx'));
const differentBytes = readFileSync(resolve(import.meta.dirname, 'fixtures', 'documents', 'acme-sailing.docx'));
const markdown = convertToMarkdownSync(bytes, fileName).markdown;
const intake = { locationId: ID, remoteFolder: folderName, originalFile: fileName, sourceSha256: createHash('sha256').update(bytes).digest('hex'), markdownSha256: createHash('sha256').update(markdown).digest('hex') };

test('source validation: reale file relativo con spazio e ID mixed-case', t => {
  const stage = mkdtempSync(join(tmpdir(), 'source-test-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  writeFileSync(join(stage, fileName), bytes);
  assert.equal(validateIntakeSource({ stage, folderName, fileName }).sourceFile, join(stage, fileName));
  for (const file of [`../${fileName}`, `/${fileName}`]) assert.throws(() => validateIntakeSource({ stage, folderName, fileName: file }), /file non valido/i);
});

test('source validation: symlink file e directory verso fuori bloccati', t => {
  const stage = mkdtempSync(join(tmpdir(), 'source-symlink-test-'));
  t.after(() => rmSync(stage, { recursive: true, force: true }));
  mkdirSync(join(stage, 'outside'));
  writeFileSync(join(stage, 'outside', fileName), bytes);
  symlinkSync(join(stage, 'outside', fileName), join(stage, fileName));
  assert.throws(() => validateIntakeSource({ stage, folderName, fileName }), /symlink/i);
  symlinkSync(join(stage, 'outside'), join(stage, 'link'));
  assert.throws(() => validateIntakeSource({ stage, folderName, fileName: `link/${fileName}` }), /symlink/i);
});

function mockDrive({ source = true, destination = false, failAfterMove = false, differingDocument = false } = {}) {
  const calls = [];
  const run = args => {
    calls.push(args);
    if (args[0] === 'lsjson') {
      const present = args[1].includes('01-da-implementare') ? source : destination;
      return JSON.stringify(present ? [{ Name: folderName, ID: 'fixture-folder-id' }] : []);
    }
    if (args[0] === 'cat') return differingDocument ? differentBytes : bytes;
    if (args[0] === 'move') {
      source = false; destination = true;
      if (failAfterMove) { failAfterMove = false; throw new Error('fixture interrupted after remote move'); }
      return '';
    }
    throw new Error('Unexpected fixture command');
  };
  return { run, calls };
}
const move = drive => transitionIntakeDrive({ intake, from: '01-da-implementare', to: '02-in-corso', run: drive.run });

function redoDrive({ finalCollision = false, wrongId = false, interrupt = false } = {}) {
  const receipt = { ...intake, intakeFolder: folderName, remoteFolder: `${folderName} [AI-bis]`, folderId: 'requested-folder' };
  const dirs = { '01-da-implementare': [{ Name: folderName, ID: wrongId ? 'different-folder' : receipt.folderId }],
    '02-in-corso': [], '03-fatto': finalCollision ? [{ Name: receipt.remoteFolder, ID: 'other-final-folder' }] : [] };
  const calls = [];
  const run = args => {
    calls.push(args);
    if (args[0] === 'lsjson') return JSON.stringify(dirs[args[1].slice('fonte:'.length).split('/')[0]]);
    if (args[0] === 'cat') return bytes;
    if (args[0] === 'move') {
      const source = args[1].slice('fonte:'.length).split('/')[0], dest = args[2].slice('fonte:'.length).split('/')[0];
      const moved = dirs[source].pop(); moved.Name = args[2].slice('fonte:'.length).split('/')[1]; dirs[dest].push(moved);
      if (interrupt) { interrupt = false; throw new Error('interrupted after renamed move'); }
      return '';
    }
    throw new Error('unexpected command');
  };
  return { receipt, calls, run, dirs, start: () => transitionIntakeDrive({ intake: receipt, from: '01-da-implementare', to: '02-in-corso', run }) };
}

test('AI-bis refuses an occupied final 03 folder before moving the intake or writing workflows', () => {
  const drive = redoDrive({ finalCollision: true });
  assert.throws(drive.start, error => error.name === 'IntakeConflict' && /03-fatto.*occupata/.test(error.message));
  assert.equal(drive.calls.some(args => args[0] === 'move'), false);
});

test('AI-bis verifies the requested folder ID and recovers a renamed move after interruption', () => {
  const wrong = redoDrive({ wrongId: true });
  assert.throws(wrong.start, error => error.name === 'IntakeConflict' && /ID cartella Drive diverso/.test(error.message));
  assert.equal(wrong.calls.some(args => args[0] === 'move'), false);
  const drive = redoDrive({ interrupt: true });
  assert.throws(drive.start, /interrupted/);
  assert.equal(drive.start().status, 'already_moved_verified');
  assert.equal(drive.calls.filter(args => args[0] === 'move').length, 1);
  transitionIntakeDrive({ intake: drive.receipt, from: '02-in-corso', to: '01-da-implementare', run: drive.run });
  assert.equal(drive.dirs['01-da-implementare'][0].Name, folderName);
});

test('drive transition: spostamento verificato mantiene il nome remoto esatto', () => {
  const drive = mockDrive();
  assert.equal(move(drive).status, 'moved_verified');
  const command = drive.calls.find(args => args[0] === 'move');
  assert.deepEqual(command, ['move', `fonte:01-da-implementare/${folderName}`, `fonte:02-in-corso/${folderName}`, '--delete-empty-src-dirs']);
});

test('drive transition: interruzione dopo spostamento riprende senza secondo move', () => {
  const drive = mockDrive({ failAfterMove: true });
  assert.throws(() => move(drive), /interrupted/i);
  assert.equal(move(drive).status, 'already_moved_verified');
  assert.equal(drive.calls.filter(args => args[0] === 'move').length, 1);
});

for (const [label, options, message] of [
  ['mancante', { source: false }, /mancante/i],
  ['due cartelle', { destination: true }, /entrambe/i],
  ['documento diverso', { differingDocument: true }, /documento.*diverso/i],
]) test(`drive transition: ${label} blocca senza scrittura`, () => {
  const drive = mockDrive(options);
  assert.throws(() => move(drive), message);
  assert.ok(!drive.calls.some(args => args[0] === 'move'));
});

for (const afterMove of [false, true]) {
  test(`AI-bis phase collision ${afterMove ? 'after' : 'before'} move is a typed intake block at the observed stage`, () => {
    const drive = redoDrive();
    if (!afterMove) drive.dirs['02-in-corso'].push({ Name: drive.receipt.remoteFolder, ID: 'other-folder' });
    const run = args => {
      const result = drive.run(args);
      if (afterMove && args[0] === 'move') drive.dirs['01-da-implementare'].push({ Name: folderName, ID: 'leftover-folder' });
      return result;
    };
    assert.throws(() => transitionIntakeDrive({ intake: drive.receipt, from: '01-da-implementare', to: '02-in-corso', run }),
      error => error.name === 'IntakeConflict' && error.driveStage === (afterMove ? '02-in-corso' : '01-da-implementare'));
    assert.equal(drive.calls.filter(args => args[0] === 'move').length, afterMove ? 1 : 0);
  });
}
