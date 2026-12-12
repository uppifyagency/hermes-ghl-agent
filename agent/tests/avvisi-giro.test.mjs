import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTurnoWorker } from '../scripts/turno-worker.mjs';
import { writeJsonAtomic } from '../../engine/src/runtime/state.mjs';
import { fixtureConfig, stageAgent, workspace } from './helpers/workspace.mjs';

const OWNER = 'tick-test-avvisi';
const PROJECT = join(import.meta.dirname, '..');
const SOLO_LINUX = process.platform !== 'linux' && 'flock(1): lo slot del worker esiste solo sulla VM';
const radice = (t) => {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'ghl-avvisi-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
/** Un giro il cui `prepara` finisce come `esito`; restituisce il risultato e gli avvisi chiesti dal worker. */
async function giro(t, esito) {
  const avvisi = [];
  const result = await runTurnoWorker({ root: radice(t), owner: OWNER, lock: () => ({ code: 0 }), releaseOwned() {}, beat() {},
    execute: async () => esito, author: async () => {}, notify: (avviso) => { avvisi.push(avviso); return 'inviato'; } });
  return { result, avvisi };
}

test('prepara ucciso allo scadere: il worker lo dice scaduto e avvisa', async (t) => {
  const { result, avvisi } = await giro(t, { code: null, signal: 'SIGTERM', timedOut: true, output: '' });
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'prepara scaduto dopo 5 minuti');
  assert.deepEqual(avvisi, [{ slug: null, errore: 'prepara scaduto dopo 5 minuti' }]);
  assert.equal(result.alert, 'inviato');
});

test('prepara uscito con errore senza referto: il worker dice l\'exit e avvisa', async (t) => {
  const { result, avvisi } = await giro(t, { code: 1, timedOut: false, output: 'SyntaxError: Unexpected token\n' });
  assert.equal(result.error, 'prepara fallito (exit 1)');
  assert.deepEqual(avvisi, [{ slug: null, errore: 'prepara fallito (exit 1)' }]);
});

test('prepara uscito con GUASTO ha gia\' mandato il suo referto: il worker non ne manda un secondo', async (t) => {
  const { result, avvisi } = await giro(t, { code: 1, timedOut: false, output: 'GUASTO lock: preso da un altro\nreferto avviso: inviato\n' });
  assert.equal(result.status, 'failed');
  assert.deepEqual(avvisi, []);
});

test('un GUASTO il cui avviso non e\' partito non conta come avviso: il worker avvisa', async (t) => {
  const { avvisi } = await giro(t, { code: 1, timedOut: false, output: 'GUASTO disco\nreferto avviso: non inviato: connection refused\n' });
  assert.equal(avvisi.length, 1);
});

test('un implement fallito che ha gia\' l\'avviso nell\'esito non ne riceve un secondo dal worker', async (t) => {
  const root = radice(t), avvisi = [];
  mkdirSync(join(root, 'artifacts/test-client'), { recursive: true });
  mkdirSync(join(root, 'specs'));
  const packet = { path: join(root, 'artifacts/test-client/authoring.run-AI1.md'), specPath: join(root, 'specs/test-client.run-AI1.json'), sourceSha256: 'h' };
  writeFileSync(packet.path, 'packet');
  const statePath = join(root, 'artifacts/test-client/turno.json');
  const turno = { owner: OWNER, slug: 'test-client', run: 'AI1', intake: { markdownSha256: 'h' }, fasi: {} };
  writeJsonAtomic(statePath, turno);
  const corri = (alert) => runTurnoWorker({ root, owner: OWNER, lock: () => ({ code: 0 }), releaseOwned() {}, beat() {},
    notify: (avviso) => { avvisi.push(avviso); return 'inviato'; },
    author: async ({ turno: tt }) => { tt.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(statePath, tt); },
    execute: async (_c, args) => {
      if (args.includes('prepara')) return { code: 0, output: `SCRIVI_SPEC ${JSON.stringify({ slug: 'test-client', owner: OWNER, packet })}\n` };
      writeJsonAtomic(statePath, { ...JSON.parse(readFileSync(statePath, 'utf8')), fasi: {}, esito: { errore: 'apply rotto', at: new Date().toISOString(), ...(alert ? { alert } : {}) } });
      return { code: 1, timedOut: false };
    } });
  assert.equal((await corri('inviato')).status, 'failed');
  assert.deepEqual(avvisi, []);
  writeJsonAtomic(statePath, turno);
  const senza = await corri(null);
  assert.equal(avvisi.length, 1);
  assert.equal(avvisi[0].slug, 'test-client');
  assert.equal(senza.alert, 'inviato');
});

test('avvisaGiro: lo stesso guasto manda un avviso solo e riscrive lo stesso referto', async (t) => {
  const root = radice(t), chiamate = join(root, 'hermes.calls'), bin = join(root, 'hermes');
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${chiamate}"\n`);
  chmodSync(bin, 0o755);
  const prima = process.env.GHL_HERMES_BIN;
  process.env.GHL_HERMES_BIN = bin;
  t.after(() => { if (prima === undefined) delete process.env.GHL_HERMES_BIN; else process.env.GHL_HERMES_BIN = prima; });
  const { avvisaGiro } = await import('../src/turno/avvisi.mjs');
  assert.equal(avvisaGiro(root, { slug: null, errore: 'prepara scaduto dopo 5 minuti' }), 'inviato');
  assert.match(avvisaGiro(root, { slug: null, errore: 'prepara scaduto dopo 5 minuti' }), /^gia' segnalato/);
  assert.equal(avvisaGiro(root, { slug: null, errore: 'prepara fallito (exit 1)' }), 'inviato');
  assert.equal(readFileSync(chiamate, 'utf8').trim().split('\n').length, 2);
  const referti = readdirSync(join(root, 'artifacts', 'turni')).filter((n) => n.startsWith('guasto.'));
  assert.equal(referti.length, 2, referti.join(' '));
  assert.ok(referti.every((n) => /^guasto\.[0-9a-f]{12}\.md$/.test(n)), referti.join(' '));
  assert.match(readFileSync(join(root, 'artifacts', 'turni', referti[0]), 'utf8'), /prepara/);
  assert.ok(existsSync(join(root, 'artifacts', 'turni', 'avvisi')));
});

test('un implement uscito con GUASTO scrive il referto nel suo log: il worker lo legge e non avvisa due volte', async (t) => {
  const root = radice(t), avvisi = [];
  mkdirSync(join(root, 'artifacts/test-client'), { recursive: true });
  mkdirSync(join(root, 'specs'));
  const packet = { path: join(root, 'artifacts/test-client/authoring.run-AI1.md'), specPath: join(root, 'specs/test-client.run-AI1.json'), sourceSha256: 'h' };
  writeFileSync(packet.path, 'packet');
  const statePath = join(root, 'artifacts/test-client/turno.json');
  const turno = { owner: OWNER, slug: 'test-client', run: 'AI1', intake: { markdownSha256: 'h' }, fasi: {} };
  const corri = (righe) => {
    writeJsonAtomic(statePath, turno);
    return runTurnoWorker({ root, owner: OWNER, lock: () => ({ code: 0 }), releaseOwned() {}, beat() {},
      notify: (avviso) => { avvisi.push(avviso); return 'inviato'; },
      author: async ({ turno: tt }) => { tt.author = { attempts: 1, status: 'approved' }; writeJsonAtomic(statePath, tt); },
      execute: async (_c, args, options) => {
        if (args.includes('prepara')) return { code: 0, output: `SCRIVI_SPEC ${JSON.stringify({ slug: 'test-client', owner: OWNER, packet })}\n` };
        appendFileSync(options.log, righe);
        return { code: 1, timedOut: false, output: '' };
      } });
  };
  assert.equal((await corri('GUASTO controllo non eseguibile\nreferto avviso: inviato\n')).status, 'failed');
  assert.deepEqual(avvisi, []);
  // Il referto del giro prima resta nel log: non vale per un figlio che questa volta non ha avvisato.
  await corri('Killed\n');
  assert.equal(avvisi.length, 1);
});

test('il worker lanciato da riga di comando avvisa un giro fallito con avvisaGiro', { skip: SOLO_LINUX }, (t) => {
  // Una copia dell'agente con la sua configurazione: lo scratch e' insieme radice dell'agente e workspace.
  const root = radice(t), chiamate = join(root, 'hermes.calls'), bin = join(root, 'hermes');
  stageAgent(root, ['turno-worker.mjs']);
  const agentEnv = workspace(root, fixtureConfig({ notify: { review: { kind: 'stdout' }, alerts: { kind: 'hermes', hermes: { bin, target: 'fixture' } } } }));
  writeFileSync(join(root, 'scripts/turno.mjs'), 'process.exit(1);\n');
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${chiamate}"\n`);
  chmodSync(bin, 0o755);
  const run = spawnSync(process.execPath, ['scripts/turno-worker.mjs', '--owner', 'test-owner'], { cwd: root, encoding: 'utf8',
    env: { ...process.env, ...agentEnv } });
  assert.equal(run.status, 1, run.stderr);
  const result = JSON.parse(run.stdout.trim().split('\n').at(-1));
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'prepara fallito (exit 1)');
  assert.equal(result.alert, 'inviato');
  const righe = readFileSync(chiamate, 'utf8').trim().split('\n');
  assert.equal(righe.length, 1);
  assert.match(righe[0], new RegExp(`--file ${join(root, 'artifacts', 'turni')}/guasto\\.[0-9a-f]{12}\\.md`));
});
