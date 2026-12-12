import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BARRIERA, cronLock, envLock, leggiLock, slotFile } from '../src/turno/locks.mjs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { runTurnoTick, activeTurnoLock } from '../scripts/turno-tick.mjs';
import { runTurnoWorker, preparedTurn } from '../scripts/turno-worker.mjs';
import { writeJsonAtomic, readJsonState } from '../../engine/src/runtime/state.mjs';
import { createHash } from 'node:crypto';
import { AUTHOR_REFERENCE_FILES } from '../../engine/src/author/authoring.mjs';
import { authorAndReview } from '../src/turno/runtime.mjs';
import { reopenAuthorBudget } from '../src/turno/author-recovery.mjs';
import { requirement, reviewV3, structuredSpec } from './helpers/spec-strutturato.mjs';
import { AGENT } from './helpers/workspace.mjs';
const TURNO_SCRIPT = join(AGENT, 'scripts', 'turno.mjs');
const WORKER_SCRIPT = join(AGENT, 'scripts', 'turno-worker.mjs');

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';

const PROJECT = fileURLToPath(new URL('../', import.meta.url));
const OWNER = 'tick-test-123';
function handoff(state) {
  state.reviewFileId = 'review-fixture';
  state.fasi.consegna = { sha256: 'reviewhash' };
  state.fasi.drive03 = { at: '2026-10-02T00:00:00Z' };
  state.fasi.slack = { status: 'sent' };
  state.slackDelivery = { recipient: { id: 'U123' }, messages: {
    channel: { status: 'sent', ts: '123.456' }, dm: { status: 'sent', ts: '123.457' } } };
}
const fixture = (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ghl-worker-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'artifacts/test-client'), { recursive: true });
  mkdirSync(join(root, 'specs'));
  const packet = { path: join(root, 'artifacts/test-client/authoring.run-AI1.md'), specPath: join(root, 'specs/test-client.run-AI1.json'), sourceSha256: 'sourcehash' };
  writeFileSync(packet.path, 'authoring packet');
  const statePath = join(root, 'artifacts/test-client/turno.json');
  const turno = { owner: OWNER, slug: 'test-client', run: 'AI1', intake: { markdownSha256: 'sourcehash' }, fasi: {} };
  writeJsonAtomic(statePath, turno);
  const output = `SCRIVI_SPEC ${JSON.stringify({ slug: turno.slug, owner: OWNER, packet })}\n`;
  return { root, packet, statePath, turno, output };
};

test('tick exits on occupied lock without launching a worker or LLM', () => {
  assert.deepEqual(runTurnoTick({ root: '/unused', locked: () => true, launch() { throw new Error('must not launch'); } }), { status: 'busy', code: 0 });
});

test('tick never overrides live PID proof, expired dead lock goes to authoritative lock helper', (t) => {
  const f = fixture(t), dir = join(f.root, '.cron.lock.d');
  mkdirSync(dir);
  assert.equal(activeTurnoLock(f.root), false, 'directory orfana, nessuna presa in corso');
  const now = Date.parse('2026-10-01T20:00:00Z');
  writeFileSync(join(dir, 'state'), 'old-owner\n2026-10-01T10:00:00Z\ntest-client\nauthor\n123\n456\n');
  assert.equal(activeTurnoLock(f.root, { now: () => now, isAlive: () => true }), true);
  assert.equal(activeTurnoLock(f.root, { now: () => now, isAlive: () => false }), false);
  writeFileSync(join(dir, 'state'), 'old-owner\n2026-10-01T19:00:00Z\ntest-client\nauthor\n123\n456\n');
  assert.equal(activeTurnoLock(f.root, { now: () => now, isAlive: () => false }), true);
});

test('tick: un lock di manutenzione senza pid resta attivo anche dopo 5 ore', (t) => {
  const f = fixture(t), dir = join(f.root, '.cron.lock.d');
  mkdirSync(dir);
  const now = Date.parse('2026-10-01T20:00:00Z');
  writeFileSync(join(dir, 'state'), 'manuale-operatore\n2026-10-01T15:00:00Z\n-\nmanutenzione\n\n\n');
  assert.equal(activeTurnoLock(f.root, { now: () => now, isAlive: () => false }), true);
  writeFileSync(join(dir, 'state'), 'manuale-operatore\n2026-10-01T15:00:00Z\n-\nraccolta\n\n\n');
  assert.equal(activeTurnoLock(f.root, { now: () => now, isAlive: () => false }), false);
});

test('tick launches one detached versioned worker with shared ownership and returns', (t) => {
  const f = fixture(t), calls = [];
  const result = runTurnoTick({ root: f.root, locked: () => false, now: () => 123, nonce: () => 'nonce', env: {}, launch(command, args, options) {
    calls.push({ command, args, options }); return { pid: 456, on() {}, unref() { calls.push('unref'); } };
  } });
  assert.equal(result.owner, 'tick-123-nonce');
  assert.equal(result.pid, 456);
  assert.deepEqual(calls[0].args, [WORKER_SCRIPT, '--owner', 'tick-123-nonce']);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.env.HERMES_SESSION_ID, 'tick-123-nonce');
  assert.equal(calls[0].options.env.GHL_CRON_OWNER, 'tick-123-nonce');
  assert.equal(calls[1], 'unref');
});

test('packet binds source, slug, owner, persisted turno and output paths', (t) => {
  const f = fixture(t);
  assert.equal(preparedTurn(f.output, { root: f.root, owner: OWNER }).turno.slug, 'test-client');
  assert.throws(() => preparedTurn(f.output.replace('test-client', '../wrong'), { root: f.root, owner: OWNER }), /slug/);
  assert.throws(() => preparedTurn(f.output, { root: f.root, owner: 'other' }), /proprietario/);
  assert.throws(() => preparedTurn(f.output + f.output, { root: f.root, owner: OWNER }), /solo packet/);
  const mismatched = f.output.replace('sourcehash', 'differenthash');
  assert.throws(() => preparedTurn(mismatched, { root: f.root, owner: OWNER }), /binding/);
});

test('worker takes a slot before prepare, keeps pid ownership through all commands, and releases what it owns', async (t) => {
  const f = fixture(t), calls = [];
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, pid: 42, env: {},
    lock: (...args) => { calls.push(['lock', ...args]); return { code: 0, out: 'owned' }; },
    releaseOwned: () => calls.push(['releaseOwned']), beat: () => {},
    execute: async (command, args, options) => {
      calls.push(['execute', args]);
      assert.equal(options.env.GHL_CRON_WORKER_PID, '42');
      assert.equal(options.env.GHL_CRON_OWNER, OWNER);
      if (args.includes('prepara')) return { code: 0, output: f.output };
      assert.deepEqual(args, [TURNO_SCRIPT, 'implementa', '--client', 'test-client', '--foreground']);
      assert.equal(options.timeoutMs, 60 * 60_000);
      assert.match(options.env.GHL_IMPLEMENTATION_DEADLINE_AT, /^\d{4}-\d{2}-\d{2}T.*Z$/);
      const state = readJsonState(f.statePath);
      assert.equal(state.worker.implementationDeadlineAt, options.env.GHL_IMPLEMENTATION_DEADLINE_AT);
      state.fasi.apply = { exit: 0 };
      state.esito = { stato: 'verificato in draft', pulito: true };
      handoff(state);
      writeJsonAtomic(f.statePath, state);
      return { code: 0, output: '' };
    },
    author: async ({ turno }) => { calls.push(['author']); turno.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(f.statePath, turno); },
  });
  assert.deepEqual(result, { status: 'completed', slug: 'test-client', code: 0 });
  assert.deepEqual(calls[0], ['lock', '.locks/slot-1', 'take', '-', 'worker']);
  assert.deepEqual(calls[1][0], 'execute', 'the slot is the only lock the worker takes itself');
  assert.deepEqual(calls.slice(-2), [['releaseOwned'], ['lock', '.locks/slot-1', 'release']]);
  assert.equal(calls.filter((c) => c[0] === 'execute').length, 2);
  assert.equal(readJsonState(f.statePath).worker.implementationRequested, true);
});

test('exit zero senza apply e consegna non viene dichiarato completed', async (t) => {
  const f = fixture(t);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async (_command, args) => args.includes('prepara') ? { code: 0, output: f.output } : { code: 0, output: 'SPEC_ERRATO' },
    author: async ({ turno }) => { turno.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(f.statePath, turno); } });
  assert.equal(result.code, 1);
  assert.match(result.error, /senza esito/);
  assert.equal(readJsonState(f.statePath).worker.status, 'failed');
});

test('worker treats an expected ripresa refusal as idle and releases its slot', async t => {
  const f = fixture(t), calls = [];
  f.turno.author = { attempts: 4, status: 'failed' };
  writeJsonAtomic(f.statePath, f.turno);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, resumeClient: 'test-client', retryAuthor: true,
    lock: (...args) => { calls.push(args); return { code: 0 }; },
    releaseOwned: () => calls.push(['releaseOwned']), beat: () => {},
    execute: async (_command, args) => args.includes('riprendi')
      ? { code: 2, output: 'RIPRESA_RIFIUTATA apply incompleto\n' }
      : { code: 0 },
    author: async () => { throw new Error('author must not run'); },
  });
  assert.deepEqual(result, { status: 'rejected', slug: 'test-client', code: 0 });
  assert.deepEqual(calls.slice(-2), [['releaseOwned'], ['.locks/slot-1', 'release']]);
});

test('recovery directive runs only finalization without LLM or implementation', async t => {
  const f = fixture(t), calls = [];
  f.turno.fasi.apply = { exit: 1 };
  writeJsonAtomic(f.statePath, f.turno);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    author() { throw new Error('author must not run'); },
    execute: async (_command, args) => {
      calls.push(args);
      if (args.includes('prepara')) return { code: 0, output: 'RIPRENDI_CONSEGNA ' + JSON.stringify({ slug: 'test-client', owner: OWNER, action: 'finish' }) };
      assert.deepEqual(args, [TURNO_SCRIPT, 'riconcilia', '--client', 'test-client', '--foreground']);
      const state = readJsonState(f.statePath);
      state.esito = { pulito: false }; state.reviewFileId = 'blocked-review';
      writeJsonAtomic(f.statePath, state);
      return { code: 0 };
    } });
  assert.equal(result.status, 'blocked');
  assert.equal(calls.length, 2);
});

test('ogni ripresa dice al figlio quando verra ucciso, non solo la prima implementazione', async t => {
  for (const action of ['implement', 'recover', 'setup_retry', 'finish']) {
    const f = fixture(t);
    f.turno.fasi.apply = { exit: 1 };
    writeJsonAtomic(f.statePath, f.turno);
    let visto = null;
    const prima = Date.now();
    const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
      author() { throw new Error('author must not run'); },
      execute: async (_command, args, options) => {
        if (args.includes('prepara')) return { code: 0, output: 'RIPRENDI_CONSEGNA ' + JSON.stringify({ slug: 'test-client', owner: OWNER, action }) };
        visto = { env: options.env, timeoutMs: options.timeoutMs };
        const state = readJsonState(f.statePath);
        state.esito = { pulito: false }; state.reviewFileId = 'blocked-review';
        writeJsonAtomic(f.statePath, state);
        return { code: 0 };
      } });
    assert.equal(result.status, 'blocked', action);
    assert.equal(visto.timeoutMs, 60 * 60_000, action);
    const scadenza = Date.parse(visto.env.GHL_IMPLEMENTATION_DEADLINE_AT ?? '');
    assert.ok(Number.isFinite(scadenza), `${action}: il figlio non sa quando viene ucciso`);
    assert.ok(scadenza >= prima + visto.timeoutMs && scadenza <= Date.now() + visto.timeoutMs,
      `${action}: la scadenza non e quella del timeout del figlio`);
  }
});

test('empty Drive result invokes no author and releases its slot', async () => {
  const calls = [];
  const result = await runTurnoWorker({ root: '/unused', owner: OWNER, lock: (...args) => { calls.push(args); return { code: 0 }; }, releaseOwned: () => calls.push(['releaseOwned']), beat: () => {},
    execute: async () => ({ code: 0, output: 'SILENZIO nessuna cartella pronta\n' }), author() { throw new Error('must not call LLM'); } });
  assert.equal(result.status, 'idle');
  assert.deepEqual(calls.slice(-2), [['releaseOwned'], ['.locks/slot-1', 'release']]);
});

// PR 11: il login autonomo fallito non scade piu'. Un cliente nuovo lo vede come blocco transitorio,
// che avvisa solo dopo 24 ore: il worker lo dice lui, a fine giro, qualunque strada abbia preso il giro.
for (const [nome, marcato, attesi] of [['ferma ancora la sessione', 'rt-morto', 1], ["e' di un refresh token vecchio", 'rt-prima', 0]]) {
  test(`login fallito che ${nome}: ${attesi ? 'un avviso' : 'nessun avviso'} a fine giro, anche con un giro vuoto`, async (t) => {
    const { root } = fixture(t);
    const impronta = (rt) => createHash('sha256').update(rt).digest('hex');
    writeFileSync(join(root, '.ghl-session.json'), JSON.stringify({ 'token-id': 'x', refreshToken: 'rt-morto' }));
    writeFileSync(join(root, '.ghl-session.json.login-failed'), JSON.stringify({ at: '2026-12-05T08:00:00.000Z', pid: 42, refreshSha256: impronta(marcato) }));
    const avvisi = [];
    const result = await runTurnoWorker({ root, owner: OWNER, lock: () => ({ code: 0 }), releaseOwned: () => {}, beat: () => {},
      execute: async () => ({ code: 0, output: 'SILENZIO nessuna cartella pronta\n' }), author() { throw new Error('must not call LLM'); },
      notifyLogin: (fermo) => avvisi.push(fermo) });
    assert.equal(result.status, 'idle');
    assert.deepEqual(avvisi.map(({ file, at, pid }) => ({ file, at, pid })),
      attesi ? [{ file: '.ghl-session.json', at: '2026-12-05T08:00:00.000Z', pid: 42 }] : []);
  });
}

test('two busy slots never prepare; a free or dead-holder slot does, and only one slot is held', async () => {
  for (const [codes, prepared, slot] of [[[20, 20], false, null], [[10, 20], false, null], [[20, 0], true, '.locks/slot-2'], [[11], true, '.locks/slot-1']]) {
    const calls = [], queue = [...codes];
    let prepares = 0;
    const result = await runTurnoWorker({ root: '/unused', owner: OWNER, releaseOwned: () => calls.push(['releaseOwned']), beat: () => {},
      lock: (...args) => { calls.push(args); return { code: args[1] === 'take' ? queue.shift() : 0 }; },
      execute: async () => { prepares++; return { code: 0, output: 'SILENZIO nessuna cartella pronta\n' }; }, author() { throw new Error('must not author'); } });
    assert.equal(result.code, 0);
    assert.equal(prepares, prepared ? 1 : 0, `codes ${codes}`);
    assert.equal(calls.filter((c) => c[1] === 'take').length, codes.length, `codes ${codes}: stops at the first slot taken`);
    assert.deepEqual(calls.filter((c) => c[1] === 'release'), slot ? [[slot, 'release']] : [], `codes ${codes}`);
  }
});

test('worker preflight error neither loops nor mutates author/history', async t => {
  const f = fixture(t);
  f.turno.author = { attempts: 2, status: 'failed', error: 'original' };
  f.turno.authorHistory = [{ attempts: 1, error: 'keep' }];
  writeJsonAtomic(f.statePath, f.turno); let calls = 0;
  const before = structuredClone(f.turno);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async () => ({ code: 0, output: f.output }), author: async () => { calls++; throw new Error('query preflight'); } });
  const after = readJsonState(f.statePath);
  assert.equal(calls, 1); assert.equal(result.code, 1);
  assert.deepEqual(after.author, before.author); assert.deepEqual(after.authorHistory, before.authorHistory);
  assert.equal(after.worker.error, 'query preflight');
  assert.equal(after.worker.failureKind, 'author-preflight');
});

test('author retries at most four times and persists failure without CRM apply', async (t) => {
  const f = fixture(t); let count = 0, applies = 0;
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async (command, args) => { if (args.includes('prepara')) return { code: 0, output: f.output }; applies++; return { code: 0 }; },
    author: async ({ turno }) => { count++; turno.author = { attempts: (turno.author?.attempts ?? 0) + 1, status: 'writing' }; writeJsonAtomic(f.statePath, turno); throw new Error('author fixture failed'); },
  });
  assert.equal(result.code, 1);
  assert.equal(count, 4);
  assert.equal(applies, 0);
  const state = readJsonState(f.statePath);
  assert.equal(state.author.attempts, 4);
  assert.equal(state.worker.status, 'failed');
  assert.equal(state.esito.errore, 'author fixture failed');
});

test('persisted exhausted author budget prevents a new author call', async (t) => {
  const f = fixture(t); f.turno.author = { attempts: 4, status: 'failed' }; writeJsonAtomic(f.statePath, f.turno);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }), execute: async () => ({ code: 0, output: f.output }), author() { throw new Error('must not author'); } });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /4 tentativi autore consumati/);
});

test('SPEC_ERRATO in implementa: il worker dice che lo spec e stato respinto dal controllo offline', async (t) => {
  const f = fixture(t);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async (_command, args) => {
      if (args.includes('prepara')) return { code: 0, output: f.output };
      // scripts/turno.mjs implementa: author-check esce con 1, conta il tentativo ed esce con 0.
      const state = readJsonState(f.statePath);
      state.fasi.dryrun = { falliti: 1, at: new Date().toISOString() };
      writeJsonAtomic(f.statePath, state);
      return { code: 0, output: '' };
    },
    author: async ({ turno }) => { turno.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(f.statePath, turno); } });
  assert.equal(result.code, 1);
  assert.match(result.error, /spec respinto dal controllo offline \(tentativo 1\).*author-check\.log/);
  assert.doesNotMatch(result.error, /senza esito/);
  assert.match(readJsonState(f.statePath).esito.errore, /spec respinto dal controllo offline/);
});

test('un dryrun fallito in un giro precedente non spiega un implement senza esito', async (t) => {
  const f = fixture(t);
  f.turno.fasi.dryrun = { falliti: 1, at: '2026-10-01T00:00:00.000Z' };
  writeJsonAtomic(f.statePath, f.turno);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async (_command, args) => args.includes('prepara') ? { code: 0, output: f.output } : { code: 0, output: '' },
    author: async ({ turno }) => { turno.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(f.statePath, turno); } });
  assert.match(result.error, /senza esito/);
});

test('implementation timeout persists checkpoint and never invokes a second apply', async (t) => {
  const f = fixture(t); let applies = 0;
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async (command, args) => { if (args.includes('prepara')) return { code: 0, output: f.output }; applies++; return { code: null, timedOut: true }; },
    author: async ({ turno }) => { turno.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(f.statePath, turno); },
  });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /implementazione interrotta o scaduta/);
  assert.equal(applies, 1);
  assert.equal(readJsonState(f.statePath).worker.implementationRequested, true);
});

test('un implement uscito 1 da solo non e un\'interruzione: il worker dice la consegna non verde', async (t) => {
  const f = fixture(t); let applies = 0;
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async (command, args) => { if (args.includes('prepara')) return { code: 0, output: f.output }; applies++; return { code: 1, signal: null, timedOut: false }; },
    author: async ({ turno }) => { turno.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(f.statePath, turno); },
  });
  assert.equal(result.status, 'failed');
  assert.equal(applies, 1);
  assert.doesNotMatch(result.error, /interrotta|scaduta/);
  assert.match(result.error, /implement uscito con 1/);
  assert.match(readJsonState(f.statePath).esito.errore, /implement uscito con 1/);
});

test('un implement ucciso da un segnale resta un\'interruzione', async (t) => {
  const f = fixture(t);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }),
    execute: async (command, args) => args.includes('prepara') ? { code: 0, output: f.output } : { code: null, signal: 'SIGKILL', timedOut: false },
    author: async ({ turno }) => { turno.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(f.statePath, turno); },
  });
  assert.match(result.error, /implementazione interrotta o scaduta/);
});

test('prior implementation request rejects repeat apply even without successful phase', async (t) => {
  const f = fixture(t); f.turno.worker = { implementationRequested: true }; writeJsonAtomic(f.statePath, f.turno);
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, lock: () => ({ code: 0 }), execute: async () => ({ code: 0, output: f.output }), author() { throw new Error('must not author'); } });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /apply gia registrato/);
});

test('ripresa esplicita usa il cliente richiesto, conserva i quattro tentativi e ne concede altri quattro', async (t) => {
  const f = fixture(t);
  f.turno.author = { attempts: 4, status: 'failed', error: 'timeout originale' };
  writeJsonAtomic(f.statePath, f.turno);
  let authors = 0, applies = 0;
  const execute = async (_command, args) => {
    if (args.includes('riprendi')) {
      assert.deepEqual(args, [TURNO_SCRIPT, 'riprendi', '--client', 'test-client', '--retry-author']);
      writeJsonAtomic(f.statePath, reopenAuthorBudget(readJsonState(f.statePath), { at: 'now', reason: '--retry-author' }));
      return { code: 0, output: f.output };
    }
    applies++;
    throw new Error('must not apply');
  };
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, resumeClient: 'test-client', retryAuthor: true,
    lock: () => ({ code: 0 }), execute, author: async ({ turno }) => { authors++; turno.author.attempts++; writeJsonAtomic(f.statePath, turno); throw new Error('new timeout'); } });
  assert.equal(result.code, 1);
  assert.equal(authors, 4);
  assert.equal(applies, 0);
  assert.equal(readJsonState(f.statePath).author.attempts, 8);
});

test('ripresa rifiuta apply preesistente o tentativi residui prima di eseguire comandi', async (t) => {
  const f = fixture(t);
  for (const changes of [{ fasi: { apply: { exit: 0 } } }, { fasi: { spec: {} } },
    { author: { attempts: 3, status: 'failed' } }, { worker: { implementationRequested: true } }]) {
    writeJsonAtomic(f.statePath, { ...f.turno, author: { attempts: 4, status: 'failed' }, ...changes });
    let calls = 0;
    const result = await runTurnoWorker({ root: f.root, owner: OWNER, resumeClient: 'test-client', retryAuthor: true,
      lock: () => ({ code: 0 }), execute: () => { calls++; }, author: () => { calls++; } });
    assert.match(result.error, /ripresa rifiutata/);
    assert.equal(calls, 0);
  }
});

test('packet di un altro cliente non puo essere usato per una ripresa esplicita', (t) => {
  const f = fixture(t);
  assert.throws(() => preparedTurn(f.output, { root: f.root, owner: OWNER, expectedSlug: 'another-client' }), /cliente diverso/);
});


test('ripresa bloccata prima dell autore non esegue l autore e non tocca i tentativi', async (t) => {
  const f = fixture(t);
  f.turno.author = { attempts: 4, status: 'failed' };
  writeJsonAtomic(f.statePath, f.turno);
  let calls = 0;
  const result = await runTurnoWorker({ root: f.root, owner: OWNER, resumeClient: 'test-client', retryAuthor: true,
    lock: () => ({ code: 0 }), execute: async () => ({ code: 0, output: 'BLOCCATO identita non confermata' }),
    author: () => { calls++; } });
  assert.equal(result.status, 'idle');
  assert.equal(calls, 0);
  assert.equal(readJsonState(f.statePath).author.attempts, 4);
});

for (const completes of [true, false]) {
  test('worker riprende dai frammenti su disco anche col packet rigenerato, e si ferma a quattro tentativi, completo=' + completes, async t => {
    const f = fixture(t);
    const hash = value => createHash('sha256').update(value).digest('hex');
    const source = '# Cliente test\nPipeline e workflow 1, 2, 3, 4.\n';
    mkdirSync(join(f.root, 'client-docs/test-client'), { recursive: true });
    writeFileSync(join(f.root, 'client-docs/test-client/documento-operativo.md'), source);
    for (const reference of AUTHOR_REFERENCE_FILES) {
      mkdirSync(dirname(join(f.root, reference.path)), { recursive: true });
      cpSync(join(import.meta.dirname, '..', '..', 'engine', reference.path), join(f.root, reference.path));
    }
    f.turno.cliente = 'Cliente test';
    f.turno.intake.markdownSha256 = hash(source);
    f.turno.intake.locationId = 'test-location';
    f.packet.sourceSha256 = hash(source);
    writeJsonAtomic(f.statePath, f.turno);
    f.output = 'SCRIVI_SPEC ' + JSON.stringify({ slug: f.turno.slug, owner: OWNER, packet: f.packet }) + '\n';
    let writers = 0, applies = 0;
    const resumed = [];
    const execute = async (command, args) => {
        if (args.includes('prepara')) return { code: 0, output: f.output };
        if (args.includes('--access-log')) {
          writers++;
          const query = readFileSync(args[args.indexOf('--query-file') + 1], 'utf8');
          if (writers > 1) resumed.push(JSON.parse(query.split('\n').filter(Boolean).at(-1)));
          const complete = completes && writers === 3;
          const binding = { client: f.turno.cliente, run: f.turno.run, source_doc: 'client-docs/test-client/documento-operativo.md',
            source_sha256: hash(source), sourceLines: source.split('\n').length };
          writeFileSync(f.packet.specPath, structuredSpec(binding, Array.from({ length: writers }, (_, index) => requirement('R' + index,
            [{ name: 'Workflow ' + (index + 1), steps: [{ type: 'add_notes', name: 'Nota', body: 'Test' }] }], [1, 3])), { complete }));
          const accessLog = args[args.indexOf('--access-log') + 1];
          writeFileSync(accessLog, AUTHOR_REFERENCE_FILES.filter(reference => reference.required).map(reference => {
            const path = join(f.root, reference.path), text = readFileSync(path, 'utf8');
            const total = text.replace(/\r?\n$/, '').split(/\r?\n/).length;
            return JSON.stringify({ path, sha256: hash(text), offset: 1, lines: total, total_lines: total });
          }).join('\n') + '\n');
          // Come fa `turno.mjs continua` a ogni tick: packet e NOTE rigenerati fra un tentativo e l'altro.
          writeFileSync(f.packet.path, 'authoring packet rigenerato ' + writers);
          writeFileSync(join(f.root, 'client-docs/test-client/NOTE.md'), 'nota ' + writers);
          return { code: complete ? 0 : 1, timedOut: false, elapsedMs: 400000 };
        }
        if (args.includes('author-check')) return { code: 0, elapsedMs: 1 };
        if (args.includes('--query-file')) {
          const prompt = readFileSync(args[args.indexOf('--query-file') + 1], 'utf8');
          const output = prompt.match(/Scrivi esclusivamente (.*?) come JSON/)[1];
          writeFileSync(output, reviewV3(prompt, JSON.parse(readFileSync(f.packet.specPath, 'utf8'))));
          return { code: 0, elapsedMs: 1 };
        }
        assert.ok(args.includes('implementa'));
        applies++;
        const state = readJsonState(f.statePath);
        state.fasi.apply = { exit: 0 };
        state.esito = { stato: 'draft verificato', pulito: true };
        handoff(state);
        writeJsonAtomic(f.statePath, state);
        return { code: 0 };
      };
    const options = { root: f.root, owner: OWNER, lock: () => ({ code: 0 }), author: authorAndReview, execute };
    const result = await runTurnoWorker(options);
    const state = readJsonState(f.statePath);
    assert.equal(writers, completes ? 3 : 4);
    assert.deepEqual(resumed.map(row => [row.previousSpecPath, row.partial]), resumed.map((_, index) => [f.packet.specPath, index + 1]));
    assert.equal(applies, completes ? 1 : 0);
    // La review per requisito chiede il manifest della run per dirsi completata: qui conta che l'apply sia partito.
    assert.equal(result.status === 'failed', !completes, result.status);
    assert.equal(state.author.attempts, completes ? 3 : 4);
    assert.deepEqual(state.authorHistory.map(row => row.attempts), completes ? [1, 2] : [1, 2, 3]);
    if (!completes) {
      for (const tick of [1, 2]) {
        assert.equal((await runTurnoWorker(options)).status, 'failed', `tick ${tick}`);
        assert.equal(writers, 4, `tick ${tick} non avvia un quinto autore`);
      }
      assert.equal(readJsonState(f.statePath).author.attempts, 4);
    }
  });
}

// --- R6: due slot, la barriera, il tick ----------------------------------------------------------

function conCronLock(t) {
  const f = fixture(t);
  mkdirSync(join(f.root, 'scripts'));
  cpSync(join(PROJECT, '..', 'engine', 'scripts', 'lock.sh'), join(f.root, 'scripts', 'lock.sh'));
  return f;
}
const tieni = (root, file, owner, pid = process.pid) => assert.equal(cronLock(root, file, owner, ['take', '-', 'worker'], envLock(file, pid)).code, 0);

test('three workers, two slots: the third prepares nothing while both holders live, and runs once one leaves or dies', { skip: SOLO_LINUX }, async (t) => {
  const f = conCronLock(t);
  tieni(f.root, slotFile(1), 'worker-1');
  tieni(f.root, slotFile(2), 'worker-2');
  let prepares = 0;
  const terzo = () => runTurnoWorker({ root: f.root, owner: 'worker-3', pid: process.pid, env: {},
    execute: async () => { prepares++; return { code: 0, output: 'SILENZIO nessuna cartella pronta\n' }; }, author() { throw new Error('must not author'); } });
  assert.deepEqual(await terzo(), { status: 'busy', code: 0 });
  assert.equal(prepares, 0);
  cronLock(f.root, slotFile(2), 'worker-2', ['release']);
  assert.equal((await terzo()).status, 'idle');
  assert.equal(prepares, 1);
  assert.equal(leggiLock(f.root, slotFile(2)), null, 'the third worker released its slot');
  const morto = spawn('sleep', ['60']);
  tieni(f.root, slotFile(2), 'worker-morto', morto.pid);
  morto.kill('SIGKILL');
  await new Promise((r) => morto.on('close', r));
  assert.equal((await terzo()).status, 'idle', 'a slot whose worker died is free at once');
  assert.equal(prepares, 2);
  assert.equal(leggiLock(f.root, slotFile(1)).owner, 'worker-1', 'the live worker keeps its slot');
});

test('tick: busy while the barrier lives or two live workers hold the slots, started otherwise', { skip: SOLO_LINUX }, (t) => {
  const f = conCronLock(t);
  const launched = [];
  const tick = () => runTurnoTick({ root: f.root, env: {}, now: () => 1, nonce: () => String(launched.length),
    launch() { launched.push(1); return { pid: 1, on() {}, unref() {} }; } }).status;
  tieni(f.root, slotFile(1), 'worker-1');
  assert.equal(tick(), 'started', 'one free slot');
  tieni(f.root, slotFile(2), 'worker-2');
  assert.equal(tick(), 'busy', 'both slots live');
  cronLock(f.root, slotFile(2), 'worker-2', ['release']);
  assert.equal(cronLock(f.root, BARRIERA, 'selezione', ['take', '-', 'raccolta'], { GHL_CRON_WORKER_PID: String(process.pid) }).code, 0);
  assert.equal(tick(), 'busy', 'a live selection holds the barrier');
  cronLock(f.root, BARRIERA, 'selezione', ['release']);
  assert.equal(tick(), 'started');
  assert.equal(launched.length, 2);
});

test('a worker that takes a slot while a maintenance holds the barrier gives the slot back and prepares nothing', { skip: SOLO_LINUX }, async (t) => {
  const f = conCronLock(t);
  assert.equal(cronLock(f.root, BARRIERA, 'manutenzione-operatore', ['take', '-', 'manutenzione'], { GHL_CRON_NO_RECLAIM: '1', GHL_CRON_WORKER_PID: '' }).code, 0);
  let prepares = 0;
  const result = await runTurnoWorker({ root: f.root, owner: 'manuale-worker', pid: process.pid, env: {}, resumeClient: null,
    execute: async () => { prepares++; return { code: 0, output: 'SILENZIO\n' }; }, author() { throw new Error('must not author'); } });
  assert.deepEqual(result, { status: 'busy', code: 0 });
  assert.equal(prepares, 0);
  assert.equal(leggiLock(f.root, slotFile(1)), null, 'the slot is free again for the maintenance');
});
