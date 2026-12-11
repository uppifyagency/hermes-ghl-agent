import { layoutEntry, legacyFinalName } from './workflow-layout.mjs';
import { createHash } from 'node:crypto';
import { normalizedCompiledWorkflow } from './spec-revision.mjs';
import { planWorkflowDependencies, workflowExecutionCycleErrors } from '../compile/workflow-dependencies.mjs';

import { sourceResiduals as extractSourceResiduals } from './source-residuals.mjs';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const RECOVERY_POLICY_VERSION = 'workflow-recovery-v1';
const semantic = value => Array.isArray(value) ? value.map(semantic) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).filter(k => !['source_section', 'generated_by', 'authoring_progress'].includes(k)).sort().map(k => [k, semantic(value[k])])) : value;

export const recoveryDesiredHash = workflow => digest(normalizedCompiledWorkflow(semantic(workflow)));

/** `error` e' il testo che il turno legge dal log, o l'errore stesso. */
export function classifyRecoveryFailure(error) {
  // Il codice di erroreProfiloOccupato (src/ghl/profilo-login.mjs), prima delle regole sul testo:
  // il messaggio nomina chi tiene il profilo, che puo' combaciare con una di loro.
  if (error?.code === 'PROFILO_OCCUPATO' || String(error ?? '').includes('PROFILO_OCCUPATO:')) return 'transient';
  if (/PUBBLICATO|published|MODIFICATO|ownership|drift|ambig|binding|non risulta scritto/i.test(error || '')) return 'protected';
  if (/workflow di questo stesso spec.*non esiste|missing.internal.workflow/i.test(error || '')) return 'dependency';
  if (/Branches: Array must contain at most|router.*(?:limit|10|rami)/i.test(error || '')) return 'compiler';
  if (/429|50[0234]|ECONNRESET|ETIMEDOUT|fetch failed|rete/i.test(error || '')) return 'transient';
  return 'unknown';
}

export function recoveryAttemptKey({ name, action, desiredHash, policyVersion = RECOVERY_POLICY_VERSION, errorCode }) {
  return digest({ name, action, desiredHash, policyVersion, errorCode });
}

export function correctiveDue(budget, key, now = Date.now()) {
  const row = budget?.[key];
  if (!row) return true;
  return row.attempts < 2 && (!row.nextEligibleAt || now >= Date.parse(row.nextEligibleAt));
}

export function beginCorrectiveAttempt(budget, key, { now = new Date().toISOString(), delayMs = 300000 } = {}) {
  const prior = budget?.[key];
  if ((prior?.attempts ?? 0) >= 2) throw new Error('corrective budget exhausted for unchanged evidence');
  return { ...budget, [key]: { attempts: (prior?.attempts ?? 0) + 1, lastAttemptAt: now,
    nextEligibleAt: new Date(Date.parse(now) + delayMs).toISOString() } };
}

// Azioni che non scrivono niente: il workflow aspetta, e `attesa` dice quale riga di ATTESE
// (src/turno/attese.mjs) lo fa uscire.
export const RECOVERY_WAIT_ACTIONS = ['needs_human', 'reconcile_remote', 'wait_external', 'repair_spec'];

export function planRecovery({ spec, manifest, applied = [], live = [], budget = {},
  policyVersion = RECOVERY_POLICY_VERSION, now = Date.now(), accessBlocked = false, liveSnapshots = {}, trustedWriteNames = new Set(), createdWriteNames = new Set(), trustedIncompleteReservations = {}, dependencyIds = {}, desiredHashes = {}, applicableNames = null, riserva = [], reviewFallita = false, riaperto = false, semanticExecution = manifest?.phases?.plan?.semanticExecution ?? null }) {
  if (!manifest?.manifestId || manifest.run !== spec.run || !Array.isArray(spec.workflows)) throw new Error('recovery requires bound spec and manifest');
  const finalName = w => manifest.workflowLayout ? layoutEntry(manifest.workflowLayout,w.name).finalName : legacyFinalName(spec.run,w.name);
  const names = spec.workflows.map(finalName);
  if (new Set(names).size !== names.length || JSON.stringify(names) !== JSON.stringify(manifest.expectedWorkflowNames)) throw new Error('recovery expected names differ from manifest');
  const dependencies = planWorkflowDependencies(spec, {workflowLayout:manifest.workflowLayout});
  const cycleErrors = workflowExecutionCycleErrors(spec, dependencies);
  // The apply child also reserves internal targets transitively, even when only the caller was selected.
  const outsidePlan = new Set(applicableNames ? names.filter(name => !applicableNames.has(name)) : []);
  if (outsidePlan.size) {
    let grew;
    do {
      grew = false;
      for (const { name, dependencies: refs } of dependencies.nodes) {
        if (!outsidePlan.has(name) && refs.some(ref => outsidePlan.has(ref.target))) {
          outsidePlan.add(name);
          grew = true;
        }
      }
    } while (grew);
  }
  const decisions = names.map(name => {
    const incomplete = trustedIncompleteReservations[name];
    const rows = live.filter(row => row.name === name || (!row.name && incomplete?.id === row.id));
    const appliedRows = applied.filter(row => row.name === name);
    const prior = appliedRows.length === 1 ? appliedRows[0] : null;
    const desiredHash = digest({ workflow: desiredHashes[name] ?? recoveryDesiredHash(spec.workflows.find(w => finalName(w) === name)), dependencyIds: dependencyIds[name] ?? {}, ...(semanticExecution ? {semanticDecision:semanticExecution.decisionSha256} : {}) });
    const liveSnapshot = rows[0] && liveSnapshots[rows[0].id];
    let action, errorCode;
    const ownedIncomplete = rows.length === 1
      && (rows[0].status === undefined || rows[0].status === 'draft' && !rows[0].name)
      && incomplete?.recoveryIncomplete === true && incomplete.id === rows[0].id;
    if (semanticExecution && !semanticExecution.approved.includes(spec.workflows.find(w=>finalName(w)===name).name)) { action='repair_spec'; errorCode='semantic_blocked'; }
    else if (rows.length > 1 || rows.some(row => row.status !== 'draft') && !ownedIncomplete) { action = 'needs_human'; errorCode = 'protected'; }
    else if (accessBlocked) { action = 'wait_external'; errorCode = 'access_blocked'; }
    else if (cycleErrors.some(row => row.name === name)) { action = 'repair_spec'; errorCode = 'execution_cycle_unsafe'; }
    else if (ownedIncomplete) { action = 'repair_identity'; errorCode = 'owned_incomplete_reservation'; }
    else if (!rows.length) { action = 'apply_selected'; errorCode = classifyRecoveryFailure(prior?.error); }
    else if ((!prior?.ok || !prior.nostro || prior.id !== rows[0].id) && !trustedWriteNames.has(name) && createdWriteNames.has(name)) { action = 'apply_selected'; errorCode = 'owned_divergent'; }
    else if ((!prior?.ok || !prior.nostro || prior.id !== rows[0].id) && !trustedWriteNames.has(name)) { action = 'reconcile_remote'; errorCode = 'ownership_unproved'; }
    else if (trustedWriteNames.has(name) && (!prior?.ok || !prior.nostro || prior.id !== rows[0].id)) { action = 'apply_selected'; errorCode = 'owned_partial'; }
    else if (!liveSnapshot || liveSnapshot.impronta !== prior.impronta || liveSnapshot.version !== prior.version) { action = 'needs_human'; errorCode = 'drift'; }
    else { action = 'reuse'; errorCode = null; }
    // Riaperto dopo una consegna: la review puo' aver cancellato o rinominato il compilato, riscriverlo lo resusciterebbe.
    if (riaperto && ['apply_selected', 'repair_identity'].includes(action)) { action = 'needs_human'; errorCode = 'riaperto_senza_riscrittura'; }
    if (outsidePlan.has(name) && ['apply_selected', 'repair_identity'].includes(action)) {
      action = 'repair_spec'; errorCode = 'compiler_not_applicable';
    }
    const key = recoveryAttemptKey({ name, action, desiredHash, policyVersion, errorCode });
    const due = action === 'reuse' || RECOVERY_WAIT_ACTIONS.includes(action) || correctiveDue(budget, key, now);
    const attesa = RECOVERY_WAIT_ACTIONS.includes(action) ? errorCode
      : due ? null : (budget?.[key]?.attempts ?? 0) >= 2 ? 'budget_exhausted' : 'corrective_cooldown';
    return { name, id: rows[0]?.id ?? prior?.id ?? null, action, errorCode, attesa, desiredHash, key, due,
      verifiedPrior: prior?.ok === true && prior.nostro === true && prior.id === rows[0]?.id,
      observedFingerprint: liveSnapshot?.impronta ?? null, observedVersion: liveSnapshot?.version ?? null };
  });
  const selected = decisions.filter(d => d.due && ['apply_selected', 'repair_identity'].includes(d.action)).map(d => d.name);
  const blocked = decisions.filter(d => d.attesa);
  // Residui registrati dal piano per la stessa review e lo stesso spec: il codice di oggi puo' scriverli in un'altra forma.
  const salvata = manifest.phases?.plan?.semanticExecution;
  const stessaDecisione = salvata && salvata.reviewSha256 === semanticExecution?.reviewSha256 && salvata.specSha256 === semanticExecution?.specSha256;
  const sourceResiduals = extractSourceResiduals(spec, semanticExecution && !stessaDecisione ? {...manifest,phases:{...manifest.phases,plan:{...manifest.phases?.plan,semanticExecution}}} : manifest);
  const input = { ...(sourceResiduals.length ? { sourceResiduals } : {}), ...(semanticExecution ? {semanticDecision:semanticExecution.decisionSha256} : {}), manifestId: manifest.manifestId, client: manifest.client, locationId: manifest.locationId,
    sourceSha256: manifest.sourceSha256, specSha256: manifest.specSha256, policyVersion, decisions, ...(riserva.length ? { riserva } : {}) };
  return { ...input, planId: digest(input), expected: names.length, selected, blocked,
    action: selected.length ? 'apply_selected' : blocked.some(row=>row.errorCode!=='semantic_blocked') || riserva.some(r => r.attesa === 'askai_in_corso' || r.attesa && !reviewFallita) ? 'wait' : sourceResiduals.length && decisions.some(d => d.action === 'reuse') ? 'deliver_partial' : 'deliver' };
}
