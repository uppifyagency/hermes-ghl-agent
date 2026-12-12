// The worker's locks. All of them go through the engine's scripts/lock.sh (in the workspace),
// each with its own path:
//
//   barrier  .cron.lock               selection (scan, intake up to identity),
//                                     maintenance, deploy
//   slot     .locks/slot-1, slot-2    one live worker each: at most two together
//   client   .locks/clienti/<slug>    who works that client, until the end of the run
//
// Taking order: slot, barrier, client. Cron takes never wait: a busy lock means SILENZIO
// or the next candidate. Only maintenance waits: it holds the barrier and waits for empty
// slots; a slot holder never waits on the barrier.
//
// The primitives (lock file format, liveness, barrier and client paths) are the engine's
// (`engine/src/run/locks.mjs`); slots, maintenance waits and heartbeats are the agent's.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { BARRIERA, FASE_MANUTENZIONE, avvioCorrisponde, cronLock, leggiLock, lockCliente, lockVivo, manutenzione, pidAvviato } from '@hermes-ghl-agent/engine';

export { BARRIERA, FASE_MANUTENZIONE, avvioCorrisponde, cronLock, leggiLock, lockCliente, lockVivo, manutenzione, pidAvviato };

export const SLOTS = 2;
export const slotFile = (n) => `.locks/slot-${n}`;
const SCADENZA_MS = 4 * 60 * 60_000;

/** The take environment of a worker: its pid, and for slots the immediate reclaim of a dead pid. */
export const envLock = (file, pid) => ({ GHL_CRON_WORKER_PID: String(pid), ...(file.startsWith('.locks/slot-') ? { GHL_CRON_RECLAIM_DEAD: '1' } : {}) });

export const slotVivi = (root, opzioni = {}) =>
  Array.from({ length: SLOTS }, (_, i) => slotFile(i + 1)).filter((file) => lockVivo(root, file, { ...opzioni, recuperoSubito: true })).length;

/** Tutti i lock presenti: barriera, slot, clienti. Per chi osserva (tick, doctor, stato, healthcheck). */
export function lockPresenti(root) {
  const clienti = existsSync(join(root, '.locks/clienti'))
    ? readdirSync(join(root, '.locks/clienti')).filter((n) => n.endsWith('.d')).map((n) => `.locks/clienti/${n.slice(0, -2)}`) : [];
  return [BARRIERA, ...Array.from({ length: SLOTS }, (_, i) => slotFile(i + 1)), ...clienti]
    .map((file) => leggiLock(root, file)).filter(Boolean);
}

/** Gli slot e i clienti al lavoro: una manutenzione aspetta che siano zero prima di cambiare codice o dati. */
export const alLavoro = (root, opzioni = {}) => lockPresenti(root)
  .filter((lock) => lock.file !== BARRIERA && lockVivo(root, lock.file, { ...opzioni, recuperoSubito: lock.file.startsWith('.locks/slot-') }));

/** I lock fermi da oltre quattro ore: il battito li rinnova ogni minuto, quindi chi li tiene e' morto o bloccato. */
export const lockFermi = (root, { now = Date.now } = {}) => lockPresenti(root)
  .filter((lock) => lock.incompleto || (!lock.inizializzazione && !(now() - Date.parse(lock.at) <= SCADENZA_MS)));

/**
 * La barriera di una manutenzione (apprendista, rollout): presa senza recupero, poi l'attesa che
 * slot e clienti si svuotino. Chi tiene uno slot non aspetta mai la barriera, quindi l'attesa
 * finisce; la barriera di manutenzione non scade, serve il rilascio del proprietario.
 */
export function prendiBarriera(root, owner, fase, { attesaMs = 600_000, now = Date.now,
  dormi = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  if (!manutenzione({ fase })) throw new Error(`la fase di una manutenzione comincia con manutenzione: ${fase}`);
  const scadenza = now() + attesaMs;
  const env = { GHL_CRON_NO_RECLAIM: '1', GHL_CRON_WORKER_PID: '' };
  for (;;) {
    const r = cronLock(root, BARRIERA, owner, ['take', '-', fase], env);
    if (r.code === 0) break;
    if (r.code !== 20 || now() >= scadenza) return { preso: false, code: r.code, esito: r.out };
    dormi(Math.max(1, Math.min(5000, scadenza - now())));
  }
  for (;;) {
    const occupati = alLavoro(root);
    if (!occupati.length) return { preso: true, code: 0, esito: `barriera presa da ${owner}, nessun worker al lavoro` };
    if (now() >= scadenza) {
      cronLock(root, BARRIERA, owner, ['release']);
      return { preso: false, code: 20, esito: `al lavoro dopo ${Math.round(attesaMs / 1000)} s: ${occupati.map((l) => `${l.file} owner=${l.owner}`).join(', ')}` };
    }
    dormi(Math.max(1, Math.min(5000, scadenza - now())));
  }
}

/** Rilascia ogni lock di questo proprietario. Il finally del worker: il cliente scelto da `prepara` non va cercato. */
export function rilasciaPropri(root, owner) {
  const rilasciati = [];
  for (const lock of lockPresenti(root)) {
    if (lock.owner !== owner) continue;
    const r = cronLock(root, lock.file, owner, ['release']);
    if (r.code === 0) rilasciati.push(lock.file);
  }
  return rilasciati;
}

/** Il battito del worker: rinnova l'ora di ogni lock che possiede. */
export function battito(root, owner) {
  for (const lock of lockPresenti(root)) if (lock.owner === owner) cronLock(root, lock.file, owner, ['heartbeat']);
}

/** git nel checkout condiviso, uno alla volta: due consegne insieme si contendono `.git/index.lock`. */
export function gitInFila(root, args, opzioni = {}) {
  mkdirSync(join(root, '.locks'), { recursive: true });
  return spawnSync('flock', ['-w', '900', join(root, '.locks', 'git.lock'), 'git', ...args], { cwd: root, encoding: 'utf8', ...opzioni });
}

