import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyAskAi, decodeAskAi } from '../src/askai/protocol.mjs';
import { isGenerativePost } from '../src/askai/budget.mjs';

const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/askai-v3/${name}.json`, import.meta.url)));
const state = exchange => JSON.parse(exchange.requestBody).state;

test('card a due domande single_select con optionMappings', () => {
  const { exchange, readback } = fixture('question-multi');
  const { question } = classifyAskAi(exchange);
  assert.equal(question.questions.length, 2);
  assert.ok(question.questions.every(q => q.type === 'single_select' && q.optionMappings.length === q.options.length));
  assert.equal(readback.templates.length, 0);
});

test('la risposta alla card porta tutte le scelte in un solo POST answer', () => {
  const domanda = classifyAskAi(fixture('question-multi').exchange).question;
  const { exchange } = fixture('question-multi-answered');
  const { clarificationResponse, authoringControl } = state(exchange);
  assert.equal(clarificationResponse.clarificationId, domanda.clarificationId);
  assert.deepEqual(clarificationResponse.answers.map(a => a.questionId), domanda.questions.map(q => q.id));
  assert.ok(clarificationResponse.answers.every((a, i) => domanda.questions[i].options.includes(a.selectedOption)));
  assert.equal(authoringControl.mode, 'answer');
  assert.equal(isGenerativePost('/workflow/L/v3/ai/message', exchange.requestBody), true);
});

test('stream troncato: risposta completa per il browser, done false, server gia scritto', () => {
  const { exchange, readback } = fixture('truncated-written');
  const decoded = decodeAskAi(exchange.response.body);
  assert.equal(exchange.response.complete, true);
  assert.equal(decoded.done, false);
  assert.equal(decoded.finish, null);
  assert.equal(decoded.malformed.length, 0);
  assert.equal(classifyAskAi(exchange).kind, 'incerto');
  assert.equal(readback.templates.length, 5);
  assert.equal(readback.triggers.length, 1);
});

test('inspect alla riapertura: run executing con runId, non generativo', () => {
  const { exchange } = fixture('inspect-executing');
  const evento = decodeAskAi(exchange.response.body).events.find(e => e.type === 'workflow:authoring-control');
  assert.equal(evento.payload.status, 'executing');
  assert.match(evento.payload.runId, /^[0-9a-f-]{36}$/);
  assert.equal(state(exchange).authoringControl.mode, 'inspect');
  assert.equal(isGenerativePost('/workflow/L/v3/ai/message', exchange.requestBody), false);
});

test('Continue manda resume sulla stessa run e conta come generazione', () => {
  const inspect = decodeAskAi(fixture('inspect-executing').exchange.response.body).events.find(e => e.type === 'workflow:authoring-control');
  const { exchange } = fixture('resume');
  assert.deepEqual(state(exchange).authoringControl, { mode: 'resume', runId: inspect.payload.runId, automatic: false });
  assert.equal(isGenerativePost('/workflow/L/v3/ai/message', exchange.requestBody), true);
  assert.equal(classifyAskAi(exchange).kind, 'domanda');
});

test('parziale con soli unsupported, rilettura con trigger e 8 azioni', () => {
  const { exchange, readback } = fixture('partial-unsupported-only');
  const outcome = classifyAskAi(exchange);
  assert.equal(outcome.kind, 'parziale');
  assert.equal(outcome.finalization.outcome, 'partially_applied');
  const aperti = outcome.finalization.requirements.filter(r => !['satisfied', 'already_satisfied'].includes(r.disposition));
  assert.deepEqual(aperti.map(r => r.disposition), ['unsupported']);
  assert.equal(outcome.target.workflowId, readback.id);
  assert.equal(readback.version, 4);
  assert.equal(readback.templates.length, 8);
  assert.deepEqual(readback.triggers.map(t => t.type), ['opportunity_status_changed']);
});
