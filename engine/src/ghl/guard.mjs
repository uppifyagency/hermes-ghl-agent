// Guardia sulle scritture. Vive nel punto di strozzatura: ogni chiamata non-GET
// passa da qui, quindi non c'e' percorso di codice che la aggiri.
//
// Il rischio da cui protegge non e' un agent malevolo: e' un location id sbagliato.
// Il file operativo del cliente porta in testa PIT e location id, quindi un documento
// decide DOVE scriviamo. Un copia-incolla sbagliato, e 26 workflow finiscono
// nell'account di un altro cliente. Con un token di agenzia il raggio e' l'intera
// piattaforma.
//
// Tre controlli indipendenti, tutti da superare:
//   1. la location e' in `locations.allow.json`, che modifica una persona;
//   2. `allowWrite` e' true per quella location;
//   3. il nome del cliente sull'account combacia con quello dichiarato nella lista.
//
// Il terzo e' quello che salva quando lista e documento sono d'accordo ma sbagliati
// entrambi: l'account si presenta col suo nome, e se non e' quello atteso si ferma.
import { readFileSync, existsSync, appendFileSync, mkdirSync, chmodSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { difettoIdentitaWorkflow, difettoLegameTrigger } from './workflow-identity.mjs';

const norm = (s) => String(s ?? '').trim().toLowerCase();
/**
 * Normalizzazione per il confronto di identita'. Toglie solo cio' che e'
 * insignificante — accenti, punteggiatura, spazi doppi — cosi' "Acme Sailing S.r.l."
 * e "Acme Sailing srl" combaciano. NON e' una somiglianza: due nomi diversi
 * restano diversi. Il confronto poi e' di uguaglianza, perche' `includes` faceva
 * passare "mario" contro "Mario Rossi SRL", cioe' un cliente qualsiasi il cui nome
 * contenga la stringa dichiarata.
 */
const normName = (s) =>
  String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    // I separatori si rimuovono, non si sostituiscono con spazi: altrimenti
    // "S.r.l." diventa "s r l" e non combacia con "srl".
    .replace(/[^a-z0-9]+/g, '');
const MUTATING_HOSTS = new Set([
  'backend.leadconnectorhq.com',
  'services.leadconnectorhq.com',
]);
const LOCATION_QUERY_KEYS = new Set(['locationid', 'location_id']);
const COMPANY_QUERY_KEYS = new Set(['companyid', 'company_id']);
// `location-wallet`: wallet della location (knowledge/api/wallet-ricarica.md). `company-wallet` e'
// il wallet dell'agency e resta fuori: senza target location la scrittura viene bloccata.
const LOCATION_PATH_MARKERS = new Set(['workflow', 'locations', 'location', 'locationid', 'social-media-posting', 'location-wallet']);


function allowFile(root) {
  return join(root, 'locations.allow.json');
}

export function loadAllowlist(root) {
  const f = allowFile(root);
  if (!existsSync(f)) {
    throw new Error(
      `missing ${f}.\n` +
      `No write is allowed without a list of approved locations.\n` +
      `Copy locations.allow.example.json to locations.allow.json and ratify each location by hand\n` +
      `(allowWrite, and nothing else unless a person decided it). See README.md, "Safety guarantees".`
    );
  }
  return JSON.parse(readFileSync(f, 'utf8'));
}

export function audit(root, entry) {
  const f = join(root, 'artifacts/audit.log');
  const dir = dirname(f);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  // Crea e appende in una sola apertura O_APPEND: un controllo di esistenza seguito da una
  // scrittura vuota troncava le righe di un altro processo che l'aveva appena creato.
  appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n', { mode: 0o600 });
  chmodSync(f, 0o600);
}

/**
 * Estrae solo gli identificatori che la forma dell'endpoint documenta come location.
 * Non si possono ispezionare tutti gli ID lunghi nell'URL: workflow, trigger e utenti
 * hanno la stessa forma alfanumerica, ma non sono location.
 */
function explicitLocationTargets(url, body) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`SCRITTURA BLOCCATA: URL non valido: ${url}`);
  }

  const targets = [];
  const add = (value, source) => {
    if (value !== undefined && value !== null && String(value) !== '') {
      targets.push({ value: String(value), source });
    }
  };

  const segments = parsed.pathname
    .split('/')
    .filter(Boolean)
    .map((part) => {
      try { return decodeURIComponent(part); } catch { return part; }
    });
  for (let i = 0; i < segments.length - 1; i++) {
    const marker = segments[i].toLowerCase();
    const versionedWorkflow = marker === 'workflow' && segments[i + 1].toLowerCase() === 'location'
      && /^v\d+$/i.test(segments[i + 3] ?? '');
    if (LOCATION_PATH_MARKERS.has(marker) && !versionedWorkflow) {
      add(segments[i + 1], `path segment ${segments[i]}`);
    }
    // /workflows-marketplace/location/{locationId}/...
    if (
      segments[i].toLowerCase() === 'location'
      && (
        segments[i - 1]?.toLowerCase() === 'workflows-marketplace'
        || (segments[i - 1]?.toLowerCase() === 'configuration' && segments[i - 2]?.toLowerCase() === 'calendars')
      )
    ) {
      add(segments[i + 1], `path segment ${segments[i]}`);
    }
  }

  for (const [key, value] of parsed.searchParams.entries()) {
    const normalized = key.toLowerCase();
    if (LOCATION_QUERY_KEYS.has(normalized)) add(value, `query ${key}`);
  }
  const altType = parsed.searchParams.get('altType') || parsed.searchParams.get('alt_type');
  if (String(altType).toLowerCase() === 'location') {
    for (const key of ['altId', 'alt_id']) {
      for (const value of parsed.searchParams.getAll(key)) add(value, `query ${key}`);
    }
  }

  const visitBody = (value, path = '$', altTypeContext = null) => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visitBody(item, `${path}[${index}]`, altTypeContext));
      return;
    }
    const localAltType = value.altType ?? value.alt_type ?? altTypeContext;
    for (const [key, child] of Object.entries(value)) {
      const normalized = key.toLowerCase();
      if (LOCATION_QUERY_KEYS.has(normalized)) add(child, `body ${path}.${key}`);
      if (normalized === 'locationids' && Array.isArray(child)) {
        child.forEach((locationId, index) => add(locationId, `body ${path}.${key}[${index}]`));
      }
      if (normalized === 'altid' || normalized === 'alt_id') {
        if (String(localAltType).toLowerCase() === 'location') add(child, `body ${path}.${key}`);
      }
      visitBody(child, `${path}.${key}`, localAltType);
    }
  };
  visitBody(body);
  return targets;
}

function explicitCompanyTargets(url, body) {
  const parsed = new URL(url);
  const targets = [];
  const add = (value, source) => {
    if (value !== undefined && value !== null && String(value) !== '') {
      targets.push({ value: String(value), source });
    }
  };
  for (const [key, value] of parsed.searchParams.entries()) {
    if (COMPANY_QUERY_KEYS.has(key.toLowerCase())) add(value, `query ${key}`);
  }
  const visitBody = (value, path = '$') => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => visitBody(item, `${path}[${index}]`));
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (COMPANY_QUERY_KEYS.has(key.toLowerCase())) add(child, `body ${path}.${key}`);
      visitBody(child, `${path}.${key}`);
    }
  };
  visitBody(body);
  return targets;
}

function assertDraftOnly(url, body) {
  if (!body || typeof body !== 'object') return;
  for (const [key, value] of Object.entries(body)) {
    if (['status', 'workflowstatus', 'triggerstatus'].includes(key.toLowerCase())
      && String(value ?? '').toLowerCase() === 'published') {
      throw new Error(`SCRITTURA BLOCCATA: una mutazione non può impostare status=published: ${url}`);
    }
    if (key.toLowerCase() === 'active' && [true, 1, 'true'].includes(value)) {
      throw new Error(`SCRITTURA BLOCCATA: una mutazione non può attivare un trigger: ${url}`);
    }
    assertDraftOnly(url, value);
  }
}

function assertHostAllowed(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`SCRITTURA BLOCCATA: URL non valido: ${url}`); }
  if (parsed.protocol !== 'https:' || parsed.port && parsed.port !== '443' || parsed.username || parsed.password
    || !MUTATING_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `SCRITTURA BLOCCATA: host non autorizzato per una mutazione: ${parsed.protocol}//${parsed.host}`
    );
  }
}

/**
 * Blocca la scrittura se la location non e' approvata o se una destinazione esplicita
 * differisce da quella scelta dal cliente. `body` e' controllato per impedire che un
 * endpoint senza location nel path venga indirizzato altrove tramite payload.
 * @param {string} root radice del progetto
 * @param {string} method metodo HTTP
 * @param {string} url URL completo della chiamata
 * @param {string} expectedLocation la location su cui la run crede di lavorare
 * @param {object} body payload della chiamata, se presente
 * @param {string} expectedCompanyId company attesa, se dichiarata
 */
export function assertWriteAllowed(root, method, url, expectedLocation, body = undefined, expectedCompanyId = undefined) {
  const verb = String(method || '').toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(verb)) {
    assertHostAllowed(url);
    return;
  }
  if (!expectedLocation) throw new Error('SCRITTURA BLOCCATA: expectedLocation mancante.');

  assertHostAllowed(url);
  assertDraftOnly(url, body);
  const allow = loadAllowlist(root);
  const rule = allow[expectedLocation];
  if (!rule) {
    throw new Error(
      `SCRITTURA BLOCCATA su location ${expectedLocation}: non e' in locations.allow.json.\n` +
      `${verb} ${url}\n` +
      `Se e' voluto, aggiungila alla lista a mano. Non aggiungerla via codice.`
    );
  }
  if (rule.allowWrite !== true) {
    throw new Error(
      `SCRITTURA BLOCCATA su location ${expectedLocation} ("${rule.client}"): allowWrite non e' true.\n` +
      `${verb} ${url}`
    );
  }

  const targets = explicitLocationTargets(url, body);
  if (!targets.length) {
    throw new Error(
      `SCRITTURA BLOCCATA: mutation senza target location esplicito: ${verb} ${url}`
    );
  }
  const mismatches = targets.filter(({ value }) => value !== expectedLocation);
  if (mismatches.length) {
    const details = mismatches.map(({ value, source }) => `${source}=${value}`).join(', ');
    throw new Error(
      `SCRITTURA BLOCCATA: target location incoerente. Attesa ${expectedLocation}; ${details}.\n` +
      `${verb} ${url}`
    );
  }

  if (expectedCompanyId) {
    if (rule.companyId && rule.companyId !== expectedCompanyId) {
      throw new Error(
        `SCRITTURA BLOCCATA: company allowlist incoerente. Attesa ${rule.companyId}; ` +
        `configurata ${expectedCompanyId}.\n${verb} ${url}`
      );
    }
    const companies = explicitCompanyTargets(url, body);
    const mismatchedCompanies = companies.filter(({ value }) => value !== expectedCompanyId);
    if (mismatchedCompanies.length) {
      const details = mismatchedCompanies.map(({ value, source }) => `${source}=${value}`).join(', ');
      throw new Error(
        `SCRITTURA BLOCCATA: target company incoerente. Attesa ${expectedCompanyId}; ${details}.\n` +
        `${verb} ${url}`
      );
    }
  }
}

/*
 * Ogni non-GET sotto /workflow/ tocca un workflow o un suo trigger. La regola e' per
 * prefisso, cosi' un endpoint nuovo e' coperto senza aggiornare una lista;
 * validate-workflows compreso, perche' non e' provato che non scriva. `salva` e' solo il
 * salvataggio del documento (PUT, auto-save, commit-auto-save); pubblicazione, trigger e
 * ogni endpoint nuovo restano `scrivi`. Il workflow
 * bersaglio si legge dal path (`/workflow/{L}/{id}/...`, `/change-status/{id}`); un
 * path di trigger non lo porta, e lo lega la porta.
 */
export function classificaScrittura(method, url) {
  const verb = String(method || '').toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(verb)) return null;
  const parti = new URL(url, 'https://backend.leadconnectorhq.com').pathname.split('/').filter(Boolean);
  if (parti[0] !== 'workflow') return null;
  // Impostazione della location, non un workflow: knowledge/api/autosave-workflow.md.
  if (verb === 'PUT' && parti.length === 4 && parti[2] === 'auto-save' && parti[3] === 'settings') return null;
  if (verb === 'POST' && parti.length === 2) return { tipo: 'crea', operazione: 'crea', workflowId: null, triggerId: null };
  if (parti[2] === 'trigger') return { tipo: 'trigger', operazione: 'scrivi', workflowId: null, triggerId: parti[3] ?? null };
  if (parti[2] === 'change-status') return { tipo: 'workflow', operazione: 'scrivi', workflowId: parti[3] ?? null, triggerId: null };
  const salva = (verb === 'PUT' && parti.length === 3)
    || (parti.length === 4 && ((verb === 'PUT' && parti[3] === 'auto-save') || (verb === 'POST' && parti[3] === 'commit-auto-save')));
  const operazione = verb === 'DELETE' && parti.length === 3 ? 'cancella' : parti[3] === 'validate-workflows' ? 'valida' : salva ? 'salva' : 'scrivi';
  return { tipo: 'workflow', operazione, workflowId: parti[2] ?? null, triggerId: null };
}

const PERMESSO = Symbol('permesso');
const PERMESSI_SPESI = new WeakSet();
const percorso = (url) => {
  const u = new URL(url, 'https://backend.leadconnectorhq.com');
  return u.pathname + u.search;
};

/**
 * Un permesso autorizza una sola scrittura di workflow: quel metodo, quel path, e la
 * sessione con cui muta() ha confermato identita' e membership. Lo conia muta().
 */
export function coniaPermesso(method, url, sessione) {
  if (typeof sessione?.['token-id'] !== 'string' || !sessione['token-id']) throw new Error('permesso senza sessione: scrittura bloccata');
  return Object.freeze({ [PERMESSO]: Object.freeze({ metodo: String(method).toUpperCase(), path: percorso(url), sessione: Object.freeze({ ...sessione }) }) });
}

/** Spende il permesso e restituisce la sessione con cui la scrittura deve partire. */
export function spendiPermesso(permesso, method, url) {
  const verb = String(method).toUpperCase();
  const p = permesso?.[PERMESSO];
  if (!p) throw new Error(`SCRITTURA BLOCCATA: ${verb} ${percorso(url)} tocca un workflow e non passa da muta()`);
  if (PERMESSI_SPESI.has(permesso)) throw new Error(`SCRITTURA BLOCCATA: permesso gia' usato per ${p.metodo} ${p.path}`);
  if (p.metodo !== verb || p.path !== percorso(url)) {
    throw new Error(`SCRITTURA BLOCCATA: permesso coniato per ${p.metodo} ${p.path}, non per ${verb} ${percorso(url)}`);
  }
  PERMESSI_SPESI.add(permesso);
  return p.sessione;
}

/*
 * Il reset di una location cancella anche workflow pubblicati che nessuna run ha scritto:
 * e' l'unico permesso che passa sopra la regola del draft. Vive in locations.allow.json,
 * ratificato a mano da una persona per quella location e tolto a reset finito, mai in un
 * flag: process.argv e' la superficie che un agent controlla da solo.
 */
export function resetAmmesso(root, locationId) {
  try {
    return loadAllowlist(root)[locationId]?.resetAllowed === true;
  } catch {
    return false;
  }
}

/** Una bozza senza stato leggibile vale come draft solo su una virgin-test ratificata e con la variabile accesa. */
export function bozzaIgnotaAmmessa(root, locationId) {
  try {
    return process.env.GHL_TEST_ALLOW_UNKNOWN_DRAFT === '1' && loadAllowlist(root)[locationId]?.environment === 'virgin-test';
  } catch {
    return false;
  }
}

export function statusFromTriggerEvidence(triggers, workflow, bozzaIgnota = false) {
  if (!Array.isArray(triggers) || !triggers.length) {
    return bozzaIgnota && workflow?.type === 'workflow' ? 'draft' : undefined;
  }
  if (triggers.some(trigger => trigger?.deleted === true
    || (trigger?.status != null && trigger.status !== 'draft' && trigger.status !== 'published')
    || (trigger?.status === 'published' && trigger.active !== true)
    || (trigger?.status === 'draft' && trigger.active !== false))) return undefined;
  const active = triggers.map((trigger) => trigger?.active);
  if (active.every((value) => value === false)) return 'draft';
  if (active.every((value) => value === true)) return 'published';
  return undefined;
}

const templatesDelDoc = (doc) => doc?.workflowData?.templates || doc?.templates || [];
const statoDocDraft = (doc) => doc?.status === undefined || doc?.status === null || doc?.status === 'draft';

/** Cio' che impedisce a documento e trigger letti di valere come draft: location, tipo, stato, un trigger attivo. */
export function difettoDelGuscio(workflowId, doc, trigger, locationId) {
  const identity = difettoIdentitaWorkflow(workflowId, doc, locationId);
  if (identity) return identity;
  if (doc?.deleted === true || doc?.type !== 'workflow') return `workflow ${workflowId} non è un draft workflow valido`;
  if (!statoDocDraft(doc)) return `workflow ${workflowId} non è in draft: ha status=${doc.status} sul documento, scrittura bloccata`;
  if (trigger !== undefined && !Array.isArray(trigger)) return `workflow ${workflowId} ha trigger con stato non provato: scrittura bloccata`;
  const binding = trigger === undefined ? null : difettoLegameTrigger(workflowId, trigger, locationId);
  if (binding) return binding;
  if ((trigger || []).some(t => t?.deleted === true || (t?.status != null && t.status !== 'draft'))) return `workflow ${workflowId} ha trigger non draft o cancellato: scrittura bloccata`;
  if ((trigger || []).some((t) => t?.active === true)) return `workflow ${workflowId} ha un trigger attivo: scrittura bloccata`;
  if ((trigger || []).some(t => t?.active !== false)) return `workflow ${workflowId} ha trigger con stato non provato: scrittura bloccata`;
  return null;
}

const vuoto = (doc, trigger) => templatesDelDoc(doc).length === 0 && (trigger || []).length === 0;

/*
 * Lo stato draft di un workflow come tabella: (prova, operazione, riga della lista) ->
 * decisione. `ammesso` richiede documento e trigger freschi; `bloccato` non guarda altro.
 * Le altre celle vogliono documento e trigger letti: `integro` (documento draft, nessun trigger attivo), `vuoto` (integro
 * e senza passi ne' trigger), `dai-trigger` (integro, e draft solo se i trigger letti lo
 * dicono).
 *
 * `null` in lista vuol dire mai pubblicato. Una riga assente puo' essere un workflow in
 * una cartella (la lista legge `parentId=root`): senza la prova del creato non si tocca.
 * `senza-stato` e' una riga che non dice lo stato: non vale mai piu' di `null` nella
 * stessa riga della tabella. Le prove diverse da `nessuna` nascono da `creato` (il POST
 * del tentativo) o da una richiesta del chiamante, e ognuna vale solo per la sua
 * operazione:
 * - `riserva`: nominare una riserva del ledger, che ne ha gia' provato la proprieta', solo
 *   se e' un guscio vuoto;
 * - `builder`: validare un workflow del builder (lane Ask AI, golden), che nasce mai
 *   pubblicato, e salvarne il documento per la rinomina o la riparazione della lane; mai
 *   pubblicarlo, scriverne i trigger o cancellarlo;
 * - `guscio-da-cancellare`: cancellare un guscio vuoto;
 * - `reset-autorizzato`: cancellare qualunque workflow della location, pubblicato o in una
 *   cartella, se il documento letto e' un workflow di questa location. Lo concede solo
 *   `resetAllowed` (vedi `resetAmmesso`).
 */
const REGOLA_DRAFT = {
  nessuna: {
    salva: { draft: 'ammesso', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    scrivi: { draft: 'ammesso', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    valida: { draft: 'ammesso', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    cancella: { draft: 'ammesso', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
  },
  creato: {
    salva: { draft: 'ammesso', null: 'integro', assente: 'integro', 'senza-stato': 'integro', altro: 'bloccato' },
    scrivi: { draft: 'ammesso', null: 'integro', assente: 'integro', 'senza-stato': 'integro', altro: 'bloccato' },
    valida: { draft: 'ammesso', null: 'integro', assente: 'integro', 'senza-stato': 'integro', altro: 'bloccato' },
    cancella: { draft: 'ammesso', null: 'integro', assente: 'integro', 'senza-stato': 'integro', altro: 'bloccato' },
  },
  riserva: {
    salva: { draft: 'ammesso', null: 'vuoto', assente: 'bloccato', 'senza-stato': 'vuoto', altro: 'bloccato' },
    scrivi: { draft: 'ammesso', null: 'vuoto', assente: 'bloccato', 'senza-stato': 'vuoto', altro: 'bloccato' },
    valida: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    cancella: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
  },
  builder: {
    salva: { draft: 'ammesso', null: 'integro', assente: 'bloccato', 'senza-stato': 'dai-trigger', altro: 'bloccato' },
    scrivi: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    valida: { draft: 'ammesso', null: 'integro', assente: 'bloccato', 'senza-stato': 'dai-trigger', altro: 'bloccato' },
    cancella: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
  },
  'guscio-da-cancellare': {
    salva: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    scrivi: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    valida: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    cancella: { draft: 'vuoto', null: 'vuoto', assente: 'bloccato', 'senza-stato': 'vuoto', altro: 'bloccato' },
  },
  'reset-autorizzato': {
    salva: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    scrivi: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    valida: { draft: 'bloccato', null: 'bloccato', assente: 'bloccato', 'senza-stato': 'bloccato', altro: 'bloccato' },
    cancella: { draft: 'reset', null: 'reset', assente: 'reset', 'senza-stato': 'reset', altro: 'reset' },
  },
};

// Le operazioni per cui ogni prova nata da una richiesta del chiamante vale.
const OPERAZIONI_DELLA_PROVA = {
  riserva: ['salva', 'scrivi'], builder: ['valida', 'salva'], 'guscio-da-cancellare': ['cancella'], 'reset-autorizzato': ['cancella'],
};
const NOME_OPERAZIONE = { cancella: 'una cancellazione', valida: 'un validate', salva: 'un salvataggio del documento', scrivi: 'una scrittura' };

const statoDellaRiga = (riga) => (!riga ? 'assente' : riga.status === 'draft' ? 'draft' : riga.status === null ? 'null'
  : riga.status === undefined ? 'senza-stato' : 'altro');

const descriviStato = (status) => (status === null ? 'null (mai pubblicato)' : status === undefined ? 'senza stato' : status);

function perche(workflowId, prova, operazione, riga, status) {
  if (riga === 'assente') return `workflow ${workflowId} non presente nella lista corrente: stato ambiguo, scrittura bloccata`;
  const sole = OPERAZIONI_DELLA_PROVA[prova];
  if (sole && !sole.includes(operazione)) return `workflow ${workflowId}: la prova ${prova} vale solo per ${sole.map((o) => NOME_OPERAZIONE[o]).join(' o ')}, scrittura bloccata`;
  return `workflow ${workflowId} non è in draft (status=${descriviStato(status)}): scrittura bloccata`;
}

/** La cella della tabella per questa scrittura, applicata a cio' che la porta ha letto. Pura. */
export function regolaDraft({ workflowId, prova, operazione, righe, doc, trigger, locationId, bozzaIgnota = false }) {
  const rigaLetta = righe.find((r) => r.id === workflowId);
  const riga = statoDellaRiga(rigaLetta);
  const cella = REGOLA_DRAFT[prova]?.[operazione]?.[riga];
  if (!REGOLA_DRAFT[prova]) throw new Error(`regola draft: prova ${prova} sconosciuta`);
  if (!cella) throw new Error(`regola draft: operazione ${operazione} sconosciuta`);
  const bloccato = (motivo) => ({ esito: 'bloccato', perche: motivo });
  if (cella !== 'reset') {
    if (doc !== undefined) {
      const difetto = difettoDelGuscio(workflowId, doc, trigger, locationId);
      if (difetto) return bloccato(difetto);
    } else if ((trigger || []).some(t => t?.active === true)) {
      return bloccato(`workflow ${workflowId} ha un trigger attivo: scrittura bloccata`);
    }
  }
  if (cella === 'ammesso') {
    if (doc === undefined || trigger === undefined) return { esito: 'serve-evidenza' };
    return { esito: 'draft' };
  }
  if (cella === 'bloccato') return bloccato(perche(workflowId, prova, operazione, riga, rigaLetta?.status));
  if (doc === undefined || trigger === undefined) return { esito: 'serve-evidenza' };
  if (cella === 'reset') {
    const identity = difettoIdentitaWorkflow(workflowId, doc, locationId) || difettoLegameTrigger(workflowId, trigger, locationId);
    if (identity) return bloccato(identity);
    if (doc?.deleted === true || doc?.type !== 'workflow') return bloccato(`workflow ${workflowId} non è un workflow valido: reset bloccato`);
    return { esito: 'draft' };
  }
  const difetto = difettoDelGuscio(workflowId, doc, trigger, locationId);
  if (difetto) return bloccato(difetto);
  if (cella === 'dai-trigger') {
    const status = statusFromTriggerEvidence(trigger, doc, bozzaIgnota);
    return status === 'draft' ? { esito: 'draft' } : bloccato(perche(workflowId, prova, operazione, riga, status));
  }
  if (cella === 'vuoto' && !vuoto(doc, trigger)) return bloccato(`workflow ${workflowId} non è vuoto: cleanup shell bloccato`);
  return { esito: 'draft' };
}

/*
 * `probeAllowed` e `laneAskAi` sono due permessi diversi e vanno tenuti separati.
 *
 * `probeAllowed` e' il lasciapassare di sei script di esplorazione (probe.mjs,
 * probe-ai.mjs, probe-albero.mjs, probe-azioni.mjs, probe-pipeline.mjs,
 * probe-council.mjs) che CREANO E CANCELLANO oggetti veri per studiarli: pipeline
 * clonate, workflow di prova, lost reason. Vive solo su una location di test.
 *
 * `laneAskAi` autorizza la lane di produzione a scrivere i workflow del cliente via UI.
 *
 * Fino al 21/09/2026 erano lo stesso campo, e il cancello del setup consigliava
 * «ratifica probeAllowed=true» per sbloccare la lane su un cliente: quel gesto avrebbe
 * autorizzato nello stesso momento sei script distruttivi sul CRM vivo di quel cliente.
 * Un permesso che ne concede un altro di nascosto non e' un permesso.
 */
export function assertProbeAllowed(root, locationId) {
  const allow = loadAllowlist(root);
  const rule = allow[locationId];
  if (!rule || rule.probeAllowed !== true) {
    throw new Error(
      `PROBE BLOCCATO su location ${locationId}: serve probeAllowed=true ratificato a mano. ` +
      'I probe possono creare e cancellare oggetti di test e non girano su clienti.'
    );
  }
}

/** Le prove UI che mutano hanno bisogno di entrambe le ratifiche. */
/*
 * `scopo` dice chi sta chiedendo, perche' i due mestieri hanno permessi diversi:
 * 'lane' e' la lane di produzione che scrive i workflow del cliente (laneAskAi),
 * 'probe' sono gli script di esplorazione che creano e cancellano oggetti (probeAllowed).
 * Il default e' 'probe', il piu' ristretto dei due: un chiamante che dimentica di
 * dichiararsi ottiene il permesso che vive solo sulle location di prova, non quello
 * che si ratifica su un cliente.
 */
export function assertBrowserMutationAllowed(root, locationId, { scopo = 'probe' } = {}) {
  const allow = loadAllowlist(root);
  const rule = allow[locationId];
  const campo = scopo === 'probe' ? 'probeAllowed' : 'laneAskAi';
  if (!rule || rule[campo] !== true || rule.allowWrite !== true) {
    throw new Error(
      `UI MUTANTE BLOCCATA su location ${locationId}: servono ${campo}=true e allowWrite=true ratificati a mano.`
    );
  }
}

/*
 * `setup --apply` e' il primo passo mutante di una coppia: crea pipeline, fasi, tag e
 * campi, e subito dopo la lane scrive i workflow. Due lane possono seguire, e ognuna ha
 * il suo modo di finire:
 *   - lane 'askai' (default): scripts/askai-run.mjs scrive via UI e chiama
 *     assertBrowserMutationAllowed, che pretende laneAskAi=true. Su ogni cliente vero
 *     e' false di default, quindi si ferma.
 *   - lane 'api': `implement.mjs` scrive i workflow via `run.mjs`/`ghl()`, che passa da
 *     assertWriteAllowed e pretende solo allowWrite=true. laneAskAi non c'entra: e' il
 *     permesso di un'altra lane.
 *
 * La coppia si spezzava a meta'. Il cliente si ritrovava pipeline e campi nuovi sul CRM,
 * zero automazioni, la cartella ferma in 02-in-corso e nessun avviso. E in tutto il repo
 * non esiste un DELETE su un tag: quella meta' non si disfa.
 *
 * Se il secondo passo non puo' completare, il primo non parte. La via d'uscita per la
 * lane Ask AI e' `soloSetupAllowed` in locations.allow.json, non un flag: process.argv
 * e' la superficie che un agent controlla da solo, il file e' hashato dal monitor del
 * cron e ratificarlo lascia una traccia. Il messaggio d'errore non la nomina di
 * proposito, perche' un cancello che pubblicizza il proprio bypass insegna ad aggirarlo.
 *
 * Per lo stesso motivo `lane` non e' un flag da riga di comando: se lo fosse, chiunque
 * lanciasse `setup.mjs --apply` a mano potrebbe scriversi da solo `--lane api` e
 * dichiararsi la lane che gli conviene, che e' esattamente il bypass che il commento
 * sopra descrive per `soloSetupAllowed`. `lane` e' invece un parametro JS che solo un
 * modulo che IMPORTA questa funzione in-process puo' passare: `setup.mjs` da riga di
 * comando non lo espone, e resta sempre sulla lane Ask AI. E' `implement.mjs` — l'unico
 * chiamante della lane API — a valorizzarlo, chiamando `runSetupCli` in-process invece
 * di lanciare `setup.mjs` come sottoprocesso.
 */
export function assertLaneCanFinish(root, locationId, { lane = 'askai' } = {}) {
  const rule = loadAllowlist(root)[locationId];
  /*
   * La via d'uscita e' un campo del file, non un flag da riga di comando. `process.argv`
   * e' la superficie che un agent controlla da solo; `locations.allow.json` e' hashato dal
   * monitor del cron, quindi ratificarlo lascia una traccia e sveglia il turno. Un flag
   * finiva solo nell'output di quel tick, e il divieto nel prompt era una regola detta a
   * un modello, non un vincolo.
   */
  if (rule?.soloSetupAllowed === true) return;
  if (lane === 'api') {
    if (!rule || rule.allowWrite !== true) {
      throw new Error(
        `SETUP A META' BLOCCATO su location ${locationId}: --apply creerebbe pipeline, fasi, tag e ` +
        `campi, ma il passo dopo (implement: i workflow via API) si fermerebbe perche' questa ` +
        `location non ha allowWrite=true. Il CRM resterebbe con le pipeline e senza automazioni, ` +
        `e i tag non si cancellano.\n  Ratifica allowWrite=true in locations.allow.json.\n  Se il ` +
        `CRM deve avere solo pipeline e campi, e' una decisione, e la scrive l'operatore: non aggirarla ` +
        `di tua iniziativa.`
      );
    }
    return;
  }
  if (!rule || rule.laneAskAi !== true) {
    throw new Error(
      `SETUP A META' BLOCCATO su location ${locationId}: --apply creerebbe pipeline, fasi, tag e ` +
      `campi, ma il passo dopo (askai) si fermerebbe perche' questa location non ha ` +
      `laneAskAi=true. Il CRM resterebbe con le pipeline e senza automazioni, e i tag non ` +
      `si cancellano.\n  Per la lane intera: ratifica laneAskAi=true in ` +
      `locations.allow.json.\n  Se il CRM deve avere solo pipeline e campi, e' una ` +
      `decisione, e la scrive l'operatore: non aggirarla di tua iniziativa.`
    );
  }
}

// The agency's white-label app domain comes from GHL_APP_ORIGIN, the same origin the client uses.
const whiteLabelHost = () => { try { return process.env.GHL_APP_ORIGIN ? new URL(process.env.GHL_APP_ORIGIN).host : null; } catch { return null; } };
const UI_HOSTS = new Set(['app.gohighlevel.com', 'app.leadconnectorhq.com', whiteLabelHost()].filter(Boolean));
const UI_FRAME_HOSTS = new Set(['client-app-automation-workflows.leadconnectorhq.com']);

export function assertWorkflowId(value) {
  const id = String(value ?? '');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(id) || ['null', 'undefined'].includes(id.toLowerCase())) {
    throw new Error(`workflow ID UI non valido: ${id || '(vuoto)'}`);
  }
  return id;
}

export function isWorkflowId(value) {
  try { assertWorkflowId(value); return true; } catch { return false; }
}

export function assertUiReadTarget(locationId, origin, actualUrl = origin) {
  let expected;
  let actual;
  try {
    expected = new URL(origin);
    actual = new URL(actualUrl);
  } catch {
    throw new Error('UI BLOCCATA: origin/url non valido.');
  }
  const sameAllowedFrame = UI_FRAME_HOSTS.has(actual.hostname) && UI_HOSTS.has(expected.hostname);
  if (expected.protocol !== 'https:' || actual.protocol !== 'https:' || !UI_HOSTS.has(expected.hostname)
      || (actual.origin !== expected.origin && !sameAllowedFrame)) {
    throw new Error(`UI BLOCCATA: origine inattesa (${actual.origin}).`);
  }
  const parts = actual.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  const exactList = parts.length === 5
    && parts[0] === 'v2'
    && parts[1].toLowerCase() === 'location'
    && parts[2] === locationId
    && parts[3].toLowerCase() === 'automation'
    && parts[4].toLowerCase() === 'workflows';
  const exactWorkflow = parts.length === 6
    && parts[0] === 'v2'
    && parts[1].toLowerCase() === 'location'
    && parts[2] === locationId
    && parts[3].toLowerCase() === 'automation'
    && parts[4].toLowerCase() === 'workflow'
    && isWorkflowId(parts[5]);
  if (!exactList && !exactWorkflow) {
    throw new Error(`UI BLOCCATA: pagina non legata alla location ${locationId}.`);
  }
  return actual;
}

/**
 * La porta dell'esplorazione: qualunque pagina della location, ma solo dove si puo' provare.
 *
 * `assertUiReadTarget` ammette due indirizzi soli, la lista dei workflow e un workflow:
 * e' la porta stretta della lane di produzione, e resta stretta. Ma quella strettezza e'
 * anche cio' che il 22/09/2026 ha lasciato un agente a sbattere contro il builder dei
 * form: per capire come si costruisce un form bisogna poterlo aprire, e nessun indirizzo
 * del builder passava di li'.
 *
 * Qui il confine non e' l'elenco delle pagine, e' la location: il path deve essere
 * `/v2/location/<locationId>/...` e la location deve avere `probeAllowed` ratificato a
 * mano, cioe' essere un account di prova. Su un cliente questa funzione non apre niente,
 * nemmeno in lettura, e non c'e' flag che la convinca.
 */
export function assertUiExploreTarget(root, locationId, origin, actualUrl = origin) {
  assertProbeAllowed(root, locationId);
  let expected;
  let actual;
  try {
    expected = new URL(origin);
    actual = new URL(actualUrl);
  } catch {
    throw new Error('UI BLOCCATA: origin/url non valido.');
  }
  const frameAmmesso = UI_FRAME_HOSTS.has(actual.hostname) && UI_HOSTS.has(expected.hostname);
  if (expected.protocol !== 'https:' || actual.protocol !== 'https:' || !UI_HOSTS.has(expected.hostname)
      || (actual.origin !== expected.origin && !frameAmmesso)) {
    throw new Error(`UI BLOCCATA: origine inattesa (${actual.origin}).`);
  }
  const parts = actual.pathname.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  const dellaLocation = parts.length >= 4
    && parts[0] === 'v2'
    && parts[1].toLowerCase() === 'location'
    && parts[2] === locationId;
  if (!dellaLocation) {
    throw new Error(
      `UI BLOCCATA: ${actual.pathname} non e' una pagina della location ${locationId}. `
      + 'Il percorso deve essere /v2/location/<locationId>/...'
    );
  }
  return actual;
}

export function assertCdpTarget(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('CDP BLOCCATO: URL non valido.'); }
  if (!['http:', 'https:'].includes(parsed.protocol)
      || !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname)) {
    throw new Error(`CDP BLOCCATO: consentito solo loopback, ricevuto ${parsed.origin}`);
  }
  return parsed;
}

/*
 * Qui stava il buco della separazione del 21/09/2026: questa funzione chiamava
 * assertProbeAllowed, e ci passava dentro TUTTA la lane Ask AI. Cosi' ratificare
 * laneAskAi su un cliente apriva il cancello del setup ma non la lane, e produceva
 * esattamente il setup a meta' che quel cancello esiste per impedire, seguendo
 * l'istruzione che il cancello stesso stampa.
 */
export function assertUiTargetAllowed(root, locationId, origin, actualUrl = origin, { scopo = 'probe' } = {}) {
  if (scopo === 'probe') assertProbeAllowed(root, locationId);
  else assertBrowserMutationAllowed(root, locationId, { scopo });
  return assertUiReadTarget(locationId, origin, actualUrl);
}

export function assertPublishAllowed(root, locationId) {
  const allow = loadAllowlist(root);
  const rule = allow[locationId];
  if (!rule) throw new Error(`PUBBLICAZIONE BLOCCATA: location ${locationId} non e' in locations.allow.json.`);
  if (rule.allowWrite !== true || rule.allowPublish !== true) {
    throw new Error(
      `PUBBLICAZIONE BLOCCATA su location ${locationId}: serve allowWrite=true e allowPublish=true ` +
      'ratificato a mano. Il percorso automatico resta draft-only.'
    );
  }
}

/**
 * Lo spec appartiene alla location su cui stiamo per scrivere?
 *
 * E' il buco che gli altri tre controlli non coprono. Loro rispondono a "questa
 * location e' autorizzata e l'account e' chi dice di essere", e possono passare
 * tutti e tre mentre stiamo scrivendo i workflow di **un altro cliente**:
 *
 *   node bin/ghl.mjs apply --client acme-sailing --spec specs/valentina.run-a.json
 *
 * Un errore di una riga, e 26 automazioni con i testi, i tag e i referenti di
 * Giulia finiscono nel CRM di Acme Sailing. Nessun `200` protesta: sono workflow
 * validi, nel posto sbagliato. Ed e' un errore facile, perche' gli spec vivono
 * tutti nella stessa cartella e i nomi si somigliano.
 *
 * Il confronto usa la stessa normalizzazione e gli stessi alias della conferma di
 * identita': un solo posto dove si decide che due nomi sono la stessa azienda.
 */
export function assertSpecMatchesLocation(root, locationId, specClient) {
  if (!specClient) {
    throw new Error(
      "lo spec non dichiara `client`: senza, non c'e' modo di verificare che " +
      'appartenga a questa location. Aggiungilo allo spec.'
    );
  }
  const allow = loadAllowlist(root);
  const rule = allow[locationId];
  if (!rule) throw new Error(`location ${locationId} non e' in locations.allow.json`);

  /*
   * Due liste distinte, e la distinzione conta.
   *
   * `clientAliases` dice "questo account si chiama anche cosi'", e la usa anche la
   * conferma di identita': allargarla indebolisce quel controllo.
   *
   * `specClients` dice "su questa location e' lecito scrivere gli spec di questi
   * clienti", e serve agli account di prova, dove scrivere lo spec di un altro
   * cliente e' il modo normale di lavorare. Tenerle separate significa che
   * autorizzare un test non rende piu' permissivo il controllo di identita'.
   */
  const identita = [rule.client, ...(Array.isArray(rule.clientAliases) ? rule.clientAliases : [])].filter(Boolean);
  const specAmmessi = Array.isArray(rule.specClients) ? rule.specClients : [];
  const ammessi = [...identita, ...specAmmessi];

  if (ammessi.map(normName).includes(normName(specClient))) return;

  throw new Error(
    `SPEC DI UN ALTRO CLIENTE.\n` +
    `  lo spec dichiara:          "${specClient}"\n` +
    `  la location ${locationId} e': ${identita.map((c) => `"${c}"`).join(', ')}` +
    (specAmmessi.length ? `\n  spec ammessi qui:          ${specAmmessi.map((c) => `"${c}"`).join(', ')}` : '') +
    `\n\n` +
    `Sta per scrivere i workflow di un cliente nell'account di un altro: 26 automazioni\n` +
    `coi testi, i tag e i referenti sbagliati, e nessun errore dal server.\n` +
    `\n` +
    `Se e' voluto — tipicamente un account di prova — aggiungi "${specClient}" a\n` +
    `"specClients" per questa location in locations.allow.json. Quel file lo modifica\n` +
    `una persona, non il codice.`
  );
}

function normEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

function firstValue(...values) {
  return values.find((value) => value !== undefined && value !== null && String(value) !== '');
}

function idsFrom(values) {
  if (!Array.isArray(values)) return [];
  return values.map((value) => {
    if (typeof value === 'string') return value;
    if (!value || typeof value !== 'object') return null;
    return firstValue(value.id, value._id, value.locationId, value.location_id);
  }).filter(Boolean).map(String);
}

/**
 * Il record `GET /users/{id}`: l'unica fonte di ruolo, tipo, permessi e membership.
 * Il record vero porta ruolo, tipo e location in `roles` e i permessi al livello alto.
 * Un campo assente resta null e la conferma si ferma: non c'e' un ripiego su
 * `login/current`.
 */
export function parseMembership(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  return {
    id: firstValue(r.id, r.userId, r._id, r.uid) ?? null,
    email: firstValue(r.email, r.emailAddress) ?? null,
    companyId: firstValue(r.companyId, r.company_id, r.company?.id, r.company?.companyId, r.roles?.companyId) ?? null,
    role: firstValue(r.roles?.role, r.role) ?? null,
    type: firstValue(r.roles?.type, r.type) ?? null,
    permissions: r.permissions ?? null,
    locationIds: r.roles?.locationIds ?? r.locationIds ?? r.locations ?? null,
    deleted: r.deleted === true,
  };
}

/** Chi e' autenticato, da `login/current`. Non porta ruolo, tipo o permessi: non ha un valore che possa vincere sul record. */
export function parseFattiDelToken(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  return {
    userId: firstValue(c.userId, c.user_id, c.id) ?? null,
    companyId: firstValue(c.companyId, c.company_id, c.company?.id) ?? null,
    email: firstValue(c.email, c.emailAddress, c.user?.email) ?? null,
  };
}

/**
 * Il principal di una scrittura: chi e' autenticato dal token, cosa puo' fare dal record.
 * `login/current` puo' omettere l'email: il record la copre solo dopo il confronto degli id.
 */
export function principalDa(token, membership, expectedUserId = null) {
  const identityMismatch = [];
  if (!token.userId || (expectedUserId && token.userId !== expectedUserId)) identityMismatch.push('authenticated userId does not match GHL_USER_ID');
  if (!membership.id || membership.id !== token.userId) identityMismatch.push('user record id disagrees with authenticated principal');
  if (token.companyId && membership.companyId && token.companyId !== membership.companyId) identityMismatch.push('current/user companyId disagree');
  if (token.email && membership.email && normEmail(token.email) !== normEmail(membership.email)) identityMismatch.push('current/user email disagree');
  if (membership.deleted) identityMismatch.push('record utente cancellato');
  return {
    id: token.userId,
    authenticatedUserId: token.userId,
    recordUserId: membership.id,
    email: firstValue(token.email, membership.email),
    authenticatedEmail: token.email,
    recordEmail: membership.email,
    companyId: firstValue(token.companyId, membership.companyId),
    recordCompanyId: membership.companyId,
    locationIds: membership.locationIds,
    role: membership.role,
    type: membership.type,
    permissions: membership.permissions,
    identityMismatch,
  };
}

/**
 * Verifica il principal letto dalla piattaforma. Ritorna errori invece di un booleano
 * per permettere al caller di produrre un rifiuto utile senza stampare credenziali.
 */
export function validatePrincipal(principal, expected = {}) {
  const errors = [];
  if (!principal || typeof principal !== 'object') {
    return ['principal corrente non leggibile'];
  }

  if (Array.isArray(principal.identityMismatch) && principal.identityMismatch.length) {
    errors.push(...principal.identityMismatch);
  }
  if (expected.userId && principal.authenticatedUserId && principal.authenticatedUserId !== expected.userId) {
    errors.push('authenticated principal non corrisponde al userId atteso');
  }
  if (!expected.userId) errors.push('userId actor atteso non configurato');
  if (!expected.email) errors.push('email actor attesa non configurata');
  if (!expected.companyId) errors.push('companyId actor atteso non configurato');
  if (!expected.role) errors.push('ruolo actor atteso non configurato');

  if (expected.userId) {
    const actualId = firstValue(principal.id, principal.userId, principal._id, principal.uid);
    if (actualId !== expected.userId) {
      errors.push(`userId atteso ${expected.userId}, letto ${actualId || '(assente)'}`);
    }
  }
  if (expected.email && normEmail(principal.email) !== normEmail(expected.email)) {
    errors.push(`email actor inattesa (attesa ${expected.email}, letta ${principal.email || '(assente)'})`);
  }
  if (expected.companyId) {
    const actualCompany = firstValue(
      principal.companyId,
      principal.company_id,
      principal.company?.id,
      principal.company?.companyId,
    );
    if (actualCompany !== expected.companyId) {
      errors.push(`companyId atteso ${expected.companyId}, letto ${actualCompany || '(assente)'}`);
    }
  }
  if (expected.locationId) {
    const locationIds = idsFrom(
      principal.locationIds
      ?? principal.roles?.locationIds
      ?? principal.locations,
    );
    if (!locationIds.includes(expected.locationId)) {
      errors.push(`membership assente per location ${expected.locationId}`);
    }
  }

  const role = norm(principal.role);
  const readOnly = principal.permissions?.workflows_read_only === true
    || principal.permissions?.workflowsReadOnly === true
    || principal.permissions?.workflowsEnabled === false
    || principal.permissions?.workflows === 'read_only'
    || role === 'read_only'
    || role === 'viewer';
  if (readOnly) errors.push('principal senza permesso di scrittura workflow');

  if (expected.role && norm(principal.role) !== norm(expected.role)) {
    errors.push(`ruolo actor inatteso (atteso ${expected.role}, letto ${principal.role || '(assente)'})`);
  }
  return errors;
}

function identityError(locationId, reason) {
  return new Error(
    `IDENTITA' NON CONFERMATA per ${locationId}: ${reason}.\n` +
    'Non scrivo: verifica account, company, actor e membership prima di riprovare.'
  );
}

/*
 * Location e fatti del token confermati, per location e token-id. Si scrive solo dopo
 * una conferma riuscita, e non contiene la membership: ruolo, permessi e location del
 * record si rileggono a ogni conferma.
 */
const CONFERMATI = new Map();

/**
 * Conferma account/location e principal actor prima di ogni mutazione.
 * `letture` porta tre lettori: location, `login/current` e il record `/users/{id}`.
 * Con un `tokenId` location e token si tengono dopo la prima conferma riuscita; il
 * record no, e `leggiMembership` si chiama a ogni invocazione. Allowlist, nome e
 * principal si ricontrollano sempre.
 */
export async function confirmIdentity(root, locationId, letture, expected = {}) {
  const allow = loadAllowlist(root);
  const rule = allow[locationId];
  if (!rule) throw new Error(`location ${locationId} non e' in locations.allow.json`);
  const { tokenId = null, leggiLocation, leggiFattiDelToken, leggiMembership } = letture ?? {};
  if (![leggiLocation, leggiFattiDelToken, leggiMembership].every((f) => typeof f === 'function')) {
    throw identityError(locationId, 'lettori di account, token o membership mancanti');
  }
  const chiave = tokenId ? `${locationId}\n${tokenId}` : null;
  const nota = chiave ? CONFERMATI.get(chiave) : undefined;

  const [locationRead, tokenRead, membershipRead] = await Promise.allSettled([
    nota ? nota.location : leggiLocation(),
    nota ? nota.token : leggiFattiDelToken(),
    leggiMembership(),
  ]);
  if (locationRead.status === 'rejected') throw locationRead.reason;
  const loc = locationRead.value;
  const actualLocationId = firstValue(loc?.id, loc?._id, loc?.locationId, loc?.location_id);
  if (actualLocationId !== locationId) {
    throw identityError(locationId, `location id letto ${actualLocationId || '(assente)'}`);
  }
  const actualCompanyId = firstValue(
    loc?.companyId,
    loc?.company_id,
    loc?.company?.id,
    loc?.company?.companyId,
  );
  if (expected.companyId && actualCompanyId !== expected.companyId) {
    throw identityError(locationId, `companyId location atteso ${expected.companyId}, letto ${actualCompanyId || '(assente)'}`);
  }

  const actual = [loc?.name, loc?.business?.name].filter(Boolean);
  if (!actual.length) {
    throw identityError(locationId, 'nome location non leggibile');
  }
  const declared = [rule.client, ...(Array.isArray(rule.clientAliases) ? rule.clientAliases : [])]
    .filter(Boolean)
    .map(normName);
  if (!actual.some((name) => declared.includes(normName(name)))) {
    throw new Error(
      `IDENTITA' NON CONFERMATA per ${locationId}.\n` +
      `  locations.allow.json dice: ${declared.length > 1
        ? [rule.client, ...rule.clientAliases].map((c) => `"${c}"`).join(', ')
        : `"${rule.client}"`}\n` +
      `  l'account risponde:        ${actual.map((a) => `"${a}"`).join(', ')}\n` +
      'Non scrivo: potrebbe essere l\'account di un altro cliente.\n' +
      'Il confronto e\' di uguaglianza, non di somiglianza.'
    );
  }

  if (tokenRead.status === 'rejected') throw tokenRead.reason;
  if (membershipRead.status === 'rejected') throw membershipRead.reason;
  if (!tokenRead.value || !membershipRead.value) throw identityError(locationId, 'principal corrente non leggibile');
  const token = nota ? nota.token : parseFattiDelToken(tokenRead.value);
  const principal = principalDa(token, parseMembership(membershipRead.value), expected.userId);
  const errors = validatePrincipal(principal, {
    userId: expected.userId,
    email: expected.email,
    companyId: expected.companyId,
    locationId,
    role: expected.role,
  });
  if (errors.length) throw identityError(locationId, errors.join('; '));
  if (nota) return principal;
  if (chiave) CONFERMATI.set(chiave, { location: loc, token });

  audit(root, {
    event: 'identity_confirmed',
    locationId,
    client: rule.client,
    accountName: actual[0],
    accountId: actualLocationId,
    companyId: actualCompanyId,
    actorId: principal.id,
    actorType: principal.type ?? null,
  });
  console.log(`[guard] identita' confermata: ${locationId} → "${actual[0]}"`);
  return principal;
}
