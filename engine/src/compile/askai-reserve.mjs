/**
 * Il testo di una voce di riserva, confrontabile a concetti: minuscole, accenti tolti, ogni
 * segno che non sia lettera o cifra ridotto a uno spazio. Cosi' "quick-reply", "QuickReply" e
 * "quick reply" sono la stessa cosa, e "interattivita'" perde l'apostrofo finale.
 */
const normalizza = (value) => String(value ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * I tre concetti la cui combinazione descrive una cosa che GHL non ha.
 *
 * Un nodo messaggio di un workflow GHL porta un solo corpo testuale: non esiste campo per
 * bottoni, quick reply o liste interattive, e l'instradamento WhatsApp del provider cambia
 * il canale di consegna, non la forma del messaggio. La regola 1 di Acme Agency scrive `sms`
 * anche dove la fonte dice WhatsApp, quindi una voce che chiede un controllo interattivo
 * "sul nodo SMS tramite provider WhatsApp" chiede l'unione di tre cose di cui la terza non
 * esiste. Ask AI non puo' costruirla, e non lo dice: ci prova.
 *
 * Misurato il 26/10/2026 su oak-street-bakery (run AI-bis): tre voci di questa forma hanno
 * consumato cinque generazioni della quota giornaliera da 48, due fallite e una chiusa
 * `unsupported`, senza un workflow consegnabile, e hanno stretto il budget per voce
 * (`capVoce`, src/askai/budget.mjs) delle voci legittime.
 *
 * Il cancello vuole tutti e tre i concetti nella stessa voce, di proposito. Una voce che
 * parla solo di SMS, o che nomina WhatsApp come canale della fonte mentre chiede un passo
 * SMS normale, e' la regola 1 applicata bene e deve passare.
 */
const CONCETTI_IMPOSSIBILI = [
  { id: 'interazione', re: /\b(pulsant\w*|botton\w*|quick repl\w*|quickrepl\w*|rispost\w+ rapid\w+|menu interattiv\w*|interattivit\w*)\b/ },
  { id: 'whatsapp', re: /\bwhatsapp\b/ },
  { id: 'sms', re: /\bsms\b/ },
];

const RIFIUTO_WHATSAPP_INTERATTIVO =
  "pulsante o quick reply WhatsApp su un passo SMS, che GHL non espone. Il nodo messaggio di un " +
  "workflow porta solo il corpo testuale, e l'instradamento WhatsApp del provider non aggiunge " +
  "controlli interattivi: Ask AI non puo' costruirla e brucia quota provandoci. Scrivi il passo " +
  'sms normale dentro "workflows" e dichiara il pulsante come limite in manual_checklist, non una ' +
  'voce di riserva.';

function interazioneImpossibile(item) {
  const testo = normalizza([item.name, item.reason, item.prompt].filter(v => typeof v === 'string').join(' '));
  return CONCETTI_IMPOSSIBILI.every(concetto => concetto.re.test(testo));
}

/**
 * Una voce che chiede di configurare, modificare o completare un workflow che esiste gia',
 * invece di crearne uno nuovo.
 *
 * Il prompt di riserva comincia sempre con "Crea un workflow chiamato ..." e vieta di
 * modificare i workflow esistenti (src/askai/regole.mjs): Ask AI puo' solo creare. Una voce
 * che chiede di cambiare un altro workflow diventa quindi un workflow in piu' accanto a
 * quello da cambiare. Su harbor-bistro (run AI1, 08/12/2026) le voci "Configurazione draft
 * interna del principale Rogito fissato ..." e "Configurazione draft interna per i workflow
 * Visita fissata ..." hanno prodotto un secondo principale: messaggi doppi ai contatti.
 *
 * Il cancello legge una frase per volta (anche fra virgole) e vuole il verbo all'infinito o
 * all'imperativo (o "configurazione"), seguito entro sei parole dall'oggetto: "workflow" o
 * "principale" con l'articolo subito davanti ("il workflow", "per i workflow", "del
 * principale"), oppure "workflow esistente" con o senza articolo. Restano fuori il plurale
 * "modifiche" e i participi ("loop da modifiche del workflow", "aggiornate dai rispettivi
 * workflow"), "email principale", "un workflow draft" che e' quello da creare, e una voce
 * che nomina il principale solo come contesto ("il principale crea gia' il task"). Passa
 * anche "non modificare il workflow principale", che ripete la regola solo-draft. La
 * terza persona coincide con l'imperativo: "crea un workflow che aggiorna il principale"
 * viene respinta, e va scritta come "crea un workflow che aggiorna un campo".
 */
const CONFIGURA_ALTRO_WORKFLOW = new RegExp(
  '(?<!\\b(?:non|senza)(?: (?:si|piu|mai))? )' +
  '\\b(?:ri)?(?:configura|configurare|configurazione|modifica|modificare|completa|completare|aggiorna|aggiornare|correggi|correggere)\\b' +
  '(?: \\w+){0,6}? (?:(?:il|i|lo|l|del|dei|dello|al|ai|allo|nel|nei|nello|sul|sui|sullo) (?:workflow|principale)\\b|(?:\\w+ )?workflow esistent\\w*)',
);

const RIFIUTO_CONFIGURA_ALTRO_WORKFLOW =
  'la voce configura o modifica un workflow esistente, ma Ask AI dalla riserva puo\' solo ' +
  'creare un workflow nuovo: ne nascerebbe un secondo accanto a quello da cambiare, con i ' +
  'messaggi doppi. Se il compilatore scrive la modifica mettila nel workflow governato dentro ' +
  '"workflows", altrimenti scrivila in manual_checklist, non una voce di riserva.';

function configuraAltroWorkflow(item) {
  return [item.name, item.reason, item.prompt]
    .filter(v => typeof v === 'string')
    .flatMap(v => v.split(/[.,;:!?\n]+/))
    .some(frase => CONFIGURA_ALTRO_WORKFLOW.test(normalizza(frase)));
}

export function reserveErrors(spec) {
  if (spec?.askai_reserve === undefined) return [];
  if (!Array.isArray(spec.askai_reserve)) return ['askai_reserve deve essere una lista'];
  const errors = [], names = new Set();
  for (const [i, item] of spec.askai_reserve.entries()) {
    const at = `askai_reserve[${i}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push(`${at}: oggetto richiesto`); continue; }
    for (const key of ['name', 'source_section', 'reason', 'prompt']) {
      if (typeof item[key] !== 'string' || !item[key].trim()) errors.push(`${at}: ${key} obbligatorio`);
    }
    if (typeof item.name === 'string' && /[\r\n"`]/.test(item.name)) errors.push(`${at}: nome non valido`);
    for (const key of ['prompt', 'reason', 'source_section']) {
      if (typeof item[key] === 'string' && item[key].includes('```')) errors.push(`${at}: ${key} con fence vietato`);
    }
    if (interazioneImpossibile(item)) errors.push(`${at}: ${RIFIUTO_WHATSAPP_INTERATTIVO}`);
    if (configuraAltroWorkflow(item)) errors.push(`${at}: ${RIFIUTO_CONFIGURA_ALTRO_WORKFLOW}`);
    if (names.has(item.name)) errors.push(`${at}: nome duplicato`);
    names.add(item.name);
  }
  return errors;
}
export function reserveChecklist(spec) {
  return (spec.askai_reserve || []).map(item =>
    `Riserva Ask AI "${item.name}" (fonte ${item.source_section}): ${item.reason}. Verificare referto separato; non è una voce verificata dal compilatore.`);
}
