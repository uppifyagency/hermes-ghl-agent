// Le letture di un workflow, sopra un trasporto con la firma di `ghl()`. Stanno qui e non
// in wf.mjs perche' le usa anche muta(): il client non importa wf.mjs.
import { assertWorkflowId } from './guard.mjs';
import { difettoIdentitaWorkflow, difettoLegameTrigger } from './workflow-identity.mjs';
import { isHttpResponseError } from './http-response-error.mjs';

let ripiegoAvvisato = false;

// Una lista senza parentId restituisce ogni livello dell'albero in una chiamata (provato su
// 5 location il 12/11/2026). Vale solo quando ne e' provata la completezza: altrimenti si
// rilegge cartella per cartella, che resta la lettura di riferimento.
export async function leggiAlberoWorkflow(chiama, location, { pageSize = 100, maxPages = 100, maxDirectories = 10000 } = {}) {
  const opzioni = { pageSize, maxPages, maxDirectories };
  const piatto = await leggiAlberoPiatto(chiama, location, opzioni);
  if (piatto.provata) return piatto.righe;
  if (!ripiegoAvvisato) {
    ripiegoAvvisato = true;
    console.warn(`lista workflow piatta non provata (${piatto.motivo}): leggo l'albero cartella per cartella`);
  }
  return leggiAlberoPerCartelle(chiama, location, opzioni);
}

async function leggiAlberoPiatto(chiama, location, { pageSize, maxPages, maxDirectories }) {
  const nonProvata = (motivo) => ({ provata: false, motivo });
  const righe = [], ids = new Set();
  let count = null;
  for (let page = 0; ; page++) {
    if (page === maxPages) throw new Error(`lista workflow oltre ${maxPages} pagine: ownership non completamente leggibile`);
    const list = await chiama('GET', `/workflow/${location}/list?limit=${pageSize}&offset=${righe.length}&sortBy=name&sortOrder=asc`);
    if (!Array.isArray(list?.rows) || !Number.isSafeInteger(list.count) || list.count < 0) return nonProvata(`pagina ${page + 1} senza rows o count intero`);
    if (count !== null && list.count !== count) return nonProvata(`count variabile: ${count} → ${list.count}`);
    if (list.isLocationRateLimited === true) return nonProvata('location in rate limit');
    count = list.count;
    if ([list.total, list.meta?.total, list.pagination?.total].some((total) => total != null && total !== count)) return nonProvata('total diverso da count');
    if (!list.rows.length && righe.length < count) return nonProvata(`lette ${righe.length} righe su ${count}`);
    for (const row of list.rows) {
      if (!row?.id || !['workflow', 'directory'].includes(row.type ?? 'workflow')) throw new Error('albero workflow con riga senza id/type valido');
      const identity = difettoIdentitaWorkflow(row.id, row, location);
      if (identity) throw new Error(identity);
      if (row.type === 'directory' && !row.name) throw new Error('cartella senza nome: inventory incompleto');
      if (ids.has(row.id)) return nonProvata(`ID ripetuto ${row.id}`);
      ids.add(row.id);
      righe.push({ ...row, parentId: row.parentId ?? null });
    }
    if (righe.length > count) return nonProvata(`lette ${righe.length} righe su ${count}`);
    const altre = [list.hasMore, list.has_more, list.meta?.hasMore, list.meta?.has_more, list.pagination?.hasMore, list.pagination?.has_more];
    if (righe.length === count && altre.includes(true)) return nonProvata('hasMore a righe complete');
    // Un count che non conta le cartelle (visto sulla lista per cartelle) chiuderebbe la
    // lettura su una pagina piena con righe ancora da leggere: la pagina dopo deve essere vuota.
    if (righe.length === count && list.rows.length < pageSize) break;
  }
  const cartelle = righe.filter((row) => row.type === 'directory').length;
  if (cartelle + 1 > maxDirectories) throw new Error('albero workflow oltre il limite cartelle');
  // Una lista che tratta il parentId assente come radice ha count coerente e nessun figlio:
  // da qui «cartelle tutte vuote» e «solo la radice» sono indistinguibili, e la seconda
  // farebbe passare per vuota una cartella piena a chi sta per cancellarla.
  if (cartelle && !righe.some((row) => row.parentId)) return nonProvata('cartelle senza nessuna riga annidata');
  // Un parentId che non e' una cartella letta, o un ciclo fra cartelle, lasciano righe
  // irraggiungibili dalla radice.
  const ordinate = ordinaComeAlbero(righe);
  if (ordinate.length !== righe.length) return nonProvata(`${righe.length - ordinate.length} righe irraggiungibili dalla radice`);
  return { provata: true, righe: ordinate };
}

// L'ordine della lettura per cartelle: la radice, poi i figli di ogni cartella nell'ordine in
// cui la cartella compare. Una riga irraggiungibile dalla radice resta fuori.
export function ordinaComeAlbero(righe) {
  const figli = new Map();
  for (const riga of righe) {
    const parent = riga.parentId || null;
    if (!figli.has(parent)) figli.set(parent, []);
    figli.get(parent).push(riga);
  }
  const ordinate = [...(figli.get(null) ?? [])];
  for (let i = 0; i < ordinate.length; i++) {
    if (ordinate[i].type === 'directory') ordinate.push(...(figli.get(ordinate[i].id) ?? []));
  }
  return ordinate;
}

async function leggiAlberoPerCartelle(chiama, location, { pageSize, maxPages, maxDirectories }) {
  const all = [], seen = new Set(), parents = ['root'];
  for (const parent of parents) {
    if (parents.length > maxDirectories) throw new Error('albero workflow oltre il limite cartelle');
    const rows = [];
    let reportedTotal = null, exactTotal = false;
    for (let page = 0; ; page++) {
      if (page === maxPages) throw new Error(`lista workflow oltre ${maxPages} pagine: ownership non completamente leggibile`);
      const list = await chiama('GET', `/workflow/${location}/list?parentId=${encodeURIComponent(parent)}&limit=${pageSize}&offset=${rows.length}&sortBy=name&sortOrder=asc`);
      if (!Array.isArray(list?.rows)) throw new Error(`lista workflow senza rows alla pagina ${page + 1}: inventory incompleto`);
      const totals = [list.total, list.count, list.meta?.total, list.pagination?.total].filter(value => value != null);
      if (totals.some(value => !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)))) throw new Error('lista workflow con total invalido');
      if (new Set(totals.map(Number)).size > 1) throw new Error('lista workflow con total contraddittorio');
      const total = totals[0];
      if (list.total != null || list.meta?.total != null || list.pagination?.total != null) exactTotal = true;
      if (total != null) {
        if (reportedTotal !== null && Number(total) !== reportedTotal) throw new Error(`lista workflow con total variabile: ${reportedTotal} → ${total}`);
        reportedTotal = Number(total);
      }
      const continuations = [list.hasMore, list.has_more, list.meta?.hasMore, list.meta?.has_more, list.pagination?.hasMore, list.pagination?.has_more].filter(value => value !== undefined);
      if (continuations.some(value => typeof value !== 'boolean') || new Set(continuations).size > 1) throw new Error('lista workflow con hasMore contraddittorio');
      const hasMore = continuations[0];

      if (!list.rows.length && hasMore === true) throw new Error('lista workflow vuota con hasMore=true: inventory incompleto');
      for (const row of list.rows) {
        if (!row?.id || !['workflow', 'directory'].includes(row.type ?? 'workflow')) throw new Error('albero workflow con riga senza id/type valido');
        const identity = difettoIdentitaWorkflow(row.id, row, location);
        if (identity) throw new Error(identity);
        if (seen.has(row.id)) throw new Error(`lista workflow sovrapposta: ID duplicato ${row.id}`);
        if (row.parentId != null && row.parentId !== parent && !(parent === 'root' && row.parentId === '')) throw new Error(`parentId inatteso per ${row.id}`);
        if (row.type === 'directory') {
          if (!row.name) throw new Error('cartella senza nome: inventory incompleto');
          parents.push(row.id);
        }
        seen.add(row.id);
        all.push({ ...row, parentId: row.parentId ?? (parent === 'root' ? null : parent) });
      }
      rows.push(...list.rows);
      if (exactTotal && reportedTotal !== null && (rows.length > reportedTotal || (hasMore === true && rows.length >= reportedTotal))) throw new Error('lista workflow con total e completamento contraddittori');
      if (!list.rows.length || hasMore === false) break;
    }
    if (reportedTotal !== null && rows.length < reportedTotal) throw new Error(`lista workflow incompleta: lette ${rows.length} righe su ${reportedTotal}`);
    // The observed API count can exclude directories (workflow-tree regression).
    // It cannot be below the number of observed workflows, even with that contract.
    if (reportedTotal !== null && rows.filter(row => (row.type ?? 'workflow') === 'workflow').length > reportedTotal) throw new Error('lista workflow con total inferiore ai workflow osservati');
  }
  return all;
}

export async function leggiListaWorkflow(chiama, location, options = {}) {
  return verificaRigheWorkflow(await leggiAlberoWorkflow(chiama, location, options), options);
}

/**
 * La parte di `listWorkflows` che non chiama la rete: toglie le cartelle, controlla
 * che ogni riga abbia un id (e un nome, salvo `allowIncomplete`), e ferma la lista se
 * un ID compare due volte o — salvo `allowDuplicateNames` — se un NOME compare due
 * volte. Estratta il 23/09/2026 (revisione avversariale, difetto D) per poterla
 * provare con un array letterale, senza un account vero: `createWorkflow` la
 * attraversa ad ogni run, e un doppione ESTRANEO sulla location (es. tre "Email Open
 * Notification" lasciati dalla lane Ask AI) faceva fallire la scrittura di OGNI
 * workflow nuovo, non solo di quello col nome ripetuto.
 *
 * Il nome duplicato e' ambiguo solo per chi risolve PER NOME: `findWorkflow`, e con
 * lui l'idempotenza della lane deterministica. La lane Ask AI non lo fa mai —
 * riconosce cio' che ha creato dalla differenza fra gli id prima e dopo — e il
 * builder i nomi se li sceglie da se': su 17 generazioni ne ha rispettato uno, e due
 * run dello stesso prompt producono due "Email Open Notification". Rifiutare la
 * lista li' dentro renderebbe la lane irripetibile senza proteggere nulla. Chi passa
 * questo flag dichiara di non usare i nomi come chiave per LE ALTRE righe: il nome
 * CERCATO resta univoco, lo controlla `trovaRigaPerNome` sotto.
 */
export function verificaRigheWorkflow(rows, { allowIncomplete = false, allowDuplicateNames = false } = {}) {
  const workflows = (rows || []).filter((r) => (r.type ?? 'workflow') === 'workflow');
  const seenIds = new Set();
  const seenNames = new Set();
  for (const row of workflows) {
    if (!row?.id || (!row?.name && !allowIncomplete)) {
      throw new Error('lista workflow con riga senza id/name: inventory incompleto');
    }
    if (seenIds.has(row.id)) throw new Error(`lista workflow sovrapposta: ID duplicato ${row.id}`);
    if (!row.name && allowIncomplete) {
      seenIds.add(row.id);
      continue;
    }
    const normalizedName = String(row.name).trim().toLowerCase();
    if (!allowDuplicateNames && seenNames.has(normalizedName)) {
      throw new Error(`lista workflow ambigua: nome duplicato "${row.name}"`);
    }
    seenIds.add(row.id);
    seenNames.add(normalizedName);
  }
  return workflows;
}

/**
 * Il nome CERCATO, dentro righe gia' verificate da `verificaRigheWorkflow`. Resta
 * univoco anche con `allowDuplicateNames: true`: quel flag dice "i nomi ripetuti di
 * ALTRI workflow non mi riguardano", non "posso creare un doppione del workflow che
 * sto per scrivere". Estratta insieme alla funzione sopra, stessa ragione.
 */
export function trovaRigaPerNome(rows, name) {
  const matches = (rows || []).filter((r) => r.name === name);
  if (matches.length > 1) throw new Error(`workflow "${name}" ambiguo: piu' righe hanno lo stesso nome`);
  return matches[0] || null;
}

// Rete, quota o lato server: lo stesso insieme che il client ritenta sui GET.
export const statoTransitorio = (status) => status === 0 || status === 429 || status >= 500;

export async function leggiDocumento(chiama, location, id) {
  const workflowId = assertWorkflowId(id);
  const doc = await chiama('GET', `/workflow/${location}/${workflowId}`);
  const defect = difettoIdentitaWorkflow(workflowId, doc, location);
  if (defect) throw new Error(defect);
  // This exact single-resource, location-scoped request binds omitted optional
  // identity/scope fields. Preserve the actual response; never stamp over conflicts.
  return doc;
}

/**
 * True se il server dice che il workflow non c'e' piu': un 404 di questa stessa GET o `deleted`,
 * la stessa prova di attendiCancellazione. Ogni altro errore (rete, auth, identita') non prova
 * un'assenza e risale a chi chiama.
 */
export async function workflowCancellatoCon(chiama, location, workflowId) {
  try {
    return (await leggiDocumento(chiama, location, workflowId))?.deleted === true;
  } catch (error) {
    if (error?.httpResponse && isHttpResponseError(error, { status: 404, method: 'GET', path: `/workflow/${location}/${workflowId}` })) return true;
    throw error;
  }
}

export async function leggiTrigger(chiama, location, id) {
  const workflowId = assertWorkflowId(id);
  const r = await chiama('GET', `/workflow/${location}/trigger?workflowId=${workflowId}`, { raw: true });
  if (!r.ok) throw Object.assign(new Error(`lettura trigger fallita per ${id}: ${r.status}`), { transitorio: statoTransitorio(r.status) });
  const triggers = r.data?.triggers ?? r.data;
  if (!Array.isArray(triggers)) throw new Error(`lettura trigger inattesa per ${id}: array assente`);
  const defect = difettoLegameTrigger(workflowId, triggers, location);
  if (defect) throw new Error(defect);
  return triggers;
}
