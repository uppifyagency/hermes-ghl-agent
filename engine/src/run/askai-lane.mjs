
export const ASKAI_MANUAL_BUDGET_MS = 25 * 60_000;
export const ASKAI_LANE_MARGIN_MS = 3 * 60_000;
export const ASKAI_TYPICAL_ATTEMPT_MS = 136_000;

const BROWSER_DEATH = /Target page, context or browser has been closed|browser(?: context)? has been closed|context has been closed|Target closed/i;

export function isBrowserDeathError(error) {
  return BROWSER_DEATH.test(String(error?.message ?? error ?? ''));
}

export function browserDeathAction({ deaths = 0 } = {}) {
  const next = Number.isSafeInteger(deaths) && deaths >= 0 ? deaths + 1 : 1;
  return { action: next === 1 ? 'recreate' : 'stop', deaths: next };
}

export function parseDeadlineAt(value) {
  if (value === null || value === undefined || value === '') return null;
  const ms = Date.parse(String(value));
  if (!Number.isFinite(ms)) throw new Error('scadenza worker Ask AI non valida: serve ISO-8601');
  return { at: new Date(ms).toISOString(), ms };
}

/**
 * Risolve la finestra una sola volta al confine della lane. La scadenza del
 * worker e' assoluta; il budget effettivo e' la scadenza meno il margine.
 */
export function resolveLaneWindow({ deadlineAt = null, now = Date.now(), marginMs = ASKAI_LANE_MARGIN_MS, defaultBudgetMs = ASKAI_MANUAL_BUDGET_MS } = {}) {
  if (!Number.isFinite(now)) throw new Error('ora Ask AI non valida');
  if (!Number.isFinite(marginMs) || marginMs < 0) throw new Error('margine Ask AI non valido');
  if (!Number.isFinite(defaultBudgetMs) || defaultBudgetMs <= 0) throw new Error('default budget Ask AI non valido');
  const parsed = parseDeadlineAt(deadlineAt);
  const workerDeadlineMs = parsed?.ms ?? now + defaultBudgetMs + marginMs;
  const laneDeadlineMs = workerDeadlineMs - marginMs;
  return {
    source: parsed ? 'worker' : 'manual-default',
    deadlineAt: new Date(workerDeadlineMs).toISOString(),
    laneDeadlineAt: new Date(laneDeadlineMs).toISOString(),
    workerDeadlineMs,
    laneDeadlineMs,
    budgetMs: Math.max(0, laneDeadlineMs - now),
    marginMs,
  };
}

export function budgetStop({ laneDeadlineMs = null, startedAt = null, now = Date.now(), budgetMs = null, at = null, n = null } = {}) {
  const deadline = Number.isFinite(laneDeadlineMs)
    ? laneDeadlineMs
    : (startedAt !== null && Number.isFinite(startedAt) && Number.isFinite(budgetMs) ? startedAt + budgetMs : null);
  if (deadline === null) throw new Error('scadenza Ask AI mancante');
  if (now < deadline) return null;
  return { motivo: 'tempo', causa: 'tempo-esaurito', at: at || new Date(now).toISOString(), deadlineAt: new Date(deadline).toISOString(), ...(n === null ? {} : { n }) };
}

export function attemptBudgetStop({ laneDeadlineMs, now = Date.now(), typicalAttemptMs = ASKAI_TYPICAL_ATTEMPT_MS, n = null } = {}) {
  if (!Number.isFinite(laneDeadlineMs)) throw new Error('scadenza lane Ask AI mancante');
  if (!Number.isFinite(typicalAttemptMs) || typicalAttemptMs <= 0) throw new Error('durata tipica tentativo Ask AI non valida');
  const residuoMs = laneDeadlineMs - now;
  if (residuoMs >= typicalAttemptMs) return null;
  return {
    motivo: 'tempo',
    causa: 'tempo-esaurito',
    at: new Date(now).toISOString(),
    deadlineAt: new Date(laneDeadlineMs).toISOString(),
    residuoMs,
    typicalAttemptMs,
    ...(n === null ? {} : { n }),
  };
}
