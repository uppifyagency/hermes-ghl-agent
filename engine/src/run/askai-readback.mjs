import { difettoIdentitaWorkflow, difettoLegameTrigger } from '../ghl/workflow-identity.mjs';
import { CHIAVI_IMPOSTAZIONI } from '../ghl/impostazioni-workflow.mjs';

// Both callers use canonical location-scoped document/trigger readers. The bound
// location below describes that request, NOT a server or principal attestation.
export function adattaReadbackAskai(id, locationId, doc, row, back, rawTriggers = back.triggers) {
  const unsafeTriggers = triggers => difettoLegameTrigger(id, triggers, locationId)
    || !Array.isArray(triggers) || triggers.some(trigger => !trigger || trigger.active !== false
      || trigger.deleted === true || (trigger.status != null && trigger.status !== 'draft'));
  const contrary = [doc, row, back].some(value => value && (
    difettoIdentitaWorkflow(id, value, locationId)
    || value.deleted === true || (value.type != null && value.type !== 'workflow')
    || (value.status != null && value.status !== 'draft')))
    || !row || row.status !== 'draft'
    || unsafeTriggers(rawTriggers) || unsafeTriggers(back.triggers);
  return { ...back, name: doc.name, parentId: doc.parentId ?? null, version: doc.version,
    listParentId: row?.parentId ?? null, status: contrary ? null : 'draft',
    locationId: contrary ? null : locationId, scopeBinding: 'canonical-location-request-v1',
    templates: doc.workflowData?.templates ?? doc.templates ?? [],
    settings: Object.fromEntries(CHIAVI_IMPOSTAZIONI
      .filter(key => doc[key] !== undefined).map(key => [key, doc[key]])) };
}
