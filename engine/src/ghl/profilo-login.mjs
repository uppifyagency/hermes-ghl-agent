import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, writeSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** Il profilo Chromium dove il login autonomo lascia i cookie dell'app GHL. */
export const PROFILO_LOGIN = process.env.ENGINE_LOGIN_PROFILE_DIR || join(homedir(), '.cache', 'ghl-engine', 'login-profile');

/*
 * Un profilo Chromium regge un solo processo. Headed il secondo muore all'avvio («Opening in
 * existing browser session»); headless si apre e perde in silenzio cio' che scrive in
 * localStorage, perche' il primo tiene il LOCK di leveldb (tests/profilo-login.test.mjs).
 * Il profilo e' la sessione di un solo utente, e chi lo apre ne aggiorna i cookie: una copia
 * per processo perderebbe quegli aggiornamenti. Quindi un processo alla volta.
 *
 * Il lock e' flock(2) su `<profilo>.lock`, preso dal descrittore di questo processo: lo
 * libera il kernel quando il processo muore, in qualunque modo, e nessuno lo toglie a chi e'
 * vivo. Dentro c'e' solo chi lo tiene, per il messaggio di chi aspetta.
 */
const tenuti = new Set();

/**
 * Il codice dell'errore di chi non ha avuto il profilo. Sta anche in testa al messaggio, perche'
 * il turno legge dal log solo il testo dopo `Error:` (scripts/turno.mjs, comando recupera).
 */
export const PROFILO_OCCUPATO = 'PROFILO_OCCUPATO';

export const erroreProfiloOccupato = (messaggio) =>
  Object.assign(new Error(`${PROFILO_OCCUPATO}: ${messaggio}`), { code: PROFILO_OCCUPATO, transitorio: true });

function prova(fd) {
  const r = spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'pipe', fd], encoding: 'utf8' });
  if (r.error) throw new Error(`profilo di login: flock(1) non eseguibile (${r.error.code ?? r.error.message})`);
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  throw new Error(`profilo di login: flock esce con ${r.status}: ${r.stderr}`);
}

function chi(file) {
  try { return readFileSync(file, 'utf8').trim().split('\n').join(' ') || null; } catch { return null; }
}

/**
 * Prende il profilo, aspettando al massimo `entroMs` (e smettendo appena `fermo()` e' vero).
 * `{ preso: true, atteso, rilascia }`, oppure `{ preso: false, atteso, chi, messaggio }` senza aver
 * toccato niente. `atteso`: al primo tentativo il profilo era di un altro.
 */
export async function prendiProfilo(profilo, { scopo, entroMs = 0, ogniMs = 2_000, fermo = () => false } = {}) {
  const file = `${resolve(profilo)}.lock`;
  let atteso = false;
  const rifiuto = (motivo) => ({ preso: false, atteso, chi: chi(file),
    messaggio: `profilo di login ${profilo} ${motivo}, tenuto da: ${chi(file) ?? 'sconosciuto'}` });
  if (tenuti.has(file)) return rifiuto('gia\' aperto da questo stesso processo');
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const fd = openSync(file, 'a+', 0o600);
  const limite = Date.now() + entroMs;
  try {
    while (!prova(fd)) {
      atteso = true;
      if (fermo() || Date.now() >= limite) {
        closeSync(fd);
        return rifiuto(fermo() ? 'occupato, attesa interrotta' : `occupato per piu' di ${Math.round(entroMs / 1000)} s`);
      }
      await new Promise((ok) => setTimeout(ok, Math.min(ogniMs, Math.max(0, limite - Date.now()))));
    }
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  tenuti.add(file);
  ftruncateSync(fd, 0);
  writeSync(fd, `${process.pid} ${scopo ?? ''} ${new Date().toISOString()}\n`);
  let aperto = true;
  return {
    preso: true,
    atteso,
    rilascia: () => {
      if (!aperto) return;
      aperto = false;
      tenuti.delete(file);
      closeSync(fd);
    },
  };
}

/** Per i comandi a mano: prende il profilo o si ferma dicendo chi lo tiene. Lo libera l'uscita. */
export async function prendiProfiloOFerma(profilo, opzioni) {
  const lock = await prendiProfilo(profilo, opzioni);
  if (!lock.preso) throw erroreProfiloOccupato(lock.messaggio);
  return lock;
}
