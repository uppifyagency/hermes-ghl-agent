import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { beginIntakeRun } from '../src/turno/run-start.mjs';
import { prepareIntakeFiles } from '../src/intake/prepare-intake.mjs';
import { convertToMarkdownSync } from '../src/intake/document-identity.mjs';

// Un cliente consegnato prima del turno automatico (northwind-realty, 12/11/2026): prove della run AI1,
// un residuo manuale AI-bis, documenti locali senza ricevuta, nessun turno.json, nessun intake.json.
const NUOVO = readFileSync(new URL('./fixtures/documents/oak-street-bakery.docx', import.meta.url));
const CORRETTO = readFileSync(new URL('./fixtures/documents/acme-sailing.docx', import.meta.url));
const VECCHIO_MD = Buffer.from('# Documento operativo consegnato il 24/09\n');
const VECCHIO_PDF = Buffer.from('%PDF-1.4 documento firmato, mai passato dal turno');
const ID = 'AcmeLoc0000000000002';
const SLUG = 'cliente-rientro';
const digest = value => createHash('sha256').update(value).digest('hex');

function cliente(t, { run = true, documenti = true, location = ID } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'intake-rientro-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['specs', `artifacts/${SLUG}`, `client-docs/${SLUG}`, 'stage']) mkdirSync(join(root, dir), { recursive: true });
  const esistenti = {};
  const scrivi = (rel, bytes) => { writeFileSync(join(root, rel), bytes); esistenti[rel] = Buffer.from(bytes); };
  if (run) {
    scrivi(`artifacts/${SLUG}/applied.run-AI1.json`, '{"applied":true}');
    scrivi(`artifacts/${SLUG}/run-manifest.run-AI1.json`, JSON.stringify({ schemaVersion: 2, type: 'ghl-run-manifest', client: SLUG, locationId: location, run: 'AI1' }));
    scrivi(`artifacts/${SLUG}/delivery.run-AI1.md`, '# Consegna AI1\n');
    scrivi(`specs/${SLUG}.run-AI1.json`, '{"run":"AI1"}');
    scrivi(`specs/${SLUG}.run-AI-bis.json`, '{"residuo":"manuale"}');
  }
  if (documenti) {
    scrivi(`client-docs/${SLUG}/documento-operativo.md`, VECCHIO_MD);
    scrivi(`client-docs/${SLUG}/documento-operativo.pdf`, VECCHIO_PDF);
  }
  const f = { root, esistenti, sourceFile: join(root, 'stage', `DocTecnico-${ID}.docx`), documentFile: join(root, 'stage', 'documento-operativo.md') };
  f.carica = bytes => {
    const markdown = convertToMarkdownSync(bytes, `DocTecnico-${ID}.docx`).markdown;
    writeFileSync(f.sourceFile, bytes); writeFileSync(f.documentFile, markdown);
    f.markdown = Buffer.from(markdown);
    f.receipt = { schemaVersion: 1, status: 'identified_untrusted', sourceStage: '01-da-implementare', slug: SLUG, locationId: ID,
      remoteFolder: `cliente rientro - ${ID}`, originalFile: `DocTecnico-${ID}.docx`, sourceSha256: digest(bytes), markdownSha256: digest(markdown) };
  };
  f.carica(NUOVO);
  return f;
}

// La stessa sequenza di `prepara` in scripts/turno.mjs: inizio run, ricevuta, documenti.
function inizia(f, fingerprint = 'impronta-1') {
  return beginIntakeRun({ root: f.root, client: SLUG, previous: null, receipt: { ...f.receipt }, folderId: 'cartella-01', fingerprint });
}
function presaInCarico(f, fingerprint = 'impronta-1') {
  const receipt = { ...f.receipt };
  const start = beginIntakeRun({ root: f.root, client: SLUG, previous: null, receipt, folderId: 'cartella-01', fingerprint });
  if (start.previousRun) Object.assign(receipt, { intakeFolder: f.receipt.remoteFolder, remoteFolder: start.remoteFolder, folderId: start.folderId });
  return { start, prepared: prepareIntakeFiles({ root: f.root, receipt, sourceFile: f.sourceFile, documentFile: f.documentFile }) };
}

const cartella = f => join(f.root, 'client-docs', SLUG);
const messiDaParte = f => {
  const dir = join(cartella(f), 'revisioni', 'senza-ricevuta');
  return existsSync(dir) ? readdirSync(dir).map(nome => ({ nome, bytes: readFileSync(join(dir, nome)) })) : [];
};
const conservato = (f, nome, bytes) => messiDaParte(f).some(v => v.nome.endsWith(`-${nome}`) && v.bytes.equals(bytes));
const documentiCorrenti = f => readdirSync(cartella(f)).filter(nome => nome !== 'revisioni').sort();
const storia = f => {
  const dir = join(f.root, 'artifacts', SLUG, 'run-history');
  return existsSync(dir) ? readdirSync(dir).sort() : [];
};

test('rientro senza checkpoint con prove di una run: nuova run con codice libero, stato trovato archiviato byte per byte', t => {
  const f = cliente(t);
  const start = inizia(f);
  assert.equal(start.run, 'AI-bis3');
  assert.match(start.previousRun, /^tracce-[0-9a-f]{12}$/);
  assert.ok(start.previousRuns.includes('AI1') && start.previousRuns.includes('AI-bis'));
  assert.equal(start.remoteFolder, `${f.receipt.remoteFolder} [AI-bis3]`);
  for (const [rel, bytes] of Object.entries(f.esistenti)) {
    assert.deepEqual(readFileSync(join(f.root, start.snapshotRoot, rel)), bytes, `archiviato: ${rel}`);
    assert.deepEqual(readFileSync(join(f.root, rel)), bytes, `intatto al suo posto: ${rel}`);
  }
});

test('rientro senza checkpoint: i documenti locali senza ricevuta sono conservati prima di essere sostituiti', t => {
  const f = cliente(t);
  const { prepared } = presaInCarico(f);
  assert.ok(conservato(f, 'documento-operativo.pdf', VECCHIO_PDF));
  assert.ok(conservato(f, 'documento-operativo.md', VECCHIO_MD));
  assert.deepEqual(documentiCorrenti(f), ['documento-operativo.docx', 'documento-operativo.md']);
  assert.deepEqual(readFileSync(prepared.sourceFile), NUOVO);
  assert.deepEqual(readFileSync(prepared.documentFile), f.markdown);
  const ricevuta = JSON.parse(readFileSync(prepared.intakeFile, 'utf8'));
  assert.deepEqual(ricevuta.senzaRicevuta.map(v => v.file), prepared.unattributed);
  assert.equal(prepared.unattributed.length, 2);
  for (const { file, sha256 } of ricevuta.senzaRicevuta) assert.equal(digest(readFileSync(join(f.root, file))), sha256);
});

test('rientro senza checkpoint: un secondo tentativo uguale converge sullo stesso stato', t => {
  const f = cliente(t);
  const primo = presaInCarico(f);
  const archivi = storia(f);
  const secondo = presaInCarico(f);
  assert.deepEqual(secondo, primo);
  assert.deepEqual(storia(f), archivi);
  assert.equal(archivi.length, 1);
});

const crash = {
  'archivio senza journal': f => { const start = inizia(f); rmSync(join(f.root, 'artifacts/turni', `intake-${SLUG}.json`)); return start; },
  'journal senza documenti': f => inizia(f),
  'documento nuovo scritto, intake.json mancante': f => { const { start, prepared } = presaInCarico(f); rmSync(prepared.intakeFile); return start; },
};
for (const [stato, muore] of Object.entries(crash)) {
  test(`rientro senza checkpoint, morte del worker (${stato}) poi documento corretto: stessa run, nessun blocco`, t => {
    const f = cliente(t);
    const primo = muore(f);
    f.carica(CORRETTO);
    const { start, prepared } = presaInCarico(f, 'impronta-corretta');
    assert.equal(start.run, primo.run);
    assert.equal(start.previousRun, primo.previousRun);
    assert.equal(start.snapshotRoot, primo.snapshotRoot);
    assert.equal(storia(f).length, 1);
    assert.deepEqual(readFileSync(prepared.sourceFile), CORRETTO);
    assert.ok(conservato(f, 'documento-operativo.pdf', VECCHIO_PDF));
    if (stato.startsWith('documento nuovo')) assert.ok(conservato(f, 'documento-operativo.docx', NUOVO));
  });
}

test('un codice run nuovo non coincide mai con uno occupato, nemmeno con la riserva R', t => {
  for (const occupati of [['AI1'], ['AI1', 'AI-bis'], ['AI1', 'AI-bisR'], ['A', 'AI-bis', 'AI-bis3R'], ['AI1R'], ['AI-bis', 'AI-bis3', 'AI-bis4R']]) {
    const f = cliente(t, { run: false, documenti: false });
    rmSync(join(f.root, 'artifacts', SLUG), { recursive: true });
    for (const code of occupati) writeFileSync(join(f.root, 'specs', `${SLUG}.run-${code}.json`), '{}');
    const { run } = inizia(f);
    assert.ok(!occupati.includes(run) && !occupati.includes(run + 'R'), `${run} occupato in ${occupati}`);
  }
});

test('rientro senza checkpoint: un manifest di un\'altra location blocca prima di archiviare', t => {
  const f = cliente(t, { location: 'aBcDeFgHiJkLmNoPqRsT' });
  assert.throws(() => inizia(f), error => error.name === 'IntakeConflict' && /location diversa/.test(error.message));
  assert.deepEqual(storia(f), []);
  assert.deepEqual(readFileSync(join(cartella(f), 'documento-operativo.pdf')), VECCHIO_PDF);
});

test('solo documenti locali, nessuna run: prima run AI1, documenti conservati', t => {
  const f = cliente(t, { run: false });
  const { start, prepared } = presaInCarico(f);
  assert.deepEqual(start, { run: 'AI1', remoteFolder: f.receipt.remoteFolder });
  assert.deepEqual(storia(f), []);
  assert.ok(conservato(f, 'documento-operativo.pdf', VECCHIO_PDF));
  assert.ok(conservato(f, 'documento-operativo.md', VECCHIO_MD));
  assert.deepEqual(documentiCorrenti(f), ['documento-operativo.docx', 'documento-operativo.md']);
  assert.equal(prepared.unattributed.length, 2);
});

test('cliente nuovo con un symlink fra gli artifact: resta una prima run AI1', t => {
  const f = cliente(t, { run: false, documenti: false });
  writeFileSync(join(f.root, 'artifacts', SLUG, 'discover.log'), 'log');
  symlinkSync(join(f.root, 'artifacts', SLUG, 'discover.log'), join(f.root, 'artifacts', SLUG, 'latest.log'));
  assert.deepEqual(inizia(f), { run: 'AI1', remoteFolder: f.receipt.remoteFolder });
});

test('rientro senza checkpoint: il temporaneo di una scrittura interrotta non crea un secondo archivio', t => {
  const f = cliente(t);
  const primo = inizia(f);
  writeFileSync(join(f.root, 'artifacts', SLUG, 'intake.json.3f1c.pending'), 'scrittura a meta');
  writeFileSync(join(f.root, 'artifacts', SLUG, 'turno.json.4242.3f1c.tmp'), 'scrittura a meta');
  f.carica(CORRETTO);
  const secondo = inizia(f, 'impronta-2');
  assert.equal(secondo.run, primo.run);
  assert.equal(secondo.snapshotRoot, primo.snapshotRoot);
  assert.equal(storia(f).length, 1);
});

test('uno spec con un codice run occupa quel codice anche senza estensione json', t => {
  const f = cliente(t, { run: false, documenti: false });
  writeFileSync(join(f.root, 'specs', `${SLUG}.run-AI1.json`), '{}');
  writeFileSync(join(f.root, 'specs', `${SLUG}.run-AI-bis.json.bak`), '{}');
  assert.equal(inizia(f).run, 'AI-bis3');
});

test('prima run senza NOTE nella cartella: una NOTE locale resta al suo posto', t => {
  const f = cliente(t, { run: false, documenti: false });
  writeFileSync(join(cartella(f), 'NOTE.md'), 'nota del consulente');
  const { prepared } = presaInCarico(f);
  assert.equal(readFileSync(join(cartella(f), 'NOTE.md'), 'utf8'), 'nota del consulente');
  assert.deepEqual(prepared.unattributed, []);
});

test('nuova run da tracce senza NOTE nella cartella: la NOTE vecchia e conservata e tolta', t => {
  const f = cliente(t);
  writeFileSync(join(cartella(f), 'NOTE.md'), 'nota della consegna vecchia');
  presaInCarico(f);
  assert.equal(existsSync(join(cartella(f), 'NOTE.md')), false);
  assert.ok(conservato(f, 'NOTE.md', Buffer.from('nota della consegna vecchia')));
});
