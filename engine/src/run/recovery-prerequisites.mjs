import { legacyFinalName } from './workflow-layout.mjs';
// Refresh read-only prerequisites without replacing any saved workflow payload.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile, preflightSpec } from '../compile/compile.mjs';
import { RECIPIENT_RESOLVER_VERSION } from '../compile/recipient-resolver.mjs';
import { proposalEntriesByPath, proposalFingerprint, validateRecipientProposal } from '../proposal/proposal.mjs';
import { preflightRecipients } from './recipient-preflight.mjs';
import { createRecipientResolutionArtifact, inventoryFingerprint, resolutionFingerprint, hashJson, validateRecipientResolutionArtifact } from './recipient-resolution.mjs';
import { applyCurrent, loadManifest, recordPhase, sha256File, writeArtifactJson } from './manifest.mjs';
import { recoveryDesiredHash } from './recovery.mjs';
import { assertExistingPathInside } from '../paths.mjs';

const read = path => JSON.parse(readFileSync(path, 'utf8'));
const protectedError = message => { throw new Error(`recovery prerequisites protected: ${message}`); };
const recipientMeaning = entries => (entries || []).map(entry => ({
  path: entry.path, intent: entry.intent, outcome: entry.outcome,
  selected: entry.selected, serviceFallback: entry.serviceFallback === true,
  testFallback: entry.testFallback === true, stepDropped: entry.stepDropped === true,
})).sort((a, b) => a.path.localeCompare(b.path));
const PROVED = ['passed', 'partial'];

// The apply receipt counts for the plan it was written from. When a re-run re-planned and
// stopped before its apply, that plan is gone, and the receipt still counts only for what
// its rows prove: each written row names the resolved payload it came from (Corte AI1,
// 04/10), and that payload must be the current one.
function applyReceipt({ manifest, appliedPath, currentPlan }) {
  const apply = manifest.phases.apply;
  if (!PROVED.includes(apply?.status) || !apply.evidence?.present
    || apply.evidence.path !== `artifacts/${manifest.client}/applied.run-${manifest.run}.json`
    || apply.evidence.sha256 !== sha256File(appliedPath)) protectedError('apply evidence missing or changed');
  if (applyCurrent(manifest)) return apply;
  const receipt = read(appliedPath);
  if (!Array.isArray(receipt)) protectedError('apply evidence is not a pipeline receipt');
  if (!receipt.some(workflow => workflow.ok === true)) protectedError('apply evidence proves no written workflow');
  const written = receipt.filter(workflow => workflow.ok === true && workflow.desiredHash);
  if (!written.length) protectedError('apply evidence written from an older plan does not name the payload it came from');
  const current = new Map(currentPlan.map(workflow => [workflow.name, recoveryDesiredHash(workflow)]));
  const names = new Set(written.map(workflow => workflow.name));
  if (names.size !== written.length || !written.every(workflow => current.get(workflow.name) === workflow.desiredHash)) {
    protectedError('apply evidence predates a different resolved plan');
  }
  // Dimora AI1: the receipt covered 55 workflows, the current plan has 61.
  // It proves only the written ones, so it can never read as complete.
  const missing = currentPlan.map(workflow => workflow.name).filter(name => !names.has(name));
  return { ...apply, status: missing.length ? 'partial' : apply.status, rebound: { fromPlanSha256: apply.planSha256, missing } };
}

// Reconcile only the evidence for a partial handoff. No archived plan, write retry or new receipt.
export function rebindPartialRecoveryApply({ root, manifestPath, run, plan, desiredHashes }) {
  const manifest = loadManifest(assertExistingPathInside(root, manifestPath, 'partial recovery manifest'));
  if (applyCurrent(manifest)) return false;
  if (manifest?.schemaVersion !== 2 || run !== manifest.run || plan.action !== 'deliver_partial' || !/^[0-9a-f]{64}$/.test(plan.planId ?? '')
    || ['client', 'manifestId', 'locationId', 'sourceSha256', 'specSha256'].some(key => plan[key] !== manifest[key])) {
    protectedError('partial plan binding invalid');
  }
  const base = `artifacts/${manifest.client}`;
  const planRel = `${base}/plan.run-${manifest.run}.json`;
  const planPath = assertExistingPathInside(root, join(root, planRel), 'partial recovery plan');
  const proof = manifest.phases.plan;
  if (!PROVED.includes(proof?.status) || proof.evidence?.present !== true || proof.evidence.path !== planRel
    || proof.evidence.sha256 !== sha256File(planPath)) protectedError('plan evidence missing or changed');
  const appliedPath = assertExistingPathInside(root, join(root, base, `applied.run-${manifest.run}.json`), 'partial recovery apply');
  const { plan: currentPlan } = read(planPath);
  const rebound = applyReceipt({ manifest, appliedPath, currentPlan });
  const applied = read(appliedPath).filter(row => row.ok === true);
  if (applied.some(row => !row.desiredHash || row.nostro !== true || row.status !== 'draft')) protectedError('apply evidence incomplete');
  const saved = plan.decisions.filter(row => !row.attesa);
  if (!saved.length || !saved.every(d => d.action === 'reuse' && d.verifiedPrior === true && applied.some(row =>
    row.name === d.name && row.id === d.id && row.impronta && row.impronta === d.observedFingerprint
    && Number.isInteger(row.version) && row.version === d.observedVersion))) protectedError('partial recovery live readback not proved');
  if (!saved.every(d => desiredHashes?.[d.name] === applied.find(row => row.name === d.name)?.desiredHash)) {
    protectedError('partial recovery fresh payload changed');
  }
  const { status, evidence, ...previous } = rebound;
  recordPhase({ root, manifestFilePath: manifestPath, phase: 'apply', artifactFile: appliedPath, status: 'partial',
    extra: { ...previous, partialRecoveryPlanId: plan.planId } });
  return true;
}

export function refreshRecoveryPrerequisites({ root, artifactsDir, client, locationId, companyId,
  specPath, inventory, policy, fromName, fromEmail } = {}) {
  const spec = read(assertExistingPathInside(root, specPath, 'spec'));
  const sourceErrors = preflightSpec(spec, { root, requireSourceHash: true, requireClientSource: true });
  if (sourceErrors.length) protectedError(sourceErrors.join('; '));
  const manifestPath = join(artifactsDir, `run-manifest.run-${spec.run}.json`);
  const manifest = loadManifest(manifestPath);
  const specSha256 = sha256File(specPath);
  if (!manifest || manifest.client !== client || manifest.locationId !== locationId || manifest.companyId !== companyId
    || manifest.run !== spec.run || manifest.specSha256 !== specSha256 || manifest.sourceSha256 !== spec.source_sha256
    || manifest.phases.identity?.status !== 'passed') protectedError('current source/identity binding missing');
  if (inventory?.location?.id !== locationId || inventory.location.companyId !== companyId) protectedError('fresh inventory location/company mismatch');
  const registered = (phase, filename) => {
    const path = assertExistingPathInside(root, join(artifactsDir, filename), phase);
    const evidence = manifest.phases[phase]?.evidence;
    if (!PROVED.includes(manifest.phases[phase]?.status) || !evidence?.present
      || evidence.sha256 !== sha256File(path)) protectedError(`${phase} evidence missing or changed`);
    return { path, value: read(path) };
  };
  const priorPlan = registered('plan', `plan.run-${spec.run}.json`);
  const priorResolution = registered('resolution', `recipient-resolution.run-${spec.run}.json`);
  const apply = applyReceipt({ manifest, currentPlan: priorPlan.value.plan,
    appliedPath: assertExistingPathInside(root, join(artifactsDir, `applied.run-${spec.run}.json`), 'apply') });
  const binding = { client, locationId, companyId, run: spec.run, manifestId: manifest.manifestId, specSha256,
    resolverVersion: RECIPIENT_RESOLVER_VERSION };
  const resolutionErrors = validateRecipientResolutionArtifact(priorResolution.value, binding);
  if (resolutionErrors.length || priorPlan.value.resolutionSha256 !== resolutionFingerprint(priorResolution.value)) {
    protectedError(`prior resolution/plan binding invalid: ${resolutionErrors.join('; ')}`);
  }
  let proposal = null;
  if (priorResolution.value.proposalSha256) {
    proposal = registered('proposal', `proposal.run-${spec.run}.json`).value;
    const errors = validateRecipientProposal(proposal, binding);
    if (errors.length || proposalFingerprint(proposal) !== priorResolution.value.proposalSha256) protectedError('approved proposal changed');
  }
  const preflight = preflightRecipients({ spec, inventory, policy, proposal });
  if (preflight.hasBlockers) protectedError('fresh recipient preflight has blockers');
  const current = compile(spec, inventory, { client, manifestId: manifest.manifestId, workflowLayout:manifest.workflowLayout, fromName, fromEmail,
    recipientPolicy: policy, recipientProposals: proposalEntriesByPath(proposal) });
  const currentPlan = current.plan.map(workflow => ({ ...workflow, name: manifest.workflowLayout ? workflow.name : legacyFinalName(spec.run,workflow.name) }));
  if (current.globalErrors.length || currentPlan.length !== priorPlan.value.plan.length
    || currentPlan.some((workflow, i) => recoveryDesiredHash(workflow) !== recoveryDesiredHash(priorPlan.value.plan[i]))) {
    protectedError('resolved workflow payload or asset changed; recovery cannot rewrite workflows');
  }
  const resolution = createRecipientResolutionArtifact({ ...binding, inventorySha256: inventoryFingerprint(inventory),
    policy, proposalSha256: priorResolution.value.proposalSha256, entries: current.recipientResolutions });
  if (hashJson(recipientMeaning(resolution.entries)) !== hashJson(recipientMeaning(priorResolution.value.entries))) {
    protectedError('resolved recipient identity/outcome changed; recovery cannot reassign recipients');
  }
  const provenance = { readOnlyRecovery: true, previousPlanSha256: manifest.phases.plan.evidence.sha256,
    previousResolutionSha256: manifest.phases.resolution.evidence.sha256,
    appliedSha256: apply.evidence.sha256,
    sourceSha256: manifest.sourceSha256, refreshedAt: new Date().toISOString() };
  // The refreshed plan keeps the saved workflow payloads byte for byte, so the receipt that
  // covers the prior plan covers the refreshed one too.
  const boundTo = plan => ({ ...apply, planSha256: plan.evidence.sha256, prerequisitesRevalidated: provenance });
  if (resolutionFingerprint(resolution) === resolutionFingerprint(priorResolution.value)) {
    if (apply.rebound) writeArtifactJson(manifestPath, { ...manifest, phases: { ...manifest.phases, apply: boundTo(manifest.phases.plan) } });
    return { refreshed: false, applyRebound: Boolean(apply.rebound) };
  }
  const plan = { ...priorPlan.value, inventorySha256: resolution.inventorySha256,
    resolutionSha256: resolutionFingerprint(resolution), recipientResolutions: resolution.entries,
    workflowResults: current.workflowResults.map(workflow => ({ ...workflow, name: manifest.workflowLayout ? workflow.name : legacyFinalName(spec.run,workflow.name) })),
    readOnlyRecovery: provenance };
  writeArtifactJson(priorResolution.path, resolution);
  writeArtifactJson(priorPlan.path, plan);
  recordPhase({ root, manifestFilePath: manifestPath, phase: 'resolution', artifactFile: priorResolution.path,
    status: manifest.phases.resolution.status, extra: { ...provenance, inventorySha256: resolution.inventorySha256,
      resolutionSha256: plan.resolutionSha256, proposalSha256: resolution.proposalSha256 } });
  const updated = recordPhase({ root, manifestFilePath: manifestPath, phase: 'plan', artifactFile: priorPlan.path,
    status: manifest.phases.plan.status, extra: { ...provenance, workflowCount: plan.plan.length,
      workflowExpected: manifest.expectedWorkflowNames.length, inventorySha256: resolution.inventorySha256,
      resolutionSha256: plan.resolutionSha256 } });
  updated.phases.apply = boundTo(updated.phases.plan);
  writeArtifactJson(manifestPath, updated);
  return { refreshed: true, inventorySha256: resolution.inventorySha256, applyRebound: Boolean(apply.rebound) };
}
