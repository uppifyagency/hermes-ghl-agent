import {voceAzione as azione} from '../compile/registro.mjs';
import {planWorkflowDependencies} from '../compile/workflow-dependencies.mjs';
import {SEMANTIC_CAUSES} from '../run/source-residuals.mjs';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const digestValue = value => /^[a-f0-9]{64}$/i.test(value ?? '');
const deny = message => { throw new Error('review semantica: ' + message); };
const safeKey = key => !['__proto__', 'constructor', 'prototype'].includes(key);
const clone = value => structuredClone(value);
const items = spec => [...(spec.workflows ?? []), ...(spec.askai_reserve ?? [])];

// Identita', fonte o contratto sconosciuti: non sono decisioni per requisito e fermano tutto lo
// spec, anche nella review di una correzione.
export class GlobalIssues extends Error {
  constructor(issues) { super('review semantica: globalIssues non vuoti'); this.name = 'GlobalIssues'; this.issues = issues; }
}

// La sola versione del contratto per requisito: revisore, fusione, piano e ogni rilettura la leggono da qui.
export const SEMANTIC_REVIEW_VERSION = 3;

// La frase che Slack mostra per un requisito bloccato. Non decide niente: assente, malformata o su
// un requisito approvato si scarta, e la voce resta senza frase. Troppo lunga si taglia.
export const IN_BREVE_MAX = 160;
const inBreve = row => row.decision === 'blocked' && text(row.inBreve) ? { inBreve: [...row.inBreve.trim()].slice(0, IN_BREVE_MAX).join('').trimEnd() } : {};

export function validateSemanticReview(review, digest, context = null) {
  if (review?.version === SEMANTIC_REVIEW_VERSION) {
    if (!context) deny('la review per requisito richiede semanticExecutionPlan con contesto completo');
    return semanticExecutionPlan({ ...context, review, digest });
  }
  if (![undefined, 1].includes(review?.version)) deny('versione sconosciuta');
  if (!review || review.specSha256 !== digest) throw new Error('review non legata allo spec attuale');
  const valid = Array.isArray(review.issues) && review.issues.every(issue => object(issue)
    && ['blocking', 'note'].includes(issue.severity) && text(issue.reason) && text(issue.sourceLines));
  if (review.approved !== true || !valid || review.issues.some(issue => issue.severity === 'blocking')) {
    throw new Error('review semantica bloccante o malformata');
  }
}

function assetRefs(spec) {
  if (spec.setup !== undefined && !object(spec.setup)) deny('setup non valido');
  return Object.entries(spec.setup ?? {}).flatMap(([key, value]) => {
    if (!safeKey(key) || !/^[a-zA-Z0-9_-]+$/.test(key)) deny('chiave setup non valida');
    return Array.isArray(value) ? value.map((_, i) => '/setup/' + key + '/' + i) : ['/setup/' + key];
  });
}

const OPPORTUNITY_WRITES = ['update_opportunity', 'internal_create_opportunity', 'create_opportunity'];
const stageOf = value => text(value?.pipeline) && text(value?.stage) ? value.pipeline.trim() + ' > ' + value.stage.trim() : null;

function emittedStages(workflow) {
  const emits = new Set();
  const walk = value => {
    if (Array.isArray(value)) { value.forEach(walk); return; }
    if (!object(value)) return;
    const type = azione(value.type)?.spec ?? value.type;
    if (OPPORTUNITY_WRITES.includes(type) && stageOf(value)) emits.add(stageOf(value));
    Object.values(value).forEach(walk);
  };
  walk(workflow.steps ?? []);
  return emits;
}

// Chi chiama chi fra i workflow dello spec, risolto dal compilatore (planWorkflowDependencies):
// un nome che il compilatore lega a un fratello, con maiuscole, spazi o prefisso della run
// diversi, e' una chiamata anche qui. La riserva Ask AI sta nello stesso elenco di nomi.
function siblingCalls(all, run) {
  const nodes = planWorkflowDependencies({ run, workflows: all }).nodes;
  const logical = new Map(nodes.map(node => [node.name, node.logicalName]));
  return new Map(nodes.map(node => [node.logicalName, new Set(node.dependencies.map(dep => logical.get(dep.target)))]));
}

function ledgerOwners(spec, all, requirements) {
  const owners = new Map(all.map(w => [w.name, new Set()]));
  for (const item of spec.authoring_progress.items) {
    if (item.kind !== 'requirement') continue;
    if (!requirements.has(item.id)) deny('requirement senza decisione: ' + item.id);
    for (const ref of item.refs ?? []) {
      const match = /^\/(workflows|askai_reserve)\/(0|[1-9][0-9]*)(?:\/|$)/.exec(ref);
      if (!match) continue;
      const workflow = spec[match[1]]?.[Number(match[2])];
      if (!workflow) deny('ref ledger fuori range: ' + ref);
      owners.get(workflow.name).add(item.id);
    }
  }
  return owners;
}

export function semanticExecutionPlan({ spec, review, digest, sourceSha256, client, run, locationId, sourceLineCount }) {
  if (!object(spec) || !Array.isArray(spec.workflows) || (spec.askai_reserve !== undefined && !Array.isArray(spec.askai_reserve))) deny('spec workflow malformati');
  const all = items(spec), names = all.map(w => w?.name);
  if (!names.every(text) || new Set(names).size !== names.length) deny('nomi workflow mancanti o duplicati');
  const setupRefs = assetRefs(spec);
  if (review?.version !== SEMANTIC_REVIEW_VERSION) {
    validateSemanticReview(review, digest);
    return { approved: names, blocked: [], residuals: [], couplings: [], setupRefs, partial: false };
  }
  if (!digestValue(digest) || review.specSha256 !== digest) deny('spec hash non attuale');
  const source = sourceSha256 ?? spec.source_sha256;
  if (!digestValue(source) || review.sourceSha256 !== source || (spec.source_sha256 && spec.source_sha256 !== source)) deny('source hash non attuale');
  if (!object(review.binding) || ![client, run, locationId].every(text)
    || review.binding.client !== client || review.binding.run !== run || review.binding.locationId !== locationId
    || (spec.run && spec.run !== run)) deny('binding client/run/location non attuale');
  if (!Array.isArray(review.globalIssues)) deny('globalIssues non validi');
  if (review.globalIssues.length) throw new GlobalIssues(review.globalIssues);
  if (!Array.isArray(review.requirements)) deny('requirements obbligatori');
  if (!Array.isArray(spec.authoring_progress?.items)) deny('review per requisito senza ledger authoring_progress');
  const requirements = new Map();
  for (const row of review.requirements) {
    if (!object(row) || !text(row.id) || requirements.has(row.id) || !text(row.reason)
      || !['approved', 'blocked'].includes(row.decision) || !Array.isArray(row.sourceLines) || row.sourceLines.length !== 2
      || !row.sourceLines.every(Number.isSafeInteger) || row.sourceLines[0] < 1 || row.sourceLines[1] < row.sourceLines[0]) deny('requirement malformato o duplicato');
    if (sourceLineCount !== undefined && row.sourceLines[1] > sourceLineCount) deny('requirement fuori fonte');
    requirements.set(row.id, row);
  }
  const owners = ledgerOwners(spec, all, requirements);
  const calls = siblingCalls(all, run), facts = new Map(all.map(w => [w.name, { calls: calls.get(w.name), emits: emittedStages(w) }]));
  const stopped = new Map();
  for (const [name, ids] of owners) {
    const blockedIds = [...ids].filter(id => requirements.get(id).decision === 'blocked');
    if (blockedIds.length) stopped.set(name, { cause: 'requisito-bloccato', reasons: blockedIds.map(id => id + ': ' + requirements.get(id).reason) });
  }
  for (let changed = true; changed;) {
    changed = false;
    for (const [name, { calls }] of facts) {
      const hit = stopped.has(name) ? [] : [...calls].filter(target => stopped.has(target));
      if (hit.length) { stopped.set(name, { cause: 'chiama-bloccato', reasons: hit.map(target => SEMANTIC_CAUSES['chiama-bloccato'] + ': ' + target) }); changed = true; }
    }
  }
  const approved = names.filter(name => !stopped.has(name));
  const blocked = names.filter(name => stopped.has(name)).map(name => ({ name, requirementIds: [...owners.get(name)], ...stopped.get(name) }));
  const ledgerText = new Map(spec.authoring_progress.items.map(item => [item.id, item.text]));
  const residuals = [];
  for (const [id, row] of requirements) {
    const residual = (cause, reason, workflows = []) => residuals.push({ id, text: ledgerText.get(id) ?? row.reason, reason, source_lines: row.sourceLines,
      disposition: 'semantic-blocked', cause, workflows, ...inBreve(row) });
    const owned = names.filter(name => owners.get(name).has(id));
    if (!ledgerText.has(id)) residual('omesso', row.reason);
    else if (row.decision === 'blocked') residual('requisito-bloccato', row.reason, owned);
    else {
      const callers = owned.filter(name => stopped.get(name)?.cause === 'chiama-bloccato');
      if (callers.length) residual('chiama-bloccato', callers.flatMap(name => stopped.get(name).reasons).join('; '), callers);
      const shared = owned.filter(name => stopped.get(name)?.cause === 'requisito-bloccato');
      if (shared.length) residual('workflow-condiviso', shared.map(name => name + ' fermato da ' + stopped.get(name).reasons.join(', ')).join('; '), shared);
    }
  }
  const couplings = [];
  for (const name of approved) {
    const trigger = all.find(w => w.name === name).trigger;
    const stage = trigger?.kind === 'pipeline_stage_entered' ? stageOf(trigger) : null;
    const emittedBy = stage ? names.filter(other => other !== name && facts.get(other).emits.has(stage)) : [];
    if (emittedBy.length && emittedBy.every(other => stopped.has(other))) couplings.push({ workflow: name, stage, emittedBy });
  }
  return { approved, blocked, residuals, couplings, setupRefs, partial: blocked.length > 0 || residuals.length > 0 };
}

const requirementIds = spec => (spec.authoring_progress?.items ?? []).filter(item => item.kind === 'requirement').map(item => item.id);

// I requisiti che la correzione ha riscritto: frammento con revisione diversa o nuovo. Senza
// frammenti non si puo' dire cosa e' rimasto uguale, e la correzione rivede tutto.
export function changedRequirements(firstSpec, correctedSpec) {
  const before = firstSpec.authoring_progress?.fragments, after = correctedSpec.authoring_progress?.fragments;
  return requirementIds(correctedSpec).filter(id => !before || !after || before[id]?.revision !== after[id]?.revision);
}

// Prima review e review della correzione in un solo documento, legato allo spec corretto. Un
// requisito che la correzione non ha toccato tiene la decisione della prima review; uno riscritto
// prende quella della seconda. Un omesso della prima review resta finche' la seconda non lo
// dichiara coperto.
export function fuseCorrectionReview({ first, correction, firstSpec, correctedSpec, firstReviewSha256 }) {
  if (correction?.version !== SEMANTIC_REVIEW_VERSION || !Array.isArray(correction.requirements)
    || !Array.isArray(correction.globalIssues) || correction.requirements.some(row => !object(row) || !text(row.id))) deny('review di correzione malformata');
  const changed = new Set(changedRequirements(firstSpec, correctedSpec)), ledger = new Set(requirementIds(correctedSpec));
  const reviewed = correction.requirements.filter(row => changed.has(row.id) || !ledger.has(row.id));
  const missing = [...changed].filter(id => !reviewed.some(row => row.id === id));
  if (missing.length) deny('correzione senza decisione per ' + missing.join(', '));
  const reviewedIds = new Set(reviewed.map(row => row.id));
  return { version: SEMANTIC_REVIEW_VERSION, specSha256: correction.specSha256, sourceSha256: correction.sourceSha256, binding: correction.binding,
    globalIssues: correction.globalIssues,
    requirements: [...first.requirements.filter(row => !reviewedIds.has(row.id) && !changed.has(row.id)),
      ...reviewed.filter(row => ledger.has(row.id) || row.decision !== 'approved')],
    correction: { fromSpecSha256: first.specSha256, firstReviewSha256, requirementIds: [...reviewedIds] } };
}

export function constrainPlan(compiled, semantic, layout = null) {
  const result = clone(compiled), finalName = name => layout?.workflows?.find(row => row.logicalName === name)?.finalName ?? name;
  const blocked = new Map(semantic.blocked.map(row => [finalName(row.name), row]));
  const approved = new Set(semantic.approved.map(finalName));
  result.plan = result.plan.filter(row => approved.has(row.name));
  result.workflowResults = (result.workflowResults ?? []).map(row => !approved.has(row.name)
    ? { ...row, applicable: false, outcome: 'semantic-blocked', errors: [...(row.errors ?? []), ...(blocked.get(row.name)?.reasons ?? ['workflow non autorizzato dal piano semantico'])] } : row);
  result.semanticResiduals = clone(semantic.residuals);
  return result;
}
