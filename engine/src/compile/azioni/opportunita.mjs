import { legacyFinalName } from '../../run/workflow-layout.mjs';
// Famiglia 1: opportunita' e rami.
// Vedi knowledge/compilatore-famiglie.md per come si aggiunge una voce.
//
// Qui stanno anche i passi che biforcano: `if_else` (un `router`), e i multi-path
// (`find_opportunity`, `workflow_split`; `find_contact` sta in contatto.mjs e usa gli
// stessi strumenti). Un multi-path e' uno step con `next` a array e un nodo
// `transition` per ogni uscita: la voce costruisce lo step e i nodi transition con i
// loro id, e mette i passi di ogni uscita in `percorsi`; `chain()` (wf.mjs) li lega.
// Gli id nascono qui e non in chain() per la stessa ragione dei rami del router: la
// review ricostruisce la forma scritta chiamando chain() sul piano su disco.
import { A, campiOpportunita, condizione, condizioneTag, uid } from '../../ghl/wf-schema.mjs';
import { lowerRouter, RouterLoweringError } from '../router-lowering.mjs';
import { readFileSync, existsSync } from 'node:fs';
const routerCapabilityFile = new URL('../../../knowledge/azioni/router-lowering-capability.json', import.meta.url);
const routerCapability = existsSync(routerCapabilityFile) ? JSON.parse(readFileSync(routerCapabilityFile, 'utf8')) : {};
import { hasNewRecipientFields, recipientInputForStep } from '../recipient-resolver.mjs';
import { STEP_DROPPED, cancelloPubblicato, lista, notaPassoTolto, passo, risolviWorkflow, testo } from '../comune.mjs';

const STATI_OPPORTUNITA = new Set(['open', 'won', 'lost']);
const STATI_FILTRO_FIND = new Set(['open']);

/**
 * Cosa il server rifiuta dentro un ramo di `router`. Non e' una nostra prudenza: e'
 * il suo messaggio, «Router branches must be straight-line (V1): remove Go To and
 * Goal steps». Provato il 10/09/2026 sull'account di test; `wait` e un `router`
 * annidato invece sono ammessi.
 */
import { findCompiledGoal } from '../../ghl/wf-router-control-flow.mjs';
import { NOME_CONTATTO } from '../campi.mjs';
import { FIND_IMPLICITO } from '../trigger/contesto-opportunita.mjs';

/**
 * Compila i passi di un ramo (router) o di un'uscita (multi-path). Un passo che non
 * compila fa fallire tutto (null): un ramo che perde un passo per strada sarebbe un
 * workflow diverso da quello chiesto. Un passo tolto di proposito (STEP_DROPPED,
 * persona assente) esce dal ramo come esce dalla catena principale; prima finiva
 * dentro `rami` come oggetto `{ dropped: true }` e chain() lo scriveva come step.
 */
function compilaPassi(passi, base, compila) {
  const out = [];
  for (const [i, x] of (passi || []).entries()) {
    const c = compila(x, `${base}/${i}`);
    if (!c) return null;
    if (c !== STEP_DROPPED) out.push(c);
  }
  return out;
}

/* ------------------------------------------------------------ multi-path */

/**
 * Le uscite di un multi-path nello spec: `branches: [{ when: '<uscita>', steps }]`.
 * Un'uscita che lo spec non nomina esiste lo stesso sul canvas (il nodo transition
 * c'e' sempre), senza passi: e' "non fare niente", ed e' come Ask AI lascia l'uscita
 * Not Found. Da 23/09/2026 un'uscita nominata puo' essere altrettanto vuota, di
 * proposito: `"steps": []` e' "termina senza fare niente" scritto in modo esplicito,
 * non piu' un errore. Prima andava tolto il ramo per ottenere lo stesso effetto (il
 * banco di prova ERA ci metteva un add_notes finto pur di avere un passo); i golden
 * Ask AI (era-find_opportunity, la Not Found) mostrano il server accettare e
 * rileggere un nodo transition senza `next`, che e' esattamente cio' che `chain()`
 * scrive gia' quando i passi di un'uscita sono zero (vedi compilaUscite sotto: con
 * `steps: []` il nodo entra in `percorsi` con `passi: []`, come l'uscita omessa).
 * `steps` di un tipo che non e' una lista, o assente su un ramo dichiarato, resta un
 * errore, ma lo ferma gia' `checkSpec()` (src/compile/compile.mjs, non questa
 * funzione): un ramo che sopravvive fin qui porta sempre un `steps` che e' un array,
 * quindi qui c'e' solo la lunghezza da non pretendere piu' positiva.
 */
export function requisitiUscite(s, ammesse) {
  const rami = s.branches;
  if (!Array.isArray(rami) || !rami.length) {
    return `${s.type} senza "branches": nessuna uscita ha passi, quindi il passo non cambia niente. ` +
      `Uscite: ${ammesse.join(', ')}.`;
  }
  const viste = new Set();
  for (const [i, b] of rami.entries()) {
    if (!ammesse.includes(b?.when)) return `${s.type}, ramo ${i}: "when" deve essere ${ammesse.join(' o ')} (trovato ${JSON.stringify(b?.when)}).`;
    if (viste.has(b.when)) return `${s.type}: l'uscita "${b.when}" e' dichiarata due volte.`;
    viste.add(b.when);
  }
  return null;
}

/** I passi dello spec per ogni uscita, compilati; null se uno non compila. */
export function compilaUscite(s, uscite, { path, compila, ctx }) {
  const percorsi = [];
  for (const u of uscite) {
    const i = s.branches.findIndex((b) => b.when === u.when);
    // `segna`: il nome di un contatore su ctx che vale mentre si compilano i passi di
    // quell'uscita (es. "dentro l'uscita Opportunity Found"). I passi che dipendono da
    // un passo a monte lo leggono; finally perche' un errore non lo lasci alzato.
    if (u.segna) ctx[u.segna] = (ctx[u.segna] || 0) + 1;
    let passi;
    try {
      passi = i < 0 ? [] : compilaPassi(s.branches[i].steps, `${path || ''}/branches/${i}/steps`, compila);
    } finally {
      if (u.segna) ctx[u.segna] -= 1;
    }
    if (!passi) return null;
    percorsi.push({ nodo: u.nodo, passi });
  }
  return percorsi;
}

/** Aggiunge una riga alla checklist manuale una volta sola per workflow. */
export const rigaManuale = (ctx, riga) => { if (!ctx.manual.includes(riga)) ctx.manual.push(riga); };

/**
 * Controllo di rilettura comune ai multi-path e ai loro nodi transition: il legame
 * che il server deve tenere, oltre agli attributi (che controllaRilettura vede gia').
 * Un nodo transition staccato dal padre, o uno step con `next` diventato stringa,
 * e' un'uscita che il canvas non disegna e il motore non percorre.
 */
export function riletturaMultiPath(mandato, riletto) {
  if (!riletto) return [];
  const problemi = [];
  if (mandato.type === 'transition') {
    if (riletto.parent !== mandato.parent) problemi.push(`transition "${mandato.name}": parent ${mandato.parent} riletto come ${riletto.parent}`);
    if (riletto.conditionType !== mandato.conditionType) problemi.push(`transition "${mandato.name}": conditionType ${mandato.conditionType} riletto come ${riletto.conditionType}`);
    return problemi;
  }
  // Solo il nodo che biforca: la stessa funzione e' la rilettura di voci che coprono
  // anche step lineari (wait_condition e wait condividono il tipo `wait`).
  if (!Array.isArray(mandato.next)) return problemi;
  if (JSON.stringify(riletto.next) !== JSON.stringify(mandato.next)) {
    problemi.push(`${mandato.type} "${mandato.name}": next ${JSON.stringify(mandato.next)} riletto come ${JSON.stringify(riletto.next)}`);
  }
  const ids = (t) => JSON.stringify((t?.attributes?.transitions || []).map((x) => x.id));
  if (ids(riletto) !== ids(mandato)) problemi.push(`${mandato.type} "${mandato.name}": attributes.transitions ${ids(mandato)} riletto come ${ids(riletto)}`);
  return problemi;
}

/** Uscita pre-definita di find_opportunity (golden era-find_opportunity). */
const uscitaPredefinita = (nome) => {
  const id = uid();
  const meta = { __branchKey__: `predefined_${nome}` };
  return {
    transizione: { id, fields: {}, name: nome, conditionType: 'pre-defined', meta },
    nodo: { id, name: nome, type: 'transition', attributes: {}, fields: {}, conditionType: 'pre-defined', meta, cat: 'transition' },
  };
};

/* ------------------------------------------------------------ condizioni del router */

/**
 * Le condizioni che un ramo di `if_else` sa scrivere. Ognuna e' una chiave dello spec
 * e una forma vera:
 *
 *   { tag: "x" } / { notTag: "x" }     contact_detail/tags, index-of-true / index-of-false
 *   { opportunityStatus: "open", operator: "==" | "!=" }
 *                                      opportunities/status: forma di Ask AI (era-if_else)
 *   { pipeline: "P", operator }        opportunities/pipelineId, con l'ID
 *   { pipeline: "P", stage: "S", operator }
 *                                      opportunities/pipelineStageId, con l'ID della fase
 *   { lastAppointment: "has_value" | "has_no_value" }
 *                                      contact_detail/last_appointment: forma di Ask AI
 *                                      (era-if_else), operatori dell'insieme `date`
 *   { opportunityField: "...", operator: "selected" | "not_selected" | "==" | "!=", value: "..." }
 *                                      opportunities/<id del campo>
 *   { contactField: "...", operator: "selected" | "not_selected" | "==" | "!=", value: "..." }
 *                                      contact_detail/<id del campo>
 *   { dateTime: "day_week" | "time", operator, value }
 *                                      date_time/<sottotipo>: giorno e ora correnti,
 *                                      vocabolario in DATA_ORA qui sotto
 *
 * Gli operatori sono quelli dell'insieme chiuso della UI per un campo `select`
 * (knowledge/azioni/condizioni-bundle.json): qui solo `==` e `!=`, gli unici che Ask AI
 * scrive.
 */
const OPERATORI_SELECT = new Set(['==', '!=']);
export const OPERATORI_CUSTOM = new Set(['selected', 'not_selected', 'contains', 'not_contains', '==', '!=', 'has_value', 'has_no_value']);
const TIPI_OPZIONI = new Set(['CHECKBOX', 'MULTIPLE_OPTIONS', 'SINGLE_OPTIONS', 'RADIO']);
const SCELTA_SINGOLA = new Set(['SINGLE_OPTIONS', 'RADIO']);
const CHIAVI_CONDIZIONE = ['tag', 'notTag', 'opportunityStatus', 'pipeline', 'lastAppointment', 'opportunityField', 'contactField', 'dateTime'];
const OPERATORI_PRESENZA = new Set(['has_value', 'has_no_value']);

/*
 * Giorno e ora correnti (`date_time`), per sottotipo: gli operatori e i valori che il
 * server ha tenuto. Fonte: Ask AI su test-location il 05/11/2026, salvato e riletto
 * (artifacts/test-location/askai-v3/semplice-1793863383648/readback.json, "Fuori orario"):
 * day_week == "weekend", time < "9", time >= "18". I valori vengono da ConditionValues
 * della UI (bundle index-B7rxwe9T.js): week = weekday, weekend, 0-6; time = ore 0-23,
 * scritte come stringa. Il server non valida ne' operatori ne' valori, quindi qui entra
 * solo cio' che e' stato visto tenuto o provato con prova-voce. Gli altri sottotipi del
 * bundle (day_month, month, year, quarter_hour) restano fuori finche' non li prova
 * nessuno.
 */
const ORE = Array.from({ length: 24 }, (_, h) => h);
const DATA_ORA = {
  day_week: { operatori: ['=='], valori: ['weekend', 'weekday'], scrivi: (v) => v },
  time: { operatori: ['<', '>='], valori: ORE, scrivi: (v) => String(v) },
};
const CHIAVI_DATA_ORA = new Set(['dateTime', 'operator', 'value']);
/* `match` di un ramo: come si legano le sue condizioni (segmento AND o OR). */
const LEGAMI_RAMO = { all: 'and', any: 'or' };

function requisitoCondizione(c, dove) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return `${dove}: una condizione deve essere un oggetto.`;
  const chiavi = CHIAVI_CONDIZIONE.filter((k) => c[k] !== undefined);
  if (chiavi.length !== 1) {
    return `${dove}: ogni condizione vuole esattamente una fra ${CHIAVI_CONDIZIONE.join(', ')} (trovate: ${chiavi.join(', ') || 'nessuna'}).`;
  }
  const k = chiavi[0];
  if (!testo(c[k])) return `${dove}: "${k}" vuoto.`;
  if (k === 'dateTime') {
    const estranee = Object.keys(c).filter((x) => !CHIAVI_DATA_ORA.has(x));
    if (estranee.length) return `${dove}: dateTime non usa ${estranee.map((x) => `"${x}"`).join(', ')}: una condizione su giorno e ora porta solo dateTime, operator e value.`;
    const voce = DATA_ORA[c.dateTime];
    if (!voce) return `${dove}: dateTime ${JSON.stringify(c.dateTime)} non provato: usa ${Object.keys(DATA_ORA).join(' o ')}.`;
    if (!voce.operatori.includes(c.operator)) {
      return `${dove}: dateTime ${c.dateTime} con "operator" ${JSON.stringify(c.operator)}: ammessi ${voce.operatori.join(', ')}.`;
    }
    if (!voce.valori.includes(c.value)) {
      return `${dove}: dateTime ${c.dateTime} con "value" ${JSON.stringify(c.value)}: ammessi ${voce.valori.map((v) => JSON.stringify(v)).join(', ')}.`;
    }
    if (c.dateTime === 'time' && c.value === 0) {
      return `${dove}: dateTime time ${c.operator} 0 e' ${c.operator === '<' ? 'sempre falso' : 'sempre vero'}: il ramo non distingue niente, togli la condizione o cambia l'ora.`;
    }
    return null;
  }
  if (c.stage !== undefined && k !== 'pipeline') return `${dove}: "stage" vale solo insieme a "pipeline".`;
  if (c.stage !== undefined && !testo(c.stage)) return `${dove}: "stage" vuoto.`;
  if (k === 'tag' || k === 'notTag') {
    if (c.operator !== undefined) return `${dove}: su un tag l'operatore lo dice la chiave (tag / notTag), non "operator".`;
    return null;
  }
  if (k === 'lastAppointment') {
    if (c.operator !== undefined) return `${dove}: su lastAppointment l'operatore e' il valore stesso (has_value / has_no_value), non "operator".`;
    return OPERATORI_PRESENZA.has(c.lastAppointment) ? null : `${dove}: lastAppointment ${JSON.stringify(c.lastAppointment)} non ammesso: usa has_value o has_no_value.`;
  }
  if (k === 'opportunityField' || k === 'contactField') {
    if (!testo(c[k])) return `${dove}: "${k}" vuoto.`;
    if (!OPERATORI_CUSTOM.has(c.operator || '==')) {
      return `${dove}: operatore ${JSON.stringify(c.operator)} non ammesso per ${k}.`;
    }
    const richiedeValore = !['has_value', 'has_no_value'].includes(c.operator || '==');
    if (richiedeValore && c.value === undefined) return `${dove}: "value" obbligatorio per l'operatore ${c.operator || '=='}.`;
    if (c.value !== undefined && !Array.isArray(c.value) && !testo(c.value)) return `${dove}: "value" vuoto.`;
    return null;
  }
  if (c.operator !== undefined && !OPERATORI_SELECT.has(c.operator)) {
    return `${dove}: operatore ${JSON.stringify(c.operator)} non ammesso: usa ${[...OPERATORI_SELECT].join(' o ')}.`;
  }
  if (k === 'opportunityStatus' && !STATI_OPPORTUNITA.has(c.opportunityStatus)) {
    return `${dove}: stato ${JSON.stringify(c.opportunityStatus)} non confermato: usa ${[...STATI_OPPORTUNITA].join(', ')}.`;
  }
  return null;
}

/** Le condizioni di un ramo nello spec, nella forma unica `[{...}]`. */
const condizioniDelRamo = (b) => (Array.isArray(b.conditions) ? b.conditions
  : b.hasTag ? [{ tag: b.hasTag }]
    : b.notHasTag ? [{ notTag: b.notHasTag }]
      : []);

/*
 * L'id di una fase appartiene a una pipeline sola, quindi `pipelineStageId ==` porta con
 * se' la pipeline. `!=` no: e' vero anche per un'opportunita' di un'altra pipeline, e la
 * pipeline dello spec spariva (Sample Demo AI1, nove rami di tre router). Il ramo
 * riceve anche `pipelineId ==`, in AND nello stesso segmento: e' la condizione che il
 * compilatore gia' scrive per `{ pipeline }` da sola, nella forma che Ask AI salva
 * (tests/fixtures/askai/sostanza/effe-01.json).
 */
const faseDiversaInPipeline = (c) => c.stage !== undefined && c.operator === '!=';
const espandiCondizione = (c) => (faseDiversaInPipeline(c) ? [{ pipeline: c.pipeline, operator: '==' }, c] : [c]);

export function compilaCondizione(c, r) {
  if (c.tag !== undefined || c.notTag !== undefined) {
    const tag = r.tag(c.tag ?? c.notTag);
    return tag ? condizioneTag(tag, { negato: c.notTag !== undefined }) : null;
  }
  if (c.lastAppointment !== undefined) {
    return condizione({ tipo: 'contact_detail', sottotipo: 'last_appointment', operatore: c.lastAppointment });
  }
  if (c.dateTime !== undefined) {
    return condizione({ tipo: 'date_time', sottotipo: c.dateTime, operatore: c.operator, valore: DATA_ORA[c.dateTime].scrivi(c.value) });
  }
  if (c.opportunityField !== undefined || c.contactField !== undefined) {
    const opportunity = c.opportunityField !== undefined;
    const field = opportunity ? r.opportunityCustomField(c.opportunityField) : r.customField(c.contactField);
    if (!field) return null;
    const operator = c.operator || '==';
    const selected = ['selected', 'contains'].includes(operator);
    const negative = ['not_selected', 'not_contains'].includes(operator);
    if ((selected || negative) && !TIPI_OPZIONI.has(field.dataType)) {
      return r.fail(`condizione su campo custom "${field.name}" (${field.dataType}): ${operator} richiede CHECKBOX, MULTIPLE_OPTIONS, SINGLE_OPTIONS o RADIO.`);
    }
    // A scelta singola la UI salva «Is» come `==` e «Is not» come `!=`, col valore come
    // stringa (cattura su test-location del 02/12/2026, knowledge/azioni/condizione-campo-custom.md).
    // `index-of-*` resta ai campi a scelta multipla.
    const singola = SCELTA_SINGOLA.has(field.dataType);
    if ((selected || negative) && singola && [].concat(c.value).length !== 1) {
      return r.fail(`condizione su campo custom "${field.name}" (${field.dataType}): ${operator} su un campo a scelta singola vuole un solo valore, una condizione per valore.`);
    }
    const op = selected || negative
      ? (singola ? (negative ? '!=' : '==') : (negative ? 'index-of-false' : 'index-of-true'))
      : operator;
    let value = c.value;
    if (selected || negative) value = singola ? [].concat(value)[0] : [].concat(value);
    const options = field.options || field.picklistOptions || [];
    if ((selected || negative || ['==', '!='].includes(operator)) && options.length &&
        [].concat(value ?? []).some((x) => !options.includes(x))) {
      return r.fail(`condizione su campo custom "${field.name}": valore ${JSON.stringify(value)} non e' fra le opzioni ${JSON.stringify(options)}.`);
    }
    return condizione({
      tipo: opportunity ? 'opportunities' : 'contact_detail',
      // La UI salva l id nudo: con custom_fields.<id> il campo resta grezzo nel canvas
      // (cattura su test-location del 02/12/2026, knowledge/azioni/condizione-campo-custom.md).
      sottotipo: field.id,
      operatore: op,
      valore: value,
    });
  }
  const operatore = c.operator || '==';
  if (c.opportunityStatus !== undefined) {
    return condizione({ tipo: 'opportunities', sottotipo: 'status', operatore, valore: c.opportunityStatus });
  }
  if (c.stage !== undefined) {
    const hit = r.stage(c.pipeline, c.stage);
    return hit ? condizione({ tipo: 'opportunities', sottotipo: 'pipelineStageId', operatore, valore: hit.stage.id }) : null;
  }
  const p = r.pipeline(c.pipeline);
  return p ? condizione({ tipo: 'opportunities', sottotipo: 'pipelineId', operatore, valore: p.id }) : null;
}

const requisitiUpdate = (s) =>
  s.status !== undefined && !STATI_OPPORTUNITA.has(s.status)
    ? `update_opportunity con "status" non confermato (${JSON.stringify(s.status)}): usa ${[...STATI_OPPORTUNITA].join(', ')}.`
    : s.status || s.pipeline || s.stage
      ? null
      : 'update_opportunity senza "status" ne\' "pipeline"/"stage": non sposta e non chiude niente.';

/*
 * `fields: [{ field, value }]` scrive piu' campi in una sola azione. Due azioni di fila sulla
 * stessa opportunita' possono annullarsi: su test-location il 22/12/2026 la terza scrittura ha
 * cancellato la seconda (knowledge/trappole/api-scrittura.md).
 */
function requisitiAggiornaCampoOpportunita(s) {
  if (s.fields !== undefined) {
    if (!lista(s.fields)) return 'update_opportunity_field: "fields" deve essere una lista non vuota.';
    if (s.field !== undefined || s.value !== undefined) return 'update_opportunity_field: "fields" e "field"/"value" sono alternativi.';
    return s.fields.map((f) => requisitiAggiornaCampoOpportunita({ field: f?.field, value: f?.value })).find(Boolean) ?? null;
  }
  if (!testo(s.field)) return 'update_opportunity_field senza "field": nomina il custom field dell\'opportunita\'.';
  if (s.value === undefined || s.value === null || s.value === '') return 'update_opportunity_field senza "value": il nuovo valore e\' obbligatorio.';
  return null;
}

function valoreCampoOpportunita(field, value, r) {
  const options = field.options || field.picklistOptions || [];
  if (['CHECKBOX', 'MULTIPLE_OPTIONS'].includes(field.dataType)) {
    const values = Array.isArray(value) ? value : [value];
    if (!values.length || values.some((x) => !testo(x))) return r.fail(`update_opportunity_field: "${field.name}" vuole una lista di opzioni non vuota.`);
    if (options.length && values.some((x) => !options.includes(x))) {
      return r.fail(`update_opportunity_field: valore ${JSON.stringify(value)} non e' fra le opzioni di "${field.name}": ${JSON.stringify(options)}.`);
    }
    return { value: values, valueFieldType: 'multiselect' };
  }
  if (['SINGLE_OPTIONS', 'RADIO'].includes(field.dataType)) {
    if (!testo(value)) return r.fail(`update_opportunity_field: "${field.name}" vuole un'opzione testuale.`);
    if (options.length && !options.includes(value)) return r.fail(`update_opportunity_field: valore ${JSON.stringify(value)} non e' fra le opzioni di "${field.name}": ${JSON.stringify(options)}.`);
    return { value, valueFieldType: 'select' };
  }
  if (field.dataType === 'DATE') return testo(value) ? { value, valueFieldType: 'date' } : r.fail(`update_opportunity_field: "${field.name}" vuole una data ISO.`);
  if (['TEXT', 'LARGE_TEXT', 'PHONE'].includes(field.dataType)) return testo(value) ? { value, valueFieldType: field.dataType === 'LARGE_TEXT' ? 'textarea' : 'string' } : r.fail(`update_opportunity_field: "${field.name}" vuole testo.`);
  if (['NUMERICAL', 'MONETORY'].includes(field.dataType)) return Number.isFinite(Number(value)) ? { value: Number(value), valueFieldType: 'numerical' } : r.fail(`update_opportunity_field: "${field.name}" vuole un numero.`);
  return r.fail(`update_opportunity_field: tipo custom "${field.dataType}" di "${field.name}" non ha una forma confermata.`);
}

export const azioni = [
  {
    spec: 'assign_opportunity',
    alias: ['assign_user'],
    ghl: ['internal-add-opportunity-owner'],
    destinatario: ['user', 'assignTo', 'users'],
    /*
     * Senza `user` il compilatore chiamava `r.user(undefined)`, e `resolveUser`
     * senza nome restituisce `users[0]`: il proprietario dell'opportunita' finiva
     * al primo utente che l'API elenca, in un ordine che nessuno controlla. E'
     * lo stesso difetto che per un utente *sbagliato* e' gia' un errore bloccante
     * quattro funzioni piu' su; per un utente *assente* non lo era.
     */
    requisiti: (s) => (recipientInputForStep(s, 'user').valid ? null : `${s.type} senza "user"/"recipient": nessun proprietario da assegnare.`),
    /*
     * Due assegnazioni diverse, e per un anno il compilatore ne conosceva una sola.
     *
     *   `assign_opportunity`  → `internal-add-opportunity-owner`: il PROPRIETARIO
     *                           dell'opportunita', quello che si vede in pipeline.
     *   `assign_contact`      → `assign_user`: l'ASSEGNATARIO del contatto, quello
     *                           che la inbox mostra e che riceve i task.
     *
     * `assign_user` resta come alias di quello che ha sempre fatto — l'opportunita'
     * — perche' 26 workflow consegnati lo usano con quel significato e i nomi delle
     * run applicate non si cambiano (AGENTS.md, regola 4).
     */
    compila(s, { r, ctx, path }) {
      // Vuole l'**id** dell'utente: col nome il server risponde
      // `Referenced asset(s) missing from this location: User '<nome>'` anche per un
      // utente che esiste. `r.user()` restituisce l'id, o null se ha gia' fallito.
      const owner = r.userForStep(s, 'user', { path: path && !hasNewRecipientFields(s) ? `${path}/user/0` : path, onUnresolved: 'drop' });
      if (owner?.dropped) { notaPassoTolto(ctx, s, owner); return STEP_DROPPED; }
      if (!owner?.id) return null;
      return A.assignOpportunityOwner({ name: s.name, user: owner.id, dynamic: s.dynamic || '' });
    },
  },
  {
    spec: 'if_else',
    ghl: ['router', 'if_else'],
    rami: true,
    biforca: true,
    /*
     * La biforcazione. Ogni voce qui e' un modo di scrivere un `router` che il server
     * accetta e che manda tutti dalla stessa parte.
     *
     * Un ramo porta le sue condizioni in `conditions: [...]` (in AND fra loro, forme in
     * compilaCondizione), oppure nella scorciatoia storica `hasTag` / `notHasTag`, che
     * resta perche' gli spec consegnati la usano.
     *
     * `router` V1 resta la forma predefinita. Nel punto unico chain(), solo i suoi
     * antenati di goto diventano ladder If/Else V2 dalla cattura bakery-wait-loop.
     * La review valida quella forma precisa; Goal sotto Router resta non governato.
     * La cattura attesta lo schema salvato, non firing o validazione del nuovo grafo.
     */
    requisiti: (s) => {
      const rami = s.branches || [];
      if (rami.length < 2) return `if_else con ${rami.length} ramo/i: una condizione che non biforca e' un passo in piu' senza effetto.`;
      for (const [i, b] of rami.entries()) {
        if (!testo(b.name)) return `if_else, ramo ${i}: manca "name", ed e' il nome che il cliente legge sul canvas.`;
        const forme = (b.hasTag ? 1 : 0) + (b.notHasTag ? 1 : 0) + (b.conditions !== undefined ? 1 : 0);
        if (forme === 0) return `if_else, ramo "${b.name}": nessuna condizione ("conditions", "hasTag" o "notHasTag"). Un ramo senza condizioni prende tutti.`;
        if (forme > 1) return `if_else, ramo "${b.name}": "conditions", "hasTag" e "notHasTag" sono alternativi. Scegline uno: il compilatore non decide quale intendevi.`;
        if (b.conditions !== undefined && !lista(b.conditions)) return `if_else, ramo "${b.name}": "conditions" deve essere una lista non vuota.`;
        if (b.match !== undefined && !LEGAMI_RAMO[b.match]) {
          return `if_else, ramo "${b.name}": "match" ${JSON.stringify(b.match)} non ammesso: usa ${Object.keys(LEGAMI_RAMO).join(' o ')}.`;
        }
        if (b.match === 'any' && !(b.conditions?.length >= 2)) {
          return `if_else, ramo "${b.name}": "match": "any" vuole almeno due voci in "conditions".`;
        }
        for (const [j, c] of condizioniDelRamo(b).entries()) {
          const e = requisitoCondizione(c, `if_else, ramo "${b.name}", condizione ${j}`);
          if (e) return e;
        }
        if (b.match === 'any' && condizioniDelRamo(b).some(faseDiversaInPipeline)) {
          return `if_else, ramo "${b.name}": "match": "any" con una fase diversa ("stage" e "!="): la fase diversa vale solo dentro la sua pipeline, ` +
            'e in OR il vincolo sulla pipeline non si puo\' scrivere. Metti la condizione in un ramo con "match": "all".';
        }
        /*
         * `"steps": []` e' un ramo che termina senza fare niente, scritto di proposito
         * (23/09/2026): prima la lunghezza doveva essere positiva, e "altrimenti non
         * fare niente" non si poteva scrivere se non falsificando un passo. `chain()`
         * gia' lo sapeva fare (un ramo senza `passi` produce un nodo `branch-yes` senza
         * `next`, la stessa forma dei golden Ask AI, es. era-if_else: entrambi i rami
         * del golden non hanno figli). `steps` assente sul ramo, o di un tipo che non
         * e' una lista, resta un errore, ma lo ferma gia' `checkSpec()`
         * (src/compile/compile.mjs) prima che questa funzione veda il passo: qui basta
         * non pretendere piu' `.length > 0`.
         */
      }
      return null;
    },
    compila(s, { r, ctx, path, compila }) {
      /*
       * I passi dei rami si compilano con la stessa funzione della catena, quindi
       * dentro un ramo si puo' mettere qualunque passo, compreso un altro `if_else` o
       * un multi-path, che `chain()` sa annidare.
       */
      const rami = [];
      for (const [i, b] of s.branches.entries()) {
        const passi = compilaPassi(b.steps, `${path || ''}/branches/${i}/steps`, compila);
        if (!passi) return null;
        /*
         * Il server ha una regola sui rami che nessuna definizione dichiara, e la
         * dice solo quando rifiuta:
         *
         *   Router structure is invalid: Step "g" (workflow_goal) is not allowed
         *   inside a Router branch: Router branches must be straight-line (V1)
         *
         * Provato il 10/09/2026: dentro un ramo `wait` va bene, un altro `router`
         * annidato va bene, tre rami vanno bene; `workflow_goal` e `goto` no in V1.
         * Goto viene abbassato a V2 da chain(); Goal non ha quel testimone e resta
         * rifiutato anche attraverso rami e percorsi annidati.
         */
        const vietato = findCompiledGoal(passi);
        if (vietato) {
          return r.fail(
            `"${ctx.workflowName}": "${s.name}", ramo "${b.name}": il passo "${vietato.name}" (${vietato.type}) ` +
            'non si puo\' mettere dentro un ramo: il server li rifiuta (i rami devono essere una linea diritta). ' +
            'Spostalo dopo la biforcazione, oppure usa un tag e un secondo workflow.'
          );
        }
        const condizioni = condizioniDelRamo(b).flatMap(espandiCondizione).map((c) => compilaCondizione(c, r));
        if (condizioni.some((c) => !c)) return null;
        if (condizioniDelRamo(b).some((c) => c.pipeline !== undefined)) {
          rigaManuale(ctx, `"${ctx.workflowName}": NON VERIFICATO, la condizione su pipeline/fase dell'if_else porta l'ID ` +
            '(Ask AI scrive il NOME della fase): il server non valida i valori delle condizioni, quindi non e\' provato che il motore ' +
            'confronti l\'id. Controllare sul canvas (sottotitolo del ramo leggibile) e con un contatto di prova prima di pubblicare.');
        }
        if (b.match === 'any') {
          rigaManuale(ctx, `"${ctx.workflowName}": NON VERIFICATO, il ramo "${b.name}" ha le condizioni in OR: il server tiene il segmento OR ` +
            'del router, ma nessuno l\'ha visto scattare (knowledge/azioni/router-lowering-capability.json, firingTested false). ' +
            'Provare con un contatto che soddisfa una sola condizione prima di pubblicare.');
        }
        if (condizioniDelRamo(b).some((c) => c.dateTime !== undefined)) {
          rigaManuale(ctx, `"${ctx.workflowName}": NON VERIFICATO, il ramo "${b.name}" confronta giorno o ora correnti: non e' provato ` +
            'in quale fuso orario il motore li confronta (location, account o UTC). Provare con un contatto di prova a un\'ora vicina ' +
            'al confine prima di pubblicare.');
        }
        /*
         * `match: "any"`: le condizioni del ramo in OR, un segmento solo con operator
         * "or" (il ramo resta "and" fra segmenti). Forma tenuta dal server e leggibile
         * nel pannello sul router V1 (knowledge/azioni/router-lowering-capability.json,
         * prova del 02/10/2026); Ask AI scrive lo stesso segmento OR nel suo if_else V2.
         */
        const operator = LEGAMI_RAMO[b.match ?? 'all'];
        rami.push({ nome: b.name, condizioni, passi, ...(operator === 'or' ? { segmenti: [{ id: uid(), operator, conditions: condizioni }] } : {}) });
      }
      try {
        return lowerRouter({ name: s.name, rami, nomeCondizione: s.conditionName || s.name }, {
          allowDisjunctiveSegments: routerCapability.apiPassed === true && routerCapability.uiPassed === true
            && routerCapability.disjunctiveSegments === true,
        });
      } catch (error) {
        if (!(error instanceof RouterLoweringError)) throw error;
        return r.fail(error.message);
      }
    },
  },
  {
    spec: 'create_opportunity',
    ghl: ['create_opportunity'],
    senzaRequisiti: 'pipeline e fase passano da r.stage(): se mancano, "pipeline ... non esiste sulla location" e\' gia\' un errore.',
    compila(s, { r, ctx, path, compila }) {
      const hit = r.stage(s.pipeline, s.stage);
      if (!hit) return null;
      return A.createOpportunity({
        name: s.name,
        pipelineId: hit.pipeline.id,
        stageId: hit.stage.id,
        opportunityName: s.opportunityName || NOME_CONTATTO,
      });
    },
  },
  {
    spec: 'update_opportunity_field',
    alias: ['update_opportunity_custom_field'],
    ghl: ['internal_update_opportunity'],
    requisiti: requisitiAggiornaCampoOpportunita,
    compila(s, { r }) {
      const customFields = (s.fields ?? [s]).map((f) => {
        const field = r.opportunityCustomField(f.field);
        const value = field && valoreCampoOpportunita(field, f.value, r);
        return value ? { id: field.id, dataType: field.dataType, ...value } : null;
      });
      return customFields.every(Boolean) ? A.updateOpportunity({ name: s.name, customFields }) : null;
    },
  },
  {
    spec: 'update_opportunity',
    ghl: ['internal_update_opportunity'],
    /*
     * `internal_update_opportunity` senza status e senza fase e' uno step che il
     * server salva, la review approva e il canvas disegna, e che non muove niente.
     */
    requisiti: requisitiUpdate,
    compila(s, { r, ctx, path, compila }) {
      /*
       * Spostamento di fase e chiusure won/lost. Per due mesi questo passo e'
       * finito in checklist manuale con la motivazione "l'API lo rifiuta sempre",
       * e la motivazione era sbagliata: il rifiuto lo causava il NOSTRO payload.
       * `src/ghl/probe.mjs` costruiva lo step a mano e sbagliava due cose,
       * ognuna sufficiente a un 400: `next: null` esplicito (va omesso, e
       * `chain()` lo omette) e `workflowsActionType: 'INTERNAL'` mancante, che
       * fa rispondere "action has a corrupted type" — un messaggio che si legge
       * come "questo type non esiste". Autopsia nei gradini `R7-next-null` e
       * `R7-senza-actiontype` di `artifacts/<slug>/probe/ai-normalize.json`.
       *
       * Confermate cosi', tutte con id veri: spostamento di fase, `status` open,
       * won e lost, e la combinazione status piu' fase che gli spec chiedono.
       */
      const conFase = Boolean(s.pipeline || s.stage);
      const hit = conFase ? r.stage(s.pipeline, s.stage) : null;
      // r.stage ha gia' registrato l'errore: qui si esce, non si scrive un id finto.
      if (conFase && !hit) return null;

      const lostReasonId = s.lostReason ? r.lostReason(s.lostReason) : null;
      if (s.lostReason && !lostReasonId) return null;

      return A.updateOpportunity({
        name: s.name,
        pipeline: hit?.pipeline.id,
        stage: hit?.stage.id,
        status: s.status,
        lostReason: lostReasonId,
        allowBackward: s.allowBackward ?? false,
      });
    },
  },
  {
    spec: 'find_opportunity',
    ghl: ['find_opportunity', 'transition'],
    rami: true,
    biforca: true,
    /*
     * Cerca l'opportunita' del contatto e biforca: Opportunity Found / Opportunity Not
     * Found. Forma: golden era-find_opportunity (Ask AI, ERA, riletta); lo step porta
     * `workflowsActionType: 'INTERNAL'` e `cat`/`convertToMultipath` anche fuori da
     * `attributes`. Le due uscite sono nodi `transition` pre-definiti, con
     * `meta.__branchKey__`.
     *
     * `pipeline` e' facoltativa: Ask AI non la mette (cerca in tutte), la campagna del
     * 11/09 l'ha provata come `pipeline_id` con l'id. `sorting` ha un solo valore visto,
     * `latest`: un altro valore non e' confermato e si ferma.
     *
     * `status` filtra sullo stato: senza, `latest` prende anche una pratica chiusa piu'
     * recente di una aperta, e "crea solo se non ce n'e' una aperta" crea un doppione.
     * Forma di Ask AI v3 su test-location il 05/11/2026, salvata e riletta
     * (askai-v3/semplice-1793863796755/readback.json, golden
     * askai-v3-find_opportunity-stato.json): pipeline e stato come filtri in
     * `__customInputFields__`, senza `sorting` e senza `pipeline_id` diretto. Valori
     * provati: solo "open", e solo insieme alla pipeline. Salvata dal pannello dell'editor
     * su test-location il 09/12/2026 (workflow di scarto 15ac4a7f, riletto, poi cancellato): i
     * due filtri restano con gli stessi valori, l'editor aggiunge tre chiavi vuote e
     * `sorting: 'latest'`, e il pannello mostra "Most recently created opportunity".
     */
    requisiti: (s) => {
      /*
       * Il find inserito prima di un update senza pipeline cercherebbe la piu' recente del
       * contatto in tutte le pipeline, anche chiusa, e il filtro sullo stato e' provato solo
       * con la pipeline. Nessuno spec fino al 09/12 aveva questo caso: si ferma. Un update
       * gia' sbagliato da solo lascia il suo errore, che il ramo found fa uscire.
       */
      const update = s[FIND_IMPLICITO];
      if (update !== undefined && !testo(s.pipeline) && !requisitiUpdate(update)) {
        return `update_opportunity "${update.name || 'aggiornamento opportunita'}" senza "pipeline" sotto un trigger che non porta l'opportunita': ` +
          'il compilatore la cercherebbe fra tutte le pipeline del contatto, anche chiusa. Nomina "pipeline" e "stage" ' +
          'nell\'update, oppure scrivi tu un find_opportunity con "pipeline" e "status": "open" e metti l\'update nel ramo found.';
      }
      if (s.sorting !== undefined && s.sorting !== 'latest') return `find_opportunity con "sorting" ${JSON.stringify(s.sorting)}: l'unico valore confermato e' "latest".`;
      if (s.pipeline !== undefined && !testo(s.pipeline)) return 'find_opportunity con "pipeline" vuota: toglila per cercare in tutte, o nomina una pipeline.';
      if (s.status !== undefined) {
        if (!STATI_FILTRO_FIND.has(s.status)) return `find_opportunity con "status" ${JSON.stringify(s.status)}: l'unico filtro provato e' "open".`;
        if (!testo(s.pipeline)) return 'find_opportunity con "status" senza "pipeline": il filtro sullo stato e\' provato solo insieme alla pipeline, nominala.';
        if (s.sorting !== undefined) return 'find_opportunity con "status" e "sorting": la forma col filtro di stato non porta sorting, toglilo.';
      }
      return requisitiUscite(s, ['found', 'not_found']);
    },
    rilettura: riletturaMultiPath,
    compila(s, { r, ctx, path, compila }) {
      const pipeline = s.pipeline !== undefined ? r.pipeline(s.pipeline) : null;
      if (s.pipeline !== undefined && !pipeline) return null;
      const found = uscitaPredefinita('Opportunity Found');
      const notFound = uscitaPredefinita('Opportunity Not Found');
      const percorsi = compilaUscite(s, [
        { when: 'found', nodo: found.nodo, segna: 'dentroOpportunitaTrovata' },
        { when: 'not_found', nodo: notFound.nodo },
      ], { path, compila, ctx });
      if (!percorsi) return null;
      const name = s.name || 'Cerca opportunita';
      if (s[FIND_IMPLICITO] !== undefined && pipeline) {
        rigaManuale(ctx, `"${ctx.workflowName}": "${name}" l'ha inserito il compilatore prima di "${s[FIND_IMPLICITO].name || 'aggiornamento opportunita'}" e sceglie ` +
          `la pratica aperta piu' recente del contatto nella pipeline "${pipeline.name}": con due pratiche aperte dello stesso ` +
          'contatto in quella pipeline puo\' non essere quella dell\'evento.');
      }
      if (s.status !== undefined) {
        rigaManuale(ctx, `"${ctx.workflowName}": NON VERIFICATO, "${name}" cerca l'opportunita' con stato ${s.status}: il server tiene ` +
          'il filtro sullo stato, ma nessuno l\'ha visto scattare. Provare con un contatto che ha una pratica chiusa piu\' recente ' +
          'di una aperta prima di pubblicare.');
      }
      return {
        ...passo('find_opportunity', name, {
          transitions: [found.transizione, notFound.transizione],
          type: 'find_opportunity',
          name,
          __name__: name,
          convertToMultipath: true,
          cat: 'multi-path',
          ...(s.status !== undefined
            ? { __customInputFields__: [
              { filterField: 'pipeline_id', secondValue: pipeline.id, value: 'eq' },
              { filterField: 'status', secondValue: s.status, value: 'eq' },
            ] }
            : { sorting: 'latest', ...(pipeline ? { pipeline_id: pipeline.id } : {}) }),
        }, { interno: true }),
        cat: 'multi-path',
        convertToMultipath: true,
        percorsi,
      };
    },
  },
  {
    spec: 'internal_create_opportunity',
    ghl: ['internal_create_opportunity'],
    /*
     * La variante interna di create_opportunity, quella che Ask AI scrive. La pipeline
     * e' un attributo diretto, fase, stato, nome e valore stanno in
     * `__customInputFields__` (campiOpportunita in wf.mjs). Il golden Ask AI
     * era-internal_create_opportunity li porta come attributi diretti: il server
     * rilegge anche quella forma, ma l'editor non la mostra e la cancella al primo
     * salvataggio da UI. La campagna del 11/09 l'aveva data "accettata a vuoto"
     * perche' la mandava senza attributi.
     */
    requisiti: (s) => {
      if (!testo(s.pipeline) || !testo(s.stage)) return 'internal_create_opportunity senza "pipeline" e "stage": l\'opportunita\' non avrebbe dove nascere.';
      if (s.status !== undefined && !STATI_OPPORTUNITA.has(s.status)) return `internal_create_opportunity con "status" non confermato (${JSON.stringify(s.status)}): usa ${[...STATI_OPPORTUNITA].join(', ')}.`;
      if (s.monetaryValue !== undefined && !(Number.isFinite(Number(s.monetaryValue)) && String(s.monetaryValue).trim() !== '')) return 'internal_create_opportunity con "monetaryValue" non numerico.';
      return null;
    },
    compila(s, { r }) {
      const hit = r.stage(s.pipeline, s.stage);
      if (!hit) return null;
      return passo('internal_create_opportunity', s.name || 'Crea opportunita', {
        pipelineId: hit.pipeline.id,
        __customInputFields__: campiOpportunita({
          pipelineStageId: hit.stage.id,
          status: s.status || 'open',
          name: s.opportunityName || NOME_CONTATTO,
          monetaryValue: s.monetaryValue !== undefined ? Number(s.monetaryValue) : undefined,
        }),
        type: 'internal_create_opportunity',
        __customInputs__: {},
      }, { interno: true });
    },
  },
  {
    spec: 'remove_opportunity',
    ghl: ['remove_opportunity'],
    /*
     * Toglie l'opportunita' dalla pipeline. E' distruttiva, quindi niente default:
     * lo spec dice QUALE opportunita' con `scope`, dall'insieme chiuso della UI
     * (`opportunityToBeFoundOptions` nel bundle: `all`, `previous`), e con `all`
     * nomina la pipeline, che il server pretende ("Pipeline Id is required when
     * searching from all lead opportunities in selected pipeline", campagna 11/09).
     * Ask AI la scrive senza campi e il validatore la respinge (par-remove_opportunity).
     */
    requisiti: (s) => {
      if (!['all', 'previous'].includes(s.scope)) {
        return `remove_opportunity senza "scope" confermato (${JSON.stringify(s.scope)}): e' distruttiva, di' quale opportunita' togliere, "all" (tutte quelle del contatto nella pipeline) o "previous" (quella trovata prima).`;
      }
      if (s.scope === 'all' && !testo(s.pipeline)) return 'remove_opportunity con scope "all" senza "pipeline": il server la pretende, e senza non si sa da dove togliere.';
      return null;
    },
    compila(s, { r, ctx }) {
      /*
       * `previous` toglie l'opportunita' trovata da un find_opportunity a monte. Il
       * find_opportunity biforca ed e' l'ultimo della sua catena, quindi "a monte nello
       * stesso percorso" vuol dire: dentro la sua uscita Opportunity Found (a qualunque
       * profondita'). Altrove `previous` non ha niente da togliere, o toglie cio' che
       * capita.
       */
      if (s.scope === 'previous' && !ctx.dentroOpportunitaTrovata) {
        return r.fail(`"${ctx.workflowName}": remove_opportunity con scope "previous" fuori dall'uscita "found" di un find_opportunity: ` +
          'non c\'e\' un\'opportunita\' trovata a monte da togliere. Mettilo dentro quell\'uscita, o usa scope "all" con la pipeline.');
      }
      const pipeline = s.scope === 'all' ? r.pipeline(s.pipeline) : null;
      if (s.scope === 'all' && !pipeline) return null;
      rigaManuale(ctx, `"${ctx.workflowName}": contiene remove_opportunity (azione distruttiva, scope "${s.scope}"${pipeline ? `, pipeline "${pipeline.name}"` : ''}): ` +
        'verificare con un contatto di prova quale opportunita\' viene tolta prima di pubblicare.');
      return passo('remove_opportunity', s.name || 'Rimuovi opportunita', {
        type: 'remove_opportunity',
        opportunity_to_be_found: s.scope,
        ...(pipeline ? { pipeline_id: pipeline.id } : {}),
      });
    },
  },
  {
    spec: 'workflow_split',
    ghl: ['workflow_split', 'transition'],
    rami: true,
    biforca: true,
    /*
     * Split casuale in N percorsi con le loro percentuali. Nessun golden: Ask AI,
     * chiesto uno split 50/50, ha scritto un find_contact (PAR 04). La forma viene
     * dallo scheletro che la UI manda all'AI Builder
     * (artifacts/test-location/ai-builder/actionConfigs.json): `transitions`, `paths`,
     * `condition: 'random-split'` ed `extras.weightDistribution` stanno DENTRO
     * `attributes` (il validatore di oggi dice "Paths is required" guardando li';
     * la forma di aprile in da-collegare.md li metteva fuori, prima del validatore).
     * Quattro posti portano gli stessi id: transitions, paths, weightDistribution e
     * `next`; nascono qui, una volta sola.
     */
    requisiti: (s) => {
      const rami = s.branches;
      if (!Array.isArray(rami) || rami.length < 2) return `workflow_split con ${Array.isArray(rami) ? rami.length : 0} percorsi: ne servono almeno due.`;
      const nomi = new Set();
      for (const [i, b] of rami.entries()) {
        if (!testo(b?.name)) return `workflow_split, percorso ${i}: manca "name".`;
        if (nomi.has(b.name)) return `workflow_split: il percorso "${b.name}" e' dichiarato due volte.`;
        nomi.add(b.name);
        if (!Number.isInteger(b.percent) || b.percent <= 0) return `workflow_split, percorso "${b.name}": "percent" deve essere un intero positivo.`;
        // `"steps": []`: percorso che termina senza fare niente, di proposito (23/09/2026,
        // come i rami di if_else e le uscite di find_opportunity/find_contact). "steps"
        // assente o di un tipo che non e' una lista lo ferma gia' checkSpec() a monte.
      }
      const somma = rami.reduce((n, b) => n + b.percent, 0);
      return somma === 100 ? null : `workflow_split: le percentuali sommano a ${somma}, devono fare 100.`;
    },
    rilettura(mandato, riletto) {
      const problemi = riletturaMultiPath(mandato, riletto);
      if (mandato.type !== 'workflow_split' || !riletto) return problemi;
      const a = riletto.attributes || {};
      const ids = (a.transitions || []).map((t) => t.id);
      if (JSON.stringify((a.paths || []).map((p) => p.id)) !== JSON.stringify(ids)) problemi.push(`workflow_split "${mandato.name}": paths e transitions non portano gli stessi id`);
      if (JSON.stringify(Object.keys(a.extras?.weightDistribution || {}).sort()) !== JSON.stringify([...ids].sort())) problemi.push(`workflow_split "${mandato.name}": weightDistribution non combacia con i percorsi`);
      return problemi;
    },
    compila(s, { path, compila }) {
      const uscite = s.branches.map((b) => {
        const id = uid();
        return {
          b,
          transizione: { id, name: b.name, condition: b.name, conditionType: 'default', isPrimaryBranch: false, description: '', attributes: {} },
          nodo: { id, name: b.name, type: 'transition', attributes: {}, condition: b.name, conditionType: 'default', isPrimaryBranch: false, cat: 'transition' },
        };
      });
      const percorsi = [];
      for (const [i, u] of uscite.entries()) {
        const passi = compilaPassi(u.b.steps, `${path || ''}/branches/${i}/steps`, compila);
        if (!passi) return null;
        percorsi.push({ nodo: u.nodo, passi });
      }
      const name = s.name || 'Split';
      return {
        ...passo('workflow_split', name, {
          name,
          cat: 'multi-path',
          transitions: uscite.map((u) => u.transizione),
          type: 'workflow_split',
          paths: uscite.map((u) => ({ name: u.b.name, id: u.transizione.id })),
          condition: 'random-split',
          extras: { weightDistribution: Object.fromEntries(uscite.map((u) => [u.transizione.id, u.b.percent])) },
        }),
        cat: 'multi-path',
        convertToMultipath: true,
        percorsi,
      };
    },
  },
  {
    spec: 'add_to_workflow',
    ghl: ['add_to_workflow'],
    /*
     * Mette il contatto in un altro workflow. Il server vuole `workflow_id` come
     * STRINGA (con un array: "Workflow: Expected string, received array", campagna
     * 11/09) e `input_trigger_params` booleano; senza workflow Ask AI prende
     * "Workflow is required." (par-add_to_workflow). Il workflow si risolve per nome o
     * id contro l'inventario (`workflowsPublic` di discover): mai un nome al posto
     * dell'id.
     */
    requisiti: (s) => {
      if (!testo(s.workflow)) return 'add_to_workflow senza "workflow": non si sa in quale workflow mettere il contatto.';
      if (s.passTriggerData !== undefined && typeof s.passTriggerData !== 'boolean') return 'add_to_workflow: "passTriggerData" deve essere true o false.';
      if (s.allowPublished !== undefined && typeof s.allowPublished !== 'boolean') return 'add_to_workflow: "allowPublished" deve essere true o false.';
      return null;
    },
    compila(s, { r, ctx }) {
      /*
       * Tre regole, dal revisore del 23/09:
       *   - un FRATELLO (workflow dello stesso spec) sul server si chiama col prefisso della
       *     run ("[A] Nome"): si cerca quello. Se non c'e' ancora (prima scrittura), errore:
       *     il nome senza prefisso potrebbe essere un workflow del cliente omonimo.
       *     Serve `ctx.run` e `ctx.fratelli` da compile.mjs (`risolviWorkflow`, comune.mjs).
       *   - il giro su se stesso si guarda per ID dopo la risoluzione, non per nome;
       *   - un workflow PUBBLICATO come destinazione mette contatti veri in un'automazione
       *     che gira: serve `allowPublished: true` esplicito, e resta una riga manuale.
       */
      const elenco = r.inv.workflowsPublic;
      const prefisso = ctx.run ? `[${ctx.run}] ` : null;
      const norma = (x) => String(x ?? '').trim().toLowerCase();
      const wf = risolviWorkflow(r, ctx, s.workflow, { passo: 'add_to_workflow' });
      if (!wf) return null;
      const propri = new Set((elenco || [])
        .filter((w) => [ctx.finalName, ctx.workflowName, prefisso ? legacyFinalName(ctx.run,ctx.workflowName) : null].some((n) => n && norma(n) === norma(w.name)))
        .map((w) => w.id));
      if (propri.has(wf.id) || (ctx.finalName && norma(wf.name) === norma(ctx.finalName)) || norma(wf.name) === norma(ctx.workflowName) || (prefisso && norma(wf.name) === norma(legacyFinalName(ctx.run,ctx.workflowName)))) {
        return r.fail(`"${ctx.workflowName}": add_to_workflow verso se stesso (${wf.id}). Un contatto che rientra nel workflow da cui parte gira in tondo.`);
      }
      if (!cancelloPubblicato(r, ctx, s, wf, { passo: 'add_to_workflow',
        effetto: "metterebbe contatti veri in un'automazione che gira" })) return null;
      return passo('add_to_workflow', s.name || 'Aggiungi al workflow', {
        input_trigger_params: s.passTriggerData ?? false,
        type: 'add_to_workflow',
        workflow_id: wf.id,
      });
    },
  },
  {
    spec: 'drip',
    ghl: ['drip'],
    /*
     * Fa passare i contatti a lotti: `batchSize` contatti ogni `interval`. Forma: golden
     * par-drip (riletta, validata sui soli passi). `interval` e' un oggetto
     * `{ timeUnit, value }`: con un numero il server risponde "Interval: Expected
     * object" (campagna 11/09). Le unita' sono l'insieme chiuso della UI
     * (`intervalUnitOptions`: minutes, hours, days).
     */
    requisiti: (s) => {
      if (!Number.isInteger(s.batchSize) || s.batchSize <= 0) return 'drip senza "batchSize" intero positivo: quanti contatti per lotto?';
      const i = s.interval;
      if (!i || typeof i !== 'object') return 'drip senza "interval" ({ "value": n, "unit": "minutes"|"hours"|"days" }).';
      if (!['minutes', 'hours', 'days'].includes(i.unit)) return `drip: "interval.unit" ${JSON.stringify(i.unit)} non ammessa: minutes, hours o days.`;
      if (!Number.isInteger(i.value) || i.value <= 0) return 'drip: "interval.value" deve essere un intero positivo.';
      return null;
    },
    compila(s) {
      return passo('drip', s.name || 'Drip', {
        batchSize: s.batchSize,
        interval: { timeUnit: s.interval.unit, value: s.interval.value },
      });
    },
  },
  {
    spec: 'goto',
    ghl: ['goto'],
    // Non `rami: true` (non ha sotto-catene), ma `biforca: true` si': deve essere
    // l'ultimo passo della sua catena, come un router o un multi-path. Da'
    // a preflightSpec (compile.mjs) un secondo cancello, prima di chain(): un goto
    // messo in mezzo si ferma li' con un messaggio generico ("non e' l'ultimo passo
    // della catena"), e chain() lo ferma comunque con un messaggio piu' preciso.
    biforca: true,
    /*
     * Salta a un passo che viene prima sullo stesso workflow ("Not Found: crea
     * l'opportunita', poi vai al primo passo di invio SMS" del documento ERA) — mai
     * in avanti, mai a un nome che non esiste. Si riferisce al bersaglio per il suo
     * `name`, non con un campo `label` a parte: `compileStep()` (compile.mjs, del
     * lead) passa a `voce.compila` solo il passo grezzo dello spec e restituisce
     * esattamente cio' che la voce scrive, senza unire altri campi dello spec — un
     * `label` scritto qui non sopravviverebbe fino a chain() se il passo bersaglio
     * lo compila un'ALTRA famiglia (sms, email, ...). `name` invece c'e' sempre,
     * su ogni voce di ogni famiglia: e' l'unico campo comune a tutti i passi
     * compilati, e la forma piu' semplice per non chiedere una modifica al lead.
     *
     * Forma catturata dal vivo sull'editor di test-location il 23/09/2026 (quarto
     * livello di prova, non un probe API): `{ type: 'goto', attributes: {
     * targetNodeId: <id>, type: 'goto' } }`, senza `next`. Provata due volte,
     * entrambe scritte e rilette identiche, poi cancellate — in catena semplice
     * (workflow di scarto con wait + sms + goto verso il wait) e dentro l'uscita
     * "not_found" di un find_opportunity (goto verso un passo della sua uscita
     * "found"): in nessuno dei due il server ha protestato. Dentro un ramo di
     * `if_else` invece il server lo rifiuta ("Router branches must be
     * straight-line"): resta in VIETATI_NEI_RAMI, sopra, non cambiato da questa voce.
     *
     * La risoluzione del nome in un id vero, il controllo che il bersaglio venga
     * prima di questo punto e il controllo del ciclo stretto (un goto all'indietro
     * senza un'attesa nel mezzo non si fermerebbe mai) stanno in chain() (wf.mjs,
     * `risolviGoto`): solo li' si vede l'intero albero gia' compilato. Qui la voce
     * scrive solo il segnaposto `_gotoTo`, che chain() consuma e toglie: non deve
     * mai arrivare al server.
     */
    requisiti: (s) => (testo(s.to) ? null : 'goto senza "to": a quale passo (per "name") deve saltare?'),
    compila(s) {
      return { ...passo('goto', s.name || 'Vai a', { type: 'goto' }), _gotoTo: s.to };
    },
  },
];
