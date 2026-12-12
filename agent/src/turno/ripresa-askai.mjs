import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { leggiDecisioneRipresa } from '@hermes-ghl-agent/engine';
import { classifyRecoveryFailure } from '@hermes-ghl-agent/engine';
import { hasHumanHandoff } from './human-handoff.mjs';

/*
 * Il turno e la lane Ask AI fermata dal tempo (src/run/ripresa-askai.mjs decide). Tre agganci di
 * scripts/turno.mjs, ognuno salva turno.json da se':
 * - dopoImplement: la lane si e' fermata per tempo, niente consegna parziale ne' Slack: la
 *   riprende la recovery del tick dopo;
 * - allaScansione: una consegna parziale chiusa prima di questa regola si riapre, una volta;
 * - dopoRecovery: dopo una ripresa non si consegna; un errore della recovery su un cliente
 *   riaperto non lo declassa a BLOCCATO.
 */

const pianoFile = (root, t) => join(root, 'artifacts', t.slug, `recovery-plan.run-${t.run}.json`);

export function pianoRecovery(root, t) {
  const file = pianoFile(root, t);
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

/**
 * Il piano da consegnare in parziale (D1). Un piano che riprende la lane ma il cui ripiego e' la
 * consegna parziale vale anche lui, quando l'attesa della recovery e' scaduta: la ripresa non
 * ha chiuso in tempo, e la consegna lo dice.
 */
export function pianoParziale(root, t, motivo = 'attesa-recovery-scaduta') {
  const plan = pianoRecovery(root, t);
  if (plan?.action === 'deliver_partial') return plan;
  if (plan?.action !== 'resume_askai' || plan.ripiego !== 'deliver_partial') return null;
  return { ...plan, action: 'deliver_partial', ripresaAskAi: { ...plan.ripresaAskAi, riprendi: false, motivo } };
}

const segnaRipresa = (t, decisione, at) => {
  t.esito = { ripresaAskAi: { motivo: decisione.motivo, voci: decisione.voci.map(v => v.n) }, at };
};

const decisione = (root, t) => leggiDecisioneRipresa({ root, client: t.slug, locationId: t.intake.locationId, run: t.run,
  specPath: join(root, 'specs', `${t.slug}.run-${t.run}.json`) });

/** Dopo implement: true se la lane riparte, e allora il turno non consegna. */
export function dopoImplement(t, { root, salva, at }) {
  const d = decisione(root, t);
  if (!d?.riprendi) return false;
  segnaRipresa(t, d, at);
  salva(t);
  return true;
}

/**
 * Una consegna parziale accettata si riapre una volta sola, e solo se e' stata chiusa prima che
 * l'handoff registrasse la sua decisione di ripresa (`humanHandoff.ripresaAskAi`, scritta da
 * prepareHumanHandoff). Un handoff riaperto e richiuso porta quel campo: non si riapre piu',
 * anche se la quota si ricarica. Un errore di lettura resta nella coda come motivo.
 * @returns {{ riaperto: boolean, errore?: string }}
 */
export function allaScansione(t, { root, salva, at }) {
  if (!hasHumanHandoff(t) || t.humanHandoff.ripresaAskAi || t.handoffRiaperti?.length) return { riaperto: false };
  let d;
  try { d = decisione(root, t); } catch (error) {
    return { riaperto: false, errore: `ripresa Ask AI non decidibile: ${String(error.message).slice(0, 200)}` };
  }
  if (!d?.riprendi) return { riaperto: false };
  t.handoffRiaperti = [{ at, motivo: `ripresa Ask AI per ${d.motivo}`, voci: d.voci.map(v => v.n),
    handoff: t.humanHandoff, consegna: t.fasi.consegna ?? null, drive03: t.fasi.drive03 ?? null, esito: t.esito ?? null, closedProof: t.closedProof ?? null,
    slackDelivery: t.slackDelivery ?? null }];
  // La consegna nuova e' una notifica nuova, anche con lo stesso stato e lo stesso file di review.
  delete t.slackDelivery;
  delete t.humanHandoff;
  delete t.fasi.consegna;
  delete t.fasi.drive03;
  delete t.closedProof;
  segnaRipresa(t, d, at);
  salva(t);
  return { riaperto: true };
}

/** L'ultima riapertura ancora senza una consegna nuova, o null. */
const riaperturaAperta = t => {
  const r = t.handoffRiaperti?.at(-1);
  return r && !r.ripristinato && !hasHumanHandoff(t) && !t.fasi.consegna ? r : null;
};

/** La riapertura fallita: torna l'handoff accettato con le sue prove 03, e non si riapre piu'. */
function ripristina(t, r, motivo, at) {
  t.humanHandoff = { ...r.handoff, ripresaAskAi: { motivo: 'recovery-fallita', errore: motivo, at } };
  for (const fase of ['consegna', 'drive03']) if (r[fase]) t.fasi[fase] = r[fase];
  if (r.closedProof) t.closedProof = r.closedProof;
  if (r.slackDelivery) t.slackDelivery = r.slackDelivery;
  t.esito = r.esito;
  r.ripristinato = { at, motivo };
}

const CONSEGNE = new Set(['deliver', 'deliver_partial']);

const ricevutaRiserva = (root, t) => {
  try { return JSON.parse(readFileSync(join(root, 'artifacts', t.slug, `askai-reserve.run-${t.run}.json`), 'utf8')); } catch { return null; }
};

/** True se una ripresa partita dopo la riapertura `r` ha tentato almeno una voce: ci sono draft Ask AI nuovi. */
const ripresaConTentativi = (root, t, r) => (ricevutaRiserva(root, t)?.ripreseTempo ?? [])
  .some(p => Date.parse(p.at) >= Date.parse(r.at) && p.tentate?.length > 0);

/**
 * Prima di una consegna parziale nuova: se il cliente e' stato riaperto o la lane ripresa, la
 * delivery su disco racconta la lane di prima. Restituisce la run riserva da cui rigenerarla
 * (null se la ricevuta non c'e'), o null se la delivery e' gia' quella della run.
 * @returns {{ reserveRun: string|null }|null}
 */
export function consegnaDaRigenerare(root, t) {
  const reserve = ricevutaRiserva(root, t);
  if (!t.handoffRiaperti?.length && !reserve?.ripreseTempo?.length) return null;
  return { reserveRun: reserve?.reserveRun ?? null };
}

/**
 * Dopo `recover --apply`, cosa fa il turno:
 * - null: il percorso di sempre (consegna, parziale o BLOCCATO);
 * - 'attendi': non consegna. Dopo una ripresa della lane il tick successivo rifa' il piano; su
 *   un cliente riaperto un piano che non consegna, o un errore ritentabile, resta alla recovery
 *   invece di ricaricare su 03 il referto di prima;
 * - 'ripiego': su un cliente riaperto un errore non ritentabile dopo una ripresa che ha gia'
 *   tentato voci consegna il ripiego parziale, che elenca anche i draft nuovi;
 * - 'ripristinata': lo stesso errore senza draft nuovi rimette la consegna parziale di prima
 *   invece di caricare un BLOCCATO su Drive 03 e su Slack.
 * Chi chiama avvisa di ogni errore anche quando non consegna.
 * @returns {null|'attendi'|'ripiego'|'ripristinata'}
 */
export function dopoRecovery(t, { root, codice, errore, salva, at }) {
  const plan = pianoRecovery(root, t);
  if (codice === 0 && plan?.action === 'resume_askai') {
    segnaRipresa(t, plan.ripresaAskAi, at);
    salva(t);
    return 'attendi';
  }
  const r = riaperturaAperta(t);
  if (!r) return null;
  if (codice === 0) return CONSEGNE.has(plan?.action) ? null : 'attendi';
  if (codice === null || classifyRecoveryFailure(errore) === 'transient') return 'attendi';
  if (ripresaConTentativi(root, t, r) && pianoParziale(root, t)) return 'ripiego';
  ripristina(t, r, errore ?? `exit ${codice}`, at);
  salva(t);
  return 'ripristinata';
}
