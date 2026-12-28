import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { classifyAskAi, decodeAskAi } from './protocol.mjs';
import { confrontaSostanza, descriviPerdite, lezioniDa, passiDi, pendenzeAperteDa, pendenzeDa, PASSO_TOLTO, VERSIONE_CONFRONTO } from './sostanza.mjs';
import { isGenerativePost } from './budget.mjs';
import { exchangeFromResponse } from './traffic.mjs';
import { FRASI_DRAFT } from './regole.mjs';

/**
 * Il dialogo con Ask AI per una voce: cosa ha fatto il builder (Osservazione), cosa gli si
 * risponde (Mossa), quando e' finita e con quale verdetto (chiusura). Puro: nessun I/O.
 * Il modello decide cosa dire; questa macchina decide quando si parla e quando e' finita.
 *
 * @typedef {{ id: string, version: number|null, status: string|null, trigger: string[], azioni: number, impronta: string }} Lettura
 * @typedef {{ id: string|null, testo: string, disposizione: string, motivo: string }} Pendenza
 * @typedef {{ workflowId: string|null, outcome: string|null, pendenze: Pendenza[], triggerAttesi: string[] }} Finalizzazione
 * @typedef {{ esito: string, versione: string, perdite: string, daScegliere: object[], lezioni: object[] }} Sostanza
 * @typedef {{ id: string, testo: string, opzioni: { testo: string, mapping: string|null }[] }} Domanda
 * @typedef {(
 *   | { kind: 'card', clarificationId: string, domande: Domanda[], lettura: Lettura|null }
 *   | { kind: 'card-non-supportata', clarificationId: string|null, tipi: string[], lettura: Lettura|null }
 *   | { kind: 'domanda-testuale', testo: string, lettura: Lettura|null }
 *   | { kind: 'risposta', testo: string, lettura: Lettura|null }
 *   | { kind: 'inattivo', lettura: Lettura|null }
 *   | { kind: 'pendente', runId: string, lettura: Lettura|null }
 *   | { kind: 'troncato', lettura: Lettura|null }
 *   | { kind: 'parziale', finalizzazione: Finalizzazione|null, conforme: boolean, lettura: Lettura|null, passi: object[], candidato: {sha: string}|null, sostanza: Sostanza|null }
 *   | { kind: 'finito', finalizzazione: Finalizzazione|null, conforme: boolean, lettura: Lettura|null, passi: object[], candidato: {sha: string}|null, sostanza: Sostanza|null }
 *   | { kind: 'fermo', causa: 'rate-limit'|'budget-giornaliero'|'tempo-esaurito'|'rifiuto'|'errore-protocollo'|'incerta', lettura: Lettura|null }
 * )} Osservazione
 * @typedef {(
 *   | { kind: 'prompt' }
 *   | { kind: 'scegli', clarificationId: string, risposte: { domandaId: string, opzione: string }[] }
 *   | { kind: 'scrivi', testo: string }
 *   | { kind: 'riprendi', runId: string }
 *   | { kind: 'riapri' }
 *   | { kind: 'chiudi', perche: string }
 * )} Mossa
 * `prompt`, `riprendi` e `riapri` sono della macchina, mai del rispondente.
 */

export const GIRI_MAX = 5;
/** Rispondente (bersaglio 180 s) piu' una generazione (30-90 s): la stima di un giro. */
export const COSTO_GIRO_MS = 210_000;
export const TESTO_MAX = 600;
const GENERATIVE = new Set(['prompt', 'scegli', 'scrivi', 'riprendi']);
const SODDISFATTI = new Set(['satisfied', 'already_satisfied']);
// Chiudono il dialogo: un altro messaggio non le risolve, restano alla review. La consegna decide
// quali tengono la voce chiusa (riserva-askai.mjs `daConfigurare`: solo setup_required).
const PENDENZE_AMMESSE = new Set(['unsupported', 'setup_required', PASSO_TOLTO]);

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Una rilettura del server ridotta a cio' che il dialogo confronta. */
export function letturaDa(readback) {
  if (!readback?.id) return null;
  const templates = readback.templates ?? [];
  const triggers = readback.triggers ?? [];
  return {
    id: readback.id,
    version: readback.version ?? null,
    status: readback.status ?? null,
    ...(Array.isArray(readback.templates) && Array.isArray(readback.triggers) && readback.settings
      ? { improntaCompleta: sha({ templates: readback.templates, triggers: readback.triggers, settings: readback.settings, locationId: readback.locationId ?? null }) } : {}),
    trigger: triggers.map(t => t.type),
    azioni: templates.length || Number(readback.steps ?? 0),
    // Nome e cartella fuori dall'impronta: un'impronta nuova renderebbe "modificato" ogni giornale scritto prima.
    nome: readback.name ?? null,
    ...(readback.parentId !== undefined ? { parentId: readback.parentId } : {}),
    impronta: sha({
      trigger: triggers.map(t => [t.type, t.conditions ?? null]),
      azioni: templates.length ? templates.map(a => [a.id, a.type, a.attributes ?? null, a.next ?? null, a.parentKey ?? null]) : Number(readback.steps ?? 0),
    }),
  };
}

function finalizzazioneDa(classified) {
  const f = classified.finalization;
  if (!f) return null;
  return {
    workflowId: f.target?.workflowId ?? null,
    outcome: f.outcome ?? null,
    pendenze: (f.requirements ?? []).filter(r => !SODDISFATTI.has(r.disposition))
      .map(r => ({ id: r.id ?? null, testo: String(r.sourceText ?? ''), disposizione: String(r.disposition ?? ''), motivo: String(r.reason ?? '') })),
    triggerAttesi: (classified.expected?.triggers ?? []).map(t => t.type),
  };
}

const testoAssistente = decoded => decoded.frames.filter(f => f.type === 'text-delta').map(f => f.delta ?? '').join('').trim();
const sostanzaDa = confronto => confronto && { esito: confronto.esito, versione: confronto.versione, perdite: descriviPerdite(confronto),
  daScegliere: confronto.daScegliere, lezioni: lezioniDa(confronto) };

/**
 * Traduce un exchange v3 (o l'inspect della riapertura) piu' la rilettura nell'unione
 * Osservazione. Conserva gli input per ricontrollare il candidato su una lettura successiva.
 */
export function osserva(input) {
  const { candidatoCompleto = null, ...osservazione } = osservazioneDa(input);
  let candidato = candidatoCompleto;
  if (osservazione.kind === 'inattivo') {
    const finale = input.dialogo?.giri.findLast(g => g.osservazione?.finalizzazione)?.osservazione;
    const precedente = finale?.verifica?.candidato;
    if (precedente && finale.candidato?.sha === sha(precedente) && finale.finalizzazione.workflowId === input.readback?.id) {
      candidato = precedente;
      const confronto = confrontaSostanza(candidato, input.readback,
        input.richiesta && { ...input.richiesta, pendenzeAperte: pendenzeAperteDa(finale.finalizzazione) });
      Object.assign(osservazione, { finalizzazione: finale.finalizzazione, candidato: finale.candidato,
        conforme: confronto.esito === 'conforme', sostanza: sostanzaDa(confronto) });
    }
  }
  const richiesta = input.richiesta ? structuredClone(input.richiesta) : null;
  if (Array.isArray(richiesta?.destinatariAmmessi)) richiesta.destinatariAmmessi.sort();
  return { ...osservazione, verifica: {
    candidato: candidato && structuredClone(candidato),
    readback: input.readback ? structuredClone(input.readback) : null,
    richiesta,
  } };
}

function osservazioneDa({ exchange = null, readback = null, inspect = null, dialogo = null, richiesta = null }) {
  const lettura = letturaDa(readback);
  if (inspect) {
    const decoded = decodeAskAi(inspect.response?.body);
    const domanda = classifyAskAi(inspect);
    if (domanda.kind === 'domanda') return card(domanda.question, lettura);
    const controllo = [...decoded.events].reverse().find(e => e.type === 'workflow:authoring-control')?.payload;
    if (['executing', 'continuation_required'].includes(controllo?.status) && controllo.runId) return { kind: 'pendente', runId: controllo.runId, lettura };
    // L'inspect di una card aperta porta solo il runId: le domande sono quelle gia' viste nel giornale.
    if (controllo?.status === 'waiting_for_clarification') {
      const nota = dialogo?.giri.map(g => g.osservazione).findLast(o => o?.kind === 'card' && o.clarificationId === controllo.runId);
      return nota ? { ...nota, lettura } : { kind: 'card-non-supportata', clarificationId: controllo.runId ?? null, tipi: [], lettura };
    }
    return { kind: 'inattivo', lettura };
  }
  const classified = classifyAskAi(exchange);
  const decoded = classified.decoded;
  switch (classified.kind) {
    case 'rate-limit': return { kind: 'fermo', causa: 'rate-limit', lettura };
    case 'rifiuto': return { kind: 'fermo', causa: 'rifiuto', lettura };
    case 'errore': return { kind: 'fermo', causa: 'errore-protocollo', lettura };
    case 'domanda': return card(classified.question, lettura);
    case 'risposta': {
      const testo = testoAssistente(decoded);
      return { kind: testo.includes('?') ? 'domanda-testuale' : 'risposta', testo, lettura };
    }
    case 'parziale':
    case 'generato':
    case 'incerto': {
      // Stream completo per il browser ma senza finish/[DONE]: il server puo' avere gia' scritto (G§2).
      if (!decoded.done && exchange?.response?.complete !== false && !decoded.malformed.length && decoded.frames.length) return { kind: 'troncato', lettura };
      if (classified.kind === 'incerto') return { kind: 'fermo', causa: 'incerta', lettura };
      const finalizzazione = finalizzazioneDa(classified);
      const confronto = readback && classified.expected ? confrontaSostanza(classified.expected, readback,
        richiesta && { ...richiesta, pendenzeAperte: pendenzeAperteDa(classified.finalization) }) : null;
      const conforme = confronto?.esito === 'conforme';
      const kind = classified.kind === 'generato' && !finalizzazione?.pendenze.length ? 'finito' : 'parziale';
      return { kind, finalizzazione, conforme, lettura,
        passi: passiDi(classified.expected), candidato: classified.expected ? { sha: sha(classified.expected) } : null,
        candidatoCompleto: classified.expected, sostanza: sostanzaDa(confronto) };
    }
    default: throw new Error(`classificazione Ask AI sconosciuta: ${classified.kind}`);
  }
}

/** I passi del giornale e degli stream generativi dello stesso workflow, deduplicati per id. */
export function passiVistiDa(dialogo, stream = [], workflowId = dialogo?.workflowId ?? null) {
  const passi = dialogo?.workflowId === workflowId ? (dialogo.giri ?? []).flatMap(g => g.osservazione?.passi ?? []) : [];
  for (const s of stream) {
    if (!isGenerativePost(s.u, s.requestBody ?? '{}')) continue;
    const classified = classifyAskAi(exchangeFromResponse(s));
    if (classified.target?.workflowId !== workflowId) continue;
    passi.push(...passiDi(classified.expected));
  }
  return [...new Map(passi.map(p => [p.id, p])).values()].sort((a, b) => String(a.id).localeCompare(String(b.id)));
}

function card(question, lettura) {
  const questions = question?.questions ?? [];
  const tipi = [...new Set(questions.map(q => q.type))];
  if (!questions.length || tipi.some(t => t !== 'single_select') || questions.some(q => !q.options?.length)) {
    return { kind: 'card-non-supportata', clarificationId: question?.clarificationId ?? null, tipi, lettura };
  }
  return {
    kind: 'card', clarificationId: question.clarificationId, lettura,
    domande: questions.map(q => ({ id: q.id, testo: String(q.question ?? ''), opzioni: q.options.map((testo, i) => ({ testo, mapping: q.optionMappings?.[i] ?? null })) })),
  };
}

/**
 * Il verdetto, solo da cose lette: rilettura del server e ultima finalizzazione del builder.
 * Non legge il testo del rispondente. `chiusa-con-pendenze` tiene i residui verbatim.
 */
export function chiusura({ lettura, finalizzazione, conforme = false, voce, sostanza = null, erroriSalvataggio = [] }) {
  if (!lettura || lettura.azioni === 0) return { stato: 'vuota', pendenze: [], perche: 'nessun passo sul server' };
  const incompleta = perche => ({ stato: 'incompleta', pendenze: finalizzazione?.pendenze ?? [], perche });
  if (lettura.status && lettura.status !== 'draft') return incompleta(`status ${lettura.status}, non draft`);
  if (voce?.richiedeTrigger && !lettura.trigger.length) return incompleta('passi senza il trigger richiesto');
  if (!finalizzazione) return incompleta('nessuna finalizzazione del builder');
  if (finalizzazione.workflowId !== lettura.id) return incompleta('finalizzazione di un altro workflow');
  const presenti = [...lettura.trigger];
  for (const tipo of finalizzazione.triggerAttesi) {
    const i = presenti.indexOf(tipo);
    if (i < 0) return incompleta(`trigger ${tipo} atteso e non riletto`);
    presenti.splice(i, 1);
  }
  if (!conforme) return incompleta(sostanza ? sostanza.perdite : 'rilettura diversa dal candidato (pre-sostanza)');
  const pendenze = [...finalizzazione.pendenze, ...pendenzeDa(sostanza?.daScegliere ?? []),
    ...erroriSalvataggio.map(e => ({ id: null, testo: `passo ${e.stepType} "${e.stepName}"`, disposizione: 'setup_required', motivo: e.message }))];
  if (!pendenze.length) {
    if (finalizzazione.outcome === 'complete') return { stato: 'chiusa', pendenze: [], perche: null };
    return incompleta(`outcome ${finalizzazione.outcome}`);
  }
  if (pendenze.every(p => PENDENZE_AMMESSE.has(p.disposizione))) return { stato: 'chiusa-con-pendenze', pendenze, perche: null };
  return incompleta(`requisiti ${[...new Set(pendenze.map(p => p.disposizione).filter(d => !PENDENZE_AMMESSE.has(d)))].join(', ')}`);
}

/**
 * Crea il dialogo di una voce, o riprende quello del giornale. Una ripresa apre un nuovo
 * passaggio: i limiti di giri e generazioni valgono per passaggio, la storia resta.
 */
export function apriDialogo({ voce, precedente = null, limiti }) {
  if (precedente && precedente.schema === 1 && precedente.voce?.nome === voce.nome && precedente.workflowId) {
    return { ...precedente, voce, limiti, fine: null, inizioPassaggio: precedente.giri.length, riprese: (precedente.riprese ?? 0) + 1 };
  }
  return { schema: 1, voce, workflowId: null, giri: [], limiti, fine: null, inizioPassaggio: 0, riprese: 0 };
}

export function limitiDialogo({ laneDeadline, generazioniMax, giriMax = GIRI_MAX, costoGiroMs = COSTO_GIRO_MS }) {
  return { giriMax, generazioniMax, scadenzaMs: laneDeadline, costoGiroMs };
}

const passaggio = d => d.giri.slice(d.inizioPassaggio);
export const generazioniDi = (d, soloPassaggio = true) => (soloPassaggio ? passaggio(d) : d.giri).filter(g => GENERATIVE.has(g.mossa?.kind)).length;
const ultimaMossa = d => [...d.giri].reverse().find(g => g.mossa)?.mossa ?? null;

/** Esiti dopo cui il builder si e' fermato. Una card, un troncato o una run pendente sono tappe intermedie. */
const ASSESTATI = new Set(['risposta', 'domanda-testuale', 'inattivo', 'parziale']);

/** Due mosse generative di fila che finiscono assestate senza cambiare niente sul server. */
function senzaProgresso(giri) {
  let ferme = 0;
  for (let i = giri.length - 1; i >= 1 && ferme < 2; i--) {
    if (!GENERATIVE.has(giri[i - 1].mossa?.kind) || !ASSESTATI.has(giri[i].osservazione?.kind)) continue;
    const prima = [...giri.slice(0, i)].reverse().find(g => g.osservazione?.lettura)?.osservazione.lettura ?? null;
    const dopo = giri[i].osservazione.lettura;
    if (!prima || !dopo || prima.impronta !== dopo.impronta) return false;
    ferme++;
  }
  return ferme >= 2;
}

/** Il giornale prende l'avvio della voce: il prompt e' la prima generazione. */
export function registraPrompt(dialogo, { at }) {
  return { ...dialogo, giri: [...dialogo.giri, { n: dialogo.giri.length + 1, osservazione: null, mossa: { kind: 'prompt' }, stato: 'inviata', chiaveRispondente: null, a: at }] };
}

/** La mossa decisa entra nel giornale PRIMA di toccare la UI: una mossa `inviata` non si rimanda mai. */
export function registraMossa(dialogo, mossa, { chiaveRispondente = null, at }) {
  const giri = dialogo.giri.slice();
  const ultimo = giri.at(-1);
  if (!ultimo || ultimo.mossa) throw new Error('registraMossa senza un giro osservato');
  giri[giri.length - 1] = { ...ultimo, mossa, stato: 'inviata', chiaveRispondente, a: at };
  return { ...dialogo, giri };
}

const fine = (dialogo, motivo, at) => {
  const d = { ...dialogo, fine: { motivo, at } };
  return { dialogo: d, kind: 'fine', esito: esitoDialogo(d) };
};

/**
 * Il cuore: dato lo stato e l'ultima osservazione, cosa succede adesso.
 * Ritorna il dialogo con il giro osservato in coda, e una sola istruzione:
 * `fine` con l'esito, `meccanica` (riapri, riprendi), o `chiedi` al rispondente.
 */
export function avanza(dialogo, osservazione, { now }) {
  if (dialogo.fine) return { dialogo, kind: 'fine', esito: esitoDialogo(dialogo) };
  const at = new Date(now).toISOString();
  const precedente = ultimaMossa(dialogo);
  const lettura = osservazione.lettura;
  let d = { ...dialogo, giri: [...dialogo.giri, { n: dialogo.giri.length + 1, osservazione, mossa: null, stato: 'osservata', chiaveRispondente: null, a: at }] };
  if (lettura && !d.workflowId) d = { ...d, workflowId: lettura.id };
  if ((lettura && (lettura.id !== d.workflowId || lettura.status !== 'draft'))
    || (!lettura && d.workflowId && osservazione.kind !== 'fermo')) return fine(d, 'incerta', at);
  const lim = d.limiti;
  const chiedi = lecite => {
    const decisioni = passaggio(d).filter(g => g.mossa && !['prompt', 'riprendi', 'riapri'].includes(g.mossa.kind)).length;
    if (senzaProgresso(d.giri)) return fine(d, 'senza-progresso', at);
    if (decisioni >= lim.giriMax) return fine(d, 'giri-esauriti', at);
    if (generazioniDi(d) >= lim.generazioniMax) return fine(d, 'budget-voce', at);
    if (now + lim.costoGiroMs > lim.scadenzaMs) return fine(d, 'tempo', at);
    return {
      dialogo: d, kind: 'chiedi',
      domanda: {
        lecite, osservazione,
        giriPrecedenti: d.giri.filter(g => g.mossa && g.mossa.kind !== 'prompt').map(g => ({ mossa: g.mossa, dopo: g.osservazione?.kind ?? null })),
        // Anche quando il builder tace (inattivo, risposta) il rispondente deve sapere cosa blocca ancora la chiusura.
        pendenzeAperte: [...d.giri].reverse().find(g => g.osservazione?.finalizzazione)?.osservazione.finalizzazione.pendenze ?? [],
      },
    };
  };
  const limiteMeccanico = () => {
    if (generazioniDi(d) >= lim.generazioniMax) return fine(d, 'budget-voce', at);
    if (now + lim.costoGiroMs > lim.scadenzaMs) return fine(d, 'tempo', at);
    return null;
  };
  switch (osservazione.kind) {
    case 'fermo': {
      if (osservazione.causa !== 'incerta' || !lettura || !d.workflowId) return fine(d, osservazione.causa, at);
      if (passaggio(d).some(g => g.mossa?.kind === 'riapri')) return fine(d, 'senza-progresso', at);
      return limiteMeccanico() ?? { dialogo: d, kind: 'meccanica', mossa: { kind: 'riapri' } };
    }
    case 'finito': {
      const verdetto = chiusura({ lettura, finalizzazione: osservazione.finalizzazione, conforme: osservazione.conforme, voce: d.voce, sostanza: osservazione.sostanza });
      if (osservazione.sostanza?.esito === 'perdita'
          || (verdetto.stato === 'incompleta' && d.voce.richiedeTrigger && !lettura?.trigger.length)) return chiedi(['scrivi', 'chiudi']);
      return fine(d, 'finito', at);
    }
    case 'card-non-supportata': return fine(d, 'card-non-supportata', at);
    case 'troncato':
      if (!d.workflowId) return fine(d, 'incerta', at);
      if (precedente?.kind === 'riapri') return fine(d, 'senza-progresso', at);
      return limiteMeccanico() ?? { dialogo: d, kind: 'meccanica', mossa: { kind: 'riapri' } };
    case 'pendente':
      if (passaggio(d).some(g => g.mossa?.kind === 'riprendi' && g.mossa.runId === osservazione.runId)) return fine(d, 'senza-progresso', at);
      return limiteMeccanico() ?? { dialogo: d, kind: 'meccanica', mossa: { kind: 'riprendi', runId: osservazione.runId } };
    case 'card': return chiedi(['scegli', 'chiudi']);
    case 'parziale': {
      const verdetto = chiusura({ lettura, finalizzazione: osservazione.finalizzazione, conforme: osservazione.conforme, voce: d.voce, sostanza: osservazione.sostanza });
      // Solo unsupported: nessun messaggio li risolve, chiedere costerebbe un giro e una generazione.
      if (verdetto.stato === 'chiusa-con-pendenze' && verdetto.pendenze.every(p => p.disposizione === 'unsupported')) return fine(d, 'solo-unsupported', at);
      return chiedi(['scrivi', 'chiudi']);
    }
    case 'domanda-testuale':
    case 'risposta':
    case 'inattivo':
      return chiedi(['scrivi', 'chiudi']);
    default: throw new Error(`osservazione sconosciuta: ${osservazione.kind}`);
  }
}

/** Dopo la mossa `chiudi` del rispondente: fine, il verdetto lo da' la rilettura. */
export function chiudiDialogo(dialogo, mossa, { now }) {
  const at = new Date(now).toISOString();
  return fine(registraMossa(dialogo, mossa, { at }), 'chiudi', at);
}

/** Fine imposta dalla lane (rispondente caduto, browser morto, tempo della lane). */
export function fermaDialogo(dialogo, motivo, { now }) {
  if (dialogo.fine) return { dialogo, kind: 'fine', esito: esitoDialogo(dialogo) };
  return fine(dialogo, motivo, new Date(now).toISOString());
}

/**
 * L'esito della voce: ricontrolla il candidato dell'ultima finalizzazione contro
 * l'ultima rilettura completa, mantenendo requisiti e pendenze di quella finalizzazione.
 */
export function esitoDialogo(dialogo) {
  const osservati = dialogo.giri.map(g => g.osservazione).filter(Boolean);
  const lettura = osservati.findLast(o => o.lettura)?.lettura ?? null;
  const checkpoint = dialogo.giri.findLastIndex(g => g.rivalutazione && g.osservazione?.sostanza?.versione === VERSIONE_CONFRONTO);
  const perEsito = dialogo.giri.slice(Math.max(0, checkpoint)).map(g => g.osservazione).filter(Boolean);
  const conFinal = perEsito.findLast(o => o.finalizzazione);
  const ultima = osservati.at(-1);
  const candidato = conFinal?.verifica?.candidato;
  const readback = ultima?.verifica?.readback;
  const richiesta = ultima?.verifica?.richiesta;
  const completa = readback && typeof readback.id === 'string' && readback.id && ultima?.lettura?.id === readback.id
    && Array.isArray(readback.templates) && Array.isArray(readback.triggers)
    && readback.settings && typeof readback.settings === 'object' && !Array.isArray(readback.settings);
  const richiestaCompleta = richiesta && Object.hasOwn(richiesta, 'servizio') && Array.isArray(richiesta.passiVisti)
    && (Array.isArray(richiesta.destinatariAmmessi) || richiesta.sonda === true);
  const verificabile = completa && richiestaCompleta && candidato && conFinal.candidato?.sha === sha(candidato)
    && !['fermo', 'troncato', 'card-non-supportata'].includes(ultima.kind);
  const confronto = verificabile ? confrontaSostanza(candidato, readback,
    { ...richiesta, pendenzeAperte: pendenzeAperteDa(conFinal.finalizzazione) }) : null;
  const conforme = confronto?.esito === 'conforme';
  const sostanza = confronto ? sostanzaDa(confronto) : {
    ...(conFinal?.sostanza ?? {}),
    perdite: conFinal?.sostanza?.esito === 'perdita' ? conFinal.sostanza.perdite : 'candidato, richiesta o ultima rilettura completa non disponibili',
  };
  // Solo una generazione riscrive il workflow: una risposta a parole, una riapertura o una rivalutazione
  // non correggono gli errori di quella prima.
  const erroriSalvataggio = dialogo.giri.findLast(g => !g.rivalutazione && ['parziale', 'finito'].includes(g.osservazione?.kind))?.osservazione.erroriSalvataggio;
  const verdetto = chiusura({ lettura, finalizzazione: conFinal?.finalizzazione ?? null, conforme, voce: dialogo.voce, sostanza, erroriSalvataggio });
  return {
    ...verdetto,
    motivo: dialogo.fine?.motivo ?? null,
    workflowId: dialogo.workflowId,
    lettura,
    lezioni: sostanza?.lezioni ?? [],
    daScegliere: sostanza?.daScegliere ?? [],
    generazioni: generazioniDi(dialogo, false),
    giri: dialogo.giri.length,
    domandeViste: osservati.filter(o => o.kind === 'card' || o.kind === 'domanda-testuale').length,
    domandeRisposte: dialogo.giri.filter(g => g.mossa?.kind === 'scegli').length,
  };
}

export function rivalutaDialogo(dialogo, { osservazione, evidenza, at }) {
  if (!dialogo.fine) throw new Error('dialogo ancora attivo');
  const serializzata = osservazione && JSON.parse(JSON.stringify(osservazione));
  const originale = dialogo.giri.findLast(g => !g.rivalutazione && g.osservazione?.finalizzazione);
  if (!originale || !['parziale', 'finito'].includes(serializzata?.kind)
      || !isDeepStrictEqual(originale.osservazione.finalizzazione, serializzata.finalizzazione)
      || serializzata.lettura?.id !== dialogo.workflowId) throw new Error('finalizzazione diversa dal giornale');
  const applicata = dialogo.giri.find(g => g.rivalutazione?.operationId === evidenza.operationId);
  if (applicata) {
    if (!isDeepStrictEqual(applicata.rivalutazione, evidenza)
        || !isDeepStrictEqual(applicata.osservazione, serializzata)) throw new Error('prova di rivalutazione diversa');
    return dialogo;
  }
  return { ...dialogo, giri: [...dialogo.giri, {
    n: dialogo.giri.length + 1, osservazione: serializzata, mossa: null, stato: 'osservata',
    chiaveRispondente: null, a: at, rivalutazione: evidenza,
  }] };
}

/** Un giornale finito con una finalizzazione giudicata da un confronto precedente. */
export function confrontoDaRivalutare(dialogo) {
  const osservazione = dialogo?.giri?.findLast(g => g.osservazione?.finalizzazione)?.osservazione;
  return Boolean(dialogo?.fine && osservazione && osservazione.sostanza?.versione !== VERSIONE_CONFRONTO);
}

/**
 * Per la ripresa: cosa fare di una voce dato il giornale e la rilettura attuale (null se il workflow non c'e' piu').
 * `modificata`: il draft non e' piu' quello della nostra ultima rilettura, qualcuno l'ha toccato (AGENTS.md regola 4):
 * passi o trigger diversi, un nome che non e' ne' quello richiesto ne' quello del builder, o un'altra cartella.
 * `atteso` porta nome del builder e cartella dall'esito della voce, per i giornali scritti prima che la lettura li tenesse;
 * la cartella conta solo se la voce ne ha una nel layout della run (`atteso.cartella`).
 */
export function ripresaVoce(dialogo, lettura, atteso = {}) {
  if (!dialogo?.workflowId) return 'nuovo-tentativo';
  if (!lettura) return 'eliminata';
  if (lettura.id !== dialogo.workflowId || !lettura.status) return 'non-provata';
  // Non piu' draft: qualcuno l'ha pubblicato, la lane non lo tocca piu'.
  if (lettura.status !== 'draft') return 'protetta';
  const osservazione = dialogo.giri.findLast(g => g.osservazione?.lettura)?.osservazione;
  const nostra = osservazione?.lettura;
  if (nostra && nostra.impronta !== lettura.impronta) return 'modificata';
  const completa = nostra?.improntaCompleta ?? letturaDa(osservazione?.verifica?.readback)?.improntaCompleta;
  if (completa && lettura.improntaCompleta && completa !== lettura.improntaCompleta) return 'modificata';
  if (confrontoDaRivalutare(dialogo)) return 'da-rivalutare';
  if (dialogo.fine && (!completa || !lettura.improntaCompleta)) return 'da-rivalutare';
  // Continuare scrive sul workflow: un nome o una cartella cambiati a mano lo fermano.
  const nomi = [atteso.nomeRichiesto, dialogo.voce?.nome, nostra?.nome, atteso.nomeDalBuilder].filter(Boolean);
  if (lettura.nome && nomi.length && !nomi.includes(lettura.nome)) return 'modificata';
  const cartella = !atteso.cartella ? undefined : nostra && 'parentId' in nostra ? nostra.parentId : atteso.parentId;
  if (cartella !== undefined && 'parentId' in lettura && lettura.parentId !== cartella) return 'modificata';
  if (dialogo.fine && ['chiusa', 'chiusa-con-pendenze'].includes(esitoDialogo(dialogo).stato)) return 'chiusa';
  return 'continua-dialogo';
}

// Una frase di FRASI_DRAFT conta solo come frase a se', fra punteggiatura o "e": "non non pubblicare" resta vietato.
const DRAFT_AMMESSO = new RegExp(`(?<=^|[,.;:!?]\\s*|\\se\\s)(?:${FRASI_DRAFT.join('|')})(?=\\s*(?:$|[,.;:!?]|e\\s))`, 'gi');
const VIETATO = /pubblic|publish|attiv(?!it)|activ(?!it)|\blive\b|\b(turn|switch)\w*\s+(\S+\s+){0,2}?on\b|altri workflow|other workflow/i;
// Il draft lo garantisce la pipeline, che non pubblica: passi disabilitati o una "modalita' bozza"
// non sono impostazioni di GHL e tornano come requisito not_applied, cioe' voce incompleta.
const DISABILITA = /disabilit|disabled?\b|disattiv\S*\s+(\S+\s+){0,2}?(pass|invi|messagg)|modalit[aà] bozza|draft mode/i;
const NEGA_DISABILITA = /\b(non|senza|nessun[ao]?|niente)\s+(\S+\s+){0,3}?(disabilit|disattiv)\S*/gi;

/**
 * Confine del rispondente: JSON grezzo -> Mossa lecita per questa domanda, o il motivo del rifiuto.
 * `workflow`: i nomi che il messaggio puo' citare fra virgolette, anche se contengono una parola vietata
 * ("Riattivazione"). L'opzione si accetta per testo esatto o per mapping, e torna sempre come testo: la UI clicca il testo.
 */
export function parseMossa(grezzo, domanda, { workflow = [] } = {}) {
  let m;
  try { m = typeof grezzo === 'string' ? JSON.parse(grezzo) : grezzo; } catch (error) { return { ok: false, motivo: `JSON non valido: ${error.message}` }; }
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { ok: false, motivo: 'la risposta non e\' un oggetto' };
  if (!domanda.lecite.includes(m.kind)) return { ok: false, motivo: `mossa ${m.kind} non lecita qui (lecite: ${domanda.lecite.join(', ')})` };
  const oss = domanda.osservazione;
  switch (m.kind) {
    case 'chiudi':
      return { ok: true, mossa: { kind: 'chiudi', perche: String(m.perche ?? '').slice(0, 600) } };
    case 'scrivi': {
      const testo = typeof m.testo === 'string' ? m.testo.trim() : '';
      if (!testo) return { ok: false, motivo: 'testo vuoto' };
      if (testo.length > TESTO_MAX) return { ok: false, motivo: `testo di ${testo.length} caratteri, massimo ${TESTO_MAX}` };
      const senzaNomi = workflow.reduce((s, nome) => [`«${nome}»`, `“${nome}”`, `"${nome}"`].reduce((x, citato) => x.replaceAll(citato, ''), s), testo);
      if (VIETATO.test(senzaNomi.replace(DRAFT_AMMESSO, ''))) return { ok: false, motivo: 'testo che chiede pubblicazione o tocca altri workflow' };
      if (DISABILITA.test(senzaNomi.replace(NEGA_DISABILITA, ''))) return { ok: false, motivo: 'testo che disabilita passi o chiede la modalita\' bozza: il draft lo garantisce la pipeline' };
      return { ok: true, mossa: { kind: 'scrivi', testo } };
    }
    case 'scegli': {
      if (m.clarificationId !== undefined && m.clarificationId !== oss.clarificationId) return { ok: false, motivo: 'clarificationId diverso dalla card' };
      const risposte = Array.isArray(m.risposte) ? m.risposte : [];
      const perDomanda = new Map();
      for (const r of risposte) {
        const q = oss.domande.find(x => x.id === r?.domandaId);
        if (!q) return { ok: false, motivo: `domanda ${r?.domandaId} non nella card` };
        if (perDomanda.has(q.id)) return { ok: false, motivo: `domanda ${q.id} risposta due volte` };
        const opzione = q.opzioni.find(o => o.testo === r.opzione) ?? q.opzioni.find(o => o.mapping !== null && o.mapping === r.opzione);
        if (!opzione) return { ok: false, motivo: `opzione "${r.opzione}" non fra quelle della domanda ${q.id}` };
        if (DISABILITA.test(`${opzione.testo} ${opzione.mapping ?? ''}`)) return { ok: false, motivo: `opzione "${opzione.testo}" disabilita passi: il draft lo garantisce la pipeline` };
        const ometteTrigger = /(?:without|omit|skip|defer)[_-]trigger|trigger[_-](?:later|omitted|deferred)|^name_only$/i.test(String(opzione.mapping ?? ''))
          || /\bsolo (?:il )?nome(?: del workflow)?(?: in bozza)?[.!]?$/i.test(opzione.testo)
          || /(?:non aggiungere|senza|ometti|rimanda|rinvia)\s+(?:il |l[’']|un |alcun )?(?:trigger|avvio)|(?:trigger|avvio)\s+(?:non configurato|da configurare|pi[uù] tardi)/i.test(opzione.testo)
          || (/trigger|avvio/i.test(q.testo) && opzione.mapping === '__authoring_omit_requirement__');
        if (ometteTrigger) return { ok: false, motivo: `opzione "${opzione.testo}" omette o rinvia il trigger richiesto` };
        perDomanda.set(q.id, opzione.testo);
      }
      const mancanti = oss.domande.filter(q => !perDomanda.has(q.id));
      if (mancanti.length) return { ok: false, motivo: `card risposta a meta': mancano ${mancanti.map(q => q.id).join(', ')}` };
      return { ok: true, mossa: { kind: 'scegli', clarificationId: oss.clarificationId, risposte: oss.domande.map(q => ({ domandaId: q.id, opzione: perDomanda.get(q.id) })) } };
    }
    default: return { ok: false, motivo: `mossa ${m.kind} sconosciuta` };
  }
}
