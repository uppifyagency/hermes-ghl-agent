/**
 * Il verdetto "voce fatta" di Ask AI. Il server deve conservare ogni valore non vuoto del candidato;
 * cio' che mette dove il candidato taceva e' una lezione. Nessun I/O.
 *
 * La regola, una sola, su ogni foglia confrontata (attributi e nome dei passi, nome e
 * schedule_config e filters dei trigger, tuple delle condizioni, nome del workflow, impostazioni):
 *   (a) candidato pieno: il server lo conserva dopo testoNormale, altrimenti contenuto-cambiato o
 *       contenuto-perso, qualunque sia la chiave. Codice eseguibile e filters richiedono identita'
 *       esatta. Su una chiave che nessun RUOLO conosce la differenza porta `lezioneCandidata`:
 *       rossa, finche' non entra in DERIVATI con la cattura.
 *   (b) candidato vuoto o assente: cio' che mette il server e' `deciso-dal-server` (lezione); se
 *       resta vuoto o segnaposto e' `vuoto-equivalente`, e un riferimento va in `daScegliere`.
 *   (c) eccezioni ad (a): solo DERIVATI; id, order e parent dei nodi li decide struttura().
 * (b) vale per le foglie scalari, non per il grafo ne' per le liste di condizioni: un arco messo
 * dal server dove il candidato taceva e' `struttura` (un ultimo passo con `next` verso il primo
 * nodo e' un ciclo), un elemento in piu' in una lista di condizioni e' `condizione-aggiunta`.
 * I destinatari precedono (a) e (b): un destinatario cambiato o non ammesso e' una perdita, uno
 * lasciato vuoto dal server e' da scegliere, l'utente di servizio vuole la marca.
 *
 * `confrontaSostanza(expected, readback, richiesta)` restituisce `{ esito, versione, differenze,
 * daScegliere }`; `esito` e' conforme, perdita, vuoto, senza-candidato, non-draft o
 * non-confrontabile. Ogni differenza dice `lato`: `confronto` (candidato contro server, quello
 * che legge `salvato`) o `server` (controlli sulla sola rilettura).
 */
import { createHash } from 'node:crypto';
import { filtriTrigger, vociAzioni, vociTrigger } from '../compile/registro.mjs';
import { passiSenzaPratica, triggerPortaOpportunita } from '../compile/trigger/contesto-opportunita.mjs';

const MARCA = '[[DA CONFERMARE';
const VUOTI = new Set(['', 'select']);
const DINAMICI = new Set(['opportunity_owner', 'contact_owner', 'assigned_user', 'enrolled_contacts', 'contact', 'account_owner']);
const STRUTTURALI = new Set(['if_else', 'goto', 'transition']);

/** @returns {'assente'|'vuoto'|'segnaposto'|'valore'} */
export function stato(v) {
  if (v === undefined) return 'assente';
  if (v === null || (typeof v === 'string' && VUOTI.has(v.trim()))) return 'vuoto';
  if (Array.isArray(v)) return v.every(x => ['vuoto', 'assente'].includes(stato(x))) ? 'vuoto' : v.some(x => typeof x === 'string' && x.includes(MARCA)) ? 'segnaposto' : 'valore';
  if (typeof v === 'object') return Object.keys(v).length ? 'valore' : 'vuoto';
  if (typeof v === 'string' && v.includes(MARCA)) return 'segnaposto';
  return 'valore';
}
const PIENO = v => ['valore', 'segnaposto'].includes(stato(v));

/** contact_changed con has-changed guarda il cambio, non un valore: GHL lo scrive e lo rilegge vuoto. */
const condizioneCompleta = (tipo, c) => PIENO(c.value) || (tipo === 'contact_changed' && c.operator === 'has-changed' && PIENO(c.field));

/**
 * La normalizzazione di testo dichiarata, l'unica: spazi; una lista di scalari vale come insieme
 * ordinato; numero e stringa uguali. Solo in un campo HTML href e src restano nel testo e si tolgono
 * i tag veri e &nbsp;.
 */
export const testoNormale = (v, { html = false } = {}) => {
  const t = String(Array.isArray(v) ? [...v].map(String).sort().join('\u0000') : v);
  // I tag si tolgono solo da un campo HTML, e solo un tag vero: in un SMS o nel codice "a<b && c>d" e' testo.
  const senzaTag = html ? t.replace(/<[^<>]*?\b(?:href|src)\s*=\s*["']([^"']*)["'][^<>]*>/gi, ' $1 ').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ').replace(/&nbsp;/g, ' ') : t;
  return senzaTag.replace(/\s+/g, ' ').trim();
};
const campoHtml = f => /(^|\.)html$/.test(f.percorso) || (f.tipo === 'email' && /(^|\.)body$/.test(f.percorso));
const fuoriMarca = t => String(t).replace(/\[\[DA CONFERMARE[^\]]*\]\]/g, '[[]]').replace(/\s+/g, ' ').trim();

/**
 * Le sole eccezioni alla regola (a): campi che GHL ricalcola da altri campi. Ogni riga porta la
 * cattura che lo prova. Una normalizzazione nuova su un valore chiesto e' rossa con una riga
 * `lezione-candidata` nel referto finche' non entra qui con la sua prova.
 * Gli id dei nodi, `order` e `parent` li decide struttura(), non le foglie.
 * `da`/`a`, quando ci sono, limitano la riga alla direzione osservata nella cattura.
 */
export const DERIVATI = Object.freeze([
  { id: 'wait-loopIdentified', elemento: 'azione', tipo: /^wait$/, percorso: /^loopIdentified$/, da: true, a: false,
    prova: 'oak-street-bakery AI-bisR/15 (09.1): candidato true, server false; nessun ciclo nel grafo' },
  { id: 'id-condizione', elemento: 'trigger', percorso: /^conditions\[\d+\]\.id$/,
    prova: 'harbor-bistro AI1R/01 (01.3): id della condizione rigenerato dal server, field/operator/value uguali' },
  { id: 'titolo-condizione', elemento: 'trigger', percorso: /^conditions\[\d+\]\.title$/,
    prova: 'harbor-bistro AI1R/12 (07.4): "[[DA CONFERMARE..." -> "Opportunity date field", l\'etichetta GHL del field; il giro 1 aveva gia\' quella' },
]);

/** Ruolo di un campo: serve ai destinatari, ai riferimenti da scegliere e ai corpi, non al verdetto. */
export const RUOLI = Object.freeze([
  { ruolo: 'destinatario', elemento: 'azione', chiave: /^(selectedUsers?|assignedTo|assignedOwners|assigned_to|users?|user_list|userIds?|user_id|emailRecipients|recipients?|toUserIds?|ownerId|to)$/ },
  { ruolo: 'modo-destinatario', elemento: 'azione', chiave: /^(userType|assignToUserType|ownerType|sendTo)$/ },
  { ruolo: 'condizione', elemento: 'azione', chiave: /^(condition(Type|SubType|Operator|Value)|operator|field)$/ },
  { ruolo: 'testo', elemento: 'azione', chiave: /^(body|html|subject|message|title|text|content|description)$/ },
  { ruolo: 'riferimento', elemento: 'azione', chiave: /^(tags|pipelineId|pipelineStageId|calendar_id|calendarId|formId|targetNodeId|customFieldId|templateId|workflowId|associatedObject|key|value)$/ },
  { ruolo: 'condizione', elemento: 'trigger', chiave: /^(field|operator|type)$/ },
  { ruolo: 'riferimento', elemento: 'trigger', chiave: /^value$/ },
]);

export function ruoloDi({ elemento, percorso }) {
  const chiave = percorso.split('.').filter(p => !/^\d+$/.test(p)).at(-1)?.replace(/\[\d+\]$/, '') ?? '';
  return RUOLI.find(r => r.elemento === elemento && r.chiave.test(chiave))?.ruolo ?? 'altro';
}

/**
 * Le regole, nell'ordine. Le righe 4-6 coprono tutte le coppie pieno/vacante: la tabella e' chiusa
 * senza una riga finale che assolve. 2 e 3 sono il vincolo dell'operatore sui destinatari (casi 1 e 2).
 */
export const REGOLE = Object.freeze([
  { id: 'vuoto-equivalente', classe: 'normalizzazione', da: 'vacante', a: 'vacante' },
  { id: 'destinatario-da-scegliere', classe: 'da-scegliere', ruoli: ['destinatario'], da: 'pieno', a: 'vacante' },
  { id: 'destinatario-non-chiesto', classe: 'perdita', ruoli: ['destinatario', 'modo-destinatario'], da: 'vacante', a: 'pieno' },
  { id: 'stessa-sostanza', classe: 'normalizzazione', da: 'pieno', a: 'pieno', quando: 'stessoTesto' },
  { id: 'contenuto-cambiato', classe: 'perdita', da: 'pieno', a: 'pieno' },
  { id: 'contenuto-perso', classe: 'perdita', da: 'pieno', a: 'vacante' },
  { id: 'deciso-dal-server', classe: 'aggiunta', da: 'vacante', a: 'pieno' },
]);

function classifica(f) {
  if (f.categoriaCambiata) {
    const destinatarioSelect = f.ruolo === 'destinatario' && typeof f.candidato === 'string' && PIENO(f.candidato)
      && Array.isArray(f.server) && f.server.length === 1 && f.server[0] === 'select';
    if (!destinatarioSelect) return { ...f, classe: 'perdita', regola: 'categoria-cambiata',
      ...(f.ruolo === 'altro' ? { lezioneCandidata: true } : {}) };
  }
  const der = DERIVATI.find(d => d.elemento === f.elemento && (!d.tipo || d.tipo.test(f.tipo ?? '')) && d.percorso.test(f.percorso) && (!('da' in d) || (f.candidato === d.da && f.server === d.a)));
  if (der && PIENO(f.candidato)) return { ...f, classe: 'normalizzazione', regola: `derivato:${der.id}` };
  // Etichetta (name o title) che cambia solo dentro la marca, con la marca su entrambi i lati: nota per il revisore.
  if (/(^|\.)(name|title)$/.test(f.percorso) && [f.candidato, f.server].every(x => typeof x === 'string' && x.includes(MARCA)) && fuoriMarca(f.candidato) === fuoriMarca(f.server))
    return { ...f, classe: 'normalizzazione', regola: 'etichetta-marcata' };
  const da = PIENO(f.candidato) ? 'pieno' : 'vacante', a = PIENO(f.server) ? 'pieno' : 'vacante';
  const html = campoHtml(f);
  const letterale = (f.elemento === 'azione' && f.tipo === 'custom_code' && f.percorso === 'code')
    || (f.elemento === 'trigger' && /^filters(?:$|\.|\[)/.test(f.percorso));
  for (const r of REGOLE) {
    if (r.ruoli && !r.ruoli.includes(f.ruolo)) continue;
    if (r.da !== da || r.a !== a) continue;
    if (r.quando && (letterale ? JSON.stringify(f.candidato) !== JSON.stringify(f.server) : testoNormale(f.candidato, { html }) !== testoNormale(f.server, { html }))) continue;
    // Un cambio su una chiave che nessun ruolo conosce e' forse una normalizzazione nuova di GHL.
    const candidata = r.classe === 'perdita' && f.ruolo === 'altro' && !r.ruoli;
    return { ...f, classe: r.classe, regola: r.id, ...(candidata ? { lezioneCandidata: true } : {}) };
  }
  throw new Error(`REGOLE non copre ${da}->${a}`);
}

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
const scalareLista = v => Array.isArray(v) && v.every(x => x === null || typeof x !== 'object');
const categoria = v => v === undefined || v === null ? null : Array.isArray(v) ? 'lista' : isObj(v) ? 'oggetto' : 'scalare';

function foglie(c, s, percorso, out) {
  if (categoria(c) !== null && categoria(s) !== null && categoria(c) !== categoria(s)) {
    out.push({ percorso, candidato: c, server: s, categoriaCambiata: true });
    return out;
  }
  if (isObj(c) || isObj(s)) {
    const cc = isObj(c) ? c : {}, ss = isObj(s) ? s : {};
    for (const k of new Set([...Object.keys(cc), ...Object.keys(ss)])) foglie(cc[k], ss[k], percorso ? `${percorso}.${k}` : k, out);
    return out;
  }
  // Si scende in una lista solo se nessun lato e' uno scalare: "id" contro ["select"] e' una foglia sola.
  const scalare = v => v !== undefined && v !== null && typeof v !== 'object';
  if ((Array.isArray(c) || Array.isArray(s)) && !scalare(c) && !scalare(s) && !(scalareLista(c ?? []) && scalareLista(s ?? []))) {
    const cc = Array.isArray(c) ? c : [], ss = Array.isArray(s) ? s : [];
    for (let i = 0; i < Math.max(cc.length, ss.length); i++) foglie(cc[i], ss[i], `${percorso}[${i}]`, out);
    return out;
  }
  if (JSON.stringify(c) !== JSON.stringify(s)) out.push({ percorso, candidato: c, server: s });
  return out;
}
function tutte(v, percorso, out) {
  if (isObj(v)) { for (const [k, x] of Object.entries(v)) tutte(x, percorso ? `${percorso}.${k}` : k, out); return out; }
  if (Array.isArray(v) && !scalareLista(v)) { v.forEach((x, i) => tutte(x, `${percorso}[${i}]`, out)); return out; }
  out.push({ percorso, valore: v });
  return out;
}

// Un nodo dentro un ramo puo' avere parent = parentKey nel candidato e l'id del ramo sul server.
const branchNode = node => node?.type === 'transition' || ['branch-yes', 'branch-no'].includes(node?.nodeType);
const nextIds = node => Array.isArray(node?.next) ? node.next : node?.next === undefined || node?.next === null ? [] : [node.next];
function branchOwnerPath(id, nodes) {
  const graph = new Map(nodes.map(node => [node.id, node]));
  if (graph.size !== nodes.length || nodes.some(node => typeof node.id !== 'string' || !node.id)) return null;
  const seen = new Set(); const path = []; let node = graph.get(id); let owner = null;
  while (node) {
    if (seen.has(node.id)) return null;
    seen.add(node.id); path.push(node.id);
    if (node.parentKey === undefined) return owner && !branchNode(node) ? { owner, path } : null;
    const previous = graph.get(node.parentKey);
    if (!previous || nextIds(previous).filter(next => next === node.id).length !== 1) return null;
    if (branchNode(node)) {
      if (node.parent !== previous.id) return null;
      if (node.type === 'transition') {
        if (previous.type !== 'wait' || !Array.isArray(previous.attributes?.transitions)
          || previous.attributes.transitions.filter(t => t.id === node.id).length !== 1) return null;
      } else {
        if (node.type !== 'if_else' || previous.type !== 'if_else' || previous.nodeType !== 'condition-node'
          || !Array.isArray(previous.attributes?.branches)) return null;
        const declared = previous.attributes.branches.filter(b => b.id === node.id).length;
        if (node.nodeType === 'branch-yes' ? declared !== 1 : declared !== 0 || node.attributes?.else !== true) return null;
      }
      owner ??= node.id;
    }
    node = previous;
  }
  return null;
}
function equivalentBranchParent(action, actual, actions, templates) {
  if (branchNode(action) || branchNode(actual) || !action.parentKey || action.parent !== action.parentKey
    || actual.parentKey !== action.parentKey) return false;
  const e = branchOwnerPath(action.id, actions), a = branchOwnerPath(actual.id, templates);
  return e !== null && a !== null && actual.parent === e.owner && a.owner === e.owner
    && e.path.length === a.path.length && e.path.every((id, i) => id === a.path[i]);
}

function struttura(expected, readback, out) {
  const azioni = expected.actions ?? [], tpl = readback.templates ?? [];
  if (azioni.length !== tpl.length) out.push({ elemento: 'workflow', classe: 'perdita', regola: 'numero-azioni', percorso: 'templates.length', candidato: azioni.length, server: tpl.length, lato: 'confronto' });
  azioni.forEach((a, i) => {
    const b = tpl[i];
    if (!b) return;
    // Il grafo e' sostanza anche dove il candidato tace: un `next` messo dal server su un ultimo passo e' un ciclo.
    // La premessa (b) vale per le foglie degli attributi, non per gli archi.
    for (const k of ['id', 'type', 'next', 'parentKey', 'sibling', 'nodeType']) {
      const vuotoA = a[k] === undefined || a[k] === null || (Array.isArray(a[k]) && !a[k].length);
      const vuotoB = b[k] === undefined || b[k] === null || (Array.isArray(b[k]) && !b[k].length);
      if (vuotoA && vuotoB) continue;
      if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) out.push({ elemento: 'azione', indice: i, tipo: a.type, classe: 'perdita', regola: 'struttura', percorso: k, candidato: a[k], server: b[k], lato: 'confronto' });
    }
    if (a.parent !== undefined && a.parent !== b.parent && !equivalentBranchParent(a, b, azioni, tpl)) out.push({ elemento: 'azione', indice: i, tipo: a.type, classe: 'perdita', regola: 'struttura', percorso: 'parent', candidato: a.parent, server: b.parent, lato: 'confronto' });
  });
}

/**
 * Condizioni del trigger come multinsieme di tuple {field, operator, value}: due condizioni sullo
 * stesso field restano due. Una tupla del candidato senza gemella sul server e' una perdita.
 */
const valoreUguale = (x, y) => (!PIENO(x) && !PIENO(y)) || (PIENO(x) && PIENO(y) && testoNormale(x) === testoNormale(y));
function condizioni(t, s, out) {
  const cand = (t.conditions ?? []).map((c, i) => ({ c, i })), srv = (s.conditions ?? []).map((c, i) => ({ c, i }));
  const coppie = [];
  const accoppia = pred => { for (const x of [...cand]) { const j = srv.findIndex(y => pred(x.c, y.c)); if (j < 0) continue; coppie.push([x, srv.splice(j, 1)[0]]); cand.splice(cand.indexOf(x), 1); } };
  accoppia((x, y) => x.field === y.field && x.operator === y.operator && valoreUguale(x.value, y.value));
  accoppia((x, y) => x.field === y.field && x.operator === y.operator && !PIENO(x.value));
  for (const { c } of cand) out.push({ elemento: 'trigger', tipo: t.type, classe: 'perdita', regola: 'condizione-persa', percorso: `conditions{${c.field} ${c.operator}}`, candidato: { field: c.field, operator: c.operator, value: c.value }, server: undefined, lato: 'confronto' });
  // Una condizione intera in piu' sul server cambia chi entra: perdita, non lezione. Se GHL ne aggiunge
  // davvero una da solo, entra in DERIVATI con la sua cattura.
  for (const { c } of srv) out.push({ elemento: 'trigger', tipo: t.type, classe: 'perdita', regola: 'condizione-aggiunta', percorso: `conditions{${c.field} ${c.operator}}`, candidato: undefined, server: { field: c.field, operator: c.operator, value: c.value }, lato: 'confronto' });
  for (const [x, y] of coppie) for (const f of foglie(x.c, y.c, `conditions[${x.i}]`, [])) {
    const percorso = f.percorso.replace(/^conditions\[\d+\]/, `conditions[${x.i}]`);
    out.push({ ...classifica({ ...f, percorso, elemento: 'trigger', tipo: t.type, ruolo: ruoloDi({ elemento: 'trigger', percorso }) }), lato: 'confronto' });
  }
}

/** Le differenze fra un trigger chiesto e uno riletto dello stesso tipo. */
function differenzeTrigger(t, s) {
  const out = [];
  condizioni(t, s, out);
  for (const f of foglie(t.filters, s.filters, 'filters', [])) {
    const d = classifica({ ...f, elemento: 'trigger', tipo: t.type, ruolo: 'condizione' });
    out.push({ ...d, ...(d.classe === 'aggiunta' ? { classe: 'perdita', regola: 'filtro-aggiunto' } : {}), lato: 'confronto' });
  }
  for (const k of ['name', 'schedule_config']) if (t[k] !== undefined) for (const f of foglie({ [k]: t[k] }, { [k]: s[k] }, '', [])) out.push({ ...classifica({ ...f, elemento: 'trigger', tipo: t.type, ruolo: 'altro' }), lato: 'confronto' });
  return out;
}

/**
 * Ogni trigger chiesto con la sua copia sul server. GHL li rilegge in un ordine suo, quindi due dello
 * stesso tipo si riconoscono dall'id, che un ramo puo' citare, o dal contenuto: il candidato di una
 * voce nuova non ha id. Fra i gemelli senza id si cerca l'abbinamento senza perdite, e se esiste si
 * trova: `cerca` sposta una coppia gia' fatta quando serve la sua copia. Chi resta va in ordine.
 */
function trigger(chiesti, letti, out) {
  const differenze = chiesti.map(t => letti.map(s => (s.type === t.type ? differenzeTrigger(t, s) : null)));
  const uguali = (i, j) => differenze[i][j]?.every(d => d.classe !== 'perdita');
  const chiestoDi = new Map();
  const assegnati = () => new Set(chiestoDi.values());
  chiesti.forEach((t, i) => {
    const j = letti.findIndex((s, k) => t.id && s.id === t.id && s.type === t.type && !chiestoDi.has(k));
    if (j >= 0) chiestoDi.set(j, i);
  });
  const conId = new Set(chiestoDi.keys());
  const cerca = (i, visti) => letti.some((_, j) => {
    if (conId.has(j) || visti.has(j) || !uguali(i, j)) return false;
    visti.add(j);
    if (chiestoDi.has(j) && !cerca(chiestoDi.get(j), visti)) return false;
    chiestoDi.set(j, i);
    return true;
  });
  chiesti.forEach((_, i) => { if (!assegnati().has(i)) cerca(i, new Set()); });
  chiesti.forEach((_, i) => {
    const j = assegnati().has(i) ? -1 : letti.findIndex((_s, k) => differenze[i][k] && !chiestoDi.has(k));
    if (j >= 0) chiestoDi.set(j, i);
  });
  const copiaDi = new Map([...chiestoDi].map(([j, i]) => [i, j]));
  chiesti.forEach((t, i) => out.push(...(copiaDi.has(i) ? differenze[i][copiaDi.get(i)]
    : [{ elemento: 'trigger', tipo: t.type, classe: 'perdita', regola: 'trigger-assente', percorso: 'type', candidato: t.type, server: undefined, lato: 'confronto' }])));
  letti.forEach((s, j) => { if (!chiestoDi.has(j)) out.push({ elemento: 'trigger', tipo: s.type, classe: 'perdita', regola: 'trigger-non-chiesto', percorso: 'type', candidato: undefined, server: s.type, lato: 'confronto' }); });
}

/**
 * Il corpo di un messaggio al contatto: vuoto sul server e' una perdita, anche se il candidato lo
 * lasciava vuoto. Le chiavi sono quelle che `compila` scrive per il campo che `requisiti` pretende;
 * ogni tipo `messaggioAlContatto` del registro sta qui o in ESENZIONI_CORPI
 * (tests/askai-sostanza-registro.test.mjs).
 */
export const CORPI = Object.freeze({
  sms: ['body'], email: ['subject', 'html'], messenger: ['body'], 'instagram-dm': ['body'],
  respond_on_comment: ['commentResponse'], voicemail: ['attachment'],
  fb_interactive_messenger: ['message'], ig_interactive_messenger: ['message'], conversation_ai: ['question'],
});
/** Messaggi al contatto senza un testo nel passo. */
export const ESENZIONI_CORPI = Object.freeze({
  call: 'una chiamata: whisper_message lo sente il rappresentante, al contatto non arriva testo',
  review_request: 'il testo della richiesta viene dalle impostazioni recensioni della location; il passo porta solo review_type',
});
/**
 * Passi che senza almeno uno di questi campi non fanno niente: vuoti o assenti su candidato e server
 * sono da scegliere. Si guardano anche le chiavi assenti, che tutte() non vede (accademia 03, passo 5:
 * notifica senza title, body ne' destinatario).
 */
export const CONTENUTI = Object.freeze({ custom_code: ['code'], update_contact_field: ['fields'], internal_notification: ['title', 'body', 'subject', 'html'] });
/** Passi che senza almeno uno di questi campi non arrivano a nessuno. userType "all" e' un destinatario. */
export const DESTINATARI_ATTESI = Object.freeze({ internal_notification: ['selectedUser', 'assignedOwners'], 'task-notification': ['assignedTo'] });
// Una notifica interna tiene testo e destinatario nella variante: attributes[attributes.type].
const inVariante = (b, k) => {
  const v = b.type === 'internal_notification' ? b.attributes?.type : null;
  return { percorso: v ? `${v}.${k}` : k, valore: (v ? b.attributes?.[v] : b.attributes)?.[k] };
};

/**
 * Elementi interi in piu' sul server dentro una lista di condizioni di un ramo (branches, segments,
 * conditions): un AND o un OR aggiunto cambia chi passa dal ramo. La premessa (b) vale per le foglie
 * vuote del candidato, non per elementi che il candidato non aveva.
 */
const LISTE_CONDIZIONI = /(^|\.)(branches|segments|conditions)$/;
function condizioniAggiunte(c, s, percorso, out) {
  if (isObj(c) && isObj(s)) { for (const k of Object.keys(s)) condizioniAggiunte(c[k], s[k], percorso ? `${percorso}.${k}` : k, out); return out; }
  if (Array.isArray(s) && LISTE_CONDIZIONI.test(percorso) && s.some(isObj)) {
    const cc = Array.isArray(c) ? c : [];
    s.forEach((x, i) => i < cc.length ? condizioniAggiunte(cc[i], x, `${percorso}[${i}]`, out) : out.push({ percorso: `${percorso}[${i}]`, server: x }));
  }
  return out;
}

/**
 * Requisiti del registro applicati alla rilettura. Due famiglie, entrambe lette dal compilatore:
 * - un trigger la cui voce ha `requisiti` vuole il suo filtro (`filtriTrigger()`): la condizione
 *   sul `field` che `compila` scrive, piena. Senza field nel registro basta una condizione piena.
 *   Una condizione piena qualsiasi non basta: GHL mette sempre contactMode su customer_appointment
 *   (oak-street-bakery AI-bisR 03).
 * - un passo che agisce sulla pratica vuole la pratica in contesto, sul grafo come per il
 *   compilatore (`passiSenzaPratica`): dal trigger o dal ramo "Opportunity Found" di un Find. Una
 *   pratica appena creata non e' quella che l'update seleziona. Senza, GHL prende l'ultima
 *   pratica del contatto.
 */
let REQ;
function requisitiRegistro() {
  if (REQ) return REQ;
  const kindDi = new Map(vociTrigger().flatMap(v => (v.ghl ?? []).map(g => [g, v.kind])));
  const suPratica = new Set(vociAzioni().filter(v => ['update_opportunity', 'update_opportunity_field', 'assign_opportunity'].includes(v.spec)).flatMap(v => v.ghl.map(g => g.split(':')[0])));
  return (REQ = { filtro: filtriTrigger(), kindDi, suPratica });
}

/** I passi non strutturali, con contenuto, predecessore e id del giro per provare una sostituzione. */
export function passiDi(expected) {
  const azioni = expected?.actions ?? [];
  const ids = azioni.map(a => a.id);
  return azioni.filter(a => !STRUTTURALI.has(a.type)).map(a => ({
    id: a.id, name: a.name ?? null, type: a.type,
    predecessore: azioni.find(p => nextIds(p).includes(a.id))?.id ?? null, idsDelGiro: ids,
    contenuto: structuredClone(a),
  }));
}

/** Per probe e test senza voce. Esplicita e cercabile; il percorso vivo non la passa mai. */
export const SENZA_RICHIESTA = Object.freeze({ sonda: true, destinatariAmmessi: null, servizio: null, passiVisti: Object.freeze([]) });

const sha = v => createHash('sha256').update(JSON.stringify(v, (k, x) => x instanceof RegExp ? x.source : x instanceof Map ? [...x] : x instanceof Set ? [...x].sort() : x)).digest('hex').slice(0, 8);
const REVISIONE_CONFRONTO = 6;
// La revisione copre i cambi di semantica; l'impronta include le tabelle derivate dal registro.
export const VERSIONE_CONFRONTO = `sostanza-v${REVISIONE_CONFRONTO}-${sha([DERIVATI, RUOLI, REGOLE, CORPI, CONTENUTI, DESTINATARI_ATTESI, requisitiRegistro()])}`;

/** I testi delle pendenze non soddisfatte di una finalizzazione grezza (requirements) o del giornale (pendenze). */
export const pendenzeAperteDa = f => [
  ...(f?.requirements ?? []).filter(r => !['satisfied', 'already_satisfied'].includes(r.disposition)).map(r => `${r.sourceText ?? ''} ${r.reason ?? ''}`),
  ...(f?.pendenze ?? []).map(p => `${p.testo ?? ''} ${p.motivo ?? ''}`),
];
const parole = t => new Set(String(t ?? '').replace(/\[\[DA CONFERMARE[^\]]*\]\]/g, ' ').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').split(/[^a-z0-9]+/).filter(w => w.length >= 4));
/** Un passo tolto e' dichiarato se una pendenza aperta ne nomina almeno due parole (nome fuori dalla marca, ultima parola del tipo). */
const dichiarato = (v, pendenze) => {
  const n = [...new Set([...parole(v.name), String(v.type).split(/[_-]/).at(-1).toLowerCase()])];
  return pendenze.some(p => { const w = parole(p); return n.filter(x => w.has(x)).length >= 2; });
};

const IDENTITA_E_GRAFO = new Set(['id', 'order', 'parent', 'parentKey', 'next', 'sibling', 'nodeType']);
function stessoContenutoPasso(visto, nuovo) {
  const prima = visto.contenuto;
  if (!isObj(prima) || prima.id !== visto.id || prima.type !== visto.type || nuovo?.type !== visto.type
    || !isObj(prima.attributes) || !isObj(nuovo.attributes)) return false;
  if (condizioniAggiunte(prima.attributes, nuovo.attributes, '', []).length) return false;
  const campi = passo => Object.fromEntries(Object.entries(passo).filter(([k]) => k !== 'attributes' && !IDENTITA_E_GRAFO.has(k)));
  const differenze = [...foglie(prima.attributes, nuovo.attributes, '', []), ...foglie(campi(prima), campi(nuovo), '', [])];
  return differenze.every(f => classifica({ ...f, elemento: 'azione', tipo: visto.type, ruolo: ruoloDi({ elemento: 'azione', percorso: f.percorso }) }).classe !== 'perdita');
}

/**
 * @param {{actions?: object[], triggers?: object[], name?: string, settings?: object}|null} expected
 * @param {object} readback  forma di adattaReadbackAskai
 * @param {{ destinatariAmmessi: string[]|null, servizio: string|null, passiVisti: object[], sonda?: true }} richiesta
 */
export function confrontaSostanza(expected, readback, richiesta) {
  if (!richiesta || !('servizio' in richiesta) || !Array.isArray(richiesta.passiVisti))
    throw new Error('confrontaSostanza: richiesta { destinatariAmmessi, servizio, passiVisti } obbligatoria');
  if (!Array.isArray(richiesta.destinatariAmmessi) && richiesta.sonda !== true)
    throw new Error('confrontaSostanza: destinatariAmmessi obbligatori sul percorso vivo (user_map + GHL_USER_ID + utenti risolti)');
  const base = { versione: VERSIONE_CONFRONTO, differenze: [], daScegliere: [] };
  if (readback.status !== 'draft') return { ...base, esito: 'non-draft' };
  // Una rilettura riassunta (solo steps e stepTypes) non si confronta: niente "N -> 0" finto.
  if (!Array.isArray(readback.templates)) return { ...base, esito: 'non-confrontabile' };
  const tpl = readback.templates;
  if (!(expected?.actions ?? []).length) return { ...base, esito: tpl.length ? 'senza-candidato' : 'vuoto' };
  const differenze = [];
  struttura(expected, readback, differenze);
  expected.actions.forEach((a, i) => {
    const b = tpl[i];
    if (!b || b.type !== a.type) return;
    const aggiunte = condizioniAggiunte(a.attributes ?? {}, b.attributes ?? {}, '', []);
    for (const x of aggiunte) differenze.push({ elemento: 'azione', indice: i, tipo: a.type, percorso: x.percorso, classe: 'perdita', regola: 'condizione-aggiunta', candidato: undefined, server: x.server, ruolo: 'condizione', lato: 'confronto' });
    for (const f of foglie(a.attributes ?? {}, b.attributes ?? {}, '', [])) {
      if (aggiunte.some(x => f.percorso === x.percorso || f.percorso.startsWith(`${x.percorso}.`) || f.percorso.startsWith(`${x.percorso}[`))) continue;
      differenze.push({ ...classifica({ ...f, elemento: 'azione', indice: i, tipo: a.type, ruolo: ruoloDi({ elemento: 'azione', percorso: f.percorso }) }), lato: 'confronto' });
    }
    if (a.name !== undefined && a.name !== b.name) differenze.push({ ...classifica({ elemento: 'azione', indice: i, tipo: a.type, percorso: 'name', candidato: a.name, server: b.name, ruolo: 'altro' }), lato: 'confronto' });
  });
  trigger(expected.triggers ?? [], readback.triggers ?? [], differenze);
  if (expected.name !== undefined && expected.name !== readback.name) differenze.push({ ...classifica({ elemento: 'workflow', percorso: 'name', candidato: expected.name, server: readback.name, ruolo: 'altro' }), lato: 'confronto' });
  for (const f of foglie(expected.settings ?? {}, readback.settings ?? {}, '', [])) differenze.push({ ...classifica({ ...f, elemento: 'impostazioni', ruolo: 'altro' }), lato: 'confronto' });

  // Solo server: destinatari (tre casi dell'operatore), riferimenti vuoti, corpi, requisiti del registro, passi tolti.
  const daScegliere = [];
  const ammessi = richiesta.destinatariAmmessi;
  tpl.forEach((b, i) => {
    const campi = tutte(b.attributes ?? {}, '', []).map(f => ({ ...f, ruolo: ruoloDi({ elemento: 'azione', percorso: f.percorso }) }));
    const marcato = campi.some(f => f.ruolo === 'testo' && typeof f.valore === 'string' && f.valore.includes(MARCA)) || String(b.name ?? '').includes(MARCA);
    for (const f of campi) {
      const st = stato(f.valore);
      if (['destinatario', 'riferimento'].includes(f.ruolo) && st === 'vuoto') daScegliere.push({ elemento: 'azione', indice: i, tipo: b.type, percorso: f.percorso, ruolo: f.ruolo, regola: 'vuoto-sul-server' });
      if (f.ruolo !== 'destinatario' || st !== 'valore') continue;
      const ids = (Array.isArray(f.valore) ? f.valore : [f.valore]).map(String).filter(x => !DINAMICI.has(x));
      if (ammessi) for (const id of ids) if (id !== richiesta.servizio && !ammessi.includes(id)) differenze.push({ elemento: 'azione', indice: i, tipo: b.type, percorso: f.percorso, classe: 'perdita', regola: 'destinatario-non-ammesso', candidato: null, server: id, ruolo: 'destinatario', lato: 'server' });
      if (richiesta.servizio && ids.includes(richiesta.servizio) && !marcato) differenze.push({ elemento: 'azione', indice: i, tipo: b.type, percorso: f.percorso, classe: 'perdita', regola: 'provvisorio-senza-marca', candidato: null, server: richiesta.servizio, ruolo: 'destinatario', lato: 'server' });
    }
    for (const k of CORPI[b.type] ?? []) if (!PIENO(b.attributes?.[k]) && !differenze.some(d => d.classe === 'perdita' && d.indice === i && d.percorso === k))
      differenze.push({ elemento: 'azione', indice: i, tipo: b.type, percorso: k, classe: 'perdita', regola: 'messaggio-vuoto', candidato: expected.actions[i]?.attributes?.[k], server: b.attributes?.[k], ruolo: 'testo', lato: 'server' });
    const destinatari = (DESTINATARI_ATTESI[b.type] ?? []).map(k => inVariante(b, k));
    if (destinatari.length && inVariante(b, 'userType').valore !== 'all' && !destinatari.some(f => PIENO(f.valore))
      && ![...daScegliere, ...differenze].some(d => d.indice === i && d.ruolo === 'destinatario'))
      daScegliere.push({ elemento: 'azione', indice: i, tipo: b.type, percorso: destinatari.map(f => f.percorso).join('/'), ruolo: 'destinatario', regola: 'destinatario-assente', motivo: `il passo ${b.type} non ha destinatario` });
    const contenuti = (CONTENUTI[b.type] ?? []).map(k => inVariante(b, k));
    if (contenuti.length && !contenuti.some(f => PIENO(f.valore)) && !differenze.some(d => d.classe === 'perdita' && d.indice === i && contenuti.some(f => f.percorso === d.percorso)))
      daScegliere.push({ elemento: 'azione', indice: i, tipo: b.type, percorso: contenuti.map(f => f.percorso).join('/'), ruolo: 'testo', regola: 'contenuto-vuoto', motivo: `il passo ${b.type} senza ${contenuti.map(f => f.percorso).join(' ne\' ')} non fa niente` });
  });
  for (const s of readback.triggers ?? []) for (const c of s.conditions ?? []) if (stato(c.value) === 'vuoto' && !condizioneCompleta(s.type, c)) daScegliere.push({ elemento: 'trigger', tipo: s.type, percorso: `conditions{${c.field}}.value`, ruolo: 'riferimento', regola: 'vuoto-sul-server' });

  const { filtro, kindDi, suPratica } = requisitiRegistro();
  for (const s of readback.triggers ?? []) {
    const f = filtro.get(s.type);
    if (f && !(s.conditions ?? []).some(c => condizioneCompleta(s.type, c) && (!f.field || c.field === f.field)))
      daScegliere.push({ elemento: 'trigger', tipo: s.type, percorso: 'conditions', ruolo: 'riferimento', regola: 'requisito-registro', motivo: f.motivo });
  }
  const portano = (readback.triggers ?? []).length > 0 && (readback.triggers ?? []).every(s => triggerPortaOpportunita(kindDi.get(s.type)) === true);
  const senzaPratica = passiSenzaPratica(tpl, portano, suPratica);
  tpl.forEach((b, i) => {
    if (!senzaPratica.has(b.id)) return;
    daScegliere.push({ elemento: 'azione', indice: i, tipo: b.type, percorso: 'contesto', ruolo: 'riferimento', regola: 'contesto-opportunita',
      motivo: `nessun trigger porta la pratica (${(readback.triggers ?? []).map(s => s.type).join(', ') || 'nessun trigger'}) e nessun ramo Opportunity Found prima: GHL aggiorna l'ultima pratica del contatto` });
  });

  // Un nuovo nodo dopo lo stesso predecessore sostituisce il passo visto solo
  // quando il tipo e il contenuto storico provano la stessa sostanza.
  const perId = new Map(tpl.map(t => [t.id, t]));
  for (const v of new Map(richiesta.passiVisti.map(v => [v.id, v])).values()) {
    if (typeof v.id === 'string' && v.id && perId.has(v.id)) continue;
    const pred = v.predecessore ? perId.get(v.predecessore) : null;
    const nuovo = pred && nextIds(pred).find(id => !(v.idsDelGiro ?? []).includes(id));
    if (nuovo && stessoContenutoPasso(v, perId.get(nuovo))) differenze.push({ elemento: 'azione', indice: null, tipo: v.type, percorso: 'presenza', classe: 'sostituzione', regola: 'passo-sostituito', candidato: v.name ?? v.id, server: `${perId.get(nuovo)?.type} "${perId.get(nuovo)?.name ?? nuovo}"`, ruolo: 'altro', lato: 'server' });
    else if (!nuovo && dichiarato(v, richiesta.pendenzeAperte ?? [])) daScegliere.push({ elemento: 'azione', indice: null, tipo: v.type, percorso: 'presenza', ruolo: 'altro', regola: 'passo-tolto-dichiarato',
      motivo: `"${v.name ?? v.id}" tolto, e una pendenza aperta di GHL lo nomina: da rimettere in review` });
    else differenze.push({ elemento: 'azione', indice: null, tipo: v.type, percorso: 'presenza', classe: 'perdita', regola: 'passo-tolto', candidato: v.name ?? v.id, server: undefined, ruolo: 'altro', lato: 'server' });
  }

  return { ...base, esito: differenze.some(d => d.classe === 'perdita') ? 'perdita' : 'conforme', differenze, daScegliere };
}

/** Il sensore di salvataggio: GHL ha scritto il candidato? Ignora i controlli di solo server. */
export const salvato = c => ['conforme', 'perdita'].includes(c.esito) && !c.differenze.some(d => d.classe === 'perdita' && d.lato === 'confronto');

/** Lezioni per parita-askai: normalizzazioni, aggiunte, sostituzioni; e le lezioni candidate (rosse). */
export const lezioniDa = (c, { voce = null, cliente = null } = {}) => c.differenze
  .filter(d => ['normalizzazione', 'aggiunta', 'sostituzione'].includes(d.classe) || d.lezioneCandidata)
  .map(d => ({ tipo: d.tipo ?? null, elemento: d.elemento, percorso: d.percorso, regola: d.lezioneCandidata ? `lezione-candidata:${d.regola}` : d.regola, da: d.candidato, a: d.server, voce, cliente }));

/**
 * Disposizione di una voce di `daScegliere`. Un passo tolto non e' una scelta di configurazione:
 * e' logica della fonte che manca sul server, come `unsupported` (riserva-askai.mjs `daConfigurare`).
 */
export const PASSO_TOLTO = 'passo-tolto';
const disposizioneDi = d => d.regola === 'passo-tolto-dichiarato' ? PASSO_TOLTO : 'setup_required';
export const pendenzeDa = daScegliere => daScegliere.map(d => ({ id: null, testo: `${d.elemento} ${d.tipo} ${d.percorso}`, disposizione: disposizioneDi(d), motivo: d.motivo ?? 'da scegliere in review' }));

export const descriviPerdite = c => c.esito === 'senza-candidato' ? 'senza candidato: rivalutare col candidato del giornale'
  : c.esito === 'non-confrontabile' ? 'rilettura senza templates: non confrontabile'
  : c.esito !== 'perdita' ? c.esito
  : c.differenze.filter(d => d.classe === 'perdita').map(d => `${d.regola}${d.lezioneCandidata ? ' (lezione-candidata)' : ''} ${d.elemento}${d.tipo ? `[${d.tipo}]` : ''}.${d.percorso}`).join('; ');
