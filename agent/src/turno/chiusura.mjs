import { RipresaRifiutata } from './ripresa-rifiutata.mjs';

/** Perche' una run aperta e' finita senza consegna. Una lista sola: da qui nascono testi e fixture. */
export const MOTIVI_CHIUSURA = /** @type {const} */ (['fonte_cambiata', 'richiesta_nuova_in_01', 'scartata']);

const TERMINALI = new Set(['completed', 'delivered_partial']);
// La scadenza della riga rientro_in_attesa di ATTESE (src/turno/attese.mjs).
const RIENTRO_MS = 2 * 60 * 60_000;

/**
 * Una run `scartata` l'ha chiusa una persona sul documento preso in carico: porta la sua nota e
 * nessuna fonte nuova. Le altre le chiude una fonte nuova, e la portano sempre.
 * @typedef {{sourceSha256:string, markdownSha256:string}} Impronte
 * @typedef {{ at: string, da: string, run: string, stato: string,
 *   crm: 'nessuna_scrittura'|'scritture_possibili',
 *   fonteVecchia: Impronte,
 *   cartella: {id:string|null, nome02:string, nome01:string, nomeArchivio:string} }
 *   & ({ motivo: 'scartata', nota: string, fonteNuova: null }
 *     | { motivo: 'fonte_cambiata'|'richiesta_nuova_in_01', fonteNuova: Impronte })} Chiusura
 */
export const runChiusa = t => Boolean(t?.chiusura);

/**
 * Consegnata: terminale per il checkpoint (`stato`, il completionStatus letto dal chiamante), o vista
 * in 03-fatto (`stage` osservato ora, o `observedDriveStage`) qualunque stato dica il checkpoint: un
 * worker morto fra lo spostamento in 03 e `fatto drive03` lascia una run consegnata che il checkpoint
 * non sa ancora di esserlo. Una run consegnata non si chiude mai: un documento nuovo e'
 * fonte_dopo_consegna, una cartella nuova in 01 e' una richiesta nuova.
 */
export const consegnata = (t, stato, stage = null) => TERMINALI.has(stato) || [stage, t?.observedDriveStage].includes('03-fatto');

/** Un rifiuto di chiudiRun: la scansione lo registra per quel cliente e va avanti con gli altri. */
export class ChiusuraRifiutata extends Error {}

/**
 * Chiude la run in memoria. Idempotente: su una run gia' chiusa restituisce `t` intatto.
 * Toglie `recovery.sourceChanged` e `recovery.fonteNuova`: da qui la fonte nuova sta in `chiusura`.
 * Dopo questa scrittura il checkpoint non cambia piu' fino al checkpoint della run nuova:
 * lo snapshot dell'intake ne confronta i byte (run-start.mjs, snapshot con checkpointBytes).
 * Rifiuta una run consegnata: quella l'ha chiusa la consegna.
 * @param {Omit<Chiusura, 'run'|'fonteVecchia'|'cartella'> & {stage?: string|null}} chiusura
 */
export function chiudiRun(t, { motivo, at, da, stato, crm, fonteNuova, nota, stage = null }) {
  if (runChiusa(t)) return t;
  if (!MOTIVI_CHIUSURA.includes(motivo)) throw new ChiusuraRifiutata(`motivo di chiusura sconosciuto: ${motivo}`);
  if (consegnata(t, stato, stage)) {
    throw new ChiusuraRifiutata(`run ${t.run} gia' chiusa dalla consegna (${TERMINALI.has(stato) ? stato : 'vista in 03-fatto'}): una cartella consegnata non si chiude, un documento nuovo resta fonte_dopo_consegna`);
  }
  if (!Number.isFinite(Date.parse(at))) throw new ChiusuraRifiutata('chiusura senza data valida');
  if (motivo === 'scartata' ? fonteNuova !== null || !nota : !fonteNuova?.sourceSha256 || !fonteNuova.markdownSha256) {
    throw new ChiusuraRifiutata(motivo === 'scartata' ? 'chiusura scartata: vuole la nota e nessuna fonte nuova'
      : `chiusura ${motivo} senza la fonte nuova: rileggila prima di chiudere`);
  }
  const nome02 = t.drive.cartella;
  t.chiusura = { motivo, at, da, run: t.run,
    stato: t.attesa?.codice ? `${stato} (${t.attesa.codice})` : stato, crm,
    ...(motivo === 'scartata' ? { nota } : {}),
    fonteVecchia: { sourceSha256: t.intake.sourceSha256, markdownSha256: t.intake.markdownSha256 },
    fonteNuova,
    cartella: { id: t.drive.id ?? null, nome02, nome01: t.redo?.requestedFolder ?? nome02, nomeArchivio: `${nome02} [chiusa ${t.run}]` } };
  if (t.recovery) { delete t.recovery.sourceChanged; delete t.recovery.fonteNuova; }
  delete t.esito;
  delete t.attesa;
  const dal = Date.parse(at);
  t.attesa = { codice: 'rientro_in_attesa', dal: new Date(dal).toISOString(), scadenzaAt: new Date(dal + RIENTRO_MS).toISOString(), esito: null };
  return t;
}

/**
 * Il cancello dei comandi a mano (riprendi, implementa, consegna, --review-correction): non
 * lavorano una run chiusa, ne' una fonte che su Drive non e' piu' quella presa in carico.
 * `fonte` e' la lettura di Drive (classificaFonte in src/intake/document-identity.mjs), null se manca la prova.
 */
export function assertRunLegata(t, fonte) {
  if (runChiusa(t)) throw new RipresaRifiutata(`run ${t.chiusura.run} chiusa il ${t.chiusura.at} (${t.chiusura.motivo}): riparte dall'intake come run nuova, non si riprende.`);
  if (fonte?.esito === 'diversa' || t.recovery?.sourceChanged) {
    throw new RipresaRifiutata("fonte Drive cambiata dopo la presa in carico: una run aperta la chiude il prossimo tick e la riprende l'intake come run nuova; una run consegnata resta consegnata, per rifarla si rimette la cartella in 01-da-implementare.");
  }
}

/**
 * Righe F e G: il documento di una run consegnata e' cambiato su Drive. La consegna resta quella
 * della versione consegnata. `t.fonteDopoConsegna` registra la versione nuova una volta sola; una
 * versione nuova toglie l'attesa, cosi' la prossima osservazione ne apre una con il suo avviso.
 * Una fonte uguale, o gli stessi byte convertiti in modo diverso, la toglie. `prova`: l'elenco Drive
 * gia' letto con questa versione, perche' verificaChiuso non lo riscarichi a ogni tick.
 * Ritorna true se `t` e' cambiato.
 */
export function fonteDopoConsegna(t, fonte, { at, prova = null }) {
  const versione = fonte?.esito === 'diversa' ? fonte.markdownSha256 : null;
  if (!versione) {
    if (!t.fonteDopoConsegna) return false;
    delete t.fonteDopoConsegna;
    delete t.attesa;
    return true;
  }
  const nuova = t.fonteDopoConsegna?.markdownSha256 !== versione;
  if (!nuova && (!prova || JSON.stringify(prova) === JSON.stringify(t.fonteDopoConsegna.prova))) return false;
  t.fonteDopoConsegna = { markdownSha256: versione, at: nuova ? at : t.fonteDopoConsegna.at, ...(prova ? { prova } : {}) };
  if (nuova) delete t.attesa;
  return true;
}
