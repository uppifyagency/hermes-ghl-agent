import { isGenerativePost } from './budget.mjs';

export function trafficFromExchanges(records) {
  return records.flatMap(record => {
    const common = { m: record.method, u: record.url, exchangeId: record.id, requestBody: record.requestBody, requestHeaders: record.requestHeaders, formatVersion: 3, failure: record.failure ?? null };
    return [{ ...common, f: 'req', b: record.requestBody, t: record.t }, ...(record.response ? [{ ...common, f: 'res', s: record.response.status, b: record.response.body, complete: record.response.complete, failure: record.response.failure, t: record.response.t ?? record.t }] : [])];
  });
}

export function generationRequests(traffic) {
  return traffic.filter(record => record.f === 'req' && record.m === 'POST'
    && /\/ai\/(?:message|build-workflow)(?:[?#]|$)/.test(record.u)
    && isGenerativePost(record.u, record.b));
}

export function exchangeFromResponse(record) {
  return { id: record.exchangeId, url: record.u, requestBody: record.requestBody, requestHeaders: record.requestHeaders,
    response: { body: record.b, status: record.s, complete: record.complete !== false, failure: record.failure } };
}

/**
 * Errori del salvataggio UI del workflow nel turno corrente, senza payload o header. `blocca` dice cosa:
 * un auto-save rifiutato non ha scritto niente ('salvataggio'); un validate-workflows rifiutato riguarda
 * un draft che si salva lo stesso e che cosi' non si pubblica ('pubblicazione').
 */
export function erroriSalvataggioDaExchanges(records, { locationId, workflowId, dopo }) {
  if (!locationId || !workflowId || !Number.isFinite(dopo)) return [];
  const base = `/workflow/${locationId}/${workflowId}/`;
  const ultimi = new Map();
  for (const record of records) {
    if (!Number.isFinite(record.id) || record.id <= dopo || record.response?.complete !== true) continue;
    let path;
    try { path = new URL(record.url).pathname; } catch { continue; }
    if (path !== `${base}auto-save` && path !== `${base}validate-workflows`) continue;
    if (!ultimi.has(path) || record.id > ultimi.get(path).id) ultimi.set(path, record);
  }
  const errori = new Map();
  const testo = (value, max) => typeof value === 'string' ? value.slice(0, max) : null;
  for (const [endpoint, blocca] of [['auto-save', 'salvataggio'], ['validate-workflows', 'pubblicazione']]) {
    const response = ultimi.get(`${base}${endpoint}`)?.response;
    if (!response) continue;
    if (response.status >= 200 && response.status < 300) continue;
    let body;
    try { body = JSON.parse(response.body); } catch { continue; }
    if (!Array.isArray(body?.errorMetadata?.errors)) continue;
    for (const e of body.errorMetadata.errors) {
      if (!e || typeof e.message !== 'string' || !e.message.trim()) continue;
      const errore = { stepId: testo(e.stepId, 200), stepName: testo(e.stepName, 300), stepType: testo(e.stepType, 100), message: testo(e.message, 1500) };
      const chiave = JSON.stringify(errore);
      if (!errori.has(chiave)) errori.set(chiave, { ...errore, blocca });
      if (errori.size >= 20) return [...errori.values()];
    }
  }
  return [...errori.values()];
}
