// Legge dalla casella dell'agent il codice di verifica che GHL manda al login.
//
// PERCHE' ESISTE. `fromLogin()` in session.mjs sapeva compilare email e password, poi
// si fermava: GHL manda un OTP via email su ogni dispositivo o IP nuovo, e nessuno
// leggeva quella email. Il risultato era che la sessione del browser sulla VM scadeva
// e restava scaduta — la verifica visuale della run B ha fotografato 84 volte la
// schermata di login credendo di fotografare i workflow.
//
// L'agent ha una casella sua (`agent@example.com`, creata apposta), quindi il
// codice se lo legge da solo e il login si chiude senza nessuno davanti allo schermo.
//
// DUE SORGENTI, e la prima non chiede nessuna credenziale nuova.
//
// 1. CODEX (quella in uso). Sulla VM, Codex ha il plugin Gmail installato e gia'
//    autenticato proprio su agent@example.com — verificato il 14/09/2026:
//    `gmail.get_profile` risponde con quell'indirizzo e `search_emails` vede le
//    "Login security code". Quindi la casella e' gia' raggiungibile e non serve
//    nessuna App Password.
//
//    Codex fa SOLO DA TRASPORTO. Con `--output-schema` restituisce i messaggi in una
//    forma fissa; il codice lo estrae questo modulo, con le stesse regole
//    deterministiche dell'altra strada. Un modello che "legge il codice" e' un modello
//    che lo puo' inventare, e un OTP inventato fallisce il login dando la colpa alla
//    password.
//
// 2. IMAP (ripiego). Serve una App Password Google a 16 caratteri: la password normale
//    NON apre IMAP (verificato: `[AUTHENTICATIONFAILED] Invalid credentials`). Resta
//    perche' non dipende da Codex, e perche' e' cio' che si usa se un giorno la
//    casella vive fuori da questa VM. IMAP a mano e non una libreria: il repo ha due
//    dipendenze in tutto, e qui serve un sottoinsieme minuscolo del protocollo.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:tls';

const HOST = process.env.GHL_OTP_IMAP_HOST || 'imap.gmail.com';
const PORT = Number(process.env.GHL_OTP_IMAP_PORT || 993);
const MESI = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const log = (...a) => console.log('[otp]', ...a);

/** Data IMAP `dd-Mon-yyyy`, che e' l'unica granularita' che SEARCH SINCE accetta. */
export function dataImap(date) {
  return `${String(date.getUTCDate()).padStart(2, '0')}-${MESI[date.getUTCMonth()]}-${date.getUTCFullYear()}`;
}

/** Le stringhe IMAP vanno fra virgolette, con `\` e `"` protetti. */
const quota = (s) => `"${String(s).replace(/([\\"])/g, '\\$1')}"`;

/**
 * Un client IMAP che sa fare una cosa sola: mandare comandi con un tag e aspettare la
 * riga che porta lo stesso tag. Non gestisce IDLE, literal continuation o multi-append,
 * perche' qui non servono.
 */
class Imap {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.attese = [];
    this.n = 0;
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      this.buffer += chunk;
      for (const attesa of [...this.attese]) attesa.prova();
    });
  }

  /** Aspetta che nel buffer compaia una riga che inizia col tag, e restituisce tutto. */
  attendi(tag, timeoutMs) {
    return new Promise((risolvi, rifiuta) => {
      const attesa = {
        prova: () => {
          const riga = new RegExp(`^${tag} (OK|NO|BAD)(.*)$`, 'mi').exec(this.buffer);
          if (!riga) return;
          clearTimeout(timer);
          this.attese = this.attese.filter((x) => x !== attesa);
          const risposta = this.buffer.slice(0, riga.index + riga[0].length);
          this.buffer = this.buffer.slice(riga.index + riga[0].length);
          if (riga[1].toUpperCase() === 'OK') risolvi(risposta);
          // Il testo della risposta puo' contenere la password se il comando era LOGIN:
          // si riporta solo lo stato e la coda, mai il comando inviato.
          else rifiuta(new Error(`IMAP ${riga[1]}:${riga[2].slice(0, 200)}`));
        },
      };
      const timer = setTimeout(() => {
        this.attese = this.attese.filter((x) => x !== attesa);
        rifiuta(new Error(`IMAP: nessuna risposta a ${tag} entro ${timeoutMs} ms`));
      }, timeoutMs);
      this.attese.push(attesa);
      attesa.prova();
    });
  }

  async comando(testo, { timeoutMs = 30_000 } = {}) {
    const tag = `a${++this.n}`;
    this.socket.write(`${tag} ${testo}\r\n`);
    return this.attendi(tag, timeoutMs);
  }

  chiudi() {
    try { this.socket.end(); } catch { /* la socket puo' essere gia' chiusa */ }
  }
}

function apri({ timeoutMs }) {
  return new Promise((risolvi, rifiuta) => {
    const socket = connect({ host: HOST, port: PORT, servername: HOST }, () => {
      const client = new Imap(socket);
      // Il server manda un saluto `* OK ...` non taggato: lo si consuma prima di parlare.
      const attesa = setInterval(() => {
        if (/^\* OK/m.test(client.buffer)) {
          clearInterval(attesa);
          client.buffer = '';
          risolvi(client);
        }
      }, 50);
      setTimeout(() => { clearInterval(attesa); }, timeoutMs);
    });
    socket.setTimeout(timeoutMs);
    socket.on('error', rifiuta);
    socket.on('timeout', () => rifiuta(new Error(`IMAP: timeout di connessione a ${HOST}:${PORT}`)));
  });
}

/**
 * Un corpo MIME arriva codificato. Si gestiscono i due casi che Google usa davvero,
 * base64 e quoted-printable; qualunque altro si restituisce grezzo, perche' il codice
 * a sei cifre resta leggibile anche cosi'.
 */
export function decodificaCorpo(grezzo) {
  const codifica = /content-transfer-encoding:\s*([^\r\n;]+)/i.exec(grezzo)?.[1]?.trim().toLowerCase();
  const separatore = grezzo.search(/\r?\n\r?\n/);
  const testa = separatore === -1 ? '' : grezzo.slice(0, separatore);
  const corpo = separatore === -1 ? grezzo : grezzo.slice(separatore).replace(/^\r?\n\r?\n/, '');
  if (codifica === 'base64') {
    try { return `${testa}\n${Buffer.from(corpo.replace(/\s+/g, ''), 'base64').toString('utf8')}`; }
    catch { return grezzo; }
  }
  if (codifica === 'quoted-printable') {
    return `${testa}\n${corpo
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))}`;
  }
  return grezzo;
}

/**
 * Estrae il codice dal testo dell'email.
 *
 * Un'email di GHL contiene anche altri numeri (anni, id, importi), quindi non basta
 * "sei cifre". Si preferisce una sequenza di 4-8 cifre VICINA a una parola che parla di
 * codice; solo se non ce n'e' nessuna si ripiega su un gruppo isolato di sei cifre.
 * Restituisce `null` invece di indovinare: un codice sbagliato fa fallire il login in
 * un modo molto piu' difficile da leggere di un codice assente.
 */
export function estraiCodice(testo) {
  const pulito = String(testo)
    /*
     * Gli URL vanno via PRIMA di ogni altra cosa.
     *
     * L'email di GHL infila un link di tracciamento fra la parola "code" e il numero, e
     * quel link e' un base64 lungo centinaia di caratteri pieno di cifre:
     *   "...login code for logging into app.gohighlevel.com [https://.../c/eJxskc1u2zAQBp9G...] is 101995."
     * Con l'URL dentro, nessuna regola arrivava al numero giusto e il fallback trovava
     * decine di gruppi di sei cifre dentro il base64. Verificato su un'email vera il
     * 14/09/2026: prima di questa riga la funzione restituiva null.
     */
    .replace(/<https?:\/\/[^\s>]+>|\[https?:\/\/[^\]\s]+\]|https?:\/\/\S+/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;?/gi, ' ');
  const vicino = /(?:code|codice|otp|verification|verifica|sicurezza|security)[^0-9]{0,60}(\d{4,8})/i.exec(pulito)
    || /(\d{4,8})[^0-9]{0,40}(?:is your|e' il tuo|is the)/i.exec(pulito);
  if (vicino) return vicino[1];
  const isolato = pulito.match(/(?<![\d.,/-])\d{6}(?![\d.,/-])/g);
  return isolato?.length === 1 ? isolato[0] : null;
}

/** Gli UID che SEARCH ha restituito, dalla riga non taggata `* SEARCH 1 2 3`. */
export function uidDaRicerca(risposta) {
  const riga = /^\* SEARCH([^\r\n]*)$/mi.exec(risposta);
  if (!riga) return [];
  return riga[1].trim().split(/\s+/).filter((x) => /^\d+$/.test(x)).map(Number);
}

/* ------------------------------------------------------- sorgente: Codex */

const CODEX = process.env.GHL_OTP_CODEX_BIN || 'codex';

/** Codex e' invocabile da qui? Una sola domanda, senza rete. */
export function codexDisponibile() {
  const r = spawnSync(CODEX, ['--version'], { encoding: 'utf8', timeout: 15_000 });
  return r.status === 0;
}

/**
 * La forma che Codex deve restituire. Vincolata: senza schema la risposta e' prosa, e
 * la prosa va interpretata — cioe' esattamente il passaggio che qui non vogliamo.
 *
 * `testo` e' il corpo grezzo. Si chiede di NON estrarre il codice: l'estrazione la fa
 * `estraiCodice`, che e' sotto test e non improvvisa.
 */
const SCHEMA_CODEX = {
  type: 'object',
  additionalProperties: false,
  required: ['messaggi'],
  properties: {
    messaggi: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['mittente', 'oggetto', 'dataIso', 'testo'],
        properties: {
          mittente: { type: 'string' },
          oggetto: { type: 'string' },
          dataIso: { type: 'string', description: 'data di ricezione in ISO 8601 UTC' },
          testo: { type: 'string', description: 'corpo del messaggio, testuale, non riassunto' },
        },
      },
    },
  },
};

/**
 * Chiede a Codex i messaggi recenti della casella dell'agent.
 *
 * Non restituisce un codice: restituisce email. La differenza e' il punto di tutto il
 * modulo — cio' che decide quale numero e' l'OTP resta codice, non un modello.
 */
export function messaggiViaCodex({ dopo, timeoutMs = 180_000, oggetto = 'Login security code' } = {}) {
  const cartella = mkdtempSync(join(tmpdir(), 'ghl-otp-'));
  const schemaFile = join(cartella, 'schema.json');
  const uscitaFile = join(cartella, 'ultima.json');
  try {
    writeFileSync(schemaFile, JSON.stringify(SCHEMA_CODEX));
    const prompt = [
      `Usa lo strumento Gmail sulla casella collegata. Cerca i messaggi con oggetto "${oggetto}"`,
      `ricevuti dopo ${dopo.toISOString()}. Per ognuno riporta mittente, oggetto, data di ricezione`,
      'in ISO 8601 UTC e il corpo testuale COMPLETO, copiato senza modifiche.',
      'Non estrarre, non evidenziare e non commentare nessun codice: serve il testo grezzo.',
      'Se non ci sono messaggi restituisci una lista vuota.',
    ].join(' ');
    const r = spawnSync(CODEX, [
      'exec', '--skip-git-repo-check',
      '--output-schema', schemaFile,
      '--output-last-message', uscitaFile,
      prompt,
    ], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 });
    if (r.status !== 0) {
      throw new Error(`trasporto OTP Codex fallito: exit ${r.status ?? 'nessuno'}, signal ${r.signal ?? 'nessuno'}, error ${r.error?.code ?? 'nessuno'}`);
    }
    if (!existsSync(uscitaFile)) throw new Error('trasporto OTP Codex senza output strutturato, anche con exit 0');
    const grezzo = readFileSync(uscitaFile, 'utf8');
    let parsed;
    try { parsed = JSON.parse(grezzo); }
    catch { throw new Error('trasporto OTP Codex con output strutturato non valido'); }
    const messaggi = parsed?.messaggi;
    if (!Array.isArray(messaggi)) throw new Error('risposta di Codex senza lista "messaggi"');
    return messaggi;
  } finally {
    rmSync(cartella, { recursive: true, force: true });
  }
}

/* --------------------------------------------------------------- attesa */

/**
 * Aspetta il codice di verifica arrivato DOPO `dopo`, passando da Codex.
 *
 * Il filtro temporale vive QUI e non nella richiesta: se anche Codex restituisse un
 * messaggio piu' vecchio, verrebbe scartato lo stesso.
 */
export function messaggiRecenti(messaggi, { dopo, oggetto, adesso = new Date() }) {
  return messaggi.filter((m) => m && typeof m.testo === 'string'
      && typeof m.oggetto === 'string')
    .map((m) => ({ ...m, quando: new Date(m.dataIso) }))
    .filter((m) => !Number.isNaN(m.quando.getTime())
      && m.quando.getTime() >= dopo.getTime() && m.quando.getTime() <= adesso.getTime()
      && m.oggetto.trim().toLowerCase() === oggetto.trim().toLowerCase())
    .sort((a, b) => b.quando - a.quando);
}

async function attendiCodiceViaCodex({ dopo, timeoutMs, intervalloMs, oggetto }) {
  const scadenza = Date.now() + timeoutMs;
  log(`leggo la casella dell'agent con Codex; cerco un codice piu' recente di ${dopo.toISOString()}`);
  while (Date.now() < scadenza) {
    const messaggi = messaggiViaCodex({ dopo, timeoutMs: Math.max(1, scadenza - Date.now()), oggetto });
    const recenti = messaggiRecenti(messaggi, { dopo, oggetto });
    for (const m of recenti) {
      const codice = estraiCodice(m.testo);
      if (codice) {
        log('codice trovato in un messaggio recente con oggetto corrispondente');
        return codice;
      }
    }
    if (recenti.length) {
      log(`${recenti.length} messaggio/i recenti, nessuno con un codice riconoscibile; riprovo`);
    }
    await new Promise((r) => setTimeout(r, Math.min(intervalloMs, Math.max(0, scadenza - Date.now()))));
  }
  throw new Error(
    `nessun codice di verifica dalla casella dell'agent entro ${Math.round(timeoutMs / 1000)}s (via Codex).`
  );
}

/**
 * Aspetta il codice di verifica arrivato DOPO `dopo`.
 *
 * Il vincolo temporale non e' un dettaglio: la casella contiene i codici dei login
 * precedenti, tutti nella stessa forma. Senza `dopo` si rileggerebbe un codice vecchio,
 * gia' consumato, e il login fallirebbe dando la colpa alla password.
 */
export async function attendiCodice({
  email,
  appPassword,
  dopo = new Date(Date.now() - 5 * 60_000),
  timeoutMs = 180_000,
  intervalloMs = 5_000,
  mittente = process.env.GHL_OTP_FROM || '',
  oggetto = process.env.GHL_OTP_SUBJECT || 'Login security code',
  sorgente = process.env.GHL_OTP_SORGENTE || 'auto',
} = {}) {
  // L'App Password, se c'e', vince: e' la strada che non dipende da Codex. Altrimenti
  // si usa Codex, che sulla VM e' gia' autenticato sulla casella giusta.
  if (!['auto', 'imap', 'codex'].includes(sorgente)) throw new Error('sorgente OTP sconosciuta');
  const via = sorgente !== 'auto' ? sorgente : (appPassword ? 'imap' : 'codex');
  if (via === 'codex') {
    if (!codexDisponibile()) {
      throw new Error(
        'codice di verifica non leggibile: nessuna App Password e Codex non e\' invocabile.\n' +
        'Sulla VM il plugin Gmail di Codex e\' gia\' autenticato sulla casella dell\'agent:\n' +
        'controlla che `codex --version` risponda con lo stesso utente che lancia la pipeline.\n' +
        'In alternativa metti GHL_OTP_APP_PASSWORD in ~/.config/ghl-agent/identity.env.'
      );
    }
    return attendiCodiceViaCodex({ dopo, timeoutMs, intervalloMs, oggetto });
  }
  if (!email || !appPassword) {
    throw new Error(
      'sorgente IMAP richiesta ma mancano GHL_OTP_EMAIL/GHL_OTP_APP_PASSWORD.\n' +
      'Sono la casella dell\'agent e la sua App Password Google (16 caratteri, richiede la\n' +
      'verifica in due passaggi). Vanno in ~/.config/ghl-agent/identity.env, non nel repo.'
    );
  }
  const scadenza = Date.now() + timeoutMs;
  const client = await apri({ timeoutMs: 30_000 });
  try {
    await client.comando(`LOGIN ${quota(email)} ${quota(appPassword)}`);
    log(`casella ${email} aperta; attendo un codice piu' recente di ${dopo.toISOString()}`);
    while (Date.now() < scadenza) {
      // SELECT va rifatto a ogni giro: e' cio' che fa vedere i messaggi arrivati dopo.
      await client.comando('SELECT INBOX');
      const criteri = ['SINCE', dataImap(dopo)];
      if (mittente) criteri.push('FROM', quota(mittente));
      const uid = uidDaRicerca(await client.comando(`UID SEARCH ${criteri.join(' ')}`));
      // Dal piu' recente: il codice giusto e' quasi sempre il primo che si guarda.
      for (const id of uid.slice(-10).reverse()) {
        const grezzo = await client.comando(`UID FETCH ${id} (INTERNALDATE BODY.PEEK[])`);
        const quando = /INTERNALDATE "([^"]+)"/.exec(grezzo)?.[1];
        const arrivo = quando ? new Date(quando) : null;
        if (!arrivo || Number.isNaN(arrivo.getTime()) || arrivo.getTime() < dopo.getTime()) continue;
        const subject = /^Subject:\s*([^\r\n]+)/mi.exec(grezzo)?.[1] || '';
        if (oggetto && subject.trim().toLowerCase() !== oggetto.trim().toLowerCase()) continue;
        const codice = estraiCodice(decodificaCorpo(grezzo));
        if (codice) {
          log(`codice trovato nel messaggio uid ${id} (${arrivo?.toISOString() ?? 'data ignota'})`);
          return codice;
        }
      }
      await new Promise((r) => setTimeout(r, Math.min(intervalloMs, Math.max(0, scadenza - Date.now()))));
    }
    throw new Error(
      `nessun codice di verifica in ${email} entro ${Math.round(timeoutMs / 1000)}s.\n` +
      'La casella e\' raggiungibile: o GHL non ha mandato niente, o il messaggio non ha\n' +
      'un codice riconoscibile. Guarda l\'ultima email prima di cambiare il timeout.'
    );
  } finally {
    client.chiudi();
  }
}
