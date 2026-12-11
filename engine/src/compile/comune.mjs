import { resolveWorkflowIdentity, legacyFinalName } from '../run/workflow-layout.mjs';
// Strumenti condivisi dalle voci del compilatore (src/compile/azioni/*, src/compile/trigger/*).
//
// Sta qui cio' che due famiglie userebbero allo stesso modo: i controlli di presenza
// dei campi, la marca del destinatario provvisorio, le note per la checklist manuale e
// la risoluzione generica per nome contro l'inventario. Una famiglia che ha bisogno di
// un risolutore nuovo (form, campo data, custom value) lo scrive nel proprio modulo
// usando `risolviPerNome`, senza toccare la classe `Resolver` di compile.mjs.

import { trig, uid } from '../ghl/wf-schema.mjs';

export const norm = (s) => String(s ?? '').trim().toLowerCase();

/**
 * Uno step GHL nuovo, per le voci che non hanno un costruttore in `A` (wf.mjs). Le
 * famiglie scrivono i costruttori nel proprio modulo con questo, invece di toccare
 * wf.mjs. `interno: true` mette `workflowsActionType: 'INTERNAL'` sullo step, FUORI
 * da `attributes`: senza, le azioni internal* prendono "action has a corrupted type".
 * Non si mette `next`: lo mette chain(), e `next: null` il server lo rifiuta.
 */
export const passo = (type, name, attributes, { interno = false } = {}) => ({
  id: uid(),
  type,
  name,
  attributes,
  ...(interno ? { workflowsActionType: 'INTERNAL' } : {}),
});

/** La busta di un trigger (status draft, add_to_workflow), per i trigger nuovi. */
export const trigger = (type, name, conditions = []) => trig(type, name, conditions);

export const testo = (v) => typeof v === 'string' && v.trim() !== '';
export const lista = (v) => Array.isArray(v) && v.length > 0;
export const valorePresente = (v) => v !== undefined && v !== null && (typeof v !== 'string' || v.trim() !== '');

/** Sentinella: il passo e' stato tolto di proposito, non e' fallito. */
export const STEP_DROPPED = Object.freeze({ dropped: true });

/**
 * La marca davanti al titolo di un task o al soggetto di una notifica assegnati in
 * via provvisoria. E' la stessa marca dei fatti mancanti (`buchi.mjs`): si vede
 * dentro il workflow in draft, finisce nella lista «da riempire» e va risolto prima della pubblicazione.
 */
export function marcaDestinatario(fallback, testo) {
  const pulito = (v) => String(v).replace(/[\[\]]/g, '');
  const marca = fallback.candidati
    ? `[[DA CONFERMARE: destinatario "${pulito(fallback.richiesto)}" ambiguo (candidati: ${fallback.candidati.map(pulito).join(', ')}), provvisorio a ${pulito(fallback.service)}]]`
    : `[[DA CONFERMARE: destinatario "${pulito(fallback.richiesto)}" \u2014 provvisorio a ${pulito(fallback.service)}]]`;
  return testo ? `${marca} ${testo}` : marca;
}

const nonIdentifica = (x) =>
  `"${x.richiesto}" non identifica un solo utente GHL di questa location (candidati: ${x.candidati.join(', ')}) [${x.code}]`;

export function notaRipiego(ctx, s, fallback) {
  if (fallback.candidati) {
    ctx.manual.push(
      `"${ctx.workflowName}", passo "${s.name || s.type}": ${nonIdentifica(fallback)}. ` +
      `Il task/notifica e' assegnato in via provvisoria a ${fallback.service}: la run non sceglie fra i candidati. ` +
      `Dichiarare setup.user_map { "${fallback.richiesto}": "<id o email del candidato giusto>" } e rilanciare.`,
    );
    return;
  }
  ctx.manual.push(
    `"${ctx.workflowName}" — passo "${s.name || s.type}": "${fallback.richiesto}" non e' un utente GHL di questa location ` +
    `[${fallback.code || 'unresolved'}]. Il task/notifica e' assegnato in via provvisoria a ${fallback.service}. ` +
    `Se e' una persona: invitarla alla location se serve, dichiarare setup.user_map { "${fallback.richiesto}": "<nome esatto su GHL>" } e rilanciare la run. ` +
    `Se non e' una persona fissa (un ruolo non ancora assegnato, l'assegnatario del task): il compilatore scrive come destinatario dinamico solo contact_owner, il proprietario del contatto. Il referente della pratica scelto da un campo e' la ricetta ricetta-referente-per-reparto; altrimenti va scelto a mano nell'editor prima di pubblicare.`,
  );
}

export function notaPassoTolto(ctx, s, dropped) {
  if (dropped.candidati) {
    ctx.manual.push(
      `"${ctx.workflowName}", passo "${s.name || s.type}" TOLTO: ${nonIdentifica(dropped)} ` +
      `e l'assegnazione di proprieta' non ammette un ripiego. ` +
      `Dichiarare setup.user_map { "${dropped.richiesto}": "<id o email del candidato giusto>" } e rilanciare; il passo torna al suo posto.`,
    );
    return;
  }
  ctx.manual.push(
    `"${ctx.workflowName}" — passo "${s.name || s.type}" TOLTO: "${dropped.richiesto}" non e' un utente GHL di questa location ` +
    `[${dropped.code || 'unresolved'}] e l'assegnazione di proprieta' non ammette un ripiego. ` +
    `Quando la persona esiste: invitarla, dichiarare setup.user_map e rilanciare; il passo torna al suo posto.`,
  );
}

/**
 * Risolve un asset della location per id o per nome esatto (senza maiuscole e spazi
 * ai bordi). Un nome assente o ambiguo e' un errore registrato su `r` (regola 7), e
 * la funzione restituisce null: chi chiama esce senza scrivere un id finto.
 *
 *   const form = risolviPerNome(r, { cosa: 'modulo', elenco: r.inv.forms, valore: t.form });
 *   if (!form) return null;
 *
 * `elenco` e' la lista dell'inventario (`inventory.json` di discover): oggetti con
 * `id` e `name`. Se l'inventario non ha la chiave, l'asset non e' verificabile e anche
 * questo e' un errore: scrivere un id non verificato e' come indovinarlo.
 */
export function risolviPerNome(r, { cosa, elenco, valore }) {
  if (!Array.isArray(elenco)) {
    return r.fail(`${cosa} "${valore}": l'inventario non elenca questo tipo di asset, quindi non si puo' verificare. Rilancia discover.`);
  }
  const hits = elenco.filter((x) => norm(x.id) === norm(valore) || norm(x.name) === norm(valore));
  if (hits.length > 1) return r.fail(`${cosa} "${valore}" ambiguo: piu' asset corrispondono.`);
  if (!hits[0]) {
    return r.fail(
      `${cosa} "${valore}" non esiste sulla location. ` +
      `Disponibili: ${elenco.map((x) => x.name).join(', ') || '(nessuno)'}`,
    );
  }
  return hits[0];
}

/**
 * Un workflow nominato da un passo (add_to_workflow, remove_from_workflow), risolto
 * all'oggetto dell'inventario. Un FRATELLO, cioe' un workflow di questo stesso spec,
 * sul server si chiama col prefisso della run ("[A] Nome") e si cerca solo con quel
 * nome: il nome nudo potrebbe essere un workflow omonimo del cliente. Se il fratello
 * non c'e' ancora l'errore lo dice, e il runner lo riserva prima di compilare
 * (`pendingWorkflowReservations`). Tutto il resto passa da `risolviPerNome`: id o
 * nome esatto, mai un nome al posto dell'id.
 */
export function risolviWorkflow(r, ctx, valore, { passo: tipo }) {
  const prefisso = ctx.run ? `[${ctx.run}] ` : null;
  const elenco = r.inv.workflowsPublic;
  const identity = ctx.workflowLayout ? resolveWorkflowIdentity(ctx.workflowLayout,valore) : null;
  const fratello = identity || prefisso && (ctx.fratelli || []).some((n) => norm(n) === norm(valore));
  const cercato = identity?.finalName ?? (fratello ? legacyFinalName(ctx.run,String(valore).trim()) : valore);
  if (fratello && !(elenco || []).some((w) => norm(w.name) === norm(cercato))) {
    return r.fail(`"${ctx.workflowName}": ${tipo} verso "${valore}", workflow di questo stesso spec che sul server ` +
      `(come "${cercato}") non esiste ancora. Rilancia dopo la prima scrittura, quando l'inventario lo elenca.`);
  }
  return risolviPerNome(r, { cosa: 'workflow', elenco, valore: cercato });
}

/**
 * Un workflow PUBBLICATO come bersaglio tocca contatti veri in un'automazione che
 * gira: si scrive solo con `allowPublished: true` nel passo, e resta una riga manuale.
 * `effetto` dice cosa il passo farebbe a quei contatti. Restituisce false se ferma.
 */
export function cancelloPubblicato(r, ctx, s, wf, { passo: tipo, effetto }) {
  if (norm(wf.status) !== 'published') return true;
  if (s.allowPublished !== true) {
    r.fail(`"${ctx.workflowName}": ${tipo} verso "${wf.name}", che e' PUBBLICATO: ${effetto}. ` +
      'Se e\' voluto, scrivi "allowPublished": true nel passo.');
    return false;
  }
  const riga = `"${ctx.workflowName}": ${tipo} verso "${wf.name}" (${wf.id}), workflow PUBBLICATO, voluto con allowPublished: ` +
    `confermare col cliente (${effetto}).`;
  if (!ctx.manual.includes(riga)) ctx.manual.push(riga);
  return true;
}
