// I casi del banco di prova: uno spec minimo per voce, il golden Ask AI con cui
// confrontarlo, e le differenze accettate col loro motivo.
//
// Un caso e' un file in tests/fixtures/golden-askai/casi/<nome>.json. Lo stesso caso
// serve due volte: offline, compilato contro tests/fixtures/inventory.json
// (tests/banco-voci.test.mjs), e dal vivo, compilato contro l'inventario di test-location
// e scritto sul server (`node bin/ghl.mjs prova-voce`). Per questo i nomi degli asset
// non si scrivono nel caso: si scrive `{{inv.pipeline}}`, `{{inv.fase}}`, `{{inv.tag}}`,
// `{{inv.utente}}`, `{{inv.calendario}}`, `{{inv.form}}`, `{{inv.campo}}`,
// `{{inv.campoOpportunita}}`, e ognuno si
// risolve contro l'inventario che si ha davanti. I campi a opzioni portano anche la
// prima opzione: `{{inv.campoScelta}}`/`{{inv.opzioneScelta}}` (SINGLE_OPTIONS),
// `{{inv.campoCaselle}}`/`{{inv.opzioneCaselle}}` (CHECKBOX).
//
// Forma del caso:
//   {
//     "voce": "email",                 nome nello spec (step.type) o kind del trigger
//     "tipo": "azione" | "trigger",
//     "golden": "era-email.json",      in tests/fixtures/golden-askai/ (null = solo prova dal vivo)
//     "ricetta": "...",                facoltativo: il caso e' una combinazione di voci per un
//                                      requisito ricorrente, e il testo dice quando usarla.
//                                      Arriva all'autore nel catalogo (src/turno/authoring.mjs)
//     "passi": [ ... ],                la catena minima; per un'azione, il primo passo del tipo
//                                      `voce` e' quello confrontato
//     "trigger": { ... },              il trigger dello spec (obbligatorio per tipo trigger)
//     "deviazioni": [ { "differenza": "<testo contenuto>", "motivo": "..." } ]
//   }
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chain } from '../ghl/wf.mjs';
import { compile } from './compile.mjs';
import { sottoalbero } from './forma.mjs';
import { voceAzione } from './registro.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
export const DIR_GOLDEN = join(ROOT, 'tests', 'fixtures', 'golden-askai');
export const DIR_CASI = join(DIR_GOLDEN, 'casi');

export const elencaCasi = () => readdirSync(DIR_CASI).filter((f) => f.endsWith('.json')).sort();
export const caricaCaso = (file) => ({ file, ...JSON.parse(readFileSync(join(DIR_CASI, file.endsWith('.json') ? file : `${file}.json`), 'utf8')) });
/**
 * Un golden, in una forma sola: `{ templates, trigger, provenienza }`. Legge i due
 * formati della cartella: `era-*` (scripts/golden-askai-estrai.mjs: `templates` o
 * `trigger` gia' pronti) e `par-*` (scripts/golden-askai.mjs: uno step o un trigger in
 * `formaServer`, o in `formaInviata` se il server non l'ha tenuto).
 */
export function caricaGolden(nome) {
  const g = JSON.parse(readFileSync(join(DIR_GOLDEN, nome), 'utf8'));
  if (g.templates || g.trigger) return g;
  const forma = g.formaServer ?? g.formaInviata ?? null;
  if (!forma) throw new Error(`golden ${nome}: ne' formaServer ne' formaInviata`);
  if (g.kind === 'trigger') return { provenienza: g.provenienza, trigger: forma };
  const { next, ...step } = forma;
  return { provenienza: g.provenienza, templates: [Array.isArray(next) ? forma : step] };
}

/** I casi di una voce (per nome nello spec o kind del trigger). */
export const casiDellaVoce = (voce) => elencaCasi().map(caricaCaso).filter((c) => c.voce === voce);

/** I valori dell'inventario con cui si riempiono i segnaposto `{{inv.*}}`. */
export function valoriInventario(inv, { serviceUserId = null } = {}) {
  const pipeline = (inv.pipelines || []).find((p) => (p.stages || []).length >= 2) || (inv.pipelines || [])[0];
  const utente = (inv.users || []).find((u) => (u.id || u._id) !== serviceUserId) || (inv.users || [])[0];
  const aOpzioni = (tipo) => (inv.customFields || []).find((f) => f.model === 'contact' && f.dataType === tipo && (f.options || []).length);
  const scelta = aOpzioni('SINGLE_OPTIONS');
  const sceltaOpportunita = (inv.customFields || []).find((f) => f.model === 'opportunity' && f.dataType === 'SINGLE_OPTIONS' && (f.options || []).length);
  const caselle = aOpzioni('CHECKBOX');
  const nomeUtente = utente && (utente.name || [utente.firstName, utente.lastName].filter(Boolean).join(' '));
  return {
    pipeline: pipeline?.name,
    fase: (pipeline?.stages || [])[1]?.name,
    faseIniziale: (pipeline?.stages || [])[0]?.name,
    faseSuccessiva: (pipeline?.stages || [])[2]?.name,
    tag: (inv.tags || [])[0],
    utente: nomeUtente,
    calendario: (inv.calendars || [])[0]?.name,
    form: (inv.forms || [])[0]?.name,
    campo: (inv.customFields || []).find((f) => f.model === 'contact' && f.dataType === 'TEXT')?.name,
    campoOpportunita: (inv.customFields || []).find((f) => f.model === 'opportunity' && ['TEXT', 'LARGE_TEXT', 'DATE'].includes(f.dataType))?.name,
    campoOpportunitaNumero: (inv.customFields || []).find((f) => f.model === 'opportunity' && f.dataType === 'NUMERICAL')?.name,
    campoScelta: scelta?.name,
    campoOpportunitaScelta: sceltaOpportunita?.name,
    opzioneOpportunitaScelta: sceltaOpportunita?.options[0],
    opzioneScelta: scelta?.options[0],
    campoCaselle: caselle?.name,
    opzioneCaselle: caselle?.options[0],
    customValue: (inv.customValues || [])[0]?.name,
    workflow: (inv.workflowsPublic || [])[0]?.name,
    workflowId: (inv.workflowsPublic || [])[0]?.id,
  };
}

/** Sostituisce `{{inv.x}}` in ogni stringa del valore. Un segnaposto senza valore e' un errore. */
export function riempi(valore, valori) {
  if (Array.isArray(valore)) return valore.map((x) => riempi(x, valori));
  if (valore && typeof valore === 'object') return Object.fromEntries(Object.entries(valore).map(([k, v]) => [k, riempi(v, valori)]));
  if (typeof valore !== 'string') return valore;
  return valore.replace(/\{\{inv\.(\w+)\}\}/g, (_, k) => {
    if (valori[k] === undefined) throw new Error(`segnaposto {{inv.${k}}}: l'inventario non ha un valore per "${k}"`);
    return valori[k];
  });
}

/** Lo spec di un caso, pronto per compile(). */
export function specDelCaso(caso, inv, { nome = `[PROVA] ${caso.voce}`, serviceUserId = null } = {}) {
  const valori = valoriInventario(inv, { serviceUserId });
  return {
    client: 'banco-di-prova',
    run: 'PROVA',
    workflows: [{
      name: nome,
      ...(caso.trigger ? { trigger: riempi(caso.trigger, valori) } : {}),
      steps: riempi(caso.passi || [], valori),
      message_exit: { mode: 'none', reason: 'banco di prova: workflow minimo, mai pubblicato' },
    }],
  };
}

/**
 * Compila un caso. Restituisce il piano del workflow, gli errori del compilatore, e
 * il pezzo da confrontare col golden: per un'azione il sottoalbero del primo passo
 * della voce, per un trigger il trigger compilato.
 */
export function compilaCaso(caso, inv, opzioni = {}) {
  const spec = specDelCaso(caso, inv, opzioni);
  const esito = compile(spec, inv, {
    fromName: opzioni.fromName ?? 'Banco di prova',
    fromEmail: opzioni.fromEmail ?? 'banco@example.invalid',
    recipientPolicy: opzioni.recipientPolicy ?? {},
  });
  const wf = esito.plan[0] || null;
  const templates = wf ? chain(wf.steps) : [];
  let pezzo = null;
  if (wf && caso.tipo === 'trigger') pezzo = wf.triggers[0] || null;
  if (wf && caso.tipo !== 'trigger') {
    const voce = voceAzione(caso.voce);
    const tipiGhl = new Set((voce?.ghl || []).map((g) => g.split(':')[0]));
    const radice = templates.find((t) => tipiGhl.has(t.type) && !t.parent);
    pezzo = radice ? sottoalbero(templates, radice) : null;
  }
  return { spec, esito, workflow: wf, templates, pezzo };
}
