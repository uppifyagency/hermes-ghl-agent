import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { assertProbeAllowed } from '../ghl/guard.mjs';
export function isGenerativePost(path, body) {
  if (!/\/v3\/ai\/message(?:\?|$)/.test(path)) return true;
  let mode;
  try { mode = JSON.parse(body)?.state?.authoringControl?.mode; }
  catch { mode = String(body).match(/"authoringControl":\{"mode":"([^"]+)"/)?.[1]; }
  return !['inspect', 'acknowledge', 'apply_failed', 'discard', 'discard_active'].includes(mode);
}

/** Il route handler della lane distingue la quota esaurita da ogni altro errore con questo codice. */
export const ERRORE_QUOTA = 'ASKAI_QUOTA';
const erroreQuota = (message) => Object.assign(new Error(message), { code: ERRORE_QUOTA });

export const generationsUsed = budget => budget.posts.filter(post => post.generative ?? isGenerativePost(post.path, post.body)).length;

export function recordAiPost(file, { path, body, maximum = 50, context = null }) {
  const budget = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { maximum, posts: [], stopped: null };
  if (!Array.isArray(budget.posts)) throw new Error('registro generazioni non valido');
  const generative = isGenerativePost(path, body);
  if (budget.stopped || (generative && generationsUsed(budget) >= Math.min(maximum, budget.maximum ?? maximum))) throw erroreQuota(`budget Ask AI fermato: ${budget.stopped ?? maximum}`);
  budget.posts.push({ path, generative, at: new Date().toISOString(), context });
  writeFileSync(file, JSON.stringify(budget, null, 2), { mode: 0o600 });
  return budget;
}

export function stopAiBudget(file, reason) {
  const budget = JSON.parse(readFileSync(file, 'utf8'));
  budget.stopped = reason;
  writeFileSync(file, JSON.stringify(budget, null, 2), { mode: 0o600 });
}

/*
 * Registro giornaliero delle generazioni di una location (`registroLane`): il limite GHL
 * (50 in 24 ore, ancora vero su v3: `prova-quota-askai`, 27/10/2026) non e' per run, e' per
 * location.
 * Un file per generazione, creato con O_EXCL: nessun file ha due scrittori, la somma si
 * fa in lettura. Due prenotazioni concorrenti al limite possono rifiutare entrambe.
 */
export const REGISTRO_GIORNALIERO = 'artifacts/askai-generazioni';
export const TETTO_GIORNALIERO = 48;
export const FINESTRA_MS = 24 * 3600_000;
export const CAP_VOCE = 6;

/*
 * Il limite e' per location, provato il 27/10/2026: con test-location oltre quota
 * (`RATE_LIMITED` alle 19:18) harbor-sofas ha generato quattro volte alle 19:10-19:17,
 * stesso utente service-agent e stessa company. Quindi un registro per location, ognuno
 * col suo tetto, e un rate limit vero ferma solo la location che l'ha ricevuto. Fino a
 * quel giorno il registro era uno solo per tutti i clienti: oak-street-bakery con 43
 * generazioni ha fermato la ripresa di harbor-sofas dopo 2.
 *
 * La prova di quota (`prova-quota-askai`, solo test-location) deve arrivare al limite vero di
 * GHL: conta in un registro suo e senza tetto, e non consuma quello dei clienti.
 */
export const REGISTRO_PROVA_QUOTA = 'tmp/askai-quota/registro';

export function registroLane({ root, client, locationId, prova = false }) {
  if (!prova) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(locationId ?? ''))) throw new Error(`registro Ask AI: location non valida (${locationId})`);
    return { dir: join(root, REGISTRO_GIORNALIERO, locationId), tetto: TETTO_GIORNALIERO };
  }
  // Only a location ratified as a test location (probeAllowed in the allowlist) may run the quota probe.
  assertProbeAllowed(root, locationId);
  return { dir: join(root, REGISTRO_PROVA_QUOTA), tetto: Infinity };
}
export const MIN_VOCE = 2;

const tsDi = name => Number(name.match(/^g-(\d+)-/)?.[1]);

function letturaRegistro(dir, { finestraMs, now }) {
  if (!existsSync(dir)) return { usate: 0, fermo: null };
  const nomi = readdirSync(dir);
  const usate = nomi.filter(n => n.startsWith('g-') && now - tsDi(n) < finestraMs).length;
  const fermo = nomi.filter(n => n.startsWith('stop-')).map(n => { try { return JSON.parse(readFileSync(join(dir, n), 'utf8')); } catch { return null; } })
    .filter(s => s && Date.parse(s.fino) > now).sort((a, b) => Date.parse(b.fino) - Date.parse(a.fino))[0] ?? null;
  return { usate, fermo };
}

/** Prenota una generazione prima dell'invio. Un POST non generativo (inspect, acknowledge) passa senza file. */
export function prenotaGenerazione(dir, { path, body, contesto = null, tetto = TETTO_GIORNALIERO, finestraMs = FINESTRA_MS, now = Date.now() }) {
  if (!isGenerativePost(path, body)) return { generativa: false };
  const prima = letturaRegistro(dir, { finestraMs, now });
  if (prima.fermo) throw erroreQuota(`budget Ask AI giornaliero fermo fino a ${prima.fermo.fino}: ${prima.fermo.motivo}`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `g-${now}-${randomUUID()}.json`);
  writeFileSync(file, JSON.stringify({ at: new Date(now).toISOString(), path, contesto }), { flag: 'wx', mode: 0o600 });
  const { usate } = letturaRegistro(dir, { finestraMs, now });
  if (usate > tetto) {
    unlinkSync(file);
    throw erroreQuota(`budget Ask AI giornaliero fermato: ${tetto} generazioni nelle ultime 24 ore`);
  }
  return { generativa: true, file, usate };
}

/** Ferma il registro fino a `fino` (rate limit visto). */
export function fermaRegistro(dir, { motivo, fino, now = Date.now() }) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `stop-${now}-${randomUUID()}.json`), JSON.stringify({ motivo, fino, at: new Date(now).toISOString() }), { flag: 'wx', mode: 0o600 });
}

export function generazioniResidue(dir, { tetto = TETTO_GIORNALIERO, finestraMs = FINESTRA_MS, now = Date.now() } = {}) {
  const { usate, fermo } = letturaRegistro(dir, { finestraMs, now });
  return fermo ? 0 : Math.max(0, tetto - usate);
}

/*
 * Il tetto di generazioni di una voce. La quota equa resta il criterio quando il budget
 * basta. Quando non basta si serve il numero di voci che il residuo consente, con il
 * minimo per voce, invece di azzerarle tutte: `eseguiLista` si ferma al primo tetto a
 * zero, quindi un cap nullo sulla prima voce non costa una voce ma la lane intera.
 */
export function capVoce({ residue, vociRimaste }) {
  if (residue < MIN_VOCE) return 0;
  const equa = Math.floor(residue / Math.max(1, vociRimaste));
  return Math.min(CAP_VOCE, Math.max(MIN_VOCE, equa));
}
