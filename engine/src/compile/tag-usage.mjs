// Chi legge e chi scrive ogni tag dello spec, e i due avvisi che ne derivano.
//
// GHL crea un tag al primo uso, quindi un tag che un trigger o una condizione aspetta e
// che nessun passo mette non da' errore: il workflow resta in attesa di un evento che
// non arriva. Il contratto dell'autore: un tag entra nello spec solo se la fonte lo
// nomina o se un passo dello stesso spec lo scrive (Manfrini AI1: quattro tag letti,
// mai scritti, assenti dalla fonte, segnalati dalla revisora).

import { voceAzione, voceTrigger } from './registro.mjs';

/** Chiave di confronto: maiuscole, accenti, punteggiatura, trattini e underscore non contano. */
const chiaveTag = (nome) => String(nome ?? '').normalize('NFD').replace(/\p{M}/gu, '')
  .toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const annota = (mappa, nome, dove) => {
  if (typeof nome !== 'string' || !nome.trim()) return;
  const chiave = chiaveTag(nome);
  const voce = mappa.get(chiave) ?? { nome, dove: [] };
  voce.dove.push(dove);
  mappa.set(chiave, voce);
};

/**
 * @returns {{ letti: Map<string, {nome: string, dove: string[]}>,
 *   scritti: Map<string, {nome: string, dove: string[]}>,
 *   tolti: Map<string, {nome: string, dove: string[]}>,
 *   dichiarati: Map<string, string> }}
 * Chiave di ogni mappa: `chiaveTag(nome)`. `tolti` sta a parte da `scritti`: togliere un
 * tag e' un uso, ma non lo fa mai comparire su un contatto.
 */
export function tagUsage(spec) {
  const letti = new Map();
  const scritti = new Map();
  const tolti = new Map();
  const dichiarati = new Map();
  for (const nome of Array.isArray(spec?.setup?.tags) ? spec.setup.tags : []) {
    if (typeof nome === 'string' && nome.trim()) dichiarati.set(chiaveTag(nome), nome);
  }

  const leggiRamo = (ramo, dove) => {
    annota(letti, ramo?.hasTag, dove);
    annota(letti, ramo?.notHasTag, dove);
    for (const c of Array.isArray(ramo?.conditions) ? ramo.conditions : []) {
      annota(letti, c?.tag, dove);
      annota(letti, c?.notTag, dove);
    }
  };
  const visita = (passi, percorso) => {
    for (const [i, passo] of (Array.isArray(passi) ? passi : []).entries()) {
      const dove = `${percorso}[${i}]`;
      const tipo = voceAzione(passo?.type)?.spec ?? passo?.type;
      if (tipo === 'add_contact_tag') for (const t of passo.tags ?? []) annota(scritti, t, dove);
      if (tipo === 'remove_contact_tag') for (const t of passo.tags ?? []) annota(tolti, t, dove);
      if (tipo === 'goal') annota(letti, passo.tag, dove);
      if (tipo === 'wait_condition') annota(letti, passo.tag ?? passo.notTag, dove);
      for (const [j, ramo] of (Array.isArray(passo?.branches) ? passo.branches : []).entries()) {
        leggiRamo(ramo, `${dove}.branches[${j}]`);
        visita(ramo?.steps, `${dove}.branches[${j}].steps`);
      }
    }
  };
  for (const [w, workflow] of (Array.isArray(spec?.workflows) ? spec.workflows : []).entries()) {
    const trigger = workflow?.trigger;
    if (voceTrigger(trigger?.kind)?.kind === 'tag_added') annota(letti, trigger.tag, `workflows[${w}].trigger`);
    visita(workflow?.steps, `workflows[${w}].steps`);
  }
  return { letti, scritti, tolti, dichiarati };
}

const cita = (testo, chiave) => ` ${chiaveTag(testo)} `.includes(` ${chiave} `);
// "La fonte lo nomina" vuol dire come tag: una riga che dice "tag" e porta il nome. Il nome
// da solo non basta: la fonte Manfrini dice "chi esprime un giudizio positivo" e ha un
// titolo "Newsletter periodica", e quei due tag la revisora li ha tolti lo stesso.
const fonteLoNomina = (fonte, chiave) => fonte.split('\n').some((riga) => /\btags?\b/i.test(riga) && cita(riga, chiave));
const elenco = (dove) => (dove.length > 3 ? `${dove.slice(0, 3).join(', ')} e altri ${dove.length - 3}` : dove.join(', '));
const testoRiserva = (spec) => (Array.isArray(spec?.askai_reserve) ? spec.askai_reserve : [])
  .map((voce) => [voce?.name, voce?.prompt, voce?.reason].filter((x) => typeof x === 'string').join(' '))
  .join('\n');

/**
 * Gli avvisi sui tag dello spec, confrontati con il testo della fonte. Senza fonte non
 * c'e' avviso: "la fonte lo nomina" e' meta' della regola e non si indovina.
 *
 * (a) letto da un trigger o da una condizione, mai scritto da un passo, non citato dalla
 *     riserva Ask AI, e la fonte non lo nomina come tag. Una voce di manual_checklist che
 *     lo cita non basta: Manfrini AI1 citava tutti e quattro i tag nella checklist.
 * (b) dichiarato in setup.tags, mai usato da passi, trigger, condizioni o riserva Ask AI,
 *     e la fonte non lo nomina come tag.
 */
export function tagUsageWarnings(spec, { source } = {}) {
  if (typeof source !== 'string' || !source.trim()) return [];
  const { letti, scritti, tolti, dichiarati } = tagUsage(spec);
  const riserva = testoRiserva(spec);
  const checklist = (Array.isArray(spec?.manual_checklist) ? spec.manual_checklist : []).join('\n');
  const avvisi = [];
  for (const [chiave, { nome, dove }] of letti) {
    if (scritti.has(chiave) || fonteLoNomina(source, chiave) || cita(riserva, chiave)) continue;
    avvisi.push(`tag "${nome}" letto (${elenco(dove)}) ma nessun passo dello spec lo scrive e la fonte non lo nomina come tag: ` +
      `il workflow aspetta un tag che nessuno mette.${cita(checklist, chiave) ? ' La checklist manuale lo cita, ma non lo mette nessun passo.' : ''}`);
  }
  for (const [chiave, nome] of dichiarati) {
    if (letti.has(chiave) || scritti.has(chiave) || tolti.has(chiave) || fonteLoNomina(source, chiave) || cita(riserva, chiave)) continue;
    avvisi.push(`tag "${nome}" dichiarato in setup.tags ma nessun passo, trigger o condizione lo usa e la fonte non lo nomina come tag.`);
  }
  return avvisi;
}
