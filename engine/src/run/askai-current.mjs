import { isDeepStrictEqual } from 'node:util';
import { difettoLegameTrigger } from '../ghl/workflow-identity.mjs';

// JSON receipts omit undefined object keys; do not equate null or missing content.
const triggerContent = value => Array.isArray(value) ? value.map(triggerContent)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)
      .map(([key, v]) => [key, triggerContent(v)])) : value;

// Called only at a generation/protocol assessment boundary, not on a current read.
export function registraGenerazione(row, source, evidence = null) {
  return { ...row, generationOutcome: { schema: 1, workflowId: row.id ?? null,
    outcome: row.ok === true ? 'complete' : 'incomplete', source, evidence,
    esito: row.esito ?? (row.ok ? 'ok' : 'incompleto'), causa: row.causa ?? null, errore: row.errore ?? null } };
}

export function conservaGenerazione(row) {
  if (row.generationOutcome?.schema === 1 && row.generationOutcome.workflowId === (row.id ?? null)) return row;
  // A serialized eligibility flag is not protocol provenance, even when no
  // previous current-read failure was recorded. Only assessment boundaries mint it.
  return { ...row, generationOutcome: { schema: 1, workflowId: row.id ?? null,
    outcome: 'unproved', source: 'legacy-provenance-missing', esito: 'incompleto',
    causa: 'generazione-non-provata', errore: 'provenienza della generazione assente: serve rivalutazione del protocollo' } };
}

/** A receipt proves a past generation, never the present CRM state. */
export async function verificaAskaiCorrente(row, { locationId, readHistorical, readCurrent }) {
  row = conservaGenerazione(row);
  if (!row.id) return { ...row, ok: false, esito: 'incompleto', causa: 'prova-corrente-assente',
    errore: 'nessun ID provato', currentProof: { verified: false, reason: 'nessun ID provato' } };
  try {
    const old = await readHistorical(row);
    const fresh = await readCurrent(row.id);
    if (!old || !fresh || fresh.id !== row.id || fresh.locationId !== locationId
      || old.id !== row.id || old.locationId !== locationId || old.status !== 'draft' || fresh.status !== 'draft'
      || !Array.isArray(fresh.templates) || !Array.isArray(fresh.triggers)
      || fresh.triggers.some(trigger => !trigger || trigger.active !== false || trigger.deleted === true
        || (trigger.status != null && trigger.status !== 'draft'))) throw new Error('esistenza, location o draft corrente non provati');
    const binding = difettoLegameTrigger(row.id, fresh.triggers, locationId);
    if (binding) throw new Error(binding);
    // provaDa's canonical raw-content fingerprint includes filters even in older
    // receipts whose display projection omitted them. Without it, nonempty legacy
    // projections cannot prove the governed trigger content was unchanged.
    if (fresh.triggers.length || old.impronta !== undefined || fresh.impronta !== undefined) {
      if (!/^[a-f0-9]{32}$/.test(old.impronta ?? '') || !/^[a-f0-9]{32}$/.test(fresh.impronta ?? '')
        || old.impronta !== fresh.impronta) throw new Error('impronta contenuto corrente non provata');
    }
    for (const key of ['name', 'templates', 'triggers', 'settings', 'parentId', 'listParentId']) {
      const historical = key === 'triggers' ? triggerContent(old[key]) : old[key];
      const current = key === 'triggers' ? triggerContent(fresh[key]) : fresh[key];
      if (!Object.hasOwn(old, key) || !Object.hasOwn(fresh, key) || historical === undefined || current === undefined
        || !isDeepStrictEqual(historical, current)) {
        throw new Error(`contenuto corrente non provato: ${key}`);
      }
    }
    const generation = row.generationOutcome;
    const eligible = generation.outcome === 'complete' && (row.steps == null || row.steps > 0)
      && (!row.richiedeTrigger || fresh.triggers.length > 0);
    const reason = generation.outcome !== 'complete' ? generation
        : row.richiedeTrigger && !fresh.triggers.length ? { causa: 'senza-trigger', errore: 'passi presenti ma trigger richiesto assente' }
          : { causa: 'nessun-passo', errore: 'nessun passo materializzato' };
    return { ...row, ok: eligible, esito: eligible ? 'ok' : 'incompleto',
      causa: eligible ? null : reason.causa ?? 'generazione-non-provata',
      errore: eligible ? null : reason.errore ?? 'generazione o requisiti non completati',
      status: 'draft', currentProof: { verified: true, at: new Date().toISOString() } };
  } catch (error) {
    return { ...row, ok: false, esito: 'incompleto', causa: 'prova-corrente-assente',
      errore: `Prova storica soltanto: ${error.message}`, currentProof: { verified: false, reason: error.message } };
  }
}
