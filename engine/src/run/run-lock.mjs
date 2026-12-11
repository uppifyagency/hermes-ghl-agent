import { readFileSync, openSync, closeSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { BARRIERA, fileLock, lockCliente, manutenzione } from './locks.mjs';

/*
 * Il lock del cliente dice «questo turno lavora il cliente», non «un solo implement».
 * Il 14/09/2026 la sessione ha lanciato implement due volte con lo stesso owner (il
 * tool le aveva riferito che il primo era uscito, e non era vero): entrambi hanno
 * superato il no-op qui sopra e hanno scritto gli stessi 22 workflow in parallelo.
 * Questo marcatore e' il secondo cancello: un file creato in modo esclusivo dentro la
 * directory del lock, col pid dentro. Se c'e' e il pid e' vivo, il secondo implement
 * si ferma prima di toccare il CRM. Muore con la directory del lock al `release`.
 */
function avvioProcesso(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
  } catch { return null; }
}

function identitaProcesso(pid) {
  try { return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim() || null; }
  catch { return null; }
}

function prendiMarcatoreImplement(lockDir, client, phase) {
  const marker = join(lockDir, 'implement.pid');
  const mutex = join(lockDir, 'implement.mutex');
  closeSync(openSync(mutex, 'a', 0o600));
  const token = randomUUID();
  const inheritedPid = process.env.GHL_RUN_LOCK_MARKER_PID || '';
  const inheritedToken = process.env.GHL_RUN_LOCK_MARKER_TOKEN || '';
  const operate = (action) => {
    const r = spawnSync('flock', [...(action === 'release' ? ['-w', '10'] : ['-n']), mutex, process.execPath,
      fileURLToPath(new URL('./implement-marker.mjs', import.meta.url)),
      action, marker, String(process.pid), client, phase, avvioProcesso(process.pid) || '',
      process.argv[1] || '', token, inheritedPid, inheritedToken], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`run lock: implement gia' in corso o marcatore non acquisibile (${action}): ${r.error?.message ?? r.stderr ?? r.stdout ?? ''}`);
    return r.stdout;
  };
  if (operate('take') === 'nested') return () => {};
  process.env.GHL_RUN_LOCK_MARKER_PID = String(process.pid);
  process.env.GHL_RUN_LOCK_MARKER_TOKEN = token;
  let released = false;
  return () => {
    if (released) return;
    // An independent owned client release may already have removed the directory.
    if (existsSync(marker)) operate('release');
    released = true;
    if (process.env.GHL_RUN_LOCK_MARKER_TOKEN === token) {
      if (inheritedPid) process.env.GHL_RUN_LOCK_MARKER_PID = inheritedPid;
      else delete process.env.GHL_RUN_LOCK_MARKER_PID;
      if (inheritedToken) process.env.GHL_RUN_LOCK_MARKER_TOKEN = inheritedToken;
      else delete process.env.GHL_RUN_LOCK_MARKER_TOKEN;
    }
  };
}

export function leggiRunLock({ root, client } = {}) {
  if (!root || !client) throw new Error('run lock: root/client mancanti');
  const file = join(root, `${lockCliente(client)}.d`, 'implement.pid');
  if (!existsSync(file)) return null;
  let righe;
  try { righe = readFileSync(file, 'utf8').split('\n'); }
  catch { return { file, leggibile: false }; }
  const [pidText, boundClient, phase, start, identity] = righe;
  const pid = /^[1-9][0-9]*$/.test(pidText ?? '') ? Number(pidText) : null;
  return { file, pid, client: boundClient || null, phase: phase || null, start: start || null, identity: identity || null,
    leggibile: Boolean(pid && boundClient === client && phase && start) };
}

export function runLockVivo(lock, { ignorePid = null } = {}) {
  if (!lock) return false;
  if (!lock.leggibile) return null;
  if (ignorePid !== null && lock.pid === Number(ignorePid)) return false;
  try {
    process.kill(lock.pid, 0);
    if (avvioProcesso(lock.pid) !== lock.start) return false;
    if (lock.identity) {
      const identity = identitaProcesso(lock.pid);
      const name = lock.identity.split('/').pop();
      if (identity && !identity.includes(lock.identity) && !identity.includes(name)) return false;
    }
    return true;
  } catch (error) { return error.code === 'EPERM' ? null : false; }
}

/** `lock` is a Lock (see locks.mjs); the default keeps its files under `root`. */
export function acquireRunLock({ root, client, phase = 'apply', lock = fileLock(root) } = {}) {
  if (!root || !client) throw new Error('run lock: root/client mancanti');
  const lockFile = lockCliente(client);
  const owner = process.env.GHL_RUN_LOCK_OWNER || `api-${client}-${process.pid}-${randomUUID()}`;
  if (process.env.GHL_RUN_LOCK_OWNER) {
    if (lock.read(lockFile)?.owner !== owner) {
      throw new Error(`run lock: GHL_RUN_LOCK_OWNER presente ma il lock del cliente ${client} non appartiene a questo processo`);
    }
    return prendiMarcatoreImplement(join(root, `${lockFile}.d`), client, phase);
  }

  const result = lock.run(lockFile, owner, ['take', client, phase], { GHL_CRON_WORKER_PID: String(process.pid) });
  if (result.code !== 0) {
    throw new Error(`run lock occupato o non acquisibile: ${result.out.slice(0, 300)}`);
  }
  // The same checked, owner-scoped release serves acquisition rollback and normal cleanup.
  let released = false;
  const rilascia = () => {
    if (released) return;
    const release = lock.run(lockFile, owner, ['release']);
    if (release.code !== 0) throw new Error(`run lock release fallito: ${release.out.slice(0, 300)}`);
    released = true;
    if (process.env.GHL_RUN_LOCK_OWNER === owner) delete process.env.GHL_RUN_LOCK_OWNER;
  };
  let releaseMarker;
  try {
    // Presa prima, controllo poi: la manutenzione prende la barriera e poi aspetta i clienti,
    // quindi almeno uno dei due vede l'altro.
    const barriera = lock.read(BARRIERA);
    if (manutenzione(barriera) && lock.alive(BARRIERA)) {
      throw new Error(`run lock: manutenzione in corso (${barriera.fase}), nessuna scrittura finche' non finisce`);
    }
    releaseMarker = prendiMarcatoreImplement(join(root, `${lockFile}.d`), client, phase);
  } catch (error) {
    try { rilascia(); }
    catch (cleanupError) {
      // No exit hooks exist yet. Preserve identity for explicit recovery; do not adopt
      // this failed acquisition into the inherited-owner environment or retry blindly.
      const recovery = { root, lockFile, owner, clientLockHeld: 'unknown',
        instructions: "Retry cronLock(root, lockFile, owner, ['release']) with this recovery identity after fixing the release failure; never remove another owner's lock." };
      const failure = new AggregateError([error, cleanupError],
        `run lock rollback fallito: ${error.message}; ${cleanupError.message}; recovery=${JSON.stringify(recovery)}`,
        { cause: error });
      failure.code = 'RUN_LOCK_ROLLBACK_FAILED';
      failure.recovery = recovery;
      throw failure;
    }
    throw error;
  }
  process.env.GHL_RUN_LOCK_OWNER = owner;

  /*
   * La rete di sicurezza sta qui e non nei chiamanti, perche' nei chiamanti si dimentica:
   * il 21/09/2026 due script hanno perso il lock per un `process.exit` che saltava il
   * loro `finally`, e altri tre erano difesi solo dall'ordine delle righe. Un lock orfano
   * dura quattro ore, e in quelle quattro ore il cron trova LOCK_BUSY ed esce in silenzio
   * a ogni tick: il turno automatico si spegne senza che nessuno lo sappia.
   *
   * 'exit' copre process.exit e la fine naturale. SIGTERM e SIGINT non lo fanno scattare
   * da soli, e il cron ha un watchdog che uccide i turni: senza questi due, un turno
   * ucciso lasciava comunque il lock fino al recupero stale.
   */
  const rilasciaInUscita = () => { try { cleanup(); } catch { /* best effort durante l'uscita */ } };
  process.on('exit', rilasciaInUscita);
  const perSegnale = (segnale) => () => { rilasciaInUscita(); process.exit(segnale === 'SIGINT' ? 130 : 143); };
  const onInt = perSegnale('SIGINT');
  const onTerm = perSegnale('SIGTERM');
  process.on('SIGINT', onInt);
  process.on('SIGTERM', onTerm);

  const cleanup = () => {
    const errors = [];
    try { releaseMarker(); } catch (error) { errors.push(error); }
    try { rilascia(); } catch (error) { errors.push(error); }
    // Keep hooks and failed-resource retry semantics until both attempts succeed.
    if (errors.length > 1) throw new AggregateError(errors, errors.map(error => error.message).join('; '));
    if (errors.length) throw errors[0];
    process.off('exit', rilasciaInUscita);
    process.off('SIGINT', onInt);
    process.off('SIGTERM', onTerm);
  };
  return cleanup;
}
