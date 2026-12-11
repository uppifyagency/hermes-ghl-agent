// Unreadable state is not evidence of absence or non-use.
export const contactField = (field) => field?.model === 'contact';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identity = value => typeof value === 'string' && value.length > 0 && value === value.trim();
const aliases = new Set(['forms', 'builders', 'lostReasons', 'form', 'calendar', 'opportunity']);
const named = new Set(['pipelines', 'stages', 'tags', 'customFields', 'customValues', 'lostReasons', 'calendars', 'forms', 'builders', 'rows']);
function memberId(item, key) {
  if (!record(item)) throw new Error(`cleanup: membro ${key} malformato`);
  const id = aliases.has(key) ? item.id ?? item._id : item.id;
  if (!identity(id) || (item._id !== undefined && (!identity(item._id) || (item.id !== undefined && item.id !== item._id)))) {
    throw new Error(`cleanup: identita ${key} malformata`);
  }
  return id;
}
export function requiredRows(data, key) {
  if (!record(data) || !Array.isArray(data[key])) throw new Error(`cleanup: risposta senza array ${key}`);
  const seen = new Set();
  for (const item of data[key]) {
    const id = memberId(item, key);
    if (seen.has(id)) throw new Error(`cleanup: ID duplicato in ${key}`);
    seen.add(id);
    if (named.has(key) && (typeof item.name !== 'string' || !item.name.trim())) throw new Error(`cleanup: membro ${key} senza nome`);
    if (key === 'pipelines' && item.stages !== undefined) requiredRows(item, 'stages');
  }
  return data[key];
}
// Only supported totals are evidence; null, coercible strings and NaN are unknown.
export function usageTotal(data) {
  if (!record(data)) throw new Error('cleanup: uso malformato');
  for (const key of ['meta', 'pagination']) if (data[key] !== undefined && !record(data[key])) throw new Error(`cleanup: ${key} uso malformato`);
  const totals = [];
  for (const container of [data, data.meta, data.pagination]) {
    if (container && Object.hasOwn(container, 'total')) totals.push(container.total);
  }
  if (totals.some(n => !Number.isSafeInteger(n) || n < 0) || totals.some(n => n !== totals[0])) throw new Error('cleanup: totale uso invalido');
  return totals[0];
}
// A valid page, a conservative usage count and a complete inventory are different evidence.
export function paginationEvidence(data, key) {
  const total = usageTotal(data);
  const flags = [];
  for (const container of [data, data.meta, data.pagination]) {
    for (const more of ['hasMore', 'has_more']) {
      if (container && Object.hasOwn(container, more)) flags.push(container[more]);
    }
  }
  if (flags.some(value => typeof value !== 'boolean') || flags.some(value => value !== flags[0])) {
    throw new Error(`cleanup: paginazione ${key} malformata o contraddittoria`);
  }
  return { total, more: flags[0] };
}
export function completeRows(data, key) {
  const rows = requiredRows(data, key);
  const { total, more } = paginationEvidence(data, key);
  if (more === true || (total !== undefined && total !== rows.length)) throw new Error(`cleanup: inventario ${key} incompleto`);
  return rows;
}
// Existing offset/cursor scans retain totals across pages; completion cannot discard contrary flags.
export function scanProgress(data, key, { size, scanned, reportedTotal } = {}) {
  const rows = requiredRows(data, key);
  const evidence = paginationEvidence(data, key);
  if (reportedTotal !== undefined && evidence.total !== undefined && reportedTotal !== evidence.total) throw new Error(`cleanup: totale ${key} variabile`);
  const total = evidence.total ?? reportedTotal;
  if (total !== undefined && scanned > total) throw new Error(`cleanup: totale ${key} contraddittorio`);
  if (evidence.more === true && (!rows.length || scanned === total)) throw new Error(`cleanup: paginazione ${key} contraddittoria`);
  const complete = evidence.more === false || (evidence.more !== true && (total !== undefined ? scanned === total : rows.length < size));
  if ((complete && total !== undefined && scanned !== total) || (!complete && !rows.length)) throw new Error(`cleanup: inventario ${key} incompleto`);
  return { complete, total };
}
export function contactCursor(data, contacts) {
  const last = contacts.at(-1);
  const id = data.meta?.startAfterId !== undefined ? data.meta.startAfterId : last?.id;
  const t = data.meta?.startAfter !== undefined ? data.meta.startAfter : last?.dateAdded;
  const timestamp = Number.isSafeInteger(t) && t >= 0;
  const numericTime = typeof t === 'string' && /^\d+$/.test(t) && Number.isSafeInteger(Number(t));
  const isoTime = typeof t === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(t) && Number.isFinite(Date.parse(t));
  if (!identity(id) || !(timestamp || numericTime || isoTime)) throw new Error('cleanup: cursore contatti mancante o malformato');
  return { id, t };
}
export function usageCount(data, key) {
  const rows = requiredRows(data, key);
  const { total, more } = paginationEvidence(data, key);
  if (total !== undefined && total < rows.length) throw new Error(`cleanup: totale ${key} contraddittorio`);
  const count = total ?? rows.length;
  if (more === true && count === 0) throw new Error(`cleanup: paginazione ${key} incompleta`);
  return count;
}
export function resourcePresent(response, key, expectedId) {
  if (!identity(expectedId)) throw new Error(`cleanup: identita attesa ${key} mancante`);
  if (response?.status === 404) return false;
  if (!response?.ok) throw new Error(`cleanup: rilettura ${key} fallita (${response?.status})`);
  const item = response.data?.[key];
  if (memberId(item, key) !== expectedId) throw new Error(`cleanup: rilettura ${key} di altro ID`);
  if (item.deleted !== undefined && typeof item.deleted !== 'boolean') throw new Error(`cleanup: tombstone ${key} malformata`);
  return item.deleted !== true;
}
export async function removeOwnedStage({ setup: receipt, client, locationId, pipelineName, stageName, apply, lock, read, occupancy, put }) {
  const release = lock();
  try {
    const setup = typeof receipt === 'function' ? receipt() : receipt;
    if (setup.client !== client || setup.locationId !== locationId) throw new Error('setup di altro cliente/location');
    const entries = (setup.stages || []).filter(e => e.pipeline === pipelineName && e.aggiunte?.includes(stageName));
    if (entries.length !== 1 || !entries[0].id || !entries[0].stageIds?.[stageName]) throw new Error('ownership ID fase non provata: artifact storico per nome non sufficiente');
    const entry = entries[0];
    const pipeline = requiredRows({ pipelines: await read() }, 'pipelines').find(p => p.id === entry.id && p.name === pipelineName);
    const stageId = entry.stageIds[stageName];
    if (!pipeline || requiredRows(pipeline, 'stages').filter(s => s.id === stageId && s.name === stageName).length !== 1) throw new Error('pipeline/fase diversa dalla ricevuta');
    const keep = pipeline.stages.filter(s => s.id !== stageId);
    if (!keep.length || keep.some(s => !s.id)) throw new Error('fasi conservate non valide');
    const usage = await occupancy(entry.id, stageId);
    if (usageCount(usage, 'opportunities') !== 0) throw new Error('fase occupata');
    if (!apply) return;
    const current = requiredRows({ pipelines: await read() }, 'pipelines').find(p => p.id === entry.id);
    if (JSON.stringify(current) !== JSON.stringify(pipeline)) throw new Error('pipeline cambiata durante il controllo');
    await put(entry.id, {name:pipeline.name,stages:keep.map((s,position)=>({id:s.id,name:s.name,position})),showInFunnel:pipeline.showInFunnel??true,showInPieChart:pipeline.showInPieChart??false});
    const back = requiredRows({ pipelines: await read() }, 'pipelines').find(p => p.id === entry.id);
    if (!back || requiredRows(back, 'stages').some(s=>s.id===stageId) || keep.some(s=>!back.stages.some(b=>b.id===s.id && b.name===s.name))) throw new Error('rimozione fase non verificata');
  } finally { release(); }
}
