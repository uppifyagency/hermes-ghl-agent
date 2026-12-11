import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UNITA_ATTESA, giorniPerMesi, azioni } from '../src/compile/azioni/tempo.mjs';
import { IMPLEMENTATION_REQUIREMENTS, VINCOLI_COMPILATORE } from '../src/author/authoring.mjs';
import { OPERATORI_CUSTOM } from '../src/compile/azioni/opportunita.mjs';

const wait = azioni.find((voce) => voce.spec === 'wait');

test('vincoli: autore e revisori leggono le unita d attesa di tempo.mjs, non una copia', () => {
  for (const unita of UNITA_ATTESA) assert.match(VINCOLI_COMPILATORE[0], new RegExp(`\\b${unita}\\b`));
  for (const riga of VINCOLI_COMPILATORE) assert.ok(IMPLEMENTATION_REQUIREMENTS.includes(riga));
});

test('vincoli: la conversione dei mesi sta dentro i mesi di calendario', () => {
  // n mesi consecutivi durano: 1 -> 28..31, 6 -> 181..184, 11 -> 334..337, 12 -> 365..366
  assert.deepEqual([1, 6, 11, 12].map(giorniPerMesi), [30, 183, 335, 365]);
  assert.match(VINCOLI_COMPILATORE[0], /11 mesi = 335 giorni/);
});

test('vincoli: il preflight che respinge months dice quanti days scrivere', () => {
  assert.match(wait.requisiti({ type: 'wait', value: 11, unit: 'months' }), /11 months = 335 days/);
  assert.match(wait.requisiti({ type: 'wait', value: 1, unit: 'years' }), /1 years = 365 days/);
  assert.equal(wait.requisiti({ type: 'wait', value: 335, unit: 'days' }), null);
  assert.doesNotMatch(wait.requisiti({ type: 'wait', value: 2, unit: 'weeks' }), /mesi/);
  const prima = wait.requisiti({ type: 'wait', appointment: { when: 'before', value: 2, unit: 'months' } });
  assert.match(prima, /2 months = 61 days, oltre i 30 giorni/, 'un offset dall appuntamento oltre 30 giorni non si riscrive in days: il preflight lo respingerebbe di nuovo');
});

test('vincoli: la regola della fase di partenza e la stessa del contratto workflow', () => {
  const riga = readFileSync(new URL('../knowledge/spec-workflow.md', import.meta.url), 'utf8').split('\n').find((r) => r.startsWith('| `opportunity_changed`'));
  assert.match(riga, /nello stesso ramo di `if_else`[^|]*fase di partenza[^|]*non in `wait_condition`/);
  assert.match(VINCOLI_COMPILATORE[1], /nello stesso ramo di if_else la condizione \{pipeline, stage\} sulla fase di partenza \(non in wait_condition/);
  assert.match(VINCOLI_COMPILATORE[1], /Con piu fasi di partenza scrivi un ramo per ogni fase/, 'il caso Corsi: una guardia su una sola fase esclude le altre');
});

test('vincoli: ogni operatore che il compilatore accetta su un campo custom e scritto nel contratto workflow', () => {
  const doc = readFileSync(new URL('../knowledge/spec-workflow.md', import.meta.url), 'utf8');
  const paragrafo = doc.slice(doc.indexOf('Per i custom field'), doc.indexOf('Giorno e ora correnti'));
  assert.ok(paragrafo.length > 0, 'paragrafo dei custom field non trovato in spec-workflow.md');
  const mancanti = [...OPERATORI_CUSTOM].filter((op) => !paragrafo.includes(`"${op}"`));
  assert.deepEqual(mancanti, [], 'operatori mancanti dal paragrafo custom field di spec-workflow.md: l autore crede che il compilatore non li sappia scrivere');
  assert.doesNotMatch(paragrafo, /custom_fields\.<id>/, 'il compilatore scrive l id nudo del campo');
});
