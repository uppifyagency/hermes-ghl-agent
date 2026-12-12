// The worker's operator alerts (notify.alerts in config). Un avviso parte una volta per chiave (cliente, run, errore) ogni
// 24 ore: lo stesso guasto rilanciato a ogni tick non ripete il referto, un errore diverso parte subito.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { config } from '../config.mjs';
import { alertSender } from '../adapters/notify.mjs';
import { msg } from '../i18n.mjs';
import { leggiVoce, scriviVoce, togliVoci } from './registri.mjs';

const GIORNO_MS = 24 * 60 * 60_000;
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// The worker alerts right before it releases its locks: the sender has its own timeout
// (src/adapters/notify.mjs), so a stuck destination never keeps a lock.
const invia = (file) => alertSender(config())(file);

// Orari, PID e nomi temporanei nel messaggio non devono cambiare la chiave fra un ritento e l'altro.
export const causa = (messaggio) => String(messaggio).split('\n')[0].replace(/\d+/g, '#').slice(0, 200);

/** L'esito di un avviso dice che il messaggio e' arrivato, adesso o nelle ultime 24 ore. */
export const avvisoArrivato = (esito) => esito === 'inviato' || String(esito ?? '').startsWith("gia' segnalato");

export function avvisa(root, file, chiave) {
  // Il registro degli avvisi non deve mai fermare un turno ne' lasciare un lock orfano.
  const vecchio = join(root, 'artifacts', 'turni', 'avvisi.json');
  const cartella = join(root, 'artifacts', 'turni', 'avvisi');
  const k = sha256(chiave);
  let prima = null;
  try { prima = leggiVoce(cartella, vecchio, k); } catch {}
  if (prima && Date.now() - Date.parse(prima.at) < GIORNO_MS) return `gia' segnalato alle ${prima.at}, non reinviato`;
  const esito = invia(file);
  if (esito === 'inviato') {
    try {
      togliVoci(cartella, vecchio, (v) => !(Date.now() - Date.parse(v.at) < GIORNO_MS));
      scriviVoce(cartella, k, { at: new Date().toISOString(), testo: chiave.slice(0, 300) });
    } catch {}
  }
  return esito;
}

/** Scrive il referto di un guasto e lo avvisa. Il nome viene dalla chiave: lo stesso guasto riscrive lo stesso file. */
export function avvisaGuasto(root, chiave, testo) {
  const file = join(root, 'artifacts', 'turni', `guasto.${sha256(chiave).slice(0, 12)}.md`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, testo);
  return avvisa(root, file, chiave);
}

/** Il giro di un worker finito in errore senza che nessun figlio abbia gia' avvisato. */
export const avvisaGiro = (root, { slug, errore }) => avvisaGuasto(root, `giro:${slug ?? '-'}:${causa(errore)}`, msg('alert.tickFailed', { slug, errore }));

/** Un login autonomo fallito ferma il turno finche' una persona non rifa' la sessione: lo ripete ogni 24 ore. */
export const avvisaLoginFermo = (root, { file, at, pid }) => avvisaGuasto(root, `login-fermo:${file}:${at}`, msg('alert.loginStuck', { file, at, pid }));
