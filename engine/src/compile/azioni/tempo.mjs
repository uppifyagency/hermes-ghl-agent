// Famiglia 2: tempo, date e calcoli.
// Vedi knowledge/compilatore-famiglie.md per come si aggiunge una voce.
//
// Da dove viene ogni forma (niente e' indovinato):
//   - `wait` a tempo, ad appuntamento, a data: golden Ask AI riletti dal server
//     (tests/fixtures/golden-askai/era-wait*.json, par-wait.*.json). Gli insiemi chiusi
//     (quando, cosa fare se la data e' passata) vengono dal componente WaitStepV2 della
//     UI (~/.cache/askai-bundle sulla VM), non dal golden: il golden li usa, non li elenca.
//   - `event_start_date`, `update_appointment_status`: golden Ask AI riletti su test-location.
//   - `math_operation`, `datetime_formatter`, `number_formatter`, `update_custom_value`:
//     il golden di Ask AI e' una forma RIFIUTATA ("Action is required"), quindi da li'
//     vengono solo il tipo e le chiavi. I valori ammessi (`actionOptions`, operatori,
//     formati) sono letti dalle classi della UI nel bundle (index.js), una per azione.
import { A, uid } from '../../ghl/wf-schema.mjs';
import { passo, risolviPerNome, testo } from '../comune.mjs';
import { compilaCondizione, rigaManuale, riletturaMultiPath } from './opportunita.mjs';

/*
 * Unita' d'attesa viste in un payload reale: `minutes` dal probe del builder,
 * `hours` e `days` dai 26 workflow consegnati. Le altre non sono vietate, sono
 * non confermate: e su questa API un valore non confermato viene accettato e
 * non fa quello che dice (CLAUDE.md, regola 5). Per aggiungerne una: un probe,
 * una rilettura, poi questa riga.
 */
export const UNITA_ATTESA = new Set(['minutes', 'hours', 'days']);

/*
 * Il Wait a tempo della UI non ha mesi: `startAfterTypeOptions` (bundle WaitStepV2, letto il
 * 05/12/2026) offre seconds, minutes, hour, days; i mesi esistono solo nell'offset
 * dall'appuntamento (`distributed`). Un tempo della fonte in mesi si scrive in giorni con
 * questa conversione, la stessa che il revisore accetta (VINCOLI_COMPILATORE in authoring.mjs).
 */
export const giorniPerMesi = (mesi) => Math.round((mesi * 365) / 12);
const MESI_PER_UNITA = { month: 1, months: 1, year: 12, years: 12 };

function unitaNonConfermata(unit, value, maxGiorni = Infinity) {
  const base = `unita' d'attesa "${unit}" non confermata su questa API. Confermate: ${[...UNITA_ATTESA].join(', ')}.`;
  const mesi = MESI_PER_UNITA[unit];
  if (!mesi) return base;
  const giorni = giorniPerMesi(value * mesi);
  if (giorni > maxGiorni) return `${base} ${value} ${unit} = ${giorni} days, oltre i ${maxGiorni} giorni che questa attesa sa scrivere: va in manual_checklist.`;
  return `${base} Un tempo in mesi o anni si scrive in days, arrotondando mesi*365/12: ${value} ${unit} = ${giorni} days.`;
}

/*
 * Cosa fa l'attesa se l'appuntamento (o la scadenza della fattura) e' gia' passato. Enum
 * della UI (`y8` nel bundle): skip, next, specific-step, exit. `specific-step` vuole
 * l'id di uno step di destinazione, che lo spec non sa nominare: non collegato.
 */
const SE_PASSATO_APPUNTAMENTO = new Set(['skip', 'next', 'exit']);
/* Lo stesso per la data fissa (WaitStepV2: passed-exit|next|skip|specific-step). */
const SE_PASSATA_DATA = new Set(['skip', 'next', 'exit']);
/*
 * Senza `ifPassed` l'attesa salta le comunicazioni in uscita fino alla prossima attesa
 * (UI: "Skip all outbound communication actions, till next wait or Event Start Date
 * action"). Regola dei revisori del 29/10/2026: un reminder "il giorno prima" non parte
 * se l'appuntamento e' a meno di un giorno. `next` o `exit` solo se la fonte li chiede.
 */
const SE_PASSATO_DEFAULT = 'skip';
/* Limiti per unita' che la UI applica al tempo "distribuito" (`v5` nel bundle). */
const MAX_DISTRIBUITO = { days: 30, hours: 23, minutes: 59 };
const MINUTI = { minutes: 1, hours: 60, days: 1440 };

const numeroPositivo = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const intero = (v) => Number.isInteger(v);
const variabile = (v) => typeof v === 'string' && /^\{\{\s*[\w.]+\s*\}\}$/.test(v.trim());

/*
 * Attesa fino a una data dell'opportunita' (specific_date con data dinamica). Per campo,
 * il merge tag che la UI offre nel selettore della data dinamica. Fonte: Ask AI su
 * test-location il 05/11/2026, salvato e riletto
 * (artifacts/test-location/askai-v3/semplice-1793863494947/readback.json): before con 7, 3 e
 * 1 giorni, e on. Un campo data custom dell'opportunita' non entra: la UI ha due forme
 * plausibili del merge tag ({{opportunity.<id>}}, {{opportunity.custom_fields.<id>}}) e
 * nessuna e' stata vista scattare.
 */
const DATE_OPPORTUNITA = {
  forecast_expected_close_date: '{{opportunity.forecast_expected_close_date}}',
};
/* Quando procede rispetto alla data: `on` il giorno stesso, `before` N giorni prima. */
const QUANDO_DATA_OPPORTUNITA = new Set(['before', 'on']);
/* Oltre un anno prima della chiusura prevista e' quasi certo un errore di unita' nello spec. */
const MAX_GIORNI_PRIMA = 365;

/** Le varianti di `wait` che lo spec puo' chiedere: una chiave per variante. */
function varianteAttesa(s) {
  const chiavi = ['appointment', 'overdue', 'date', 'opportunityDate'].filter((k) => s[k] !== undefined);
  if (chiavi.length > 1) return { errore: `attesa con piu' varianti insieme (${chiavi.join(', ')}): scegline una.` };
  return { variante: chiavi[0] || 'time' };
}

/** Offset relativo (appuntamento, fattura scaduta) -> errore o null. */
function requisitiOffset(o, chiave) {
  if (!o || typeof o !== 'object') return `attesa "${chiave}" senza offset: serve { when, value, unit }.`;
  if (!['before', 'after'].includes(o.when)) {
    return `attesa "${chiave}" con "when" ${JSON.stringify(o.when)}: usa before o after.`;
  }
  if (chiave === 'overdue' && o.when !== 'after') return 'attesa "overdue" con "when" before: una fattura e\' scaduta solo dopo la scadenza, usa after.';
  if (!numeroPositivo(o.value) || !intero(o.value)) {
    return `attesa "${chiave}" senza durata utile ("value": ${JSON.stringify(o.value)}): senza, lo step non aspetta.`;
  }
  if (!UNITA_ATTESA.has(o.unit)) return unitaNonConfermata(o.unit, o.value, MAX_DISTRIBUITO.days);
  if (o.value * MINUTI[o.unit] > MAX_DISTRIBUITO.days * 1440 + 23 * 60 + 59) {
    return `attesa "${chiave}" oltre 30 giorni: la UI la esprime in mesi, forma non ancora provata.`;
  }
  return null;
}

/** "10:00" -> ora 1-12 e AM/PM come le scrive la UI (WaitStepV2: n%12, 0 -> 12). */
function ora12(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return { hour, minute: m, period: h >= 12 ? 'PM' : 'AM' };
}

/** Le parti comuni a ogni `wait`: stesso involucro in tutti i golden. */
const attesa = (name, type, extra) => passo('wait', name, {
  type,
  convertToMultipath: false,
  hybridActionType: 'wait',
  isHybridAction: true,
  name,
  cat: 'action',
  transitions: [],
  ...extra,
});

/** Offset in minuti -> giorni/ore/minuti entro i limiti della UI. */
function distribuito(value, unit) {
  let resto = value * MINUTI[unit];
  const days = Math.floor(resto / 1440); resto -= days * 1440;
  const hours = Math.floor(resto / 60); resto -= hours * 60;
  return { months: 0, days, hours, minutes: resto };
}

const TIPI_APPUNTAMENTO = new Set(['new', 'confirmed', 'cancelled', 'showed', 'noshow', 'invalid']);

/* datetime_formatter: `actionOptions`, `dateFormatOptions`, `dateTimeFormatOptions` (bundle). */
const AZIONI_DATA = new Set(['format_date', 'format_datetime', 'compare_dates']);
const FORMATI_DATA = new Set([
  'YYYY-MM-DD', 'MM-DD-YYYY', 'MM/DD/YYYY', 'MM/DD/YY', 'DD-MM-YYYY', 'DD/MM/YYYY', 'DD/MM/YY',
  'DD MMM YYYY', 'D MMMM YYYY', 'MMMM D, YYYY', 'MMM DD, YYYY', 'MMMM Do YYYY', 'X', 'x',
]);
const FORMATI_DATA_ORA = new Set([
  'ddd MMM DD HH:mm:ss YYYY', 'MMMM DD YYYY HH:mm:ss', 'YYYY-MM-DD HH:mm:ss', 'YYYY-MM-DD hh:mm A',
  'DD/MM/YYYY HH:mm:ss', 'DD/MM/YYYY HH:mm', 'MM/DD/YYYY hh:mm A', 'MM/DD/YYYY HH:mm',
  'dddd, MMMM D, YYYY hh:mm A', 'MMM D, YYYY hh:mm:ss A', 'YYYY-MM-DDTHH:mm:ss', 'YYYY-MM-DDTHH:mm:ss.SSZ',
  'MMMM Do YYYY hh:mm A', 'MM-DD-YYYY hh:mm A', 'MM-DD-YYYY HH:mm', 'DD-MMM-YYYY hh:mm A', 'X', 'x',
]);
/* Il campo sorgente di una data: una variabile, o `current_date` (defaultFormatsForKnownFields). */
const sorgenteData = (v) => variabile(v) || v === 'current_date';

/* number_formatter: `actionOptions` e le opzioni di ogni azione (bundle, classe m6). */
const AZIONI_NUMERO = new Set(['string_to_number', 'string_to_formatted_number', 'number_to_phone', 'number_to_currency', 'random_number']);
const SEPARATORI_DECIMALI = new Set(['period', 'comma']);
const FORMATI_NUMERO = new Set(['g:comma_d:period', 'g:period_d:comma', 'g:space_d:period', 'g:space_d:comma']);
const FORMATI_TELEFONO = new Set([
  'INTERNATIONAL', 'NATIONAL', 'E164', 'RFC3966', 'INTERNATIONAL+no_country_code', 'INTERNATIONAL+no_hyphens',
  'NATIONAL+no_parenthesis', 'NATIONAL+no_symbols', 'INTERNATIONAL+no_symbols', 'RFC3966+no_tel:',
]);
// Paese, locale e valuta vengono dalla tabella `BY` del bundle (un paese -> locale, valuta):
// qui si controlla la forma (`IT`, `it-IT`, `EUR_IT`), non l'elenco intero.
const PAESE = /^[A-Z]{2}$/;
const LOCALE = /^[a-z]{2,3}-[A-Z]{2}$/;
const VALUTA = /^[A-Z]{3}_[A-Z]{2}$/;

/* math_operation: operatori per numero e per data (operatorOptionsForNumber/ForDate). */
const OPERATORI_NUMERO = new Set(['add', 'sub', 'mul', 'div']);
const OPERATORI_DATA = new Set(['add', 'sub']);
/* Il tipo del campo come lo scrive la UI (UX nel bundle): numero -> numerical, data -> date. */
const TIPO_CAMPO = { NUMERICAL: 'numerical', MONETORY: 'numerical', DATE: 'date' };

function requisitiMath(s) {
  if (!testo(s.field)) return 'math_operation senza "field": nessun campo su cui calcolare.';
  if (!OPERATORI_NUMERO.has(s.operator)) {
    return `math_operation con "operator" ${JSON.stringify(s.operator)}: usa ${[...OPERATORI_NUMERO].join(', ')}.`;
  }
  const v = s.value;
  const suData = v && typeof v === 'object';
  if (suData) {
    if (!OPERATORI_DATA.has(s.operator)) return `math_operation su una data con "operator" ${s.operator}: su una data solo add o sub.`;
    const parti = ['days', 'months', 'years'];
    if (Object.keys(v).some((k) => !parti.includes(k)) || parti.every((k) => !v[k])
      || parti.some((k) => v[k] !== undefined && (!intero(v[k]) || v[k] < 0))) {
      return 'math_operation su una data: "value" vuole { days, months, years } interi >= 0, almeno uno diverso da zero.';
    }
    return null;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return `math_operation senza "value" numerico (${JSON.stringify(v)}): il calcolo non cambia niente.`;
  if (s.operator === 'div' && v === 0) return 'math_operation: divisione per zero.';
  if (v === 0 && ['add', 'sub'].includes(s.operator)) return 'math_operation che somma o sottrae 0: lo step non cambia niente.';
  return null;
}

function requisitiDatetime(s) {
  if (!AZIONI_DATA.has(s.action)) return `datetime_formatter senza "action" valida (${JSON.stringify(s.action)}): usa ${[...AZIONI_DATA].join(', ')}.`;
  if (s.action === 'compare_dates') {
    if (!sorgenteData(s.start) || !sorgenteData(s.end)) {
      return 'datetime_formatter compare_dates senza "start" e "end" (una variabile {{...}} o current_date ciascuno).';
    }
    if (!testo(s.startFormat) || !testo(s.endFormat)) return 'datetime_formatter compare_dates senza "startFormat"/"endFormat": il formato in cui leggere le due date.';
    return null;
  }
  if (!sorgenteData(s.from)) return 'datetime_formatter senza "from": la data da formattare (una variabile {{...}} o current_date).';
  if (!testo(s.fromFormat)) return 'datetime_formatter senza "fromFormat": il formato in cui leggere la data sorgente.';
  const formati = s.action === 'format_datetime' ? FORMATI_DATA_ORA : FORMATI_DATA;
  if (!formati.has(s.toFormat)) {
    return `datetime_formatter con "toFormat" ${JSON.stringify(s.toFormat)} fuori dall'elenco della UI per ${s.action}.`;
  }
  return null;
}

function requisitiNumero(s) {
  if (!AZIONI_NUMERO.has(s.action)) return `number_formatter senza "action" valida (${JSON.stringify(s.action)}): usa ${[...AZIONI_NUMERO].join(', ')}.`;
  if (s.action === 'random_number') {
    if (typeof s.min !== 'number' || typeof s.max !== 'number' || s.max <= s.min) return 'number_formatter random_number: "min" e "max" numerici, con max > min.';
    if (!intero(s.decimals) || s.decimals < 0 || s.decimals > 3) return 'number_formatter random_number: "decimals" intero fra 0 e 3.';
    return null;
  }
  if (!variabile(s.from)) return 'number_formatter senza "from": il campo da formattare, come variabile {{...}}.';
  if (['string_to_number', 'string_to_formatted_number'].includes(s.action) && !SEPARATORI_DECIMALI.has(s.decimalMark)) {
    return `number_formatter ${s.action} senza "decimalMark" (period o comma): con quale separatore leggere i decimali.`;
  }
  if (s.action === 'string_to_formatted_number' && !FORMATI_NUMERO.has(s.outputFormat)) {
    return `number_formatter string_to_formatted_number senza "outputFormat" valido: ${[...FORMATI_NUMERO].join(', ')}.`;
  }
  if (s.action === 'number_to_phone' && (!FORMATI_TELEFONO.has(s.phoneFormat) || !PAESE.test(s.country || ''))) {
    return 'number_to_phone vuole "phoneFormat" (INTERNATIONAL, NATIONAL, E164, ...) e "country" (es. IT).';
  }
  if (s.action === 'number_to_currency' && (!LOCALE.test(s.currencyLocale || '') || !VALUTA.test(s.currencyCode || ''))) {
    return 'number_to_currency vuole "currencyLocale" (es. it-IT) e "currencyCode" (es. EUR_IT).';
  }
  return null;
}

/* ------------------------------------------------------------ wait:condition */

/*
 * Le due uscite dell'attesa a condizione, come le scrive Ask AI e le rilegge il server
 * (par-wait.condition, validate 200): `primary` quando la condizione si avvera,
 * `timeout` quando scade il tempo. Ogni uscita e' due cose con lo stesso id: la voce
 * in `attributes.transitions` e il nodo `transition` che chain() lega (percorsi).
 */
const USCITE_CONDIZIONE = [
  { when: 'met', condition: 'primary', name: 'wait', primaria: true, tipo: 'wait_condition', description: 'What will happen when specified conditions are met' },
  { when: 'timeout', condition: 'timeout', name: 'timeout', primaria: false, tipo: 'wait_timeout', description: 'What will happen after timeout' },
];

function requisitiAttesaCondizione(s) {
  const chiavi = ['tag', 'notTag', 'opportunityField', 'contactField'].filter((k) => s[k] !== undefined);
  if (chiavi.length !== 1) return `wait_condition vuole esattamente una condizione fra "tag", "notTag", "opportunityField" e "contactField" (trovate: ${chiavi.join(', ') || 'nessuna'}).`;
  if (!testo(s[chiavi[0]])) return `wait_condition con "${chiavi[0]}" vuoto.`;
  if (chiavi[0] === 'opportunityField' || chiavi[0] === 'contactField') {
    if (!['selected', 'not_selected', 'contains', 'not_contains', '==', '!=', 'has_value', 'has_no_value'].includes(s.operator || '==')) return `wait_condition: operatore ${JSON.stringify(s.operator)} non confermato sul campo custom.`;
    if (!['has_value', 'has_no_value'].includes(s.operator || '==') && (s.value === undefined || s.value === '')) return 'wait_condition su campo custom senza "value".';
  }
  const t = s.timeout;
  if (!t || !numeroPositivo(t.value) || !intero(t.value)) {
    return `wait_condition senza "timeout" utile (${JSON.stringify(t)}): serve { value, unit }; senza, chi non soddisfa la condizione resta fermo per sempre.`;
  }
  if (!UNITA_ATTESA.has(t.unit)) return unitaNonConfermata(t.unit, t.value);
  const rami = s.branches;
  if (!Array.isArray(rami) || !rami.length) return 'wait_condition senza "branches": nessuna uscita ha passi. Uscite: met, timeout.';
  const viste = new Set();
  for (const [i, b] of rami.entries()) {
    if (!USCITE_CONDIZIONE.some((u) => u.when === b?.when)) return `wait_condition, ramo ${i}: "when" deve essere met o timeout (trovato ${JSON.stringify(b?.when)}).`;
    if (viste.has(b.when)) return `wait_condition: l'uscita "${b.when}" e' dichiarata due volte.`;
    viste.add(b.when);
    if (!Array.isArray(b.steps)) return `wait_condition, uscita "${b.when}": "steps" deve essere una lista.`;
    if (!b.steps.length && s.allowEmptyExit !== true && b.end !== true) return `wait_condition, uscita "${b.when}": nessun passo; dichiara "allowEmptyExit": true se l'uscita termina il workflow.`;
  }
  return null;
}

/* array_functions: `actionOptions`, `updateAttributesFields`, `UIe` (bundle, classe i4). */
const OPERAZIONI_ARRAY = new Set(['sum', 'min', 'max', 'average', 'count']);
const FORMATI_TESTO = new Set(['comma_separated', 'bulleted_list', 'numbered_list', 'custom_separator']);
/*
 * Collegate solo le azioni che il validatore giudica sui campi del passo. `find`,
 * `filter` e `line_items` vogliono chiavi che la UI controlla contro `referenceObject`
 * (areFieldsValid), cioe' contro la risposta di test del passo sorgente: lo spec non la
 * porta, e scriverle a occhio e' indovinare.
 */
const AZIONI_ARRAY = new Set(['find_by_index', 'math_functions', 'format_as_text']);

function requisitiArray(s) {
  if (!AZIONI_ARRAY.has(s.action)) {
    return `array_functions con "action" ${JSON.stringify(s.action)}: collegate ${[...AZIONI_ARRAY].join(', ')}. find, filter e line_items vogliono la risposta di test del passo sorgente.`;
  }
  if (!variabile(s.from)) return 'array_functions senza "from": l\'array sorgente come variabile, es. {{custom_code.1.output.items}}.';
  if (s.action === 'find_by_index' && (!intero(s.index) || s.index < 0)) return 'array_functions find_by_index senza "index" intero >= 0.';
  if (s.action === 'math_functions') {
    if (!testo(s.key)) return 'array_functions math_functions senza "key": il campo degli elementi su cui calcolare.';
    if (s.operations !== undefined && (!Array.isArray(s.operations) || !s.operations.length || s.operations.some((o) => !OPERAZIONI_ARRAY.has(o)))) {
      return `array_functions math_functions: "operations" fra ${[...OPERAZIONI_ARRAY].join(', ')}.`;
    }
  }
  if (s.action === 'format_as_text') {
    if (!testo(s.detailField)) return 'array_functions format_as_text senza "detailField": il campo degli elementi da scrivere.';
    if (!FORMATI_TESTO.has(s.displayFormat)) return `array_functions format_as_text senza "displayFormat" valido: ${[...FORMATI_TESTO].join(', ')}.`;
    if (s.displayFormat === 'custom_separator' && !testo(s.separator)) return 'array_functions format_as_text custom_separator senza "separator".';
  }
  return null;
}

export const azioni = [
  {
    spec: 'wait_condition',
    ghl: ['wait:condition'],
    rami: true,
    biforca: true,
    rilettura: riletturaMultiPath,
    /*
     * Aspetta finche' il contatto ha (o non ha) un tag, con un tempo massimo, e biforca:
     * `met` se la condizione si avvera, `timeout` se scade il tempo. E' un multi-path:
     * deve essere l'ultimo passo della sua catena, e i passi successivi stanno dentro le
     * uscite. Voce separata da `wait` perche' `biforca` vale per tutta la voce.
     *
     *   { type: 'wait_condition', tag: 'risposto', timeout: { value: 3, unit: 'days' },
     *     branches: [{ when: 'met', steps: [...] }, { when: 'timeout', steps: [...] }] }
     *
     * Su un campo custom la condizione e' quella del router (compilaCondizione).
     * La condizione sul tag e' quella del golden (contact_detail/tags, index-of-true;
     * index-of-false per notTag, lo stesso insieme chiuso del router). Il nome del tag
     * passa dal Resolver: un quasi-omonimo aspetterebbe un tag che nessuno mette.
     */
    requisiti: requisitiAttesaCondizione,
    compila(s, { r, ctx, path, compila }) {
      const isCustom = s.opportunityField !== undefined || s.contactField !== undefined;
      const tag = isCustom ? null : r.tag(s.tag ?? s.notTag);
      const field = s.opportunityField !== undefined ? r.opportunityCustomField(s.opportunityField)
        : s.contactField !== undefined ? r.customField(s.contactField) : null;
      if ((!isCustom && !tag) || (isCustom && !field)) return null;
      const uscite = USCITE_CONDIZIONE.map((u) => ({ ...u, id: uid() }));
      const percorsi = [];
      for (const u of uscite) {
        const i = s.branches.findIndex((b) => b.when === u.when);
        const passi = [];
        for (const [j, x] of (i < 0 ? [] : s.branches[i].steps).entries()) {
          const c = compila(x, `${path || ''}/branches/${i}/steps/${j}`);
          if (!c) return null;
          if (!c.dropped) passi.push(c);
        }
        const attributes = { type: u.tipo, description: u.description };
        percorsi.push({
          nodo: {
            id: u.id, type: 'transition', name: u.name, cat: 'transition',
            condition: u.condition, conditionType: 'user-defined', isPrimaryBranch: u.primaria, attributes,
          },
          passi,
        });
      }
      const name = s.name || (tag ? `Aspetta il tag "${tag}" (massimo ${s.timeout.value} ${s.timeout.unit})` : `Aspetta il campo custom "${field.name}" (massimo ${s.timeout.value} ${s.timeout.unit})`);
      let customCondition;
      if (isCustom) {
        const c = compilaCondizione(s, r);
        if (!c) return null;
        // La UI salva la condizione dell'attesa senza id e operator (knowledge/azioni/condizione-campo-custom.md).
        const { id, operator, ...condizioneUI } = c;
        customCondition = condizioneUI;
        if (s.opportunityField !== undefined) {
          rigaManuale(ctx, `"${ctx.workflowName}": NON VERIFICATO, l'attesa "${s.name || field.name}" aspetta il campo opportunita' "${field.name}": ` +
            "nell'editor dell'attesa la UI offre solo i campi del contatto e mostra l'id grezzo; che il server valuti la condizione non e' provato.");
        }
      } else {
        customCondition = {
          conditionType: 'contact_detail',
          conditionSubType: 'tags',
          conditionOperator: s.notTag !== undefined ? 'index-of-false' : 'index-of-true',
          conditionValue: [tag],
        };
      }
      return {
        ...passo('wait', name, {
          type: 'condition',
          convertToMultipath: true,
          hybridActionType: 'wait',
          isHybridAction: true,
          name,
          cat: 'multi-path',
          transitions: uscite.map((u) => ({
            condition: u.condition,
            conditionType: 'user-defined',
            isPrimaryBranch: u.primaria,
            name: u.name,
            attributes: { type: u.tipo, description: u.description },
            id: u.id,
          })),
          // Con `condition.segments` al primo livello la UI segna l'attesa «At least one condition
          // branch is required» (knowledge/azioni/condizione-campo-custom.md, 02/12/2026).
          condition: {
            branches: [{
              id: uid(),
              name: 'Branch',
              operator: 'and',
              segments: [{ operator: 'and', conditions: [{ ...customCondition, isWait: true }] }],
            }],
            operator: 'and',
            if: true,
            conditionName: 'Condition',
            version: 1,
            noneBranchName: 'None',
          },
          startAfter: { when: 'after', type: s.timeout.unit, value: s.timeout.value },
        }),
        cat: 'multi-path',
        convertToMultipath: true,
        percorsi,
      };
    },
  },
  {
    spec: 'wait',
    ghl: ['wait:time', 'wait:appointment', 'wait:overdue', 'wait:specific_date'],
    /*
     * Quattro attese, una chiave per ognuna:
     *   { value, unit }                                      a tempo (dall'ingresso nello step)
     *   { appointment: { when, value, unit }, ifPassed }     rispetto all'appuntamento del trigger
     *   { overdue: { when: 'after', value, unit }, ifPassed } dopo la scadenza della fattura del trigger (invoice): nella UI e' "Invoice due date"
     *   { date: 'YYYY-MM-DD', time: 'HH:MM', ifPassed }      fino a una data fissa
     *   { opportunityDate: { field, when, days }, ifPassed } fino a una data dell'opportunita'
     * `ifPassed` (cosa fare se il momento e' gia' passato): skip, next o exit. Se manca
     * vale `skip` (SE_PASSATO_DEFAULT); un valore fuori dall'insieme resta un errore.
     * `until` (attesa legata a un campo data del contatto) resta non governata.
     */
    requisiti: (s) => {
      if (s.until) return 'attesa legata a una data (`until`) non ancora governata: serve un probe completo prima di collegarla al compilatore.';
      const { variante, errore } = varianteAttesa(s);
      if (errore) return errore;
      if (variante === 'time') {
        if (!numeroPositivo(s.value)) return `attesa senza durata utile ("value": ${JSON.stringify(s.value)}): senza, lo step non aspetta e la sequenza si schiaccia.`;
        if (!intero(s.value)) return 'attesa temporale con durata frazionaria: GHL richiede un intero; esprimere la durata in minuti interi.';
        if (!UNITA_ATTESA.has(s.unit)) return unitaNonConfermata(s.unit, s.value);
        return null;
      }
      if (variante === 'appointment' || variante === 'overdue') {
        const e = requisitiOffset(s[variante], variante);
        if (e) return e;
        if (s.ifPassed !== undefined && !SE_PASSATO_APPUNTAMENTO.has(s.ifPassed)) {
          return `attesa "${variante}" senza "ifPassed" valido (${JSON.stringify(s.ifPassed)}): dichiara cosa fa se il momento e' gia' passato, ${[...SE_PASSATO_APPUNTAMENTO].join(', ')}.`;
        }
        return null;
      }
      if (variante === 'opportunityDate') {
        const o = s.opportunityDate;
        if (!o || typeof o !== 'object') return 'attesa "opportunityDate" senza oggetto: serve { field, when, days }.';
        if (!DATE_OPPORTUNITA[o.field]) {
          return `attesa "opportunityDate" con "field" ${JSON.stringify(o.field)}: provato solo ${Object.keys(DATE_OPPORTUNITA).join(', ')}. ` +
            'Un campo data custom dell\'opportunita\' non ha ancora un merge tag provato.';
        }
        if (!QUANDO_DATA_OPPORTUNITA.has(o.when)) {
          return `attesa "opportunityDate" con "when" ${JSON.stringify(o.when)}: usa ${[...QUANDO_DATA_OPPORTUNITA].join(' o ')}.`;
        }
        if (o.when === 'before' && !(numeroPositivo(o.days) && intero(o.days))) {
          return `attesa "opportunityDate" before senza "days" utile (${JSON.stringify(o.days)}): serve un intero positivo, la UI rifiuta before con offset zero.`;
        }
        if (o.when === 'before' && o.days > MAX_GIORNI_PRIMA) {
          return `attesa "opportunityDate" before con "days" ${o.days}: oltre ${MAX_GIORNI_PRIMA} giorni, controlla l'unita' nella fonte.`;
        }
        if (o.when === 'on' && o.days !== undefined) return 'attesa "opportunityDate" on con "days": il giorno stesso non ha offset, togli "days" o usa before.';
        if (s.ifPassed !== undefined && !SE_PASSATA_DATA.has(s.ifPassed)) {
          return `attesa "opportunityDate" senza "ifPassed" valido (${JSON.stringify(s.ifPassed)}): dichiara cosa fa se la data e' gia' passata, ${[...SE_PASSATA_DATA].join(', ')}.`;
        }
        return null;
      }
      if (typeof s.date !== 'string'|| !/^\d{4}-\d{2}-\d{2}$/.test(s.date) || Number.isNaN(Date.parse(s.date))) {
        return `attesa a data senza "date" valida (${JSON.stringify(s.date)}): serve YYYY-MM-DD.`;
      }
      if (typeof s.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time)) {
        return `attesa a data senza "time" valido (${JSON.stringify(s.time)}): serve HH:MM, 24 ore.`;
      }
      if (s.ifPassed !== undefined && !SE_PASSATA_DATA.has(s.ifPassed)) {
        return `attesa a data senza "ifPassed" valido (${JSON.stringify(s.ifPassed)}): dichiara cosa fa se la data e' gia' passata, ${[...SE_PASSATA_DATA].join(', ')}.`;
      }
      return null;
    },
    compila(s) {
      const { variante } = varianteAttesa(s);
      if (variante === 'time') {
        // A.wait ha la forma di Ask AI (cat 'action') dal 23/09/2026: golden di piano rigenerati.
        return A.wait({ name: s.name, value: s.value, unit: s.unit });
      }
      if (variante === 'appointment' || variante === 'overdue') {
        const o = s[variante];
        const name = s.name || (variante === 'overdue'
          ? `Aspetta ${o.value} ${o.unit} dopo la scadenza della fattura`
          : `Aspetta fino a ${o.value} ${o.unit} ${o.when === 'before' ? 'prima' : 'dopo'} l'appuntamento`);
        /*
         * `distributed` e' lo stesso offset spezzato in giorni/ore/minuti: la UI lo
         * pretende non nullo per before/after (checkForAppointmentOffsetError) e al
         * salvataggio ricalcola value da li'. Ask AI a volte lo lascia a zero con un
         * value pieno (par-wait.appointment): noi li scriviamo coerenti.
         */
        return attesa(name, variante, {
          appointmentStartAfter: {
            when: o.when, type: o.unit, value: o.value, action_in: 0, distributed: distribuito(o.value, o.unit),
          },
          appointmentCondition: s.ifPassed ?? SE_PASSATO_DEFAULT,
          appointmentSpecificStep: '',
        });
      }
      if (variante === 'opportunityDate') {
        const o = s.opportunityDate;
        return attesa(s.name || (o.when === 'on' ? `Aspetta fino a ${o.field}` : `Aspetta fino a ${o.days} giorni prima di ${o.field}`), 'specific_date', {
          specificDateInputMode: 'dynamic',
          dynamicSpecificDate: DATE_OPPORTUNITA[o.field],
          specificDateProceed: o.when,
          ...(o.when === 'before' ? { specificDateOffsetDays: o.days } : {}),
          specificDatePassed: s.ifPassed ?? SE_PASSATO_DEFAULT,
        });
      }
      const { hour, minute, period } = ora12(s.time);
      return attesa(s.name || `Aspetta fino al ${s.date} ${s.time}`, 'specific_date', {
        specificDateInputMode: 'standard',
        specificDate: s.date,
        specificTimeHour: hour,
        specificTimeMinute: minute,
        specificTimeSecond: 0,
        specificTimePeriod: period,
        /*
         * `on`: prosegue alla data e ora indicate. Ask AI scrive `before` con offset
         * zero, che il validatore della UI marca "Wait step is not configured"
         * (gPe nel bundle): before/after vogliono un offset diverso da zero.
         */
        specificDateProceed: 'on',
        specificDateOffsetDays: 0,
        specificDateOffsetHours: 0,
        specificDateOffsetMinutes: 0,
        specificDatePassed: s.ifPassed ?? SE_PASSATO_DEFAULT,
        specificDateStep: '',
      });
    },
    rilettura(mandato, riletto) {
      const a = mandato.attributes;
      const b = riletto.attributes || {};
      const problemi = [];
      if (b.type !== a.type) problemi.push(`wait "${mandato.name}": variante ${a.type} riletta come ${b.type}`);
      const confronta = (chiave) => {
        if (a[chiave] !== undefined && JSON.stringify(b[chiave]) !== JSON.stringify(a[chiave])) {
          problemi.push(`wait "${mandato.name}": ${chiave} mandato ${JSON.stringify(a[chiave])}, riletto ${JSON.stringify(b[chiave])}`);
        }
      };
      for (const k of ['startAfter', 'appointmentStartAfter', 'appointmentCondition', 'specificDate',
        'specificTimeHour', 'specificTimeMinute', 'specificTimePeriod', 'specificDateProceed', 'specificDatePassed',
        'specificDateInputMode', 'dynamicSpecificDate', 'specificDateOffsetDays']) confronta(k);
      return problemi;
    },
  },
  {
    spec: 'event_start_date',
    ghl: ['event_start_date'],
    /*
     * Fissa la "data evento" su cui si regolano le attese successive. Collegata solo la
     * forma del golden: `custom_field` con una variabile ({{appointment.start_time}},
     * {{contact.<chiave>}}). `datetime` e `recurring` esistono (eventStartTypeOptions)
     * ma non hanno una forma riletta.
     */
    requisiti: (s) => {
      if (s.opportunityField !== undefined) return testo(s.opportunityField) ? null : 'event_start_date con "opportunityField" vuoto.';
      return variabile(s.value)
        ? null
        : `event_start_date senza "value" valido (${JSON.stringify(s.value)}): serve una variabile {{...}} con la data, es. {{appointment.start_time}}, oppure "opportunityField".`;
    },
    compila(s, { r }) {
      let value = s.value;
      if (s.opportunityField !== undefined) {
        const field = r.opportunityCustomField(s.opportunityField);
        if (!field) return null;
        if (field.dataType !== 'DATE') return r.fail(`event_start_date: il campo opportunita' "${field.name}" e' ${field.dataType}, non DATE.`);
        value = `{{opportunity.custom_fields.${field.id}}}`;
      }
      return passo('event_start_date', s.name || 'Imposta data evento', {
        event_start_type: 'custom_field',
        recurring_type: 'day_week',
        recurring_time: '00:00',
        value: value.trim(),
      });
    },
  },
  {
    spec: 'update_appointment_status',
    ghl: ['update_appointment_status'],
    requisiti: (s) => (TIPI_APPUNTAMENTO.has(s.status)
      ? null
      : `update_appointment_status senza "status" valido (${JSON.stringify(s.status)}): usa ${[...TIPI_APPUNTAMENTO].join(', ')}.`),
    compila(s) {
      return passo('update_appointment_status', s.name || `Stato appuntamento: ${s.status}`, { status_type: s.status });
    },
  },
  {
    spec: 'math_operation',
    ghl: ['math_operation'],
    /*
     * Calcolo su un campo custom del contatto (numero o data), scritto nello stesso campo
     * o in `updateField`. Nel payload vanno gli ID dei campi: la UI li mette cosi' per i
     * campi custom (transformCustomFields, fieldOptionsForUpdate).
     */
    requisiti: requisitiMath,
    compila(s, { r }) {
      const sorgente = r.customField(s.field);
      if (!sorgente) return null;
      const destinazione = s.updateField ? r.customField(s.updateField) : sorgente;
      if (!destinazione) return null;
      const tipoS = TIPO_CAMPO[sorgente.dataType];
      const tipoD = TIPO_CAMPO[destinazione.dataType];
      if (!tipoS) return r.fail(`math_operation: il campo "${sorgente.name}" e' ${sorgente.dataType}, non un numero o una data.`);
      if (tipoS !== tipoD) return r.fail(`math_operation: "${sorgente.name}" (${tipoS}) e "${destinazione.name}" (${tipoD ?? destinazione.dataType}) non sono dello stesso tipo.`);
      const suData = s.value && typeof s.value === 'object';
      if ((tipoS === 'date') !== Boolean(suData)) {
        return r.fail(`math_operation su "${sorgente.name}" (${tipoS}): "value" deve essere ${tipoS === 'date' ? '{ days, months, years }' : 'un numero'}.`);
      }
      const value = suData ? { days: s.value.days || 0, months: s.value.months || 0, years: s.value.years || 0 } : s.value;
      return passo('math_operation', s.name || 'Operazione matematica', {
        selectField: sorgente.id,
        selectFieldtype: tipoS,
        sourceCustomValueId: '',
        updateField: destinazione.id,
        updateFieldType: tipoD,
        targetCustomValueId: '',
        operators: [{ operator: s.operator, value, __id: uid() }],
      });
    },
  },
  {
    spec: 'datetime_formatter',
    ghl: ['datetime_formatter'],
    requisiti: requisitiDatetime,
    compila(s) {
      const nome = s.name || 'Formatta data';
      if (s.action === 'compare_dates') {
        return passo('datetime_formatter', nome, {
          type: 'datetime_formatter',
          action: 'compare_dates',
          compare: { type: 'date', startDate: s.start, startDateFormat: s.startFormat, endDate: s.end, endDateFormat: s.endFormat },
        });
      }
      return passo('datetime_formatter', nome, {
        type: 'datetime_formatter',
        action: s.action,
        // selectAction(): format.type = action senza "format_" (date | datetime)
        format: { type: s.action.replace('format_', ''), fromField: s.from, fromFormat: s.fromFormat, toFormat: s.toFormat },
      });
    },
  },
  {
    spec: 'number_formatter',
    ghl: ['number_formatter'],
    requisiti: requisitiNumero,
    compila(s) {
      const nome = s.name || 'Formatta numero';
      if (s.action === 'random_number') {
        return passo('number_formatter', nome, {
          type: 'number_formatter', action: 'random_number', random: { min: s.min, max: s.max, decimalPlaces: s.decimals },
        });
      }
      const options = {};
      if (['string_to_number', 'string_to_formatted_number'].includes(s.action)) options.inputDecimalMark = s.decimalMark;
      if (s.action === 'string_to_formatted_number') options.outputNumberFormat = s.outputFormat;
      if (s.action === 'number_to_phone') options.phone = { format: s.phoneFormat, countryCode: s.country };
      if (s.action === 'number_to_currency') options.currency = { currencyLocale: s.currencyLocale, currencyCode: s.currencyCode };
      // setFieldTypes(): i due tipi si leggono dal nome dell'azione, "<da>_to_<a>".
      const [da, a] = s.action.split('_to_');
      return passo('number_formatter', nome, {
        type: 'number_formatter',
        action: s.action,
        format: { fromField: s.from, fromFieldType: da, toFieldType: a.replace('formatted_', ''), options },
      });
    },
  },
  {
    spec: 'array_functions',
    ghl: ['array_functions'],
    /*
     * Opera su un array prodotto da un passo precedente (custom_code, webhook). La forma
     * degli attributi e' quella di i4 nel bundle: `action` e un oggetto con lo stesso
     * nome dell'azione. `referenceObject`/`referenceMappings`/`referencePath` non si
     * scrivono: la UI li ricava dalla risposta di test del passo sorgente
     * (attributes.output del custom_code) solo per proporre le chiavi nell'editor, e il
     * validatore non li guarda (Ike nel bundle).
     */
    requisiti: requisitiArray,
    compila(s) {
      const nome = s.name || 'Funzioni array';
      const corpo = s.action === 'find_by_index' ? { fromField: s.from, index: s.index }
        : s.action === 'math_functions' ? { fromField: s.from, key: s.key, operations: s.operations || [...OPERAZIONI_ARRAY] }
          : {
            fromField: s.from,
            detailField: s.detailField,
            displayFormat: s.displayFormat,
            ...(s.displayFormat === 'custom_separator' ? { customSeparator: s.separator } : {}),
          };
      return passo('array_functions', nome, { type: 'array_functions', action: s.action, [s.action]: corpo });
    },
  },
  {
    spec: 'update_custom_value',
    ghl: ['update_custom_value'],
    /*
     * Un custom value della location (non un campo del contatto). GHL vuole l'id:
     * col nome il validatore risponde "Referenced asset(s) missing: Custom Value".
     * I due campi sono quelli che il validatore della UI pretende (custom_value_id,
     * new_value): la forma di aprile con `value` e' di prima del validatore.
     */
    requisiti: (s) => (!testo(s.customValue)
      ? 'update_custom_value senza "customValue": quale custom value della location aggiornare.'
      : !testo(typeof s.value === 'number' ? String(s.value) : s.value)
        ? 'update_custom_value senza "value": il nuovo valore.'
        : null),
    compila(s, { r }) {
      const cv = risolviPerNome(r, { cosa: 'custom value', elenco: r.inv.customValues, valore: s.customValue });
      if (!cv) return null;
      return passo('update_custom_value', s.name || `Aggiorna ${cv.name}`, { custom_value_id: cv.id, new_value: String(s.value) });
    },
  },
];
