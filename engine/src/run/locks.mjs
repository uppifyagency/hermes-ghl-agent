// The engine's lock primitives. One protocol, one script: scripts/lock.sh, a mkdir
// compare-and-swap with an atomic state file, serialised by flock(1).
//
//   barrier  .cron.lock               held by maintenance; while held, no client write starts
//   client   .locks/clienti/<slug>    who is working that client, until the end of the run
//
// The engine only takes the client lock and reads the barrier. Schedulers that run several
// workers (the agent) build slots, barrier taking and heartbeats on top of these primitives.
//
// Lock is the interface acquireRunLock (run-lock.mjs) uses. fileLock(root) is the default;
// an embedding application may pass its own object with the same three methods.
//
// @typedef {object} Lock
// @property {(file: string, owner: string, args: string[], env?: object) => {code: number, out: string}} run
//   runs a lock command (take <slug> <phase> | release | heartbeat | phase | show);
//   codes: 0 taken, 10 already mine, 11 reclaimed, 20 busy
// @property {(file: string) => object|null} read   the recorded owner/phase/pid, or null
// @property {(file: string) => boolean} alive      would a taker find it busy right now?
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertClientSlug } from '../paths.mjs';

export const BARRIERA = '.cron.lock';
export const lockCliente = (slug) => `.locks/clienti/${assertClientSlug(slug)}`;
const SCADENZA_MS = 4 * 60 * 60_000;
// Un lock di manutenzione lo rilascia solo una persona: se scadesse, il cron ripartirebbe sui dati a meta' lavoro.
export const FASE_MANUTENZIONE = 'manutenzione';

/** Runs scripts/lock.sh on one lock. Codici: 0 preso, 10 gia' mio, 11 recuperato, 20 occupato. */
export function cronLock(root, file, owner, args, env = {}) {
  const r = spawnSync('bash', [join(root, 'scripts/lock.sh'), ...args], {
    cwd: root, encoding: 'utf8', env: { ...process.env, ...env, GHL_CRON_OWNER: owner, GHL_CRON_LOCK_FILE: file },
  });
  return { code: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}

export function avvioCorrisponde(stat, start, storico) {
  const canonico = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  return canonico === start || (storico && stat.trim().split(/\s+/)[21] === start);
}

export const pidAvviato = (pid, start, storico = true) => {
  if (!/^[1-9][0-9]*$/.test(pid ?? '') || !/^-?[0-9]+$/.test(start ?? '')) return false;
  try {
    process.kill(Number(pid), 0);
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return avvioCorrisponde(stat, start, storico);
  } catch (error) { return error.code === 'EPERM'; }
};

/** Percorso senza state: solo il mutex distingue una scrittura in corso da un processo interrotto. */
export function leggiLock(root, file) {
  const directory = join(root, `${file}.d`);
  const state = existsSync(directory) ? join(directory, 'state') : join(root, file);
  let testo;
  try { testo = readFileSync(state, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!testo && existsSync(directory)) {
    const codice = fileURLToPath(new URL('../../', import.meta.url));
    const snapshot = cronLock(codice, resolve(root, file), 'lettura', ['snapshot']);
    if (snapshot.code === 11) return { file, incompleto: true };
    if (snapshot.code === 20) return { file, inizializzazione: true };
    if (snapshot.code !== 0) throw new Error(`lettura di ${file} fallita: ${snapshot.out}`);
    if (!snapshot.out) return null;
    testo = snapshot.out;
  }
  if (testo === undefined) return null;
  const righe = testo.split('\n');
  const [owner, at, slug, fase, pid, precedente, canonico] = righe;
  const start = canonico || precedente;
  return { file, owner, at, slug, fase, pid: /^[1-9][0-9]*$/.test(pid ?? '') ? pid : null, start: /^-?[0-9]+$/.test(start ?? '') ? start : null, startStorico: !canonico };
}

/**
 * Vivo vuol dire "chi lo prende adesso troverebbe occupato". Un pid registrato vivo tiene
 * il lock; senza pid vivo vale la scadenza di quattro ore, salvo `recuperoSubito` (gli
 * slot): li' un pid registrato e morto libera subito, perche' lo slot conta solo processi.
 */
export function lockVivo(root, file, { now = Date.now, isAlive = pidAvviato, recuperoSubito = false } = {}) {
  const lock = leggiLock(root, file);
  if (!lock) return false;
  if (lock.incompleto) return implementVivo(root, file, isAlive, true);
  if (lock.inizializzazione || !Number.isFinite(Date.parse(lock.at))) return true;
  if (manutenzione(lock)) return true;
  if (lock.pid && lock.start && isAlive(lock.pid, lock.start, lock.startStorico)) return true;
  if (implementVivo(root, file, isAlive)) return true;
  if (recuperoSubito && lock.pid) return false;
  return now() - Date.parse(lock.at) < SCADENZA_MS;
}

export const manutenzione = (lock) => /^manutenzione/.test(lock?.fase ?? '');

/** Il worker puo' morire lasciando vivo il suo implement: come in cron-lock.sh, il lock resta occupato finche' quello scrive. */
function implementVivo(root, file, isAlive, conservaIlleggibile = false) {
  let righe;
  try { righe = readFileSync(join(root, `${file}.d`, 'implement.pid'), 'utf8').split('\n'); }
  catch (error) { return conservaIlleggibile && error.code !== 'ENOENT'; }
  const [pid, , , start] = righe;
  if (!/^[1-9][0-9]*$/.test(pid ?? '') || !/^-?[0-9]+$/.test(start ?? '')) return conservaIlleggibile;
  return isAlive(pid, start);
}

/** The default Lock: files under `root`, driven by scripts/lock.sh. */
export function fileLock(root) {
  return {
    run: (file, owner, args, env = {}) => cronLock(root, file, owner, args, env),
    read: (file) => leggiLock(root, file),
    alive: (file) => lockVivo(root, file),
  };
}
