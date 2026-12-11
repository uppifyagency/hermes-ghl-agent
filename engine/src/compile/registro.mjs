// Registro delle voci del compilatore: ogni azione e ogni trigger che lo spec puo'
// nominare, con la sua traduzione in JSON GHL.
//
// Le voci stanno in un modulo per famiglia, perche' quattro persone ci lavorano in
// parallelo e compile.mjs non deve diventare il file che tutti toccano:
//
//   src/compile/azioni/base.mjs           lead: tag, campi, goal, codice, webhook, assign_contact
//   src/compile/azioni/opportunita.mjs    famiglia 1: opportunita' e rami
//   src/compile/azioni/tempo.mjs          famiglia 2: tempo e date
//   src/compile/azioni/comunicazione.mjs  famiglia 3: messaggi al contatto e al team
//   src/compile/azioni/integrazioni.mjs   famiglia 3: integrazioni esterne
//   src/compile/trigger/base.mjs          trigger gia' collegati
//   src/compile/trigger/eventi.mjs        famiglia 4: trigger nuovi
//
// Aggiungere una voce = aggiungere un oggetto all'array del proprio modulo. Un modulo
// nuovo = una riga qui sotto. Come si scrive una voce: knowledge/compilatore-famiglie.md.
//
// Il registro si controlla da solo quando viene importato: due voci con lo stesso
// nome, una voce senza `compila`, un'azione senza `requisiti` (regola 7) fermano il
// caricamento con il nome dei due file in conflitto. E' il posto dove due famiglie
// che si pestano se ne accorgono, invece di scoprirlo su un workflow del cliente.
import * as base from './azioni/base.mjs';
import * as opportunita from './azioni/opportunita.mjs';
import * as tempo from './azioni/tempo.mjs';
import * as comunicazione from './azioni/comunicazione.mjs';
import * as integrazioni from './azioni/integrazioni.mjs';
import * as triggerBase from './trigger/base.mjs';
import * as eventi from './trigger/eventi.mjs';

const MODULI_AZIONI = [
  ['azioni/base.mjs', base],
  ['azioni/opportunita.mjs', opportunita],
  ['azioni/tempo.mjs', tempo],
  ['azioni/comunicazione.mjs', comunicazione],
  ['azioni/integrazioni.mjs', integrazioni],
  ['azioni/contatto.mjs', await import('./azioni/contatto.mjs')],
];

const MODULI_TRIGGER = [
  ['trigger/base.mjs', triggerBase],
  ['trigger/eventi.mjs', eventi],
];

const CAMPI_AZIONE = new Set([
  'spec', 'alias', 'ghl', 'requisiti', 'senzaRequisiti', 'destinatario', 'messaggioAlContatto', 'contenuto',
  'rami', 'biforca', 'compila', 'rilettura', 'nota',
]);
const CAMPI_TRIGGER = new Set(['kind', 'alias', 'ghl', 'requisiti', 'filtro', 'compila', 'rilettura', 'nota']);

function costruisci(moduli, { chiave, esporta, campi, azione }) {
  const perNome = new Map();
  const tutte = [];
  for (const [file, mod] of moduli) {
    const voci = mod[esporta];
    if (!Array.isArray(voci)) throw new Error(`registro: ${file} non esporta un array "${esporta}"`);
    for (const voce of voci) {
      const nome = voce?.[chiave];
      if (typeof nome !== 'string' || !nome.trim()) throw new Error(`registro: ${file} ha una voce senza "${chiave}"`);
      const ignoti = Object.keys(voce).filter((k) => !campi.has(k));
      if (ignoti.length) throw new Error(`registro: ${file}, voce "${nome}": campi non previsti ${ignoti.join(', ')}`);
      if (typeof voce.compila !== 'function') throw new Error(`registro: ${file}, voce "${nome}" senza compila()`);
      if (!Array.isArray(voce.ghl)) throw new Error(`registro: ${file}, voce "${nome}" senza "ghl" (array dei tipi GHL prodotti)`);
      if (azione && typeof voce.requisiti !== 'function' && typeof voce.senzaRequisiti !== 'string') {
        throw new Error(
          `registro: ${file}, voce "${nome}" senza requisiti(). Regola 7: un campo che manca e' un errore. ` +
          'Se la voce davvero non ha campi obbligatori, scrivi senzaRequisiti: "<perche\'>".',
        );
      }
      for (const n of [nome, ...(voce.alias || [])]) {
        const gia = perNome.get(n);
        if (gia) throw new Error(`registro: "${n}" e' dichiarato due volte, in ${gia.file} e in ${file}`);
        perNome.set(n, { voce, file });
      }
      tutte.push({ voce, file });
    }
  }
  return { perNome, tutte };
}

/** Costruisce un registro da una lista `[file, modulo]`: serve ai test dei controlli. */
export const costruisciRegistro = (moduli, tipo = 'azioni') => (tipo === 'azioni'
  ? costruisci(moduli, { chiave: 'spec', esporta: 'azioni', campi: CAMPI_AZIONE, azione: true })
  : costruisci(moduli, { chiave: 'kind', esporta: 'trigger', campi: CAMPI_TRIGGER, azione: false }));

const AZIONI = costruisciRegistro(MODULI_AZIONI, 'azioni');
const TRIGGER = costruisciRegistro(MODULI_TRIGGER, 'trigger');

/** La voce di un passo dello spec (`step.type`), o undefined. Gli alias portano alla stessa voce. */
export const voceAzione = (type) => AZIONI.perNome.get(type)?.voce;

/** La voce di un trigger dello spec (`trigger.kind`), o undefined. */
export const voceTrigger = (kind) => TRIGGER.perNome.get(kind)?.voce;

/** Ogni nome di passo che lo spec puo' usare, alias compresi. */
export const nomiAzioni = () => new Set(AZIONI.perNome.keys());
export const nomiTrigger = () => new Set(TRIGGER.perNome.keys());

/** Elenco per chi deve leggere il registro intero (test, parita', documentazione). */
export const vociAzioni = () => AZIONI.tutte.map(({ voce, file }) => ({ ...voce, file }));
export const vociTrigger = () => TRIGGER.tutte.map(({ voce, file }) => ({ ...voce, file }));

/**
 * Il filtro che i requisiti di un trigger vogliono, per tipo GHL. `field` e' la condizione che
 * `compila` scrive per soddisfarli (`filtro` della voce), o null se il filtro non e' un field solo;
 * `motivo` e' cio' che `requisiti` dice di un trigger senza campi. Lo legge la rilettura di Ask AI
 * (src/askai/sostanza.mjs): un trigger senza quel filtro scatta su ogni evento della location.
 */
export function filtriTrigger() {
  const out = new Map();
  for (const { voce } of TRIGGER.tutte) {
    const motivo = voce.requisiti?.({ kind: voce.kind });
    if (motivo) for (const g of voce.ghl) out.set(g, { kind: voce.kind, field: voce.filtro ?? null, motivo });
  }
  return out;
}

/**
 * La copertura nella forma di `COMPILATORE` in scripts/parita-askai.mjs: tipo GHL
 * (con la variante, es. `wait:time`) -> nome nello spec.
 */
export function copertura() {
  const action = {};
  for (const { voce } of AZIONI.tutte) {
    for (const g of voce.ghl) action[g] = { spec: voce.alias?.length ? `${voce.spec} (alias ${voce.alias.join(', ')})` : voce.spec };
  }
  const trigger = {};
  for (const { voce } of TRIGGER.tutte) for (const g of voce.ghl) trigger[g] = { spec: voce.kind };
  return { action, trigger };
}

/* ------------------------------------------------------------------ rilettura */

const oggetto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Le chiavi (a punti) di un oggetto; gli array sono foglie. */
export function chiaviProfonde(v, prefisso = '') {
  if (!oggetto(v)) return [];
  const out = [];
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined) continue;
    const p = prefisso ? `${prefisso}.${k}` : k;
    out.push(p);
    out.push(...chiaviProfonde(x, p));
  }
  return out;
}

const leggiPercorso = (v, p) => p.split('.').reduce((acc, k) => (acc == null ? undefined : acc[k]), v);

/**
 * Cosa la rilettura deve trovare per uno step: lo stesso tipo, lo stesso involucro
 * (`workflowsActionType`), e ogni campo mandato ancora presente. E' la trappola dei
 * «campi che spariscono» (knowledge/trappole/api-scrittura.md): il server risponde 200
 * e butta un attributo che non conosce. La voce puo' aggiungere controlli suoi con
 * `rilettura(mandato, riletto)`, che restituisce un array di problemi.
 */
export function controllaRilettura(mandato, riletto) {
  if (!riletto) return [`step "${mandato?.name}" (${mandato?.type}) assente alla rilettura`];
  const problemi = [];
  if (riletto.type !== mandato.type) problemi.push(`step "${mandato.name}": tipo ${mandato.type} riletto come ${riletto.type}`);
  if (mandato.workflowsActionType && riletto.workflowsActionType !== mandato.workflowsActionType) {
    problemi.push(`step "${mandato.name}": workflowsActionType ${mandato.workflowsActionType} riletto come ${riletto.workflowsActionType}`);
  }
  for (const k of chiaviProfonde(mandato.attributes)) {
    if (leggiPercorso(riletto.attributes, k) === undefined) problemi.push(`step "${mandato.name}": attributes.${k} sparito alla rilettura`);
  }
  // stepIndex regge le variabili fra passi ({{custom_code.1.output}}): se il server lo
  // butta o lo cambia, la variabile punta a niente.
  if (typeof mandato.stepIndex === 'number' && riletto.stepIndex !== mandato.stepIndex) {
    problemi.push(`step "${mandato.name}": stepIndex ${mandato.stepIndex} riletto come ${JSON.stringify(riletto.stepIndex)}`);
  }
  const voce = vociAzioni().find((v) => v.ghl.includes(`${mandato.type}:${mandato.attributes?.type}`)) || vociAzioni().find((v) => v.ghl.some((g) => g.split(':')[0] === mandato.type));
  if (voce?.rilettura) problemi.push(...voce.rilettura(mandato, riletto));
  return problemi;
}

/** Per un trigger: stesso tipo, e ogni condizione mandata riletta con campo, operatore e valore. */
export function controllaRiletturaTrigger(mandato, riletto) {
  if (!riletto) return [`trigger ${mandato?.type} assente alla rilettura`];
  const problemi = [];
  if (riletto.type !== mandato.type) problemi.push(`trigger: tipo ${mandato.type} riletto come ${riletto.type}`);
  for (const c of mandato.conditions || []) {
    const trovata = (riletto.conditions || []).find((x) => x.field === c.field
      && x.operator === c.operator
      && JSON.stringify(x.value) === JSON.stringify(c.value));
    if (!trovata) problemi.push(`trigger ${mandato.type}: condizione ${c.field} ${c.operator} ${JSON.stringify(c.value)} non riletta`);
  }
  const voce = vociTrigger().find((v) => v.ghl.includes(mandato.type));
  if (voce?.rilettura) problemi.push(...voce.rilettura(mandato, riletto));
  return problemi;
}
