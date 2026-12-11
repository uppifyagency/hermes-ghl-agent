// La consegna Ask AI dice PERCHE' un prompt e' vuoto con la causa di askai, e tratta
// un workflow con passi ma 0 trigger (ERA, prompt 09 del 23/09/2026) come INCOMPLETO.
// Funzioni pure, nessuna rete.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registraGenerazione } from '../src/run/askai-current.mjs';

process.env.GHL_CLIENT = 'northwind-realty';
process.env.GHL_LOCATION_ID = 'LOC00000000000000008';

const { daReadback, statoConsegna, motivoVuoto, componi, componiSlack, todoWorkflow, senzaTrigger } = await import('../src/run/deliver-askai.mjs');

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'askai-stream');
const back09 = JSON.parse(readFileSync(join(DIR, 'readback-senza-trigger.09.json'), 'utf8'));

const pieno = (n) => ({ n, nomeRichiesto: `W${n}`, id: `id-${n}`, nomeDalBuilder: `W${n}`, nomeRispettato: true, ok: true, esito: 'ok', steps: 3, stepTypes: ['wait'], triggers: [{ type: 'form_submission', conditions: [] }], richiedeTrigger: true });
const incompleto09 = {
  n: 9, nomeRichiesto: back09.name, id: back09.id, nomeDalBuilder: back09.name, nomeRispettato: true,
  ok: false, esito: 'incompleto', causa: 'senza-trigger', steps: back09.steps, stepTypes: back09.stepTypes, triggers: back09.triggers,
};
const rateLimit = { quota: '50/giorno', ripresa: '2026-09-24T12:17:00.000Z' };
const referto = () => ({
  client: 'northwind-realty', run: 'AI1', locationId: 'LOC00000000000000008', promptsFile: 'p.md', promptTotali: 4, riusciti: 1, stepGenerati: 3,
  workflows: [
    pieno(8),
    incompleto09,
    { n: 10, nomeRichiesto: 'W10', ok: false, esito: 'vuoto', causa: 'rate-limit', rateLimit, errore: 'rate limit di build-workflow: ...' },
    { n: 11, nomeRichiesto: 'W11', ok: false, esito: 'vuoto', causa: 'rate-limit-non-tentato', rateLimit, errore: 'non tentato' },
  ],
});

test('la causa dei vuoti viene dall\'esito di askai, non dal generico «nessun readback»', () => {
  const r = referto();
  assert.match(motivoVuoto(r.workflows[2]), /limite giornaliero di build-workflow.*riprendere dopo le 2026-09-24 14:17.*causa `rate-limit`/);
  assert.match(motivoVuoto(r.workflows[3]), /non tentato: la run si e' fermata sul rate limit.*causa `rate-limit-non-tentato`/);
  assert.match(motivoVuoto({ n: 5, ok: false, causa: 'domanda-non-risolta', errore: 'nessun workflow nuovo' }), /domanda.*causa `domanda-non-risolta`/);
  assert.match(motivoVuoto({ id: 'x', nomeDalBuilder: 'New Workflow : 1', ok: false, steps: 0, causa: 'auto-save-fallito' }), /guscio vuoto.*causa `auto-save-fallito`/);
  assert.doesNotMatch(motivoVuoto(r.workflows[3]), /nessun readback/);
});

test('passi ma 0 trigger: INCOMPLETO in cima ai problemi, stato INCOMPLETO', () => {
  assert.equal(senzaTrigger(incompleto09), true);
  assert.match(motivoVuoto(incompleto09), /4 passi ma 0 trigger.*causa `senza-trigger`/);

  const stato = statoConsegna(referto());
  assert.equal(stato.completo, false);
  assert.equal(stato.N, 1);
  assert.deepEqual(stato.vuoti.map((v) => [v.n, v.tipo]), [[9, 'incompleto'], [10, 'vuoto'], [11, 'vuoto']]);

  const testo = componi(referto());
  assert.match(testo, /Stato: INCOMPLETO: 1\/4 workflow con passi\./);
  const cima = testo.slice(0, testo.indexOf('## Workflow finali'));
  assert.match(cima, /### Prompt vuoti o senza trigger/);
  assert.match(cima, /- 09\. .* INCOMPLETO, sul CRM da completare: 4 passi ma 0 trigger/);
  assert.match(cima, /- 11\. W11 .*rate-limit-non-tentato/);
  assert.match(testo, /Aggiungere il trigger richiesto dal prompt/);
  assert.match(componiSlack(referto()), /^⚠️ INCOMPLETO/);
});

test('un vecchio esito ok con passi e 0 trigger, su un prompt che chiede il trigger, non e\' piu\' pronto', () => {
  const w = { ...pieno(3), triggers: [] };
  assert.equal(senzaTrigger(w), true);
  const stato = statoConsegna({ promptTotali: 1, workflows: [w] });
  assert.equal(stato.completo, false);
  assert.equal(stato.vuoti[0].tipo, 'incompleto');
  assert.match(todoWorkflow(w)[0].testo, /Aggiungere il trigger/);
});

test('senza riga Trigger: nel prompt, 0 trigger non e\' un difetto', () => {
  const w = { ...pieno(4), triggers: [], richiedeTrigger: false };
  assert.equal(senzaTrigger(w), false);
  assert.equal(statoConsegna({ promptTotali: 1, workflows: [w] }).completo, true);
});

test('la consegna distingue salvataggio avviato da salvataggio assente', () => {
  const testo = motivoVuoto({ ok: false, steps: 0, causa: 'salvataggio-ui-non-materializzato' });
  assert.match(testo, /salvataggio UI avviato.*rilettura restituisce 0 passi/);
  assert.doesNotMatch(testo, /non ha avviato/);
});

test('R6 consegna un invio incerto con gli id da riconciliare senza proporre replay', () => {
  const row = { n: 1, nomeRichiesto: 'W1', ok: false, esito: 'incerta', causa: 'incerta', idNuovi: ['CRM_INCERTO'] };
  const text = motivoVuoto(row);
  assert.match(text, /invio.*incerto.*riconcilia/i);
  assert.match(text, /CRM_INCERTO/);
  assert.doesNotMatch(text, /nessun readback|0 step|riprendere/);
});

test('delivery non promuove un parziale v3 con passi e trigger', () => {
  const finalization = { outcome: 'partially_applied', requirements: [{ disposition: 'setup_required' }] };
  const existing = registraGenerazione({ ok: false, causa: 'setup_required', esito: 'incompleto', protocol: { kind: 'parziale' }, finalization }, 'synthetic-protocol-assessment');
  const result = daReadback({ n: 1, nomeRichiesto: 'W1', testo: 'Trigger: contatto', richiedeTrigger: true }, { id: 'id', name: 'W1', steps: 1, status: 'draft', triggers: [{ type: 'contact_created' }] }, 'readback', existing);
  assert.equal(result.ok, false);
  assert.equal(result.causa, 'setup_required');
  assert.deepEqual(result.finalization, finalization);
});

test('una voce Ask AI con le spunte spente chiede di accenderle nella todolist', () => {
  const base = { n: 1, ok: true, steps: 2, triggers: [{ type: 'contact_tag' }], nomeRispettato: true, nomeDalBuilder: 'X', nomeRichiesto: 'X' };
  assert.ok(todoWorkflow({ ...base, spunteSpente: ['allowMultipleOpportunity'] }).some(t => /Allow re-entry.*Allow multiple opportunities/.test(t.testo)));
  assert.ok(!todoWorkflow({ ...base, spunteSpente: [] }).some(t => /Allow re-entry/.test(t.testo)));
});
