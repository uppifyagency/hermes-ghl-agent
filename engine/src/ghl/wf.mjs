import { ensureWorkflowFolder, assertWorkflowFolder } from './workflow-folders.mjs';
// Costruttore workflow GHL.
//
// Provenienza degli schemi (niente e' indovinato). Le sole fonti sono le nostre ricevute:
//  - Forma dei TRIGGER: catturata dal traffico reale della UI su una location di test e
//    riletta dal server (knowledge/trigger/confermati.md).
//  - Type string e attributi delle AZIONI: scritti, salvati e riletti campo per campo
//    (knowledge/azioni/confermate.md, knowledge/azioni/provate-live.json).
//  Cataloghi di terzi non sono una fonte.
//
// Cio' che resta da confermare sul campo e' segnalato in UNVERIFIED: la run lo dichiara
// prima di scrivere, cosi' nessuno scopre dopo che un trigger non e' mai scattato.
import { createHash } from 'node:crypto';
import { ghl, muta, ROOT, LOCATION as L, USER } from './client.mjs';
import { isHttpResponseError } from './http-response-error.mjs';
import {
  assertPublishAllowed, assertWorkflowId, bozzaIgnotaAmmessa, statusFromTriggerEvidence,
} from './guard.mjs';
import { idCreatoDa, nuovoTentativo, PROVA_BUILDER, PROVA_RESET } from './scrittura.mjs';
import { leggiDocumento, leggiListaWorkflow, leggiTrigger, workflowCancellatoCon, statoTransitorio, trovaRigaPerNome, verificaRigheWorkflow } from './letture-workflow.mjs';

import { uid, chain, assegnaStepIndex } from './wf-schema.mjs';
import { IMPOSTAZIONI_WORKFLOW, impostazioniDi, impostazioniDifformi } from './impostazioni-workflow.mjs';
import { riferimentiAperti } from '../compile/campi.mjs';
export { uid, UNVERIFIED_TRIGGERS, trig, T, campiOpportunita, A, condizione, condizioneTag, OPERATORI_TAG, chain, TIPI_CON_STEP_INDEX, assegnaStepIndex } from './wf-schema.mjs';

// ---------------- CRUD ----------------
export const verifyWorkflowFolder = (name,id,docParentId) => assertWorkflowFolder(name,id,docParentId,{read:ghl,location:L});
export const workflowFolder = name => ensureWorkflowFolder(name,{read:ghl,mutate:muta,location:L});
export const listWorkflows = (opzioni) => leggiListaWorkflow(ghl, L, opzioni);
export { verificaRigheWorkflow, trovaRigaPerNome };

/*
 * `allowDuplicateNames`: chi lo passa dichiara che i nomi ripetuti di ALTRI workflow
 * non lo riguardano (la lane Ask AI ne lascia sull'account di test). Il nome cercato
 * resta univoco: due righe con quel nome sono comunque un errore.
 */
export async function findWorkflow(name, { allowDuplicateNames = false, allowIncomplete = false } = {}) {
  const rows = await listWorkflows({ allowDuplicateNames, allowIncomplete });
  return trovaRigaPerNome(rows, name);
}

export const workflowCancellato = (workflowId) => workflowCancellatoCon(ghl, L, workflowId);

async function attendiCancellazione(workflowId, deleted, { attempts = 8, waitMs = 1000 } = {}) {
  if (!deleted.ok) throw new Error(`DELETE workflow ${workflowId} fallito: ${deleted.status}`);
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const current = await getWorkflow(workflowId);
      if (current?.deleted === true) return deleted;
    } catch (error) {
      // Only this exact resource GET can establish absence; body text and upstream
      // auth/network/identity errors carry no such HTTP-response provenance.
      if (error?.httpResponse && isHttpResponseError(error, { status: 404, method: 'GET', path: `/workflow/${L}/${workflowId}` })) return deleted;
      throw new Error(`read-back delete workflow ${workflowId} inconclusivo: ${error.message || error}`);
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  throw new Error(`workflow ${workflowId} ancora presente dopo DELETE: cleanup inconclusivo`);
}

/** Cancella il workflow che questo tentativo ha creato, con la prova che e' ancora una bozza nostra. */
export async function cancellaCreato(tentativo) {
  const workflowId = idCreatoDa(tentativo);
  if (!workflowId) return false;
  const { risposta } = await muta({
    metodo: 'DELETE', path: `/workflow/${L}/${workflowId}`, workflowId, tentativo, leggi: { doc: true, trigger: true }, raw: true,
  });
  await attendiCancellazione(workflowId, risposta);
  return true;
}

// Il chiamante dichiara se l'id nasce come riserva del ledger (true) o come creazione
// semplice (false): solo la seconda resta cancellabile dopo una scrittura fallita.
function identityChoice(preserveIdentity) {
  if (typeof preserveIdentity !== 'boolean') throw new Error('preserveIdentity obbligatorio: true per una riserva del ledger, false altrimenti');
  return preserveIdentity;
}

/** Idempotente sul nome: rilanciare la run non duplica nulla. */
export async function createWorkflow(name, { allowDuplicateNames = false, requireAbsent = false, preserveIdentity, onCreated, tentativo, folderName = null, parentId = null } = {}) {
  const ex = await findWorkflow(name, { allowDuplicateNames, allowIncomplete: identityChoice(preserveIdentity) });
  if (ex) {
    if (requireAbsent) throw new Error(`workflow "${name}" comparso prima del POST: creazione bloccata`);
    if (folderName) {
      const doc = await getWorkflow(ex.id);
      await verifyWorkflowFolder(folderName,ex.id,doc.parentId);
    }
    return ex.id;
  }
  return createNamedWorkflow(name, { preserveIdentity, onCreated, tentativo, folderName, parentId });
}

/**
 * Solo la creazione: chi chiama ha gia' cercato il nome.
 *
 * Il `POST` ignora il campo `name` e risponde 200 con un id: il workflow nasce
 * senza nome. Va impostato con un `PUT` subito dopo, altrimenti `findWorkflow`
 * non lo ritrova mai e ogni run ricrea tutto da zero.
 */
export async function createNamedWorkflow(name, { preserveIdentity, onCreated, tentativo, folderName = null, parentId = null } = {}) {
  identityChoice(preserveIdentity);
  // La riserva del ledger non resta legata al tentativo di chi chiama: non si cancella.
  const s = statoDiScrittura(null, { tentativo: preserveIdentity ? nuovoTentativo() : tentativo });
  try {
    if (folderName) parentId = await ensureWorkflowFolder(folderName, { read:ghl, mutate:muta, location:L });
    await eseguiPiano([passoCrea(name, parentId)], s);
    const expectedShell = onCreated ? await onCreated(s.id) : null;
    if (onCreated && !expectedShell) throw new Error(`workflow ${s.id}: prova riserva assente dopo POST`);
    await eseguiPiano([passoNomina(name, { expectedShell })], s);
    const {doc}=await chiudi(s, { doc: true });
    if (parentId !== null && doc.parentId !== parentId) throw new Error(`workflow ${name}: parentId non conforme`);
    return s.id;
  } catch (error) {
    const creato = idCreatoDa(s.tentativo);
    if (creato && !preserveIdentity) {
      try { await cancellaCreato(s.tentativo); }
      catch (cleanupError) {
        throw new Error(`${error.message || error}; cleanup workflow ${creato} fallito: ${cleanupError.message || cleanupError}`);
      }
    }
    throw error;
  }
}

// The ledger verifies ownership before calling this for an existing reservation.
// Establish draft explicitly; the list, not an inferred empty shell, certifies it.
// Only a ledger reservation is preserved: other workflows may name its id before it is
// written. A plain creation stays eligible for the verified cleanup of a failed write.
export async function nameReservedWorkflow(id, name, expectedShell, { preserveIdentity } = {}) {
  identityChoice(preserveIdentity);
  const s = statoDiScrittura(id);
  await eseguiPiano([passoNomina(name, { expectedShell, riserva: true })], s);
  await chiudi(s, { doc: true });
  return id;
}

const verificaRiserva = (name, expectedShell) => (oss, s) => {
  const id = s.id;
  const current = { ...oss.doc, triggers: oss.trigger };
  if ((oss.riga?.status != null && oss.riga.status !== 'draft')
    || (current.status != null && current.status !== 'draft')) throw new Error(`workflow ${id}: stato non draft`);
  if ((current.workflowData?.templates || current.templates || []).length || current.triggers.length
    || (current.name && current.name !== name)) throw new Error(`workflow ${id}: riserva modificata`);
  if (oss.righe.some(item => item.name === name && item.id !== id)) throw new Error(`workflow "${name}" ambiguo`);
  if (expectedShell && (current.type !== expectedShell.type
    || (current.deleted === true) !== (expectedShell.deleted === true)
    || current.version !== expectedShell.version
    || (current.name ?? null) !== (expectedShell.name ?? null)
    || JSON.stringify(current.workflowData ?? null) !== JSON.stringify(expectedShell.workflowData ?? null)
    || JSON.stringify(current.templates ?? null) !== JSON.stringify(expectedShell.templates ?? null)
    || JSON.stringify(current.triggers) !== JSON.stringify(expectedShell.triggers ?? []))) {
    throw new Error(`workflow ${id}: riserva cambiata prima della rinomina`);
  }
  if (current.name === name && oss.riga?.status === 'draft') throw PASSO_GIA_FATTO;
};

export const getWorkflow = (id) => leggiDocumento(ghl, L, id);
export const getTriggers = (id) => leggiTrigger(ghl, L, id);

export async function deleteWorkflowVerified(workflowId, { attempts = 5, waitMs = 1000, beforeWrite, tentativo } = {}) {
  const { risposta } = await muta({
    metodo: 'DELETE', path: `/workflow/${L}/${workflowId}`, workflowId, tentativo, raw: true, beforeWrite,
  });
  return attendiCancellazione(workflowId, risposta, { attempts, waitMs });
}

/** Cancella un workflow qualunque della location, anche pubblicato: solo con `resetAllowed` ratificato. */
export async function deleteWorkflowReset(workflowId) {
  const { risposta } = await muta({
    metodo: 'DELETE', path: `/workflow/${L}/${workflowId}`, workflowId, [PROVA_RESET]: true, raw: true, leggi: { doc: true, trigger: true },
  });
  return attendiCancellazione(workflowId, risposta);
}

/**
 * Elimina solo un guscio vuoto creato da una run interrotta.
 *
 * Un workflow senza trigger non offre l'evidenza necessaria per classificare lo
 * status come draft, quindi `deleteWorkflowVerified` deve continuare a bloccarlo.
 * Questo percorso separato richiede invece una rilettura fresca del documento:
 * tipo workflow, non cancellato, zero template e zero trigger. Il chiamante deve
 * inoltre aver verificato ownership e nome tramite un cleanup manifest.
 */
export async function deleteEmptyDraftShellVerified(workflowId, { beforeWrite, tentativo } = {}) {
  const { risposta } = await muta({
    metodo: 'DELETE', path: `/workflow/${L}/${workflowId}`, workflowId, tentativo, soloGuscioVuoto: true, raw: true, beforeWrite,
    attendiLista: true, leggi: { doc: true, trigger: true },
  });
  return attendiCancellazione(workflowId, risposta);
}

/**
 * Rimpiazza i trigger del workflow con quelli passati.
 *
 * ⚠ `cancellabili` non e' un dettaglio: e' la lista degli id che **questa pipeline ha
 * creato**, letta da `applied.run-*.json`. Senza, questa funzione cancellava *tutti* i
 * trigger del workflow — compresi quelli che il cliente aveva aggiunto a mano dopo la
 * consegna. Rilanciare `apply` per correggere un testo gli spegneva le automazioni, e la
 * la run terminava con successo.
 *
 * Se un trigger non e' nella lista, non si tocca e si segnala: la decisione di rimuovere
 * il lavoro di qualcun altro non e' di questa funzione.
 */
function triggerDefinitionKey(trigger) {
  const conditions = (trigger?.conditions || []).map((condition) => {
    const { id: _conditionId, ...stable } = condition || {};
    return stable;
  });
  return JSON.stringify({
    type: trigger?.type,
    name: trigger?.name,
    conditions,
    schedule_config: trigger?.schedule_config || {},
  });
}

function sameTriggerDefinition(expected, actual) {
  return triggerDefinitionKey(expected) === triggerDefinitionKey(actual);
}

export async function setTriggers(workflowId, triggers, { publish = false, cancellabili = [], onStage = async () => {}, tentativo } = {}) {
  if (publish) {
    assertPublishAllowed(ROOT, L);
    throw new Error('attivazione trigger disabilitata nel percorso automatico: release separata e read-back umano richiesti');
  }
  const osservati = await getTriggers(workflowId);
  const sync = triggerDaSincronizzare(triggers, osservati, cancellabili);
  const s = statoDiScrittura(workflowId, { tentativo });
  await eseguiPiano(passiDeiTrigger(sync), s, { onStage });
  await chiudi(s);
  avvisaEstranei(sync.estranei, [...sync.nonOsservati, ...s.triggerNonOsservati]);
  const created = [...s.triggerCreati];
  created.estranei = sync.estranei;
  created.nonOsservati = [...sync.nonOsservati, ...s.triggerNonOsservati];
  return created;
}

/*
 * Quali trigger cancellare, quali lasciare e quali creare, da quelli letti sul server.
 * Gli estranei (non in `cancellabili`) restano; uno estraneo con la stessa definizione
 * di uno atteso vale come quello e non si ricrea. Un cancellabile che non sta fra i
 * trigger letti del workflow non si cancella alla cieca: si riporta in `nonOsservati`.
 */
export function triggerDaSincronizzare(attesi, osservati, cancellabili = []) {
  const nonOsservati = cancellabili.filter(id => !osservati.some(trigger => trigger.id === id));
  const daCancellare = [];
  const estranei = [];
  for (const t of osservati) {
    if (!t.id) continue;
    if (cancellabili && !cancellabili.includes(t.id)) {
      estranei.push({ id: t.id, type: t.type, name: t.name, conditions: t.conditions, schedule_config: t.schedule_config });
      continue;
    }
    daCancellare.push(t.id);
  }
  const preserved = new Set();
  const daCreare = attesi.filter((expected) => {
    const existing = estranei.find((candidate) => !preserved.has(candidate.id)
      && sameTriggerDefinition(expected, candidate));
    if (!existing) return true;
    preserved.add(existing.id);
    return false;
  });
  return { daCancellare, estranei, daCreare, nonOsservati };
}

function avvisaEstranei(estranei, nonOsservati = []) {
  if (estranei.length) {
    console.log(`[wf] ⚠ ${estranei.length} trigger non creati da noi, lasciati intatti: ` +
                estranei.map((t) => `"${t.name || t.type}"`).join(', '));
  }
  if (nonOsservati.length) console.log(`[wf] ⚠ trigger nostri non piu' sul workflow, non cancellati: ${nonOsservati.join(', ')}`);
}

/**
 * Impronta del contenuto di un workflow **come sta sul server adesso**.
 *
 * Serve a una domanda sola: da quando l'abbiamo scritto noi, qualcuno l'ha toccato?
 * Si confronta sempre server-di-adesso contro server-di-allora, mai contro il piano —
 * gli id degli step li generiamo con `randomUUID` a ogni compilazione, quindi un piano
 * non e' confrontabile con se stesso (finche' gli id non diventano deterministici).
 *
 * E' una **proiezione**, non l'hash del documento grezzo: tiene tipo, nome e attributi
 * degli step nell'ordine in cui stanno, piu' tipo, nome, filtri e condizioni dei trigger.
 * Fuori restano gli id e i campi che aggiunge il server. Verificato stabile su tre
 * letture consecutive dello stesso workflow (anche l'hash grezzo lo e', ma nessuno l'ha
 * ancora guardato attraverso un rilascio di GHL, e un cancello che grida al lupo viene
 * disattivato al secondo falso allarme).
 *
 * ⚠ Limite dichiarato: non vede un ricablaggio della catena `next` che lasci invariati
 * ordine e contenuto degli step. Dalla UI e' un caso che in pratica non si produce,
 * perche' spostare uno step cambia anche l'ordine.
 */
export function impronta({ templates = [], triggers = [], workflowId = null }) {
  const indexById = new Map(templates.map((template, index) => [template.id, index]));
  const ref = (value) => {
    if (value === undefined || value === null || value === '') return null;
    if (Array.isArray(value)) return value.map(ref);
    return indexById.has(value) ? `#${indexById.get(value)}` : '<external-ref>';
  };
  const normalizeIds = (value, key = '') => {
    if (Array.isArray(value)) return value.map((item) => normalizeIds(item, key));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([name, item]) => {
      if (name === 'id' && typeof item === 'string') return [name, ref(item)];
      if (name === 'workflow_id' || name === 'workflowId') {
        return [name, item === workflowId ? '<workflow>' : item ? '<external-ref>' : null];
      }
      return [name, normalizeIds(item, name)];
    }));
  };
  const materia = {
    steps: templates.map((s) => ({
      type: s.type,
      workflowsActionType: s.workflowsActionType,
      name: s.name,
      attributes: normalizeIds(s.attributes),
      settings: normalizeIds(s.settings),
      next: ref(s.next),
      parentKey: ref(s.parentKey),
      parent: ref(s.parent),
      sibling: ref(s.sibling),
      order: s.order,
      nodeType: s.nodeType,
      active: s.active,
      deleted: s.deleted,
    })),
    triggers: triggers.map((t) => ({
      type: t.type,
      masterType: t.masterType,
      name: t.name,
      filters: normalizeIds(t.filters),
      conditions: normalizeIds(t.conditions),
      schedule_config: normalizeIds(t.schedule_config),
      actions: normalizeIds(t.actions),
      status: t.status,
      active: t.active,
      deleted: t.deleted,
      workflowId: t.workflowId === workflowId ? '<workflow>' : t.workflowId ? '<external-ref>' : null,
    })),
  };
  return createHash('sha256').update(JSON.stringify(materia)).digest('hex').slice(0, 32);
}

/*
 * Le chiavi che l'editor riscrive quando una persona salva senza cambiare niente. Cattura su
 * test-location del 09/12/2026 (PR A3, workflow di scarto 15ac4a7f, prima e dopo il salvataggio dal
 * pannello di un find_opportunity): ricalcola `order` e `parent` di ogni passo dei rami, aggiunge
 * `sorting: 'latest'`, `__customInputs__: {}` e tre `secondValue*` vuote a ogni filtro, e toglie
 * `parentKey: null` dagli attributi.
 * `impronta` le vede come una modifica, e deve continuare a vederle: e' la memoria del cancello
 * della ri-run. `improntaContenuto` le toglie, e serve solo a dire «salvato, ma uguale».
 */
export function improntaContenuto({ templates = [], triggers = [], workflowId = null, impostazioni = null }) {
  const predefiniti = new Map([['parentKey', null], ['sorting', 'latest'], ['secondValueDirection', ''], ['secondValueEnd', ''], ['secondValueTo', '']]);
  const pulisci = (value) => {
    if (Array.isArray(value)) return value.map(pulisci);
    if (!value || typeof value !== 'object') return value;
    // Chiavi in ordine: l'editor le riscrive in un altro ordine.
    return Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)).flatMap(([key, item]) => {
      if (predefiniti.has(key) && predefiniti.get(key) === item) return [];
      if (key === '__customInputs__' && item && typeof item === 'object' && !Object.keys(item).length) return [];
      return [[key, pulisci(item)]];
    }));
  };
  const passi = impronta({ templates: templates.map(({ order: _order, parent: _parent, ...step }) => pulisci(step)), triggers, workflowId });
  // Le spunte (rientro, opportunita' multiple, stop alla risposta) stanno fuori da `impronta` per il
  // cancello della ri-run; qui contano: spegnere il rientro dall'editor e' una modifica.
  return impostazioni ? createHash('sha256').update(JSON.stringify([passi, impostazioni])).digest('hex').slice(0, 32) : passi;
}

const testUnknownDraftAllowed = () => bozzaIgnotaAmmessa(ROOT, L);

// maple-academy AI1, 04/10: a1b389c5 ha preso un 503 sul POST trigger e non ha mai
// salvato step. GHL rilegge quel draft con workflowData {}, e il file salvato e' {}.
// Solo quella forma e' un workflow vuoto: contenitore assente, con altre chiavi o su un
// workflow non draft e' una lettura incompleta.
export const savedEmptyDraft = (status, wf) => status === 'draft' && wf?.templates === undefined
  && wf?.workflowData !== null && typeof wf?.workflowData === 'object' && !Array.isArray(wf.workflowData)
  && Object.keys(wf.workflowData).length === 0;

/** Documento e trigger letti nella stessa attesa. */
export async function osserva(workflowId) {
  const [wf, triggers] = await Promise.all([getWorkflow(workflowId), getTriggers(workflowId)]);
  return { wf, triggers };
}

export async function snapshot(workflowId, status = undefined) {
  const { wf, triggers } = await osserva(workflowId);
  return fotoDa(workflowId, wf, triggers, status);
}

// Confronto esatto del corpo che una PUT può aver materializzato prima di un errore di trasporto.
// A differenza dell'impronta di conformità, comprende anche gli ID reali, le spunte e il nome.
const hashTemplatesPut = templates => createHash('sha256').update(JSON.stringify(templates)).digest('hex');
export function improntaPut(nome, templatesSha256, impostazioni, triggers) {
  return createHash('sha256').update(JSON.stringify([nome, templatesSha256, impostazioniDi(impostazioni), triggers])).digest('hex');
}

export function fotoDa(workflowId, wf, triggers, status = undefined) {
  const resolvedStatus = status ?? statusFromTriggerEvidence(triggers, wf, testUnknownDraftAllowed());
  const saved = wf.workflowData?.templates;
  // Senza step leggibili la fotografia resta incompleta e decidiRiscrittura non riscrive.
  const templates = Array.isArray(saved) ? saved : savedEmptyDraft(resolvedStatus, wf) ? [] : null;
  return {
    id: workflowId,
    name: wf.name,
    version: wf.version,
    // `status` non c'e' nel documento — verificato: `getWorkflow` non lo restituisce e
    // `readBack` registrava `undefined` per tutti e 26. Sta nella LISTA, dove vale
    // null (mai pubblicato), 'draft' o 'published'. Va passato da chi ha la riga.
    status: resolvedStatus,
    steps: templates?.length,
    triggerIds: triggers.map((t) => t.id).filter(Boolean),
    impronta: templates ? impronta({ templates, triggers, workflowId }) : null,
    improntaContenuto: templates ? improntaContenuto({ templates, triggers, workflowId, impostazioni: impostazioniDi(wf) }) : null,
    improntaPut: templates ? improntaPut(wf.name, hashTemplatesPut(templates), wf, triggers) : null,
  };
}

/**
 * Salva gli step. Il campo `version` e' obbligatorio e deve combaciare con quello
 * corrente: ogni PUT lo incrementa, quindi va riletto ogni volta.
 *
 * Il salvataggio ha TRE passi, non due: `PUT` → `auto-save` → `commit-auto-save`.
 * Il terzo e' emerso l'08/09 intercettando il traffico vero del Workflow AI Builder:
 * la UI lo chiama sempre, noi ci fermavamo al secondo. Senza auto-save il canvas
 * avanzato resta vuoto anche se i dati ci sono; senza commit il sospetto e' lo
 * stesso, ed e' la prima cosa da guardare quando la rilettura passa e la UI no.
 */
export function classificaAutoSave(r) {
  const raw = r?.data;
  const message = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '');
  if (r?.ok) {
    return { status: r.status, ok: true, kind: 'ok', message };
  }
  if (r?.status === 422 && /not draft/i.test(message)) {
    return {
      status: r.status,
      ok: false,
      expected: true,
      kind: 'not-draft',
      message,
    };
  }
  return {
    status: r?.status ?? 0,
    ok: false,
    expected: false,
    kind: 'rejected',
    message,
  };
}

/**
 * Il commit e' riuscito con HTTP 200 e il messaggio canonico di GHL.
 * `Already committed auto saved workflow ...` e' la risposta idempotente della
 * stessa operazione: lo stato è già committato, quindi trattarlo come rifiuto
 * fa fallire un probe valido al secondo passaggio.
 */
export function classificaCommit(r) {
  const raw = r?.data;
  const message = typeof raw === 'string'
    ? raw
    : (raw?.msg || raw?.message || JSON.stringify(raw ?? ''));
  const canonical = raw?.msg === 'Workflow committed successfully';
  const alreadyCommitted = /^Already committed auto saved workflow(?:\s|$)/i.test(String(message));
  const ok = r?.status === 200 && r?.ok === true && (canonical || alreadyCommitted);
  return { status: r?.status ?? 0, ok, kind: ok ? 'ok' : 'rejected', message };
}

/**
 * La validazione e' positiva solo se il provider espone esplicitamente `valid: true`.
 * `transitorio`: rete, quota o lato server, che non dicono niente del workflow.
 */
export function classificaValidate(r) {
  const raw = (r?.data && typeof r.data === 'object') ? r.data : {};
  const message = raw.errorMessage || raw.message || (typeof r?.data === 'string' ? r.data.slice(0, 200) : '');
  const warnings = Array.isArray(raw.assetWarnings) ? raw.assetWarnings : [];
  const fatalWarnings = warnings.filter((warning) => {
    const severity = typeof warning === 'object' ? String(warning.severity || warning.level || '').toLowerCase() : '';
    return ['error', 'critical', 'fatal'].includes(severity)
      || /ASSET_|NOT_FOUND|missing|invalid|wrong_location|wrong_company/i.test(
        typeof warning === 'string' ? warning : JSON.stringify(warning),
      );
  });
  const ok = r?.status === 200 && r?.ok === true && raw.valid === true && fatalWarnings.length === 0;
  return {
    status: r?.status ?? 0,
    ok,
    transitorio: statoTransitorio(r?.status ?? 0),
    valid: raw.valid === true,
    message,
    warnings,
    fatalWarnings,
  };
}

export async function saveWorkflow(workflowId, steps, { publish = false, onStage = async () => {}, tentativo } = {}) {
  // Un [[CAMPO: ...]] arriva qui solo da un piano compilato in dry-run: su GHL sarebbe
  // testo letterale nel messaggio al contatto.
  const aperti = [...new Set(riferimentiAperti(steps))];
  if (aperti.length) {
    throw new Error(`workflow ${workflowId}: campi citati e non risolti (${aperti.map((nome) => `[[CAMPO: ${nome}]]`).join(', ')}). ` +
      'Nessuna scrittura: compila contro l\'inventario riletto dopo il setup.');
  }
  const templates = chain(steps);
  const corpo = await corpoConSegreti(templates);
  const s = statoDiScrittura(workflowId, { tentativo });
  await eseguiPiano(passiDelSalvataggio(corpo, { publish }), s, { onStage });
  await chiudi(s);
  return { templates, autoSave: s.esiti.autoSave, commit: s.esiti.commit ?? null, validate: s.esiti.validate ?? null };
}

/*
 * I segreti (chatgpt apiKey, google_analytics api_secret) stanno nel piano come
 * `[REDACTED:env:NOME]`; il valore vero, da clients/<slug>.env, entra SOLO nel corpo
 * di PUT e auto-save. `templates`, che torna al chiamante e finisce negli artifact,
 * resta col segnaposto. Una variabile che manca ferma prima della prima scrittura.
 * Import dinamico: famiglia3-strumenti passa da comune.mjs, che importa questo modulo.
 */
async function corpoConSegreti(templates) {
  const { risolviSegreti } = await import('../compile/azioni/famiglia3-strumenti.mjs');
  // Solo le variabili del file del cliente, non tutto process.env: lanciato da Hermes
  // l'ambiente porta TELEGRAM_BOT_TOKEN, GOOGLE_AUTOMATION_PASSWORD, API_SERVER_KEY, e uno
  // spec con apiKeyEnv su uno di quei nomi li scriverebbe nel workflow del cliente.
  const { readFileSync: leggiFile, existsSync: esisteFile } = await import('node:fs');
  const { parseEnv } = await import('node:util');
  const fileCliente = `${ROOT}/clients/${process.env.GHL_CLIENT}.env`;
  const envCliente = process.env.GHL_CLIENT && esisteFile(fileCliente) ? parseEnv(leggiFile(fileCliente, 'utf8')) : {};
  return risolviSegreti(templates, envCliente);
}

/**
 * Salva una proposta gia' costruita dal Workflow AI Builder dopo una correzione
 * puntuale. Il builder invia il documento intero direttamente ad auto-save, quindi
 * questo percorso conserva tutti i campi catturati invece di ricostruire gli step
 * con il compilatore. La versione viene riletta prima della PUT, poi seguono
 * commit, validate e read-back: un 200 isolato non conta come prova.
 */
export async function saveBuilderPayload(workflowId, payload, { onStage = async () => {}, beforeWrite } = {}) {
  const id = assertWorkflowId(workflowId);
  const current = await getWorkflow(id);
  const candidate = structuredClone(payload || {});
  const templates = candidate.workflowData?.templates;
  if (!Array.isArray(templates)) throw new Error(`workflow ${id}: payload Ask AI senza workflowData.templates`);
  const name = candidate.name || current.name;
  const body = (version) => ({
    ...candidate,
    version,
    name,
    status: 'draft',
    updatedBy: USER,
    workflowData: { ...(candidate.workflowData || {}), templates },
  });

  await onStage({ stage: 'repair_auto_save', state: 'intent', workflowId: id });
  const autoSave = classificaAutoSave((await muta({
    metodo: 'PUT', path: `/workflow/${L}/${id}/auto-save`, workflowId: id, attendiLista: true, [PROVA_BUILDER]: true,
    leggi: { doc: true }, corpo: (oss) => body(oss.doc.version), raw: true, beforeWrite,
  })).risposta);
  await onStage({ stage: 'repair_auto_save', state: 'response', receipt: autoSave, workflowId: id });
  if (!autoSave.ok) throw new Error(`auto-save riparato rifiutato per ${id}: ${autoSave.status} ${autoSave.message}`);

  const commit = await commitDelBuilder(id, { beforeWrite });
  await onStage({ stage: 'repair_commit', state: 'response', receipt: commit, workflowId: id });
  const after = await getWorkflow(id);
  const validate = await validaDelBuilder(id, { beforeWrite });
  const readback = await readBack(id);
  if (after.name !== name) throw new Error(`salvataggio riparato ${id}: nome perso alla rilettura`);
  return { autoSave, commit, validate, readback };
}

/**
 * Terzo passo del salvataggio. Forma catturata dal traffico della UI l'08/09:
 * `autoSaveSessionId` e' un uuid che genera il client, `version` e' quella letta
 * DOPO l'auto-save (nella cattura: auto-save con 1, commit con 2). Risponde
 * `{"msg":"Workflow committed successfully"}`. Se rifiuta, alza: e' l'ultimo anello
 * della prova, e un salvataggio non committato non va contato come riuscito.
 */
export async function commitAutoSave(workflowId, { beforeWrite, tentativo } = {}) {
  return committa(workflowId, { beforeWrite, tentativo });
}

async function committa(workflowId, { beforeWrite, tentativo }, porta = {}) {
  const { risposta } = await muta({
    metodo: 'POST', path: `/workflow/${L}/${workflowId}/commit-auto-save`, workflowId, tentativo, leggi: { doc: true },
    corpo: (oss) => corpoDelCommit(workflowId, oss.doc.version), raw: true, beforeWrite, ...porta,
  });
  return commitRiuscito(workflowId, risposta);
}

async function commitDelBuilder(workflowId, { beforeWrite }) {
  return committa(workflowId, { beforeWrite }, { attendiLista: true, [PROVA_BUILDER]: true });
}

export const corpoDelCommit = (workflowId, version) => ({ userId: USER, workflowId, locationId: L, version, autoSaveSessionId: uid() });

export function commitRiuscito(workflowId, risposta) {
  const commit = classificaCommit(risposta);
  if (!commit.ok) throw new Error(`commit-auto-save rifiutato per ${workflowId}: ${commit.status} ${commit.message}`);
  return commit;
}

/**
 * Il validatore di GHL, lo stesso che la UI chiama prima e dopo il salvataggio.
 * Vuole il documento intero del workflow e risponde `{valid, message, errorMessage,
 * assetWarnings}`; su un errore torna 400, per questo si legge `raw`. Scoperto nella
 * stessa cattura del builder, che ha prodotto un `create_opportunity` senza `fields`
 * e qui ha preso "Fields is required": la trappola che noi conosciamo dai probe, e
 * che il validatore conosce da sempre.
 */
export async function validateWorkflow(workflowId, opzioni = {}) {
  return valida(workflowId, opzioni);
}

async function validaDelBuilder(workflowId, { beforeWrite }) {
  return valida(workflowId, { beforeWrite, attendiLista: true }, { [PROVA_BUILDER]: true });
}

async function valida(workflowId, { wf, triggers, beforeWrite, tentativo, attendiLista = false }, porta = {}) {
  /*
   * I trigger il validatore li guarda solo se arrivano nel corpo, in `newTriggers`,
   * come li manda la UI: il documento riletto non li porta. Fino al 23/09/2026 qui si
   * mandava solo il documento, e un trigger con una pipeline inesistente prendeva
   * "Validation successful": ogni validate verde dei nostri workflow non diceva niente
   * dei trigger. Provato su test-location con `node bin/ghl.mjs probe-validate-trigger`:
   * con `newTriggers` i NOMI di pipeline e fase prendono 400 "Referenced asset(s)
   * missing" (anche quelli che esistono), gli ID passano. E' lo stesso 400 che ha
   * respinto 9 workflow Ask AI su 11 di Northwind Realty.
   */
  const { risposta } = await muta({
    metodo: 'POST', path: `/workflow/${L}/${workflowId}/validate-workflows`, workflowId, tentativo, attendiLista, leggi: { doc: !wf, trigger: !triggers },
    corpo: (oss) => corpoDelValidate(workflowId, wf ?? oss.doc, triggers ?? oss.trigger),
    raw: true, beforeWrite, ...porta,
  });
  return classificaValidate(risposta);
}

export const corpoDelValidate = (workflowId, doc, triggers) => ({ ...doc, newTriggers: triggers.map((t) => ({ ...t, workflowId, location_id: L })) });

export async function publishWorkflow(workflowId) {
  assertPublishAllowed(ROOT, L);
  return (await muta({
    metodo: 'PUT', path: `/workflow/${L}/change-status/${workflowId}`, workflowId,
    corpo: () => ({ status: 'published', updatedBy: USER }), raw: true,
  })).risposta;
}

/** Rilettura di controllo: quanti step e trigger ha davvero il workflow lato server. */
export async function readBack(workflowId) {
  const { wf, triggers } = await osserva(workflowId);
  return provaDa(workflowId, wf, triggers);
}

const templatesDi = (wf) => wf.workflowData?.templates || wf.templates || [];

export function provaDa(workflowId, wf, triggers) {
  const templates = templatesDi(wf);
  return {
    id: workflowId,
    name: wf.name,
    ...(wf.parentId != null ? {parentId:wf.parentId} : {}),
    status: wf.status,
    version: wf.version,
    steps: templates.length,
    stepTypes: templates.map((t) => t.type),
    impostazioni: impostazioniDi(wf),
    triggers: triggers.map((t) => ({
      id: t.id,
      type: t.type,
      masterType: t.masterType,
      name: t.name,
      filters: t.filters,
      conditions: t.conditions,
      schedule_config: t.schedule_config,
      actions: t.actions,
      workflow_id: t.workflow_id,
      workflowId: t.workflowId,
      status: t.status,
      active: t.active,
      deleted: t.deleted,
    })),
    // Gli stessi due campi di `snapshot()`, calcolati sui dati che abbiamo gia' in
    // mano: sono la memoria che la run successiva confronta.
    triggerIds: triggers.map((t) => t.id).filter(Boolean),
    impronta: impronta({ templates, triggers, workflowId }),
    improntaContenuto: improntaContenuto({ templates, triggers, workflowId, impostazioni: impostazioniDi(wf) }),
  };
}

// ---------------- Il ciclo di salvataggio come tabella ----------------
//
// Ogni passo dichiara cosa legge e cosa verifica, e muta() fa partire quelle letture
// insieme a membership e lista. La prova di un passo (`prova`) si controlla nell'attesa
// del passo dopo: fra le due letture non c'e' nessuna nostra scrittura, quindi sono la
// stessa. Quella dell'ultimo passo la controlla `chiudi`.
//
// `versioneAttesa` e' la version che il documento deve avere se dopo di noi non ha salvato
// nessuno: ogni passo dichiara di quanto la alza (`alza`). La porta di ogni passo la confronta
// con quella letta, perche' la version appena riletta e' anche quella di una persona che ha
// salvato fra due nostri passi, e scriverci sopra sostituirebbe il suo lavoro.
// Senza una foto (workflow appena creato, chiamate dirette) la fissa la prima porta.

const PASSO_GIA_FATTO = new Error('passo gia fatto');

const statoDiScrittura = (id, { tentativo = nuovoTentativo(), versioneAttesa } = {}) => ({
  id, tentativo, nome: undefined, esiti: {}, triggerCreati: [], triggerNonOsservati: [], pendenti: [], fine: false, improntaPrimaDelValidate: null,
  versioneAttesa,
});

const toccatoDaAltri = (s, letta) => Object.assign(new Error(
  `workflow ${s.id}: una persona ha salvato il workflow fra due nostri passi: version ${s.versioneAttesa} -> ${letta}, nessuna scrittura`),
{ toccatoDaAltri: true });

const unisciLetture = (...letture) => ({
  doc: letture.some((l) => l?.doc), trigger: letture.some((l) => l?.trigger), lista: letture.some((l) => l?.lista),
});

const passoCrea = (name, parentId = null) => ({
  metodo: 'POST', path: () => `/workflow/${L}`,
  verifica: (oss) => {
    if (oss.righe.some((row) => row.name === name)) throw new Error(`workflow "${name}" comparso prima del POST: creazione bloccata`);
  },
  corpo: () => ({ type: 'workflow', parentId }),
  dopo: (r, _oss, s) => {
    if (!r?.id) throw new Error('POST workflow accettato senza id');
    s.id = r.id;
  },
});

// La prova della nomina: una sola riga col nome, la nostra, in draft. Il nome sul
// documento lo controlla il PUT degli step, che il documento lo legge comunque.
const passoNomina = (name, { expectedShell = null, riserva = false } = {}) => ({
  metodo: 'PUT', path: (s) => `/workflow/${L}/${s.id}`, leggi: { doc: true, trigger: true }, riservaDelLedger: riserva,
  verifica: verificaRiserva(name, expectedShell),
  corpo: (_oss, s) => ({ version: s.versioneAttesa, name, status: 'draft' }), alza: 1,
  prova: {
    leggi: { lista: true },
    controlla: (oss, s) => {
      const namedRows = oss.righe.filter(item => item.name === name);
      if (namedRows.length !== 1 || namedRows[0].id !== s.id || namedRows[0].status !== 'draft'
        || (oss.doc && oss.doc.name !== name)) {
        throw new Error(`workflow ${s.id}: nome/stato draft riserva non applicato`);
      }
    },
  },
});

const passoCancellaTrigger = (triggerId) => ({
  stage: 'trigger_delete', evento: { triggerId }, cancellaTrigger: triggerId,
  metodo: 'DELETE', path: () => `/workflow/${L}/trigger/${triggerId}`, raw: true, alza: 0,
  // Un 404 dopo un ritentativo e il trigger gia cancellato dal primo tentativo: lo decide la prova.
  dopo: (r) => {
    if (!r.ok && r.status !== 404) throw new Error(`cancellazione trigger fallita ${triggerId}: ${r.status}`);
    return { ok: true };
  },
  prova: {
    leggi: { trigger: true },
    controlla: (oss) => {
      if (oss.trigger.some((trigger) => trigger.id === triggerId)) throw new Error(`trigger ${triggerId} ancora presente dopo DELETE`);
    },
  },
});

/*
 * `workflowId` in camelCase e' il campo che lega il trigger al workflow. Con
 * `workflow_id` snake_case — che e' come appare nei trigger riletti — il POST risponde
 * 200 con un id e il trigger resta orfano: la lettura torna vuota e il workflow non
 * scattera' mai. Un trigger attivo su un workflow in draft scriverebbe a contatti
 * reali: l'attivazione segue la pubblicazione, non la creazione.
 */
const passoCreaTrigger = (t) => ({
  stage: 'trigger_create',
  metodo: 'POST', path: () => `/workflow/${L}/trigger`, alza: 0,
  corpo: (_oss, s) => ({
    ...t, status: 'draft', active: false, workflowId: s.id, actions: [{ type: 'add_to_workflow', workflow_id: s.id }],
  }),
  dopo: (trigger, _oss, s) => {
    if (!trigger?.id) throw new Error(`trigger "${t.name || t.type}" accettato senza id: materializzazione non provata`);
    s.triggerCreati.push(trigger);
    return { id: trigger.id };
  },
});

const passiDeiTrigger = ({ daCancellare, daCreare }) => [
  ...daCancellare.map(passoCancellaTrigger),
  ...daCreare.map(passoCreaTrigger),
];

const provaDelNome = {
  leggi: { doc: true },
  controlla: (oss, s) => {
    if (oss.doc.name !== s.nome) {
      throw new Error(`il salvataggio ha perso il nome del workflow ${s.id}: era "${s.nome}", ora "${oss.doc.name}"`);
    }
  },
};

const passoCommit = () => ({
  stage: 'commit',
  metodo: 'POST', path: (s) => `/workflow/${L}/${s.id}/commit-auto-save`, leggi: { doc: true }, raw: true, alza: 0,
  corpo: (_oss, s) => corpoDelCommit(s.id, s.versioneAttesa),
  dopo: (r, _oss, s) => (s.esiti.commit = commitRiuscito(s.id, r)),
  prova: provaDelNome,
});

/*
 * `name` va rimandato a ogni PUT: il salvataggio e' un replace del documento, non una
 * patch, e omettere il nome lo cancella. Un workflow senza nome `findWorkflow` non lo
 * ritrova piu', e la run successiva ne crea un duplicato. Un `422 not draft`
 * dell'auto-save e' un dato da consegnare: commit e validate non partono, perche' il
 * loro 200 non proverebbe il canvas.
 */
function passiDelSalvataggio(corpo, { publish = false, nomeAtteso = null } = {}) {
  const corpoSalvataggio = (version, s) => ({ version, name: s.nome, status: 'draft', updatedBy: USER, ...IMPOSTAZIONI_WORKFLOW, workflowData: { templates: corpo } });
  return [
    {
      stage: 'workflow_put', evento: { templatesSha256: hashTemplatesPut(corpo) },
      metodo: 'PUT', path: (s) => `/workflow/${L}/${s.id}`, leggi: { doc: true }, alza: 1,
      verifica: (oss, s) => {
        if (nomeAtteso !== null && oss.doc.name !== nomeAtteso) throw new Error(`workflow ${s.id}: nome/stato draft riserva non applicato`);
        s.nome = oss.doc.name;
      },
      corpo: (_oss, s) => corpoSalvataggio(s.versioneAttesa, s),
      dopo: () => ({ ok: true }),
    },
    {
      stage: 'auto_save',
      metodo: 'PUT', path: (s) => `/workflow/${L}/${s.id}/auto-save`, leggi: { doc: true }, raw: true, alza: 1,
      // La risposta e' il documento salvato: una version diversa dalla nostra vuol dire che il
      // server ha accettato il nostro corpo sopra il salvataggio di qualcun altro.
      versioneRisposta: (r) => r?.data?.version,
      corpo: (_oss, s) => corpoSalvataggio(s.versioneAttesa, s),
      dopo: (r, _oss, s) => (s.esiti.autoSave = classificaAutoSave(r)),
      esito: (autoSave, s) => {
        if (!autoSave.ok && !autoSave.expected) {
          throw new Error(`auto-save rifiutato per ${s.id}: ${autoSave.status} ${autoSave.message}`);
        }
        if (!autoSave.ok) {
          s.fine = true;
          s.pendenti.push(provaDelNome);
        }
      },
    },
    passoCommit(),
    {
      stage: 'validate',
      metodo: 'POST', path: (s) => `/workflow/${L}/${s.id}/validate-workflows`, leggi: { doc: true, trigger: true }, raw: true, alza: 0,
      verifica: (oss, s) => { s.improntaPrimaDelValidate = impronta({ templates: templatesDi(oss.doc), triggers: oss.trigger, workflowId: s.id }); },
      corpo: (oss, s) => corpoDelValidate(s.id, oss.doc, oss.trigger),
      dopo: (r, _oss, s) => (s.esiti.validate = classificaValidate(r)),
      esito: (v, s) => {
        if (!v.ok) throw new Error(`validate-workflows non superato per ${s.id}: ${v.message || 'valid=true non restituito'}`);
      },
    },
    ...(publish ? [{
      metodo: 'PUT', path: (s) => `/workflow/${L}/change-status/${s.id}`, raw: true, alza: 0,
      verifica: () => assertPublishAllowed(ROOT, L),
      corpo: () => ({ status: 'published', updatedBy: USER }),
    }] : []),
  ];
}

/**
 * Il piano di un workflow, puro: dai dati compilati e da cio' che c'e' gia' sul server.
 * Un workflow nuovo si crea e si nomina; uno esistente parte dai trigger osservati.
 * `corpo` sono i template coi segreti risolti, che vanno solo nei corpi.
 */
export function pianoDiScrittura(w, { esistente = null, triggerOsservati = [], cancellabili = [], publish = false, corpo }) {
  const sync = triggerDaSincronizzare(w.triggers, esistente ? triggerOsservati : [], esistente ? cancellabili : []);
  return [
    ...(esistente ? [] : [passoCrea(w.name, w.parentId), passoNomina(w.name)]),
    ...(w.triggers.length ? passiDeiTrigger(sync) : []),
    ...passiDelSalvataggio(corpo, { publish, nomeAtteso: esistente ? null : w.name }),
  ];
}

/** L'esecutore: un passo alla volta, ognuno con una sola attesa di letture prima della scrittura. */
async function eseguiPiano(passi, s, { onStage = async () => {}, onId, beforeWrite } = {}) {
  for (const passo of passi) {
    if (s.fine) break;
    const pendenti = s.pendenti.splice(0);
    const evento = passo.evento ?? {};
    if (passo.stage) await onStage({ stage: passo.stage, state: 'intent', ...evento, versioneNostra: s.versioneAttesa });
    let risposta, oss;
    try {
      ({ risposta, oss } = await muta({
        metodo: passo.metodo, path: passo.path(s), workflowId: s.id, tentativo: s.tentativo, riservaDelLedger: passo.riservaDelLedger,
        leggi: unisciLetture(passo.leggi, ...pendenti.map((p) => p.leggi)),
        raw: passo.raw ?? false, beforeWrite,
        verifica: (o) => {
          if (s.id && s.versioneAttesa === undefined) s.versioneAttesa = o.doc.version;
          else if (s.id && o.doc.version !== s.versioneAttesa) throw toccatoDaAltri(s, o.doc.version);
          for (const p of pendenti) p.controlla(o, s);
          passo.verifica?.(o, s);
        },
        corpo: passo.corpo && ((o) => passo.corpo(o, s)),
      }));
    } catch (error) {
      // Lo stadio fermato dalla porta non ha scritto: non resta una scrittura in volo.
      if (error.toccatoDaAltri && passo.stage) await onStage({ stage: passo.stage, state: 'annullato', ...evento });
      // Un trigger da cancellare che la porta non vede piu' sul workflow e' gia' cancellato:
      // la lettura della porta e' la prova di assenza. Si annota, non si scrive.
      if (passo.cancellaTrigger && error.triggerNonOsservato === passo.cancellaTrigger) s.triggerNonOsservati.push(passo.cancellaTrigger);
      else if (error !== PASSO_GIA_FATTO) throw error;
      if (passo.prova) s.pendenti.push(passo.prova);
      continue;
    }
    const idPrima = s.id;
    const receipt = passo.dopo?.(risposta, oss, s);
    if (s.versioneAttesa !== undefined) s.versioneAttesa += passo.alza;
    if (s.id !== idPrima) await onId?.(s.id);
    if (passo.stage) await onStage({ stage: passo.stage, state: 'response', ...evento, ...(receipt === undefined ? {} : { receipt }), versioneNostra: s.versioneAttesa });
    const versioneRisposta = passo.versioneRisposta?.(risposta);
    if (versioneRisposta !== undefined && versioneRisposta !== s.versioneAttesa) throw toccatoDaAltri(s, versioneRisposta);
    passo.esito?.(receipt, s);
    if (passo.prova) s.pendenti.push(passo.prova);
  }
}

/** Controlla le prove rimaste dopo l'ultimo passo con una sola attesa; `leggi` aggiunge cio' che serve a chi chiama. */
async function chiudi(s, leggi = {}) {
  const pendenti = s.pendenti.splice(0);
  const serve = unisciLetture(leggi, ...pendenti.map((p) => p.leggi));
  if (!serve.doc && !serve.trigger && !serve.lista) return {};
  const [doc, trigger, righe] = await Promise.all([
    serve.doc ? getWorkflow(s.id) : undefined,
    serve.trigger ? getTriggers(s.id) : undefined,
    serve.lista ? listWorkflows({ allowDuplicateNames: true, allowIncomplete: true }) : undefined,
  ]);
  const oss = { doc, trigger, righe };
  for (const p of pendenti) p.controlla(oss, s);
  return oss;
}

/**
 * Scrive un workflow col piano e lo rilegge: la prova e' la rilettura di documento e
 * trigger dopo l'ultima scrittura, validate compreso. Un workflow creato qui e non
 * completato si cancella (con la prova che e' ancora il guscio nostro), salvo `ledger`.
 * `validateHaCambiatoIlWorkflow` confronta l'impronta letta prima del validate con
 * quella della prova: l'effetto del validate e' un dato, non un'ipotesi.
 */
export async function scriviWorkflow(w, { esistente = null, triggerOsservati = [], versioneLetta, cancellabili = [], publish = false, onStage, onId, ledger = false } = {}) {
  if (publish && w.triggers.length) {
    assertPublishAllowed(ROOT, L);
    throw new Error('attivazione trigger disabilitata nel percorso automatico: release separata e read-back umano richiesti');
  }
  let parentId=null;
  if (w.folderName) {
    parentId=esistente
      ? await verifyWorkflowFolder(w.folderName,esistente.id,(await getWorkflow(esistente.id)).parentId)
      : await workflowFolder(w.folderName);
  }
  w = {...w,parentId};
  const templates = chain(w.steps);
  const corpo = await corpoConSegreti(templates);
  const piano = pianoDiScrittura(w, { esistente, triggerOsservati, cancellabili, publish, corpo });
  const sync = triggerDaSincronizzare(w.triggers, esistente ? triggerOsservati : [], esistente ? cancellabili : []);
  // `versioneLetta` e' quella della foto su cui si e' deciso: e' la prima version attesa.
  if (esistente && !Number.isInteger(versioneLetta)) throw new Error(`workflow ${esistente.id}: version della foto assente, nessuna scrittura`);
  const s = statoDiScrittura(esistente?.id ?? null, { versioneAttesa: esistente ? versioneLetta : undefined });
  if (esistente && w.triggers.length) {
    const attesi = triggerOsservati.map((t) => t.id).sort().join(',');
    s.pendenti.push({
      leggi: { trigger: true },
      controlla: (oss) => {
        if (oss.trigger.map((t) => t.id).sort().join(',') !== attesi) throw new Error(`workflow ${s.id}: trigger cambiati fra la lettura e la scrittura`);
      },
    });
  }
  try {
    if (s.id) await onId?.(s.id);
    await eseguiPiano(piano, s, { onStage, onId });
    const { doc, trigger } = await chiudi(s, { doc: true, trigger: true });
    const nonOsservati = [...sync.nonOsservati, ...s.triggerNonOsservati];
    if (w.triggers.length) avvisaEstranei(sync.estranei, nonOsservati);
    if (w.folderName && doc.parentId !== parentId) throw new Error(`workflow ${w.name}: parentId non conforme`);
    const back = provaDa(s.id, doc, trigger);
    return {
      back,
      // Non lancia: il cleanup cancellerebbe un creato che una persona ha appena salvato.
      toccatoDaAltri: back.version !== s.versioneAttesa,
      save: { templates, autoSave: s.esiti.autoSave, commit: s.esiti.commit ?? null, validate: s.esiti.validate ?? null },
      triggerCreati: s.triggerCreati,
      estranei: w.triggers.length ? sync.estranei : [],
      triggerNonOsservati: w.triggers.length ? nonOsservati : [],
      validateHaCambiatoIlWorkflow: s.improntaPrimaDelValidate === null ? null : s.improntaPrimaDelValidate !== back.impronta,
    };
  } catch (error) {
    let failure = error;
    const creato = idCreatoDa(s.tentativo);
    if (creato && !ledger && !error.toccatoDaAltri) {
      try {
        await cancellaCreato(s.tentativo);
        failure.cleanedUp = true;
      } catch (cleanupError) {
        failure = new Error(`${error.message || error}; cleanup workflow ${creato} fallito: ${cleanupError.message || cleanupError}`);
      }
    }
    if (s.id) failure.workflowId = s.id;
    throw failure;
  }
}

/*
 * Campi del documento che la rinomina non rimanda: identita' e date le scrive il
 * server, e la UI stessa non li usa per decidere niente.
 */
const CAMPI_NON_RIMANDATI = ['_id', '__v', 'createdAt', 'updatedAt'];
/*
 * Campi che il salvataggio cambia per costruzione: il nome (e' lo scopo), la
 * version (ogni PUT la incrementa), chi e quando, e i puntatori al blob su Firebase
 * che l'auto-save riscrive a ogni giro. Tutto il resto deve rileggersi uguale.
 */
const CAMPI_CHE_CAMBIANO = new Set([
  'name', 'version', 'updatedAt', 'updatedBy', 'filePath', 'fileUrl',
  'autoSaveSessionId', 'triggersFilePath', 'workflowData', 'templates',
]);
const vuotoEquivalente = (v) => (v === undefined || v === null || v === '' ? null : v);

/**
 * Allinea un workflow in draft scritto da altri (la lane Ask AI) a cio' che la pipeline
 * promette: il nome richiesto (il builder lo ignora, 1 su 18 il 22/09/2026) e le spunte di
 * IMPOSTAZIONI_WORKFLOW. Passi, trigger e ogni altra impostazione restano come li ha
 * lasciati chi l'ha scritto.
 *
 * Come la UI: si parte dal documento riletto INTERO, perche' il `PUT` sostituisce
 * il documento (knowledge/endpoint/salvataggio.md §2.2) e un corpo parziale azzera
 * cio' che non porta. Poi il ciclo di `saveWorkflow()`: `PUT`, version riletta,
 * `auto-save`, `commit-auto-save`, `validate-workflows`, rilettura.
 *
 * La rilettura e' la prova: nome nuovo, stessi id di passi e trigger, e ogni altro
 * campo di primo livello uguale a prima (parentId, permission, dataVersion, ...).
 * Il validatore non deve peggiorare: un workflow gia' invalido prima della rinomina
 * resta un difetto del builder, non della rinomina, e lo si riporta.
 *
 * `chiama` ha la firma di `ghl()`: i test passano un finto server.
 */
export async function allineaWorkflowCon(chiama, workflowId, name, { location, user, beforeWrite } = {}) {
  const id = assertWorkflowId(workflowId);
  if (!String(name ?? '').trim()) throw new Error(`rinomina ${id}: nome vuoto`);
  const leggi = () => leggiDocumento(chiama, location, id);
  const trigger = async () => {
    const lista = await leggiTrigger(chiama, location, id);
    return lista.map((t) => t.id).filter(Boolean).sort().join(',');
  };
  // Il corpo di ogni scrittura e' il documento letto nella sua attesa, col solo nome
  // cambiato. Prima del PUT version e passi devono essere quelli letti qui; dopo, la
  // version quella che il PUT ha prodotto (il server riscrive i passi a modo suo).
  const valida = async () => classificaValidate(await chiama('POST', `/workflow/${location}/${id}/validate-workflows`, {
    leggi: { doc: true }, corpo: ({ doc }) => doc, raw: true, attendiLista: true, beforeWrite,
  }));

  const validoPrima = await valida();
  const wf = await leggi();
  const templates = wf.workflowData?.templates || wf.templates || [];
  const triggerPrima = await trigger();
  const rinominato = (doc, { version, passi = false }) => {
    if (doc.version !== version) {
      throw new Error(`rinomina ${id}: version diversa da quella attesa (${version} -> ${doc.version}), nessuna scrittura`);
    }
    if (passi && JSON.stringify(doc.workflowData?.templates || doc.templates || []) !== JSON.stringify(templates)) {
      throw new Error(`rinomina ${id}: template diversi da quelli letti alla version ${version}, nessuna scrittura`);
    }
    const documento = { ...doc };
    for (const k of CAMPI_NON_RIMANDATI) delete documento[k];
    return { ...documento, name, ...IMPOSTAZIONI_WORKFLOW, status: 'draft', updatedBy: user, workflowData: { ...(doc.workflowData || {}), templates } };
  };

  await chiama('PUT', `/workflow/${location}/${id}`, {
    leggi: { doc: true }, corpo: ({ doc }) => rinominato(doc, { version: wf.version, passi: true }), beforeWrite,
  });

  const autoSave = classificaAutoSave(await chiama('PUT', `/workflow/${location}/${id}/auto-save`, {
    leggi: { doc: true }, corpo: ({ doc }) => rinominato(doc, { version: wf.version + 1 }), raw: true, beforeWrite,
  }));
  if (!autoSave.ok && !autoSave.expected) {
    throw new Error(`auto-save rifiutato nella rinomina di ${id}: ${autoSave.status} ${autoSave.message}`);
  }
  let commit = null;
  if (autoSave.ok) {
    commit = classificaCommit(await chiama('POST', `/workflow/${location}/${id}/commit-auto-save`, {
      leggi: { doc: true },
      corpo: (oss) => ({ userId: user, workflowId: id, locationId: location, version: oss.doc.version, autoSaveSessionId: uid() }),
      raw: true,
      beforeWrite,
    }));
    if (!commit.ok) throw new Error(`commit-auto-save rifiutato nella rinomina di ${id}: ${commit.status} ${commit.message}`);
  }
  const validoDopo = await valida();

  const after = await leggi();
  if (after.name !== name) {
    throw new Error(`rinomina ${id} non applicata: atteso "${name}", letto "${after.name}"`);
  }
  const passiPrima = templates.map((t) => t.id).join(',');
  const passiDopo = (after.workflowData?.templates || after.templates || []).map((t) => t.id).join(',');
  if (passiPrima !== passiDopo) {
    throw new Error(`rinomina ${id}: i passi sono cambiati (${templates.length} prima, ${(after.workflowData?.templates || []).length} dopo)`);
  }
  if (triggerPrima !== await trigger()) throw new Error(`rinomina ${id}: i trigger sono cambiati`);
  const spente = impostazioniDifformi(after);
  if (spente.length) throw new Error(`rinomina ${id}: impostazioni non applicate alla rilettura: ${spente.join(', ')}`);
  const cambiati = Object.keys(wf)
    .filter((k) => !CAMPI_CHE_CAMBIANO.has(k) && !CAMPI_NON_RIMANDATI.includes(k) && !Object.hasOwn(IMPOSTAZIONI_WORKFLOW, k))
    .filter((k) => JSON.stringify(vuotoEquivalente(after[k])) !== JSON.stringify(vuotoEquivalente(wf[k])));
  if (cambiati.length) {
    throw new Error(`rinomina ${id}: campi cambiati alla rilettura: ${cambiati.join(', ')}`);
  }
  if (validoPrima.ok && !validoDopo.ok) {
    throw new Error(`rinomina ${id}: validate-workflows non superato dopo la rinomina: ${validoDopo.message || 'valid=true non restituito'}`);
  }
  return {
    id, name: after.name, version: after.version, autoSave, commit,
    impostazioniCambiate: impostazioniDifformi(wf),
    validoPrima: validoPrima.ok, validoDopo: validoDopo.ok,
    ...(validoDopo.ok ? {} : { validateMessaggio: validoDopo.message }),
  };
}

// Le letture vanno a ghl(), le scritture a muta(), che rilegge da se' lista, membership e,
// se il chiamante passa `corpo(oss)`, il documento da cui prende la version. La rinomina
// scrive solo workflow del builder: ogni sua scrittura porta la prova `builder`.
const chiamaConMuta = (workflowId) => async (method, path, opzioni = {}) => (method === 'GET'
  ? ghl(method, path, opzioni)
  : (await muta({
    metodo: method, path, workflowId, leggi: opzioni.leggi, attendiLista: true, [PROVA_BUILDER]: true,
    corpo: opzioni.corpo ?? (() => opzioni.body), raw: opzioni.raw, beforeWrite: opzioni.beforeWrite,
  })).risposta);

export const allineaWorkflow = (workflowId, name, { beforeWrite } = {}) => allineaWorkflowCon(chiamaConMuta(workflowId), workflowId, name, {
  location: L, user: USER, beforeWrite,
});
