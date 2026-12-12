import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { AUTHOR_REFERENCE_FILES } from '../../engine/src/author/authoring.mjs';
import { authorAndReview } from '../src/turno/runtime.mjs';
import { authorBudget } from '../src/turno/author-recovery.mjs';
import { requirement, reviewV3, structuredSpec } from './helpers/spec-strutturato.mjs';

const inventory = JSON.parse(readFileSync(new URL('../../engine/tests/fixtures/inventory.json', import.meta.url)));
process.env.GHL_LOCATION_ID = inventory.location.id;
process.env.GHL_CLIENT = 'fixture';
const { preflightSpec } = await import('../../engine/src/compile/compile.mjs');
const hash = data => createHash('sha256').update(data).digest('hex');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-offline-recovery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['specs', 'artifacts/fixture', 'client-docs/fixture']) mkdirSync(join(root, path), { recursive: true });
  for (const reference of AUTHOR_REFERENCE_FILES) {
    mkdirSync(dirname(join(root, reference.path)), { recursive: true });
    cpSync(join(import.meta.dirname, '..', '..', 'engine', reference.path), join(root, reference.path));
  }
  const source = '# Cliente fixture\nAspetta il tag risposto, se arriva termina. Dopo tre giorni senza tag aggiungi nota.\n';
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), source);
  const dir = join(root, 'artifacts/fixture');
  const packet = { path: join(dir, 'authoring.run-B.md'), catalogPath: join(dir, 'author-catalog.run-B.json') };
  writeFileSync(packet.path, 'Fonte e contratto di prova.');
  writeFileSync(packet.catalogPath, '{}');
  packet.catalogSha256 = hash('{}');
  const turno = { slug: 'fixture', cliente: 'Cliente fixture', run: 'B', intake: { markdownSha256: hash(source), locationId: 'fixture-location' } };
  const specPath = join(root, 'specs/fixture.run-B.json');
  const spec = JSON.parse(structuredSpec({ client: turno.cliente, run: 'B', source_doc: 'client-docs/fixture/documento-operativo.md',
    source_sha256: hash(source), sourceLines: source.split('\n').length }, [{ ...requirement('R1', [{ name: 'Aspetta risposta',
      steps: [{ type: 'wait_condition', name: 'Aspetta risposta', tag: 'risposto', timeout: { value: 3, unit: 'days' },
        branches: [{ when: 'met', steps: [] }, { when: 'timeout', steps: [{ type: 'add_notes', name: 'Nota', body: 'Nessuna risposta' }] }] }] }], [1, 3]),
      setup: { tags: ['risposto'] } }]));
  return { root, dir, packet, turno, specPath, spec, source };
}

function writer(ctx, args, value) {
  writeFileSync(ctx.specPath, value);
  const log = args[args.indexOf('--access-log') + 1];
  writeFileSync(log, AUTHOR_REFERENCE_FILES.filter(reference => reference.required).map(reference => {
    const path = join(ctx.root, reference.path), text = readFileSync(path, 'utf8');
    const total = text.replace(/\r?\n$/, '').split(/\r?\n/).length;
    return JSON.stringify({ path, sha256: hash(text), offset: 1, lines: total, total_lines: total });
  }).join('\n') + '\n');
}

async function rejectOffline(ctx, { foreign = false } = {}) {
  const bytes = JSON.stringify({ ...ctx.spec, ...(foreign ? { client: 'Other' } : {}) }, null, 2) + '\n';
  let reviews = 0;
  const execute = async (command, args) => {
    if (args.includes('--access-log')) writer(ctx, args, bytes);
    else if (args.includes('author-check')) {
      const errors = preflightSpec(JSON.parse(readFileSync(ctx.specPath)), { root: ctx.root, requireSourceHash: true, requireClientSource: true });
      assert.ok(errors.some(error => /uscita "met": nessun passo/.test(error)), errors.join('\n'));
      return { code: 1, output: errors.join('\n'), elapsedMs: 1 };
    } else reviews++;
    return { code: 0, elapsedMs: 1 };
  };
  await assert.rejects(authorAndReview({ ...ctx, execute }), /uscita "met": nessun passo/);
  assert.equal(reviews, 0);
  assert.equal(ctx.turno.author.status, 'failed');
  assert.equal(ctx.turno.author.specSha256, undefined);
  return bytes;
}

test('preflight reale respinge met vuoto, retry corregge stesso file con diagnostics e archivio identico', async t => {
  const ctx = fixture(t);
  const bytes = await rejectOffline(ctx);
  assert.equal(ctx.turno.author.offlineCheckpoint.status, 'offline-rejected');
  const archive = ctx.turno.author.specArchive;
  assert.equal(readFileSync(join(ctx.root, archive.path), 'utf8'), bytes);
  assert.equal(archive.sha256, hash(bytes));
  let writers = 0;
  const execute = async (command, args) => {
    if (args.includes('--access-log')) {
      writers++;
      const query = readFileSync(args[args.indexOf('--query-file') + 1], 'utf8');
      const data = JSON.parse(query.trim().split('\n').at(-1));
      assert.equal(data.previousSpecPath, ctx.specPath);
      assert.equal(data.feedback.kind, 'offline-preflight');
      assert.match(data.feedback.reason, /uscita "met": nessun passo/);
      assert.equal(readFileSync(ctx.specPath, 'utf8'), bytes);
      const corrected = JSON.parse(bytes);
      corrected.workflows[0].steps[0].branches = corrected.workflows[0].steps[0].branches.filter(branch => branch.when !== 'met');
      writer(ctx, args, JSON.stringify(corrected));
    } else if (args.includes('author-check')) {
      assert.deepEqual(preflightSpec(JSON.parse(readFileSync(ctx.specPath)), { root: ctx.root, requireSourceHash: true, requireClientSource: true }), []);
    } else {
      const query = readFileSync(args[args.indexOf('--query-file') + 1], 'utf8');
      const reviewPath = query.match(/Scrivi esclusivamente (.*?) come JSON/)[1];
      writeFileSync(reviewPath, reviewV3(query, JSON.parse(readFileSync(ctx.specPath, 'utf8'))));
    }
    return { code: 0, elapsedMs: 1 };
  };
  await new Promise(resolve => setTimeout(resolve, 5));
  await authorAndReview({ ...ctx, execute });
  assert.equal(writers, 1);
  assert.equal(ctx.turno.author.status, 'approved');
  assert.equal(ctx.turno.author.attempts, 2);
  assert.equal(readFileSync(join(ctx.root, archive.path), 'utf8'), bytes);
  assert.deepEqual(ctx.turno.authorHistory[0].specArchive, archive);
  assert.equal(ctx.turno.author.specArchive.sha256, hash(readFileSync(ctx.specPath)));
});

for (const changed of ['source', 'spec', 'foreign']) {
  test('offline rejected non offre candidato con binding alterato ' + changed, async t => {
    const ctx = fixture(t);
    await rejectOffline(ctx, { foreign: changed === 'foreign' });
    if (changed === 'source') writeFileSync(join(ctx.root, 'client-docs/fixture/documento-operativo.md'), 'Fonte mutata');
    if (changed === 'spec') writeFileSync(ctx.specPath, JSON.stringify({ ...ctx.spec, client: 'Other' }));
    let queryData;
    const execute = async (command, args) => {
      queryData = JSON.parse(readFileSync(args[args.indexOf('--query-file') + 1], 'utf8').trim().split('\n').at(-1));
      return { code: 1, elapsedMs: 1 };
    };
    await assert.rejects(authorAndReview({ ...ctx, execute }), /autore fallito/);
    assert.equal(queryData.previousSpecPath, null);
    assert.equal(queryData.feedback, null);
  });
}

test('catalogo alterato dopo offline rejection blocca prima del nuovo writer', async t => {
  const ctx = fixture(t);
  await rejectOffline(ctx);
  writeFileSync(ctx.packet.catalogPath, '{ "changed": true }');
  let calls = 0;
  await assert.rejects(authorAndReview({ ...ctx, execute: () => { calls++; } }), /catalogo authoring modificato/);
  assert.equal(calls, 0);
  assert.equal(ctx.turno.author.attempts, 1);
});

for (const [nome, esito] of [['esce con 2', { code: 2, output: 'CONTROLLO_NON_ESEGUIBILE' }], ['scade', { code: null, timedOut: true }]]) {
  test(`un controllo offline che ${nome} non consuma il tentativo e il giro dopo ricontrolla lo stesso spec senza riscriverlo`, async t => {
    const ctx = fixture(t);
    ctx.packet.semanticPolicy = 'groups-v2';
    const bytes = JSON.stringify(ctx.spec, null, 2) + '\n';
    let writers = 0, checks = 0;
    const execute = result => async (command, args) => {
      if (args.includes('--access-log')) { writers++; writer(ctx, args, bytes); return { code: 0, elapsedMs: 1 }; }
      if (args.includes('author-check')) { checks++; return { ...result, elapsedMs: 1 }; }
      throw new Error('revisore non atteso');
    };
    await assert.rejects(authorAndReview({ ...ctx, execute: execute(esito) }));
    assert.equal(ctx.turno.author.failureKind, 'preflight-unavailable');
    assert.deepEqual(authorBudget(ctx.turno), { counted: 0, infrastructure: 1, limit: 4, exhausted: false });
    await assert.rejects(authorAndReview({ ...ctx, execute: execute({ code: 1, output: 'SPEC_ERRATO' }) }), /SPEC_ERRATO/);
    assert.deepEqual({ writers, checks, attempts: ctx.turno.author.attempts }, { writers: 1, checks: 2, attempts: 1 });
    assert.equal(readFileSync(ctx.specPath, 'utf8'), bytes);
    assert.deepEqual(authorBudget(ctx.turno), { counted: 1, infrastructure: 0, limit: 4, exhausted: false });
  });
}
