// Il budget dell'autore. Ogni sessione prenota un numero d'ordine (`turno.author.attempts`) e,
// quando ne parte un'altra, passa in `turno.authorHistory`. Il budget conta le sessioni prenotate
// dopo la base della finestra corrente, tranne quelle cadute per l'infrastruttura: l'autore non e'
// partito o il processo e' morto da fuori, e non c'e' uno spec da giudicare.
//
//   turno.authorWindows = [{ base, at, reason, owner? }]
//
// Si aggiunge una finestra solo con un input nuovo del cliente dopo `author_failed`, o con
// `--retry-author`. `base` e' il numero d'ordine dell'ultima sessione prima della finestra; senza
// finestre la base e' zero. Le catene `authorRecovery` e `authorProgressRecovery` dei record
// scritti prima restano su disco e non contano piu'.
import { runChiusa } from './chiusura.mjs';
import { RipresaRifiutata } from './ripresa-rifiutata.mjs';

export const AUTHOR_ATTEMPT_LIMIT = 4;
// `reviewer`: il revisore non ha prodotto una review; lo spec resta da giudicare, non e' respinto.
// `startup`: il writer e' partito ma l agente no (Hermes, credenziali, capability), il modello non ha
// ricevuto richieste.
// `preflight-unavailable`: author-check e' uscito con 2 o e' scaduto, lo spec non e' stato giudicato e il
// giro dopo lo ricontrolla senza riscriverlo (runtime.mjs, checkAndReview).
export const INFRASTRUCTURE_FAILURES = new Set(['spawn', 'startup', 'execute-error', 'reviewer', 'preflight-unavailable']);
// Una sessione salvata a meta' e trovata cosi' da chi legge turno.json e' morta da fuori
// (SIGKILL, reboot): nessun catch ha scritto il suo esito.
const INTERRUPTED = new Set(['writing', 'checking', 'reviewing']);
const lostToInfrastructure = row => INFRASTRUCTURE_FAILURES.has(row.failureKind) || INTERRUPTED.has(row.status);

export function authorBudget(turno) {
  const sessions = turno.author?.attempts ?? 0;
  const base = turno.authorWindows?.at(-1)?.base ?? 0;
  if (!Number.isSafeInteger(sessions) || !Number.isSafeInteger(base) || base < 0 || sessions < base) {
    throw new RipresaRifiutata('ripresa rifiutata: contatore dei tentativi autore non valido');
  }
  // La riga di una correzione umana porta il numero d'ordine dell'ultimo autore e non e' una sessione:
  // se si rompe o viene interrotta, quel tentativo resta contato.
  const infrastructure = new Set([...(turno.authorHistory ?? []), turno.author]
    .filter(row => row?.attempts > base && !row.humanCorrection && lostToInfrastructure(row)).map(row => row.attempts));
  const counted = sessions - base - infrastructure.size;
  return { counted, infrastructure: infrastructure.size, limit: AUTHOR_ATTEMPT_LIMIT, exhausted: counted >= AUTHOR_ATTEMPT_LIMIT };
}

const closed = turno => turno.fasi?.spec || turno.fasi?.apply || turno.worker?.implementationRequested
  || (turno.humanHandoff?.type === 'human-partial-handoff' && turno.humanHandoff.status === 'accepted')
  || turno.recovery?.sourceChanged || runChiusa(turno);

// La correzione automatica (correctOnce, runtime.mjs) parte solo dopo una review approvata ed e' una
// per run: il budget non la ferma, e il suo tentativo resta contato. Senza, una prima review arrivata
// all'ultimo tentativo non riceveva mai la correzione (sample-clinic AI-bis, 05/12).
export const automaticCorrectionRunning = turno => turno.semanticCorrection?.status === 'running';

/** Tentativi contati esauriti senza spec approvato, qualunque sia lo stato dell'ultima sessione.
 * Una correzione automatica interrotta non lo e': la prima review approvata si ripristina. */
export const authorFailed = turno => !closed(turno) && !automaticCorrectionRunning(turno) && turno.author?.status !== 'approved' && authorBudget(turno).exhausted;

export function beginAuthorAttempt(turno, { at, maxTurns, timeBudgetSeconds, checkpoint = null, previousAuthor = turno.author }) {
  if (closed(turno)) throw new RipresaRifiutata('ripresa rifiutata: spec, apply o handoff gia registrati');
  if (!automaticCorrectionRunning(turno) && authorBudget(turno).exhausted) throw new RipresaRifiutata(`autore: ${AUTHOR_ATTEMPT_LIMIT} tentativi consumati, serve un input nuovo o --retry-author`);
  if (previousAuthor?.attempts) {
    turno.authorHistory ??= [];
    if (!turno.authorHistory.some(row => row.attempts === previousAuthor.attempts)) turno.authorHistory.push(structuredClone(previousAuthor));
  }
  turno.author = { attempts: (turno.author?.attempts ?? 0) + 1, maxTurns, timeBudgetSeconds,
    status: checkpoint ? 'checking' : 'writing', startedAt: at,
    ...(checkpoint ? { checkpoint: structuredClone(checkpoint), resumedReview: true } : {}),
    ...(previousAuthor?.feedback ? { feedback: structuredClone(previousAuthor.feedback) } : {}) };
  return turno;
}

export function assertAuthorReopenable(turno) {
  if (closed(turno) || turno.author?.status === 'approved' || !authorBudget(turno).exhausted) {
    throw new RipresaRifiutata(`ripresa rifiutata: una finestra nuova serve solo dopo ${AUTHOR_ATTEMPT_LIMIT} tentativi autore falliti, senza spec o apply`);
  }
}

export function reopenAuthorBudget(turno, { at, reason, owner = null }) {
  assertAuthorReopenable(turno);
  turno.authorWindows = [...(turno.authorWindows ?? []), { base: turno.author.attempts, at, reason, ...(owner ? { owner } : {}) }];
  return turno;
}
