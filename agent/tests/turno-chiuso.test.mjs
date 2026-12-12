import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { verificaChiuso } from '../src/turno/chiuso.mjs';
import { convertToMarkdownSync } from '../src/intake/document-identity.mjs';

const PROJECT = resolve(import.meta.dirname, '..');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const ORIGINALE = readFileSync(join(PROJECT, 'tests', 'fixtures', 'documents', 'oak-street-bakery.docx'));
const DIFFERENTE = readFileSync(join(PROJECT, 'tests', 'fixtures', 'documents', 'acme-sailing.docx'));
const DOCUMENTO = convertToMarkdownSync(ORIGINALE, 'originale.docx').markdown;
const REVIEW = '# Consegna\n\n## Stato: 1/1\n';
const FOLDER = { Name: 'Cliente - ID', ID: 'folder-id' };
const remoto = (name) => `fonte:03-fatto/${FOLDER.Name}/${name}`;
const voce = (Name, ID, ModTime = '2026-10-01T10:00:00.000Z') => ({ Path: `${FOLDER.Name}/${Name}`, Name, ID, Size: 1, ModTime, IsDir: false });

function scenario(t, { drive = {}, files = null } = {}) {
  mkdirSync(join(PROJECT, 'artifacts'), { recursive: true });
  const root = mkdtempSync(join(PROJECT, 'artifacts', '_chiuso-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'client-docs', 'cliente'), { recursive: true });
  writeFileSync(join(root, 'client-docs', 'cliente', 'documento-operativo.md'), DOCUMENTO);
  const contenuti = { [remoto('review.run-AI1.md')]: Buffer.from(REVIEW), [remoto('originale.docx')]: ORIGINALE, ...drive };
  const turno = {
    slug: 'cliente', reviewFileId: 'review-id', reviewRecipientSourceSha256: digest(`${DOCUMENTO}\n`),
    drive: { originale: 'originale.docx' }, intake: { sourceSha256: digest(ORIGINALE), markdownSha256: digest(DOCUMENTO) },
    fasi: { consegna: { file: 'artifacts/cliente/review.run-AI1.md', sha256: digest(REVIEW) } },
  };
  const scaricati = [], salvati = [];
  const deps = { root, salva: (x) => salvati.push(structuredClone(x)),
    cat: (path) => { scaricati.push(path); if (!contenuti[path]) throw new Error(`assente: ${path}`); return contenuti[path]; } };
  const remoteFiles = files ?? [voce('review.run-AI1.md', 'review-id'), voce('originale.docx', 'original-id')];
  return { turno, deps, scaricati, salvati, remoteFiles, verifica: (rf = remoteFiles) => verificaChiuso(turno, '03-fatto', FOLDER, rf, deps) };
}

test('a closed client with a binary original is proved on its bytes once, then not downloaded while the listing stays the same', (t) => {
  const s = scenario(t);
  assert.equal(s.verifica(), null);
  assert.deepEqual(s.scaricati.sort(), [remoto('originale.docx'), remoto('review.run-AI1.md')]);
  assert.equal(s.salvati.length, 1);
  assert.deepEqual(s.salvati[0].closedProof, s.turno.closedProof);
  s.scaricati.length = 0;
  assert.equal(s.verifica(), null);
  assert.deepEqual(s.scaricati, []);
  assert.equal(s.salvati.length, 1);
});

test('a changed ModTime with equal content keeps the client closed and records the new proof', (t) => {
  const s = scenario(t);
  s.verifica();
  const touched = [voce('review.run-AI1.md', 'review-id', '2026-10-03T09:00:00.000Z'), voce('originale.docx', 'original-id')];
  assert.equal(s.verifica(touched), null);
  assert.equal(s.salvati.length, 2);
  assert.equal(s.turno.closedProof.files.find(([name]) => name === 'review.run-AI1.md')[3], '2026-10-03T09:00:00.000Z');
});

test('a review changed on Drive reopens the delivery without recording a proof', (t) => {
  const s = scenario(t, { drive: { [remoto('review.run-AI1.md')]: Buffer.from(`${REVIEW}riga aggiunta\n`) } });
  assert.equal(s.verifica(), 'finish');
  assert.deepEqual(s.salvati, []);
  assert.equal(s.turno.closedProof, undefined);
});

test('a review with another Drive ID reopens the delivery', (t) => {
  const s = scenario(t, { files: [voce('review.run-AI1.md', 'other-id'), voce('originale.docx', 'original-id')] });
  assert.equal(s.verifica(), 'finish');
  assert.deepEqual(s.salvati, []);
});

test('riga G: a changed original keeps the delivery, records the new version once and is not downloaded again', (t) => {
  const s = scenario(t, { drive: { [remoto('originale.docx')]: DIFFERENTE } });
  assert.equal(s.verifica(), null);
  assert.equal(s.turno.closedProof, undefined, 'the proof of the delivered version is not replaced');
  assert.equal(s.turno.fonteDopoConsegna.markdownSha256, digest(convertToMarkdownSync(DIFFERENTE, 'originale.docx').markdown));
  assert.equal(s.salvati.length, 1);
  s.scaricati.length = 0;
  assert.equal(s.verifica(), null);
  assert.deepEqual([s.scaricati, s.salvati.length], [[], 1], 'the same listing of the same version is not read again');
});

test('NOTE.md added after closure is read and reopens the delivery', (t) => {
  const s = scenario(t, { drive: { [remoto('NOTE.md')]: Buffer.from('Revisore: Marta Bianchi\n') },
    files: [voce('review.run-AI1.md', 'review-id'), voce('originale.docx', 'original-id'), voce('NOTE.md', 'notes-id')] });
  assert.equal(s.verifica(), 'finish');
  assert.ok(s.scaricati.includes(remoto('NOTE.md')));
});
