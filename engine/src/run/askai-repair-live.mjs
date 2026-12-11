import { saveBuilderPayload } from '../ghl/wf.mjs';
import {
  autoSaveValidationErrors,
  repairKnownValidationErrors,
} from './askai-repair.mjs';

const parseBody = (value) => {
  try { return JSON.parse(String(value ?? '')); } catch { return null; }
};

// I log di rete possono contenere il messaggio completo del backend, incluso
// un fileUrl temporaneo. Nel referto basta la classificazione dell'esito.
const receipt = (value) => value && {
  ok: Boolean(value.ok),
  status: value.status ?? null,
  kind: value.kind ?? null,
};

function autoSaveRequest(workflowId, traffico) {
  const escaped = String(workflowId).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const path = new RegExp(`/workflow/[^/]+/${escaped}/auto-save(?:$|[/?])`, 'i');
  return [...(traffico || [])].reverse().find((row) => row?.f === 'req'
    && row?.m === 'PUT' && path.test(String(row.u || '')));
}

/**
 * Ripara un rifiuto auto-save solo quando ogni errore e' coperto dalla tabella
 * provata. Il payload da correggere e' quello catturato dalla richiesta della UI,
 * non una ricostruzione inventata dal log o dal prompt.
 */
export async function repairAskAiValidation(workflowId, traffico, { save = saveBuilderPayload, beforeWrite } = {}) {
  const errors = autoSaveValidationErrors(traffico);
  if (!errors.length) return { applied: false, closed: false, reason: 'nessun errore strutturato auto-save' };
  const request = autoSaveRequest(workflowId, traffico);
  const payload = parseBody(request?.b);
  const templates = payload?.workflowData?.templates;
  if (!payload || !Array.isArray(templates)) {
    return { applied: false, closed: false, errors, reason: 'payload auto-save non catturato o senza templates' };
  }

  const repair = repairKnownValidationErrors(templates, errors);
  if (!repair.changed) {
    return {
      applied: false,
      closed: false,
      errors,
      repairs: repair.repairs,
      unresolved: repair.unresolved,
      reason: repair.unresolved.length ? 'errore auto-save senza riparazione provata' : 'nessun campo modificabile trovato',
    };
  }

  try {
    const saved = await save(workflowId, {
      ...payload,
      workflowData: { ...(payload.workflowData || {}), templates: repair.templates },
    }, { beforeWrite });
    return {
      applied: true,
      closed: Boolean(saved.validate?.ok && saved.readback?.steps > 0),
      errors,
      repairs: repair.repairs,
      unresolved: repair.unresolved,
      autoSave: receipt(saved.autoSave),
      commit: receipt(saved.commit),
      validate: saved.validate,
      readback: saved.readback,
    };
  } catch (error) {
    if (error.askaiCause) throw error;
    return {
      applied: false,
      closed: false,
      errors,
      repairs: repair.repairs,
      unresolved: repair.unresolved,
      reason: `salvataggio della riparazione fallito: ${String(error?.message || error).slice(0, 400)}`,
    };
  }
}
