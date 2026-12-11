// Ottiene la sessione admin GHL e la scrive in .ghl-session.json.
//
// Perche' serve: l'API pubblica (PIT) espone solo GET /workflows/. Creare workflow,
// trigger e step passa dall'API interna backend.leadconnectorhq.com, che vuole un
// JWT Firebase nell'header `token-id`.
//
// DUE STRATEGIE, in quest'ordine.
//
// 1. PROFILO CHROME (quella che ha funzionato, e non chiede la password).
//    Il profilo Chrome di chi ha fatto login contiene il JWT Firebase in
//    IndexedDB → firebaseLocalStorageDb. Il profilo si COPIA prima di leggerlo:
//    Chromium non puo' aprire un profilo che Chrome sta usando (lock), e non
//    vogliamo toccare il browser dell'utente.
//    Il refresh token Firebase NON scade, quindi questa estrazione serve una volta
//    sola per location: da li' in avanti `refresh()` in client.mjs rinnova da solo
//    contro securetoken.googleapis.com, senza browser.
//
// 2. LOGIN HEADLESS (ripiego autonomo, richiede credenziali).
//    Usa GHL_EMAIL/GHL_PASSWORD. Se GHL chiede un codice via email, attendiCodice
//    lo legge dalla casella dell'agent dopo il click su "Sign in" e lo compila una sola
//    volta. Il filtro temporale impedisce di riusare un OTP di un login precedente.
//
// Il percorso completo e' provato: prima si tenta il profilo Chrome, poi il login
// autonomo con OTP. Non esiste un passaggio umano previsto nella run.
//
//   npm run session                    prova il profilo Chrome, poi il login autonomo
//   npm run session -- --profile-only  solo estrazione dal profilo
//   HEADED=1 npm run session           finestra visibile per diagnosi locale
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { ROOT, SESSION_FILE, LOCATION, isMain, conLockSessione } from './client.mjs';
import { attendiCodice } from './otp-mail.mjs';
import { PROFILO_LOGIN as LOGIN_PROFILE, PROFILO_OCCUPATO, erroreProfiloOccupato, prendiProfilo } from './profilo-login.mjs';

const ORIGIN = process.env.GHL_APP_ORIGIN || 'https://app.gohighlevel.com';
const EMAIL = process.env.GHL_EMAIL;
const PASSWORD = process.env.GHL_PASSWORD;
// La casella dell'agent e' quasi sempre l'utente con cui fa login: se non e' dichiarata
// a parte, si assume quella. La App Password invece non ha ripieghi.
const OTP_EMAIL = process.env.GHL_OTP_EMAIL || EMAIL;
const OTP_APP_PASSWORD = process.env.GHL_OTP_APP_PASSWORD;
const HEADED = process.env.HEADED === '1';
const LOGIN_TIMEOUT = Number(process.env.LOGIN_TIMEOUT || 180_000);

const CHROME_CANDIDATES = [
  join(homedir(), '.chrome-agent'),
  join(homedir(), '.config/google-chrome'),
  join(homedir(), '.config/chromium'),
];
const profileFlagIndex = process.argv.indexOf('--chrome-profile');
const profileFlag = profileFlagIndex < 0 ? null : process.argv[profileFlagIndex + 1];
if (profileFlagIndex >= 0 && (!profileFlag || profileFlag.startsWith('--'))) throw new Error('--chrome-profile richiede un percorso.');
const CHROME_SRC = profileFlag || process.env.GHL_CHROME_PROFILE || process.env.CHROME_PROFILE
  || CHROME_CANDIDATES.find((path) => existsSync(path)) || CHROME_CANDIDATES[0];

const log = (...a) => console.log('[session]', ...a);

/** Legge il JWT Firebase da IndexedDB, dentro la pagina. */
const readFirebase = async (page) => page.evaluate(async () => {
  const db = await new Promise((r) => {
    const q = indexedDB.open('firebaseLocalStorageDb');
    q.onsuccess = () => r(q.result);
    q.onerror = () => r(null);
  });
  if (!db) return null;
  const store = [...db.objectStoreNames][0];
  if (!store) return null;
  const rows = await new Promise((r) => {
    const q = db.transaction(store, 'readonly').objectStore(store).getAll();
    q.onsuccess = () => r(q.result);
    q.onerror = () => r([]);
  });
  const v = rows[0]?.value;
  if (!v?.stsTokenManager?.accessToken) return null;
  return {
    apiKey: v.apiKey,
    uid: v.uid,
    'token-id': v.stsTokenManager.accessToken,
    refreshToken: v.stsTokenManager.refreshToken,
    exp: v.stsTokenManager.expirationTime,
  };
});

function claims(jwt) {
  try {
    return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64').toString());
  } catch {
    return {};
  }
}

/**
 * Il claim `locations` e' solo diagnostico: puo' essere stale. La membership autorevole
 * viene verificata dalla guardia tramite il principal letto dagli endpoint GHL.
 */
export function checkScope(sess) {
  const c = claims(sess['token-id']);
  const claimLocations = Array.isArray(c.locations) ? c.locations.length : 'n/a';
  log(`token: role=${c.role ?? '(assente)'} type=${c.type ?? '(assente)'} claim_locations=${claimLocations} (informativo)`);
  if (c.permissions && c.permissions.workflows_read_only === true) {
    throw new Error('il token e\' read-only sui workflow: serve un utente con permessi di scrittura.');
  }
  return c;
}

/** Strategia 1: copia il profilo Chrome e leggi il token. Nessuna credenziale. */
export async function fromChromeProfile() {
  if (!existsSync(CHROME_SRC)) {
    log(`profilo Chrome non trovato in ${CHROME_SRC}`);
    return null;
  }
  log('copio il profilo Chrome in una directory temporanea privata...');
  let profileCopy = null;
  const cleanup = () => {
    if (profileCopy) rmSync(profileCopy, { recursive: true, force: true });
    profileCopy = null;
  };
  const onSignal = () => {
    cleanup();
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    profileCopy = mkdtempSync(join(tmpdir(), 'ghl-engine-profile-'));
    chmodSync(profileCopy, 0o700);
    mkdirSync(join(profileCopy, 'Default'), { recursive: true, mode: 0o700 });
    const localState = join(CHROME_SRC, 'Local State');
    if (existsSync(localState)) cpSync(localState, join(profileCopy, 'Local State'), { force: true });
    // IndexedDB contiene il token Firebase; gli altri store servono solo al bootstrap dell'app.
    for (const store of ['IndexedDB', 'Local Storage', 'Session Storage', 'Preferences']) {
      const from = join(CHROME_SRC, 'Default', store);
      if (existsSync(from)) cpSync(from, join(profileCopy, 'Default', store), { recursive: true, force: true });
    }
    const ctx = await chromium.launchPersistentContext(profileCopy, {
      headless: !HEADED,
      viewport: { width: 1440, height: 900 },
    });
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForTimeout(8000);
      const sess = await readFirebase(page);
      if (!sess) {
        log('nessun token Firebase nel profilo.');
        return null;
      }
      const left = Math.round((sess.exp - Date.now()) / 60000);
      log(`token trovato, uid ${sess.uid}, scade in ${left} minuti`);
      if (left < 0) log('token scaduto, ma il refresh token e\' valido: verra\' rinnovato.');
      return sess;
    } finally {
      await ctx.close();
    }
  } finally {
    cleanup();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

/**
 * Strategia 0: il token con le location di adesso. Il claim `locations` del token-id resta
 * quello del login da cui nasce la catena di refresh, e `saas_wallet_service` risponde 401
 * sulle location che non ci sono. L'app invece, a ogni apertura, riceve da GHL un
 * `custom-firebase-token` con tutte le location del service user: ci si fa login su Firebase.
 * Gira sul profilo di login vero, sotto il suo lock: aprire l'app in una copia ruoterebbe i
 * refresh token dei cookie solo nella copia e lascerebbe il profilo sloggato.
 */
export async function fromAppToken() {
  const apiKey = existsSync(SESSION_FILE) ? JSON.parse(readFileSync(SESSION_FILE, 'utf8')).apiKey : null;
  if (!apiKey) {
    log('nessuna apiKey Firebase nella sessione: salto il token dell\'app.');
    return null;
  }
  const lock = await prendiProfilo(LOGIN_PROFILE, { scopo: 'session-app-token', entroMs: 120_000 });
  if (!lock.preso) throw erroreProfiloOccupato(lock.messaggio);
  let token = null;
  try {
    const ctx = await chromium.launchPersistentContext(LOGIN_PROFILE, { headless: !HEADED, args: ['--no-sandbox'] });
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
      for (let i = 0; i < 30 && !token; i++) {
        const cookie = (await ctx.cookies()).find((c) => c.name === 'custom-firebase-token');
        if (cookie && claims(cookie.value).exp * 1000 > Date.now() + 120_000) token = cookie.value;
        else await page.waitForTimeout(2000);
      }
    } finally {
      await ctx.close();
    }
  } finally {
    lock.rilascia();
  }
  if (!token) {
    log('l\'app non ha un custom-firebase-token valido: il profilo di login e\' sloggato?');
    return null;
  }
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token, returnSecureToken: true }),
  });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || !b.idToken) {
    log(`signInWithCustomToken: HTTP ${r.status} ${b.error?.message ?? ''}`);
    return null;
  }
  log(`token dell'app: claim_locations=${claims(b.idToken).locations?.length ?? 'n/a'}`);
  return { apiKey, uid: b.localId, 'token-id': b.idToken, refreshToken: b.refreshToken, exp: Date.now() + Number(b.expiresIn) * 1000 };
}

/** Rinnova la sessione con le location di adesso e la scrive. Lancia se non ci riesce. */
export async function rinnovaClaim() {
  const sess = await fromAppToken();
  if (!sess) throw new Error('rinnovo del claim locations non riuscito');
  checkScope(sess);
  const { exp, ...store } = sess;
  // Sotto il lock del refresh: un rinnovo in volo in un altro processo salverebbe dopo, con il claim vecchio.
  await conLockSessione(async () => writeSession(store));
  return claims(store['token-id']).locations ?? [];
}

/** Strategia 2: login headless con credenziali. Puo' fallire su OTP via email. */
export async function fromLogin() {
  if (!EMAIL || !PASSWORD) {
    if (!HEADED) {
      throw new Error(
        'nessuna sessione dal profilo Chrome, e GHL_EMAIL/GHL_PASSWORD non sono impostate.\n' +
        'Opzioni:\n' +
        '  (a) fai login su ' + ORIGIN + ' con Chrome, poi rilancia: nessuna credenziale serve;\n' +
        '  (b) HEADED=1 npm run session e fai il login a mano nella finestra.'
      );
    }
    log('nessuna credenziale: fai il login a mano nella finestra aperta...');
  }

  mkdirSync(LOGIN_PROFILE, { recursive: true, mode: 0o700 });
  chmodSync(LOGIN_PROFILE, 0o700);
  // Prima del browser e quindi prima dell'OTP: un profilo occupato non brucia un codice.
  const profilo = await prendiProfilo(LOGIN_PROFILE, { scopo: 'login', entroMs: LOGIN_TIMEOUT });
  if (!profilo.preso) {
    throw erroreProfiloOccupato(`${profilo.messaggio}: login rimandato, nessun codice chiesto`);
  }
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(LOGIN_PROFILE, {
      headless: !HEADED,
      viewport: { width: 1440, height: 900 },
      args: ['--disable-blink-features=AutomationControlled'],
    });
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForTimeout(5000);

    /*
     * "Dentro" non e' "non c'e' scritto sign in".
     *
     * La pagina del codice di verifica non contiene nessuna di quelle parole, quindi
     * questa funzione la dava per autenticata: il login usciva subito, non aspettava
     * nessun OTP, e falliva due righe dopo con "nessun token Firebase leggibile" —
     * un errore che punta al posto sbagliato. Ogni muro va nominato per quello che e'.
     */
    const loggedIn = async () => {
      const t = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
      if (/sign in|sign into your account|accedi/i.test(t)) return false;
      if (await chiedeCodice(page)) return false;
      return true;
    };

    if (!(await loggedIn())) {
      // Il momento della richiesta, non quello della risposta: e' la soglia che separa
      // il codice di QUESTO login da quelli gia' in casella.
      const inviatoAlle = new Date();
      if (EMAIL && PASSWORD) {
        log('login con le credenziali dell\'ambiente');
        await page.fill('input[type="email"], input[name="email"]', EMAIL);
        await page.fill('input[type="password"], input[name="password"]', PASSWORD);
        await page.click('button:has-text("Sign in"), button:has-text("SIGN IN"), button[type="submit"]');
      }
      const deadline = Date.now() + LOGIN_TIMEOUT;
      let codiceFatto = false;
      while (Date.now() < deadline && !(await loggedIn())) {
        // Una sola volta: se il codice letto non e' stato accettato, ritentare con lo
        // stesso criterio riprende lo stesso messaggio e gira a vuoto fino al timeout.
        if (!codiceFatto && await chiedeCodice(page)) {
          codiceFatto = true;
          await superaCodice(page, inviatoAlle);
        }
        await page.waitForTimeout(3000);
      }
      if (!(await loggedIn())) {
        throw new Error(
          'login non completato entro il timeout.' +
          (codiceFatto
            ? ' Il codice e\' stato letto e inserito, ma la pagina non e\' passata: guarda\n' +
              '  se GHL lo ha rifiutato (codice vecchio o gia\' usato).'
            : ' Nessuna richiesta di codice riconosciuta: la pagina si e\' fermata altrove.')
        );
      }
      log(codiceFatto ? 'login ok (codice letto dalla casella dell\'agent)' : 'login ok');
    } else {
      log('profilo di login gia\' autenticato');
    }

    await page.waitForTimeout(3000);
    const sess = await readFirebase(page);
    if (!sess) throw new Error('login riuscito ma nessun token Firebase leggibile.');
    return sess;
  } finally {
    await ctx?.close();
    profilo.rilascia();
  }
}

/**
 * La pagina "Verify Security Code" e' aperta?
 *
 * Si guarda il testo e non un selettore: il widget del codice cambia forma fra una
 * versione e l'altra di GHL, la frase no.
 */
const chiedeCodice = async (page) => {
  const t = await page.evaluate(() => document.body?.innerText || '').catch(() => '');
  return /verify security code|security code \(otp\)|codice di sicurezza/i.test(t);
};

/**
 * Scrive il codice nel widget e lo invia.
 *
 * Il widget di GHL e' una fila di caselle da un carattere che avanzano da sole. Due
 * strade, nell'ordine: se il numero di input corrisponde alla lunghezza del codice si
 * riempiono uno per uno; altrimenti si mette a fuoco il primo e si batte il codice
 * dalla tastiera, che e' cio' che fa un umano e che l'auto-advance gestisce comunque.
 */
async function scriviCodice(page, codice) {
  const caselle = page.locator(
    'input[type="text"], input[type="tel"], input[type="number"], input[inputmode="numeric"], input[maxlength="1"]'
  );
  const n = await caselle.count();
  if (n === codice.length) {
    for (let i = 0; i < n; i += 1) await caselle.nth(i).fill(codice[i]);
  } else if (n >= 1) {
    await caselle.first().click();
    await page.keyboard.type(codice, { delay: 80 });
  } else {
    throw new Error('pagina del codice senza campi di input riconoscibili.');
  }
  // Molti widget inviano da soli all'ultima cifra: il bottone e' un di piu', non un
  // obbligo, quindi un click fallito non deve far cadere il login.
  await page.click('button:has-text("Verify"), button:has-text("Submit"), button:has-text("Continue"), button[type="submit"]')
    .catch(() => { /* il widget si e' gia' inviato da se' */ });
}

/**
 * Chiude il passo OTP leggendo il codice dalla casella dell'agent.
 *
 * `dopo` e' il momento in cui abbiamo premuto "Sign in": qualunque codice piu' vecchio
 * appartiene a un login precedente ed e' gia' stato consumato.
 */
async function superaCodice(page, dopo) {
  // Senza App Password si passa da Codex, che sulla VM e' gia' autenticato sulla
  // casella dell'agent: e' la strada normale, non un ripiego. `attendiCodice` sceglie
  // da se' e spiega cosa manca se non puo' fare ne' l'una ne' l'altra.
  log('GHL chiede il codice di verifica: lo leggo dalla casella dell\'agent');
  const codice = await attendiCodice({
    email: OTP_EMAIL,
    appPassword: OTP_APP_PASSWORD,
    dopo,
    timeoutMs: Math.min(LOGIN_TIMEOUT, 180_000),
  });
  await scriviCodice(page, codice);
  log('codice inserito');
}

function writeSession(store) {
  const temporary = `${SESSION_FILE}.tmp-${process.pid}-${randomUUID()}`;
  writeFileSync(temporary, JSON.stringify(store, null, 2) + '\n', { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, SESSION_FILE);
  chmodSync(SESSION_FILE, 0o600);
}

export async function captureSession() {
  /*
   * `--login` salta la strategia 1, e non e' un capriccio: e' l'unico modo di
   * rinfrescare i COOKIE del profilo browser.
   *
   * Le due strategie non producono la stessa cosa. `fromChromeProfile()` copia il
   * profilo Chrome di sistema in una cartella temporanea, ne legge il token Firebase
   * e butta via la copia: il profilo di login non viene mai toccato.
   * Solo `fromLogin()` fa un login vero DENTRO quel profilo, ed e' li' che l'app GHL
   * lascia i cookie.
   *
   * Finche' il Chrome di sistema ha un token valido, la strategia 1 riesce sempre e
   * la 2 non parte mai. Il token dell'API resta fresco, i cookie del browser
   * invecchiano fino a scadere, e la lane Ask AI apre un browser sloggato: il 22/09/2026
   * su Northwind Realty sono stati 18 prompt su 18 con «iframe automation mai comparso»,
   * dopo un setup riuscito. Il CRM era pieno di asset e vuoto di automazioni.
   *
   * Nessuno dei due canali si accorgeva del guasto dell'altro. Ora c'e' un comando che
   * lo ripara: `node src/ghl/session.mjs --login`, che la lane suggerisce gia' nel suo
   * messaggio d'errore ("rilancia `session`").
   */
  const forzaLogin = process.argv.includes('--login');
  // Il profilo occupato ha gia' fatto aspettare qui: il login non lo aspetta una seconda volta.
  let occupato = null;
  const dallApp = () => fromAppToken().catch((errore) => {
    if (errore.code !== PROFILO_OCCUPATO) throw errore;
    occupato = errore;
    return null;
  });
  let sess = forzaLogin ? null : (await dallApp()) ?? (await fromChromeProfile());
  if (forzaLogin) log('--login: salto il profilo Chrome, faccio un login vero nel profilo del browser');
  if (!sess && occupato) throw occupato;
  if (!sess && !process.argv.includes('--profile-only')) sess = await fromLogin();
  if (!sess) throw new Error('nessuna sessione ottenuta.');

  checkScope(sess);
  const { exp, ...store } = sess;
  writeSession(store);
  log('scritta', SESSION_FILE, '(vale come una password)');
  return store;
}

if (isMain(import.meta.url)) {
  await captureSession();
  const { listWorkflows } = await import('./wf.mjs');
  const workflows = await listWorkflows();
  log('verifica API interna ok, workflow visibili:', workflows.length);
}
