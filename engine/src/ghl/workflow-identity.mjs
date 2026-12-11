// Identity checks only for workflow documents/rows and their trigger envelopes.
// Never interpret arbitrary nested _id, trigger.id or settings _id as workflow IDs.
// id/_id on workflow documents are supported by run.mjs and SDK/rename fixtures.
export function difettoIdentitaWorkflow(workflowId, doc, locationId) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return `workflow ${workflowId}: documento non leggibile`;
  for (const key of ['id', '_id', 'workflowId', 'workflow_id']) {
    if (doc[key] != null && doc[key] !== workflowId) return `workflow ${workflowId} restituito con ${key} diverso: scrittura bloccata`;
  }
  for (const key of ['locationId', 'location_id']) {
    if (doc[key] != null && doc[key] !== locationId) return `workflow ${workflowId} restituito per location diversa: scrittura bloccata`;
  }
  return null;
}

export function difettoLegameTrigger(workflowId, triggers, locationId) {
  if (!Array.isArray(triggers)) return `workflow ${workflowId}: array trigger non leggibile`;
  for (const trigger of triggers) {
    if (!trigger || typeof trigger !== 'object' || Array.isArray(trigger)) return `workflow ${workflowId}: trigger non leggibile`;
    for (const key of ['workflowId', 'workflow_id']) {
      if (trigger[key] != null && trigger[key] !== workflowId) return `workflow ${workflowId}: trigger legato a workflow diverso (${key})`;
    }
    for (const key of ['locationId', 'location_id']) {
      if (trigger[key] != null && trigger[key] !== locationId) return `workflow ${workflowId}: trigger per location diversa (${key})`;
    }
    for (const action of Array.isArray(trigger.actions) ? trigger.actions : []) {
      if (action?.type !== 'add_to_workflow') continue;
      for (const key of ['workflowId', 'workflow_id']) {
        if (action[key] != null && action[key] !== workflowId) return `workflow ${workflowId}: azione trigger legata a workflow diverso (${key})`;
      }
    }
  }
  return null;
}
