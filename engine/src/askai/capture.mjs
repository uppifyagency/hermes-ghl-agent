import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { redactBrowserBody, redactBrowserUrl } from '../redact.mjs';
import { captureRawAi, isAiResponse } from './raw-stream.mjs';

const secret = /authorization|token|api[-_]?key|password|secret|cookie|ticket|^(state|code)$/i;
const pseudonym = value => `ID-${createHash('sha256').update(String(value)).digest('hex').slice(0, 12)}`;

export function redactAiUrl(value) {
  try {
    const url = new URL(value);
    url.username = ''; url.password = ''; url.hash = '';
    for (const [key, child] of url.searchParams) {
      if (secret.test(key) || /url|email|session/i.test(key)) url.searchParams.set(key, '[REDACTED]');
      else if (/\beyJ[\w-]+\./.test(child)) url.searchParams.set(key, '[JWT]');
    }
    return url.toString();
  } catch { return redactBrowserUrl(value); }
}

export function redactAiBody(body) {
  const scrub = value => {
    if (Array.isArray(value)) return value.map(scrub);
    if (typeof value === 'string' && /^[\[{]/.test(value.trim())) { try { return JSON.stringify(scrub(JSON.parse(value))); } catch {} }
    if (typeof value === 'string') return value.replace(/https?:\/\/[^\s"'<>]+/g, url => redactBrowserUrl(url));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key,
      /^(sessionId|autoSaveSessionId)$/.test(key) ? pseudonym(child) : secret.test(key) && !(key === 'state' && child && typeof child === 'object') ? '[REDACTED]' : scrub(child),
    ]));
  };
  const json = raw => {
    try { return JSON.stringify(JSON.parse(redactBrowserBody(JSON.stringify({ state: scrub(JSON.parse(raw)) }), Infinity, { keep: ['state'] })).state); }
    catch { return redactBrowserBody(raw, Infinity); }
  };
  const raw = String(body ?? '');
  const redacted = raw.includes('\ndata:') || raw.startsWith('data:')
    ? raw.split('\n').map(line => line.startsWith('data:') && line.slice(5).trim() !== '[DONE]' ? `data: ${json(line.slice(5).trim())}` : line).join('\n')
    : json(raw);
  return redacted.replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[JWT]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
}

export function captureAskAi(page, out, { onExchange = () => {}, drainTimeoutMs = 2000 } = {}) {
  mkdirSync(join(out, 'bundles'), { recursive: true, mode: 0o700 });
  const records = [];
  const requests = new Map();
  const pending = new Set();
  const isBundle = url => /client-app-automation-workflows\.leadconnectorhq\.com\/assets\/.*\.js(?:\?|$)/.test(url);
  const useful = request => /\/workflow\//.test(request.url()) || isBundle(request.url())
    || (['xhr', 'fetch'].includes(request.resourceType()) && /client-app-automation-workflows/.test(request.frame().url()));
  const headers = obj => Object.fromEntries(Object.entries(obj).filter(([key]) => /^(content-type|x-vercel-ai-ui-message-stream|x-workflow-id|channel|source|version|accept)$/.test(key)));
  let writeTimer;
  let disposed = false;
  const schedule = () => { if (!disposed && !writeTimer) writeTimer = setTimeout(() => { writeTimer = null; write(); }, 250); };
  const onRequest = request => {
    if (isAiResponse(request.url()) || !useful(request)) return;
    const record = { id: records.length + 1, t: Date.now(), method: request.method(), url: redactAiUrl(request.url()), requestHeaders: headers(request.headers()), requestBody: redactAiBody(request.postData() || ''), resourceType: request.resourceType(), response: null };
    records.push(record); requests.set(request, record);
    onExchange(record);
    schedule();
  };
  const raw = captureRawAi(page, {
    pending,
    request(request, type) {
      const record = { id: records.length + 1, t: Date.now(), method: request.method, url: redactAiUrl(request.url), requestHeaders: headers(Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]))), requestBody: redactAiBody(request.postData || ''), resourceType: type?.toLowerCase() ?? 'fetch', response: null };
      records.push(record); onExchange(record); schedule(); return record;
    },
    requestBody(record, body) { if (!disposed) { record.requestBody = redactAiBody(body); onExchange(record); schedule(); } },
    response(record, response) {
      record.response = { status: response.status, headers: headers(Object.fromEntries(Object.entries(response.headers).map(([key, value]) => [key.toLowerCase(), value]))), body: '', complete: false, failure: null };
      onExchange(record); schedule();
    },
    complete(record, bytes) {
      if (disposed) return;
      record.response.body = redactAiBody(bytes.toString('utf8'));
      record.response.byteLength = bytes.length;
      record.response.sha256 = createHash('sha256').update(bytes).digest('hex');
      record.response.complete = true;
      record.response.failure = null;
      record.response.t = Date.now(); onExchange(record); schedule();
    },
    failure(record, error) {
      if (disposed) return;
      if (!record.response) record.failure = redactAiBody(error);
      else { record.response.failure ??= redactAiBody(error); record.response.t = Date.now(); }
      onExchange(record); schedule();
    },
  });
  const onResponse = response => {
    const record = requests.get(response.request());
    if (!record) return;
    record.response = { status: response.status(), headers: headers(response.headers()), body: '', complete: false, failure: null };
    onExchange(record);
    const task = (async () => {
      try {
        const body = await response.text();
        if (disposed) return;
        if (isBundle(response.url())) {
          const name = new URL(response.url()).pathname.split('/').pop();
          writeFileSync(join(out, 'bundles', name), body, { mode: 0o600 });
          record.response.bundle = `bundles/${name}`;
          record.response.sha256 = createHash('sha256').update(body).digest('hex');
        } else record.response.body = redactAiBody(body);
        record.response.complete = true;
      } catch (error) { record.response.failure = redactAiBody(error.message); }
      record.response.t = Date.now();
      onExchange(record);
      schedule();
    })();
    pending.add(task); task.finally(() => pending.delete(task));
  };
  const onFailed = request => {
    const record = requests.get(request);
    if (record) { record.failure = redactAiBody(request.failure()?.errorText); onExchange(record); schedule(); }
  };
  function write() { writeFileSync(join(out, 'traffic.json.next'), JSON.stringify(records, null, 2), { mode: 0o600 }); renameSync(join(out, 'traffic.json.next'), join(out, 'traffic.json')); }
  page.on('request', onRequest); page.on('response', onResponse); page.on('requestfailed', onFailed);
  return {
    records,
    ready: raw.ready,
    async flush() {
      let timer;
      await Promise.race([Promise.allSettled([...pending]), new Promise(resolve => { timer = setTimeout(resolve, drainTimeoutMs); })]);
      clearTimeout(timer);
      for (const record of records) if (record.response && !record.response.complete) record.response.failure ??= 'cattura non completata entro il limite di drain';
      clearTimeout(writeTimer); writeTimer = null; write(); return records;
    },
    async dispose() { disposed = true; clearTimeout(writeTimer); page.off('request', onRequest); page.off('response', onResponse); page.off('requestfailed', onFailed); await raw.dispose(); },
  };
}
