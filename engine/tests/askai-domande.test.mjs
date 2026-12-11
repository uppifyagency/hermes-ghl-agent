// La lane Ask AI davanti a una domanda del builder, provata sulle catture vere di
// Northwind Realty del 22/09/2026: 8 gusci "New Workflow : <ts>" con 0 step, tutti con un
// `workflow:clarification` al posto della costruzione (tests/fixtures/askai-stream/).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  leggiStream, eventiStream, causaVuoto, causaRitentabile,
  streamDalTraffico, autoSaveFalliti, unisciStream, rigaRiepilogo, rigaNomi,
} from '../src/run/askai-esito.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'askai-stream');
const leggi = (nome) => readFileSync(join(DIR, nome), 'utf8');
const GUSCI = ['04', '06', '07', '08', '09', '10', '13', '18'];

test('ogni guscio di ERA porta una domanda con un default, e nessuna costruzione', () => {
  for (const n of GUSCI) {
    const s = leggiStream(leggi(`guscio.${n}.sse.txt`));
    assert.equal(s.completo, false, `guscio ${n}: non deve risultare costruito`);
    assert.ok(s.domande, `guscio ${n}: domanda non riconosciuta`);
    assert.ok(s.domande.clarificationId, `guscio ${n}: clarificationId assente`);
    assert.ok(s.domande.domande.length >= 1, `guscio ${n}: nessuna domanda estratta`);
    for (const d of s.domande.domande) {
      assert.ok(d.id && d.domanda, `guscio ${n}: domanda senza id o testo`);
      assert.ok(typeof d.default === 'string' && d.default.length, `guscio ${n}: default mancante per "${d.domanda}"`);
    }
  }
});

test('il 07 chiede il canale della notifica interna, default Email', () => {
  const s = leggiStream(leggi('guscio.07.sse.txt'));
  assert.equal(s.domande.domande.length, 1);
  const [d] = s.domande.domande;
  assert.equal(d.gap, 'channel');
  assert.equal(d.default, 'Email');
  assert.deepEqual(d.opzioni, ['Email', 'SMS', 'Notifica in-app', 'Altro']);
  assert.match(d.domanda, /notifica interna/);
  assert.deepEqual(s.tipiEvento, ['workflow:thinking', 'workflow:progress', 'workflow:clarification']);
});

test('il 06 fa due domande, trigger e nomi: entrambi i default escono', () => {
  const s = leggiStream(leggi('guscio.06.sse.txt'));
  assert.equal(s.domande.domande.length, 2);
  assert.deepEqual(s.domande.domande.map((d) => d.gap), ['trigger', 'specifics']);
  assert.ok(s.domande.domande.every((d) => d.default));
  assert.equal(s.domande.assunzioniSeSalti.length, 2);
});

test('una costruzione completa non e\' una domanda, e porta azioni e nome proposto', () => {
  const s = leggiStream(leggi('costruzione-completa.17.sse.txt'));
  assert.equal(s.domande, null);
  assert.equal(s.completo, true);
  assert.ok(s.azioniGenerate >= 1);
  assert.equal(s.nomeProposto, 'Notifica apertura email');
});

test('cause: domanda, auto-save 500, costruzione senza passi, UI, timeout', () => {
  const domanda = [{ f: 'res', u: 'https://x/v3/ai/build-workflow', b: leggi('guscio.07.sse.txt') }];
  assert.equal(causaVuoto({ workflowNato: true, stream: domanda }), 'domanda-non-risolta');

  const traffico14 = JSON.parse(leggi('traffico-autosave-500.14.json'))
    .map((r) => (/build-workflow/.test(r.u) ? { ...r, b: leggi('costruzione-autosave-500.14.sse.txt') } : r));
  const stream14 = streamDalTraffico(traffico14);
  const falliti14 = autoSaveFalliti(traffico14);
  assert.equal(stream14.length, 1);
  assert.deepEqual(falliti14.map((r) => r.s), [500], 'auto-save/settings 200 non e\' un auto-save fallito');
  assert.equal(causaVuoto({ workflowNato: true, stream: stream14, autoSave: falliti14 }), 'auto-save-fallito');
  assert.equal(causaVuoto({ workflowNato: true, stream: stream14, autoSave: [] }), 'salvataggio-ui-assente');

  // La domanda risolta: dopo lo Skip arriva una costruzione, l'ultimo stream conta.
  const risolta = [...domanda, { f: 'res', u: 'https://x/v3/ai/build-workflow', b: leggi('costruzione-completa.17.sse.txt') }];
  assert.equal(causaVuoto({ workflowNato: true, stream: risolta }), 'salvataggio-ui-assente');

  assert.equal(causaVuoto({ faseUi: true, errore: 'iframe automation mai comparso' }), 'ui');
  assert.equal(causaVuoto({ errore: 'nessun workflow nuovo entro 300s' }), 'nessun-workflow');
  assert.equal(causaVuoto({ workflowNato: true }), 'timeout');
  assert.equal(causaVuoto({ errore: 'boom' }), 'errore');
  assert.equal(causaRitentabile('ui'), true, 'un iframe transitorio consuma un tentativo');
  assert.equal(causaRitentabile('domanda-non-risolta'), true);
});

test('tutti gli stream di un tentativo restano in un file solo, e si rileggono', () => {
  const unito = unisciStream([
    { b: leggi('guscio.07.sse.txt') },
    { b: leggi('costruzione-completa.17.sse.txt') },
  ]);
  assert.match(unito, /^: --- stream 1 di 2 ---/);
  const tipi = eventiStream(unito).map((e) => e.evento);
  assert.ok(tipi.includes('workflow:clarification'));
  assert.ok(tipi.includes('workflow:complete'));
});

test('riga di riepilogo e riga dei nomi: stabili e grepabili', () => {
  const esiti = [
    { n: 1, esito: 'ok', nomeRispettato: true, rinomina: { riuscita: true } },
    { n: 7, esito: 'vuoto', nomeRispettato: false, rinomina: null },
    { n: 14, esito: 'vuoto', nomeRispettato: false, rinomina: null },
    { n: 3, esito: 'ok', nomeRispettato: false, rinomina: { riuscita: false } },
  ];
  assert.equal(rigaRiepilogo(esiti), 'esito askai: 2/4 con passi; vuoti: 07,14');
  assert.equal(rigaNomi(esiti), 'nomi askai: 1/4 come richiesto; rinomine fallite: 03');
  assert.equal(rigaRiepilogo([{ n: 2, esito: 'ok' }]), 'esito askai: 1/1 con passi; vuoti: nessuno');
  assert.match(rigaRiepilogo(esiti), /^esito askai: \d+\/\d+ con passi; vuoti: (nessuno|\d{2}(,\d{2})*)$/);
});

test('un auto-save 200 con readback vuoto non si dichiara mai assente e non si ritenta', () => {
  const stream = [{ f: 'res', u: 'build-workflow', s: 200, b: leggi('costruzione-completa.17.sse.txt') }];
  const cause = causaVuoto({ workflowNato: true, stream, autoSave: [{ f: 'res', s: 200 }] });
  assert.equal(cause, 'salvataggio-ui-non-materializzato');
  assert.equal(causaRitentabile(cause), false);
});
