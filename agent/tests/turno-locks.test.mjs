import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { BARRIERA, cronLock, leggiLock, lockFermi, prendiBarriera } from '../src/turno/locks.mjs';

const PROJECT = fileURLToPath(new URL('../', import.meta.url));
function radice(t) {
  const root = mkdtempSync(join(tmpdir(), 'turno-locks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  cpSync(join(PROJECT, 'scripts/cron-lock.sh'), join(root, 'scripts/cron-lock.sh'));
  cpSync(join(PROJECT, 'scripts/turno-lock.mjs'), join(root, 'scripts/turno-lock.mjs'));
  mkdirSync(join(root, 'src'));
  cpSync(join(PROJECT, 'src'), join(root, 'src'), { recursive: true });
  return root;
}
const turnoLock = (root, ...args) => spawnSync(process.execPath, [join(root, 'scripts/turno-lock.mjs'), ...args], { encoding: 'utf8' });

test('turno-lock prendi: the apprendista merge waits for no worker, and leaves the barrier when one is at work', { skip: process.platform !== 'linux' }, (t) => {
  const root = radice(t);
  assert.equal(cronLock(root, '.locks/slot-2', 'worker-vivo', ['take', '-', 'worker'], { GHL_CRON_WORKER_PID: String(process.pid), GHL_CRON_RECLAIM_DEAD: '1' }).code, 0);
  const occupato = turnoLock(root, 'prendi', '--owner', 'apprendista-1', '--fase', 'manutenzione-apprendista', '--attesa', '0');
  assert.equal(occupato.status, 20, occupato.stdout + occupato.stderr);
  assert.match(occupato.stdout, /\.locks\/slot-2 owner=worker-vivo/);
  assert.equal(leggiLock(root, BARRIERA), null, 'the barrier is left to the cron');
  cronLock(root, '.locks/slot-2', 'worker-vivo', ['release']);
  const preso = turnoLock(root, 'prendi', '--owner', 'apprendista-1', '--fase', 'manutenzione-apprendista', '--attesa', '0');
  assert.equal(preso.status, 0, preso.stdout + preso.stderr);
  assert.equal(leggiLock(root, BARRIERA).fase, 'manutenzione-apprendista');
  assert.equal(turnoLock(root, 'rilascia', '--owner', 'apprendista-1').status, 0);
  assert.equal(leggiLock(root, BARRIERA), null);
});

test('prendiBarriera refuses a phase that does not say manutenzione', (t) => {
  assert.throws(() => prendiBarriera(radice(t), 'x', 'merge-apprendista', { attesaMs: 0 }), /comincia con manutenzione/);
});

test('lockFermi names every lock untouched for over four hours, slot and client included', (t) => {
  const root = radice(t);
  const scrivi = (file, at, fase = 'worker') => { mkdirSync(join(root, `${file}.d`), { recursive: true }); writeFileSync(join(root, `${file}.d`, 'state'), `owner\n${at}\n-\n${fase}\n\n\n`); };
  const now = Date.parse('2026-10-05T12:00:00Z');
  scrivi(BARRIERA, '2026-10-05T11:00:00Z', 'raccolta');
  scrivi('.locks/slot-1', '2026-10-05T07:00:00Z');
  scrivi('.locks/clienti/cliente-a', '2026-10-05T07:59:00Z', 'consegna');
  scrivi('.locks/clienti/cliente-b', '2026-10-05T08:01:00Z', 'consegna');
  assert.deepEqual(lockFermi(root, { now: () => now }).map((l) => l.file), ['.locks/slot-1', '.locks/clienti/cliente-a']);
});

test('prendiBarriera waits for an implement still writing after its worker died and its client lock went stale', { skip: process.platform !== 'linux' }, async (t) => {
  const root = radice(t);
  const implement = spawn('sleep', ['600']);
  t.after(() => implement.kill());
  const avvio = (pid) => { const stat = readFileSync(`/proc/${pid}/stat`, 'utf8'); return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]; };
  const workerMorto = spawnSync('true').pid;
  const dir = join(root, '.locks/clienti/cliente-a.d');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'state'), `worker-morto\n${new Date(Date.now() - 5 * 3600_000).toISOString()}\ncliente-a\nconsegna\n${workerMorto}\n1\n`);
  writeFileSync(join(dir, 'implement.pid'), `${implement.pid}\ncliente-a\napply\n${avvio(implement.pid)}\nbin/ghl.mjs\n`);

  const occupato = prendiBarriera(root, 'deploy', 'manutenzione-deploy', { attesaMs: 0 });
  assert.equal(occupato.preso, false, occupato.esito);
  assert.match(occupato.esito, /\.locks\/clienti\/cliente-a owner=worker-morto/);
  assert.equal(leggiLock(root, BARRIERA), null, 'the barrier is released while the implement writes');

  implement.kill();
  await new Promise((fatto) => implement.once('exit', fatto));
  const preso = prendiBarriera(root, 'deploy', 'manutenzione-deploy', { attesaMs: 0 });
  assert.equal(preso.preso, true, preso.esito);
});

test('the lock files of slots and clients stay out of git', () => {
  for (const file of ['.locks/slot-1.d/state', '.locks/clienti/cliente-a.mutex', '.locks/git.lock']) {
    assert.equal(spawnSync('git', ['-C', PROJECT, 'check-ignore', '-q', file]).status, 0, file);
  }
});
