import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildAndReview, authorBudget } from '../src/turno/runtime.mjs';
import { AUTHOR_REFERENCE_FILES } from '../../engine/src/author/authoring.mjs';
import { beginRecovery, codiceAttesa, recoveryAction, recoveryDue } from '../src/turno/lifecycle.mjs';
import { osservaAttesa, uscitaDovuta } from '../src/turno/attese.mjs';

// Ogni stato dell'autore che non avanza deve arrivare a un'attesa con un'uscita: nessun cliente
// resta fermo con codiceAttesa null. Il tick qui sotto e' quello di scripts/turno.mjs ridotto
// all'autore: osserva l'attesa, esce se dovuta, altrimenti ritenta quando recoveryDue lo dice.

const hash = text => createHash('sha256').update(text).digest('hex');
const MINUTO = 60_000;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'autore-stallo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ['artifacts/fixture', 'specs', 'client-docs/fixture']) mkdirSync(join(root, dir), { recursive: true });
  for (const ref of AUTHOR_REFERENCE_FILES) {
    mkdirSync(dirname(join(root, ref.path)), { recursive: true });
    writeFileSync(join(root, ref.path), 'Technical reference ' + ref.path + '\n');
  }
  const source = '# Fonte\nPipeline Acquisizione.\n';
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), source);
  const dir = join(root, 'artifacts/fixture'), stateFile = join(dir, 'turno.json');
  const packet = { path: join(dir, 'authoring.run-AI1.md'), semanticPolicy: 'groups-v2' };
  writeFileSync(packet.path, 'Packet di prova.');
  writeFileSync(stateFile, JSON.stringify({ slug: 'fixture', run: 'AI1', cliente: 'Fixture', intake: { markdownSha256: hash(source), locationId: 'loc' } }));
  return { root, dir, stateFile, packet, read: () => JSON.parse(readFileSync(stateFile, 'utf8')) };
}

// Il worker: una chiamata a buildAndReview. `kill` simula il processo ucciso durante execute: su
// disco resta cio' che c'era in quel momento, nessun catch scrive.
async function worker(f, execute, { kill = false } = {}) {
  let onDisk;
  const run = kill ? async (...args) => { onDisk = readFileSync(f.stateFile, 'utf8'); await execute(...args); throw new Error('SIGKILL'); } : execute;
  try { await buildAndReview({ root: f.root, turno: f.read(), packet: f.packet, execute: run }); } catch {}
  if (kill && onDisk) writeFileSync(f.stateFile, onDisk);
}

async function tick(f, execute, { days, kill = false }) {
  const version = { fingerprint: 'stesso-input', codeVersion: 'v' };
  const attempts = [];
  await worker(f, execute, { kill });
  let now = Date.parse('2026-11-01T10:00:00Z');
  for (const end = now + days * 24 * 60 * MINUTO; now < end; now += 10 * MINUTO) {
    const t = f.read();
    osservaAttesa(t, codiceAttesa(t), now);
    writeFileSync(f.stateFile, JSON.stringify(t));
    const exit = uscitaDovuta(t, now);
    if (exit) return { exit, attempts, state: t, now };
    assert.equal(recoveryAction(t), 'author', 'un autore non approvato riparte con author');
    if (!recoveryDue(t, version, now)) continue;
    beginRecovery(t, version, 'author', new Date(now).toISOString());
    attempts.push(now);
    writeFileSync(f.stateFile, JSON.stringify(t));
    await worker(f, execute, { kill });
  }
  return { exit: null, attempts, state: f.read(), now };
}

const gaps = times => times.slice(1).map((at, i) => at - times[i]);

// `agente`: il writer parte ma Hermes non costruisce l agente (demo-client, 01/12/2026: run_oneshot tolto da Hermes 0.23).
for (const [avvio, esito] of [['processo', { code: null, error: 'spawn /venv/bin/python ENOENT' }], ['agente', { code: 3 }]])
test(`un avvio (${avvio}) che fallisce sempre ritenta con attesa crescente, poi esce dalla coda con un referto`, async t => {
  const f = fixture(t);
  let sessions = 0;
  const execute = async () => { sessions++; return { ...esito, timedOut: false, elapsedMs: 1 }; };
  const { exit, attempts, state } = await tick(f, execute, { days: 3 });
  assert.deepEqual(exit && [exit.codice, exit.uscita], ['author_retry', 'fuori_coda']);
  assert.ok(attempts.length >= 3, `tentativi ritentati: ${attempts.length}`);
  const g = gaps(attempts);
  assert.ok(g.every((gap, i) => i === 0 || gap >= g[i - 1]), `attesa crescente fra i tentativi: ${g.map(x => x / MINUTO)}`);
  assert.equal(sessions, attempts.length + 1, 'una sessione per tentativo, piu la prima');
  assert.equal(authorBudget(state).counted, 0, 'l infrastruttura non consuma il budget');
});

test('una sessione uccisa da fuori conta come infrastruttura e il cliente arriva a un uscita', async t => {
  const f = fixture(t);
  let sessions = 0;
  const { exit, state } = await tick(f, async () => { sessions++; }, { days: 3, kill: true });
  assert.equal(state.author.status, 'writing', 'la sessione uccisa resta scritta come in corso');
  assert.equal(authorBudget(state).counted, 0);
  assert.ok(sessions > 4, `piu di quattro sessioni uccise senza esaurire il budget: ${sessions}`);
  assert.deepEqual(exit && [exit.codice, exit.uscita], ['author_retry', 'fuori_coda']);
});

test('quattro tentativi contati esauriti danno author_failed qualunque sia lo stato dell ultima sessione', () => {
  const failed = n => ({ attempts: n, status: 'failed', error: 'spec respinto' });
  for (const status of ['failed', 'writing', 'checking', 'reviewing']) {
    const t = { slug: 'fixture', run: 'AI1', intake: { locationId: 'loc', markdownSha256: 'm' }, fasi: {},
      authorHistory: [failed(1), failed(2), failed(3), failed(4)], author: { attempts: 5, status } };
    assert.equal(recoveryAction(t), 'report', status);
    assert.equal(codiceAttesa(t), 'author_failed', status);
  }
});

test('un revisore che non parte non consuma i tentativi dell autore e il cliente arriva a un uscita', async t => {
  const f = fixture(t);
  const specPath = join(f.root, 'specs/fixture.run-AI1.json');
  let authors = 0, reviewers = 0;
  const execute = async (command, args) => {
    if (args.includes('--access-log')) {
      authors++;
      writeFileSync(specPath, JSON.stringify({ client: 'Fixture', run: 'AI1', setup: {}, workflows: [] }));
      writeFileSync(args[args.indexOf('--access-log') + 1], AUTHOR_REFERENCE_FILES.filter(ref => ref.required).map(ref => {
        const path = join(f.root, ref.path), bytes = readFileSync(path, 'utf8'), total = bytes.replace(/\r?\n$/, '').split(/\r?\n/).length;
        return JSON.stringify({ path, sha256: hash(bytes), offset: 1, lines: total, total_lines: total });
      }).join('\n') + '\n');
      return { code: 0, timedOut: false, elapsedMs: 1 };
    }
    if (args.includes('author-check')) return { code: 0, timedOut: false, elapsedMs: 1, output: '' };
    reviewers++;
    return { code: null, error: 'spawn python ENOENT', timedOut: false, elapsedMs: 1 };
  };
  const { exit, state } = await tick(f, execute, { days: 3 });
  assert.equal(authors, 1, 'lo spec scritto resta da giudicare: nessuna sessione autore in piu');
  assert.ok(reviewers > 4, `revisori tentati: ${reviewers}`);
  assert.equal(authorBudget(state).counted, 0);
  assert.deepEqual(exit && [exit.codice, exit.uscita], ['author_retry', 'fuori_coda']);
});
