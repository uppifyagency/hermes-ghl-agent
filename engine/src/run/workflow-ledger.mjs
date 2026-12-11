import { layoutEntry } from './workflow-layout.mjs';
import { createHash, randomUUID } from 'node:crypto';
import {existsSync,readFileSync} from 'node:fs';
import { join, resolve } from 'node:path';
import { assertExistingPathInside } from '../paths.mjs';
import { loadManifest, writeArtifactJson } from './manifest.mjs';
import { sameCompiledWorkflow } from './spec-revision.mjs';
import { planWorkflowDependencies, workflowExecutionCycleErrors } from '../compile/workflow-dependencies.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fail(code, message) { const error = new Error(message); error.code = code; return error; }

export function updateWorkflowLedger({ root, manifestPath, client, run }, name, update) {
  const path = assertExistingPathInside(root, resolve(root, manifestPath), 'workflow manifest');
  const manifest = loadManifest(path);
  if (!manifest || manifest.client !== client || manifest.run !== run || !manifest.manifestId || !manifest.locationId) {
    throw fail('ledger_binding', 'workflow ledger manifest client/run/location binding invalid');
  }
  const binding = ledgerBinding(manifest);
  const recovery = manifest.workflowRecovery || { schemaVersion: 1, binding, workflows: {} };
  assertLedgerBinding(recovery, manifest);
  if (recovery.schemaVersion !== 1) throw fail('ledger_schema', 'unsupported workflow recovery schema');
  if (!manifest.expectedWorkflowNames?.includes(name)) throw fail('ledger_name', 'workflow outside manifest expected names');
  const row = update(structuredClone(recovery.workflows[name] || { name, operations: [] }), manifest);
  writeArtifactJson(path, { ...manifest, workflowRecovery: { ...recovery,
    workflows: { ...recovery.workflows, [name]: row } } });
  return row;
}

function shellHash(workflow, triggers) {
  return hash({ name: workflow.name ?? null, type: workflow.type, deleted: workflow.deleted === true,
    version: workflow.version, workflowData: workflow.workflowData ?? null, triggers });
}

export async function ensureWorkflowIdentities({
  root, client, run, spec, inventory, manifestPath, onlyNames, api, trustedReceipts = new Map(),
  includeDependencies = true,
}) {
  const binding = { root, client, run, manifestPath };
  const initial = loadManifest(assertExistingPathInside(root, resolve(root, manifestPath), 'workflow manifest'));
  if (!initial || initial.client !== client || initial.run !== run) throw fail('ledger_binding', 'manifest binding invalid');
  const statePath=join(root,'artifacts',client,'turno.json');
  const state=existsSync(statePath) ? JSON.parse(readFileSync(statePath,'utf8')) : null;
  let semanticExecution=null;
  if(spec.authoring_progress?.fragments || state?.run===run && (state.authoringPacket?.semanticPolicy==='groups-v2'||state.author?.semanticPolicy==='groups-v2'||state.author?.semanticReviewSha256)){
    const {loadSemanticExecution}=await import('./semantic-scope.mjs');
    const specPath=assertExistingPathInside(root,resolve(root,initial.specPath),'reservation spec');
    spec=JSON.parse(readFileSync(specPath,'utf8'));
    semanticExecution=loadSemanticExecution({root,artifactsDir:join(root,'artifacts',client),spec,specPath,client,locationId:initial.locationId,run});
    if(!semanticExecution)throw fail('semantic_blocked','approvazione semantica assente per riserva identita');
  }
  const plan = planWorkflowDependencies(spec, { run, workflowLayout:initial.workflowLayout });
  if (initial.workflowRecovery) assertLedgerBinding(initial.workflowRecovery, initial);
  const identities = {}, blocked = [];
  const rows = [...(inventory?.workflowsPublic || [])];
  let adapter = api;
  if (!adapter) {
    const context = await import('../ghl/client.mjs');
    if (context.LOCATION !== initial.locationId || context.CLIENT !== client) {
      throw fail('ledger_binding', 'active GHL environment does not match workflow reservation manifest');
    }
    const wf = await import('../ghl/wf.mjs');
    adapter = { list: () => wf.listWorkflows({ allowDuplicateNames: true, allowIncomplete: true }),
      get: wf.getWorkflow, triggers: wf.getTriggers, snapshot: wf.snapshot, create: wf.createWorkflow, folder:wf.workflowFolder, assertFolder:async(name,id)=>wf.verifyWorkflowFolder(name,id,(await wf.getWorkflow(id)).parentId), name: wf.nameReservedWorkflow };
  }
  const selected = onlyNames ? new Set(onlyNames) : new Set(plan.nodes.map(node => node.name));
  for (const name of selected) if (!plan.nodes.some(node => node.name === name)) throw fail('ledger_name', `unknown workflow selection: ${name}`);
  // The selected consumers also need every internal destination identity.
  const needed = new Set(selected);
  function include(name) {
    for (const ref of plan.nodes.find(node => node.name === name).dependencies) {
      if (!needed.has(ref.target)) { needed.add(ref.target); include(ref.target); }
    }
  }
  // A first-run reservation names only absent destinations: their own destinations
  // are compiled and gated by the ordinary run, not re-proved here.
  if (includeDependencies) for (const name of selected) include(name);
  if(semanticExecution){
    const allowed=new Set(plan.nodes.filter(node=>semanticExecution.approved.includes(node.logicalName)).map(node=>node.name));
    for(const name of needed)if(!allowed.has(name))throw fail('semantic_blocked','workflow semanticamente bloccato: '+name);
  }
  const unsafe = workflowExecutionCycleErrors(spec, plan);
  const unsafeNames = new Set(unsafe.map(value => value.name));
  let changed = true;
  while (changed) {
    changed = false;
    for (const node of plan.nodes) {
      // Only an add edge runs the target; removing contacts from a cycle does not join it.
      if (!unsafeNames.has(node.name) && node.dependencies.some(ref => ref.kind === 'add' && unsafeNames.has(ref.target))) {
        unsafeNames.add(node.name); changed = true;
      }
    }
  }
  for (const name of needed) if (unsafeNames.has(name)) blocked.push({ name,
    code: 'execution_cycle_unsafe', error: unsafe.find(value => value.name === name)?.error
      || `Workflow ${name} depends on an unsafe execution cycle.` });
  for (const node of plan.nodes.filter(node => needed.has(node.name) && !unsafeNames.has(node.name))) {
    const name = node.name;
    try {
      const folderName = initial.workflowLayout ? layoutEntry(initial.workflowLayout,node.logicalName).folderName : null;
      let expectedParent = null;
      const liveRows = await adapter.list();
      const matches = liveRows.filter(row => row.name === name);
      if (matches.length > 1) throw fail('identity_ambiguous', `duplicate workflow: ${name}`);
      let journal = loadManifest(resolve(root, manifestPath)).workflowRecovery?.workflows?.[name];
      const receipt = trustedReceipts.get(name);
      if (folderName && (matches[0] || journal?.id)) {
        expectedParent = await adapter.assertFolder(folderName,matches[0]?.id ?? journal.id);
      }

      if (matches[0] && receipt?.id === matches[0].id) {
        if (matches[0].status !== 'draft') throw fail('identity_protected', `workflow not draft: ${name}`);
        const observed = adapter.snapshot && await adapter.snapshot(receipt.id, matches[0].status);
        if (!observed || observed.id !== receipt.id || observed.impronta !== receipt.impronta
          || observed.version !== receipt.version) throw fail('identity_drift', `trusted workflow changed or live observation missing: ${name}`);
        identities[name] = matches[0]; continue;
      }
      if (matches[0] && matches[0].id !== journal?.id) throw fail('identity_foreign', `workflow has no trusted ownership: ${name}`);
      if (journal?.state === 'create_intent' || journal?.state === 'create_unknown') {
        throw fail('create_unknown', `create reply unknown, no automatic retry: ${name}`);
      }
      if (journal?.id) {
        const workflow = await adapter.get(journal.id), triggers = await adapter.triggers(journal.id);
        const liveRow = liveRows.find(row => row.id === journal.id);
        if (workflow.deleted === true || workflow.type !== 'workflow'
          || (workflow.locationId && workflow.locationId !== initial.locationId)
          || (liveRow?.status !== undefined && liveRow.status !== 'draft')
          || (workflow.status !== undefined && workflow.status !== 'draft')
          || triggers.some(trigger => trigger.active === true)) {
          throw fail('identity_protected', `reserved workflow no longer draft: ${name}`);
        }
        if (journal.desired && ['write_intent','write_uncertain','applied'].includes(journal.state)) {
          if (workflow.name !== name || !liveRow || liveRow.status !== 'draft') throw fail('identity_protected', `write identity changed: ${name}`);
          identities[name] = { id: journal.id, name, status: 'draft', recoveryPartial: true };
          continue;
        }
        if ((journal.state === 'name_intent' || journal.state === 'reserved' && liveRow?.status === undefined)
          && !trustedReservedWorkflow({ ...binding, name, workflow, triggers, status: liveRow?.status, allowIncomplete: true })) {
          throw fail('identity_unknown', `incomplete reservation ownership unproved: ${name}`);
        }
        if (!journal.shellHash) {
          if (journal.state !== 'created' || workflow.name || triggers.length
            || (workflow.workflowData?.templates || workflow.templates || []).length) {
            throw fail('identity_unknown', `creation receipt lacks unchanged empty shell: ${name}`);
          }
          journal = updateWorkflowLedger(binding, name, row => ({ ...row, state: 'name_intent',
            shellHash: shellHash(workflow, triggers), observedName: workflow.name ?? null,
            observedVersion: workflow.version }));
        }
        if (shellHash(workflow, triggers) !== journal.shellHash) {
          // A completed rename is reconciled only with the exact version and unchanged empty shell.
          const renamed = { ...workflow, name: journal.observedName, version: journal.observedVersion };
          if (journal.state !== 'name_intent' || workflow.name !== name
            || workflow.version !== journal.observedVersion + 1 || shellHash(renamed, triggers) !== journal.shellHash) {
            throw fail('identity_drift', `reserved workflow changed: ${name}`);
          }
        }
        if (workflow.name !== name || liveRow?.status !== 'draft') {
          updateWorkflowLedger(binding, name, row => ({ ...row, state: 'name_intent',
            shellHash: shellHash(workflow, triggers), observedName: workflow.name ?? null,
            observedVersion: workflow.version }));
          await adapter.name(journal.id, name, workflow, { preserveIdentity: true });
        }
      } else {
        if (folderName) expectedParent = await adapter.folder(folderName);
        const opId = randomUUID();
        updateWorkflowLedger(binding, name, row => ({ ...row, state: 'create_intent',
          operations: [...row.operations, { opId, kind: 'create', state: 'intent' }] }));
        try {
          await adapter.create(name, { allowDuplicateNames: true, preserveIdentity: true,
            requireAbsent: true,
            parentId:expectedParent,
            onCreated: async id => {
              // Persist the POST receipt before any GET or naming PUT.
              updateWorkflowLedger(binding, name, row => ({ ...row, id, state: 'created',
                operations: row.operations.map(op => op.opId === opId ? { ...op, state: 'response', id } : op) }));
              const workflow = await adapter.get(id), triggers = await adapter.triggers(id);
              updateWorkflowLedger(binding, name, row => ({ ...row, state: 'name_intent',
                shellHash: shellHash(workflow, triggers), observedName: workflow.name ?? null,
                observedVersion: workflow.version }));
              return { ...workflow, triggers };
            } });
        } catch (error) {
          journal = loadManifest(resolve(root, manifestPath)).workflowRecovery?.workflows?.[name];
          if (!journal?.id) updateWorkflowLedger(binding, name, row => ({ ...row, state: 'create_unknown' }));
          throw error;
        }
      }
      journal = loadManifest(resolve(root, manifestPath)).workflowRecovery.workflows[name];
      const workflow = await adapter.get(journal.id), triggers = await adapter.triggers(journal.id);
      const namedRows = (await adapter.list()).filter(row => row.name === name);
      if (namedRows.length !== 1 || namedRows[0].id !== journal.id || namedRows[0].status !== 'draft'
        || (folderName && (namedRows[0].parentId !== expectedParent || workflow.parentId !== expectedParent))
        || workflow.name !== name || workflow.type !== 'workflow' || workflow.deleted === true
        || (workflow.locationId && workflow.locationId !== initial.locationId)
        || (workflow.status !== undefined && workflow.status !== 'draft') || triggers.length
        || (workflow.workflowData?.templates || workflow.templates || []).length) {
        throw fail('identity_readback', `reservation readback invalid: ${name}`);
      }
      const identity = { id: journal.id, name, status: 'draft', recoveryReserved: true };
      updateWorkflowLedger(binding, name, row => ({ ...row, state: 'reserved',
        shellHash: shellHash(workflow, triggers), observedName: name, observedVersion: workflow.version }));
      identities[name] = identity;
    } catch (error) { blocked.push({ name, code: error.code || 'identity_failure', error: error.message }); }
  }
  for (const identity of Object.values(identities)) {
    const index = rows.findIndex(row => row.id === identity.id);
    if (index >= 0) rows[index] = identity; else rows.push(identity);
  }
  return { inventory: { ...inventory, workflowsPublic: rows }, identities, blocked, plan };
}

function ledgerBinding(manifest) {
  return Object.fromEntries(['client', 'run', 'locationId', 'sourceSha256', 'specSha256']
    .map(key => [key, manifest[key] ?? null]));
}
function assertLedgerBinding(recovery, manifest) {
  if (JSON.stringify(recovery.binding) !== JSON.stringify(ledgerBinding(manifest))) {
    throw fail('ledger_binding', 'workflow recovery journal source/spec binding changed');
  }
}

// Absent list status proves only an owned empty reservation eligible for identity
// repair. It never authorizes a content write until the list reads exact draft.
export function trustedReservedWorkflow({ root, manifestPath, client, run, name, workflow, triggers, status, allowIncomplete = false }) {
  const manifest = loadManifest(assertExistingPathInside(root, resolve(root, manifestPath), 'workflow manifest'));
  if (!manifest || manifest.client !== client || manifest.run !== run || !manifest.workflowRecovery) return null;
  assertLedgerBinding(manifest.workflowRecovery, manifest);
  const row = manifest.workflowRecovery.workflows[name];
  if (!manifest.expectedWorkflowNames?.includes(name)
    || !row?.operations?.some(op => op.kind === 'create' && op.state === 'response' && op.id === row.id)
    || !['reserved', 'name_intent'].includes(row?.state) || !row.id || (workflow?.id ?? workflow?._id) !== row.id
    || workflow.type !== 'workflow' || workflow.deleted === true
    || (status !== 'draft' && !(allowIncomplete && status === undefined))
    || (workflow.status !== undefined && workflow.status !== 'draft')
    || (workflow.locationId && workflow.locationId !== manifest.locationId)
    || !Array.isArray(triggers) || triggers.length
    || (workflow.workflowData?.templates || []).length || (workflow.templates || []).length) return null;
  const unchanged = (workflow.name ?? null) === row.observedName && workflow.version === row.observedVersion
    && shellHash(workflow, triggers) === row.shellHash;
  const renamed = row.state === 'name_intent' && workflow.name === name && status === 'draft'
    && workflow.version === row.observedVersion + 1
    && shellHash({ ...workflow, name: row.observedName, version: row.observedVersion }, triggers) === row.shellHash;
  if (row.state === 'reserved' ? (!unchanged || workflow.name !== name) : (!unchanged && !renamed)) return null;
  return { id: row.id, name, version: workflow.version, recoveryReserved: true,
    recoveryIncomplete: status === undefined || workflow.name !== name, nostro: true };
}

// Call only after the ordinary spec revision guard proved unchanged source and names.
export function rebindWorkflowLedger({ root, manifestPath, client, run }) {
  const path = assertExistingPathInside(root, resolve(root, manifestPath), 'workflow manifest');
  const manifest = loadManifest(path), recovery = manifest?.workflowRecovery;
  if (!recovery) return;
  const old = recovery.binding;
  if (manifest.client !== client || manifest.run !== run || old?.client !== client || old.run !== run
    || old.locationId !== manifest.locationId || old.sourceSha256 !== (manifest.sourceSha256 ?? null)
    || manifest.specRevision?.previousSpecSha256 !== old.specSha256
    || Object.keys(recovery.workflows).some(name => !manifest.expectedWorkflowNames.includes(name))) {
    throw fail('ledger_binding', 'workflow journal cannot migrate without verified spec revision');
  }
  writeArtifactJson(path, { ...manifest, workflowRecovery: { ...recovery, binding: ledgerBinding(manifest) } });
}

/*
 * A trigger POST without a reply (503, connection reset) leaves the journal at
 * `trigger_create: intent`. The only resolved case is the one observed: a single
 * pending trigger intent, and a live re-read whose fingerprint and version equal
 * the observation recorded just before that POST, so the trigger was never born.
 * Anything else (a trigger that may have materialized, several intents, changed
 * steps, another version, no re-read) stays blocked.
 * maple-academy AI1, 02/10: "[AI1] In trattativa (Corsi finanziati)".
 */
export function resolveUncertainTriggers({ row, live, fingerprint }) {
  const applyIndex = row.operations.findLastIndex(op => op.kind === 'apply');
  const pending = row.operations.slice(applyIndex + 1).filter(op => op.stage === 'trigger_create' && op.state === 'intent').length;
  if (!pending) return { adopted: [] };
  if (pending !== 1 || !live || typeof fingerprint !== 'function' || !Array.isArray(live.triggers) || !Array.isArray(live.templates)) return null;
  if (!/^[0-9a-f]{32}$/i.test(String(row.observedFingerprint || '')) || live.version !== row.observedVersion) return null;
  const now = fingerprint({ templates: live.templates, triggers: live.triggers, workflowId: row.id });
  return now === row.observedFingerprint ? { adopted: [] } : null;
}

export function workflowWriteReceipt({ root, manifestPath, client, run, name, desired, snapshot, allowUnobservedCompletion = false,
  live = null, fingerprint = null }) {
  const manifest = loadManifest(assertExistingPathInside(root, resolve(root, manifestPath), 'workflow manifest'));
  if (!manifest || manifest.client !== client || manifest.run !== run || !manifest.workflowRecovery) return null;
  assertLedgerBinding(manifest.workflowRecovery, manifest);
  const row = manifest.workflowRecovery.workflows[name];
  if (!row?.desired || row.id !== snapshot?.id || snapshot.status !== 'draft'
    || !sameCompiledWorkflow(row.desired, desired)) return null;
  if (!resolveUncertainTriggers({ row, live: live && { ...live, version: snapshot.version }, fingerprint })) return null;
  const applyIndex = row.operations.findLastIndex(op => op.kind === 'apply');
  const receipts = Object.fromEntries(row.operations.slice(applyIndex + 1).filter(op => op.state === 'response').map(op => [op.stage, op.receipt]));
  const matchesObservation = /^[0-9a-f]{32}$/i.test(String(row.observedFingerprint || ''))
    && row.observedFingerprint === snapshot.impronta && row.observedVersion === snapshot.version;
  if (!matchesObservation && !(allowUnobservedCompletion && receipts.auto_save?.ok && receipts.commit?.ok && receipts.validate?.ok)) return null;
  return { ...snapshot, nostro: true, recoveryPartial: true, completionOnly: !matchesObservation, desired: row.desired,
    triggerIds: row.triggerIds || [],
    save: { autoSave: receipts.auto_save || null,
      commit: receipts.commit || null, validate: receipts.validate || null } };
}

export function recordWorkflowStage(binding, name, event, observation) {
  return updateWorkflowLedger(binding, name, row => {
    const operations = [...row.operations];
    if (event.state === 'intent') operations.push({ opId: randomUUID(), stage: event.stage,
      state: 'intent', ...(event.putSha256 ? { putSha256: event.putSha256, putVersion: event.putVersion } : {}), ...(event.triggerId ? { triggerId: event.triggerId } : {}) });
    else {
      const index = operations.findLastIndex(op => op.stage === event.stage && op.state === 'intent');
      if (index < 0) throw fail('ledger_stage', 'response without persisted stage intent');
      operations[index] = event.state === 'annullato' ? { ...operations[index], state: 'annullato' }
        : { ...operations[index], state: 'response', receipt: event.receipt ?? null };
    }
    const triggerIds = [...(row.triggerIds || [])];
    if (event.stage === 'trigger_create' && event.state === 'response' && event.receipt?.id) triggerIds.push(event.receipt.id);
    if (event.stage === 'trigger_delete' && event.state === 'response') {
      const index = triggerIds.indexOf(event.triggerId); if (index >= 0) triggerIds.splice(index, 1);
    }
    return { ...row, operations, triggerIds: [...new Set(triggerIds)], ...(observation ? {
      observedFingerprint: observation.impronta, observedVersion: observation.version } : {}) };
  });
}
