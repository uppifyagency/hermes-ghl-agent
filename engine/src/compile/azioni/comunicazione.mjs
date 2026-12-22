// Famiglia 3: comunicazione e integrazioni che parlano col contatto o col team.
// Vedi knowledge/compilatore-famiglie.md per come si aggiunge una voce.
//
// Le forme delle voci nuove (23/09/2026) vengono, in quest'ordine, dal golden Ask AI
// (tests/fixtures/golden-askai/par-*.json), dalla proposta Ask AI dove il golden non ha
// una forma riletta (formaAskAi, IVR), e dal catalogo che il client manda ad Ask AI
// (artifacts/test-location/ai-builder/actionConfigs.json). Ogni caso in
// tests/fixtures/golden-askai/casi/ dice quale, e cosa differisce.
import { A, uid } from '../../ghl/wf-schema.mjs';
import { hasNewRecipientFields, recipientInputForStep } from '../recipient-resolver.mjs';
import { STEP_DROPPED, lista, marcaDestinatario, notaRipiego, passo, testo } from '../comune.mjs';
import { riletturaMultiPath } from './opportunita.mjs';
import {
  DESTINATARIO_CONTACT_OWNER, haDestinatarioDinamico, interoFra, notaIntegrazione, separaDestinatari, stessiValori,
} from './famiglia3-strumenti.mjs';

/** Il letterale che GHL vuole nel campo `assignedTo` del task per "assegna al proprietario
 * del contatto": catturato in editor col menu "Contact's Assigned User"
 * (artifacts/test-location/ui/task-save-2026-09-23185846, corpo della seconda validate-assets).
 * E' diverso dal token "contact_owner" dello spec (quello e' lo stesso per ogni voce; il
 * letterale GHL no: internal_notification usa "contact_owner" dentro `assignedOwners`).
 */
const TASK_ASSIGNATO_PROPRIETARIO_CONTATTO = 'contact.assigned_user';

/**
 * Vero quando lo spec usa la forma nuova di `assignTo` (array di più destinatari, o un
 * token dinamico come "contact_owner"): solo allora si passa da `separaDestinatari`. Un
 * singolo nome resta sul percorso di sempre (`r.userForStep`), bit per bit identico a
 * prima del 23/09 — nessuna delle voci esistenti cambia comportamento.
 */
const formaNuovaDestinatari = (s) => !hasNewRecipientFields(s) && (Array.isArray(s.assignTo) || haDestinatarioDinamico(s.assignTo));

/**
 * Senza scadenza l'editor rifiuta di pubblicare il workflow (knowledge/azioni/capacita.md), quindi
 * un giorno di default. La consegna lo dice: compile.mjs lo riassume in un avviso.
 */
const SCADENZA_TASK_MINUTI = 1440;
function scadenzaTask(s, r, ctx) {
  if (s.dueDateMinuti !== undefined) return s.dueDateMinuti;
  r.taskSenzaScadenza.push({ workflow: ctx.workflowName, passo: s.name || s.title });
  return SCADENZA_TASK_MINUTI;
}

/** I due difetti del task che nessun livello di prova vede. Vedi la voce in REQUISITI. */
const REQUISITI_TASK = (s) =>
  !testo(s.title) ? 'task senza "title": nella lista dei task appare una riga senza nome.'
  : !testo(s.body) ? 'task senza "body": validate-workflows lo respinge ("Body is required", prova-voce task del 23/09).'
  : !recipientInputForStep(s, 'assignTo').valid ? 'task senza "assignTo"/"recipient": il server lo salva e il task non compare a nessuno. '
      + 'Metti il nome, email, ruolo o ID del referente nello spec — il compilatore lo risolve in id, e un destinatario non provato e\' un errore.'
  : s.dueDateMinuti !== undefined && !(Number.isInteger(s.dueDateMinuti) && s.dueDateMinuti > 0)
    ? `"dueDateMinuti": ${JSON.stringify(s.dueDateMinuti)} non e' un numero di minuti: il server risponde "Due Date is invalid".`
    : null;

/*
 * Canale della notifica interna. Senza `channel` resta l'email, com'era prima del
 * 23/09: cambiare il default avrebbe riscritto le notifiche di ogni spec gia'
 * consegnato. `channel: "app"` (o "notification") e' la notifica in-app che Ask AI usa
 * sempre (golden par-internal_notification.notification.json).
 */
const CANALE_APP = new Set(['app', 'notification']);
const canaleNotifica = (s) => (s.channel === undefined || s.channel === 'email' ? 'email'
  : CANALE_APP.has(s.channel) ? 'app' : null);
/** Le pagine su cui la notifica in-app porta chi la apre: `PageOptions` della classe UI. */
const PAGINE_NOTIFICA = new Set(['contact', 'conversation', 'opportunity']);

/** I tre canali della richiesta di recensione: `reviewRequestOptions` della classe UI. */
const CANALI_RECENSIONE = new Set(['sms', 'email', 'whatsapp']);

/*
 * Il "say" di un passo IVR (messaggio letto al telefono). Forma della proposta Ask AI
 * (par-ivr_*.json, formaAskAi) e del catalogo: widgetType, language, voice, message,
 * loop. `language` e' obbligatorio: il default di Ask AI e' en-US, e una voce inglese
 * che legge un testo italiano e' un difetto che nessuna prova vede.
 */
const VOCI_IVR = new Set(['woman', 'man']);
const requisitiSay = (s, { obbligatorio }) => {
  if (!testo(s.message)) return obbligatorio ? `${s.type} senza "message": la chiamata non dice niente.` : null;
  if (!testo(s.language)) return `${s.type} con "message" senza "language" (es. "it-IT"): il default di Ask AI e' en-US, una voce inglese su un testo italiano.`;
  if (s.voice !== undefined && !VOCI_IVR.has(s.voice)) return `${s.type}: "voice" ${JSON.stringify(s.voice)} non e' fra ${[...VOCI_IVR].join(', ')}.`;
  if (s.loop !== undefined && !interoFra(s.loop, 1, 10)) return `${s.type}: "loop" deve essere un intero fra 1 e 10.`;
  return null;
};
const say = (s) => ({ widgetType: 'say', language: s.language, voice: s.voice ?? 'woman', message: s.message, loop: s.loop ?? 1 });
/**
 * Il messaggio opzionale di chiusura/registrazione. Senza messaggio nello spec resta
 * spento (isSayPlayOn false) con il testo di default di Ask AI, esattamente come la
 * proposta: il testo non viene letto finche' l'interruttore e' spento.
 */
const sayOpzionale = (s, predefinito) => (testo(s.message)
  ? { isSayPlayOn: true, sayPlayAttributes: say(s) }
  : { isSayPlayOn: false, sayPlayAttributes: { loop: 1, widgetType: 'say', message: predefinito } });


/* ------------------------------------------------------------ multi-path */

/*
 * I multi-path della famiglia 3 (fb_interactive_messenger, ig_interactive_messenger,
 * conversation_ai, ivr_gather) usano il meccanismo della famiglia 1: la voce costruisce
 * lo step con `attributes.transitions`, un nodo `transition` per uscita con lo stesso
 * id, e i passi di ogni uscita in `percorsi`; chain() (wf.mjs) li lega. Le forme delle
 * transizioni vengono dalle classi della UI (bundle ~/.cache/askai-bundle/index.js):
 * tHe (bottoni dei messenger interattivi), IBe (conversation_ai, ivr_gather).
 */

/** Un'uscita: la transizione dentro attributes.transitions e il nodo transition. */
function uscita(campi) {
  const id = uid();
  const { currentStepEnd, isPrimaryBranch, description, ...nodo } = campi;
  return {
    transizione: { id, ...campi },
    nodo: { id, ...nodo, type: 'transition', attributes: {}, cat: 'transition' },
  };
}

/** I passi di un'uscita, compilati. null se uno non compila (niente uscita a meta'). */
function compilaPassiUscita(passi, base, compila) {
  const out = [];
  for (const [i, x] of (passi || []).entries()) {
    const c = compila(x, `${base}/${i}`);
    if (!c) return null;
    if (c !== STEP_DROPPED) out.push(c);
  }
  return out;
}

/** [{ uscita, passi }] -> percorsi per chain(), o null. */
function percorsiDa(voci, path, compila) {
  const percorsi = [];
  for (const [i, v] of voci.entries()) {
    const passi = compilaPassiUscita(v.passi, `${path || ''}/uscite/${i}`, compila);
    if (!passi) return null;
    percorsi.push({ nodo: v.uscita.nodo, passi });
  }
  return percorsi;
}

/*
 * Lo spec dei multi-path segue la busta di compile.mjs per le voci con `rami`: ogni
 * uscita e' un elemento di `branches` con i suoi `steps`. Le uscite di default della
 * classe UI si nominano con `when` (timeout, no_match, no_input); le altre con i campi
 * propri della voce (button, name + condition, digits). Un'uscita di default che lo
 * spec non nomina esiste lo stesso sul canvas, senza passi.
 */
const ramiDi = (s) => (Array.isArray(s.branches) ? s.branches : []);
const ramoWhen = (s, when) => ramiDi(s).find((b) => b?.when === when);
function requisitiRami(s, { ammessiWhen, proprio }) {
  if (!lista(s.branches)) return `${s.type} senza "branches": nessuna uscita ha passi.`;
  const visti = new Set();
  for (const [i, b] of s.branches.entries()) {
    if (!b || typeof b !== 'object') return `${s.type}, ramo ${i}: deve essere un oggetto.`;
    if (!lista(b.steps)) return `${s.type}, ramo ${i}: nessun passo. Togli il ramo se l'uscita non deve fare niente.`;
    if (b.when !== undefined) {
      if (!ammessiWhen.includes(b.when)) return `${s.type}, ramo ${i}: "when" deve essere ${ammessiWhen.join(' o ')} (trovato ${JSON.stringify(b.when)}).`;
      if (visti.has(b.when)) return `${s.type}: l'uscita "${b.when}" e' dichiarata due volte.`;
      visti.add(b.when);
      continue;
    }
    const errore = proprio(b, i);
    if (errore) return errore;
  }
  return null;
}
/** Nome di ramo: lettere, cifre e spazi, comincia con una lettera (dVe della UI di conversation_ai). */
const NOME_RAMO_AI = /^[a-zA-Z][a-zA-Z0-9 ]*$/;
/*
 * Il canale di conversation_ai, da un nome chiuso. L'id e' il tipo di messaggio
 * dell'enum della UI (kJ nel bundle: TYPE_SMS=2, TYPE_EMAIL=3, TYPE_FACEBOOK=11,
 * TYPE_INSTAGRAM=18, TYPE_WHATSAPP=19, TYPE_LIVE_CHAT=29, TYPE_TIKTOK=41), il nome
 * l'etichetta della stessa lista canali della UI (xBe). Il componente con le opzioni
 * di conversation_ai non e' nel bundle in cache: la coppia id/nome e' la stessa
 * dell'enum, e test-location l'ha accettata e validata per sms.
 */
const CANALI_AI = {
  sms: { id: 2, name: 'SMS' },
  email: { id: 3, name: 'Email' },
  facebook: { id: 11, name: 'Facebook' },
  instagram: { id: 18, name: 'Instagram' },
  whatsapp: { id: 19, name: 'WhatsApp' },
  live_chat: { id: 29, name: 'Live Chat' },
  tiktok: { id: 41, name: 'TikTok' },
};

/**
 * Messenger interattivo (Facebook o Instagram) coi bottoni "Perform Actions"
 * (condition postback): ogni bottone e' un'uscita, piu' l'uscita "Default Timeout".
 * Classi UI: iHe (base), O3 (Facebook, fino a 3 bottoni), M3 (Instagram, fino a 2).
 * I bottoni "Open Website" e "Call Number" non hanno passi dopo di se' e non sono
 * supportati: forma della sotto-condizione mai riletta.
 */
const REPLY_TYPES = new Set(['dm_reply', 'comment_reply']);
const messengerInterattivo = ({ spec, maxBottoni, nomeUI, integrazione }) => ({
  spec,
  ghl: [spec, 'transition'],
  messaggioAlContatto: true,
  rami: true,
  biforca: true,
  requisiti: (s) => {
    if (!testo(s.message)) return `${spec} senza "message": la UI lo pretende (validateMessageTemplate).`;
    if (!Number.isInteger(s.timeout) || s.timeout < 1 || s.timeout > 1440) return `${spec} senza "timeout" intero fra 1 e 1440: la UI lo pretende ("Timeout cannot be empty").`;
    if (!REPLY_TYPES.has(s.replyType)) return `${spec} senza "replyType" (dm_reply o comment_reply).`;
    const nomi = new Set();
    const errore = requisitiRami(s, {
      ammessiWhen: ['timeout'],
      proprio: (b, i) => {
        if (!testo(b.button)) return `${spec}, ramo ${i}: manca "button" (il testo del bottone) o "when": "timeout".`;
        if (nomi.has(b.button)) return `${spec}: il bottone "${b.button}" e' dichiarato due volte.`;
        nomi.add(b.button);
        if (b.url !== undefined || b.phone !== undefined) return `${spec}, bottone "${b.button}": solo bottoni che eseguono passi (postback); link e chiamata non sono supportati.`;
        return null;
      },
    });
    if (errore) return errore;
    if (!nomi.size || nomi.size > maxBottoni) return `${spec} vuole da 1 a ${maxBottoni} bottoni ("branches" con "button").`;
    return null;
  },
  rilettura: riletturaMultiPath,
  compila(s, { ctx, path, compila }) {
    notaIntegrazione(ctx, s, integrazione);
    const timeout = { uscita: uscita({ name: 'Default Timeout', condition: 'default', conditionType: 'default', currentStepEnd: false }), passi: ramoWhen(s, 'timeout')?.steps || [] };
    const bottoni = ramiDi(s).filter((b) => b.when === undefined)
      .map((b) => ({ uscita: uscita({ name: b.button, condition: 'postback', conditionType: 'user-defined', currentStepEnd: false }), passi: b.steps }));
    const voci = [timeout, ...bottoni];
    const percorsi = percorsiDa(voci, path, compila);
    if (!percorsi) return null;
    const name = s.name || nomeUI;
    return {
      ...passo(spec, name, {
        transitions: voci.map((v) => v.uscita.transizione),
        type: spec,
        name: nomeUI,
        __name__: name,
        convertToMultipath: true,
        cat: 'multi-path',
        nonBranchingTransitions: [],
        timeout: s.timeout,
        replyType: s.replyType,
        actionType: 'buttons',
        message: s.message,
        quickReplies: { transitions: [] },
      }),
      cat: 'multi-path',
      convertToMultipath: true,
      percorsi,
    };
  },
});

export const azioni = [
  {
    spec: 'email',
    ghl: ['email'],
    messaggioAlContatto: true,
    requisiti: (s) =>
      !testo(s.subject) ? 'email senza "subject": arriva con l\'oggetto vuoto.'
      : !testo(s.body ?? s.html) ? 'email senza "body": il server la salva vuota e la review non guarda un atteso assente.'
      : null,
    compila(s, { r, ctx, path, compila }) {
      return A.email({
        name: s.name,
        subject: s.subject,
        html: s.body ?? s.html,
        fromName: ctx.fromName,
        fromEmail: ctx.fromEmail,
      });
    },
  },
  {
    spec: 'sms',
    ghl: ['sms'],
    messaggioAlContatto: true,
    requisiti: (s) => (testo(s.body) ? null : 'sms senza "body": parte un messaggio vuoto.'),
    compila(s, { r, ctx, path, compila }) {
      return A.sms({ name: s.name, body: s.body });
    },
  },
  {
    spec: 'task',
    alias: ['task-notification'],
    ghl: ['task-notification'],
    destinatario: ['assignTo', 'user', 'users'],
    requisiti: (s) => REQUISITI_TASK(s),
    compila(s, { r, ctx, path, compila }) {
      if (formaNuovaDestinatari(s)) {
        // Il task ha un solo assegnatario: `assignedTo` non e' un array su GHL.
        const destinatari = separaDestinatari(s.assignTo, r, {
          etichetta: `"${ctx.workflowName}" — passo "${s.name || s.type}": task`,
          consentiMultipli: false,
        });
        if (!destinatari) return null;
        if (destinatari.dinamico) {
          return A.task({ name: s.name, title: s.title, body: s.body, assignedTo: TASK_ASSIGNATO_PROPRIETARIO_CONTATTO, dueDateMinuti: scadenzaTask(s, r, ctx) });
        }
        const path0 = path ? `${path}/assignTo/0` : path;
        const assegnatario = r.resolveUser(destinatari.nominati[0], { path: path0, field: 'assignTo', onUnresolved: 'service' });
        if (!assegnatario?.id) return null;
        if (assegnatario.serviceFallback) notaRipiego(ctx, s, assegnatario.serviceFallback);
        const title = assegnatario.serviceFallback ? marcaDestinatario(assegnatario.serviceFallback, s.title) : s.title;
        return A.task({ name: s.name, title, body: s.body, assignedTo: assegnatario.id, dueDateMinuti: scadenzaTask(s, r, ctx) });
      }
      // `r.user()` restituisce l'id o null; null vuol dire che ha gia' registrato
      // l'errore. Proseguire scriverebbe il task senza assegnatario, che e'
      // esattamente il caso che REQUISITI vuole fermare.
      const assegnatario = r.userForStep(s, 'assignTo', { path: path && !hasNewRecipientFields(s) ? `${path}/assignTo/0` : path, onUnresolved: 'service' });
      if (!assegnatario?.id) return null;
      if (assegnatario.serviceFallback) notaRipiego(ctx, s, assegnatario.serviceFallback);
      const title = assegnatario.serviceFallback ? marcaDestinatario(assegnatario.serviceFallback, s.title) : s.title;
      return A.task({ name: s.name, title, body: s.body, assignedTo: assegnatario.id, dueDateMinuti: scadenzaTask(s, r, ctx) });
    },
    rilettura: (mandato, riletto) => stessiValori('assignedTo')(mandato, riletto),
  },
  {
    spec: 'internal_notification',
    ghl: ['internal_notification:email', 'internal_notification:notification'],
    destinatario: ['assignTo', 'user', 'users'],
    contenuto: true,
    requisiti: (s) => {
      const canale = canaleNotifica(s);
      if (!canale) return `notifica interna: "channel" ${JSON.stringify(s.channel)} non e' fra email, app.`;
      if (canale === 'app') {
        if (!testo(s.title ?? s.subject)) return 'notifica interna in-app senza "title" (o "subject"): arriva senza titolo.';
        if (!testo(s.body)) return 'notifica interna senza "body": la notifica in-app arriva vuota.';
        if (s.redirectPage !== undefined && !PAGINE_NOTIFICA.has(s.redirectPage)) {
          return `notifica interna in-app: "redirectPage" ${JSON.stringify(s.redirectPage)} non e' fra ${[...PAGINE_NOTIFICA].join(', ')}.`;
        }
        return null;
      }
      return !testo(s.subject) ? 'notifica interna senza "subject".'
        : !testo(s.body) ? 'notifica interna senza "body": la mail al team arriva vuota.'
          : null;
    },
    compila(s, { r, ctx, path, compila }) {
      const recipientInput = recipientInputForStep(s, 'assignTo');
      if (!recipientInput.valid && !r.testRecipientFallbackAllowed() && !r.serviceAssignee()) {
        return r.fail(
          `"${ctx.workflowName}" — passo "${s.name || s.type}": internal_notification senza "assignTo"/"recipient". ` +
          'Il compilatore non indovina il destinatario dall\'utente autenticato o da uno step precedente.'
        );
      }

      let destinatari;
      if (formaNuovaDestinatari(s)) {
        const separati = separaDestinatari(s.assignTo, r, {
          etichetta: `"${ctx.workflowName}" — passo "${s.name || s.type}": internal_notification`,
          consentiMultipli: true,
        });
        if (!separati) return null;
        if (separati.dinamico) {
          destinatari = { dinamico: separati.dinamico, utenti: [] };
        } else {
          const utenti = [];
          for (const [i, nome] of separati.nominati.entries()) {
            const pathI = path ? `${path}/assignTo/${i}` : path;
            const risolto = r.resolveUser(nome, { path: pathI, field: 'assignTo', onUnresolved: 'service' });
            if (!risolto?.id) return null;
            utenti.push(risolto);
          }
          destinatari = { dinamico: null, utenti };
        }
      } else {
        const destinatario = r.userForStep(s, 'assignTo', { path: path && !hasNewRecipientFields(s) ? `${path}/assignTo/0` : path, onUnresolved: 'service' });
        if (!destinatario?.id) return null;
        destinatari = { dinamico: null, utenti: [destinatario] };
      }

      // Un ripiego di servizio e' per-persona: ogni nome non risolto tra i nominati
      // prende la sua marca [[DA CONFERMARE]]; il token dinamico non passa mai di qui
      // (separaDestinatari lo tiene separato dai nomi prima ancora di arrivare a resolveUser).
      const fallbacks = destinatari.utenti.map((u) => u.serviceFallback).filter(Boolean);
      for (const fb of fallbacks) notaRipiego(ctx, s, fb);
      const marca = (testoBase) => fallbacks.reduce((acc, fb) => marcaDestinatario(fb, acc), testoBase);

      if (canaleNotifica(s) === 'app') {
        const titolo = s.title ?? s.subject;
        const title = fallbacks.length ? marca(titolo) : titolo;
        // Forma del golden Ask AI, con una differenza: Ask AI non nomina nessun utente
        // (userType "user" senza selectedUser, oppure "all"). Il compilatore manda a un
        // utente risolto, in `selectedUser` come la classe UI send_notification — o al
        // token dinamico "contact_owner" in `assignedOwners`, mai catturato dal vivo su
        // questo canale: la forma qui e' per simmetria con quella provata sull'email
        // (userType/selectedUser/assignedOwners sono gli stessi tre campi in entrambi
        // gli oggetti), da confermare con la rilettura di prova-voce.
        const userType = destinatari.dinamico ? 'assign' : 'user';
        return passo('internal_notification', s.name || 'Notifica interna', {
          type: 'notification',
          email: null,
          sms: null,
          userType,
          whatsapp: null,
          notification: {
            title,
            body: s.body,
            redirectPage: s.redirectPage ?? 'contact',
            userType,
            selectedUser: destinatari.dinamico ? null : [...new Set(destinatari.utenti.map((u) => u.id))],
            assignedOwners: destinatari.dinamico ? [destinatari.dinamico] : null,
            alsoNotifyContactFollowers: false,
            alsoNotifyOpportunityFollowers: false,
          },
        });
      }

      const subject = fallbacks.length ? marca(s.subject) : s.subject;
      // Fino al 23/09 questo ramo chiamava A.internalEmail (wf.mjs), che scrive solo
      // "userType: user" con un utente risolto. Qui dentro, non in wf.mjs, perche' il
      // token dinamico e i più destinatari sono proprieta' di questa voce, non un
      // costruttore generico: A.internalEmail resta per compatibilita' ma non copre
      // questi due casi.
      const emailBase = { isCloned: false, html: s.body, subject, attachments: [] };
      const email = destinatari.dinamico
        // Forma catturata dal vivo il 23/09/2026 (artifacts/test-location/ui/noti-final-2026-09-23200339,
        // .../noti-owner-opz-2026-09-23192753): niente chiave "selectedUser" in questo stato.
        ? { ...emailBase, userType: 'assign', assignedOwners: [destinatari.dinamico] }
        // Generalizzazione a N nomi della forma gia' in produzione (A.internalEmail):
        // un solo nome dava selectedUser: [id], invariato bit per bit.
        : { ...emailBase, userType: 'user', selectedUser: [...new Set(destinatari.utenti.map((u) => u.id))] };
      return passo('internal_notification', s.name || 'Notifica interna', { type: 'email', email });
    },
    rilettura: (mandato, riletto) => {
      if (mandato.attributes?.type === 'notification') {
        return stessiValori('type', 'notification.userType', 'notification.selectedUser', 'notification.assignedOwners')(mandato, riletto);
      }
      if (mandato.attributes?.type === 'email') {
        const percorsi = ['type', 'email.userType'];
        if (mandato.attributes?.email?.selectedUser !== undefined) percorsi.push('email.selectedUser');
        if (mandato.attributes?.email?.assignedOwners !== undefined) percorsi.push('email.assignedOwners');
        return stessiValori(...percorsi)(mandato, riletto);
      }
      return [];
    },
  },
  {
    // SMS da mandare a mano: crea un'azione manuale per l'utente, non parte da solo.
    // Golden: par-manual-sms.json (riletto, validate 200).
    spec: 'manual-sms',
    ghl: ['manual-sms'],
    requisiti: (s) => (testo(s.body) ? null : 'manual-sms senza "body": l\'operatore riceve un SMS da mandare senza testo.'),
    compila(s) {
      return passo('manual-sms', s.name || 'SMS manuale', { body: s.body });
    },
  },
  {
    // Chiamata in uscita che collega l'utente al contatto. Forma del golden par-call.json
    // (inviata da Ask AI; il workflow e' stato respinto per altri due step).
    spec: 'call',
    ghl: ['call'],
    messaggioAlContatto: true,
    requisiti: (s) =>
      !interoFra(s.timeout, 1, 600) ? 'call senza "timeout" (secondi, 1-600): la UI lo pretende (timeout_required).'
      : s.whisper !== undefined && typeof s.whisper !== 'string' ? 'call: "whisper" deve essere un testo.'
      : s.detectVoicemail !== undefined && typeof s.detectVoicemail !== 'boolean' ? 'call: "detectVoicemail" deve essere true o false.'
      : null,
    compila(s) {
      return passo('call', s.name || 'Chiamata', {
        timeout: s.timeout,
        whisper_message: s.whisper ?? '',
        disable_detect_voicemail: s.detectVoicemail === false,
        call_connect: true,
      });
    },
  },
  {
    // Messaggio vocale lasciato in segreteria. Ask AI lo scrive vuoto e il server lo
    // respinge ("Attachment is required."); la campagna dell'11/09 ha mostrato che
    // l'allegato vuole nome e url ("Name is required., URL is required.").
    spec: 'voicemail',
    ghl: ['voicemail'],
    messaggioAlContatto: true,
    requisiti: (s) =>
      !testo(s.audioUrl) ? 'voicemail senza "audioUrl": il server respinge lo step ("Attachment is required.").'
      : !/^https:\/\//.test(s.audioUrl) ? 'voicemail: "audioUrl" deve essere un url https del file audio.'
      : !testo(s.audioName) ? 'voicemail senza "audioName": l\'allegato vuole un nome ("Name is required.").'
      : null,
    compila(s) {
      return passo('voicemail', s.name || 'Messaggio vocale', { attachment: { name: s.audioName, url: s.audioUrl } });
    },
    rilettura: stessiValori('attachment'),
  },
  {
    // Golden: par-review_request.json (riletto; validate fermato dal calendario del
    // trigger di quel workflow, non dallo step).
    spec: 'review_request',
    ghl: ['review_request'],
    messaggioAlContatto: true,
    requisiti: (s) =>
      !CANALI_RECENSIONE.has(s.reviewType) ? `review_request senza "reviewType" valido (${[...CANALI_RECENSIONE].join(', ')}): il server risponde "Review Type has an invalid value".`
      : s.reviewLink !== undefined && !/^https:\/\//.test(String(s.reviewLink)) ? 'review_request: "reviewLink" deve essere un url https.'
      : null,
    compila(s) {
      return passo('review_request', s.name || 'Richiesta recensione', { review_type: s.reviewType, overrideReviewLink: s.reviewLink ?? '' });
    },
    rilettura: stessiValori('review_type'),
  },
  {
    // Golden: par-messenger.json (inviata; respinta per l'integrazione Facebook assente).
    spec: 'messenger',
    ghl: ['messenger'],
    messaggioAlContatto: true,
    requisiti: (s) => (testo(s.body) ? null : 'messenger senza "body": parte un messaggio vuoto.'),
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'una pagina Facebook');
      return passo('messenger', s.name || 'Messaggio Messenger', { body: s.body, template_id: '', attachments: [], urlAttachments: [] });
    },
  },
  {
    // Nessun golden: forma del catalogo Ask AI ({ body }), piena nella campagna 11/09.
    spec: 'instagram-dm',
    ghl: ['instagram-dm'],
    messaggioAlContatto: true,
    requisiti: (s) => (testo(s.body) ? null : 'instagram-dm senza "body": parte un messaggio vuoto.'),
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'un account Instagram');
      return passo('instagram-dm', s.name || 'DM Instagram', { body: s.body });
    },
  },
  {
    // Nessun golden: forma del catalogo Ask AI, piena nella campagna 11/09.
    spec: 'respond_on_comment',
    ghl: ['respond_on_comment'],
    messaggioAlContatto: true,
    requisiti: (s) =>
      !lista(s.replies) || !s.replies.every(testo) ? 'respond_on_comment senza "replies" (lista di testi): la UI la respinge (respond_comment_required).'
      : s.likeComment !== undefined && typeof s.likeComment !== 'boolean' ? 'respond_on_comment: "likeComment" deve essere true o false.'
      : null,
    compila(s, { ctx }) {
      notaIntegrazione(ctx, s, 'una pagina Facebook o un account Instagram (vale solo con un trigger sui commenti)');
      return passo('respond_on_comment', s.name || 'Risposta al commento', { commentResponse: s.replies, likeComment: s.likeComment ?? false });
    },
  },
  {
    // Golden: par-slack_message.json (inviata con tutti i campi vuoti, respinta:
    // "ID has an invalid value"). Con id scritti dallo spec il server risponde ancora
    // `ID has an invalid value "send_message_to_channel"` (prova-voce 23/09): l'insieme
    // degli id di azione non e' noto. La voce resta nel registro per dare un errore
    // esplicito invece di "tipo sconosciuto", e non compila finche' l'id non si cattura
    // da un'integrazione Slack vera.
    spec: 'slack_message',
    ghl: ['slack_message'],
    nota: 'bloccata: id azione Slack non verificato',
    requisiti: () => 'slack_message: id azione Slack non verificato (il server respinge ogni id provato: "ID has an invalid value"). '
      + 'La voce non si puo\' usare finche\' non lo catturiamo da un\'integrazione Slack vera; nel frattempo e\' una riga di checklist manuale.',
    compila(s, { r, ctx }) {
      return r.fail(`"${ctx.workflowName}", passo "${s.name || s.type}": slack_message: id azione Slack non verificato.`);
    },
  },
  {
    // Golden: par-ai_agent.json (inviata; respinta per un altro step). Gli strumenti
    // (`tools`) non si scrivono: la loro forma porta schemi interni che il compilatore
    // non sa produrre, e un agente senza strumenti e' la forma del catalogo.
    spec: 'ai_agent',
    ghl: ['ai_agent'],
    requisiti: (s) =>
      !testo(s.prompt) ? 'ai_agent senza "prompt": l\'agente non sa cosa fare.'
      : s.tools !== undefined ? 'ai_agent: "tools" non e\' ancora supportato dal compilatore; toglilo o aggiungi lo strumento a mano nella UI.'
      : s.outputFormat !== undefined && s.outputFormat !== 'text' ? 'ai_agent: "outputFormat" supporta solo "text" (l\'unico visto).'
      : null,
    compila(s, { ctx }) {
      ctx.manual.push(`"${ctx.workflowName}", passo "${s.name || s.type}": AI Agent, consuma crediti AI della location a ogni esecuzione.`);
      return passo('ai_agent', s.name || 'AI Agent', {
        type: 'ai_agent',
        prompt: s.prompt,
        outputFormat: 'text',
        outputDescription: s.outputDescription ?? '',
        model: s.model ?? 'gpt-6-luna',
        tools: [],
        memoryEnabled: false,
      });
    },
  },
  {
    // Golden: par-send_to_eliza.json (inviata; workflow respinto per altri step).
    spec: 'send_to_eliza',
    ghl: ['send_to_eliza'],
    senzaRequisiti: 'la forma di Ask AI e\' { sendToSpecificUser: false }: nessun campo dello spec. L\'invio a un utente preciso non e\' supportato.',
    compila(s, { r, ctx }) {
      if (s.user !== undefined || s.assignTo !== undefined) {
        return r.fail(`"${ctx.workflowName}", passo "${s.name || s.type}": send_to_eliza verso un utente preciso non e' supportato (forma mai vista).`);
      }
      notaIntegrazione(ctx, s, 'la piattaforma Eliza configurata');
      return passo('send_to_eliza', s.name || 'Invia a Eliza', { sendToSpecificUser: false });
    },
  },
  {
    // Golden: par-add_appointment_booking_ai_bot.json (inviata; respinta: "Calendar is
    // required.; Timeout Time is required."). Il compilatore aggiunge i due campi che
    // la classe UI pretende: calendar_id (risolto sull'inventario) e timeout_time.
    spec: 'add_appointment_booking_ai_bot',
    ghl: ['add_appointment_booking_ai_bot'],
    requisiti: (s) =>
      !testo(s.calendar) ? 'add_appointment_booking_ai_bot senza "calendar": "Calendar is required."'
      : !interoFra(s.timeout, 1, 10000) ? 'add_appointment_booking_ai_bot senza "timeout" intero positivo: "Timeout Time is required."'
      : !testo(s.firstMessage) ? 'add_appointment_booking_ai_bot senza "firstMessage": il default di Ask AI e\' in inglese.'
      : null,
    compila(s, { r, ctx }) {
      const calendario = r.calendar(s.calendar);
      if (!calendario) return null;
      notaIntegrazione(ctx, s, 'il bot Eliza per le prenotazioni');
      return passo('add_appointment_booking_ai_bot', s.name || 'Bot prenotazione AI', {
        send_first_message: true,
        type: 'add_appointment_booking_ai_bot',
        no_confirmation_message: false,
        send_success_message: testo(s.successMessage),
        first_message: s.firstMessage,
        success_message: s.successMessage ?? '',
        calendar_id: calendario.id,
        timeout_time: s.timeout,
      });
    },
    rilettura: stessiValori('calendar_id', 'timeout_time'),
  },
  {
    // IVR: forma della proposta Ask AI (par-ivr_say.json, formaAskAi). Vale solo in un
    // workflow con trigger di chiamata in arrivo.
    spec: 'ivr_say',
    ghl: ['ivr_say'],
    requisiti: (s) => requisitiSay(s, { obbligatorio: true }),
    compila(s) {
      return passo('ivr_say', s.name || 'IVR: messaggio', say(s));
    },
  },
  {
    // IVR: forma della proposta Ask AI (par-ivr_hangup.json).
    spec: 'ivr_hangup',
    ghl: ['ivr_hangup'],
    requisiti: (s) => requisitiSay(s, { obbligatorio: false }),
    compila(s) {
      return passo('ivr_hangup', s.name || 'IVR: chiudi chiamata', sayOpzionale(s, 'This is an automated message.'));
    },
  },
  {
    // IVR: forma della proposta Ask AI (par-ivr_collect_voicemail.json).
    spec: 'ivr_collect_voicemail',
    ghl: ['ivr_collect_voicemail'],
    requisiti: (s) =>
      s.maxLength !== undefined && !interoFra(s.maxLength, 1, 3600) ? 'ivr_collect_voicemail: "maxLength" (secondi) deve essere un intero fra 1 e 3600.'
      : s.timeout !== undefined && !interoFra(s.timeout, 1, 60) ? 'ivr_collect_voicemail: "timeout" (secondi) deve essere un intero fra 1 e 60.'
      : requisitiSay(s, { obbligatorio: false }),
    compila(s) {
      return passo('ivr_collect_voicemail', s.name || 'IVR: registra messaggio', {
        timeout: s.timeout ?? 5,
        maxLength: s.maxLength ?? 3600,
        playBeep: s.playBeep ?? true,
        ...sayOpzionale(s, 'Please record your message after the beep.'),
      });
    },
  },
  {
    // IVR: forma del catalogo Ask AI (nessun golden). Gli utenti da collegare si
    // risolvono in id sull'inventario; i numeri esterni (customNumbers) no: forma mai vista.
    spec: 'ivr_connect_call',
    ghl: ['ivr_connect_call'],
    requisiti: (s) =>
      !lista(s.connectTo) || !s.connectTo.every(testo) ? 'ivr_connect_call senza "connectTo" (lista di utenti): la UI la respinge (ivr_connect_number_required).'
      : s.timeout !== undefined && !interoFra(s.timeout, 1, 600) ? 'ivr_connect_call: "timeout" (secondi) deve essere un intero fra 1 e 600.'
      : s.timeLimit !== undefined && !interoFra(s.timeLimit, 1, 14400) ? 'ivr_connect_call: "timeLimit" (secondi) deve essere un intero fra 1 e 14400.'
      : null,
    compila(s, { r }) {
      const ids = s.connectTo.map((u) => r.user(u, { field: 'connectTo' }));
      if (ids.some((id) => !id)) return null;
      return passo('ivr_connect_call', s.name || 'IVR: collega chiamata', {
        timeout: s.timeout ?? 10,
        timeLimit: s.timeLimit ?? 3600,
        userId: '',
        users: ids,
        detectVoicemail: false,
        isSayPlayOn: false,
        sayPlayAttributes: { loop: 1, widgetType: 'say', message: 'This is an automated call from workflows', language: 'en-US', voice: 'woman', type: 'ivr_say' },
        customNumbers: [],
      });
    },
    rilettura: stessiValori('users'),
  },
  messengerInterattivo({ spec: 'fb_interactive_messenger', maxBottoni: 3, nomeUI: 'Facebook interactive messenger', integrazione: 'una pagina Facebook' }),
  messengerInterattivo({ spec: 'ig_interactive_messenger', maxBottoni: 2, nomeUI: 'Instagram interactive messenger', integrazione: 'un account Instagram' }),
  {
    // Conversation AI: il bot fa una domanda e la risposta sceglie il ramo. Forma: golden
    // par-conversation_ai (inviata; respinta "multipath-too-few-branches ... at least 2
    // required; Question is required.") e classe UI i3. Il compilatore scrive le due
    // uscite di default della classe (No Condition Met, Time Out), che bastano al
    // "at least 2", piu' i rami dello spec; e pretende question, channel e timeout.
    spec: 'conversation_ai',
    ghl: ['conversation_ai', 'transition'],
    messaggioAlContatto: true,
    rami: true,
    biforca: true,
    requisiti: (s) => {
      if (!testo(s.question)) return 'conversation_ai senza "question": il server risponde "Question is required."';
      if (!CANALI_AI[s.channel]) {
        return `conversation_ai senza "channel" fra ${Object.keys(CANALI_AI).join(', ')}: la UI lo pretende (validateChannel), il server risponde "ID is required., Name is required.".`;
      }
      if (!s.timeout || !Number.isInteger(s.timeout.value) || s.timeout.value < 1 || !['minutes', 'hours', 'days'].includes(s.timeout.unit)) {
        return 'conversation_ai senza "timeout" { value (intero >= 1), unit: minutes|hours|days }: quanto aspetta la risposta prima del ramo Time Out.';
      }
      return requisitiRami(s, {
        ammessiWhen: ['no_match', 'timeout'],
        proprio: (b, i) => {
          if (!testo(b.name) || !NOME_RAMO_AI.test(b.name.trim())) return `conversation_ai, ramo ${i}: "name" deve cominciare con una lettera e avere solo lettere, cifre e spazi (o "when": no_match / timeout).`;
          if (!testo(b.condition)) return `conversation_ai, ramo "${b.name}": manca "condition" (la risposta che porta qui).`;
          return null;
        },
      });
    },
    rilettura: riletturaMultiPath,
    compila(s, { ctx, path, compila }) {
      notaIntegrazione(ctx, s, 'Conversation AI attivo', 'il canale');
      const ibe = (name, condition) => uscita({ name, condition, conditionType: 'default', isPrimaryBranch: false, description: '', attributes: {} });
      const voci = [
        { uscita: ibe('No Condition Met', 'No Condition Met'), passi: ramoWhen(s, 'no_match')?.steps || [] },
        { uscita: ibe('Time Out', 'Bot times out'), passi: ramoWhen(s, 'timeout')?.steps || [] },
        ...ramiDi(s).filter((b) => b.when === undefined).map((b) => ({ uscita: ibe(b.name.trim(), b.condition), passi: b.steps })),
      ];
      const percorsi = percorsiDa(voci, path, compila);
      if (!percorsi) return null;
      const name = s.name || 'Conversation AI';
      return {
        ...passo('conversation_ai', name, {
          transitions: voci.map((v) => v.uscita.transizione),
          type: 'conversation_ai',
          name: 'Conversation AI',
          __name__: name,
          convertToMultipath: true,
          cat: 'multi-path',
          showAdvBotConfig: false,
          personality: s.personality ?? '',
          intent: s.intent ?? '',
          additionalInstructions: s.additionalInstructions ?? '',
          question: s.question,
          channel: { ...CANALI_AI[s.channel] },
          timeout: { value: s.timeout.value, type: s.timeout.unit },
          skipAction: true,
          botResponsesLimit: 5,
          aiReplyWaitTime: 10,
        }),
        cat: 'multi-path',
        convertToMultipath: true,
        percorsi,
      };
    },
  },
  {
    // IVR: raccoglie i tasti premuti e sceglie il ramo. Forma della classe UI w6 (save):
    // gli attributi del "say" + loop, timeout, numDigits, enableFinishOnKey, e con i rami
    // convertToMultipath true e le transizioni del multipath B4: "None" (default) e una
    // user-defined per scelta, con i tasti in `condition`. Vale solo con trigger
    // ivr_incoming_call (la UI la disabilita senza).
    spec: 'ivr_gather',
    ghl: ['ivr_gather', 'transition'],
    rami: true,
    biforca: true,
    requisiti: (s) => {
      const say = requisitiSay(s, { obbligatorio: true });
      if (say) return say;
      if (!Number.isInteger(s.numDigits) || s.numDigits < 1 || s.numDigits > 20) return 'ivr_gather senza "numDigits" intero fra 1 e 20: quanti tasti aspetta.';
      if (s.timeout !== undefined && !interoFra(s.timeout, 5, 60)) return 'ivr_gather: "timeout" (secondi) fra 5 e 60 (la UI non scende sotto 5).';
      const tasti = new Set();
      const errore = requisitiRami(s, {
        ammessiWhen: ['no_input'],
        proprio: (o, i) => {
          if (!testo(o.name) || o.name.trim().length > 50) return `ivr_gather, ramo ${i}: "name" obbligatorio, al massimo 50 caratteri (o "when": "no_input").`;
          if (typeof o.digits !== 'string' || !/^[0-9*#]+$/.test(o.digits) || o.digits.length > s.numDigits) return `ivr_gather, ramo "${o.name}": "digits" deve essere una stringa di tasti (0-9, *, #) lunga al massimo numDigits.`;
          if (tasti.has(o.digits)) return `ivr_gather: i tasti "${o.digits}" sono dichiarati due volte.`;
          tasti.add(o.digits);
          return null;
        },
      });
      if (errore) return errore;
      return tasti.size ? null : 'ivr_gather senza scelte ("branches" con "name" e "digits"): almeno una.';
    },
    rilettura: riletturaMultiPath,
    compila(s, { path, compila }) {
      const ibe = (name, condition, conditionType) => uscita({ name, condition, conditionType, isPrimaryBranch: false, description: '', attributes: {} });
      const voci = [
        { uscita: ibe('None', 'None', 'default'), passi: ramoWhen(s, 'no_input')?.steps || [] },
        ...ramiDi(s).filter((o) => o.when === undefined).map((o) => ({ uscita: ibe(o.name.trim(), o.digits, 'user-defined'), passi: o.steps })),
      ];
      const percorsi = percorsiDa(voci, path, compila);
      if (!percorsi) return null;
      const name = s.name || 'Gather input on call';
      return {
        ...passo('ivr_gather', name, {
          ...say(s),
          name,
          enableFinishOnKey: false,
          timeout: s.timeout ?? 5,
          numDigits: s.numDigits,
          cat: 'multi-path',
          transitions: voci.map((v) => v.uscita.transizione),
          convertToMultipath: true,
          type: 'ivr_gather',
        }),
        cat: 'multi-path',
        convertToMultipath: true,
        percorsi,
      };
    },
  },
];
