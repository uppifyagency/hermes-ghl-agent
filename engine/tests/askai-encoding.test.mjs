import { SENZA_RICHIESTA } from '../src/askai/sostanza.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright';
import { captureAskAi } from '../src/askai/capture.mjs';
import { classifyAskAi } from '../src/askai/protocol.mjs';
import { trafficFromExchanges } from '../src/askai/traffic.mjs';

const body = readFileSync(new URL('./fixtures/askai-v3/italian-utf8.sse', import.meta.url));
const literal = 'Caffè, città, però, più, sì e l’attività';
const readback = { id: 'a8187eef-8ffe-4ffe-b69e-e5b77af82bdb', locationId: 'TESTLOC0000000000001', name: '[SINTETICO] Attività già pronta', status: 'draft',
  templates: [
    { id: '8f9845c8-e6dc-4b27-8e96-61d8663de3fb', order: 0, attributes: { html: '<p>Caffè, città, però, più, sì e l’attività</p>' }, name: 'Baseline', type: 'add_notes', next: 'afea2595-b1ae-42dd-b475-26b49e8f3c46' },
    { id: 'afea2595-b1ae-42dd-b475-26b49e8f3c46', order: 1, attributes: { type: 'add_notes', html: '<p>È già così, l’attività può continuare</p>' }, name: 'Nota interna', type: 'add_notes', parentKey: '8f9845c8-e6dc-4b27-8e96-61d8663de3fb' },
  ], triggers: [], settings: { allowMultiple: false, allowMultipleOpportunity: false, stopOnResponse: false, autoMarkAsRead: false, timezone: 'account' } };

// These two need a real Chrome: the system one, or Playwright's (`npx playwright install chromium`).
const CHROME = existsSync('/opt/google/chrome/chrome') ? '/opt/google/chrome/chrome' : chromium.executablePath();
const NO_CHROME = !existsSync(CHROME) && `no Chrome at ${CHROME}: run npx playwright install chromium`;

for (const oopif of [false, true]) test(`Chrome locale conserva UTF-8 SSE con chunk spezzati${oopif ? ' da OOPIF dopo due navigazioni' : ''}`, { skip: NO_CHROME }, async t => {
  const server = createServer(async (req, res) => {
    if (!req.url.includes('/workflow/')) { res.end('<html>Local encoding fixture</html>'); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const split = body.indexOf(Buffer.from('è')) + 1;
    res.write(body.subarray(0, split));
    await new Promise(resolve => setTimeout(resolve, 30));
    res.write(body.subarray(split, split + 17));
    await new Promise(resolve => setTimeout(resolve, 30));
    res.end(body.subarray(split + 17));
  });
  server.listen(0); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true, ...(existsSync('/opt/google/chrome/chrome') ? { executablePath: '/opt/google/chrome/chrome' } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const out = mkdtempSync(join(tmpdir(), 'askai-encoding-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const capture = captureAskAi(page, out);
  t.after(() => capture.dispose());
  await capture.ready();
  let target = page;
  if (oopif) {
    await page.evaluate(url => { const iframe = document.createElement('iframe'); iframe.src = url; document.body.append(iframe); }, `http://localhost:${server.address().port}`);
    target = await new Promise(resolve => { const existing = page.frames().find(frame => frame.url().includes('localhost')); if (existing) resolve(existing); else page.on('framenavigated', frame => { if (frame.url().includes('localhost')) resolve(frame); }); });
    await capture.ready(target);
    await target.goto(`http://localhost:${server.address().port}/again`);
    await target.goto(`http://localhost:${server.address().port}/third`);
    await capture.ready(target);
  }
  const responsePromise = page.waitForResponse(response => response.url().includes('/v3/ai/message'));
  const browserText = await target.evaluate(async () => (await fetch('/workflow/location/v3/ai/message', { method: 'POST', body: '{"trigger":"submit-message"}' })).text());
  assert.equal(browserText, body.toString('utf8'));
  const response = await responsePromise;
  assert.ok((await response.body()).includes(Buffer.from('Ã¨')), 'Playwright reproduces Chromium SSE body mojibake');
  assert.ok((await response.text()).includes('Ã¨'));
  const records = await capture.flush();
  assert.equal(records.length, 1);
  assert.equal(records[0].response.complete, true);
  assert.equal(records[0].response.byteLength, body.length);
  assert.equal(records[0].response.sha256, createHash('sha256').update(body).digest('hex'));
  t.diagnostic('SSE senza charset, è sul wire=c3a8; browser fetch=è; Playwright response.body/text=Ã¨; CDP hash e byteLength coincidono col fixture UTF-8.');
  assert.ok(records[0].response.body.includes(literal), `captured Italian text: ${records[0].response.body.match(/<p>.*?<\/p>/)?.[0]}`);
  const generated = classifyAskAi(records[0]);
  assert.equal(generated.expected.actions[0].attributes.html, `<p>${literal}</p>`);
  assert.equal(generated.expected.name, '[SINTETICO] Attività già pronta');
  assert.equal(classifyAskAi(records[0], readback, SENZA_RICHIESTA).kind, 'finito');
  const traffic = trafficFromExchanges(records);
  const captured = traffic.find(row => row.f === 'res');
  assert.ok(captured.b.includes(literal));
  const wrong = structuredClone(readback);
  wrong.templates[0].attributes.html = `<p>${literal.replace('è', 'é')}</p>`;
  assert.equal(classifyAskAi(records[0], wrong, SENZA_RICHIESTA).kind, 'parziale');
});

for (const mime of ['text/event-stream', 'application/json']) test(`Chrome OOPIF cattura risposta immediata ${mime} con una sola guardia e POST`, { skip: NO_CHROME }, async t => {
  let posts = 0;
  let guards = 0;
  const bytes = mime === 'text/event-stream' ? body : Buffer.from('{"text":"Caffè, città, però, più, sì e l’attività"}');
  const server = createServer((req, res) => {
    if (!req.url.includes('/workflow/')) { res.end('<html>Local fast fixture</html>'); return; }
    posts++;
    res.writeHead(200, { 'content-type': mime });
    res.end(bytes);
  });
  server.listen(0); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const browser = await chromium.launch({ headless: true, ...(existsSync('/opt/google/chrome/chrome') ? { executablePath: '/opt/google/chrome/chrome' } : {}) });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.route('**/workflow/**', route => { guards++; return route.continue(); });
  await page.evaluate(url => { const iframe = document.createElement('iframe'); iframe.src = url; document.body.append(iframe); }, `http://localhost:${server.address().port}`);
  const target = await new Promise(resolve => { const frame = page.frames().find(frame => frame.url().includes('localhost')); if (frame) resolve(frame); else page.on('framenavigated', frame => { if (frame.url().includes('localhost')) resolve(frame); }); });
  const out = mkdtempSync(join(tmpdir(), 'askai-fast-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const capture = captureAskAi(page, out);
  t.after(() => capture.dispose());
  await capture.ready(target);
  const browserText = await target.evaluate(async () => (await fetch('/workflow/location/v3/ai/message', { method: 'POST', body: '{}' })).text());
  assert.equal(browserText, bytes.toString('utf8'));
  const [record] = await capture.flush();
  assert.equal(guards, 1);
  assert.equal(posts, 1);
  assert.equal(record.response.failure, null);
  assert.equal(record.response.complete, true);
  assert.equal(record.response.byteLength, bytes.length);
  assert.equal(record.response.sha256, createHash('sha256').update(bytes).digest('hex'));
  assert.ok(record.response.body.includes(literal));
});

const aiUrl = 'https://local/workflow/location/v3/ai/message';

function controlledCapture(t, send, options) {
  const session = new EventEmitter();
  const calls = [];
  session.send = async (method, params) => {
    calls.push({ method, params });
    const result = await send(method, params);
    if (method === 'Fetch.continueResponse') session.emit('Network.loadingFinished', { requestId: params.requestId.replace('fetch-', '') });
    return result;
  };
  session.detach = async () => session.emit('close');
  const page = new EventEmitter();
  page.context = () => ({ newCDPSession: async () => session });
  page.frames = () => [];
  const out = mkdtempSync(join(tmpdir(), 'askai-cdp-'));
  const capture = captureAskAi(page, out, options);
  t.after(async () => { await capture.dispose(); rmSync(out, { recursive: true, force: true }); });
  const start = (id = 'same-id', request = {}) => {
    session.emit('Network.requestWillBeSent', { requestId: id, type: 'Fetch', request: { url: aiUrl, method: 'POST', postData: '{}', headers: {}, ...request } });
  };
  const response = (mimeType = 'text/event-stream', id = 'same-id') => {
    session.emit('Fetch.requestPaused', { requestId: `fetch-${id}`, networkId: id, request: { url: aiUrl } });
    session.emit('Network.responseReceived', { requestId: id, response: { status: 200, headers: {}, mimeType } });
  };
  return { capture, session, page, start, response, calls };
}

test('CDP unisce bufferedData e dataReceived prima di decodificare, aspetta anche il comando', async t => {
  let resolveStream;
  const state = controlledCapture(t, async method => method === 'Network.streamResourceContent' ? new Promise(resolve => { resolveStream = resolve; }) : {});
  await state.capture.ready();
  state.start(); state.response();
  const bytes = Buffer.from('data: {"text":"È già così"}\n\ndata: [DONE]\n\n');
  const split = bytes.indexOf(Buffer.from('È')) + 1;
  state.session.emit('Network.dataReceived', { requestId: 'same-id', data: bytes.subarray(split).toString('base64') });
  state.session.emit('Network.loadingFinished', { requestId: 'same-id' });
  assert.equal(state.capture.records[0].response.complete, false);
  const flushing = state.capture.flush();
  resolveStream({ bufferedData: bytes.subarray(0, split).toString('base64') });
  const [record] = await flushing;
  assert.equal(record.response.body, bytes.toString('utf8'));
  assert.equal(record.response.complete, true);
});

test('CDP accetta Fetch.requestPaused prima di Network.requestWillBeSent', async t => {
  const bytes = Buffer.from('data: {"text":"\u00c8 gi\u00e0 cos\u00ec"}\n\ndata: [DONE]\n\n');
  const state = controlledCapture(t, async method => method === 'Network.streamResourceContent' ? { bufferedData: bytes.toString('base64') } : {});
  await state.capture.ready();
  state.session.emit('Fetch.requestPaused', { requestId: 'fetch-same-id', networkId: 'same-id', request: { url: aiUrl } });
  await new Promise(resolve => setTimeout(resolve, 10));
  state.start();
  state.session.emit('Network.responseReceived', { requestId: 'same-id', response: { status: 200, headers: {}, mimeType: 'text/event-stream' } });
  state.session.emit('Network.loadingFinished', { requestId: 'same-id' });
  const [record] = await state.capture.flush();
  assert.equal(record.response.failure, null);
  assert.equal(record.response.complete, true);
  assert.equal(record.response.body, bytes.toString('utf8'));
});

test('CDP accetta Network.requestWillBeSent mentre i byte della pausa sono in volo', async t => {
  const bytes = Buffer.from('data: {"text":"\u00c8 gi\u00e0 cos\u00ec"}\n\ndata: [DONE]\n\n');
  let consegnaByte;
  const state = controlledCapture(t, async method => method === 'Network.streamResourceContent'
    ? new Promise(resolve => { consegnaByte = () => resolve({ bufferedData: bytes.toString('base64') }); })
    : {});
  await state.capture.ready();
  state.session.emit('Fetch.requestPaused', { requestId: 'fetch-same-id', networkId: 'same-id', request: { url: aiUrl } });
  await new Promise(resolve => setTimeout(resolve, 10));
  state.start();
  consegnaByte();
  await new Promise(resolve => setTimeout(resolve, 10));
  state.session.emit('Network.responseReceived', { requestId: 'same-id', response: { status: 200, headers: {}, mimeType: 'text/event-stream' } });
  state.session.emit('Network.loadingFinished', { requestId: 'same-id' });
  const [record] = await state.capture.flush();
  assert.equal(record.response.failure, null);
  assert.equal(record.response.complete, true);
  assert.equal(record.response.body, bytes.toString('utf8'));
});

test('CDP JSON conserva UTF-8 con stream raw', async t => {
  const text = '{"error":"L’attività è già così"}';
  const state = controlledCapture(t, async method => method === 'Network.streamResourceContent' ? { bufferedData: Buffer.from(text).toString('base64') } : {});
  await state.capture.ready(); state.start(); state.response('application/json');
  state.session.emit('Network.loadingFinished', { requestId: 'same-id' });
  const [record] = await state.capture.flush();
  assert.equal(record.response.body, text);
  assert.equal(record.response.complete, true);
});

test('CDP recupera postData omesso senza perdere authoringControl inspect', async t => {
  const text = '{"state":{"authoringControl":{"mode":"inspect"},"prompt":"Attività già pronta"}}';
  const state = controlledCapture(t, async method => method === 'Network.getRequestPostData' ? { postData: text } : method === 'Network.streamResourceContent' ? { bufferedData: Buffer.from('{}').toString('base64') } : {});
  await state.capture.ready(); state.start('same-id', { hasPostData: true, postData: undefined }); state.response('application/json');
  state.session.emit('Network.loadingFinished', { requestId: 'same-id' });
  const [record] = await state.capture.flush();
  assert.equal(record.requestBody, text);
  assert.equal(record.response.complete, true);
});

test('CDP stream rifiutato e sessione interrotta restano incompleti senza response.text fallback', async t => {
  for (const interrupted of [false, true]) {
    const state = controlledCapture(t, async method => {
      if (method === 'Network.streamResourceContent') {
        if (interrupted) return new Promise(() => {});
        throw new Error('stream unavailable');
      }
      return {};
    });
    await state.capture.ready(); state.start(); state.response();
    if (interrupted) state.session.emit('close');
    else state.session.emit('Network.loadingFinished', { requestId: 'same-id' });
    const [record] = await state.capture.flush();
    assert.equal(record.response.complete, false);
    assert.equal(record.response.body, '');
    assert.match(record.response.failure, interrupted ? /interrotta/ : /stream unavailable/);
    assert.equal(classifyAskAi(record).kind, 'incerto');
    if (!interrupted) assert.deepEqual(state.calls.filter(call => call.method === 'Fetch.continueResponse'), [{ method: 'Fetch.continueResponse', params: { requestId: 'fetch-same-id' } }]);
  }
});


test('CDP dispose libera una risposta in pausa prima di staccare la sessione', async t => {
  const state = controlledCapture(t, async method => method === 'Network.streamResourceContent' ? new Promise(() => {}) : {});
  await state.capture.ready(); state.start(); state.response();
  let detached = false;
  state.session.detach = async () => {
    assert.equal(state.calls.at(-1).method, 'Fetch.disable');
    detached = true;
    state.session.emit('close');
  };
  await state.capture.dispose();
  assert.equal(detached, true);
  assert.equal(state.capture.records[0].response.complete, false);
});

test('CDP non bufferizza una pausa che non e una risposta AI, e la lascia proseguire', async t => {
  const state = controlledCapture(t, async () => ({ bufferedData: '' }));
  await state.capture.ready();
  state.session.emit('Fetch.requestPaused', { requestId: 'fetch-pdf', networkId: 'pdf', request: { url: 'https://local/workflow/location/v3/ai/reports/uno/due' } });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(state.calls.filter(call => call.method === 'Network.streamResourceContent'), []);
  assert.deepEqual(state.calls.filter(call => call.method === 'Fetch.continueResponse'), [{ method: 'Fetch.continueResponse', params: { requestId: 'fetch-pdf' } }]);
  assert.deepEqual(state.capture.records, []);
});

test('CDP riporta la causa se lo stream fallisce prima di Network.requestWillBeSent', async t => {
  const state = controlledCapture(t, async method => {
    if (method === 'Network.streamResourceContent') throw new Error('stream unavailable');
    return {};
  });
  await state.capture.ready();
  state.session.emit('Fetch.requestPaused', { requestId: 'fetch-same-id', networkId: 'same-id', request: { url: aiUrl } });
  await new Promise(resolve => setTimeout(resolve, 10));
  state.start();
  state.session.emit('Network.responseReceived', { requestId: 'same-id', response: { status: 200, headers: {}, mimeType: 'text/event-stream' } });
  state.session.emit('Network.loadingFinished', { requestId: 'same-id' });
  const [record] = await state.capture.flush();
  assert.equal(record.failure, 'stream unavailable');
  assert.equal(trafficFromExchanges([record])[0].failure, 'stream unavailable');
  assert.equal(classifyAskAi(record).kind, 'incerto');
});
