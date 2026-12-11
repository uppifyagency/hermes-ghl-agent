import {loadSemanticExecution} from './semantic-scope.mjs';
import {constrainPlan} from './semantic-review.mjs';
import { loadWorkflowLayout, layoutNames } from './workflow-layout.mjs';
import { writePreview } from './preview.mjs';
// Orchestratore della run: spec -> compilazione -> gate -> scrittura -> rilettura.
//
//   npm run plan  -- --spec specs/acme-sailing.run-a.json      solo piano, non tocca nulla
//   npm run apply -- --spec specs/acme-sailing.run-a.json      scrive in draft
//   npm run apply -- --spec ... --publish                        rifiutato: il percorso e' solo draft
//
// I workflow nascono in DRAFT di proposito: su un account cliente un trigger
// pubblicato scrive ai contatti reali, e la forma di alcuni trigger non e' ancora
// confermata. Pubblicare e' una scelta esplicita, mai un default.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveRepoPath } from '../paths.mjs';
import { ROOT, ARTIFACTS, CLIENT, LOCATION, COMPANY, hasSession, isMain } from '../ghl/client.mjs';
import { assertSpecMatchesLocation, loadAllowlist } from '../ghl/guard.mjs';
import {
  scriviWorkflow,
  verifyWorkflowFolder,
  readBack,
  listWorkflows,
  snapshot,
  osserva,
  fotoDa,
  improntaPut,
  chain,
  impronta,
} from '../ghl/wf.mjs';
import { IMPOSTAZIONI_WORKFLOW, impostazioniDifformi } from '../ghl/impostazioni-workflow.mjs';
import { ensureWorkflowIdentities, trustedReservedWorkflow, updateWorkflowLedger, workflowWriteReceipt, recordWorkflowStage } from './workflow-ledger.mjs';
import { inventory } from '../ghl/discover.mjs';
import { buchiDelPiano } from '../compile/buchi.mjs';
import { compile, checkSpec, preflightSpec } from '../compile/compile.mjs';
import { siblingReservationTargets } from '../compile/workflow-dependencies.mjs';
import { RECIPIENT_OUTCOMES, RECIPIENT_RESOLVER_VERSION } from '../compile/recipient-resolver.mjs';
import { memoriaPrecedente, decidiRiscrittura, trigCancellabili, findWorkflowRow, evidenceRowsForResults, selectiveReuseOwnership, ricordoDiCreazioneDalLedger } from './rirun.mjs';
import { initializeManifest, loadManifest, manifestFile, recordPhase, sha256File, writeArtifactJson } from './manifest.mjs';
import { acquireRunLock } from './run-lock.mjs';
import { sameCompiledWorkflow } from './spec-revision.mjs';
import { revisionaUno } from './review.mjs';
import {
  createRecipientResolutionArtifact,
  inventoryFingerprint,
  resolutionFingerprint,
  validateRecipientResolutionArtifact,
} from './recipient-resolution.mjs';
import {
  proposalEntriesByPath,
  proposalFingerprint,
  validateRecipientProposal,
} from '../proposal/proposal.mjs';
import { senderConfig } from './sender.mjs';
import { previewSetupInventory } from './setup-preview.mjs';

const log = (...a) => console.log('[run]', ...a);

const arg = (flag, def) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : def;
};
const has = (flag) => process.argv.includes(flag);

/*
 * Il mittente non ha un ripiego, e prima ce l'aveva: `|| 'Acme Sailing'`,
 * `|| 'info@example.com'`. Cioe' il nome e l'indirizzo di un cliente vero,
 * usati su qualunque location a cui mancasse la variabile — e a `clients/test-location.env`
 * mancava, quindi non era un rischio teorico: succedeva.
 *
 * `clients/esempio.env.txt` lo diceva gia' con parole esatte ("Senza, il piano userebbe
 * un ripiego — cioe' il mittente di un altro cliente sui contatti di questo") e
 * `tools/plan-check.mjs` si rifiutava gia' di emettere senza. Ora un draft puo' omettere
 * il campo opzionale e portare la domanda nella delivery; la pubblicazione resta bloccata.
 */
const sender = senderConfig({
  fromName: process.env.GHL_FROM_NAME,
  fromEmail: process.env.GHL_FROM_EMAIL,
  client: process.env.GHL_CLIENT || '<slug>',
});
const FROM_NAME = sender.fromName;
const FROM_EMAIL = sender.fromEmail;
if (sender.missing.length && has('--publish')) {
  console.error(
    `\n✗ GHL_FROM_NAME e GHL_FROM_EMAIL sono obbligatori, e non c'e' un ripiego.\n` +
    `  Un mittente di ripiego e' il nome di un altro cliente sui contatti di questo,\n` +
    `  per questo il draft non ne inventa uno. --publish resta rifiutato: il percorso e' solo draft.\n\n` +
    `  Aggiungili a clients/${process.env.GHL_CLIENT || '<slug>'}.env:\n` +
    `      GHL_FROM_NAME=Nome che il contatto legge\n` +
    `      GHL_FROM_EMAIL=indirizzo@dominio-del-cliente\n`
  );
  process.exit(2);
}
if (sender.missing.length) {
  console.warn(
    `\n⚠ mittente incompleto: ${sender.missing.join(', ')}. ` +
    'Il draft omette i campi opzionali e la delivery registra la domanda; --publish resta bloccato.\n',
  );
}

/**
 * Quanti step il server vedra' davvero.
 *
 * Non e' `w.steps.length`: un passo che biforca ne diventa tre o piu' (il nodo
 * condizione, un nodo per ramo, i passi sotto), e `chain()` — la stessa funzione che
 * usa il salvataggio — e' l'unica che sa quanti. Contare i passi dello spec faceva
 * dire "riletti 8/3 step, ✗" su un workflow scritto correttamente, cioe' un
 * fallimento inventato proprio sulla capacita' appena aggiunta.
 */
const stepAttesi = (w) => {
  try {
    return chain(w.steps).length;
  } catch {
    // `chain()` alza se un passo che biforca non e' l'ultimo della sua catena. Qui
    // non e' il posto per riportarlo: lo fa il salvataggio, con il suo messaggio.
    return w.steps.length;
  }
};

function report(c, spec) {
  const line = (s) => console.log('   ' + s);
  console.log(`\n=== PIANO — ${spec.client} (RUN ${spec.run}: ${spec.generated_by}) ===`);
  console.log(`location ${LOCATION} · ${c.plan.length} workflow · ${c.plan.reduce((n, w) => n + stepAttesi(w), 0)} step\n`);

  for (const w of c.plan) {
    const t = w.triggers[0];
    console.log(`▸ ${w.name}`);
    line(`trigger: ${t ? `${t.type} — ${t.name}`
      : w.triggerFailed ? '✗ NON RISOLTO (vedi errori bloccanti)'
      : '(nessuno: inserimento manuale)'}`);
    const scritti = stepAttesi(w);
    // Due numeri quando differiscono: i passi dello spec e gli step che il canvas
    // avra'. Chi legge il piano dopo aver visto 8 step nell'editor deve ritrovarsi.
    line(`step (${scritti}${scritti !== w.steps.length ? `, da ${w.steps.length} passi dello spec` : ''}): `
      + w.steps.map((s) => (s.rami ? `${s.type}[${s.rami.map((r) => r.nome).join(' | ')}]` : s.type)).join(' → '));
  }

  if (c.warnings.length) {
    console.log(`\n⚠ avvisi (${c.warnings.length}):`);
    c.warnings.forEach((w) => line('- ' + w));
  }
  if (c.unverified.length) {
    console.log(`\n⚠ trigger con forma NON confermata: ${c.unverified.join(', ')}`);
    line('lancia `npm run discover` con la sessione attiva per catturarne il payload reale,');
    line('altrimenti questi workflow rischiano di non scattare mai.');
  }
  if (c.manual.length) {
    console.log(`\n☐ da fare a mano (${c.manual.length}):`);
    c.manual.forEach((m) => line('- ' + m));
  }
  if (c.openQuestions.length) {
    console.log(`\n? da confermare col cliente (${c.openQuestions.length}):`);
    c.openQuestions.forEach((q) => line('- ' + q));
  }
  const localBlocks = (c.workflowResults || []).filter((row) => !row.applicable);
  if (localBlocks.length) {
    console.log(`\n? workflow in attesa (${localBlocks.length}):`);
    for (const row of localBlocks) {
      line(`${row.outcome.toUpperCase()} · ${row.name}`);
      for (const error of row.errors || []) line(`  - ${error}`);
    }
  }
  if ((c.globalErrors || []).length) {
    console.log(`\n✗ errori globali bloccanti (${c.globalErrors.length}):`);
    c.globalErrors.forEach((e) => line('- ' + e));
  }
  console.log('');
}

/** Un guasto del server o della rete, non del payload: e' l'unico caso in cui ha senso riprovare. */
export function erroreTransitorio(msg) {
  return /\b(429|50[0234])\b|connection termination|upstream connect error|errore di rete|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up/i.test(String(msg));
}

export async function apply(c, { publish, memoria, adopt, skipDrifted, statusPerId, onlyNames = new Set(), ledgerContext = null,
  reservationContext = null, reservedNames = new Set(), results = [] }) {
  for (const w of c.plan) {
    /*
     * Un workflow che non passa la validazione non deve fermare gli altri 25:
     * su una run da 26, abortire al primo errore lascia l'account a metà e
     * costringe a ripartire da zero. Si annota e si continua; il referto finale
     * elenca cosa non è entrato.
     *
     * La misura copre una singola realizzazione: create/rename, trigger,
     * PUT + auto-save + commit, readBack e validazione. Il tempo di plan e
     * quello della verifica UI restano fasi separate.
     */
    const startedAt = new Date().toISOString();
    const startedNs = process.hrtime.bigint();
    const elapsedMs = () => Math.round(Number(process.hrtime.bigint() - startedNs) / 1e4) / 100;
    if(onlyNames.size && !onlyNames.has(w.name)) {
      const prior=memoria.get(w.name),current=findWorkflowRow(w.name,statusPerId);
      const reuse=selectiveReuseOwnership(w.name,prior,current);
      if(reuse.via==='lascia') {
        // Non selezionato e non nostro: il piano di recovery lo ha gia' fermato
        // (reconcile_remote). Non si tocca e non si scrive, e non ferma il selezionato.
        log(`  · non selezionato, ownership non provata: lasciato intatto ${w.name}`);
        results.push({name:w.name,ok:false,scritto:false,saltato:false,blocked:true,nostro:false,error:reuse.perche,
          steps:0,expectedSteps:stepAttesi(w),expectedTriggers:w.triggers.length,startedAt,finishedAt:new Date().toISOString(),durationMs:elapsedMs()});
        continue;
      }
      const foto=await snapshot(current.id,current.status);
      if(decidiRiscrittura(w.name,foto,prior,{publish:false,adopt:false,skipDrifted:false}).via!=='scrivi')throw new Error(`selective reuse drift: ${w.name}`);
      const checked=await revisionaUno(w,{...prior,riusato:true});
      if(checked.ok!==true)throw new Error(`selective reuse ${checked.ok===null?'not validated':'does not match current plan'}: ${w.name}`);
      results.push({...prior,...foto,ok:true,scritto:false,riusato:true,expectedSteps:stepAttesi(w),expectedTriggers:w.triggers.length,
        startedAt,finishedAt:new Date().toISOString(),durationMs:elapsedMs()});
      log(`  · riusato senza scrittura: ${w.name}`);
      continue;
    }
    /*
     * Un solo ritentativo, e solo per un errore del server o della rete (5xx, 429,
     * connessione caduta). Le scritture non si ripetono alla cieca perche' non sono
     * idempotenti, ma qui il workflow fallito e' gia' stato cancellato dal cleanup di
     * `applyOne`: ripartire vuol dire crearlo da capo, non scriverlo due volte. Il
     * 14/09/2026 un solo 503 sul commit-auto-save di 1 workflow su 22 ha fermato
     * l'intera consegna prima di review e referto.
     */
    for (let tentativo = 1; tentativo <= 2; tentativo++) {
      try {
        const result = await applyOne(w, { publish, memoria, adopt, skipDrifted, statusPerId,
          ledgerContext: ledgerContext || (reservedNames.has(w.name) ? reservationContext : null) });
        const timing = { startedAt, finishedAt: new Date().toISOString(), durationMs: elapsedMs() };
        log(`  ⏱ ${w.name}: ${timing.durationMs} ms`);
        results.push({ ...result, ...timing });
        break;
      } catch (e) {
        const msg = String(e.message || e);
        const detail = msg.match(/"errorMessage":"([^"]+)"/)?.[1] ?? msg.slice(0, 200);
        const transitorio = erroreTransitorio(msg);
        if (transitorio && tentativo === 1) {
          log(`  ↻ ${w.name}: errore transitorio, riprovo una volta tra 3 s (${detail.slice(0, 120)})`);
          await new Promise((r) => setTimeout(r, 3000));
          continue;
        }
        const timing = { startedAt, finishedAt: new Date().toISOString(), durationMs: elapsedMs() };
        log(`  ✗ ${w.name}: ${detail}`);
        log(`  ⏱ ${w.name}: ${timing.durationMs} ms`);
        results.push({ name: w.name, id: e.workflowId ?? null, ...(e.workflowId ? { cleanedUp: e.cleanedUp === true } : {}),
          ok: false, error: detail, transitorio, steps: 0, expectedSteps: stepAttesi(w), ...timing });
        break;
      }
    }
  }
  return results;
}

export async function applyOne(w, { publish, memoria, adopt, skipDrifted, statusPerId, ledgerContext }) {
  /*
   * `allowDuplicateNames: true`: la location puo' avere doppioni che non sono
   * "il nostro" `w.name` (bozze Ask AI, workflow a mano di altri clienti...). Chi
   * decide se il nome CHE STIAMO SCRIVENDO e' ambiguo e' `findWorkflowRow`, che
   * filtra sul nome esatto — quello e' il solo doppione che deve fermare la run.
   *
   * Un workflow che l'inventario non conosce non si rilegge qui: la creazione legge la
   * lista nella sua attesa e si ferma se il nome e' comparso nel frattempo.
   */
  let esistente = findWorkflowRow(w.name, statusPerId);
  let ricordo = memoria.get(w.name);
  let reserved = null;
  let foto = null;
  let triggerOsservati = [];

  if (esistente) {
    const latest = findWorkflowRow(w.name, await listWorkflows({ allowDuplicateNames: true }));
    if (!latest || latest.id !== esistente.id || latest.status !== esistente.status) {
      throw new Error(`workflow "${w.name}" cambiato tra inventory e apply: ID/status non più coerenti`);
    }
    esistente = latest;
    const { wf: raw, triggers: liveTriggers } = await osserva(esistente.id);
    if (w.folderName) await verifyWorkflowFolder(w.folderName,esistente.id,raw.parentId);
    foto = fotoDa(esistente.id, raw, liveTriggers, esistente.status);
    triggerOsservati = liveTriggers;
    if (ledgerContext) {
      reserved = trustedReservedWorkflow({ ...ledgerContext, name: w.name,
        workflow: { ...raw, id: raw.id ?? raw._id }, triggers: liveTriggers, status: esistente.status });
      if (reserved) ricordo = { ...foto, id: reserved.id, recoveryReserved: true, nostro: true };
      else ricordo = workflowWriteReceipt({ ...ledgerContext, name: w.name, desired: w, snapshot: foto, allowUnobservedCompletion: true,
        live: { templates: raw.workflowData?.templates || [], triggers: liveTriggers }, fingerprint: impronta })
        || ricordoDiCreazioneDalLedger({ ...ledgerContext, name: w.name, foto, triggers: liveTriggers, desired: w }) || ricordo;
      if (!ricordo) throw new Error(`recovery write ownership or current observation unproved: ${w.name}`);
      if (ricordo.recoveryPartial && ricordo.save?.autoSave?.ok && ricordo.save?.commit?.ok && ricordo.save?.validate?.ok) {
        const checked = await revisionaUno(w, ricordo);
        if (checked.ok === true) {
          const back = await readBack(esistente.id);
          if (back.name !== w.name || back.version !== foto.version || back.impronta !== foto.impronta) {
            throw new Error(`workflow ${w.name} cambiato durante la verifica della ricevuta: nessuna riscrittura`);
          }
          updateWorkflowLedger(ledgerContext, w.name, row => ({ ...row, state: 'applied', observedFingerprint: back.impronta, observedVersion: back.version }));
          return { ...back, save: { ...ricordo.save, templates: chain(ricordo.desired.steps) }, triggerIds: ricordo.triggerIds, foreignTriggerIds: [],
            status: 'draft', ok: true, nostro: true, scritto: false, riusato: true, stepsOk: true, triggersOk: true,
            expectedSteps: stepAttesi(w), expectedTriggers: w.triggers.length };
        }
        if (ricordo.completionOnly) throw new Error(`uncertain write differs from desired readback: ${w.name}`);
      }
    }
    const d = decidiRiscrittura(w.name, foto, ricordo, { publish, adopt, skipDrifted });
    if (d.avviso) log('  · ' + d.avviso);
    if (d.via !== 'scrivi') {
      log(`  ${d.via === 'salta' ? '·' : '✗'} ${d.perche}`);
      return {
        ...foto,
        expectedSteps: stepAttesi(w),
        expectedTriggers: w.triggers.length,
        ok: false,
        // `scritto: false` e' quello che conta per l'artifact: fermato e saltato
        // sono la stessa cosa dal punto di vista della memoria — su questo
        // workflow non abbiamo scritto, quindi non abbiamo niente di nuovo da
        // ricordare. `saltato` distingue solo chi fa fallire la run e chi no.
        scritto: false,
        saltato: d.via === 'salta',
        error: d.perche,
        // Se non c'era un ricordo, questo workflow non e' nostro e non lo diventa
        // per il fatto di comparire nell'artifact: la riga serve alla consegna, non
        // alla memoria. `memoriaPrecedente` la scarta.
        nostro: !!ricordo,
      };
    }
    if (d.perche) log(`  ! sovrascrivo comunque (--adopt): ${d.perche}`);
  }

  let id = esistente?.id ?? null;
  const onId = async (nuovo) => {
    id = nuovo;
    if (ledgerContext) updateWorkflowLedger(ledgerContext, w.name, row => ({ ...row, id, state: 'write_intent', desired: w,
      observedFingerprint: foto?.impronta, observedVersion: foto?.version,
      operations: [...row.operations, { kind: 'apply', state: 'intent', id, at: new Date().toISOString() }] }));
    log(`${w.name} → ${id}`);
  };
  let primoStadio = true;
  const onStage = ledgerContext ? async event => {
    if (event.state === 'annullato') return recordWorkflowStage(ledgerContext, w.name, event);
    if (event.state === 'response') recordWorkflowStage(ledgerContext, w.name, event);
    const { wf: documento, triggers } = await osserva(id);
    const observed = fotoDa(id, documento, triggers, 'draft');
    // Un'osservazione con una version diversa dalla nostra e' il salvataggio di qualcun altro:
    // registrata, la recovery lo attribuirebbe a noi e lo riscriverebbe.
    const nostra = observed.version === event.versioneNostra;
    // Prima del primo intent: registrato dopo, lo snapshot farebbe nostra l'impronta di chi ha
    // salvato dopo la foto, e la recovery riscriverebbe il suo lavoro.
    if (primoStadio && foto && (observed.version !== foto.version || observed.impronta !== foto.impronta)) {
      throw new Error(`workflow ${w.name} cambiato fra decisione e scrittura (version ${foto.version} -> ${observed.version}), nessuna scrittura`);
    }
    primoStadio = false;
    if (event.state === 'intent') {
      const atteso = event.stage === 'workflow_put' && nostra
        ? { putSha256: improntaPut(w.name, event.templatesSha256, IMPOSTAZIONI_WORKFLOW, triggers), putVersion: observed.version + 1 } : {};
      recordWorkflowStage(ledgerContext, w.name, { ...event, ...atteso }, nostra ? observed : undefined);
    }
    else updateWorkflowLedger(ledgerContext, w.name, row => {
      const operations = [...row.operations];
      const index = operations.findLastIndex(op => op.stage === event.stage && op.state === 'response');
      operations[index] = { ...operations[index], osservato: true };
      return { ...row, operations, ...(nostra ? { observedFingerprint: observed.impronta, observedVersion: observed.version } : {}) };
    });
  } : undefined;
  const cancellabili = trigCancellabili({ esiste: !!esistente, ricordo, foto });
  let scritto;
  try {
    scritto = await scriviWorkflow(w, { esistente, triggerOsservati, versioneLetta: foto?.version, cancellabili, publish, onStage, onId, ledger: !!ledgerContext });
  } catch (error) {
    if (id && ledgerContext) {
      updateWorkflowLedger(ledgerContext, w.name, row => ({ ...row, id, state: 'write_uncertain', error: error.message }));
    }
    if (error.cleanedUp) log(`  cleanup verificato del workflow incompleto ${error.workflowId}`);
    throw error;
  }
  const { back, save, validateHaCambiatoIlWorkflow } = scritto;
  const ownedTriggerIds = w.triggers.length ? scritto.triggerCreati.map((trigger) => trigger.id) : [...cancellabili];
  let foreignTriggerIds = scritto.estranei.map((trigger) => trigger.id).filter(Boolean);

  const stepsOk = back.steps === stepAttesi(w);
  /*
   * Un trigger atteso che non torna e' il caso peggiore: il POST risponde 200 con
   * un id anche quando il trigger non si materializza mai (visto nei probe del repo
   * builder: postStatus 200, firebaseDoc null). Il workflow sembra pronto al cliente
   * e non parte.
   *
   * Contare non basta, e questa riga contava: `back.triggers.length >= attesi`
   * passava con un trigger del tipo sbagliato, o con un trigger estraneo lasciato
   * sul workflow al posto del nostro che non si e' materializzato. La review guarda
   * il tipo; qui si guardava solo quanti ce n'erano, e le due prove davano verdetti
   * diversi sullo stesso workflow.
   */
  const mancanti = tipiMancanti(w.triggers, back.triggers);
  const extra = tipiInPiu(w.triggers, back.triggers);
  const triggersOk = mancanti.length === 0 && extra.length === 0 && back.triggers.length === w.triggers.length;
  const commitOk = save.commit?.ok === true;
  const validateOk = save.validate?.ok === true;
  const allTriggerIds = Array.isArray(back.triggerIds) ? back.triggerIds : [];
  foreignTriggerIds = [...new Set([
    ...foreignTriggerIds,
    ...allTriggerIds.filter((id) => !ownedTriggerIds.includes(id)),
  ])];
  const spunteSpente = impostazioniDifformi(back.impostazioni);
  const impostazioniOk = spunteSpente.length === 0;
  const nomeOk = back.name === w.name;
  const ok = nomeOk && stepsOk && triggersOk && impostazioniOk && save.autoSave?.ok === true && commitOk && validateOk && !scritto.toccatoDaAltri;
  if (ledgerContext) updateWorkflowLedger(ledgerContext, w.name, row => ({ ...row, id,
    state: ok ? 'applied' : 'write_uncertain',
    ...(scritto.toccatoDaAltri ? {} : { observedFingerprint: back.impronta, observedVersion: back.version }), triggerIds: ownedTriggerIds,
    operations: [...row.operations, { kind: 'apply_result', state: ok ? 'verified' : 'uncertain', save, observedFingerprint: back.impronta }] }));

  log(`  ${ok ? '✓' : '✗'} riletti ${back.steps}/${stepAttesi(w)} step, ` +
      `${back.triggers.length}/${w.triggers.length} trigger`);
  if (!triggersOk) {
    log(`  ! trigger non conforme: mancanti=${mancanti.join(', ') || 'nessuno'}, extra=${extra.join(', ') || 'nessuno'}`);
  }
  if (!impostazioniOk) log(`  ! spunte del workflow non accese alla rilettura: ${spunteSpente.join(', ')}`);
  if (!save.autoSave?.ok) {
    log(`  ! auto-save non verificato (${save.autoSave?.kind ?? 'assente'} ${save.autoSave?.status ?? ''}): il canvas non e' provato.`);
  }
  if (scritto.toccatoDaAltri) log(`  ! una persona ha salvato ${w.name} dopo la nostra ultima scrittura: la rilettura non e' nostra, non la registro.`);
  if (validateHaCambiatoIlWorkflow) log(`  ! il validate ha cambiato il contenuto di ${w.name}: la prova e' quella riletta dopo.`);
  if (scritto.triggerNonOsservati.length) log(`  ! trigger ricordati ma non piu' sul workflow, lasciati stare: ${scritto.triggerNonOsservati.join(', ')}`);

  // L'impronta e gli id dei trigger sono la memoria della prossima run: senza,
  // il cancello del drift non ha niente con cui confrontare.
  return {
    ...back,
    triggerIds: ownedTriggerIds,
    foreignTriggerIds,
    name: w.name,
    ...(nomeOk ? {} : { nomeRiletto: back.name ?? null, error: 'nome diverso dopo la rilettura' }),
    status: foto?.status,
    expectedSteps: stepAttesi(w),
    expectedTriggers: w.triggers.length,
    stepsOk,
    triggersOk,
    impostazioniOk,
    save,
    validateHaCambiatoIlWorkflow,
    triggerMancanti: mancanti,
    triggerExtra: extra,
    ...(scritto.triggerNonOsservati.length ? { triggerNonOsservati: scritto.triggerNonOsservati } : {}),
    ok,
    nostro: true,
    ...(ricordo?.prova ? { prova: ricordo.prova } : {}),
  };
}

/**
 * Quali tipi di trigger attesi non si ritrovano sul server, contati come multiset:
 * due `contact_tag` attesi e uno solo riletto e' un trigger mancante, anche se il
 * totale torna perche' sul workflow ce n'era gia' un altro di tipo diverso.
 */
export function tipiMancanti(attesi, letti) {
  const rimasti = letti.map((t) => t.type);
  const mancanti = [];
  for (const t of attesi) {
    const i = rimasti.indexOf(t.type);
    if (i < 0) mancanti.push(t.type);
    else rimasti.splice(i, 1);
  }
  return mancanti;
}

export function tipiInPiu(attesi, letti) {
  const rimasti = letti.map((t) => t.type);
  for (const t of attesi) {
    const i = rimasti.indexOf(t.type);
    if (i >= 0) rimasti.splice(i, 1);
  }
  return rimasti;
}

async function runUnlocked() {
  /*
   * `--spec` e' obbligatorio, e prima aveva `specs/acme-sailing.run-a.json`
   * come default. Un default qui e' una trappola: chi dimentica la flag non
   * ottiene un errore, ottiene i workflow di Acme Sailing scritti nell'account
   * che ha davanti. Un comando che non sa cosa fare deve fermarsi.
   */
  const specArg = arg('--spec', null);
  if (!specArg) {
    console.error(
      '\nmanca --spec: non c\'e\' un default, di proposito.\n' +
      '  node bin/ghl.mjs plan  --client <slug> --spec specs/<file>.json\n'
    );
    process.exitCode = 2;
    return;
  }
  const specPath = resolveRepoPath(ROOT, specArg, '--spec');
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const semanticExecution = loadSemanticExecution({root:ROOT, artifactsDir:ARTIFACTS, spec, specPath, client:CLIENT, locationId:LOCATION});

  /*
   * La busta dello spec prima di tutto il resto. `compile()` la ricontrolla — e'
   * lui il punto di strozzatura — ma qui serve prima, perche' il nome del file di
   * piano contiene `spec.run`: senza, scriveremmo `plan.run-undefined.json` e la
   * review, che ha `spec.run || 'A'` scritto dentro, confronterebbe il server col
   * piano di un'altra run senza accorgersene.
   */
  const busta = checkSpec(spec);
  if (busta.length) {
    console.error(`\n\u2717 lo spec non e' utilizzabile:\n`);
    for (const e of busta) console.error('  - ' + e);
    console.error('');
    process.exitCode = 2;
    return;
  }

  const doApply = has('--apply');
  const publish = has('--publish');
  if (publish) {
    console.error('\n✗ --publish rifiutato: il percorso automatico è draft-only. La release richiede una procedura umana separata.\n');
    process.exitCode = 2;
    return;
  }
  const preflightErrors = preflightSpec(spec, { root: ROOT, requireSourceHash: doApply, requireClientSource: doApply });
  if (preflightErrors.length) {
    console.error('\n✗ preflight spec bloccante: nessuna chiamata GHL eseguita.');
    for (const error of preflightErrors) console.error('  - ' + error);
    process.exitCode = 1;
    return;
  }

  log('spec:', specPath);

  /*
   * Lo spec appartiene a questa location? E' il controllo che manca a tutti gli
   * altri: allowlist, allowWrite e conferma di identita' possono passare tutti e
   * tre mentre stiamo scrivendo i workflow di un altro cliente.
   *
   * In dry-run avvisa e prosegue: un piano non scrive niente, e vederlo puo'
   * essere legittimo. Su --apply si ferma prima di toccare l'account.
   */
  try {
    assertSpecMatchesLocation(ROOT, LOCATION, spec.client);
  } catch (e) {
    if (doApply) {
      console.error(`\n✗ ${e.message}\n`);
      process.exitCode = 1;
      return;
    }
    log('⚠ ' + String(e.message).split('\n')[0]);
    log('  il dry-run prosegue, ma --apply si fermera\' qui.');
  }

  // Da implement: l'inventario e' quello della discovery, riletto dopo il setup se il setup ha
  // scritto. L'impronta che implement passa lega il file a questa run: un inventario riscritto
  // da un'altra run nel frattempo non vale.
  let inv;
  if (has('--inventario-letto')) {
    const file = join(ARTIFACTS, 'discovery', 'inventory.json');
    const atteso = arg('--inventario-letto', '');
    // Impronta e contenuto dallo stesso buffer: fra due letture il file puo' cambiare.
    const letto = existsSync(file) ? readFileSync(file) : null;
    if (!/^[0-9a-f]{64}$/.test(atteso) || !letto || createHash('sha256').update(letto).digest('hex') !== atteso) {
      console.error(`\n✗ --inventario-letto: ${file.replace(ROOT + '/', '')} non e' l'inventario letto da implement per questa run (impronta ${atteso || 'assente'}). Rilancia implement.\n`);
      process.exitCode = 1;
      return;
    }
    inv = JSON.parse(letto.toString('utf8'));
  } else inv = await inventory();
  let ledgerContext = null;
  if (doApply && has('--recover-identities')) {
    const path = manifestFile(ARTIFACTS, spec.run);
    const m = loadManifest(path);
    if (publish || !m || m.client !== CLIENT || m.locationId !== LOCATION || m.specSha256 !== sha256File(specPath)
      || m.phases.identity?.status !== 'passed') throw new Error('recovery identity binding is not proved');
    const selected = process.argv.flatMap((v, i) => v === '--only-workflow' ? [process.argv[i + 1]] : []);
    if (!selected.length) throw new Error('recovery requires an explicit workflow selection');
    ledgerContext = { root: ROOT, client: CLIENT, run: spec.run, manifestPath: path };
    const reservation = await ensureWorkflowIdentities({ ...ledgerContext, spec, inventory: inv,
      onlyNames: selected, trustedReceipts: memoriaPrecedente(ARTIFACTS, spec.run) });
    if (reservation.blocked.length) throw new Error(`workflow identities protected: ${reservation.blocked.map(r => r.name + ': ' + r.error).join('; ')}`);
    inv = reservation.inventory;
  }
  const specSha256 = sha256File(specPath);
  const recipientPolicy = {
    ...(spec.recipient_policy || {}),
    ...(process.env.GHL_RECIPIENT_MODE ? { environment: process.env.GHL_RECIPIENT_MODE } : {}),
    ...(process.env.GHL_TEST_RECIPIENT_FALLBACK_EMAIL ? { testRecipientFallbackEmail: process.env.GHL_TEST_RECIPIENT_FALLBACK_EMAIL } : {}),
    // Il destinatario di servizio per task e notifiche a persone che non sono ancora
    // utenti GHL: e' l'attore di clients/<slug>.env, presente in ogni membership.
    ...(process.env.GHL_USER_ID ? { serviceAssigneeUserId: process.env.GHL_USER_ID } : {}),
  };
  const allowRule = loadAllowlist(ROOT)[LOCATION] || {};
  recipientPolicy.allowlistEnvironment = allowRule.environment || null;
  const virginTestRatified = recipientPolicy.environment === 'virgin-test'
    && allowRule.environment === 'virgin-test';
  if (recipientPolicy.environment === 'virgin-test' && !virginTestRatified) {
    recipientPolicy.environment = 'customer';
  }
  if (recipientPolicy.allowUniqueFuzzy === true && !virginTestRatified) {
    recipientPolicy.allowUniqueFuzzy = false;
  }
  const proposalFile = join(ARTIFACTS, `proposal.run-${spec.run}.json`);
  const resolutionFile = join(ARTIFACTS, `recipient-resolution.run-${spec.run}.json`);
  const priorManifest = loadManifest(manifestFile(ARTIFACTS, spec.run));
  let proposal = null;
  let proposalErrors = [];
  if (existsSync(proposalFile)) {
    try {
      proposal = JSON.parse(readFileSync(proposalFile, 'utf8'));
      proposalErrors = validateRecipientProposal(proposal, {
        client: CLIENT,
        locationId: LOCATION,
        companyId: COMPANY,
        run: spec.run,
        specSha256,
      });
      if (proposalErrors.length) {
        const structuralErrors = proposalErrors.filter((error) => !/selezione non approvata/.test(error));
        if (structuralErrors.length) {
          log(`⚠ proposal ignorata: ${proposalErrors.join('; ')}`);
          proposal = null;
        } else {
          log(`? proposal in attesa di approvazione: ${proposalErrors.length} selezione/i`);
        }
      }
    } catch (error) {
      proposalErrors = [`proposal illeggibile: ${String(error.message || error).slice(0, 160)}`];
      log(`⚠ ${proposalErrors[0]}`);
    }
  }
  let resolutionArtifact = null;
  if (existsSync(resolutionFile)) {
    try {
      const candidate = JSON.parse(readFileSync(resolutionFile, 'utf8'));
      const evidence = priorManifest?.phases?.resolution?.evidence;
      const canonicalResolutionPath = `artifacts/${CLIENT}/recipient-resolution.run-${spec.run}.json`;
      const registered = evidence?.present === true
        && evidence.path === canonicalResolutionPath
        && evidence.sha256 === sha256File(resolutionFile);
      const errors = !priorManifest?.manifestId || priorManifest.schemaVersion !== 2
        ? ['manifest v2 corrente assente: resolution precedente non riusabile']
        : !registered
          ? ['resolution precedente non coincide con l evidence registrata nel manifest']
          : validateRecipientResolutionArtifact(candidate, {
          client: CLIENT,
          locationId: LOCATION,
          companyId: COMPANY,
          manifestId: priorManifest.manifestId,
          resolverVersion: RECIPIENT_RESOLVER_VERSION,
          inventorySha256: inventoryFingerprint(inv),
          run: spec.run,
          specSha256,
        });
      if (errors.length) log(`⚠ risoluzione precedente non riusabile: ${errors.join('; ')}`);
      else resolutionArtifact = candidate;
    } catch (error) {
      log(`⚠ risoluzione precedente illeggibile: ${String(error.message || error).slice(0, 160)}`);
    }
  }
  /*
   * Prefisso per run. I due spec generano gli stessi nomi di workflow, e due di
   * quei nomi esistono gia' sulla location perche' configurati a mano. Senza
   * prefisso la RUN B sovrascriverebbe la RUN A e entrambe cancellerebbero il
   * lavoro manuale: `createWorkflow` e' idempotente sul nome, che qui e' una
   * lama a doppio taglio. Con il prefisso le due run convivono e si confrontano.
   */
  const prefix = arg('--prefix', `[${spec.run}] `);
  if (!/^\[[A-Za-z0-9_-]{1,32}\] $/.test(prefix)) {
    console.error('\n✗ prefisso run non valido: usa una label non vuota come "[A] ".\n');
    process.exitCode = 1;
    return;
  }
  const workflowLayout = loadWorkflowLayout(spec, { artifactsDir:ARTIFACTS, inventory:inv, prefix });
  const preview = doApply ? null : previewSetupInventory(spec, inv, { workflowLayout });
  const compileOptions = {
    workflowLayout,
    fromName: FROM_NAME,
    fromEmail: FROM_EMAIL,
    recipientPolicy,
    recipientProposals: proposalEntriesByPath(proposal),
    resolutionArtifact,
    client: CLIENT,
    manifestId: priorManifest?.manifestId ?? null,
    // Con source_sha256 il preflight ha gia' provato che il documento sta nella radice e combacia.
    source: spec.source_sha256 ? readFileSync(resolveRepoPath(ROOT, spec.source_doc, 'documento sorgente'), 'utf8') : null,
  };
  const compilePlan = (inventory) => {
    const compiled = compile(spec, inventory, compileOptions);
    for (const question of sender.questions) {
      if (!compiled.openQuestions.includes(question)) compiled.openQuestions.push(question);
    }

    return semanticExecution ? constrainPlan(compiled, semanticExecution, workflowLayout) : compiled;
  };
  let c = compilePlan(preview?.inventory ?? inv);
  log(`prefisso nomi: "${prefix}" (i workflow configurati a mano restano intatti)`);
  const outDir = ARTIFACTS;
  mkdirSync(outDir, { recursive: true });
  const workflowNames = layoutNames(workflowLayout);
  // Un piano senza --apply e' una prova: non tocca manifest, piano ne' ricevute della run.
  if (!doApply) {
    report(c, spec);
    const previewPlan = { ...c, previewOnly:true, plannedResources:preview.plannedResources,
      pendingConfiguration:sender.pendingConfiguration, client:CLIENT, run:spec.run,
      locationId:LOCATION, specSha256 };
    writeArtifactJson(join(outDir, `preview-plan.run-${spec.run}.json`), previewPlan);
    writePreview(outDir, previewPlan);
    process.exitCode = c.globalErrors.length || !workflowNames.length ? 1 : c.plan.length < workflowNames.length ? 3 : 0;
    return;
  }
  const initialized = initializeManifest({
    root: ROOT,
    artifactsDir: outDir,
    client: CLIENT,
    location: LOCATION,
    run: spec.run,
    specPath,
    spec,
    workflowNames,
    workflowLayout,
  });
  const manifestFilePath = initialized.file;
  process.env.RUN = spec.run;
  process.env.GHL_SPEC_SHA256 = initialized.manifest.specSha256;
  if (doApply && initialized.manifest.phases.identity?.status !== 'passed') {
    console.error('\n✗ apply bloccato: manca identity preflight passato nel manifest della stessa run.');
    console.error('  esegui prima `node scripts/preflight-identity.mjs` con lo stesso --client/--spec.\n');
    process.exitCode = 1;
    return;
  }

  /*
   * I destinatari interni alla prima run. Un passo che nomina un altro workflow dello
   * stesso spec (add_to_workflow, remove_from_workflow) vuole il suo id, e alla prima
   * run quel workflow non esiste: il chiamante restava fuori (cedar-tech AI1:
   * 6 su 61; highcourt-events AI1: 3 su 29). Chi chiama si decide con la stessa
   * compilazione del piano (proposta approvata, risoluzione precedente, manifest), dove
   * i soli workflow dello spec sono previsti; dopo l'identity provata si riservano col
   * ledger i destinatari assenti (POST con ricevuta, nome, draft, riletti) e si
   * ricompila contro l'inventario che li elenca. Nessun id indovinato.
   */
  const reservedNames = new Set();
  let reservationContext = null;
  if (doApply && !ledgerContext && !has('--only-workflow') && prefix === `[${spec.run}] `) {
    const planned = compile(spec, { ...inv, workflowsPublic: previewSetupInventory(spec, inv, {workflowLayout}).inventory.workflowsPublic }, compileOptions);
    const targets = siblingReservationTargets(spec, {
      workflowLayout,
      applicable: (semanticExecution ? constrainPlan(planned, semanticExecution, workflowLayout) : planned).workflowResults.filter((row) => row.applicable).map((row) => row.name),
      liveNames: (inv.workflowsPublic || []).map((row) => row.name).filter(Boolean),
    });
    if (targets.length) {
      log(`riservo ${targets.length} workflow nominati da altri passi dello spec: ${targets.join(', ')}`);
      reservationContext = { root: ROOT, client: CLIENT, run: spec.run, manifestPath: manifestFilePath };
      const reservation = await ensureWorkflowIdentities({ ...reservationContext, spec, inventory: inv,
        onlyNames: targets, includeDependencies: false });
      for (const row of reservation.blocked) log(`  ✗ riserva non fatta: ${row.name}: ${row.error}`);
      for (const name of Object.keys(reservation.identities)) reservedNames.add(name);
      inv = reservation.inventory;
      c = compilePlan(inv);
    }
  }

  if (proposal && proposalFile) {
    recordPhase({
      root: ROOT,
      manifestFilePath,
      phase: 'proposal',
      artifactFile: proposalFile,
      status: proposalErrors.length ? 'partial' : 'passed',
      extra: { proposalSha256: proposalFingerprint(proposal), proposalErrors },
    });
  }
  const resolution = createRecipientResolutionArtifact({
    client: CLIENT,
    locationId: LOCATION,
    companyId: COMPANY,
    run: spec.run,
    manifestId: initialized.manifest.manifestId,
    specSha256: initialized.manifest.specSha256,
    inventorySha256: inventoryFingerprint(inv),
    resolverVersion: c.recipientResolverVersion,
    policy: recipientPolicy,
    proposalSha256: proposal ? proposalFingerprint(proposal) : null,
    entries: c.recipientResolutions,
  });
  writeArtifactJson(resolutionFile, resolution);
  const resolutionStatus = (c.workflowResults || []).some((row) =>
    [RECIPIENT_OUTCOMES.APPROVAL, RECIPIENT_OUTCOMES.BLOCKED].includes(row.outcome)) ? 'partial' : 'passed';
  recordPhase({
    root: ROOT,
    manifestFilePath,
    phase: 'resolution',
    artifactFile: resolutionFile,
    status: resolutionStatus,
    extra: {
      inventorySha256: resolution.inventorySha256,
      resolutionSha256: resolutionFingerprint(resolution),
      proposalSha256: resolution.proposalSha256,
      proposalErrors,
    },
  });

  report(c, spec);
  const planFile = join(outDir, `plan.run-${spec.run}.json`);
  if (ledgerContext) {
    const journal = loadManifest(ledgerContext.manifestPath)?.workflowRecovery?.workflows || {};
    c.plan = c.plan.map(w => journal[w.name]?.desired && sameCompiledWorkflow(journal[w.name].desired, w)
      ? structuredClone(journal[w.name].desired) : w);
  }
  writeArtifactJson(planFile, {
    ...c,
    ...(semanticExecution ? {semanticExecution} : {}),
    plannedResources: preview?.plannedResources ?? [],
    pendingConfiguration: sender.pendingConfiguration,
    client: CLIENT,
    run: spec.run,
    locationId: LOCATION,
    manifestId: initialized.manifest.manifestId,
    specSha256: initialized.manifest.specSha256,
    inventorySha256: resolution.inventorySha256,
    resolutionSha256: resolutionFingerprint(resolution),
    proposalSha256: resolution.proposalSha256,
  });
  recordPhase({
    root: ROOT,
    manifestFilePath,
    phase: 'plan',
    artifactFile: planFile,
    status: c.globalErrors.length
      ? 'failed'
      : (workflowNames.length === 0
        ? 'failed'
        : (c.plan.length < workflowNames.length ? 'partial' : 'passed')),
    extra: {
      ...(semanticExecution ? {semanticExecution} : {}),
      workflowCount: c.plan.length,
      workflowExpected: workflowNames.length,
      blocked: (c.workflowResults || []).filter((row) => !row.applicable).length,
      inventorySha256: resolution.inventorySha256,
      resolutionSha256: resolutionFingerprint(resolution),
    },
  });

  if (c.globalErrors.length) {
    log('run interrotta: risolvi gli errori bloccanti nello spec.');
    process.exitCode = 1;
    return;
  }
  if (workflowNames.length === 0) {
    log('run interrotta: lo spec non contiene workflow da compilare.');
    process.exitCode = 1;
    return;
  }
  /*
   * Il cancello sui buchi: si scrive in draft con le marche dentro, non si pubblica.
   *
   * Fino a ieri `implement.mjs` stampava «rilancia con --publish quando la checklist
   * manuale e' chiusa» — un consiglio a schermo, non un controllo. Con 15 domande
   * aperte e 24 voci manuali, `--publish` sarebbe partito lo stesso.
   *
   * Il draft le tiene apposta: una marca dentro un workflow non pubblicato e' visibile
   * a chi apre il canvas, e sparisce solo quando qualcuno mette il dato vero. Un buco
   * riempito in silenzio, invece, si scopre dal contatto che riceve il messaggio.
   */
  const buchi = buchiDelPiano(c.plan);
  if (buchi.length) {
    log(`${buchi.length} buchi da confermare: restano nel draft, e sono in fondo al documento di consegna.`);
    if (publish) {
      console.error(`\n\u2717 --publish rifiutato: ${buchi.length} dati non confermati nei testi.\n`);
      for (const b of buchi.slice(0, 10)) {
        console.error(`  - ${b.workflow}\n      ${b.step ?? '—'} · ${b.campo}: ${b.cosa}`);
      }
      if (buchi.length > 10) console.error(`  ... e altri ${buchi.length - 10}.`);
      console.error(
        `\n  Sono i fatti che il documento del cliente non dava e che l'agent non ha\n` +
        `  inventato. Riempili nello spec e rilancia; la pubblicazione resta una procedura umana.\n` +
        `  Per scrivere i draft senza pubblicarli: togli --publish.\n`
      );
      process.exitCode = 2;
      return;
    }
  }

  if (!hasSession()) {
    log('sessione admin assente: `npm run session` prima di --apply.');
    process.exitCode = 1;
    return;
  }

  /*
   * Cosa c'e' gia' sul server, e cosa ci avevamo lasciato noi.
   *
   * La lista serve per lo `status`: `getWorkflow` non lo porta, la riga della
   * lista si'. Ed e' l'unico modo per sapere se il workflow che stiamo per
   * riscrivere e' pubblicato — cioe' se sta girando su contatti veri.
   *
   * `allowDuplicateNames: true`: su test-location e non solo, la location porta
   * doppioni che non sono nostri (bozze Ask AI di run precedenti, workflow a
   * mano...). L'ambiguita' che deve fermare `apply` e' solo quella su un nome
   * DELLO SPEC — `findWorkflowRow`, chiamato per ogni `w.name` dentro `applyOne`,
   * e' il punto che la scopre. Rifiutare qui la lista intera per un doppione che
   * non c'entra fermava una run su un account che nessuno dei due workflow
   * riguardava.
   */
  const memoria = memoriaPrecedente(outDir, spec.run);
  const onlyNames=new Set(process.argv.flatMap((value,index)=>value==='--only-workflow' ? [process.argv[index+1]] : []));
  if(onlyNames.size) {
    const manifest=loadManifest(manifestFile(outDir,spec.run));
    if(!manifest.specRevision?.archiveRoot)throw new Error('selective recovery requires explicit spec revision');
    const oldPlanPath=resolveRepoPath(ROOT,`${manifest.specRevision.archiveRoot}/artifacts/${CLIENT}/plan.run-${spec.run}.json`,'prior plan');
    const oldPlan=JSON.parse(readFileSync(oldPlanPath)).plan;
    if([...onlyNames].some(n=>!c.plan.some(w=>w.name===n)))throw new Error('selected workflow not in plan');
    c.plan=c.plan.map(w=>{
      if(onlyNames.has(w.name))return w;
      // Senza ricordo non si riusa ne' si scrive (selectiveReuseOwnership): il confronto
      // col piano archiviato non protegge niente e fermava il selezionato.
      if(!memoria.has(w.name))return w;
      const previous=oldPlan.find(p=>p.name===w.name);
      if(!previous || !sameCompiledWorkflow(w,previous))throw new Error(`unselected workflow changed: ${w.name}`);
      return previous;
    });
    // Preserve the old generated node IDs only after proving the resolved plan is unchanged.
    const planFile=join(outDir,`plan.run-${spec.run}.json`);
    const persisted=JSON.parse(readFileSync(planFile));persisted.plan=c.plan;
    writeArtifactJson(planFile,persisted);
    recordPhase({root:ROOT,manifestFilePath:manifestFile(outDir,spec.run),phase:'plan',artifactFile:planFile,status:semanticExecution?.partial?'partial':'passed',extra:semanticExecution?{semanticExecution}:{}});
  }
  const statusPerId = await listWorkflows({ allowDuplicateNames: true });
  const adopt = has('--adopt');
  const skipDrifted = has('--skip-drifted');
  if (memoria.size) log(`memoria della run precedente: ${memoria.size} workflow`);
  if (adopt) log('⚠ --adopt: sovrascrivo anche cio\' che risulta modificato o non nostro.');
  if (skipDrifted) log('--skip-drifted: cio\' che non torna viene saltato, non fa fallire la run.');

  log(publish ? 'scrivo e PUBBLICO...' : 'scrivo in draft...');
  /*
   * Corte AI1, 04/10: `--adopt --only-workflow` ha scritto due workflow e poi il riuso
   * selettivo ha lanciato un'eccezione. applied.json restava quello vecchio: le due
   * scritture non avevano ne' riga ne' ownership, e la recovery le fermava per sempre.
   * Un'eccezione dentro apply ora chiude la ricevuta con cio' che e' stato completato,
   * registra apply come failed e solo dopo si rilancia.
   */
  const results = [];
  let interrotta = null, fermo = null;
  try {
    await apply(c, { publish, memoria, adopt, skipDrifted, statusPerId, onlyNames, ledgerContext,
      reservationContext, reservedNames, results });
  } catch (error) {
    interrotta = error;
    fermo = c.plan.find((w) => !results.some((r) => r.name === w.name));
    log(`  ✗ apply interrotto${fermo ? ` su ${fermo.name}` : ''}: ${String(error.message || error).slice(0, 200)}`);
    if (fermo) results.push({ name: fermo.name, ok: false, scritto: false, error: String(error.message || error).slice(0, 200),
      steps: 0, expectedSteps: stepAttesi(fermo) });
  }
  const blockedResults = (c.workflowResults || [])
    .filter((row) => !row.applicable)
    .map((row) => ({
      name: row.name,
      ok: false,
      scritto: false,
      saltato: false,
      blocked: true,
      outcome: row.outcome,
      error: (row.errors || []).join('; ') || 'workflow bloccato prima della scrittura',
      errors: row.errors || [],
      warnings: row.warnings || [],
      steps: 0,
      expectedSteps: 0,
      expectedTriggers: 0,
      nostro: false,
    }));
  const allResults = [...results, ...blockedResults];

  // Ogni stato attestato deve appartenere all'unica riga finale con quell'ID e quel nome.
  // Se la lista cade, la ricevuta si scrive lo stesso con lo stato non verificato, apply
  // risulta failed e si rilancia l'errore che ha interrotto la run, se c'era.
  let listaFinale = null;
  try {
    listaFinale = await listWorkflows({ allowDuplicateNames: true });
  } catch (error) {
    interrotta ??= error;
    log(`  ✗ lista finale non letta: ${String(error.message || error).slice(0, 200)}`);
  }
  for (const r of allResults) {
    if (r.scritto === false && !r.riusato) continue;
    if (!listaFinale) { delete r.status; r.statoDaLista = false; r.statusOk = null; r.ok = false; continue; }
    const righe = listaFinale.filter(row => row.id === r.id || row.name === r.name);
    const presente = righe.length === 1 && righe[0].id === r.id && righe[0].name === r.name;
    r.status = presente ? righe[0].status : undefined;
    r.statoDaLista = r.status !== undefined;
    r.statusOk = publish ? r.status === 'published' : r.status === 'draft';
    if (!r.statusOk) {
      r.ok = false;
      // Il 14/09/2026 questo ramo ha scritto «PUBBLICATO: sta girando su contatti reali»
      // per 19 workflow che semplicemente non c'erano piu' (cancellati dal cleanup dopo
      // un errore). Un allarme falso su una frase cosi' grave insegna a ignorarla.
      r.error = !presente
        ? 'identità del workflow non provata dalla lista finale: riga assente, ambigua o diversa per ID o nome'
        : publish
          ? `chiesto --publish ma sul server risulta "${r.status ?? 'mai pubblicato'}"`
          : `scritto in draft ma sul server risulta "${r.status ?? 'sconosciuto'}": se e' PUBBLICATO sta girando su contatti reali`;
      log(`  ✗ ${r.name}: ${r.error}`);
    }
  }

  /*
   * L'artifact e' la memoria della prossima run, e per cio' su cui NON abbiamo
   * scritto va riscritto il ricordo VECCHIO, non la foto di adesso. Due ragioni,
   * e la seconda l'ha trovata la prova dal vivo, non il ragionamento:
   *
   *  - se la riga sparisse, al giro dopo non ci sarebbe piu' un ricordo e un
   *    workflow nostro verrebbe trattato come lavoro di qualcun altro;
   *  - se ci scrivessimo l'impronta di adesso — cioe' quella *modificata* — il
   *    drift risulterebbe risolto per il solo fatto di essere stato segnalato una
   *    volta. Il cancello si sarebbe spento da solo al secondo tentativo, che e'
   *    peggio di non averlo: avvisa una volta e poi sovrascrive in silenzio.
   *    Il drift resta aperto finche' qualcuno non lo chiude con `--adopt`.
   */
  const daScrivere = evidenceRowsForResults(allResults, memoria, c.plan);
  // Cio' che la run interrotta non ha raggiunto resta com'era: il ricordo precedente, intatto.
  // Lo stesso per il workflow su cui un errore transitorio l'ha fermata: non dice niente di lui.
  if (interrotta) {
    if (fermo && memoria.has(fermo.name) && erroreTransitorio(String(interrotta.message || interrotta))) {
      daScrivere[daScrivere.findIndex((r) => r.name === fermo.name)] = memoria.get(fermo.name);
    }
    daScrivere.push(...c.plan.filter((w) => !daScrivere.some((r) => r.name === w.name) && memoria.has(w.name))
      .map((w) => memoria.get(w.name)));
  }
  const appliedFile = join(outDir, `applied.run-${spec.run}.json`);
  /*
   * Una run che non ha scritto NIENTE e non aveva memoria (fermata al cancello su ogni
   * workflow) non deve sovrascrivere l'applied.json della run buona precedente: e' la
   * memoria che il tentativo successivo, corretto, vorrebbe leggere. Pine Hill Studio,
   * 15/09 00:04: da 105 KB con 15 righe ok a 25 KB con tutte ok=false.
   */
  const haScritto = results.some((r) => r.scritto !== false);
  if (haScritto || memoria.size > 0 || !existsSync(appliedFile)) {
    writeArtifactJson(appliedFile, daScrivere);
  } else {
    log(`applied.run-${spec.run}.json NON riscritto: nessuna scrittura in questa run e nessuna memoria letta; il file precedente resta la memoria.`);
  }

  const saltati = results.filter((r) => r.saltato);
  const bad = results.filter((r) => !r.ok && !r.saltato && !r.blocked);
  const localBlocks = blockedResults.length + results.filter((r) => r.blocked).length;
  const conformiRilettura = results.filter((result) => result.ok && !result.saltato).length;
  log(`fatto: ${conformiRilettura}/${allResults.length} workflow conformi alla rilettura.`);
  if (saltati.length) log(`saltati (${saltati.length}): ${saltati.map((s) => s.name).join(', ')}`);
  if (localBlocks) log(`in attesa (${localBlocks}): ${[...results.filter((r) => r.blocked), ...blockedResults].map((s) => s.name).join(', ')}`);
  const soloTransitori = bad.length > 0 && bad.every((b) => b.transitorio) && conformiRilettura > 0;
  if (bad.length && !soloTransitori) {
    log('non tornano:', bad.map((b) => b.name).join(', '));
    process.exitCode = 1;
  } else if (bad.length) {
    // Il server ha ceduto su qualcuno, il resto e' scritto e riletto: la consegna
    // prosegue come PARZIALE e il referto dice cosa manca. Una ri-run scrive solo quelli.
    log(`parziale: ${bad.length} workflow non scritti per errore del server (${bad.map((b) => b.name).join(', ')}); review e consegna proseguono.`);
    process.exitCode = 3;
  } else if (localBlocks || saltati.length) {
    process.exitCode = 3;
  }
  recordPhase({
    root: ROOT,
    manifestFilePath,
    phase: 'apply',
    artifactFile: appliedFile,
    status: (interrotta || (bad.length && !soloTransitori))
      ? 'failed'
      : ((bad.length || localBlocks || saltati.length)
        ? 'partial'
        : (results.length > 0 ? 'passed' : 'failed')),
    extra: {
      total: allResults.length,
      applied: results.length,
      failed: bad.length,
      skipped: saltati.length,
      blocked: localBlocks,
      ...(interrotta ? { interrotta: String(interrotta.message || interrotta).slice(0, 200) } : {}),
    },
  });
  if (interrotta) throw interrotta;
}

export async function run() {
  if (!has('--apply')) return runUnlocked();
  const release = acquireRunLock({ root: ROOT, client: CLIENT, phase: 'apply' });
  try {
    return await runUnlocked();
  } finally {
    release();
  }
}

if (isMain(import.meta.url)) await run();
