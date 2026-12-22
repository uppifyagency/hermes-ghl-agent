import { campiUtm, nomeUtm } from '../setup/utm.mjs';
import { layoutEntry, legacyFinalName } from './workflow-layout.mjs';
import { createHash } from 'node:crypto';

const norm = (value) => String(value ?? '').trim().toLowerCase();
const nameOf = (value) => typeof value === 'string' ? value : value?.name;

export function previewSetupInventory(spec, live, { workflowLayout = null } = {}) {
  const inventory = structuredClone(live);
  const plannedResources = [];
  const plannedId = (kind, name, parent = '') => {
    const id = 'planned:' + kind + ':' + createHash('sha256').update(parent + '/' + norm(name)).digest('hex').slice(0, 16);
    plannedResources.push({ kind, name, parent: parent || null, id, status: 'planned_not_created' });
    return id;
  };
  const add = (key, kind, wanted) => {
    inventory[key] ??= [];
    for (const value of wanted || []) {
      const name = nameOf(value);
      if (!name) continue;
      const model = key === 'customFields' ? value.model : '';
      if (inventory[key].some(row => norm(row.name) === norm(name) && (!model || (row.model || 'contact') === model))) continue;
      inventory[key].push({ ...(typeof value === 'object' ? value : {}), name,
        id: plannedId(kind, name, model), previewOnly: true });
    }
  };
  const setup = spec.setup || {};
  add('pipelines', 'pipeline', (setup.pipelines || []).map((p) => ({ ...p, stages: [] })));
  for (const wanted of setup.pipelines || []) {
    const pipeline = inventory.pipelines.find((p) => norm(p.name) === norm(wanted.name));
    if (!pipeline) continue;
    pipeline.stages ??= [];
    for (const value of wanted.stages || []) {
      const name = nameOf(value);
      if (!name || pipeline.stages.some((s) => norm(s.name) === norm(name))) continue;
      pipeline.stages.push({ name, id: plannedId('stage', name, wanted.name), previewOnly: true });
    }
  }
  inventory.tags ??= [];
  for (const value of setup.tags || []) {
    const name = nameOf(value);
    if (!name || inventory.tags.some((tag) => norm(tag) === norm(name))) continue;
    inventory.tags.push(name);
    plannedId('tag', name);
  }
  const dichiarati = setup.custom_fields || [];
  const utm = campiUtm(dichiarati, inventory.customFields || []);
  add('customFields', 'custom_field', dichiarati.filter(f => !nomeUtm(f)).map(f => ({ model: 'contact', ...f })));
  for (const field of utm.daCreare) {
    const model = field.model || 'contact';
    inventory.customFields.push({ ...field, model, previewOnly: true, id: plannedId('custom_field', field.name, model) });
  }
  add('lostReasons', 'lost_reason', setup.lost_reasons);
  add('calendars', 'calendar', setup.calendars);
  add('forms', 'form', setup.forms);
  add('customValues', 'custom_value', setup.custom_values);
  // I workflow dello spec che la run creera': un passo che li nomina (add_to_workflow,
  // remove_from_workflow) nel dry-run si risolve a un id `planned:workflow:`. Non sono
  // asset di setup, quindi non entrano in plannedResources; in --apply il runner li
  // riserva davvero prima di compilare.
  inventory.workflowsPublic ??= [];
  const prefix = spec.run ? `[${spec.run}] ` : '';
  for (const workflow of spec.workflows || []) {
    const name = typeof workflow?.name === 'string' && workflow.name.trim() ? (workflowLayout ? layoutEntry(workflowLayout,workflow.name).finalName : legacyFinalName(spec.run,workflow.name.trim(),prefix)) : null;
    if (!name || inventory.workflowsPublic.some((row) => norm(row.name) === norm(name))) continue;
    const id = 'planned:workflow:' + createHash('sha256').update('/' + norm(name)).digest('hex').slice(0, 16);
    inventory.workflowsPublic.push({ name, id, status: 'draft', previewOnly: true });
  }
  return { inventory, plannedResources };
}
