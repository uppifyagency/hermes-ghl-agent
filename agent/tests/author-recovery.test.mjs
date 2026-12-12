import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTHOR_ATTEMPT_LIMIT, authorBudget, beginAuthorAttempt, assertAuthorReopenable, reopenAuthorBudget } from '../src/turno/author-recovery.mjs';

const failed = (attempts, extra = {}) => ({ author: { attempts, status: 'failed', error: 'ultimo' }, fasi: {},
  authorHistory: Array.from({ length: attempts - 1 }, (_, i) => ({ attempts: i + 1, status: 'failed' })), ...extra });

test('quattro sessioni fallite esauriscono il budget, a prescindere dalle vecchie policy', () => {
  assert.equal(AUTHOR_ATTEMPT_LIMIT, 4);
  assert.deepEqual(authorBudget({}), { counted: 0, infrastructure: 0, limit: 4, exhausted: false });
  assert.equal(authorBudget(failed(3)).exhausted, false);
  assert.equal(authorBudget(failed(4)).exhausted, true);
  const legacy = failed(5, { authorRecovery: { policy: 'workflow-writer-context-v2', previousAttempts: 4, status: 'pending' },
    authorProgressRecovery: { policy: 'source-bound-author-progress-v1', previousAttempts: 2, maxAttempts: 4 } });
  assert.equal(authorBudget(legacy).exhausted, true, 'un grant pendente scritto dal codice vecchio non concede tentativi');
});

test('un fallimento di infrastruttura prenota un numero d ordine ma non consuma un tentativo', () => {
  const state = failed(4);
  state.authorHistory[1].failureKind = 'spawn';
  assert.deepEqual(authorBudget(state), { counted: 3, infrastructure: 1, limit: 4, exhausted: false });
  state.author.failureKind = 'execute-error';
  assert.equal(authorBudget(state).counted, 2);
  state.authorHistory[2].failureKind = 'timeout';
  assert.equal(authorBudget(state).counted, 2, 'un timeout del modello resta un tentativo');
});

test('beginAuthorAttempt archivia la sessione precedente una volta e rifiuta oltre il budget', () => {
  const state = failed(3);
  beginAuthorAttempt(state, { at: 'ora', maxTurns: 40, timeBudgetSeconds: 1200 });
  assert.equal(state.author.attempts, 4);
  assert.equal(state.author.status, 'writing');
  assert.deepEqual(state.authorHistory.map(row => row.attempts), [1, 2, 3]);
  state.author.status = 'failed';
  assert.throws(() => beginAuthorAttempt(state, { at: 'dopo', maxTurns: 40, timeBudgetSeconds: 1200 }), /4 tentativi consumati/);
  for (const closed of [{ fasi: { spec: {} } }, { fasi: { apply: {} } }, { worker: { implementationRequested: true } }, { recovery: { sourceChanged: true } }]) {
    assert.throws(() => beginAuthorAttempt({ ...failed(1), ...closed }, { at: 'ora' }), /ripresa rifiutata/);
  }
});

test('una finestra nuova si apre solo a budget esaurito e ne concede altri quattro', () => {
  assert.throws(() => assertAuthorReopenable(failed(3)), /ripresa rifiutata/);
  assert.throws(() => assertAuthorReopenable({ ...failed(4), author: { attempts: 4, status: 'approved' } }), /ripresa rifiutata/);
  assert.throws(() => assertAuthorReopenable({ ...failed(4), fasi: { spec: {} } }), /ripresa rifiutata/);
  const state = reopenAuthorBudget(failed(4), { at: 'ora', reason: 'input nuovo', owner: 'operatore' });
  assert.deepEqual(state.authorWindows, [{ base: 4, at: 'ora', reason: 'input nuovo', owner: 'operatore' }]);
  assert.equal(authorBudget(state).counted, 0);
  assert.throws(() => reopenAuthorBudget(state, { at: 'ancora', reason: 'doppio' }), /ripresa rifiutata/, 'una seconda finestra subito dopo non aggiunge niente');
  state.author.attempts = 8;
  assert.equal(authorBudget(state).exhausted, true);
});

test('un contatore che non torna rifiuta invece di indovinare', () => {
  for (const state of [{ author: { attempts: -1 } }, { author: { attempts: 1.5 } }, { author: { attempts: 2 }, authorWindows: [{ base: 3 }] }]) {
    assert.throws(() => authorBudget(state), /contatore dei tentativi autore non valido/);
  }
});

test('una correzione umana fallita o interrotta non restituisce un tentativo all autore', () => {
  // La riga della correzione porta il numero d'ordine dell'ultimo autore, che resta in authorHistory.
  for (const riga of [{ status: 'failed', failureKind: 'reviewer' }, { status: 'checking' }, { status: 'reviewing' }]) {
    const state = failed(4);
    state.authorHistory.push(state.author);
    state.author = { attempts: 4, humanCorrection: { status: 'reviewing' }, ...riga };
    assert.deepEqual(authorBudget(state), { counted: 4, infrastructure: 0, limit: 4, exhausted: true }, JSON.stringify(riga));
  }
});

test('un controllo offline non eseguibile non consuma un tentativo', () => {
  const state = failed(4);
  state.author.failureKind = 'preflight-unavailable';
  assert.deepEqual(authorBudget(state), { counted: 3, infrastructure: 1, limit: 4, exhausted: false });
});
