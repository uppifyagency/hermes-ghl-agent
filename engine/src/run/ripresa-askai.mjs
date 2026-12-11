import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { capVoce, generazioniResidue, registroLane } from '../askai/budget.mjs';
import { leggiRiserva } from './riserva-askai.mjs';
import { resolveWorkflowIdentity } from './workflow-layout.mjs';
import { RIPRESE_PER_CAUSA } from './askai-cause.mjs';

export { RIPRESE_PER_CAUSA } from './askai-cause.mjs';

/** Riprese automatiche della lane per run, comprese quelle che non avanzano. */
export const MAX_RIPRESE = 4;

/**
 * Riprese che non hanno tentato niente perche' il profilo del browser era tenuto da un altro
 * processo (`attesa: 'profilo-browser'`). Non contano in MAX_RIPRESE ne' come ripresa vuota:
 * l'altro slot tiene il profilo al massimo per la sua lane, e la ripresa dopo lo trova libero.
 * Tre in tutto vogliono dire un processo vivo che lo tiene oltre una lane: si consegna.
 */
export const MAX_ATTESE_PROFILO = 3;
const attesaProfilo = (r) => r.attesa === 'profilo-browser';

/**
 * @typedef {{ n: number, nome: string, ritenta: boolean, causa: string|null }} VoceRipresa
 *   `ritenta`: la voce e' stata tentata e ha fallito con una causa di RIPRESE_PER_CAUSA; false
 *   per una voce mai tentata.
 * @typedef {{ n: number, nome: string, causa: string, id?: string, nomeLive?: string }} VoceEsclusa
 * @typedef {{ riprendi: boolean, motivo: string, voci: VoceRipresa[], escluse?: VoceEsclusa[],
 *   residue?: number, reserveRun?: string }} DecisioneRipresa
 */

/**
 * Se una ripresa della lane puo' ancora tentare la voce `n` (1-based): non chiusa, non esclusa dal
 * server, e mai tentata o con riprese residue per la sua causa. Una voce salvata con requisiti
 * unsupported non ha causa con riprese: nessuna ripresa la tocca.
 */
export function voceRiprendibile(e, n, riprese = []) {
  if (e.chiusa || riprese.some((r) => (r.escluse ?? []).some((x) => x.n === n))) return false;
  if (!e.tentata) return true;
  return riprese.filter((r) => r.tentate?.includes(n)).length < (RIPRESE_PER_CAUSA[e.esito?.causa ?? null] ?? 0);
}

/**
 * Riprendere la lane Ask AI della run, e con quali voci. Legge gli esiti della riserva
 * (`esitiRiserva`), lo stop normalizzato dell'ultima esecuzione, le generazioni residue della
 * location e le riprese gia' fatte (`ripreseTempo` della ricevuta, una riga per ripresa con le
 * voci che ha davvero tentato). Scatta solo quando l'ultima esecuzione si e' fermata per tempo:
 * una lane finita consegna come prima (D1), anche con voci fallite.
 * @returns {DecisioneRipresa}
 */
export function decidiRipresaAskAi({ fermo, esiti = [], residue, riprese = [], ratificata = true }) {
  const no = (motivo) => ({ riprendi: false, motivo, voci: [] });
  if (!esiti.length) return no('nessuna-riserva');
  if (fermo !== 'tempo') return no(`fermo-${fermo}`);
  const voci = esiti.flatMap((e, index) => voceRiprendibile(e, index + 1, riprese)
    ? [{ n: index + 1, nome: e.name, ritenta: e.tentata, causa: e.esito?.causa ?? null }] : []);
  if (!voci.length) return no('niente-da-riprendere');
  const attese = riprese.filter(attesaProfilo).length;
  if (riprese.length - attese >= MAX_RIPRESE) return no('tetto-riprese');
  if (riprese.length && !riprese.at(-1).tentate?.length && !attesaProfilo(riprese.at(-1))) return no('nessun-avanzamento');
  if (attese >= MAX_ATTESE_PROFILO) return no('profilo-occupato');
  if (!ratificata) return no('lane-non-ratificata');
  if (!capVoce({ residue, vociRimaste: voci.length })) return no('quota');
  return { riprendi: true, motivo: 'tempo', voci };
}

/** La stessa regola di resumeReserve: la lane si riprende solo su una location che la ratifica. */
function laneRatificata(root, locationId) {
  try {
    const rule = JSON.parse(readFileSync(join(root, 'locations.allow.json'), 'utf8'))[locationId];
    return Boolean(rule?.allowWrite && rule?.laneAskAi);
  } catch { return false; }
}

/** La decisione dalla riserva gia' letta con `leggiRiserva`. Null se la run non ha una ricevuta di riserva. */
export function decisioneDaRiserva({ reserve, esiti, fermo }, { root, client, locationId }) {
  if (!reserve) return null;
  const residue = generazioniResidue(registroLane({ root, client, locationId }).dir);
  return { ...decidiRipresaAskAi({ fermo, esiti, residue, riprese: reserve.ripreseTempo ?? [], ratificata: laneRatificata(root, locationId) }),
    residue, reserveRun: reserve.reserveRun };
}

/** La decisione per la run del cliente, letta dai file col reader canonico della riserva. */
export function leggiDecisioneRipresa({ root, client, locationId, run, specPath }) {
  const artifactsDir = join(root, 'artifacts', client);
  if (!existsSync(join(artifactsDir, `askai-reserve.run-${run}.json`)) || !existsSync(specPath)) return null;
  const bytes = readFileSync(specPath);
  const letta = leggiRiserva({ artifactsDir, client, locationId, run, specSha256: createHash('sha256').update(bytes).digest('hex'), spec: JSON.parse(bytes) });
  return decisioneDaRiserva(letta, { root, client, locationId });
}

const norm = (value) => String(value ?? '').trim().toLowerCase();

/** Il nome live e' quello della voce, con la stessa normalizzazione dei riferimenti fra workflow. */
function stessaVoce(nomeLive, voce, layout) {
  if (!layout?.workflows) return norm(nomeLive) === norm(voce.nome);
  try {
    return resolveWorkflowIdentity(layout, nomeLive, 'reserve')?.finalName === voce.nome;
  } catch {
    // Un nome che combacia con piu' voci non e' nostro per costruzione: la voce resta ferma.
    return true;
  }
}

/**
 * Le voci che la ripresa non deve toccare, lette dal server prima di partire. Un workflow col
 * nome della voce e un id che non e' nostro l'ha creato qualcun altro, di solito il revisore a
 * mano: ricrearla farebbe un doppione. Una voce senza dialogo da continuare con un workflow
 * valido gia' sul server e' chiusa, anche se il referto dice di no (oak-street-bakery, 26/10).
 * Su un cliente riaperto, una voce tentata il cui draft e' stato cancellato (`cancellate`, numeri
 * provati dal server) l'ha tolta il revisore: ricrearla rifarebbe cio' che la review ha scartato.
 * @param {DecisioneRipresa} decisione
 * @returns {DecisioneRipresa}
 */
export function escludiLive(decisione, { layout = null, live = [], idsNostri = () => [], valide = new Set(), continuabili = new Set(), cancellate = new Map() }) {
  if (!decisione?.riprendi) return decisione;
  const voci = [], escluse = [];
  for (const voce of decisione.voci) {
    const nostri = idsNostri(voce.n);
    const altrui = live.find((row) => row.id && !nostri.includes(row.id) && stessaVoce(row.name, voce, layout));
    if (altrui) escluse.push({ n: voce.n, nome: voce.nome, causa: 'nome-occupato', id: altrui.id, nomeLive: altrui.name });
    else if (cancellate.has(voce.n)) escluse.push({ n: voce.n, nome: voce.nome, causa: 'cancellato-in-review', id: cancellate.get(voce.n) });
    else if (valide.has(voce.n) && !continuabili.has(voce.n)) escluse.push({ n: voce.n, nome: voce.nome, causa: 'workflow-valido-sul-server' });
    else voci.push(voce);
  }
  if (!voci.length) return { ...decisione, riprendi: false, motivo: 'escluse-dal-server', voci, escluse };
  return { ...decisione, voci, escluse };
}

/**
 * Le voci che una ripresa ha davvero tentato, dalle righe del referto dopo la lane: una voce
 * tentata porta `iniziato` (l'avvio del tentativo) dopo l'inizio della ripresa. Il conteggio di
 * `storico` non basta: la fusione lane/applied lo allunga anche alle righe non toccate. Una lane
 * che muore prima di scrivere il referto non ha tentato niente.
 */
/**
 * Perche' la lane della ripresa non ha tentato niente, se e' stato il profilo del browser: lo
 * stop della sua esecuzione (`ultimaEsecuzione.fermato.attesa`). Un referto finito prima della
 * ripresa e' di un'altra esecuzione e non dice niente di questa.
 */
export function attesaDellaRipresa(referto, { dal }) {
  const esecuzione = referto?.ultimaEsecuzione;
  if (!(Date.parse(esecuzione?.finitoAt) >= Date.parse(dal))) return null;
  return esecuzione.fermato?.attesa ?? null;
}

export function vociTentate(referto, { inviate, dal }) {
  const righe = new Map((referto?.workflows ?? []).map((w) => [w.n, w]));
  return inviate.filter((n) => {
    const w = righe.get(n);
    return Boolean(w) && w.attempted !== false && Date.parse(w.iniziato) >= Date.parse(dal);
  });
}
