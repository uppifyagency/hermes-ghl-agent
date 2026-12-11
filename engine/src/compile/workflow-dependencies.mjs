import { layoutEntry, legacyFinalName, resolveWorkflowIdentity } from '../run/workflow-layout.mjs';
const normalize = value => String(value ?? '').trim().toLowerCase();

function references(value, out = [], path = '') {
  if (!value || typeof value !== 'object') return out;
  if (value.type === 'add_to_workflow' && typeof value.workflow === 'string') {
    out.push({ kind: 'add', target: value.workflow.trim(), path, allowPublished: value.allowPublished === true });
  }
  // remove_from_workflow nomina workflow come add_to_workflow: il destinatario deve
  // esistere (e avere un id) prima che il passo si possa compilare. Non rimette
  // nessuno in un workflow, quindi non conta per i cicli di esecuzione.
  if (value.type === 'remove_from_workflow' && Array.isArray(value.workflowIds)) {
    value.workflowIds.forEach((target, index) => {
      if (typeof target === 'string' && target.trim()) out.push({ kind: 'remove', target: target.trim(), path: `${path}/workflowIds/${index}` });
    });
  }
  for (const [key, child] of Object.entries(value)) {
    if (child && typeof child === 'object') references(child, out, `${path}/${key}`);
  }
  return out;
}

function exitGuard(branch) {
  if (!branch || typeof branch !== 'object') return false;
  // Un ramo in OR non e' mai stato visto scattare, e gli basta una condizione: non vale come guardia.
  if (branch.match === 'any') return false;
  if (typeof branch.hasTag === 'string' && branch.hasTag.trim()) return true;
  if (typeof branch.notHasTag === 'string' && branch.notHasTag.trim()) return true;
  return Array.isArray(branch.conditions) && branch.conditions.length > 0
    && branch.conditions.every(condition => condition && typeof condition === 'object'
      && [undefined, '=', '==', '!='].includes(condition.operator)
      && ((typeof condition.pipeline === 'string' && condition.pipeline.trim()
        && typeof condition.stage === 'string' && condition.stage.trim())
        || ['open', 'won', 'lost'].includes(condition.opportunityStatus)
        || (typeof condition.tag === 'string' && condition.tag.trim())
        || (typeof condition.notTag === 'string' && condition.notTag.trim())));
}

export function workflowExecutionCycleErrors(spec, plan = planWorkflowDependencies(spec)) {
  const errors = [];
  for (const members of plan.cycles) {
    const memberSet = new Set(members);
    for (const name of members) {
      const node = plan.nodes.find(value => value.name === name);
      const workflow = spec.workflows.find(value => value.name === node.logicalName);
      const paths = new Map();
      let unsupportedControlFlow = false;
      function walk(steps, path = '', waited = false, guarded = false) {
        if (!Array.isArray(steps)) return;
        for (const [index, step] of steps.entries()) {
          if (!step || typeof step !== 'object') continue;
          const stepPath = `${path}/${index}`;
          if (step.type === 'wait') {
            waited ||= Number.isInteger(step.value) && step.value > 0
              && ['minutes', 'hours', 'days'].includes(step.unit)
              && !step.appointment && !step.overdue && !step.date && !step.until && !step.opportunityDate;
            guarded = false;
          } else if (['goto', 'goal', 'workflow_goal'].includes(step.type)) {
            unsupportedControlFlow = true;
          } else if (step.type === 'if_else' && Array.isArray(step.branches)) {
            step.branches.forEach((branch, branchIndex) => walk(branch?.steps,
              `${stepPath}/branches/${branchIndex}/steps`, waited, exitGuard(branch)));
          } else if (step.type === 'add_to_workflow') {
            paths.set(stepPath, { waited, guarded });
          } else if (['update_opportunity', 'add_contact_tag', 'remove_contact_tag'].includes(step.type)) {
            guarded = false;
          }
        }
      }
      walk(workflow.steps);
      for (const reference of node.dependencies.filter(value => value.kind === 'add' && memberSet.has(value.target))) {
        const proof = paths.get(reference.path);
        if (unsupportedControlFlow || !proof?.waited || !proof?.guarded) errors.push({ name, target: reference.target,
          path: reference.path, code: 'execution_cycle_unsafe',
          error: `Execution cycle ${name} -> ${reference.target} requires a positive wait and a current exit guard on the re-enrollment path.` });
      }
    }
  }
  return errors;
}

export function planWorkflowDependencies(spec, { run = spec?.run, workflowLayout = null } = {}) {
  if (!run || !Array.isArray(spec?.workflows)) throw new Error('workflow dependencies require run and workflows');
  const prefix = `[${run}] `;
  const finalName = w => workflowLayout ? layoutEntry(workflowLayout,w.name).finalName : legacyFinalName(run,w.name,prefix);
  const byName = new Map();
  for (const workflow of spec.workflows) {
    if (!workflow?.name?.trim()) throw new Error('workflow name missing');
    const key = normalize(workflow.name);
    if (byName.has(key)) throw new Error(`ambiguous workflow name: ${workflow.name}`);
    byName.set(key, finalName(workflow));
  }
  const nodes = spec.workflows.map(workflow => {
    const dependencies = [], externalReferences = [];
    for (const ref of references(workflow.steps)) {
      const target = (workflowLayout && resolveWorkflowIdentity(workflowLayout,ref.target)?.finalName) || byName.get(normalize(ref.target))
        || [...byName.values()].find(name => normalize(name) === normalize(ref.target));
      if (target) dependencies.push({ ...ref, target });
      else externalReferences.push(ref);
    }
    return { name: finalName(workflow), logicalName: workflow.name, dependencies, externalReferences };
  });
  const byId = new Map(nodes.map(node => [node.name, node]));
  const indices = new Map(), low = new Map(), stack = [], stacked = new Set(), components = [];
  let index = 0;
  function visit(name) {
    indices.set(name, index); low.set(name, index++); stack.push(name); stacked.add(name);
    for (const { target } of byId.get(name).dependencies.filter(ref => ref.kind === 'add')) {
      if (!indices.has(target)) { visit(target); low.set(name, Math.min(low.get(name), low.get(target))); }
      else if (stacked.has(target)) low.set(name, Math.min(low.get(name), indices.get(target)));
    }
    if (low.get(name) === indices.get(name)) {
      const component = [];
      let member;
      do { member = stack.pop(); stacked.delete(member); component.push(member); } while (member !== name);
      components.push(component);
    }
  }
  for (const node of nodes) if (!indices.has(node.name)) visit(node.name);
  const cycles = components.filter(component => component.length > 1
    || byId.get(component[0]).dependencies.some(ref => ref.kind === 'add' && ref.target === component[0]));
  const cycleFacts = cycles.map(members => ({ members, executionSafety: 'requires_source_review',
    workflows: members.map(name => {
      const workflow = spec.workflows.find(value => finalName(value) === name);
      const kinds = [];
      function walk(value) {
        if (!value || typeof value !== 'object') return;
        if (typeof value.type === 'string') kinds.push(value.type);
        for (const child of Object.values(value)) if (child && typeof child === 'object') walk(child);
      }
      walk(workflow.steps);
      return { name, hasWait: kinds.includes('wait'), hasConditional: kinds.includes('if_else'),
        sourceSection: workflow.source_section ?? null, sourceDoc: spec.source_doc ?? null };
    }) }));
  return { nodes, components, cycles, cycleFacts };
}

/**
 * I workflow di questo spec che un altro workflow nomina (add_to_workflow,
 * remove_from_workflow) e che sul server non ci sono ancora. Il runner li riserva
 * (guscio vuoto, nome con prefisso, draft, ricevuta nel ledger) PRIMA di compilare,
 * cosi' il passo che li nomina si compila con un id letto e non resta fuori dalla
 * prima run. Solo coppie in cui destinatario e chiamante si compilano: riservare il
 * destinatario di un workflow comunque bloccato lascerebbe un guscio vuoto inutile.
 *
 * `applicable` e `liveNames` sono nomi gia' prefissati.
 */
export function siblingReservationTargets(spec, { applicable, liveNames, workflowLayout }) {
  const plan = planWorkflowDependencies(spec, {workflowLayout});
  const live = new Set([...liveNames].map(normalize));
  const ok = new Set([...applicable].map(normalize));
  const targets = new Set();
  for (const node of plan.nodes) {
    if (!ok.has(normalize(node.name))) continue;
    for (const ref of node.dependencies) {
      if (!live.has(normalize(ref.target)) && ok.has(normalize(ref.target))) targets.add(ref.target);
    }
  }
  return plan.nodes.map(node => node.name).filter(name => targets.has(name));
}
