// Client GHL: due canali distinti.
//   pit()  -> services.leadconnectorhq.com, PIT token. Lettura + setup (pipeline, tag, campi).
//   ghl()  -> backend.leadconnectorhq.com, sessione admin. Unico canale che sa CREARE workflow.
// La sessione admin sta in .ghl-session.json, prodotta da `npm run session`.
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertClientSlug, assertExistingPathInside } from '../paths.mjs';
import {
  assertWriteAllowed, audit, bozzaIgnotaAmmessa, classificaScrittura, confirmIdentity, coniaPermesso,
  parseFattiDelToken, parseMembership, principalDa, resetAmmesso, spendiPermesso,
} from './guard.mjs';
import { eseguiScrittura } from './scrittura.mjs';
import { HttpResponseError } from './http-response-error.mjs';
import { PROFILO_OCCUPATO } from './profilo-login.mjs';
import { improntaRefresh } from './login-fallito.mjs';

// fileURLToPath, non URL.pathname: il progetto sta in una cartella con uno spazio
// nel nome e pathname lo restituirebbe come %20.
export const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));

/**
 * Il cliente su cui gira questa run. Lo imposta `bin/ghl.mjs` insieme all'ambiente.
 * Senza, tutto finisce in `artifacts/default/` invece di mescolarsi con altri.
 */
export const CLIENT = assertClientSlug(process.env.GHL_CLIENT || 'default');

/**
 * Artifact per cliente. Prima erano tutti in `artifacts/`, quindi il secondo
 * cliente sovrascriveva il piano del primo senza dire niente — e quel file e'
 * l'unica traccia di cosa abbiamo scritto nel CRM di qualcuno.
 */
export const ARTIFACTS = join(ROOT, 'artifacts', CLIENT);

/**
 * La sessione invece e' CONDIVISA, di proposito: il token Firebase e' di un utente
 * di servizio aggiunto a ogni location cliente, e il suo claim `locations` le
 * elenca tutte. Un solo file vale per tutti. `GHL_SESSION_FILE` la separa se un
 * cliente dovesse avere un'identita' diversa.
 */
export const SESSION_FILE = process.env.GHL_SESSION_FILE
  ? assertExistingPathInside(ROOT, resolve(ROOT, process.env.GHL_SESSION_FILE), 'GHL_SESSION_FILE')
  : join(ROOT, '.ghl-session.json');
const SESSION_LOCK = `${SESSION_FILE}.refresh.lock`;

/** Stesso motivo: process.argv[1] e' un path, import.meta.url un URL codificato. */
export const isMain = (metaUrl) =>
  process.argv[1] ? resolve(fileURLToPath(metaUrl)) === resolve(process.argv[1]) : false;

export const LOCATION = process.env.GHL_LOCATION_ID;
export const COMPANY = process.env.GHL_COMPANY_ID;
export const USER = process.env.GHL_USER_ID;
export const ACTOR_EMAIL = process.env.GHL_EXPECTED_USER_EMAIL;
export const ACTOR_ROLE = process.env.GHL_EXPECTED_USER_ROLE;
export const PIT = process.env.GHL_PIT;
const ORIGIN = process.env.GHL_APP_ORIGIN || 'https://app.gohighlevel.com';

if (!LOCATION) throw new Error('GHL_LOCATION_ID mancante: lancia con node bin/ghl.mjs <comando> --client <slug>, che carica clients/<slug>.env');

const BASE_HEADERS = {
  channel: 'APP',
  source: 'WEB_USER',
  version: '2021-07-28',
  origin: ORIGIN,
  referer: ORIGIN + '/',
  'content-type': 'application/json',
  accept: 'application/json',
};

export const hasSession = () => existsSync(SESSION_FILE);

function assertMutationIdentityConfig() {
  const required = [
    ['GHL_COMPANY_ID', COMPANY],
    ['GHL_USER_ID', USER],
    ['GHL_EXPECTED_USER_EMAIL', ACTOR_EMAIL],
    ['GHL_EXPECTED_USER_ROLE', ACTOR_ROLE],
  ];
  const missing = required
    .filter(([, value]) => !value || /^<|da scegliere|undefined|null$/i.test(String(value).trim()))
    .map(([name]) => name);
  if (missing.length || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(ACTOR_EMAIL || ''))) {
    throw new Error(`identity config incompleta o non valida: ${missing.join(', ') || 'GHL_EXPECTED_USER_EMAIL'}`);
  }
}

function load() {
  if (!hasSession()) {
    throw new Error(
      'Sessione admin assente.\n' +
      'Il PIT non basta: l\'API pubblica non espone la creazione workflow.\n' +
      'Lancia:  npm run session   (login una volta, poi headless).'
    );
  }
  return JSON.parse(readFileSync(SESSION_FILE, 'utf8'));
}

const save = (s) => {
  const temporary = `${SESSION_FILE}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temporary, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, SESSION_FILE);
  chmodSync(SESSION_FILE, 0o600);
};

function expOf(jwt) {
  try {
    return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString()).exp * 1000;
  } catch {
    return 0;
  }
}

const fresca = (s) => Date.now() <= expOf(s['token-id'] || '') - 120_000;

/*
 * Un solo processo alla volta rinnova o rifa' il login: la sessione e' di tutti i clienti.
 * Il lock vale finche' e' vivo il pid che l'ha preso. Un login con OTP dura minuti e non
 * va interrotto; un processo ucciso lo libera subito, senza aspettare una scadenza.
 */
const LOCK_ATTESA_MS = 10 * 60_000;
const pidVivo = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

function rubaSeMorto() {
  let contenuto, eta;
  try { contenuto = readFileSync(SESSION_LOCK, 'utf8'); eta = Date.now() - statSync(SESSION_LOCK).mtimeMs; } catch { return; }
  const [nonceMorto, pid] = contenuto.split('\n');
  if (/^[1-9][0-9]*$/.test(pid ?? '') ? pidVivo(Number(pid)) : eta < 60_000) return;
  const sepolto = `${SESSION_LOCK}.morto-${randomUUID()}`;
  try { renameSync(SESSION_LOCK, sepolto); } catch { return; }
  // Fra la lettura e il rename un altro puo' aver gia' messo il suo lock al posto del morto.
  if (readFileSync(sepolto, 'utf8').split('\n', 1)[0] !== nonceMorto) { try { linkSync(sepolto, SESSION_LOCK); } catch { /* ne e' gia' nato un terzo */ } }
  unlinkSync(sepolto);
}

export async function conLockSessione(lavoro) {
  const scadenza = Date.now() + LOCK_ATTESA_MS;
  const nonce = randomUUID();
  for (;;) {
    try { writeFileSync(SESSION_LOCK, `${nonce}\n${process.pid}\n`, { mode: 0o600, flag: 'wx' }); break; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      rubaSeMorto();
      if (Date.now() > scadenza) {
        throw Object.assign(new Error('lock refresh sessione occupato oltre il timeout: nessun rinnovo concorrente sicuro'), { transitorio: true });
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
  }
  try {
    return await lavoro();
  } finally {
    try { if (readFileSync(SESSION_LOCK, 'utf8').split('\n', 1)[0] === nonce) unlinkSync(SESSION_LOCK); }
    catch { /* lock gia' rilasciato */ }
  }
}

/** Una riga per ogni rinnovo o login riuscito: "un solo refresh" si conta qui. */
function registraRinnovo(evento, s) {
  const file = join(ROOT, 'artifacts', 'session-refresh.log');
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), evento, pid: process.pid, client: CLIENT,
    owner: process.env.GHL_CRON_OWNER || null }) + '\n');
  return s;
}

/**
 * Rinnova il token Firebase direttamente su Google, senza browser.
 *
 * E' questo che rende la run autonoma: il refresh token Firebase non scade, e
 * l'endpoint securetoken restituisce un id_token nuovo che l'API interna accetta
 * come `token-id`. Il browser serve UNA volta sola, per l'estrazione iniziale.
 * Si chiama solo dentro `conLockSessione`.
 */
async function refresh(s) {
  if (!s.refreshToken || !s.apiKey) {
    throw new Error('refreshToken/apiKey assenti in .ghl-session.json: rilancia npm run session');
  }
  /*
   * Il rinnovo ha DUE fallimenti che si somigliano e vogliono risposte opposte.
   *
   *   429  `Quota exceeded for quota metric 'Token exchange' ... per minute`
   *        E' una quota AL MINUTO di Google, e si esaurisce quando piu' processi
   *        rinnovano insieme: il cron ogni 5 minuti, una campagna di probe.
   *        Passa da se': va solo aspettato.
   *   400  `invalid_grant` / `TOKEN_EXPIRED`
   *        Il refresh token non vale piu'. `session()` fa un solo login autonomo
   *        (profilo Chrome, poi credenziali e OTP dalla casella dell'agent).
   *
   * ⚠ Prima questo codice diceva «Rilancia: npm run session» per TUTTI i casi. Su un
   * 429 e' un consiglio impossibile da seguire per chi gira da solo: `npm run session`
   * vuole un browser con un login vivo, e il cron non ne ha uno. Quindi una quota
   * rientrata in trenta secondi fermava la run e mandava l'agent a cercare una
   * soluzione che non esiste. Visto sulla VM il 10/09/2026.
   */
  let r, body;
  for (let tentativo = 1; tentativo <= 4; tentativo++) {
    r = await fetch(`https://securetoken.googleapis.com/v1/token?key=${s.apiKey}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: s.refreshToken }),
    }).catch((errore) => {
      throw Object.assign(new Error(`refresh token Firebase: errore di rete: ${errore.message || errore}`), { transitorio: true });
    });
    body = await r.json().catch(() => ({}));
    if (r.ok && body.id_token) break;
    if (r.status !== 429 || tentativo === 4) break;
    const attesa = tentativo * 15_000;   // 15s, 30s, 45s: la quota e' al minuto
    console.log(`[client] quota di rinnovo token esaurita (429): aspetto ${attesa / 1000}s e riprovo (${tentativo}/3)`);
    await new Promise((res) => setTimeout(res, attesa));
  }
  if (!r.ok || !body.id_token) {
    const quota = r.status === 429;
    throw Object.assign(new Error(
      `refresh token Firebase fallito (${r.status}).\n` +
      (quota
        ? 'E\' la quota AL MINUTO di Google sul rinnovo token, non un problema di sessione: '
          + 'aspetta un minuto e rilancia lo stesso comando. Non serve un browser, e '
          + '`npm run session` non c\'entra. Se capita spesso, sta girando piu\' di un '
          + 'processo che rinnova insieme (cron, prove visuali, campagne di probe).'
        : 'Il refresh token non e\' piu\' valido. Chi passa da `session()` rifa\' il login '
          + 'da se\' (profilo Chrome, poi login autonomo col codice letto dalla casella '
          + 'dell\'agent); se vedi questo messaggio, anche quello non ha funzionato.') +
      '\n' + JSON.stringify(body).slice(0, 300)
    ), { transitorio: TRANSIENT.has(r.status) });
  }
  s['token-id'] = body.id_token;
  if (body.refresh_token) s.refreshToken = body.refresh_token;
  delete s.authorization; // l'API interna vuole solo token-id: authorization da' 401
  save(s);
  return s;
}

/**
 * Il refresh token e' morto: si rifa' il login invece di fermare la run.
 *
 * Finora questo caso finiva con «serve il browser, `npm run session`» — un consiglio
 * che il cron non puo' seguire, perche' non ha nessuno davanti allo schermo. Era
 * l'ultima dipendenza umana rimasta nella catena del token.
 *
 * Adesso `captureSession()` prova prima il profilo Chrome (nessuna credenziale) e poi
 * il login autonomo, che legge da se' il codice di verifica dalla casella dell'agent.
 * Si tenta UNA volta sola: se anche il login fallisce, il problema non e' la scadenza
 * e riprovare in cerchio nasconderebbe la causa vera.
 */
/**
 * Questo errore di refresh giustifica un nuovo login?
 *
 * Solo il refresh token morto. Un 429 e' una quota AL MINUTO di Google: rifare il login
 * li' sarebbe sbagliato due volte — non serve, e brucia un codice di verifica per
 * niente. Esportata perche' e' la decisione che conta, ed e' l'unica cosa qui dentro
 * che si possa provare senza una sessione vera.
 */
export function refreshTokenMorto(messaggio) {
  return /invalid_grant|TOKEN_EXPIRED/i.test(String(messaggio ?? ''));
}

/*
 * Un login fallito vale per tutti i processi, non solo per quello che l'ha tentato: chi
 * prende il lock dopo trova lo stesso refresh token morto e brucerebbe un secondo codice.
 * Il marcatore e' legato al refresh token e non scade: lo rende muto solo una sessione nuova
 * (`npm run session`). Con una scadenza il cron chiedeva un codice ogni mezz'ora.
 */
const LOGIN_FALLITO = `${SESSION_FILE}.login-failed`;

let riLoginTentato = false;
async function riprendiSessione(causa, s) {
  if (riLoginTentato) throw causa;
  let fallito = null;
  try { fallito = JSON.parse(readFileSync(LOGIN_FALLITO, 'utf8')); } catch { /* nessun login fallito */ }
  if (fallito?.refreshSha256 === improntaRefresh(s)) {
    throw new Error(`login autonomo gia' fallito alle ${fallito.at} (pid ${fallito.pid}) con questo refresh token: nessun secondo codice OTP. Serve una sessione nuova: npm run session.\n${causa.message}`);
  }
  riLoginTentato = true;
  console.log('[client] refresh token non piu\' valido: rifaccio il login da zero.');
  // Import tardivo: session.mjs carica Playwright, che non deve pesare su ogni
  // processo che importa il client solo per leggere.
  const { captureSession } = await import('./session.mjs');
  try {
    await captureSession();
  } catch (errore) {
    // Il profilo del browser occupato da un altro processo non ha chiesto nessun codice.
    if (errore.code === PROFILO_OCCUPATO) throw errore;
    writeFileSync(LOGIN_FALLITO, JSON.stringify({ at: new Date().toISOString(), pid: process.pid, refreshSha256: improntaRefresh(s) }) + '\n', { mode: 0o600 });
    throw errore;
  }
  rmSync(LOGIN_FALLITO, { force: true });
  return load();
}

// Rete, quota e lato server del refresh e lock di sessione occupato sono transitori; sessione
// o credenziali assenti e ogni errore del login autonomo, anche di rete dopo l'invio dell'OTP,
// sono di sistema.
async function session() {
  try {
    const s = load();
    if (fresca(s)) return s;
    return await conLockSessione(async () => {
      // Chi ha preso il lock dopo un altro trova gia' la sessione nuova.
      const latest = load();
      if (fresca(latest)) return latest;
      try {
        return registraRinnovo('refresh', await refresh(latest));
      } catch (errore) {
        if (!refreshTokenMorto(errore.message)) throw errore;
        return registraRinnovo('login', await riprendiSessione(errore, latest));
      }
    });
  } catch (errore) {
    return sistemico(errore);
  }
}

/**
 * API interna con sessione admin. L'unica che scrive sui workflow.
 *
 * Verificato sul campo: basta l'header `token-id` col JWT Firebase. Con il solo
 * `authorization: Bearer <jwt>` risponde 401, quindi `authorization` non e' la
 * chiave: si manda solo se la sessione ce l'ha.
 */
/**
 * Errori del lato server, non del payload: su una run da 26 workflow (circa 100
 * chiamate) un 503 isolato faceva fallire un workflow buono. Si riprova solo su
 * questi: un 400 e' un payload sbagliato e riprovarlo e' inutile.
 */
const TRANSIENT = new Set([429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function retryBudget(method, attempts = 4) {
  const verb = String(method || '').toUpperCase();
  return ['GET', 'HEAD', 'OPTIONS'].includes(verb) ? attempts : 1;
}

async function fetchRetry(method, url, headers, body, { attempts = 4 } = {}) {
  const maxAttempts = retryBudget(method, attempts);
  let last;
  for (let i = 1; i <= maxAttempts; i++) {
    const r = await fetch(url, {
      method,
      redirect: 'error',
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }).catch((e) => ({ ok: false, status: 0, _netError: e }));

    if (r.ok || !(TRANSIENT.has(r.status) || r.status === 0)) return r;
    last = r;
    if (i < maxAttempts) {
      const wait = 500 * 2 ** (i - 1); // 0,5s → 1s → 2s
      console.log(`[client] ${r.status || 'errore di rete'} su ${method} ${url.split('?')[0]}: riprovo tra ${wait}ms (${i}/${maxAttempts - 1})`);
      await sleep(wait);
    }
  }
  return last;
}

function auditPath(path) {
  try {
    const url = new URL(path, 'https://backend.leadconnectorhq.com');
    url.search = '';
    url.hash = '';
    return url.pathname;
  } catch {
    return String(path).split('?')[0];
  }
}

function responseId(data) {
  if (!data || typeof data !== 'object') return null;
  return data.id ?? data._id ?? data.workflow?.id ?? data.trigger?.id ?? data.tag?.id
    ?? data.customField?.id ?? data.customField?.fieldKey ?? null;
}

function auditWriteResult({ requestId, channel, method, path, status, ok, data, outcome }) {
  audit(ROOT, {
    event: 'write_result',
    requestId,
    client: CLIENT,
    channel,
    method,
    path: auditPath(path),
    locationId: LOCATION,
    companyId: COMPANY,
    actorId: USER,
    run: process.env.RUN || null,
    specSha256: process.env.GHL_SPEC_SHA256 || null,
    status,
    ok,
    outcome,
    responseId: responseId(data),
  });
}

const CURRENT_URL = 'https://backend.leadconnectorhq.com/oauth/2/login/current';
const userUrl = () => `https://backend.leadconnectorhq.com/users/${encodeURIComponent(USER)}`;
const corpoCurrent = (body) => (body ? body.data ?? body : null);
const corpoUtente = (body) => (body ? body.user ?? body.data ?? body : null);

// Prima di una scrittura un guasto di trasporto non e' un "non leggibile": e' un errore che
// si ritenta, e non dice niente di identita' o membership.
function lettureIdentita(s) {
  const headers = { ...BASE_HEADERS, 'token-id': s['token-id'] };
  return {
    tokenId: s['token-id'],
    leggiLocation: () => readLocation(s, { trasporto: true }),
    leggiFattiDelToken: async () => corpoCurrent(await getJson(CURRENT_URL, headers, { trasporto: true })),
    leggiMembership: async () => (USER ? corpoUtente(await getJson(userUrl(), headers, { trasporto: true })) : null),
  };
}

async function confirmMutationIdentity(s) {
  await confirmIdentity(ROOT, LOCATION, lettureIdentita(s), {
    userId: USER, companyId: COMPANY, email: ACTOR_EMAIL, role: ACTOR_ROLE,
  });
}

const urlBackend = (path) => (path.startsWith('http') ? path : `https://backend.leadconnectorhq.com${path}`);

// Un errore deterministico che non dipende dal workflow (allowlist, configurazione, identita'
// diversa, membership assente o revocata, utente cancellato, ruolo o permessi, login fallito)
// fermerebbe ogni scrittura allo stesso modo: chi ne fa molte lo dice una volta. Il trasporto no.
const sistemico = (error) => { throw error.transitorio ? error : Object.assign(error, { sistemico: true }); };

/**
 * L'unico modo di mutare un workflow. `richiesta`: metodo, path, workflowId (null solo
 * per la creazione), `leggi: { doc, trigger }`, `tentativo`, le opzioni della porta (scrittura.mjs),
 * `verifica(oss)`, `corpo(oss)`, `raw`, `beforeWrite`. Membership, lista e le letture
 * dichiarate partono in una sola attesa (scrittura.mjs), poi un permesso per questa sola
 * richiesta.
 */
export async function muta(richiesta) {
  const url = urlBackend(richiesta.path);
  try {
    assertWriteAllowed(ROOT, richiesta.metodo, url, LOCATION, undefined, COMPANY);
    assertMutationIdentityConfig();
  } catch (error) {
    sistemico(error);
  }
  const s = await session();
  return eseguiScrittura(richiesta, {
    leggiIdentita: () => confirmMutationIdentity(s).catch(sistemico),
    chiama: ghl,
    location: LOCATION,
    bozzaIgnota: bozzaIgnotaAmmessa(ROOT, LOCATION),
    resetAmmesso: resetAmmesso(ROOT, LOCATION),
    scrivi: (body) => ghl(richiesta.metodo, richiesta.path, { body, raw: richiesta.raw, beforeWrite: richiesta.beforeWrite,
      permesso: coniaPermesso(richiesta.metodo, url, s) }),
  });
}

export async function ghl(method, path, { body, raw = false, beforeWrite, permesso } = {}) {
  const url = urlBackend(path);
  assertWriteAllowed(ROOT, method, url, LOCATION, body, COMPANY);
  assertMutationIdentityConfig();
  const scrittura = method !== 'GET' && method !== 'HEAD';
  // Una scrittura di workflow parte con la sessione con cui muta() ha confermato identita' e membership.
  const diWorkflow = scrittura && classificaScrittura(method, url);
  const s = diWorkflow ? spendiPermesso(permesso, method, url) : await session();
  let requestId = null;
  if (scrittura) {
    if (!diWorkflow) await confirmMutationIdentity(s);
    requestId = randomUUID();
    audit(ROOT, {
      event: 'write_attempt',
      requestId,
      client: CLIENT,
      channel: 'internal',
      method,
      path: auditPath(path),
      locationId: LOCATION,
      companyId: COMPANY,
      actorId: USER,
      run: process.env.RUN || null,
      specSha256: process.env.GHL_SPEC_SHA256 || null,
    });
  }
  if (method !== 'GET' && method !== 'HEAD') beforeWrite?.();
  const r = await fetchRetry(method, url, {
    ...BASE_HEADERS,
    ...(new URL(url).pathname.startsWith('/reporting/dashboards') ? { version: '2021-04-15', 'x-reporting-api-version': '3' } : {}),
    'token-id': s['token-id'],
    ...(s.authorization ? { authorization: s.authorization } : {}),
  }, body);

  if (r._netError) {
    if (requestId) auditWriteResult({ requestId, channel: 'internal', method, path, status: 0, ok: false, data: null, outcome: 'network_error' });
    if (raw) return { status: 0, ok: false, data: String(r._netError.message || r._netError) };
    throw Object.assign(new Error(`${method} ${url} -> errore di rete: ${r._netError.message || r._netError}`), { transitorio: true });
  }
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (requestId) auditWriteResult({ requestId, channel: 'internal', method, path, status: r.status, ok: r.ok, data, outcome: r.ok ? 'success' : 'http_error' });
  if (raw) return { status: r.status, ok: r.ok, data };
  if (!r.ok) {
    const target = new URL(url);
    throw new HttpResponseError(`${method} ${url} -> ${r.status} ${JSON.stringify(data).slice(0, 600)}`, {
      status: r.status, method, path: target.pathname + target.search, transitorio: TRANSIENT.has(r.status),
    });
  }
  return data;
}

/**
 * API pubblica con PIT. Lettura, pipeline, tag, campi, utenti.
 *
 * **Senza PIT non si ferma: passa dall'API interna.** I path dell'inventario sono
 * identici sui due host, e con la sessione admin rispondono tutti 200 — verificato
 * il 09/09/2026 sulla location di Bluebird-movers, tutti e otto quelli che usa
 * `discover.mjs`:
 *
 *   /locations/{id}                          200      /locations/{id}/customValues  200
 *   /opportunities/pipelines?locationId=     200 (2)   /users/?locationId=          200 (1)
 *   /locations/{id}/tags                     200      /calendars/?locationId=      200 (0)
 *   /locations/{id}/customFields?model=all   200 (21)  /workflows/?locationId=      200 (11)
 *
 * Perche' serve: il PIT si crea a mano nella UI di ogni location, quindi era l'ultimo
 * pezzo di `clients/<slug>.env` che una persona doveva incollare — e un cliente nuovo
 * senza PIT moriva qui con `401` su `pipelines`, dopo che tutto il resto (spec,
 * cancello, audit) era passato. Succedeva il 09/09 al primo cliente vero.
 *
 * La delega tiene tutte le difese: `ghl()` fa `assertWriteAllowed`, `confirmIdentity`
 * e scrive l'audit — con `channel: 'internal'`, che e' la verita' di dove e' passata.
 * E `{ raw: true }` restituisce esattamente la forma di `pit()`, `{status, ok, data}`,
 * cosi' i due chiamanti (`discover` col suo retry, `setup` col suo) non cambiano.
 */
export async function pit(method, path, { body } = {}) {
  if (!PIT) return ghl(method, path, { body, raw: true });
  if (classificaScrittura(method, path)) throw new Error(`SCRITTURA BLOCCATA: ${method} ${path} tocca un workflow e non passa da muta()`);
  const needsIdentity = !['GET', 'HEAD'].includes(String(method).toUpperCase());
  const url = path.startsWith('http') ? path : `https://services.leadconnectorhq.com${path}`;
  assertWriteAllowed(ROOT, method, url, LOCATION, body, COMPANY);
  if (needsIdentity) assertMutationIdentityConfig();
  const s = needsIdentity ? await session() : null;
  let requestId = null;
  if (needsIdentity) {
    await confirmMutationIdentity(s);
    requestId = randomUUID();
    audit(ROOT, {
      event: 'write_attempt',
      requestId,
      client: CLIENT,
      channel: 'pit',
      method,
      path: auditPath(path),
      locationId: LOCATION,
      companyId: COMPANY,
      actorId: USER,
      run: process.env.RUN || null,
      specSha256: process.env.GHL_SPEC_SHA256 || null,
    });
  }
  const r = await fetchRetry(method, url, {
    Authorization: `Bearer ${PIT}`,
    Version: '2021-07-28',
    'content-type': 'application/json',
    accept: 'application/json',
  }, body);

  if (r._netError) {
    if (requestId) auditWriteResult({ requestId, channel: 'pit', method, path, status: 0, ok: false, data: null, outcome: 'network_error' });
    return { status: 0, ok: false, data: String(r._netError.message || r._netError) };
  }
  const text = await r.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (requestId) auditWriteResult({ requestId, channel: 'pit', method, path, status: r.status, ok: r.ok, data, outcome: r.ok ? 'success' : 'http_error' });
  return { status: r.status, ok: r.ok, data };
}

/**
 * Legge la location per confermarne l'identita' prima di scrivere.
 * Fetch diretta di proposito: non deve passare da pit(), che a sua volta chiama
 * la guardia. Ed e' una `function` perche' viene usata piu' sopra.
 */
async function readLocation(sessionSnapshot = null, { trasporto = false } = {}) {
  const url = PIT
    ? `https://services.leadconnectorhq.com/locations/${LOCATION}`
    : `https://backend.leadconnectorhq.com/locations/${LOCATION}`;
  const token = sessionSnapshot?.['token-id'] || (await session())['token-id'];
  const headers = PIT
    ? { Authorization: `Bearer ${PIT}`, Version: '2021-07-28', accept: 'application/json' }
    : { ...BASE_HEADERS, 'token-id': token };
  const d = await getJson(url, headers, { trasporto });
  return d?.location ?? d?.data?.location ?? d?.data ?? null;
}

async function getJson(url, headers, { trasporto = false } = {}) {
  const r = await fetchRetry('GET', url, headers);
  if (!r.ok && trasporto && (r.status === 0 || TRANSIENT.has(r.status))) {
    throw Object.assign(new Error(`GET ${url.split('?')[0]} -> ${r.status || 'errore di rete'}`), { transitorio: true });
  }
  if (!r.ok) return null;
  return r.json().catch(() => null);
}

export const canonicalPrincipal = (current, user, expectedUserId = null) =>
  principalDa(parseFattiDelToken(current), parseMembership(user), expectedUserId);

/**
 * Legge il principal corrente e la membership reale. Il claim JWT `locations` non
 * viene usato: puo' essere stale anche dopo l'aggiunta dell'utente a una location.
 */
async function readPrincipalParts(sessionSnapshot) {
  if (!sessionSnapshot?.['token-id'] || !USER) return null;
  const headers = { ...BASE_HEADERS, 'token-id': sessionSnapshot['token-id'] };
  const [currentBody, userBody] = await Promise.all([getJson(CURRENT_URL, headers), getJson(userUrl(), headers)]);
  if (!currentBody || !userBody) return null;
  return { current: corpoCurrent(currentBody), user: corpoUtente(userBody) };
}

export async function readIdentity() {
  const s = await session();
  const [location, parti] = await Promise.all([readLocation(s), readPrincipalParts(s)]);
  return {
    location,
    principal: parti && canonicalPrincipal(parti.current, parti.user, USER),
    current: parti?.current ?? null,
    record: parti?.user ?? null,
  };
}

/** pit() che alza se non ok: per gli step dove il fallimento deve fermare la run. */
export async function pitOk(method, path, opts) {
  const r = await pit(method, path, opts);
  if (!r.ok) throw new Error(`${method} ${path} -> ${r.status} ${JSON.stringify(r.data).slice(0, 500)}`);
  return r.data;
}
