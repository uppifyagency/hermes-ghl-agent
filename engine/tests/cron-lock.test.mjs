import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/lock.sh');

function runLock(lock, owner, args, extraEnv = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn('bash', [SCRIPT, ...args], {
      cwd: ROOT,
      env: { ...process.env, GHL_CRON_OWNER: owner, GHL_CRON_LOCK_FILE: lock, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });
}

test('cron lock: due take concorrenti hanno un solo vincitore', { skip: SOLO_LINUX }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cron-lock-test-'));
  const lock = join(dir, 'lock');
  try {
    const results = await Promise.all([
      runLock(lock, 'owner-a', ['take', 'client-a', 'raccolta']),
      runLock(lock, 'owner-b', ['take', 'client-b', 'raccolta']),
    ]);
    const winners = results.filter((result) => result.code === 0);
    const busy = results.filter((result) => result.code === 20);
    assert.equal(winners.length, 1, JSON.stringify(results));
    assert.equal(busy.length, 1, JSON.stringify(results));

    const winner = winners[0].stdout.match(/owner=(owner-[ab])/)[1];
    const phase = await runLock(lock, winner, ['phase', 'client-a', 'apply']);
    assert.equal(phase.code, 0, phase.stdout + phase.stderr);
    assert.match(phase.stdout, /PHASE/);
    const shown = await runLock(lock, winner, ['show']);
    assert.equal(shown.code, 0, shown.stdout + shown.stderr);
    assert.match(shown.stdout, /fase=apply/);
    const heartbeat = await runLock(lock, winner, ['heartbeat']);
    assert.equal(heartbeat.code, 0, heartbeat.stdout + heartbeat.stderr);
    assert.match(heartbeat.stdout, /HEARTBEAT/);
    const stolen = await runLock(lock, 'other-owner', ['heartbeat']);
    assert.equal(stolen.code, 1, stolen.stdout + stolen.stderr);
    assert.match(stolen.stdout, /LOCK_NOT_MINE/);
    const released = await runLock(lock, winner, ['release']);
    assert.equal(released.code, 0, released.stdout + released.stderr);
    const absent = await runLock(lock, winner, ['show']);
    assert.equal(absent.code, 0);
    assert.match(absent.stdout, /LOCK_ABSENT/);
  } finally {
    rmSync(`${lock}.d`, { recursive: true, force: true });
    rmSync(lock, { force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cron lock: un worker vivo protegge anche un timestamp scaduto', { skip: process.platform !== 'linux' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cron-worker-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, 'lock');
  const env = { GHL_CRON_WORKER_PID: String(process.pid) };
  assert.equal((await runLock(lock, 'owner-a', ['take', 'fixture', 'apply'], env)).code, 0);
  const state = readFileSync(`${lock}.d/state`, 'utf8').split('\n');
  assert.equal(state[4], String(process.pid));
  assert.ok(state[5]);
  state[1] = '2000-01-01T00:00:00Z';
  writeFileSync(`${lock}.d/state`, state.join('\n'));
  const steal = await runLock(lock, 'owner-b', ['take', '-', 'raccolta']);
  assert.equal(steal.code, 20, steal.stdout + steal.stderr);
  assert.match(steal.stdout, /LOCK_BUSY.*worker=/);
  assert.equal((await runLock(lock, 'owner-a', ['phase', 'fixture', 'review'])).code, 0);
  assert.equal(readFileSync(`${lock}.d/state`, 'utf8').split('\n')[4], String(process.pid));
  assert.equal((await runLock(lock, 'owner-b', ['worker', String(process.pid)])).code, 1);
  assert.equal((await runLock(lock, 'owner-a', ['worker', 'not-a-pid'])).code, 1);
  assert.equal((await runLock(lock, 'owner-a', ['release'])).code, 0);
});

test('cron lock: worker rifiuta un secondo pid dello stesso owner finche il primo e vivo', { skip: SOLO_LINUX }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cron-worker-busy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, 'lock');
  const primo = spawn('sleep', ['60']);
  t.after(() => primo.kill());
  const registrato = () => readFileSync(`${lock}.d/state`, 'utf8').split('\n')[4];
  assert.equal((await runLock(lock, 'owner-a', ['take', 'fixture', 'consegna'], { GHL_CRON_WORKER_PID: String(primo.pid) })).code, 0);
  const secondo = await runLock(lock, 'owner-a', ['worker', String(process.pid)]);
  assert.equal(secondo.code, 1, secondo.stdout + secondo.stderr);
  assert.match(secondo.stdout, new RegExp(`WORKER_BUSY worker=${primo.pid}`));
  assert.equal(secondo.stderr, '', 'nessun comando inesistente nello script');
  assert.equal(registrato(), String(primo.pid));
  // Lo stesso pid si rilega: e' cio' che fa ogni figlio del worker (scripts/turno.mjs prosegui).
  assert.equal((await runLock(lock, 'owner-a', ['worker', String(primo.pid)])).code, 0);
  // Morto il primo, un altro processo dello stesso owner si lega.
  primo.kill('SIGKILL');
  await new Promise((resolve) => primo.once('close', resolve));
  const dopo = await runLock(lock, 'owner-a', ['worker', String(process.pid)]);
  assert.equal(dopo.code, 0, dopo.stdout + dopo.stderr);
  assert.equal(registrato(), String(process.pid));
});

test('cron lock: un file legacy occupato non viene scavalcato da mkdir', { skip: process.platform !== 'linux' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cron-legacy-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const lock = join(dir, 'lock');
  writeFileSync(lock, `old-owner\n${new Date().toISOString()}\nfixture\nspec\n`);
  const take = await runLock(lock, 'new-owner', ['take', '-', 'raccolta']);
  assert.equal(take.code, 20, take.stdout + take.stderr);
  assert.match(take.stdout, /LOCK_BUSY owner=old-owner/);
  assert.equal((await runLock(lock, 'old-owner', ['release'])).code, 0);
});

for (const [fase, atteso] of [['manutenzione', 20], ['raccolta', 11]]) {
  test(`cron lock: un lock in fase ${fase} vecchio di 5 ore ${atteso === 20 ? 'resta occupato' : 'viene ripreso'}`, { skip: process.platform !== 'linux' }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'cron-stale-test-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const lock = join(dir, 'lock');
    assert.equal((await runLock(lock, 'owner-a', ['take', '-', fase], { GHL_CRON_WORKER_PID: '' })).code, 0);
    const state = readFileSync(`${lock}.d/state`, 'utf8').split('\n');
    state[1] = new Date(Date.now() - 5 * 60 * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
    writeFileSync(`${lock}.d/state`, state.join('\n'));
    const take = await runLock(lock, 'tick-b', ['take', '-', 'raccolta'], { GHL_CRON_WORKER_PID: '' });
    assert.equal(take.code, atteso, take.stdout + take.stderr);
    assert.equal(readFileSync(`${lock}.d/state`, 'utf8').split('\n')[0], atteso === 20 ? 'owner-a' : 'tick-b');
  });
}

test('slot: un pid registrato e morto libera subito, un lock cliente resta occupato quattro ore', { skip: SOLO_LINUX }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cron-lock-test-'));
  try {
    const dormiente = spawn('sleep', ['60']);
    for (const lock of [join(dir, 'locks', 'slot-1'), join(dir, 'locks', 'clienti', 'cliente-a')]) {
      const presa = await runLock(lock, 'worker-morto', ['take', '-', 'worker'], { GHL_CRON_WORKER_PID: String(dormiente.pid) });
      assert.equal(presa.code, 0, presa.stdout);
    }
    const vivo = await runLock(join(dir, 'locks', 'slot-1'), 'altro', ['take', '-', 'worker'], { GHL_CRON_RECLAIM_DEAD: '1' });
    assert.equal(vivo.code, 20, 'un worker vivo tiene lo slot');
    dormiente.kill('SIGKILL');
    await new Promise((resolvePromise) => dormiente.on('close', resolvePromise));
    const slot = await runLock(join(dir, 'locks', 'slot-1'), 'altro', ['take', '-', 'worker'], { GHL_CRON_RECLAIM_DEAD: '1' });
    assert.equal(slot.code, 11, slot.stdout);
    assert.match(readFileSync(join(dir, 'locks', 'slot-1.d', 'state'), 'utf8'), /^altro\n/);
    const cliente = await runLock(join(dir, 'locks', 'clienti', 'cliente-a'), 'altro', ['take', 'cliente-a', 'raccolta']);
    assert.equal(cliente.code, 20, 'un orfano puo\' ancora scrivere: il cliente aspetta la scadenza');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Il worker puo' morire lasciando vivo il suo implement (lanciato detached): finche' quel
// processo vive, il lock del cliente non si riprende, nemmeno dopo quattro ore.
function avvio(pid) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
  return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
}

function scriviMarcatore(lockDir, pid, start) {
  const marker = spawnSync(process.execPath, [join(ROOT, 'src/run/implement-marker.mjs'), 'take',
    join(lockDir, 'implement.pid'), String(pid), 'cliente-a', 'apply', start, 'scripts/run.mjs', 'token-w1'], { encoding: 'utf8' });
  assert.equal(marker.status, 0, marker.stderr);
}

for (const [caso, marcatore, atteso] of [
  ['vivo', (pid) => [pid, avvio(pid)], 20],
  ['vivo con un avvio diverso', (pid) => [pid, `${avvio(pid)}1`], 11],
  ['morto', () => [2 ** 22 + 1, '1'], 11],
]) {
  for (const morto of [false, true]) {
    test(`cron lock: un lock cliente ${morto ? 'col worker morto' : 'vecchio di 5 ore'} e implement ${caso} ${atteso === 20 ? 'resta occupato' : 'viene ripreso'}`, { skip: SOLO_LINUX }, async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'cron-implement-test-'));
      const implement = spawn('sleep', ['60']);
      t.after(() => { implement.kill('SIGKILL'); rmSync(dir, { recursive: true, force: true }); });
      const lock = join(dir, 'locks', 'clienti', 'cliente-a');
      assert.equal((await runLock(lock, 'tick-w1', ['take', 'cliente-a', 'apply'], { GHL_CRON_WORKER_PID: '' })).code, 0);
      const state = readFileSync(`${lock}.d/state`, 'utf8').split('\n');
      if (morto) [state[4], state[5]] = [String(2 ** 22 + 1), '1'];
      else state[1] = new Date(Date.now() - 5 * 60 * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
      writeFileSync(`${lock}.d/state`, state.join('\n'));
      scriviMarcatore(`${lock}.d`, ...marcatore(implement.pid));
      const prima = readFileSync(`${lock}.d/implement.pid`, 'utf8');

      const take = await runLock(lock, 'tick-w2', ['take', 'cliente-a', 'raccolta'],
        morto ? { GHL_CRON_WORKER_PID: '', GHL_CRON_RECLAIM_DEAD: '1' } : { GHL_CRON_WORKER_PID: '' });
      assert.equal(take.code, atteso, take.stdout + take.stderr);
      if (atteso === 20) {
        assert.match(take.stdout, new RegExp(`^LOCK_BUSY owner=tick-w1 slug=cliente-a fase=apply age=\\d+ implement=${implement.pid}$`, 'm'));
        assert.equal(readFileSync(`${lock}.d/implement.pid`, 'utf8'), prima);
        assert.equal(readFileSync(`${lock}.d/state`, 'utf8').split('\n')[0], 'tick-w1');
      } else {
        assert.equal(readFileSync(`${lock}.d/state`, 'utf8').split('\n')[0], 'tick-w2');
      }
    });
  }
}
