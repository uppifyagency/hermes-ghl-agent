import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BARRIERA, cronLock, leggiLock, lockCliente } from '../src/run/locks.mjs';

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';

const PROJECT = fileURLToPath(new URL('../', import.meta.url));
const { acquireRunLock, leggiRunLock, runLockVivo } = await import('../src/run/run-lock.mjs');
let ROOT;

function cliente(t) {
  if (!ROOT) {
    ROOT = mkdtempSync(join(tmpdir(), 'ghl-run-lock-'));
    mkdirSync(join(ROOT, 'scripts'));
    cpSync(join(PROJECT, 'scripts/lock.sh'), join(ROOT, 'scripts/lock.sh'));
    process.on('exit', () => rmSync(ROOT, { recursive: true, force: true }));
  }
  return `fixture-run-lock-${randomUUID().slice(0, 8)}`;
}
function conOwner(owner, fn) {
  const prima = process.env.GHL_RUN_LOCK_OWNER;
  process.env.GHL_RUN_LOCK_OWNER = owner;
  try { return fn(); } finally { if (prima === undefined) delete process.env.GHL_RUN_LOCK_OWNER; else process.env.GHL_RUN_LOCK_OWNER = prima; }
}

test('run lock: due apply sullo stesso cliente si escludono, due clienti diversi vanno insieme', { skip: SOLO_LINUX }, (t) => {
  const a = cliente(t), b = cliente(t);
  const release = acquireRunLock({ root: ROOT, client: a, phase: 'apply' });
  try {
    const marker = leggiRunLock({ root: ROOT, client: a });
    assert.equal(marker.phase, 'apply');
    assert.equal(runLockVivo(marker), true);
    assert.equal(runLockVivo(marker, { ignorePid: process.pid }), false);
    assert.equal(cronLock(ROOT, lockCliente(a), 'other-owner', ['take', a, 'apply']).code, 20);
    // Un secondo comando manuale: un altro processo, quindi senza il proprietario del primo.
    const primo = process.env.GHL_RUN_LOCK_OWNER;
    delete process.env.GHL_RUN_LOCK_OWNER;
    acquireRunLock({ root: ROOT, client: b, phase: 'apply' })();
    process.env.GHL_RUN_LOCK_OWNER = primo;
  } finally {
    release();
  }
  assert.equal(leggiLock(ROOT, lockCliente(a)), null, 'rilasciato alla fine');
});

test('con GHL_RUN_LOCK_OWNER uguale al proprietario del lock del cliente, acquireRunLock e\' un no-op', { skip: SOLO_LINUX }, (t) => {
  const slug = cliente(t), owner = 'cron-session-fixture';
  assert.equal(cronLock(ROOT, lockCliente(slug), owner, ['take', slug, 'implementazione']).code, 0);
  conOwner(owner, () => acquireRunLock({ root: ROOT, client: slug, phase: 'apply' }))();
  assert.equal(leggiLock(ROOT, lockCliente(slug)).owner, owner, 'il no-op non rilascia il lock del cron');
  assert.throws(() => conOwner('qualcun-altro', () => acquireRunLock({ root: ROOT, client: slug, phase: 'apply' })), /non appartiene/);
  const altroCliente = cliente(t);
  assert.throws(() => conOwner(owner, () => acquireRunLock({ root: ROOT, client: altroCliente, phase: 'apply' })), /non appartiene/,
    'un figlio del cron non scrive un cliente che il suo turno non tiene');
});

test('con lo stesso owner, un secondo implement viene rifiutato finche\' il primo e\' vivo', { skip: SOLO_LINUX }, (t) => {
  const slug = cliente(t), owner = 'cron-session-doppio';
  assert.equal(cronLock(ROOT, lockCliente(slug), owner, ['take', slug, 'implementazione']).code, 0);
  conOwner(owner, () => {
    const release1 = acquireRunLock({ root: ROOT, client: slug, phase: 'apply' });
    assert.equal(process.env.GHL_RUN_LOCK_MARKER_PID, String(process.pid));
    acquireRunLock({ root: ROOT, client: slug, phase: 'setup' })();
    const salvato = process.env.GHL_RUN_LOCK_MARKER_PID;
    delete process.env.GHL_RUN_LOCK_MARKER_PID;
    assert.throws(() => acquireRunLock({ root: ROOT, client: slug, phase: 'apply' }), /gia' in corso/);
    process.env.GHL_RUN_LOCK_MARKER_PID = salvato;
    release1();
    acquireRunLock({ root: ROOT, client: slug, phase: 'apply' })();
  });
});

test('durante una manutenzione un comando manuale non prende il cliente', { skip: SOLO_LINUX }, (t) => {
  const slug = cliente(t), owner = `manutenzione-${randomUUID()}`;
  assert.equal(cronLock(ROOT, BARRIERA, owner, ['take', '-', 'manutenzione-deploy'], { GHL_CRON_WORKER_PID: String(process.pid) }).code, 0);
  t.after(() => cronLock(ROOT, BARRIERA, owner, ['release']));
  assert.throws(() => acquireRunLock({ root: ROOT, client: slug, phase: 'apply' }), /manutenzione in corso/);
  assert.equal(leggiLock(ROOT, lockCliente(slug)), null, 'il cliente preso per il controllo e\' gia\' rilasciato');
});
