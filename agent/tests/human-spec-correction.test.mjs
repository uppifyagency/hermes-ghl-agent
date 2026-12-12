import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { AUTHOR_REFERENCE_FILES } from '../../engine/src/author/authoring.mjs';
import { authorAndReview, reviewHumanSpecCorrection, humanCorrectionCandidatePath, validateSemanticReview } from '../src/turno/runtime.mjs';
import { recoveryAction } from '../src/turno/lifecycle.mjs';
import { authorBudget } from '../src/turno/author-recovery.mjs';
import { readJsonState, writeJsonAtomic } from '../../engine/src/runtime/state.mjs';
import { runTurnoWorker } from '../scripts/turno-worker.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const BY = 'Sam Operator';
const REASON = 'Black Friday: venerdi dopo il quarto giovedi di novembre (documento-operativo.md:L463-L468)';

function writeReview(args, verdict) {
  const query = readFileSync(args[args.indexOf('--query-file') + 1], 'utf8');
  const reviewPath = query.match(/Scrivi esclusivamente (.*?) come JSON/)[1];
  const specSha256 = query.match(/"specSha256":"([0-9a-f]{64})"/)[1];
  writeFileSync(reviewPath, JSON.stringify({ ...verdict, specSha256 }));
}
const APPROVED = { approved: true, issues: [] };
const REJECTED = { approved: false, issues: [{ severity: 'blocking', reason: 'data errata', sourceLines: 'L1' }] };

// Un turno reale fermato dalla review semantica: autore che scrive, preflight che passa,
// revisore che blocca. Lo stato e' quello che il worker lascia dopo l'ultimo tentativo.
async function rejectedTurn(t, { partial = false } = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ghl-human-correction-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const path of ['specs', 'artifacts/fixture', 'client-docs/fixture']) mkdirSync(join(root, path), { recursive: true });
  for (const reference of AUTHOR_REFERENCE_FILES) {
    mkdirSync(dirname(join(root, reference.path)), { recursive: true });
    cpSync(join(import.meta.dirname, '..', '..', 'engine', reference.path), join(root, reference.path));
  }
  const source = '# Cliente fixture\nBlack Friday: invio il giorno della festivita.\n';
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), source);
  const dir = join(root, 'artifacts/fixture');
  const specPath = join(root, 'specs/fixture.run-B.json');
  const packet = { path: join(dir, 'authoring.run-B.md'), catalogPath: join(dir, 'author-catalog.run-B.json'),
    specPath, sourceSha256: hash(source) };
  writeFileSync(packet.path, 'Fonte e contratto di prova.');
  writeFileSync(packet.catalogPath, '{}');
  packet.catalogSha256 = hash('{}');
  const statePath = join(dir, 'turno.json');
  const turno = { slug: 'fixture', cliente: 'Cliente fixture', run: 'B', owner: 'tick-old', fasi: {},
    intake: { markdownSha256: hash(source) }, authoringPacket: packet };
  const spec = { client: turno.cliente, run: 'B', source_doc: 'client-docs/fixture/documento-operativo.md',
    source_sha256: hash(source), setup: {}, authoring_progress: { complete: !partial },
    workflows: [{ name: 'Black Friday', source_section: 'riga 2',
      steps: [{ type: 'custom_code', name: 'Calcola data', code: 'const day = 1 + ((5-first.getUTCDay()+7)%7) + 21;' }] }] };
  const rejectedBytes = JSON.stringify(spec, null, 2) + '\n';
  const authorWrites = bytes => async (command, args) => {
    if (args.includes('--access-log')) {
      writeFileSync(specPath, bytes);
      writeFileSync(args[args.indexOf('--access-log') + 1], AUTHOR_REFERENCE_FILES.filter(r => r.required).map(r => {
        const path = join(root, r.path), text = readFileSync(path, 'utf8');
        const total = text.replace(/\r?\n$/, '').split(/\r?\n/).length;
        return JSON.stringify({ path, sha256: hash(text), offset: 1, lines: total, total_lines: total });
      }).join('\n') + '\n');
    } else if (!args.includes('author-check')) writeReview(args, REJECTED);
    return { code: 0, elapsedMs: 1 };
  };
  const authorRejected = async bytes => {
    await assert.rejects(authorAndReview({ root, turno, packet, execute: authorWrites(bytes) }), partial ? /spec parziale salvato/ : /review semantica bloccante/);
    turno.author.status = 'failed';
    writeJsonAtomic(statePath, turno);
  };
  await authorRejected(rejectedBytes);
  if (partial) await authorRejected(rejectedBytes);
  const corrected = structuredClone(spec);
  corrected.authoring_progress.complete = true;
  corrected.workflows[0].steps[0].code = 'const day = 1 + ((4-first.getUTCDay()+7)%7) + 22;';
  const candidateBytes = JSON.stringify(corrected, null, 2) + '\n';
  return { root, dir, specPath, packet, statePath, turno, rejectedBytes, candidateBytes, authorRejected, authorWrites,
    candidatePath: humanCorrectionCandidatePath(root, turno) };
}

// Le prove di lettura dell'autore (runtime.mjs boundAuthorCheckpoint e la continuazione
// progressiva) vogliono un access log stringa: una correzione umana non ne ha.
function checkpointsWithoutAccessProof(turno) {
  return [['author', turno.author], ...(turno.authorHistory ?? []).map((row, i) => [`authorHistory/${i}`, row])].flatMap(([where, row]) => [
    ...('accessLog' in row && typeof row.accessLog !== 'string' ? [`${where}/accessLog`] : []),
    ...Object.entries(row).filter(([key, value]) => /checkpoint$/i.test(key) && value && typeof value.accessLog !== 'string').map(([key]) => `${where}/${key}`),
  ]);
}

const reorderedKeys = value => Array.isArray(value) ? value.map(reorderedKeys)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, inner]) => [key, reorderedKeys(inner)])) : value;

function reviewer(verdict, calls, ctx) {
  return async (command, args) => {
    calls.push(args);
    if (args.includes('--access-log')) throw new Error('la correzione non deve chiamare l\'autore');
    if (args.includes('author-check')) {
      assert.equal(readFileSync(ctx.specPath, 'utf8'), ctx.candidateBytes, 'il preflight vede lo spec corretto');
      return { code: 0, elapsedMs: 1 };
    }
    writeReview(args, verdict);
    return { code: 0, elapsedMs: 1 };
  };
}

test('correzione umana: preflight e review sullo spec corretto, poi approved e recoveryAction implement', async t => {
  const ctx = await rejectedTurn(t);
  assert.equal(ctx.turno.author.feedback.kind, 'semantic-review');
  assert.equal(recoveryAction(ctx.turno), 'author');
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const calls = [];
  const result = await reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('author-check'));
  assert.match(readFileSync(calls[1][calls[1].indexOf('--query-file') + 1], 'utf8'), /\(4-first\.getUTCDay\(\)\+7\)%7\) \+ 22/);
  const saved = readJsonState(ctx.statePath);
  assert.equal(saved.author.status, 'approved');
  assert.equal(saved.author.specSha256, hash(ctx.candidateBytes));
  assert.equal(readFileSync(ctx.specPath, 'utf8'), ctx.candidateBytes);
  validateSemanticReview(JSON.parse(readFileSync(saved.author.reviewPath, 'utf8')), result.specSha256);
  assert.equal(saved.humanCorrections.length, 1);
  assert.match(saved.humanCorrections[0].canonicalSha, /^[0-9a-f]{64}$/);
  assert.deepEqual(checkpointsWithoutAccessProof(saved), []);
  assert.deepEqual({ ...saved.humanCorrections[0], at: undefined, finishedAt: undefined, reviewPath: undefined, canonicalSha: undefined }, {
    policy: 'human-spec-correction-review-v1', origin: 'semantic-rejected', by: BY, reason: REASON, previousSha: hash(ctx.rejectedBytes),
    newSha: hash(ctx.candidateBytes), sourceSha256: ctx.turno.intake.markdownSha256,
    changedPaths: ['/workflows/0/steps/0/code'], candidate: 'artifacts/fixture/spec-correction.run-B.json',
    status: 'approved', at: undefined, finishedAt: undefined, reviewPath: undefined, canonicalSha: undefined });
  assert.equal(saved.author.humanCorrection.status, 'approved');
  assert.ok(saved.authorHistory.some(row => row.feedback?.specSha256 === hash(ctx.rejectedBytes)));
  assert.ok(saved.author.specArchives.some(row => row.sha256 === hash(ctx.candidateBytes)));
  assert.equal(recoveryAction(saved), 'implement');
});

test('correzione rifiutata se il candidato e identico allo spec respinto', async t => {
  const ctx = await rejectedTurn(t);
  writeFileSync(ctx.candidatePath, ctx.rejectedBytes);
  const before = readFileSync(ctx.statePath, 'utf8');
  const calls = [];
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /identico/);
  assert.equal(calls.length, 0);
  assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
  assert.equal(readFileSync(ctx.specPath, 'utf8'), ctx.rejectedBytes);
});

test('correzione rifiutata se il candidato e lo spec respinto con chiavi riordinate e senza spazi', async t => {
  const ctx = await rejectedTurn(t);
  writeFileSync(ctx.candidatePath, JSON.stringify(reorderedKeys(JSON.parse(ctx.rejectedBytes))));
  const calls = [];
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /identico/);
  assert.equal(calls.length, 0);
});

test('correzione rifiutata se il candidato e lo spec di un tentativo precedente dell\'autore', async t => {
  const ctx = await rejectedTurn(t);
  await ctx.authorRejected(ctx.candidateBytes.replace('+ 22;', '+ 23;'));
  assert.equal(ctx.turno.author.attempts, 2);
  writeFileSync(ctx.candidatePath, ctx.rejectedBytes);
  const calls = [];
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /identico/);
  assert.equal(calls.length, 0);
});

test('tre correzioni per la stessa fonte, poi la quarta e rifiutata prima di ogni review', async t => {
  const ctx = await rejectedTurn(t);
  const calls = [];
  let turno = ctx.turno;
  for (const day of [22, 23, 24]) {
    ctx.candidateBytes = ctx.candidateBytes.replace(/\+ \d+;/, `+ ${day};`);
    writeFileSync(ctx.candidatePath, ctx.candidateBytes);
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno, by: BY, reason: REASON, execute: reviewer(REJECTED, calls, ctx) }), /review semantica bloccante/);
    turno = readJsonState(ctx.statePath);
  }
  assert.deepEqual(turno.humanCorrections.map(entry => entry.status), ['rejected', 'rejected', 'rejected']);
  assert.deepEqual(checkpointsWithoutAccessProof(turno), []);
  ctx.candidateBytes = ctx.candidateBytes.replace(/\+ \d+;/, '+ 25;');
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const before = readFileSync(ctx.statePath, 'utf8'), reviews = calls.length;
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /3 correzioni/);
  assert.equal(calls.length, reviews);
  assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
});

for (const [label, mutate] of [
  ['apply gia registrato', turno => { turno.fasi.apply = { exit: 0 }; }],
  ['spec gia registrato', turno => { turno.fasi.spec = { at: 'x' }; }],
  ['implementazione richiesta', turno => { turno.worker = { implementationRequested: true }; }],
]) {
  test(`correzione rifiutata con ${label}`, async t => {
    const ctx = await rejectedTurn(t);
    mutate(ctx.turno);
    writeFileSync(ctx.candidatePath, ctx.candidateBytes);
    const calls = [];
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /spec, apply o implementazione/);
    assert.equal(calls.length, 0);
    assert.equal(readFileSync(ctx.specPath, 'utf8'), ctx.rejectedBytes);
  });
}

test('doppio uso: lo stesso contenuto non ha una seconda review, ne dopo un rifiuto ne dopo l\'approvazione', async t => {
  const ctx = await rejectedTurn(t);
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const calls = [];
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(REJECTED, calls, ctx) }), /review semantica bloccante/);
  assert.equal(calls.length, 2);
  let saved = readJsonState(ctx.statePath);
  assert.equal(saved.author.status, 'failed');
  assert.equal(saved.humanCorrections[0].status, 'rejected');
  assert.equal(recoveryAction(saved), 'author');
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno: saved, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /identico a uno gia respinto o gia rivisto/);
  assert.equal(calls.length, 2);
  // Una correzione diversa e' un'altra azione umana, con la sua sola review.
  ctx.candidateBytes = ctx.candidateBytes.replace('+ 22;', '+ 22; ');
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  await reviewHumanSpecCorrection({ ...ctx, turno: saved, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) });
  saved = readJsonState(ctx.statePath);
  assert.equal(saved.author.status, 'approved');
  assert.deepEqual(saved.humanCorrections.map(e => e.status), ['rejected', 'approved']);
  assert.equal(saved.humanCorrections[1].previousSha, saved.humanCorrections[0].newSha);
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno: saved, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /autore fallito per review semantica/);
  assert.equal(calls.length, 4);
});

test('correzione rifiutata senza autore o motivo, o se specs/ e stato toccato fuori dalla pipeline', async t => {
  const ctx = await rejectedTurn(t);
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const calls = [];
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: '', reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /--by/);
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: 'x', execute: reviewer(APPROVED, calls, ctx) }), /--reason/);
  writeFileSync(ctx.specPath, ctx.candidateBytes);
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /modificato fuori dalla pipeline/);
  writeFileSync(ctx.specPath, ctx.rejectedBytes);
  writeFileSync(ctx.candidatePath, ctx.candidateBytes.replace('"source_sha256": "', '"source_sha256": "0'));
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /non legato a cliente, run e fonte/);
  assert.equal(calls.length, 0);
});

test('worker --review-correction: lock sul cliente, solo review, nessuna implementazione', async t => {
  const ctx = await rejectedTurn(t);
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const locks = [], calls = [];
  const result = await runTurnoWorker({ root: ctx.root, owner: 'manuale-fixture', pid: 77, env: {},
    resumeClient: 'fixture', reviewCorrection: true, correctionBy: BY, correctionReason: REASON,
    lock: (...args) => { locks.push(args); return { code: 0, out: 'ok' }; }, releaseOwned: () => locks.push(['releaseOwned']), beat: () => {},
    author() { throw new Error('l\'autore non deve partire'); },
    correct: reviewHumanSpecCorrection,
    execute: async (command, args, options) => {
      assert.equal(options.env.GHL_CRON_OWNER, 'manuale-fixture');
      assert.ok(!args.includes('implementa') && !args.includes('prepara') && !args.includes('riprendi'));
      return reviewer(APPROVED, calls, ctx)(command, args);
    } });
  assert.deepEqual(result, { status: 'review-approved', slug: 'fixture', code: 0 });
  assert.deepEqual(locks.find(args => args[1] === 'take' && args[2] === 'fixture'), ['.locks/clienti/fixture', 'take', 'fixture', 'correzione-spec']);
  assert.deepEqual(locks.slice(-2), [['releaseOwned'], ['.locks/slot-1', 'release']]);
  const saved = readJsonState(ctx.statePath);
  assert.equal(saved.worker.status, 'review-approved');
  assert.equal(saved.worker.implementationRequested, undefined);
  assert.equal(recoveryAction(saved), 'implement');
  await assert.rejects(runTurnoWorker({ root: ctx.root, owner: 'x', resumeClient: 'fixture', reviewCorrection: true, retryAuthor: true, lock: () => ({ code: 0 }) }), /--review-correction/);
});

test('worker --review-correction rifiutato dal cancello non modifica turno.json', async t => {
  const ctx = await rejectedTurn(t);
  writeFileSync(ctx.candidatePath, ctx.rejectedBytes);
  const before = readFileSync(ctx.statePath, 'utf8');
  const result = await runTurnoWorker({ root: ctx.root, owner: 'manuale-fixture', env: {}, resumeClient: 'fixture',
    reviewCorrection: true, correctionBy: BY, correctionReason: REASON, lock: () => ({ code: 0, out: 'ok' }),
    author() { throw new Error('no'); }, correct() { throw new Error('la review non deve partire'); },
    execute() { throw new Error('nessun comando'); } });
  assert.equal(result.code, 1);
  assert.match(result.error, /identico/);
  assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
});

test('partial completion: archived bound partial enters the same checks without a new attempt or apply', async t => {
  const ctx = await rejectedTurn(t, { partial: true });
  assert.equal(ctx.turno.author.attempts, 2);
  assert.equal(ctx.turno.author.feedback, undefined);
  const previousAuthor = structuredClone(ctx.turno.author);
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const calls = [], locks = [];
  const result = await runTurnoWorker({ root: ctx.root, owner: 'partial-completion', env: {}, resumeClient: 'fixture',
    reviewCorrection: true, correctionBy: BY, correctionReason: REASON,
    lock: (...args) => { locks.push(args); return { code: 0 }; }, releaseOwned() {}, beat() {},
    author() { throw new Error('no new author'); }, correct: reviewHumanSpecCorrection,
    execute: reviewer(APPROVED, calls, ctx) });
  assert.deepEqual(result, { status: 'review-approved', slug: 'fixture', code: 0 });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('author-check'));
  assert.ok(!calls.some(args => args.includes('implementa') || args.includes('--access-log')));
  assert.ok(locks.some(args => args[0] === '.locks/clienti/fixture' && args[1] === 'take'));
  const saved = readJsonState(ctx.statePath);
  assert.equal(saved.author.status, 'approved');
  assert.equal(saved.author.attempts, previousAuthor.attempts);
  assert.equal(saved.authorRecovery, undefined);
  assert.equal(saved.authorProgressRecovery, undefined);
  assert.equal(saved.worker.implementationRequested, undefined);
  assert.deepEqual(saved.fasi, {});
  assert.ok(saved.authorHistory.some(row => row.partialCheckpoint?.binding.specSha256 === hash(ctx.rejectedBytes)));
  assert.deepEqual(checkpointsWithoutAccessProof(saved), []);
  assert.equal(saved.humanCorrections[0].origin, 'bound-partial');
  assert.equal(saved.humanCorrections[0].previousSha, hash(ctx.rejectedBytes));
  assert.equal(readFileSync(ctx.specPath, 'utf8'), ctx.candidateBytes);
  assert.equal(recoveryAction(saved), 'implement');
});

test('partial completion: rejection, content uniqueness and the three-correction ledger stay enforced', async t => {
  const ctx = await rejectedTurn(t, { partial: true });
  let turno = ctx.turno;
  const calls = [];
  for (const day of [22, 23, 24]) {
    ctx.candidateBytes = ctx.candidateBytes.replace(/\+ \d+;/, `+ ${day};`);
    writeFileSync(ctx.candidatePath, ctx.candidateBytes);
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno, by: BY, reason: REASON, execute: reviewer(REJECTED, calls, ctx) }), /review semantica bloccante/);
    turno = readJsonState(ctx.statePath);
    assert.equal(turno.author.status, 'failed');
    const before = readFileSync(ctx.statePath, 'utf8');
    writeFileSync(ctx.candidatePath, JSON.stringify(reorderedKeys(JSON.parse(ctx.candidateBytes))));
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), day === 24 ? /3 correzioni/ : /identico/);
    assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
  }
  assert.equal(calls.length, 6);
  assert.deepEqual(turno.humanCorrections.map(row => [row.origin, row.status]), Array(3).fill(['bound-partial', 'rejected']));
  assert.equal(turno.author.attempts, 2);
});

for (const failure of ['offline', 'semantic']) {
  test(`partial completion can be corrected after ${failure} rejection with its original provenance`, async t => {
    const ctx = await rejectedTurn(t, { partial: true });
    writeFileSync(ctx.candidatePath, ctx.candidateBytes);
    const calls = [];
    const execute = failure === 'semantic' ? reviewer(REJECTED, calls, ctx) : async (command, args) => {
      calls.push(args);
      assert.ok(args.includes('author-check'));
      return { code: 1, output: 'missing source requirement', elapsedMs: 1 };
    };
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute }), /review semantica bloccante|missing source requirement/);
    const saved = readJsonState(ctx.statePath);
    assert.equal(saved.author.humanCorrection.origin, 'bound-partial');
    assert.equal(saved.author.humanCorrection.status, failure === 'semantic' ? 'rejected' : 'failed');
    ctx.candidateBytes = ctx.candidateBytes.replace('+ 22;', '+ 23;');
    writeFileSync(ctx.candidatePath, ctx.candidateBytes);
    await reviewHumanSpecCorrection({ ...ctx, turno: saved, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) });
    const approved = readJsonState(ctx.statePath);
    assert.equal(approved.author.status, 'approved');
    assert.equal(approved.author.attempts, 2);
    assert.deepEqual(approved.humanCorrections.map(row => row.origin), ['bound-partial', 'bound-partial']);
    assert.equal(recoveryAction(approved), 'implement');
  });
}

test('partial completion revalidates original access proof after a rejected correction', async t => {
  const ctx = await rejectedTurn(t, { partial: true });
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: reviewer(REJECTED, [], ctx) }), /review semantica bloccante/);
  const saved = readJsonState(ctx.statePath);
  writeFileSync(ctx.turno.authorHistory.findLast(row => row.partialCheckpoint).partialCheckpoint.accessLog, '');
  ctx.candidateBytes = ctx.candidateBytes.replace('+ 22;', '+ 23;');
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const before = readFileSync(ctx.statePath, 'utf8'), specBefore = readFileSync(ctx.specPath, 'utf8');
  const calls = [];
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno: saved, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /checkpoint parziale/);
  assert.equal(calls.length, 0);
  assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
  assert.equal(readFileSync(ctx.specPath, 'utf8'), specBefore);
});

function rewritePartialEvidence(ctx, mutate) {
  const spec = JSON.parse(ctx.rejectedBytes);
  mutate(spec);
  const bytes = JSON.stringify(spec), digest = hash(bytes);
  writeFileSync(ctx.specPath, bytes);
  const file = join(ctx.dir, 'author-specs.run-B', `attempt-${ctx.turno.author.attempts}.${digest}.json`);
  writeFileSync(file, bytes);
  ctx.turno.author.specArchives.push({ path: relative(ctx.root, file), sha256: digest });
  ctx.turno.author.partialCheckpoint.binding.specSha256 = digest;
}

for (const [label, mutate] of [
  ['missing checkpoint', ctx => { delete ctx.turno.author.partialCheckpoint; }],
  ['unrelated failure', ctx => { delete ctx.turno.author.partialCheckpoint; ctx.turno.author.feedback = { kind: 'offline-preflight' }; }],
  ['checkpoint status', ctx => { ctx.turno.author.partialCheckpoint.status = 'review-pending'; }],
  ['checkpoint workflow count', ctx => { ctx.turno.author.partialCheckpoint.workflowCount++; }],
  ['checkpoint binding', ctx => { ctx.turno.author.partialCheckpoint.binding.slug = 'other'; }],
  ['non-partial archived spec', ctx => rewritePartialEvidence(ctx, spec => { spec.authoring_progress.complete = true; })],
  ['malformed partial setup', ctx => rewritePartialEvidence(ctx, spec => { spec.setup = []; })],
  ['partial missing source section', ctx => rewritePartialEvidence(ctx, spec => { spec.workflows[0].source_section = ''; })],
  ['partial bound to another source', ctx => rewritePartialEvidence(ctx, spec => { spec.source_sha256 = '0'.repeat(64); })],
  ['malformed access proof', ctx => { writeFileSync(ctx.turno.author.partialCheckpoint.accessLog, '{'); }],
  ['missing access proof', ctx => { rmSync(ctx.turno.author.partialCheckpoint.accessLog); }],
  ['incomplete access proof', ctx => { writeFileSync(ctx.turno.author.partialCheckpoint.accessLog, ''); }],
  ['access outside client', ctx => { ctx.turno.author.partialCheckpoint.accessLog = join(ctx.root, 'author-access.outside.jsonl'); }],
  ['stale packet', ctx => { writeFileSync(ctx.packet.path, 'changed packet'); }],
  ['packet spec binding', ctx => { ctx.packet.specPath = ctx.turno.authoringPacket.specPath = join(ctx.root, 'specs/other.json'); }],
  ['packet source binding', ctx => { ctx.packet.sourceSha256 = ctx.turno.authoringPacket.sourceSha256 = '0'.repeat(64); }],
  ['catalog digest', ctx => { ctx.packet.catalogSha256 = ctx.turno.authoringPacket.catalogSha256 = '0'.repeat(64); }],
  ['stale catalog', ctx => { writeFileSync(ctx.packet.catalogPath, '{"changed":true}'); }],
  ['stale source', ctx => { writeFileSync(join(ctx.root, 'client-docs/fixture/documento-operativo.md'), 'changed source'); }],
  ['stale notes', ctx => { writeFileSync(join(ctx.root, 'client-docs/fixture/NOTE.md'), 'new notes'); }],
  ['stale reference', ctx => { writeFileSync(join(ctx.root, AUTHOR_REFERENCE_FILES[0].path), 'changed reference'); }],
  ['missing archive', ctx => { ctx.turno.author.specArchives = []; ctx.turno.authorHistory = []; }],
  ['altered archive', ctx => { writeFileSync(join(ctx.root, ctx.turno.author.specArchive.path), '{}'); }],
  ['symlink archive', ctx => {
    const file = join(ctx.root, ctx.turno.author.specArchive.path);
    rmSync(file); symlinkSync(ctx.specPath, file);
  }],
  ['spec changed outside pipeline', ctx => { writeFileSync(ctx.specPath, ctx.candidateBytes); }],
  ['incomplete candidate', ctx => { ctx.candidateBytes = ctx.candidateBytes.replace('"complete": true', '"complete": false'); }],
  ['same archived content', ctx => { ctx.candidateBytes = JSON.stringify(reorderedKeys(JSON.parse(ctx.rejectedBytes))); }],
  ['wrong candidate source', ctx => { ctx.candidateBytes = ctx.candidateBytes.replace(ctx.turno.intake.markdownSha256, '0'.repeat(64)); }],
  ['spec already recorded', ctx => { ctx.turno.fasi.spec = { at: 'already' }; }],
  ['apply already recorded', ctx => { ctx.turno.fasi.apply = { exit: 0 }; }],
  ['implementation requested', ctx => { ctx.turno.worker = { implementationRequested: true }; }],
]) {
  test(`partial completion rejects ${label} without state or spec mutation`, async t => {
    const ctx = await rejectedTurn(t, { partial: true });
    mutate(ctx);
    writeJsonAtomic(ctx.statePath, ctx.turno);
    writeFileSync(ctx.candidatePath, ctx.candidateBytes);
    const before = readFileSync(ctx.statePath, 'utf8'), specBefore = readFileSync(ctx.specPath, 'utf8');
    const inMemory = structuredClone(ctx.turno);
    const execute = () => { throw new Error('NO_COMMAND_ALLOWED'); };
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute }), error => !error.message.includes('NO_COMMAND_ALLOWED'));
    assert.deepEqual(ctx.turno, inMemory);
    assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
    assert.equal(readFileSync(ctx.specPath, 'utf8'), specBefore);
    const result = await runTurnoWorker({ root: ctx.root, owner: 'partial-rejected', env: {}, resumeClient: 'fixture',
      reviewCorrection: true, correctionBy: BY, correctionReason: REASON,
      lock: () => ({ code: 0 }), releaseOwned() {}, beat() {},
      author: execute, correct: reviewHumanSpecCorrection, execute });
    assert.equal(result.code, 1);
    assert.doesNotMatch(result.error, /NO_COMMAND_ALLOWED/);
    assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
    assert.equal(readFileSync(ctx.specPath, 'utf8'), specBefore);
  });
}

// Un worker ucciso a meta' correzione non passa da nessun catch: su disco resta l'ultimo salvataggio.
async function correzioneInterrotta(ctx, fase) {
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  if (fase === 'prima di installare il candidato') {
    // Il ledger e' salvato, poi la scrittura in specs/ non parte: il file temporaneo esiste gia'.
    const tmp = `${ctx.specPath}.correction-${process.pid}`;
    writeFileSync(tmp, '');
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: async () => assert.fail('nessun controllo prima dello spec') }), /EEXIST/);
    rmSync(tmp);
    return readJsonState(ctx.statePath);
  }
  let checkpoint;
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, by: BY, reason: REASON, execute: async (command, args) => {
    if (args.includes('author-check') && fase === 'review') return { code: 0, elapsedMs: 1 };
    checkpoint = readFileSync(ctx.statePath);
    throw new Error('worker ucciso');
  } }), /worker ucciso/);
  writeFileSync(ctx.statePath, checkpoint);
  return readJsonState(ctx.statePath);
}

for (const [fase, stato, inSpecs] of [['author-check', 'checking', 'candidateBytes'], ['review', 'reviewing', 'candidateBytes'], ['prima di installare il candidato', 'checking', 'rejectedBytes']]) {
  test(`un crash durante una correzione umana (${fase}) lascia ripresentare una correzione nuova, senza tentativi resi all'autore`, async t => {
    const ctx = await rejectedTurn(t);
    const interrotta = await correzioneInterrotta(ctx, fase);
    assert.equal(interrotta.author.status, stato);
    assert.equal(interrotta.author.humanCorrection.status, 'reviewing');
    assert.equal(readFileSync(ctx.specPath, 'utf8'), ctx[inSpecs]);
    assert.deepEqual(authorBudget(interrotta), { counted: 1, infrastructure: 0, limit: 4, exhausted: false });
    const calls = [];
    // Il contenuto interrotto resta consumato: il ledger e' scritto prima di toccare specs/.
    await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno: structuredClone(interrotta), by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) }), /identico a uno gia respinto o gia rivisto/);
    ctx.candidateBytes = ctx.candidateBytes.replace('+ 22;', '+ 22; ');
    writeFileSync(ctx.candidatePath, ctx.candidateBytes);
    await reviewHumanSpecCorrection({ ...ctx, turno: interrotta, by: BY, reason: REASON, execute: reviewer(APPROVED, calls, ctx) });
    const saved = readJsonState(ctx.statePath);
    assert.equal(calls.length, 2);
    assert.equal(saved.author.status, 'approved');
    assert.deepEqual(saved.humanCorrections.map(row => row.status), ['reviewing', 'approved']);
    assert.equal(saved.humanCorrections[1].previousSha, hash(ctx[inSpecs] === ctx.rejectedBytes ? ctx.rejectedBytes : readFileSync(join(ctx.root, saved.authorHistory.at(-1).specArchive.path))));
    assert.equal(readFileSync(ctx.specPath, 'utf8'), ctx.candidateBytes);
    assert.equal(authorBudget(saved).counted, 1);
    assert.equal(recoveryAction(saved), 'implement');
  });
}

test('una correzione in corso non si ripresenta se specs/ non contiene ne il candidato ne lo spec di prima', async t => {
  const ctx = await rejectedTurn(t);
  const interrotta = await correzioneInterrotta(ctx, 'author-check');
  writeFileSync(ctx.specPath, ctx.candidateBytes.replace('+ 22;', '+ 23;'));
  ctx.candidateBytes = ctx.candidateBytes.replace('+ 22;', '+ 22; ');
  writeFileSync(ctx.candidatePath, ctx.candidateBytes);
  const before = readFileSync(ctx.statePath, 'utf8');
  await assert.rejects(reviewHumanSpecCorrection({ ...ctx, turno: interrotta, by: BY, reason: REASON, execute: reviewer(APPROVED, [], ctx) }), /modificato fuori dalla pipeline/);
  assert.equal(readFileSync(ctx.statePath, 'utf8'), before);
});

// Lo spec di questa fixture non e' legato a un punto di ripresa del solo controllo: il giro dopo lo
// riscriverebbe, quindi anche exit 2 e timeout consumano il tentativo (author-offline-recovery per l'altro caso).
for (const [nome, esito] of [['esce con 2', { code: 2, output: 'CONTROLLO_NON_ESEGUIBILE\ninventario assente' }],
  ['scade', { code: null, timedOut: true }], ['respinge lo spec', { code: 1, output: 'SPEC_ERRATO\nworkflow senza passi' }]]) {
  test(`un controllo offline che ${nome} senza punto di ripresa consuma un tentativo dell'autore`, async t => {
    const ctx = await rejectedTurn(t);
    const scrive = ctx.authorWrites(ctx.candidateBytes);
    await assert.rejects(authorAndReview({ root: ctx.root, turno: ctx.turno, packet: ctx.packet,
      execute: (command, args) => args.includes('author-check') ? { ...esito, elapsedMs: 1 } : scrive(command, args) }));
    const saved = readJsonState(ctx.statePath);
    assert.equal(saved.author.attempts, 2);
    assert.equal(saved.author.status, 'failed');
    assert.equal(saved.author.failureKind, undefined);
    assert.deepEqual(authorBudget(saved), { counted: 2, infrastructure: 0, limit: 4, exhausted: false });
  });
}
