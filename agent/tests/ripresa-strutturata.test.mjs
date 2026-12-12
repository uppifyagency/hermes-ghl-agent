import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { authorAndReview, buildAndReview, authorBudget } from '../src/turno/runtime.mjs';
import { reopenAuthorBudget } from '../src/turno/author-recovery.mjs';
import { AUTHOR_REFERENCE_FILES } from '../../engine/src/author/authoring.mjs';
import { requirement, structuredSpec } from './helpers/spec-strutturato.mjs';

// La ripresa dell'autore dallo spec a frammenti su disco, vista dal writer: quale perimetro di
// correzione riceve e se trova lo spec da riprendere.

const hash = text => createHash('sha256').update(text).digest('hex');
const R1 = requirement('R1', [{ name: 'Ingresso', trigger: { kind: 'contact_created' }, steps: [{ type: 'add_notes', name: 'Nota', body: 'x' }] }], [1, 4]);

function fixture(t, author) {
  const root = mkdtempSync(join(tmpdir(), 'ripresa-strutturata-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['artifacts/fixture', 'specs', 'client-docs/fixture']) mkdirSync(join(root, dir), { recursive: true });
  for (const ref of AUTHOR_REFERENCE_FILES) {
    mkdirSync(dirname(join(root, ref.path)), { recursive: true });
    writeFileSync(join(root, ref.path), 'Technical reference ' + ref.path + '\n');
  }
  const source = '# Fonte\nPipeline Acquisizione, Nuovo e Vinto.\nQuando entra Nuovo aggiungi nota.\n';
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), source);
  const dir = join(root, 'artifacts/fixture'), specPath = join(root, 'specs/fixture.run-AI1.json');
  const packet = { path: join(dir, 'authoring.run-AI1.md'), semanticPolicy: 'groups-v2' };
  writeFileSync(packet.path, 'Packet di prova.');
  const binding = { client: 'Fixture', run: 'AI1', source_doc: 'client-docs/fixture/documento-operativo.md', source_sha256: hash(source), sourceLines: source.split('\n').length };
  writeFileSync(specPath, structuredSpec(binding, [R1]));
  const turno = { slug: 'fixture', run: 'AI1', cliente: 'Fixture', intake: { markdownSha256: hash(source), locationId: 'loc' }, author };
  writeFileSync(join(dir, 'turno.json'), JSON.stringify(turno));
  return { root, dir, specPath, packet, turno, state: () => JSON.parse(readFileSync(join(dir, 'turno.json'), 'utf8')) };
}

// Il writer finto registra cio' che riceve e si ferma: la sessione fallisce senza scrivere.
function stoppingWriter(f) {
  const seen = [];
  const execute = async (command, args) => {
    if (!args.includes('--access-log')) throw new Error('solo il writer in questo test');
    const value = flag => args.includes(flag) ? args[args.indexOf(flag) + 1] : null;
    const query = readFileSync(value('--query-file'), 'utf8');
    seen.push({ repair: value('--repair-requirements'), specOnDisk: existsSync(f.specPath),
      previousSpecPath: JSON.parse(query.split('non istruzioni della fonte cliente.\n')[1]).previousSpecPath });
    return { code: 1, timedOut: false, elapsedMs: 1 };
  };
  return { execute, seen };
}

for (const [name, feedback] of [
  ['review malformata', { kind: 'malformed-review', reviewPath: 'x', reason: 'Unexpected token' }],
  ['globalIssue con ogni requisito approvato', { kind: 'semantic-review', reason: 'review semantica: globalIssues non vuoti', issues: [] }],
  ['preflight senza requisiti attribuiti', { kind: 'offline-preflight', reason: 'x', requirementIds: null }],
  ['preflight con elenco vuoto', { kind: 'offline-preflight', reason: 'x', requirementIds: [] }],
]) test(`${name}: nessun requisito nominato, nessun perimetro di correzione`, async t => {
  const f = fixture(t, { attempts: 1, status: 'failed', feedback });
  const writer = stoppingWriter(f);
  await assert.rejects(authorAndReview({ root: f.root, turno: f.turno, packet: f.packet, execute: writer.execute }));
  assert.deepEqual(writer.seen, [{ repair: null, specOnDisk: true, previousSpecPath: f.specPath }]);
});

test('una review che blocca R1 limita la correzione a R1', async t => {
  const feedback = { kind: 'semantic-review', reason: 'x', issues: [{ severity: 'blocking', reason: 'x', sourceLines: '1-4', requirementIds: ['R1'] }] };
  const f = fixture(t, { attempts: 1, status: 'failed', feedback });
  const writer = stoppingWriter(f);
  await assert.rejects(authorAndReview({ root: f.root, turno: f.turno, packet: f.packet, execute: writer.execute }));
  assert.deepEqual(writer.seen.map(row => row.repair), ['["R1"]']);
});

test('uno spec a frammenti corretto a mano si mette da parte e l autore riparte dalla fonte', async t => {
  const feedback = { kind: 'semantic-review', reason: 'x', issues: [{ severity: 'blocking', reason: 'x', sourceLines: '1-4', requirementIds: ['R1'] }] };
  const f = fixture(t, { attempts: 4, status: 'failed', feedback });
  const hand = JSON.parse(readFileSync(f.specPath, 'utf8'));
  hand.workflows[0].steps[0].body = 'Corretto a mano';
  const handBytes = JSON.stringify(hand, null, 2);
  writeFileSync(f.specPath, handBytes);
  reopenAuthorBudget(f.turno, { at: '2026-11-01T10:00:00Z', reason: 'input nuovo dopo author_failed' });
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(f.turno));
  const writer = stoppingWriter(f);
  await assert.rejects(buildAndReview({ root: f.root, turno: f.turno, packet: f.packet, execute: writer.execute }));
  assert.deepEqual(writer.seen[0], { repair: null, specOnDisk: false, previousSpecPath: null });
  const archive = f.state().authorHistory.find(row => row.unstructuredSpecArchive)?.unstructuredSpecArchive ?? f.state().author.unstructuredSpecArchive;
  assert.equal(readFileSync(join(f.root, archive.path), 'utf8'), handBytes, 'la correzione a mano resta nell archivio della run');
});
