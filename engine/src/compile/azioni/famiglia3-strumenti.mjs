// Strumenti della famiglia 3 (comunicazione e integrazioni), condivisi dai due moduli
// src/compile/azioni/comunicazione.mjs e src/compile/azioni/integrazioni.mjs.
// Non e' un modulo di voci: non esporta `azioni` e non sta nel registro.
import { testo } from '../comune.mjs';

const leggi = (v, p) => p.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), v);

/**
 * Un controllo di rilettura che pretende gli stessi VALORI (non solo la presenza della
 * chiave, che controlla gia' registro.mjs) sui percorsi indicati di `attributes`.
 * Serve dove il server potrebbe normalizzare in silenzio un valore scelto dallo spec:
 * un id di destinatario, un url, un enum.
 */
export const stessiValori = (...percorsi) => (mandato, riletto) => percorsi
  .filter((p) => JSON.stringify(leggi(mandato.attributes, p)) !== JSON.stringify(leggi(riletto?.attributes, p)))
  .map((p) => `step "${mandato.name}": attributes.${p} mandato ${JSON.stringify(leggi(mandato.attributes, p))}, riletto ${JSON.stringify(leggi(riletto?.attributes, p))}`);

/** `{ id, name }` di un asset di un'integrazione, dichiarato per esteso nello spec. */
export const coppiaIdNome = (v) => Boolean(v) && typeof v === 'object' && testo(v.id) && testo(v.name);

/**
 * La riga per la checklist manuale di una voce che dipende da un account collegato sul
 * cliente (Facebook, Slack, Google, Stripe, membership, affiliate...). L'inventario di
 * discover non elenca questi asset, quindi l'id viene dallo spec e non si verifica
 * offline: lo verifica validate-workflows (ASSET_INTEGRATION_NOT_CONNECTED, Referenced
 * asset(s) missing), e la riga dice a chi consegna di guardare quel parere.
 */
export function notaIntegrazione(ctx, s, integrazione, cosa = null) {
  ctx.manual.push(
    `"${ctx.workflowName}", passo "${s.name || s.type}": richiede ${integrazione} collegato sulla location. ` +
    (cosa ? `${cosa} viene dallo spec e l'inventario non lo elenca: ` : '') +
    'lo controlla validate-workflows; se risponde ASSET_INTEGRATION_NOT_CONNECTED o "Referenced asset(s) missing", ' +
    'collegare l\'account (o correggere l\'id) prima di pubblicare.',
  );
}

/** Numero intero in un intervallo chiuso. */
export const interoFra = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/* ------------------------------------------------------- destinatari dinamici */

/*
 * "contact_owner" e' l'unico destinatario dinamico catturato dal vivo il 23/09/2026 per
 * internal_notification: nell'editor, "To User Type" -> "Assigned owners" -> "Select
 * Assigned Owners" -> "Contact owner" (artifacts/test-location/ui/noti-final-2026-09-23200339
 * e noti-owner-opz-2026-09-23192753, rete: POST .../validate-assets con
 * `email.userType:"assign", email.assignedOwners:["contact_owner"]`; la tendina "Select
 * Assigned Owners" ha un solo elemento, screenshot 21-opzioni-owner.png).
 *
 * Per il task (campo `assignedTo`, non un array: GHL assegna un task a una sola persona)
 * il letterale e' diverso: "contact.assigned_user", scelto in editor col menu "Contact's
 * Assigned User" (artifacts/test-location/ui/task-save-2026-09-23185846, corpo della seconda
 * validate-assets). E' comunicazione.mjs che sceglie quale letterale scrivere per voce;
 * qui sta solo il riconoscimento del token nello spec.
 *
 * "task_assignee" non ha nessuna cattura che ne stabilisca la forma: la stessa tendina
 * "Select Assigned Owners" mostra un solo elemento ("Contact owner", sopra) e nessuna
 * delle esplorazioni (noti-cerca, noti-tab*, noti-select-users, noti-selectusers) fa
 * comparire un'opzione simile a "task assignee" da nessuna parte, ne' per
 * internal_notification ne' per task. Resta un errore di compilazione (regole 3 e 7 di
 * AGENTS.md): un valore sconosciuto non diventa un default indovinato.
 */
export const DESTINATARIO_CONTACT_OWNER = 'contact_owner';
const DESTINATARIO_TASK_ASSIGNEE_IGNOTO = 'task_assignee';
/*
 * "opportunity_owner" esiste in GHL, ma il compilatore non lo scrive: la UI lo offre nella
 * notifica solo con un'opportunita' in contesto (getAssignedOwnerOptions nel bundle
 * index-fs7onDEi.js) e il server lo tiene (rilettura birch-consulting AI2/03, forma
 * tests/fixtures/forma-askai/uscita-promemoria-scadenze.forma.json). Nessuna prova-voce,
 * nessuna forma per il task. Prima di questo token il nome finiva cercato come persona e
 * ripiegava sull'utente di servizio, con solo un avviso in checklist.
 */
const DESTINATARIO_OPPORTUNITY_OWNER = 'opportunity_owner';
const DESTINATARI_DINAMICI_NOTI = new Set([DESTINATARIO_CONTACT_OWNER, DESTINATARIO_TASK_ASSIGNEE_IGNOTO]);

const pulisci = (v) => (typeof v === 'string' ? v.trim() : v);
const eOpportunityOwner = (v) => typeof v === 'string' && v.trim().toLowerCase().replace(/[\s-]+/g, '_') === DESTINATARIO_OPPORTUNITY_OWNER;

/**
 * Vero se `assignTo` (stringa, o dentro un array) contiene un token dinamico conosciuto
 * — supportato o no. Governa il bivio in comunicazione.mjs fra il percorso per-nome di
 * sempre e la nuova risoluzione: cosi' anche un "task_assignee" solitario (non in array)
 * finisce nel messaggio d'errore esplicito di `separaDestinatari`, invece di essere
 * cercato per sbaglio come nome di persona.
 */
export function haDestinatarioDinamico(valoreGrezzo) {
  const voci = Array.isArray(valoreGrezzo) ? valoreGrezzo : [valoreGrezzo];
  return voci.some((v) => DESTINATARI_DINAMICI_NOTI.has(pulisci(v)) || eOpportunityOwner(v));
}

/**
 * Legge `assignTo` come lista di intenti (una stringa sola -> array di uno) e separa gli
 * utenti nominati dal token dinamico "contact_owner". Un valore e' o l'uno o l'altro:
 * l'editor GHL non li combina nello stesso campo — "Particular user" e "Assigned owners"
 * sono due modalita' alternative del "To User Type", non due elenchi che si sommano
 * (provato dal vivo il 23/09/2026, artifacts/test-location/ui/noti-*: cambiare "To User Type"
 * sostituisce il campo sottostante, non lo affianca).
 *
 * Restituisce null (e ha gia' chiamato `r.fail`, come le altre voci quando un valore non
 * e' valido) oppure `{ dinamico: "contact_owner" }` oppure `{ nominati: [stringa, ...] }`.
 * `consentiMultipli: false` per i posti dove GHL accetta un solo destinatario (task).
 */
export function separaDestinatari(valoreGrezzo, r, { etichetta, consentiMultipli }) {
  const voci = (Array.isArray(valoreGrezzo) ? valoreGrezzo : [valoreGrezzo])
    .map(pulisci)
    .filter((v) => v !== undefined && v !== null && v !== '');
  if (!voci.length) return r.fail(`${etichetta}: "assignTo" mancante.`);
  if (!consentiMultipli && voci.length > 1) {
    return r.fail(`${etichetta}: "assignTo" con più destinatari non e' supportato qui: GHL ne accetta uno solo.`);
  }
  const ignoto = voci.find((v) => v === DESTINATARIO_TASK_ASSIGNEE_IGNOTO);
  if (ignoto) {
    return r.fail(
      `${etichetta}: "assignTo": ${JSON.stringify(ignoto)} non e' un destinatario dinamico supportato dal compilatore. ` +
      'Nessuna cattura dal vivo ne stabilisce la forma (la tendina "Select Assigned Owners" ha un solo elemento, ' +
      '"Contact owner": artifacts/test-location/ui/noti-owner-opz-2026-09-23192753/21-opzioni-owner.png). ' +
      `Usa il nome di un utente reale, oppure "${DESTINATARIO_CONTACT_OWNER}".`
    );
  }
  if (voci.some(eOpportunityOwner)) {
    return r.fail(
      `${etichetta}: "assignTo": "${DESTINATARIO_OPPORTUNITY_OWNER}" non e' ancora scritto dal compilatore. ` +
      'Per il referente della pratica usa la ricetta ricetta-referente-per-reparto: un if_else sul campo ' +
      "dell'opportunita' e il nome del referente in ogni ramo. contact_owner e' il proprietario del contatto, non della pratica."
    );
  }
  const dinamici = voci.filter((v) => v === DESTINATARIO_CONTACT_OWNER);
  const nominati = voci.filter((v) => v !== DESTINATARIO_CONTACT_OWNER);
  if (dinamici.length && nominati.length) {
    return r.fail(
      `${etichetta}: "assignTo" mescola un nome (${nominati.join(', ')}) con "${DESTINATARIO_CONTACT_OWNER}": ` +
      'GHL li tiene su due campi alternativi ("Particular user" e "Assigned owners"), non uno che li somma ' +
      '(provato dal vivo il 23/09/2026, artifacts/test-location/ui/noti-*). Usa solo nomi, oppure solo "contact_owner".'
    );
  }
  if (dinamici.length) return { dinamico: DESTINATARIO_CONTACT_OWNER };
  return { nominati };
}

/* ------------------------------------------------------------ segreti */

/*
 * Un segreto (chiave OpenAI, api_secret di GA4) non sta mai nello spec, che e' in git e
 * finisce in plan, review e backup. Lo spec nomina una variabile d'ambiente del cliente
 * (`apiKeyEnv: "OPENAI_API_KEY"`, in clients/<slug>.env); il compilatore scrive nel
 * piano il segnaposto `[REDACTED:env:OPENAI_API_KEY]`, e il valore vero entra solo nel
 * corpo della PUT, con `risolviSegreti()` chiamata sui template subito prima della
 * scrittura (saveWorkflow). Senza quella chiamata il segnaposto arriverebbe al server:
 * la rilettura della voce lo vede e boccia (`riletturaSegreto`).
 */
const NOME_ENV = /^[A-Z][A-Z0-9_]{2,63}$/;
const SEGNAPOSTO = /^\[REDACTED:env:([A-Z][A-Z0-9_]{2,63})\]$/;
export const segnapostoSegreto = (nome) => `[REDACTED:env:${nome}]`;
/** Vero per un segnaposto di segreto: serve a review e prova-voce per non stampare il valore. */
export const eSegnaposto = (v) => typeof v === 'string' && SEGNAPOSTO.test(v);

/**
 * Requisito di un campo segreto: `campoEnv` (nome della variabile) obbligatorio, il
 * valore letterale (`campoLetterale`) vietato. Le variabili GHL_* sono della pipeline
 * (sessione, location, mittente) e non si possono prestare a un'azione.
 */
export function requisitoSegreto(s, { campoEnv, campoLetterale, voce, cosa }) {
  if (s[campoLetterale] !== undefined) {
    return `${voce}: "${campoLetterale}" letterale nello spec e' vietato (lo spec e' in git e finisce in piano, review e backup). ` +
      `Metti ${cosa} in clients/<slug>.env e scrivi "${campoEnv}": "<NOME_VARIABILE>".`;
  }
  if (!testo(s[campoEnv])) return `${voce} senza "${campoEnv}": il nome della variabile di clients/<slug>.env che contiene ${cosa}.`;
  if (!NOME_ENV.test(s[campoEnv])) return `${voce}: "${campoEnv}" ${JSON.stringify(s[campoEnv])} non e' un nome di variabile (MAIUSCOLE, cifre, _).`;
  if (s[campoEnv].startsWith('GHL_')) return `${voce}: "${campoEnv}" non puo' essere una variabile GHL_* (sono della pipeline, non dell'azione).`;
  return null;
}

/** La riga di checklist della variabile che deve esistere nel .env del cliente. */
export function notaSegreto(ctx, s, nome, cosa) {
  ctx.manual.push(
    `"${ctx.workflowName}", passo "${s.name || s.type}": ${cosa} viene da ${nome} in clients/<slug>.env al momento della scrittura; ` +
    'nel piano e nella review compare come [REDACTED]. Se la variabile manca la scrittura si ferma.',
  );
}

/**
 * Risolve solo i campi credenziali delle azioni governate. Qualsiasi segnaposto
 * altrove e qualsiasi variabile GHL_* blocca prima della scrittura.
 * Restituisce una copia; il piano conserva i segnaposto, mai i valori.
 */
export function risolviSegreti(templates, env = {}) {
  const campiSegreti = { chatgpt: 'apiKey', google_analytics: 'api_secret' };
  const mancanti = new Set();
  const visita = (v, path = []) => {
    if (Array.isArray(v)) return v.map((x, i) => visita(x, [...path, i]));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visita(x, [...path, k])]));
    if (typeof v !== 'string') return v;
    const m = SEGNAPOSTO.exec(v);
    if (!m) return v;
    if (m[1].startsWith('GHL_')) throw new Error('Segreto GHL_* della pipeline non ammesso nelle azioni. Nessuna scrittura.');
    const [index, attributes, field] = path;
    const type = templates[index]?.type;
    if (path.length !== 3 || attributes !== 'attributes' || !Object.hasOwn(campiSegreti, type) || campiSegreti[type] !== field) {
      throw new Error('Segnaposto segreto fuori da un campo credenziale autorizzato. Nessuna scrittura.');
    }
    const valore = Object.hasOwn(env, m[1]) ? env[m[1]] : undefined;
    if (typeof valore !== 'string' || !valore.trim()) { mancanti.add(m[1]); return v; }
    return valore;
  };
  const out = visita(templates);
  if (mancanti.size) {
    throw new Error(`segreti non risolti: ${[...mancanti].join(', ')} assenti da clients/<slug>.env. Nessuna scrittura.`);
  }
  return out;
}

/**
 * Per la review: una copia del riletto in cui ogni valore che nel mandato era un
 * segnaposto torna segnaposto, cosi' il confronto non stampa il segreto vero.
 */
export function mascheraRiletto(mandato, riletto) {
  const visita = (m, r) => {
    if (typeof m === 'string' && SEGNAPOSTO.test(m)) return m;
    if (Array.isArray(m) && Array.isArray(r)) return r.map((x, i) => visita(m[i], x));
    if (m && r && typeof m === 'object' && typeof r === 'object' && !Array.isArray(r)) {
      return Object.fromEntries(Object.entries(r).map(([k, x]) => [k, visita(m[k], x)]));
    }
    return r;
  };
  return visita(mandato, riletto);
}

/** Rilettura di un campo segreto: il segnaposto arrivato al server vuol dire risoluzione saltata. */
export const riletturaSegreto = (percorso) => (mandato, riletto) => {
  const valore = leggi(riletto?.attributes, percorso);
  if (typeof valore === 'string' && SEGNAPOSTO.test(valore)) {
    return [`step "${mandato.name}": attributes.${percorso} e' arrivato al server come segnaposto: risolviSegreti() non e' stata chiamata prima della scrittura`];
  }
  if (!testo(valore)) return [`step "${mandato.name}": attributes.${percorso} vuoto alla rilettura`];
  return [];
};
