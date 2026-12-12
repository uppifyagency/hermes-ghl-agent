import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { alLavoro, BARRIERA, cronLock, leggiLock, lockFermi, lockVivo, prendiBarriera, slotVivi } from '../src/turno/locks.mjs';
import { runTurnoWorker } from '../scripts/turno-worker.mjs';

const linux = { skip: process.platform !== 'linux' };
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'lock-interrotto-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(resolve(import.meta.dirname, '../../engine/scripts/lock.sh'), join(root, 'scripts', 'lock.sh'));
  return root;
}

// Il solo processo di prova si interrompe prima del rename del primo state.
for (const file of ['.locks/slot-1', '.locks/clienti/test', BARRIERA]) {
  test(`dopo il crash durante take si recupera ${file} e la diagnosi segnala il resto`, linux, t => {
    const root = fixture(t);
    const shim = join(root, 'interrompi.sh');
    writeFileSync(shim, 'mkdir() { command mkdir "$@" || return $?; if [[ "$#" == 1 && "$1" == "$GHL_CRON_LOCK_FILE.d" ]]; then exit 88; fi; }\n');
    assert.equal(cronLock(root, file, 'interrotto', ['take', '-', 'inizio'], { BASH_ENV: shim }).code, 88);
    assert.equal(slotVivi(root), 0);
    assert.equal(lockVivo(root, file), false);
    assert.deepEqual(lockFermi(root).map(l => l.file), [file]);
    assert.deepEqual(alLavoro(root), []);
    if (file === BARRIERA) {
      const result = prendiBarriera(root, 'nuovo', 'manutenzione-test', { attesaMs: 0 });
      assert.ok(result.preso, result.esito);
      assert.equal(cronLock(root, file, 'estraneo', ['take', '-', 'inizio']).code, 20);
    } else {
      assert.equal(cronLock(root, file, 'nuovo', ['take', '-', 'inizio']).code, 0);
    }
    assert.equal(leggiLock(root, file).owner, 'nuovo');
    assert.equal(cronLock(root, file, 'nuovo', ['release']).code, 0);
  });
}

test('una correzione arriva mentre il primo state della barriera deve ancora essere pubblicato', linux, async t => {
  const root = fixture(t);
  const holder = spawn('flock', [BARRIERA + '.mutex', 'sh', '-c', 'mkdir .cron.lock.d && echo pronta && read fine'], { cwd: root, stdio: ['pipe','pipe','ignore'] });
  const done = once(holder, 'close');
  t.after(async () => { holder.stdin.end('fine\n'); await done; });
  await once(holder.stdout, 'data');
  assert.equal(lockVivo(root, BARRIERA), true);
  assert.deepEqual(lockFermi(root), []);
  const result = await runTurnoWorker({ root, owner: 'manuale-fixture', resumeClient: 'test', reviewCorrection: true,
    correctionBy: 'fixture', correctionReason: 'fixture', author() {}, correct() {}, execute() {} });
  assert.equal(result.status, 'busy');
  assert.deepEqual(alLavoro(root), []);
});

test('un implement vivo protegge anche il lock cliente senza state', linux, t => {
  const root = fixture(t);
  const file = '.locks/clienti/test';
  const dir = join(root, file + '.d');
  mkdirSync(dir, { recursive: true });
  const stat = readFileSync('/proc/self/stat', 'utf8');
  const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  writeFileSync(join(dir, 'implement.pid'), `${process.pid}\ntest\napply\n${start}\n`);
  assert.equal(lockVivo(root, file), true);
  assert.equal(cronLock(root, file, 'nuovo', ['take', '-', 'inizio']).code, 20);
  assert.equal(alLavoro(root).length, 1);
  writeFileSync(join(dir, 'implement.pid'), '');
  assert.equal(lockVivo(root, file), true, 'il marcatore interrotto non prova che il figlio sia morto');
  assert.equal(cronLock(root, file, 'nuovo', ['take', '-', 'inizio']).code, 20);
});


test('la diagnosi di una directory incompleta legacy senza mutex è in sola lettura', linux, t => {
  const root = fixture(t);
  mkdirSync(join(root, BARRIERA + '.d'));
  assert.equal(leggiLock(root, BARRIERA).incompleto, true);
  assert.equal(existsSync(join(root, BARRIERA + '.mutex')), false);
});

test('rilascio interrotto dopo la rimozione dello stato di manutenzione', linux, t => {
  const root = fixture(t);
  assert.equal(cronLock(root, BARRIERA, 'manutentore', ['take', '-', 'manutenzione']).code, 0);
  const shim = join(root, 'interrompi-release.sh');
  writeFileSync(shim, 'rm() { if [[ "$2" == ".cron.lock.d" ]]; then command rm -f "$2/state"; exit 89; fi; command rm "$@"; }\n');
  assert.equal(cronLock(root, BARRIERA, 'manutentore', ['release'], { BASH_ENV: shim }).code, 89);
  assert.equal(lockVivo(root, BARRIERA), false);
  assert.equal(cronLock(root, BARRIERA, 'tick', ['take', '-', 'raccolta']).code, 0);
  assert.equal(leggiLock(root, BARRIERA).owner, 'tick');
});

test('token PID legacy con spazi nel nome: protegge worker e implement vivi fino alla loro uscita', linux, async t => {
  const root = fixture(t);
  const proc = spawn(process.execPath, ['-e', `
    require('node:fs').writeFileSync('/proc/self/comm', 'worker prova');
    console.log('pronto');
    process.stdin.resume();
  `], { stdio: ['pipe', 'pipe', 'ignore'] });
  const done = once(proc, 'close');
  t.after(async () => { proc.stdin.end(); await done; });
  await once(proc.stdout, 'data');
  const stat = readFileSync(`/proc/${proc.pid}/stat`, 'utf8');
  const storico = stat.trim().split(/\s+/)[21];
  const canonico = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  assert.notEqual(storico, canonico);
  const slot = '.locks/slot-1';
  const cli = '.locks/clienti/test';
  for (const file of [slot,cli]) mkdirSync(join(root,file + '.d'), {recursive:true});
  writeFileSync(join(root,slot + '.d/state'), `legacy\n2000-01-01T00:00:00Z\n-\nworker\n${proc.pid}\n${storico}\n`);
  const marker = join(root,cli + '.d/implement.pid');
  writeFileSync(marker,`${proc.pid}\ntest\napply\n${storico}\n`);
  const prendiSlot = () => cronLock(root,slot,'nuovo',['take','-','worker'],{GHL_CRON_RECLAIM_DEAD:'1'});
  assert.equal(prendiSlot().code,20);
  assert.equal(lockVivo(root,slot,{recuperoSubito:true}),true);
  assert.equal(cronLock(root,cli,'nuovo',['take','test','fase']).code,20);
  assert.equal(lockVivo(root,cli),true);
  const guard = resolve(import.meta.dirname,'../../engine/src/run/implement-marker.mjs');
  assert.notEqual(spawnSync(process.execPath,[guard,'take',marker,String(process.pid),'test','apply','1','test','nuovo']).status,0);
  const slot2 = '.locks/slot-2';
  assert.equal(cronLock(root,slot2,'x',['take','-','worker'],{GHL_CRON_WORKER_PID:String(proc.pid)}).code,0);
  const state = readFileSync(join(root,slot2+'.d/state'),'utf8').split('\n');
  assert.equal(state[5],storico,'il lettore della versione precedente riconosce il pid');
  assert.equal(leggiLock(root,slot2).start,canonico,'il lettore nuovo conosce lo starttime reale');
  proc.stdin.end(); await done;
  assert.equal(prendiSlot().code,11);
  assert.equal(lockVivo(root,cli),false);
  assert.equal(cronLock(root,cli,'nuovo',['take','test','fase']).code,0);
});
