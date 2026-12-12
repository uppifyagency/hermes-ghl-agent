import {loadSemanticExecution,SEMANTIC_REVIEW_VERSION} from '../src/run/semantic-scope.mjs';
import { legacyFinalName } from '../src/run/workflow-layout.mjs';
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { ROOT, ARTIFACTS, CLIENT, LOCATION, COMPANY, isMain } from '../src/ghl/client.mjs';
import { resolveRepoPath, assertExistingPathInside } from '../src/paths.mjs';
import { assertSpecMatchesLocation } from '../src/ghl/guard.mjs';
import { inventory } from '../src/ghl/discover.mjs';
import { applyCurrent, loadManifest, validateManifest, sha256File, writeArtifactJson } from '../src/run/manifest.mjs';
import { acquireRunLock, leggiRunLock, runLockVivo } from '../src/run/run-lock.mjs';
import { planRecovery, beginCorrectiveAttempt, recoveryDesiredHash, RECOVERY_POLICY_VERSION } from '../src/run/recovery.mjs';
import { azionePiano } from '../src/run/recovery-action.mjs';
import { recordAccountSuspension, recordedAccessBlock } from '../src/run/access-block.mjs';
import { archiveRecoveryEvidence } from '../src/run/recovery-revision.mjs';
import { validateSemanticReview } from '../src/run/semantic-review.mjs';
import * as wfApi from '../src/ghl/wf.mjs';
import { osserva, fotoDa } from '../src/ghl/wf.mjs';
import { compile } from '../src/compile/compile.mjs';
import { planWorkflowDependencies } from '../src/compile/workflow-dependencies.mjs';
import { buildRecipientPolicy } from '../src/run/recipient-preflight.mjs';
import { loadAllowlist } from '../src/ghl/guard.mjs';
import { trustedReservedWorkflow, workflowWriteReceipt } from '../src/run/workflow-ledger.mjs';
import { trustedRecoveryBasis, ricordoDiCreazione } from '../src/run/rirun.mjs';
import { rebindPartialRecoveryApply, refreshRecoveryPrerequisites } from '../src/run/recovery-prerequisites.mjs';
import { previewSetupInventory } from '../src/run/setup-preview.mjs';
import { draftSulCrm, leggiRiserva } from '../src/run/riserva-askai.mjs';
import { decisioneDaRiserva, escludiLive, voceRiprendibile } from '../src/run/ripresa-askai.mjs';

const arg = flag => { const i = process.argv.indexOf(flag); return i >= 0 ? process.argv[i + 1] : null; };
const read = file => JSON.parse(readFileSync(file, 'utf8'));
// workflow-refs-v1 cambia l'esito per le stesse prove, quindi riarma i tentativi:
// le chiavi del budget contengono la policy.
const hashPolicy = () => 'workflow-ledger-v2-reservation-draft:router-cnf-v1:ui-node-coverage-v1:workflow-refs-v1';
const POLICY_REASON = 'workflow-refs-v1: remove_from_workflow risolto all\'id, destinatari interni riservati, trigger incerto ripreso solo se mai nato';

function withPolicyGrant(budget, policy) {
  const spent = Object.entries(budget).some(([key, row]) => key !== 'policyGrants' && row?.attempts > 0);
  const grants = budget.policyGrants ?? [];
  if (!spent || grants.some(grant => grant.policy === policy)) return budget;
  return { ...budget, policyGrants: [...grants, { policy, at: new Date().toISOString(), reason: POLICY_REASON }] };
}

/** Una lane Ask AI in esecuzione tiene il marker del proprio run lock; senza prova certa si aspetta. */
function laneAskAiViva(reserve) {
  if (reserve?.status !== 'executing') return false;
  const lock = leggiRunLock({ root: ROOT, client: CLIENT });
  if (!lock) return false;
  const vivo = runLockVivo(lock, { ignorePid: process.pid });
  return vivo === null || vivo === true;
}

/**
 * Il draft della voce e' sul CRM adesso: la lane l'ha lasciato con passi in draft e la lista
 * live (inventario della recovery) lo porta in draft. Solo allora l'handoff lo linka e Slack
 * lo conta fra le scritte (AGENTS.md regola 8). Un draft cancellato o pubblicato da una persona
 * dopo la lane non c'e', in qualunque recovery, anche dopo che l'esclusione e' stata persistita.
 */
const draftVivo = (esito, live) => draftSulCrm(esito) && live.some(w => w.id === esito.id && w.status === 'draft');

/**
 * Una voce chiusa resta consegnata solo se la lista live porta ancora il suo draft. Pubblicata a
 * mano non e' piu' un nostro draft spento: resta intatta come un compilato pubblicato. Cancellata
 * in review va completata a mano. In entrambi i casi niente link ne' conteggio fra le scritte.
 */
function voceChiusa(e, live) {
  const riga = live.find(w => w.id === e.esito.id);
  if (riga?.status === 'draft') return { name: e.name, attesa: null, id: e.esito.id };
  if (riga) return { name: e.name, attesa: 'protected', motivo: `Ask AI l'aveva chiusa, ma la lista di GHL ora porta il workflow ${e.esito.id} ${riga.status === 'published' ? 'pubblicato' : `in stato ${riga.status ?? 'non letto'}`}: non e' piu' un nostro draft spento` };
  return { name: e.name, attesa: 'askai_da_completare', motivo: `Ask AI l'aveva chiusa, ma il workflow ${e.esito.id} non c'e' piu' nella lista di GHL: cancellato dopo la chiusura` };
}

/**
 * La riserva non chiusa esce in D1 quando la lane non e' piu' in esecuzione. La legano gli
 * hash della review, non lo stato della fase: anche una review `partial` o `failed` sui
 * compilati non dice niente delle voci Ask AI. Con la review `failed` la riserva resta nel
 * piano ma non decide l'azione: un compilato non conforme passa ancora da review e consegna.
 * `letta` e' la lettura di `leggiRiserva` da cui si decide la ripresa, null se la riserva non
 * conta per il piano.
 */
export function riservaNonChiusa({ manifest, run, specPath, appliedPath, live }) {
  if (!Array.isArray(live)) throw new Error('riservaNonChiusa: lista live dei workflow obbligatoria');
  const nessuna = { riserva: [], letta: null };
  const reviewPath = join(ARTIFACTS, `review.run-${run}.json`);
  const review = existsSync(reviewPath) ? read(reviewPath) : null;
  if (!review || manifest.phases?.review?.evidence?.sha256 !== sha256File(reviewPath) || review.appliedSha256 !== sha256File(appliedPath)) return nessuna;
  const letta = leggiRiserva({ artifactsDir: ARTIFACTS, client: CLIENT, locationId: LOCATION, run, specSha256: sha256File(specPath), spec: read(specPath) });
  if (!letta.esiti.length) return nessuna;
  if (laneAskAiViva(letta.reserve)) return { riserva: [{ name: `[${run}] Ask AI lane`, attesa: 'askai_in_corso', motivo: 'lane Ask AI ancora in esecuzione: recovery in attesa della sua chiusura' }], letta: null };
  if (letta.esiti.every(e => e.chiusa && voceChiusa(e, live).attesa === null)) return nessuna;
  const riprese = letta.reserve?.ripreseTempo ?? [];
  return { riserva: letta.esiti.map((e, index) => e.chiusa ? voceChiusa(e, live) : {
    name: e.name, attesa: voceRiprendibile(e, index + 1, riprese) ? 'askai_non_chiusa' : 'askai_da_completare', motivo: e.motivo,
    ...(draftVivo(e.esito, live) ? { id: e.esito.id } : {}) }), letta };
}

/**
 * La decisione di ripresa della lane, calcolata una volta per piano: dalla riserva letta, poi
 * con le esclusioni lette dal server (un nome occupato da un workflow non nostro, una voce gia'
 * valida sul server, e su un cliente riaperto un draft tentato che la review ha cancellato).
 */
async function ripresaDelPiano(letta, live, { riaperto }) {
  const decisione = decisioneDaRiserva(letta, { root: ROOT, client: CLIENT, locationId: LOCATION });
  if (!decisione?.riprendi) return decisione;
  const { reserve, referto, esiti } = letta;
  const { idConosciuti, missingReservePromptNumbers } = await import('../src/run/askai-reserve.mjs');
  const mancanti = await missingReservePromptNumbers({ reserve, report: referto, promptsText: readFileSync(join(ROOT, reserve.promptsPath), 'utf8'),
    readWorkflow: wfApi.readBack, artifactsDir: ARTIFACTS });
  const numeri = esiti.map((_, index) => index + 1);
  const cancellate = new Map();
  for (const voce of riaperto ? decisione.voci.filter(v => v.ritenta) : []) {
    const row = esiti[voce.n - 1].esito;
    // Un guscio cancellato dalla lane stessa non e' una scelta della review.
    if (row?.id && !row.guscioCancellato && !live.some(w => w.id === row.id) && await wfApi.workflowCancellato(row.id)) cancellate.set(voce.n, row.id);
  }
  return escludiLive(decisione, { layout: reserve.workflowLayout, live, cancellate,
    idsNostri: n => idConosciuti({ row: esiti[n - 1].esito, artifactsDir: ARTIFACTS, reserveRun: reserve.reserveRun, n }),
    valide: new Set(numeri.filter(n => !mancanti.includes(n))),
    continuabili: new Set(numeri.filter(n => esiti[n - 1].esito?.esito === 'incompleto')) });
}

/**
 * Una voce col nome occupato da un workflow non nostro resta fuori come un workflow protetto: decide la review.
 * Link e conteggio non passano di qui: li decide la lista live in `riservaNonChiusa` (`draftVivo`).
 */
function conEscluse(riserva, escluse = []) {
  const perNome = new Map(escluse.map(e => [e.nome, e]));
  return riserva.map(r => {
    const e = r.attesa && perNome.get(r.name);
    if (!e) return r;
    if (e.causa === 'nome-occupato') return { ...r, attesa: 'protected', motivo: `${r.motivo}; ripresa automatica esclusa: il workflow ${e.id} "${e.nomeLive}" ha il nome della voce e non e' stato creato dalla pipeline` };
    return { ...r, attesa: 'askai_da_completare', motivo: `${r.motivo}; ripresa automatica esclusa: ${e.causa}` };
  });
}

/** Riprende la lane Ask AI sulle voci della decisione del piano, entro la scadenza del worker. La consegna la rifa' il tick. */
async function riprendiLaneAskAi({ run, ripresa }) {
  console.log(`RECOVERY_RESUME_ASKAI ${JSON.stringify({ motivo: ripresa.motivo, voci: ripresa.voci.map(v => v.n), escluse: (ripresa.escluse ?? []).map(e => `${e.n}:${e.causa}`) })}`);
  const { reserveCliEnv, resumeReserve } = await import('../src/run/askai-reserve.mjs');
  const execute = (label, args) => {
    console.log(`[recovery] ${label}`);
    return spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env: reserveCliEnv(process.env) }).status ?? 1;
  };
  const reserve = await resumeReserve({ root: ROOT, artifactsDir: ARTIFACTS, client: CLIENT, locationId: LOCATION, run,
    voci: ripresa.voci, escluse: ripresa.escluse ?? [], deadlineAt: process.env.GHL_IMPLEMENTATION_DEADLINE_AT || null },
  execute, { runDelivery: false });
  console.log(`[recovery] ${reserve?.reason ?? 'riserva assente'}`);
  if (!reserve || reserve.status === 'failed') process.exitCode = 1;
}

export async function recoverClient() {
  if (process.argv.includes('--publish') || process.argv.includes('--adopt')) throw new Error('recovery is draft-only and cannot adopt unknown work');
  const specArg = arg('--spec');
  if (!specArg) throw new Error('--spec obbligatorio per recovery');
  const specPath = resolveRepoPath(ROOT, specArg, '--spec');
  const spec = read(specPath), run = spec.run;
  const semanticExecution=loadSemanticExecution({root:ROOT,artifactsDir:ARTIFACTS,spec,specPath,client:CLIENT,locationId:LOCATION,run});
  const manifestPath = join(ARTIFACTS, `run-manifest.run-${run}.json`);
  const manifest = loadManifest(manifestPath);
  const errors = validateManifest(manifest, { root: ROOT, client: CLIENT, location: LOCATION, companyId: COMPANY,
    run, specSha256: sha256File(specPath), requiredPhases: ['identity', 'plan'], allowPartialPhases: true });
  const basis = errors.length && manifest?.phases?.plan?.status === 'not_run'
    ? trustedRecoveryBasis({ root: ROOT, manifestPath, client: CLIENT, location: LOCATION, companyId: COMPANY, run, specSha256: sha256File(specPath) }) : null;
  if (errors.length && !basis) throw new Error(`recovery source evidence invalid: ${errors.join('; ')}`);
  const appliedPath = join(ARTIFACTS, `applied.run-${run}.json`);
  const applyPhase = (basis?.manifest ?? manifest).phases.apply;
  const applyEvidence = ['passed', 'partial', 'failed'].includes(applyPhase?.status) ? applyPhase.evidence : null;
  if (!applyEvidence?.present || applyEvidence.sha256 !== sha256File(appliedPath)) throw new Error('recovery applied artifact is not registered');
  const inv = await inventory({ reservationContext: { root: ROOT, client: CLIENT, run,
    location: LOCATION, companyId: COMPANY, specSha256: sha256File(specPath), manifestId: manifest.manifestId } });
  const compileOptions = { client: CLIENT, workflowLayout:manifest.workflowLayout, fromName: process.env.GHL_FROM_NAME, fromEmail: process.env.GHL_FROM_EMAIL,
    recipientPolicy: buildRecipientPolicy({ spec, allowlistRule: loadAllowlist(ROOT)[LOCATION] }) };
  const compiled = compile(spec, inv, compileOptions);
  const expected = new Set(manifest.expectedWorkflowNames);
  const liveSnapshots = {}, trustedWriteNames = new Set(), createdWriteNames = new Set(), trustedIncompleteReservations = {};
  for (const row of inv.workflowsPublic.filter(row => row.status === 'draft' || row.status === undefined)) {
    const name = expected.has(row.name) ? row.name
      : !row.name ? Object.entries(manifest.workflowRecovery?.workflows || {}).find(([name, journal]) => expected.has(name) && journal.id === row.id)?.[0] : null;
    if (!name) continue;
    const { wf: raw, triggers: liveTriggers } = await osserva(row.id);
    const observed = fotoDa(row.id, raw, liveTriggers, row.status);
    liveSnapshots[row.id] = observed;
    if (!manifest.workflowRecovery?.workflows?.[name]) continue;
    const binding = { root: ROOT, manifestPath, client: CLIENT, run, name };
    const reserved = trustedReservedWorkflow({ ...binding, workflow: { ...raw, id: raw.id ?? raw._id }, triggers: liveTriggers, status: row.status, allowIncomplete: true });
    const desired = compiled.plan.find(w => (manifest.workflowLayout ? w.name : legacyFinalName(run,w.name)) === name);
    const partial = desired && workflowWriteReceipt({ ...binding, desired: { ...desired, name }, snapshot: observed, allowUnobservedCompletion: true,
      live: { templates: raw.workflowData?.templates || [], triggers: liveTriggers }, fingerprint: wfApi.impronta });
    if (reserved?.recoveryIncomplete) trustedIncompleteReservations[name] = reserved;
    else if (reserved || partial) trustedWriteNames.add(name);
    else if (ricordoDiCreazione({ journal: manifest.workflowRecovery.workflows[name], foto: { ...observed, id: row.id, status: row.status },
      triggers: liveTriggers, desired })) createdWriteNames.add(name);
  }
  const budgetFile = join(ARTIFACTS, `recovery-budget.run-${run}.json`);
  let budget = existsSync(budgetFile) ? read(budgetFile) : {};
  // Senza --apply non registra evidenze. La metadata UI non decide il cancello API.
  const accessBlocked = process.argv.includes('--apply')
    ? recordAccountSuspension(ARTIFACTS, { client: CLIENT, locationId: LOCATION, location: inv.location })
    : recordedAccessBlock(ARTIFACTS, { client: CLIENT, locationId: LOCATION });
  const dependencyIds = Object.fromEntries(planWorkflowDependencies(spec,{workflowLayout:manifest.workflowLayout}).nodes.map(node => [node.name,
    Object.fromEntries([...node.dependencies, ...node.externalReferences].map(ref => {
      const rows = inv.workflowsPublic.filter(row => row.name === ref.target);
      return [ref.target, rows.map(row => ({ id: row.id, status: row.status })).sort((a, b) => a.id.localeCompare(b.id))];
    }))]));
  const policyVersion = `${RECOVERY_POLICY_VERSION}:${hashPolicy()}`;
  const { riserva, letta } = riservaNonChiusa({ manifest, run, specPath, appliedPath, live: inv.workflowsPublic });
  // Un cliente gia' consegnato e riaperto per la lane Ask AI non riscrive i compilati: la review puo' averli toccati.
  const turnoFile = join(ARTIFACTS, 'turno.json');
  const riaperto = existsSync(turnoFile) && Boolean(read(turnoFile).handoffRiaperti?.length);
  const ripresaAskAi = letta ? await ripresaDelPiano(letta, inv.workflowsPublic, { riaperto }) : null;
  const nameOf = w => manifest.workflowLayout ? w.name : legacyFinalName(run,w.name);
  const desiredHashes = Object.fromEntries(compiled.plan.map(w => [nameOf(w), recoveryDesiredHash(w)]));
  // Only test feasibility with planned sibling IDs. Ownership proofs and attempt keys still use live IDs.
  const { workflowsPublic } = previewSetupInventory(spec, inv, { workflowLayout: manifest.workflowLayout }).inventory;
  const applicable = workflowsPublic.length === (inv.workflowsPublic?.length ?? 0)
    ? compiled : compile(spec, { ...inv, workflowsPublic }, compileOptions);
  const planned = planRecovery({ spec, manifest, semanticExecution, applied: read(appliedPath), riserva: conEscluse(riserva, ripresaAskAi?.escluse), riaperto,
    reviewFallita: manifest.phases?.review?.status === 'failed', live: inv.workflowsPublic,
    budget, policyVersion, accessBlocked, liveSnapshots, trustedWriteNames, createdWriteNames, trustedIncompleteReservations, dependencyIds,
    desiredHashes, applicableNames: new Set(applicable.plan.map(nameOf)) });
  // `ripiego`: l'azione senza la ripresa, quella che consegna se la ripresa non chiude (attese.mjs).
  const plan = { ...planned, ripresaAskAi, ripiego: azionePiano(planned), action: azionePiano({ ...planned, ripresaAskAi }) };
  const planFile = join(ARTIFACTS, `recovery-plan.run-${run}.json`);
  // Un ripiego parziale si consegna solo da una ricevuta legata al piano corrente (pianoParziale, in the agent).
  // Se non lo e', il piano resta su disco non consegnabile: deliver_partial lo rende consegnabile dopo la rilegatura.
  // resume_askai non rilega (azzererebbe la review che tiene la riserva): il ripiego parziale non e' disponibile finche'
  // un giro non esce deliver_partial e rilega, e se l'attesa scade prima il cliente esce fuori coda.
  const ricevutaVecchia = plan.ripiego === 'deliver_partial' && !applyCurrent(manifest);
  const daRilegare = ricevutaVecchia && plan.action === 'deliver_partial';
  writeArtifactJson(planFile, ricevutaVecchia ? { ...plan, ripiego: 'wait', ...(daRilegare ? { action: 'wait' } : {}),
    ripiegoSospeso: daRilegare ? 'ricevuta di apply da rilegare al piano corrente' : 'ricevuta di apply non legata al piano corrente: ripiego parziale non disponibile finche\' un giro non esce deliver_partial e rilega' } : plan);
  console.log(`RECOVERY_PLAN ${JSON.stringify({ client: CLIENT, run, planId: plan.planId, action: plan.action,
    selected: plan.selected, blocked: plan.blocked.map(b => ({ name: b.name, code: b.errorCode })), riserva: (plan.riserva ?? []).filter(r => r.attesa).map(r => r.name),
    ripresaAskAi: ripresaAskAi && { motivo: ripresaAskAi.motivo, voci: ripresaAskAi.voci.map(v => v.n) } })}`);
  if (ricevutaVecchia && !daRilegare) console.log(`RECOVERY_RIPIEGO_SOSPESO ${JSON.stringify({ planId: plan.planId, motivo: 'ricevuta di apply non legata al piano corrente' })}`);
  if (!process.argv.includes('--apply')) return plan;
  assertSpecMatchesLocation(ROOT, LOCATION, spec.client);
  const release = acquireRunLock({ root: ROOT, client: CLIENT, phase: 'recovery' });
  const exec = (command, args, label) => {
    console.log(`[recovery] ${label}`);
    const result = spawnSync(command, args, { cwd: ROOT, env: { ...process.env, RUN: run }, stdio: 'inherit' });
    return result.status;
  };
  budget = withPolicyGrant(budget, policyVersion);
  const requireSemanticApproval = () => {
    const turn = read(join(ARTIFACTS, 'turno.json'));
    if (turn.slug !== CLIENT || turn.run !== run || turn.author?.status !== 'approved' || turn.author.specSha256 !== manifest.specSha256) throw new Error('recovery semantic approval missing for current spec');
    const review = assertExistingPathInside(ROOT, resolve(turn.author.reviewPath), 'semantic review');
    if (read(review).version===SEMANTIC_REVIEW_VERSION) loadSemanticExecution({root:ROOT,artifactsDir:ARTIFACTS,spec,specPath,client:CLIENT,locationId:LOCATION,run,turno:turn});
    else validateSemanticReview(read(review), manifest.specSha256);
  };
  try {
    if (plan.selected.length) {
      requireSemanticApproval();
      for (const row of plan.decisions.filter(row => plan.selected.includes(row.name))) budget = beginCorrectiveAttempt(budget, row.key);
      writeArtifactJson(budgetFile, budget);
      if (!basis) archiveRecoveryEvidence({ root: ROOT, artifactsDir: ARTIFACTS, client: CLIENT, run, specPath, policyVersion: RECOVERY_POLICY_VERSION });
      const args = ['src/run/implement.mjs', '--spec', specArg, '--apply', '--recover-identities',
        ...plan.selected.flatMap(name => ['--only-workflow', name])];
      const code = exec(process.execPath, args, 'apply selettivo, review e consegna');
      if (code !== 0) process.exitCode = 1;
    } else if (plan.action === 'deliver') {
      requireSemanticApproval();
      refreshRecoveryPrerequisites({ root: ROOT, artifactsDir: ARTIFACTS, client: CLIENT, locationId: LOCATION,
        companyId: COMPANY, specPath, inventory: inv,
        policy: buildRecipientPolicy({ spec, allowlistRule: loadAllowlist(ROOT)[LOCATION] }),
        fromName: process.env.GHL_FROM_NAME, fromEmail: process.env.GHL_FROM_EMAIL });
      const reviewed = exec(process.execPath, ['src/run/review.mjs', '--spec', specArg], 'review corrente');
      if (reviewed !== 0 && reviewed !== 3) throw new Error('recovery live review failed; delivery cannot complete this run');
      const delivered = exec(process.execPath, ['src/run/deliver.mjs', '--spec', specArg], 'referto corrente');
      if (delivered !== 0) process.exitCode = 1;
    } else if (plan.action === 'resume_askai') {
      await riprendiLaneAskAi({ run, ripresa: plan.ripresaAskAi });
    } else if (plan.action === 'deliver_partial') {
      // Nessuna scrittura: la consegna parziale la fa il turno, dal piano su disco.
      if (daRilegare) {
        // I manifest legacy compilano nomi logici, ma le ricevute hashano il nome finale.
        const receiptHashes = manifest.workflowLayout ? desiredHashes : Object.fromEntries(compiled.plan.map(w => {
          const name = nameOf(w);
          return [name, recoveryDesiredHash({ ...w, name })];
        }));
        // Se lancia, il piano su disco resta non consegnabile e l'errore esce.
        rebindPartialRecoveryApply({ root: ROOT, manifestPath, run, plan, desiredHashes: receiptHashes });
        writeArtifactJson(planFile, plan);
      }
      console.log(`RECOVERY_PARTIAL ${JSON.stringify([...plan.blocked, ...(plan.riserva ?? []).filter(r => r.attesa), ...(plan.sourceResiduals ?? []).map(r => ({ ...r, name: r.text, attesa: 'source_engineering_gap' }))].map(b => ({ name: b.name, attesa: b.attesa })))}`);
    } else if (plan.blocked.length) {
      if (accessBlocked) console.log(`RECOVERY_WAIT: accesso API bloccato o prova sconosciuta in artifacts/${CLIENT}/recovery-access.json; serve risoluzione verificata`);
      else console.log('RECOVERY_WAIT: servono prove nuove o ownership verificata');
    }
  } finally { release?.(); }
  return plan;
}
if (isMain(import.meta.url)) await recoverClient();
