import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { attemptBudgetStop, budgetStop } from '../src/run/askai-lane.mjs';
import { causaDialogo, esitoNonTentato, rigaRiepilogo } from '../src/run/askai-esito.mjs';
import { ERRORE_QUOTA, fermaRegistro, prenotaGenerazione } from '../src/askai/budget.mjs';

const voce = { n: 7, nomeRichiesto: '[AI1] 01.1 Incarico acquisito', testo: 'prompt' };

test('la scadenza della lane si chiama tempo, non budget', () => {
  assert.deepEqual([budgetStop({ laneDeadlineMs: 1000, now: 2000 })].map(s => [s.motivo, s.causa]), [['tempo', 'tempo-esaurito']]);
  const prima = attemptBudgetStop({ laneDeadlineMs: 1000, now: 900, typicalAttemptMs: 136_000, n: 6 });
  assert.deepEqual([prima.motivo, prima.causa, prima.residuoMs], ['tempo', 'tempo-esaurito', 100]);
});

test('una voce non tentata porta la causa vera dello stop: tempo e quota non si confondono piu', () => {
  const tempo = esitoNonTentato(voce, { motivo: 'tempo', causa: 'tempo-esaurito', n: 6 });
  const quota = esitoNonTentato(voce, { motivo: 'budget', causa: 'budget-giornaliero', n: 6 });
  assert.deepEqual([tempo.causa, tempo.errore], ['tempo-non-tentato', 'non tentato: tempo della lane Ask AI esaurito al prompt 06']);
  assert.deepEqual([quota.causa, quota.errore], ['budget-non-tentato', 'non tentato: budget giornaliero Ask AI esaurito al prompt 06']);
  assert.match(rigaRiepilogo([tempo], { fermato: { motivo: 'tempo', n: 6 } }), /FERMATO: tempo della lane Ask AI esaurito al prompt 06/);
  assert.match(rigaRiepilogo([quota], { fermato: { motivo: 'budget', n: 6 } }), /FERMATO: budget giornaliero Ask AI esaurito al prompt 06/);
});

test('il dialogo fermato dalla quota resta quota sulla riga della voce', () => {
  const vuota = () => 'vuota';
  assert.equal(causaDialogo({ motivo: 'budget-giornaliero' }, { richiedeTrigger: false, vuota }), 'budget-giornaliero');
  assert.equal(causaDialogo({ motivo: 'tempo-esaurito' }, { richiedeTrigger: false, vuota }), 'tempo-esaurito');
});

test('la quota esaurita esce con un codice che il route handler distingue da ogni altro errore', t => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-codice-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const post = { path: '/workflow/L/v3/ai/build-workflow', body: '{}' };
  assert.throws(() => { prenotaGenerazione(dir, { ...post, tetto: 1 }); prenotaGenerazione(dir, { ...post, tetto: 1 }); },
    error => error.code === ERRORE_QUOTA);
  fermaRegistro(dir, { motivo: 'Rate limit reached', fino: new Date(Date.now() + 3600_000).toISOString() });
  assert.throws(() => prenotaGenerazione(dir, post), error => error.code === ERRORE_QUOTA);
});
