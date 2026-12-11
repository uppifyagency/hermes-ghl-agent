/*
 * La causa dello stop della lane Ask AI, da `fermato` del referto, e la causa di una voce letta
 * con quello stop. E' l'unico posto che conosce le forme scritte prima del 28/10/2026:
 * `budget-non-tentato` con `residuoMs` (attemptBudgetStop) e `budget-exhausted` con `deadlineAt`
 * (budgetStop e timer della scadenza) erano il tempo; `budget-exhausted` senza `deadlineAt` era
 * un'eccezione qualunque nel route handler. A valle di chi legge un referto esiste solo la forma
 * nuova: `tempo`, `quota`, `eccezione`, `rate-limit`, `ui-denied`, `interrotta`, `incerta`,
 * `browser` o `nessuno`.
 */
export function causaFermo(fermato) {
  if (!fermato) return 'nessuno';
  if (fermato.motivo === 'tempo') return 'tempo';
  if (fermato.causa === 'budget-non-tentato' && Number.isFinite(fermato.residuoMs)) return 'tempo';
  if (fermato.causa === 'budget-exhausted') return fermato.deadlineAt ? 'tempo' : 'eccezione';
  if (fermato.causa === 'errore-route') return 'eccezione';
  if (fermato.motivo === 'budget') return 'quota';
  if (fermato.motivo === 'browser-closed') return 'browser';
  // Lo stop del rate limit (rateLimitDaStream) non ha mai avuto un motivo.
  if (!fermato.motivo) return 'rate-limit';
  return ['rate-limit', 'ui-denied', 'interrotta', 'incerta'].includes(fermato.motivo) ? fermato.motivo : 'eccezione';
}

/** La causa di una voce nella forma nuova, dato lo stop normalizzato della lane che l'ha scritta. */
export function causaVoce(causa, fermo) {
  if (causa === 'budget-non-tentato' && fermo === 'tempo') return 'tempo-non-tentato';
  if (causa === 'budget-exhausted') return fermo === 'tempo' ? 'tempo-esaurito' : fermo === 'quota' ? 'budget-giornaliero' : 'errore-route';
  return causa;
}
