import { confrontaSostanza, SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import { test } from 'node:test';
import { capturePage } from './helpers/askai-capture-page.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { redactAiBody, redactAiUrl } from '../src/askai/capture.mjs';
import { isGenerativePost, generationsUsed } from '../src/askai/budget.mjs';
import { decodeAskAi, classifyAskAi, askAiExitCode } from '../src/askai/protocol.mjs';
const fixture = name => JSON.parse(readFileSync(new URL(`./fixtures/askai-v3/${name}.json`, import.meta.url)));

test('v3 live inspect porta authoring-control none e DONE, senza generazione', () => {
  const { exchange } = fixture('inspect');
  const decoded = decodeAskAi(exchange.response.body);
  assert.equal(decoded.done, true);
  assert.deepEqual(decoded.events.map(event => [event.type, event.payload.status]), [['workflow:authoring-control', 'none']]);
  assert.equal(classifyAskAi(exchange).kind, 'incerto');
});

test('redazione completa conserva catalogo e correla sessione oscurando segreti annidati', () => {
  const raw = JSON.stringify({ sessionId: 'session-A', state: { actionConfigs: { custom_code: { type: 'custom_code', attributes: { html: 'x'.repeat(22000) } } }, credentials: { accessToken: 'sensitive', clientSecret: 'sensitive2', apiKey: 'sensitive3' }, userContext: { email: 'agent@example.com' } } });
  const result = JSON.parse(redactAiBody(raw));
  assert.match(result.sessionId, /^ID-/);
  assert.equal(result.state.actionConfigs.custom_code.attributes.html.length, 22000);
  assert.deepEqual(result.state.credentials, { accessToken: '[REDACTED]', clientSecret: '[REDACTED]', apiKey: '[REDACTED]' });
  assert.equal(result.state.userContext.email, '[EMAIL]');
  assert.equal(JSON.parse(redactAiBody(raw)).sessionId, result.sessionId);
});

test('redazione di JSON annidato nei frame SSE conserva gli eventi senza segreti', () => {
  const raw = `data: ${JSON.stringify({ type: 'data-workflow-event', data: JSON.stringify({ type: 'workflow:error', payload: { message: 'bad', token: 'secret-value' } }) })}\n\ndata: [DONE]\n\n`;
  const redacted = redactAiBody(raw);
  assert.equal(redacted.includes('secret-value'), false);
  assert.deepEqual(decodeAskAi(redacted).events[0], { type: 'workflow:error', payload: { message: 'bad', token: '[REDACTED]' } });
});

const stream = frames => frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n';
const exchange = frames => ({ response: { complete: true, status: 200, body: stream(frames) } });

test('casi sintetici dichiarati: rate limit, errore, rifiuto, parziale e cattura malformata', () => {
  assert.equal(classifyAskAi({ response: { complete: true, status: 429, body: '{"error":"Rate limit reached"}' } }).kind, 'rate-limit');
  assert.equal(classifyAskAi(exchange([{ type: 'error', errorText: 'backend_error' }])).kind, 'errore');
  assert.equal(classifyAskAi(exchange([{ type: 'finish', finishReason: 'content-filter' }])).kind, 'rifiuto');
  assert.equal(classifyAskAi(exchange([{ type: 'finish', finishReason: 'length' }])).kind, 'parziale');
  assert.equal(classifyAskAi({ response: { complete: true, status: 200, body: 'data: {bad}\n\n' } }).kind, 'incerto');
});

test('testo libero che parla di quota non ferma la run', () => {
  assert.equal(classifyAskAi(exchange([{ type: 'text-delta', id: 'text', delta: 'Rate limit reached' }, { type: 'finish', finishReason: 'stop' }])).kind, 'risposta');
});

test('redazione URL dentro HTML e JSON annidato resta JSON valido', () => {
  const html = '<a href="https://example.com/doc?token=secret" target="blank">doc</a>';
  const result = JSON.parse(redactAiBody(JSON.stringify({ state: { actionConfigs: { fb: { html } } } })));
  assert.equal(result.state.actionConfigs.fb.html, '<a href="https://example.com/doc" target="blank">doc</a>');
  const raw = `data: ${JSON.stringify({ type: 'data-workflow-event', data: JSON.stringify({ type: 'trace:init', payload: { url: 'https://example.com/trace?token=secret' } }) })}\n\n`;
  assert.equal(decodeAskAi(redactAiBody(raw)).malformed.length, 0);
});

test('segreti oggetto e array sono oscurati per intero', () => {
  const fixtureData = { nested: ['test-only-value'] };
  const result = JSON.parse(redactAiBody(JSON.stringify({ state: { token: { value: 'test-only-value' }, credentials: { password: fixtureData.nested } } })));
  assert.equal(result.state.token, '[REDACTED]');
  assert.equal(result.state.credentials.password, '[REDACTED]');
});

test('generazione live completa con candidate canonico ma workflow server vuoto', () => {
  const { exchange, readback } = fixture('simple-empty');
  const generated = classifyAskAi(exchange);
  assert.equal(generated.kind, 'generato');
  assert.equal(generated.expected.actions.length, 1);
  assert.equal(generated.decoded.finish.finishReason, 'stop');
  assert.equal(generated.decoded.malformed.length, 0);
  assert.equal(classifyAskAi(exchange, readback, SENZA_RICHIESTA).kind, 'vuoto');
});

test('casi derivati dichiarati: candidato live persistito, drift e finalizzazione parziale', () => {
  const { exchange, readback } = fixture('simple-empty');
  const generated = classifyAskAi(exchange);
  const persisted = { ...readback, name: generated.expected.name, settings: generated.expected.settings, templates: generated.expected.actions, triggers: generated.expected.triggers };
  assert.equal(classifyAskAi(exchange, persisted, SENZA_RICHIESTA).kind, 'finito');
  assert.equal(classifyAskAi(exchange, { ...persisted, status: 'published' }, SENZA_RICHIESTA).kind, 'errore');
  assert.equal(classifyAskAi(exchange, { ...persisted, templates: persisted.templates.map(t => ({ ...t, attributes: { ...t.attributes, html: 'wrong' } })) }, SENZA_RICHIESTA).kind, 'parziale');
  const frames = generated.decoded.frames.map(frame => frame.type === 'tool-output-available' && frame.output?.contractVersion === 'workflow-authoring-result-v2' ? { ...frame, output: { ...frame.output, outcome: 'partial' } } : frame);
  assert.equal(classifyAskAi({ response: { ...exchange.response, body: stream(frames) } }, persisted, SENZA_RICHIESTA).kind, 'parziale');
});

test('modifica live coincide con workflow draft riletto e due azioni', () => {
  const { exchange, readback } = fixture('edit');
  assert.equal(readback.templates.length, 2);
  assert.equal(classifyAskAi(exchange, readback, SENZA_RICHIESTA).kind, 'finito');
});

test('domanda live porta clarification e non cambia il workflow precedente', () => {
  const { exchange, readback } = fixture('question');
  const outcome = classifyAskAi(exchange, readback, SENZA_RICHIESTA);
  assert.equal(outcome.kind, 'domanda');
  assert.equal(outcome.question.questions.length, 1);
  assert.equal(readback.templates.length, 2);
});


test('budget conta prompt e legacy; inspect e acknowledge osservati sono separati', () => {
  const path = '/workflow/location/v3/ai/message';
  assert.equal(isGenerativePost(path, '{"state":{"authoringControl":{"mode":"inspect"}}}'), false);
  assert.equal(isGenerativePost(path, '{"state":{"authoringControl":{"mode":"acknowledge"}}}'), false);
  assert.equal(isGenerativePost(path, '{"state":{"authoringControl":{"mode":"resume"}}}'), true);
  assert.equal(isGenerativePost(path, '{"trigger":"submit-message"}'), true);
  assert.equal(isGenerativePost('/workflow/location/v3/ai/build-workflow', '{}'), true);
  assert.equal(isGenerativePost(path, 'unknown'), true);
  assert.equal(generationsUsed({ posts: [{ path, body: '{"state":{"authoringControl":{"mode":"inspect"}}}' }, { path, body: '{"trigger":"submit-message"}' }] }), 1);
});

test('URL conserva location e workflow, oscurando credenziali e query segrete', () => {
  const result = new URL(redactAiUrl('https://user:password@example.com/ai?locationId=location&workflowId=workflow&token=secret#auth'));
  assert.equal(result.username, ''); assert.equal(result.password, ''); assert.equal(result.hash, '');
  assert.equal(result.searchParams.get('locationId'), 'location');
  assert.equal(result.searchParams.get('workflowId'), 'workflow');
  assert.equal(result.searchParams.get('token'), '[REDACTED]');
});

test('legacy v3 live esiste e chiude con workflow:complete e DONE senza finish SDK', () => {
  const { exchange, readback } = fixture('legacy-build');
  assert.equal(exchange.response.status, 200);
  assert.equal(exchange.response.complete, true);
  assert.equal(classifyAskAi(exchange).kind, 'generato');
  assert.equal(decodeAskAi(exchange.response.body).finish, null);
  assert.equal(classifyAskAi(exchange, readback, SENZA_RICHIESTA).kind, 'vuoto');
});

test('Chat live porta chatOnly true e conserva la baseline sul server', () => {
  const { exchange, readback } = fixture('chat');
  assert.equal(JSON.parse(exchange.requestBody).state.chatOnly, true);
  assert.equal(classifyAskAi(exchange, readback, SENZA_RICHIESTA).kind, 'risposta');
  assert.equal(readback.templates.length, 1);
});

test('Point & Edit live circoscrive la selezione e persiste due note', () => {
  const { exchange, readback } = fixture('point-edit');
  const state = JSON.parse(exchange.requestBody).state;
  assert.equal(state.pointAndEdit.actionIds.length, 1);
  assert.equal(classifyAskAi(exchange, readback, SENZA_RICHIESTA).kind, 'finito');
  assert.equal(readback.templates.length, 2);
  const note = readback.templates.find(template => template.id === state.pointAndEdit.actionIds[0]);
  assert.equal(note.attributes.html, '<p>Point and Edit v3</p>');
});

test('domanda testuale live senza clarification non è una card strutturata', () => {
  const { exchange, readback } = fixture('text-question');
  assert.equal(classifyAskAi(exchange, readback, SENZA_RICHIESTA).kind, 'risposta');
  assert.equal(decodeAskAi(exchange.response.body).events.some(event => event.type === 'workflow:clarification'), false);
});

test('recorder salva exchange correlato e risposta SSE oltre 200000 caratteri senza troncamento', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { captureAskAi } = await import('../src/askai/capture.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'askai-v3-capture-'));
  const page = capturePage();
  const request = { url: () => 'https://backend.leadconnectorhq.com/workflow/location/v3/ai/message', method: () => 'POST', headers: () => ({ authorization: 'secret', 'x-workflow-id': 'workflow' }), resourceType: () => 'fetch', frame: () => ({ url: () => 'https://client-app-automation-workflows.leadconnectorhq.com/' }), postData: () => '{"sessionId":"one","state":{"token":"secret"}}' };
  const body = stream([{ type: 'text-delta', id: 'text', delta: 'x'.repeat(220000) }, { type: 'finish', finishReason: 'stop' }]);
  const capture = captureAskAi(page, directory);
  await capture.ready();
  try {
    page.emit('request', request);
    page.emit('response', { request: () => request, url: request.url, status: () => 200, headers: () => ({ 'content-type': 'text/event-stream' }), text: async () => body });
    await capture.flush();
    const records = JSON.parse(readFileSync(join(directory, 'traffic.json'), 'utf8'));
    assert.equal(records.length, 1); assert.equal(records[0].id, 1);
    assert.equal(records[0].response.complete, true);
    assert.equal(decodeAskAi(records[0].response.body).frames[0].delta.length, 220000);
    assert.equal(JSON.stringify(records).includes('secret'), false);
  } finally { capture.dispose(); rmSync(directory, { recursive: true, force: true }); }
});

test('errore live HTTP 400 per messages non array è terminale e lascia workflow vuoto', () => {
  const { exchange, readback } = fixture('invalid');
  assert.equal(exchange.response.status, 400);
  assert.equal(JSON.parse(exchange.response.body).error, 'Invalid request');
  assert.equal(classifyAskAi(exchange, readback, SENZA_RICHIESTA).kind, 'errore');
  assert.equal(readback.templates.length, 0);
});

test('exit del probe segue esiti reali, il workflow vuoto non ritorna successo', () => {
  const empty = fixture('simple-empty'); const edit = fixture('edit'); const question = fixture('question'); const invalid = fixture('invalid');
  assert.equal(askAiExitCode([classifyAskAi(empty.exchange, empty.readback, SENZA_RICHIESTA)]), 1);
  assert.equal(askAiExitCode([classifyAskAi(edit.exchange, edit.readback, SENZA_RICHIESTA)]), 0);
  assert.equal(askAiExitCode([classifyAskAi(question.exchange, question.readback, SENZA_RICHIESTA)]), 0);
  assert.equal(askAiExitCode([classifyAskAi(invalid.exchange, invalid.readback, SENZA_RICHIESTA)]), 1);
  assert.equal(askAiExitCode([{ kind: 'rate-limit' }]), 4);
  assert.equal(askAiExitCode([]), 1);
});

test('Skip live invia answer e termina parziale con requisito setup_required', () => {
  const { exchange, readback } = fixture('skip-partial');
  const state = JSON.parse(exchange.requestBody).state;
  assert.equal(state.authoringControl.mode, 'answer');
  assert.equal(state.authoringControl.runId, state.clarificationResponse.clarificationId);
  assert.equal(state.clarificationResponse.answers[0].selectedOption, '__skipped__');
  const result = classifyAskAi(exchange, readback, SENZA_RICHIESTA);
  assert.equal(result.kind, 'parziale');
  assert.equal(result.reason, 'partially_applied');
  const finalized = result.decoded.outputs.find(tool => tool.output?.contractVersion === 'workflow-authoring-result-v2').output;
  assert.equal(finalized.totals.setupRequired, 1);
  assert.equal(finalized.requirements[0].disposition, 'setup_required');
});

test('capture non resta appeso a una risposta aperta dopo la chiusura del canvas', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { captureAskAi } = await import('../src/askai/capture.mjs');
  const out = mkdtempSync(join(tmpdir(), 'askai-drain-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const page = capturePage();
  const request = { url: () => 'https://backend.leadconnectorhq.com/workflow/L/v3/ai/message', method: () => 'POST', postData: () => '{}', headers: () => ({}), resourceType: () => 'fetch' };
  const capture = captureAskAi(page, out, { drainTimeoutMs: 10 });
  await capture.ready();
  page.emit('request', request);
  page.emit('response', { request: () => request, url: request.url, status: () => 200, headers: () => ({}), text: () => new Promise(() => {}) });
  const records = await capture.flush();
  capture.dispose();
  assert.equal(records[0].response.complete, false);
  assert.match(records[0].response.failure, /limite di drain/);
  assert.equal(classifyAskAi(records[0]).kind, 'incerto');
});

test('drift derivati dichiarati: target, catena, settings e trigger restano non conformi', () => {
  const { exchange, readback } = fixture('edit');
  assert.equal(classifyAskAi(exchange, { ...readback, id: 'estraneo' }, SENZA_RICHIESTA).kind, 'errore');
  assert.equal(classifyAskAi(exchange, { ...readback, templates: readback.templates.map((step, index) => index ? step : { ...step, next: 'estraneo' }) }, SENZA_RICHIESTA).kind, 'parziale');
  assert.equal(classifyAskAi(exchange, { ...readback, settings: { ...readback.settings, allowMultiple: !readback.settings.allowMultiple } }, SENZA_RICHIESTA).kind, 'parziale');
  assert.equal(classifyAskAi(exchange, { ...readback, triggers: [{ type: 'contact_changed', conditions: [] }] }, SENZA_RICHIESTA).kind, 'parziale');
  const empty = fixture('simple-empty');
  const expected = classifyAskAi(empty.exchange).expected;
  const server = { ...empty.readback, name: expected.name, settings: expected.settings, templates: expected.actions.map(step => ({ ...step, next: 'extra-next' })), triggers: expected.triggers };
  assert.equal(classifyAskAi(empty.exchange, server, SENZA_RICHIESTA).kind, 'parziale');
});
test('sintetici dichiarati: tool denied e cattura interrotta non diventano successo', () => {
  assert.equal(classifyAskAi(exchange([{ type: 'tool-output-denied', toolCallId: 'tool' }])).kind, 'rifiuto');
  const edit = fixture('edit');
  assert.equal(classifyAskAi({ ...edit.exchange, response: { ...edit.exchange.response, complete: false, failure: 'abort' } }, edit.readback, SENZA_RICHIESTA).kind, 'incerto');
  const decoded = decodeAskAi(edit.exchange.response.body);
  const body = stream(decoded.frames.map(frame => frame.output?.contractVersion === 'workflow-authoring-result-v2' ? { ...frame, output: { ...frame.output, totals: { setupRequired: 1 }, requirements: [{ disposition: 'setup_required' }] } } : frame));
  assert.equal(classifyAskAi({ ...edit.exchange, response: { ...edit.exchange.response, body } }, edit.readback, SENZA_RICHIESTA).kind, 'parziale');
});

test('errore tool recuperato prima del risultato canonico non cancella una rilettura conforme', () => {
  const edit = fixture('edit');
  const frames = decodeAskAi(edit.exchange.response.body).frames;
  const recovered = { ...edit.exchange, response: { ...edit.exchange.response, body: stream([{ type: 'tool-output-error', toolCallId: 'first-try', errorText: 'Workflow authoring could not complete this step.' }, ...frames]) } };
  assert.equal(classifyAskAi(recovered, edit.readback, SENZA_RICHIESTA).kind, 'finito');
  const late = { ...edit.exchange, response: { ...edit.exchange.response, body: stream([...frames, { type: 'tool-output-error', toolCallId: 'late', errorText: 'failed after finalization' }]) } };
  assert.equal(classifyAskAi(late, edit.readback, SENZA_RICHIESTA).kind, 'errore');
});

test('rilettura if/else confronta collegamenti array per valore e ordine', () => {
  const actions = [{ id: 'branch', type: 'if_else', next: ['yes', 'no'], attributes: { branches: [{ id: 'yes' }, { id: 'no' }] } }, { id: 'yes', type: 'add_notes', parent: 'branch', parentKey: 'yes' }, { id: 'no', type: 'add_notes', parent: 'branch', parentKey: 'no' }];
  const expected = { actions, triggers: [] };
  const readback = { status: 'draft', templates: structuredClone(actions), triggers: [] };
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'conforme');
  readback.templates[0].next.reverse();
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'perdita');
  readback.templates[0].next = ['yes'];
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'perdita');
});

test('rilettura controlla sibling dei rami oltre next e parent', () => {
  const expected = { actions: [{ id: 'yes', type: 'if_else', sibling: ['no'], parent: 'condition', parentKey: 'condition' }], triggers: [] };
  const readback = { status: 'draft', templates: [{ ...expected.actions[0], sibling: ['other'] }], triggers: [] };
  assert.equal(confrontaSostanza(expected, readback, SENZA_RICHIESTA).esito, 'perdita');
});

test('un errore di strumento seguito da una card e\' recuperato: la risposta e\' la domanda, non un errore', () => {
  const { exchange } = fixture('card-dopo-errore-strumento');
  const r = classifyAskAi(exchange);
  assert.equal(r.kind, 'domanda');
  assert.match(r.question.questions[0].question, /filtro sul nome opportunit/);
  assert.equal(r.recoveredToolErrors.length, 1);
  const senzaCard = { ...exchange, response: { ...exchange.response, body: exchange.response.body.split('\n\n').filter(b => !b.includes('workflow:clarification')).join('\n\n') } };
  assert.equal(classifyAskAi(senzaCard).kind, 'errore', 'senza la card l errore resta terminale');
});
