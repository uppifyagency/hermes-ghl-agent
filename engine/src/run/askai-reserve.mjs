import {loadSemanticExecution} from './semantic-scope.mjs';
import { loadWorkflowLayout, layoutEntry, planWorkflowLayout, legacyFinalName } from './workflow-layout.mjs';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { reserveErrors } from '../compile/askai-reserve.mjs';
import { manifestFile, recordPhase, writeArtifactJson, writeArtifactText } from './manifest.mjs';
import { estraiPrompt, fondiReferto, statoRiserva, USCITA } from './askai-esito.mjs';
import { ASKAI_TYPICAL_ATTEMPT_MS, attemptBudgetStop, resolveLaneWindow } from './askai-lane.mjs';
import { PROMPT_VERSIONE, testoVoceRiserva, nomeServizio } from '../askai/regole.mjs';
import { reserveInterruption } from './askai-ui-denial.mjs';
import { recordedAccessDecision } from './access-block.mjs';
import { catture } from './proprieta-run.mjs';
import { capVoce, generazioniResidue, registroLane } from '../askai/budget.mjs';
import { attesaDellaRipresa, vociTentate } from './ripresa-askai.mjs';

/** La cartella di cattura del prompt n, qualunque sia lo slug del nome. */
function cartellaCattura(base, n) {
  const prefisso = `${String(n).padStart(2, '0')}-`;
  try {
    const entry = readdirSync(base, { withFileTypes: true }).find((x) => x.isDirectory() && x.name.startsWith(prefisso));
    return entry ? join(base, entry.name) : null;
  } catch { return null; }
}

export function prepareReserve({ root, artifactsDir, client, locationId, run, spec, specPath, serviceUserId = process.env.GHL_USER_ID }) {
  const errors = reserveErrors(spec);
  if (errors.length) throw new Error(errors.join('; '));
  const eligibility=loadSemanticExecution({root,artifactsDir,spec,specPath,client,locationId,run});
  const items = (spec.askai_reserve || []).filter(item=>!eligibility || eligibility.approved.includes(item.name));
  if (!items.length) return null;
  if (!/^[A-Za-z0-9_-]{1,15}$/.test(run)) throw new Error('run troppo lunga per riserva separata');
  const specSha256 = createHash('sha256').update(readFileSync(specPath)).digest('hex');
  const file = join(artifactsDir, `askai-reserve.run-${run}.json`);
  const reserveRun = run + 'R';
  const promptsPath = join(artifactsDir, 'prompts', `${client}.riserva-askai.run-${run}.md`);
  const previousReserve = existsSync(file) ? JSON.parse(readFileSync(file)) : null;
  // Una ricevuta gia' scritta si ricompone con la sua versione: senza campo e' la v1 storica.
  const promptVersione = previousReserve ? previousReserve.promptVersione ?? 1 : PROMPT_VERSIONE;
  const inventoryFile = join(artifactsDir, 'discovery', 'inventory.json');
  const servizio = previousReserve ? previousReserve.servizio ?? null
    : nomeServizio({ inventory: existsSync(inventoryFile) ? JSON.parse(readFileSync(inventoryFile, 'utf8')) : null, userId: serviceUserId });
  const workflowLayout = previousReserve && !previousReserve.workflowLayout
    ? planWorkflowLayout({...spec,run},{priorManifest:{expectedWorkflowNames:(spec.workflows||[]).map(w=>legacyFinalName(run,w.name))}})
    : loadWorkflowLayout({...spec,run},{artifactsDir});
  const prompts = items.map((item, index) => {
    const identity = layoutEntry(workflowLayout,item.name,'reserve');
    const name = identity.finalName;
    return { name, folderName:identity.folderName, source_section: item.source_section, reason: item.reason,
      text: testoVoceRiserva({ nome: name, voce: item, versione: promptVersione, servizio }) };
  });
  const promptText = prompts.map(p => '```text\n' + p.text + '\n```').join('\n\n') + '\n';
  const promptSha256 = createHash('sha256').update(promptText).digest('hex');
  if (existsSync(file)) {
    const previous = JSON.parse(readFileSync(file));
    if (previous.specSha256 !== specSha256 || previous.locationId !== locationId || previous.client !== client || previous.run !== run) throw new Error('riserva precedente con binding diverso');
    if (previous.promptSha256 !== promptSha256 || !existsSync(promptsPath) || createHash('sha256').update(readFileSync(promptsPath)).digest('hex') !== promptSha256) throw new Error('prompt riserva alterato o non legato allo spec');
    return { ...previous, file, promptsPath };
  }
  writeArtifactText(promptsPath, promptText);
  const result = { schemaVersion: 1, workflowLayout, client, locationId, run, reserveRun, specSha256,
    status: 'pending', promptSha256, promptVersione, servizio, promptsPath: relative(root, promptsPath), items: prompts.map(({text, ...item}) => item) };
  writeArtifactJson(file, result);
  return { ...result, file, promptsPath };
}

function writeReserve(reserve, options) {
  const { file, ...saved } = reserve;
  saved.promptsPath = relative(options.root, reserve.promptsPath);
  writeArtifactJson(file, saved);
}

function deferForAccess(reserve, options) {
  const access = recordedAccessDecision(options.artifactsDir, { client: options.client, locationId: options.locationId, surface: 'ui' });
  if (access.state === 'clear') return false;
  reserve.status = 'deferred-access';
  reserve.reason = 'non tentato: vincolo di accesso UI/Ask AI registrato in recovery-access.json; API e stato account restano distinti.';
  writeReserve(reserve, options);
  return true;
}

function interruptedWorkflows(reserve, options, interrupted) {
  const base = join(options.artifactsDir, 'askai', reserve.reserveRun);
  return reserve.items.map((item, index) => {
    const n = index + 1;
    const dir = join(base, `${String(n).padStart(2, '0')}-`);
    let promptDir = null;
    try { promptDir = readdirSync(join(base)).find(name => name.startsWith(`${String(n).padStart(2, '0')}-`) && statSync(join(base, name)).isDirectory()); } catch {}
    const path = promptDir ? join(base, promptDir) : dir;
    const esitoFile = join(path, 'esito.json');
    if (existsSync(esitoFile)) {
      try {
        const esito = JSON.parse(readFileSync(esitoFile));
        return { ...esito, attempted: esito.attempted !== false, nonTentata: esito.nonTentata ?? esito.attempted === false };
      } catch {}
    }
    let tentativi = 0;
    try { tentativi = readdirSync(path).filter(name => /^tentativo-[0-9]+$/.test(name) && statSync(join(path, name)).isDirectory()).length; } catch {}
    if (tentativi > 0) return {
      n, nomeRichiesto: item.name, attempted: true, nonTentata: false, ok: false,
      esito: 'vuoto', causa: 'interrotta', tentativi,
      interruption: interrupted,
      errore: `lane Ask AI interrotta (${interrupted?.signal ?? 'causa sconosciuta'}) prima della chiusura della voce`,
    };
    return {
      n, nomeRichiesto: item.name, attempted: false, nonTentata: true, ok: false,
      esito: 'vuoto', causa: 'interrotta-non-tentato', tentativi: 0,
      errore: 'non tentato: lane Ask AI interrotta prima dell\'avvio della voce',
    };
  });
}

/**
 * Il registro della riserva e' `applied.run-<R>.json`: lo leggono la ripresa, la
 * consegna e `reset-owned`. La lane scrive invece `lane.run-<R>.json`. Finche' il
 * registro non imparava dalla lane restava fermo al primo giro, e il 26/10/2026 su
 * oak-street-bakery la consegna dichiarava 3 workflow su 18 mentre sul CRM ne esistevano
 * sette. La fusione non promuove verdetti: recupera le righe che solo il registro
 * conosce e, per le altre, l'id e la provenienza della generazione.
 */
/**
 * Cio' che la cattura della voce sa e il referto ha perso: l'id del workflow e la
 * provenienza della generazione che lo riguarda. Mai il verdetto. Una voce declassata
 * resta declassata, e sara' la rilettura dal server, in consegna, a dire se quel
 * workflow vale. La provenienza si prende solo quando e' legata a quell'id.
 */
function fattiDallaCattura(row, { artifactsDir, reserveRun }) {
  if (row?.id) return row;
  const dir = cartellaCattura(join(artifactsDir, 'askai', reserveRun), row.n);
  let esito = null;
  try { esito = JSON.parse(readFileSync(join(dir, 'esito.json'))); } catch { return row; }
  if (!esito?.id) return row;
  return { ...row, id: esito.id,
    ...(esito.generationOutcome?.workflowId === esito.id ? { generationOutcome: esito.generationOutcome } : {}) };
}

function completeReserveReport(reserve, options, interrupted = null) {
  const applied = join(options.artifactsDir, `applied.run-${reserve.reserveRun}.json`);
  const lane = join(options.artifactsDir, `lane.run-${reserve.reserveRun}.json`);
  const precedente = existsSync(applied) ? JSON.parse(readFileSync(applied)) : null;
  if (precedente && !existsSync(lane)) return;
  let report;
  if (existsSync(lane)) report = JSON.parse(readFileSync(lane));
  else {
    const workflows = interruptedWorkflows(reserve, options, interrupted);
    report = {
      schemaVersion: 1, client: reserve.client, locationId: reserve.locationId, run: reserve.reserveRun,
      // Relativo alla radice: `deliver-askai` fa `join(ROOT, promptsFile)` per estrarre
      // i prompt, e il percorso assoluto che stava qui gli faceva leggere zero prompt,
      // cioe' nessun recupero dalle riletture gia' catturate.
      promptsFile: relative(options.root, reserve.promptsPath),
      generatore: 'ask-ai', promptTotali: workflows.length, eseguiti: workflows.filter(row => row.attempted !== false).length,
      riusciti: workflows.filter(row => row.ok).length, falliti: workflows.filter(row => !row.ok && row.attempted !== false).length,
      fermato: interrupted, finitoAt: reserve.finishedAt, workflows,
    };
  }
  if (precedente) {
    // Un registro scritto prima di oggi porta `promptsFile` assoluto. E' lo stesso
    // file, scritto in un altro modo: senza riconoscerlo la fusione lo scambia per
    // un'altra lane e butta via le righe che solo il registro conosce.
    if (basename(precedente.promptsFile ?? '') === basename(report.promptsFile)) precedente.promptsFile = report.promptsFile;
    report = fondiReferto(precedente, report);
  }
  report.workflows = (report.workflows || []).map((row) =>
    fattiDallaCattura(row, { artifactsDir: options.artifactsDir, reserveRun: reserve.reserveRun }));
  writeArtifactJson(applied, report);
  const manifest = manifestFile(options.artifactsDir, reserve.reserveRun);
  if (existsSync(manifest)) recordPhase({ root: options.root, manifestFilePath: manifest,
    phase: 'apply', artifactFile: applied,
    status: report.riusciti === report.promptTotali ? 'passed' : (report.riusciti ? 'partial' : 'failed'),
    extra: { generatore: 'ask-ai', riusciti: report.riusciti, eseguiti: report.eseguiti } });
}

export function persistInterruptedReserve(options) {
  const file = options.reserveFile || options.reserve?.file;
  if (!file || !existsSync(file)) return null;
  const saved = JSON.parse(readFileSync(file));
  const reserve = { ...saved, file, promptsPath: options.reserve?.promptsPath || join(options.root, saved.promptsPath) };
  reserve.status = 'partial';
  reserve.exitCode = options.signal === 'SIGINT' ? 130 : options.signal === 'SIGTERM' ? 143 : null;
  reserve.interrupted = reserveInterruption(options.signal);
  reserve.reason = `Lane Ask AI interrotta (${reserve.interrupted.signal ?? 'causa sconosciuta'}, origine: ${reserve.interrupted.source}); le voci gia' tentate restano tentate, le altre sono non tentate.`;
  reserve.finishedAt = reserve.interrupted.at;
  completeReserveReport(reserve, options, reserve.interrupted);
  writeReserve(reserve, options);
  return reserve;
}

export function installReserveSignalHandler(options) {
  const previous = new Map(['SIGTERM', 'SIGINT'].map(signal => [signal, process.rawListeners(signal)]));
  for (const [signal, listeners] of previous) for (const listener of listeners) process.off(signal, listener);
  let shutdown = null;
  const onSignal = signal => {
    shutdown ??= (async () => {
      await options.stopWriter?.(signal);
      persistInterruptedReserve({ ...options, signal });
      for (const listener of previous.get(signal)) listener.call(process, signal);
      process.exit(signal === 'SIGINT' ? 130 : 143);
    })();
  };
  const onTerm = () => onSignal('SIGTERM');
  const onInt = () => onSignal('SIGINT');
  process.on('SIGTERM', onTerm);
  process.on('SIGINT', onInt);
  const uninstall = () => {
    process.off('SIGTERM', onTerm);
    process.off('SIGINT', onInt);
    for (const [signal, listeners] of previous) for (const listener of listeners) process.on(signal, listener);
  };
  Object.defineProperty(uninstall, 'shutdown', { get: () => shutdown });
  return uninstall;
}

export async function executeReserve(options, execute) {
  const reserve = prepareReserve(options);
  if (!reserve) return null;
  if (['attempted', 'partial', 'failed', 'executing'].includes(reserve.status)) return reserve;
  if (deferForAccess(reserve, options)) return reserve;
  const persist = () => writeReserve(reserve, options);
  const rule = JSON.parse(readFileSync(join(options.root, 'locations.allow.json')))[options.locationId];
  if (!rule?.allowWrite || !rule?.laneAskAi) {
    reserve.status = 'awaiting-ratification';
    reserve.reason = 'laneAskAi non ratificata per questa location; nessuna scrittura Ask AI';
  } else if (existsSync(join(options.artifactsDir, `run-manifest.run-${reserve.reserveRun}.json`))) {
    reserve.status = 'failed';
    reserve.reason = 'Run riserva già presente; review esplicita necessaria prima di scrivere.';
  } else {
    reserve.status = 'executing';
    reserve.startedAt = new Date().toISOString();
    persist();
    const window = resolveLaneWindow({ deadlineAt: options.deadlineAt, now: options.now?.() ?? Date.now() });
    const stop = attemptBudgetStop({ laneDeadlineMs: window.laneDeadlineMs, now: options.now?.() ?? Date.now(), typicalAttemptMs: options.typicalAttemptMs ?? ASKAI_TYPICAL_ATTEMPT_MS });
    if (stop) {
      reserve.status = 'partial';
      reserve.reason = 'Tempo insufficiente: nessun tentativo avviato prima della scadenza del worker.';
      reserve.budget = stop;
      reserve.finishedAt = new Date().toISOString();
      persist();
      const workflows = reserve.items.map((item, index) => ({ n: index + 1, nomeRichiesto: item.name, attempted: false, nonTentata: true, ok: false, esito: 'vuoto', causa: 'tempo-non-tentato', tentativi: 0, errore: 'non tentato: tempo della lane insufficiente prima dell\'avvio' }));
      writeArtifactJson(join(options.artifactsDir, `applied.run-${reserve.reserveRun}.json`), {
        schemaVersion: 1, client: reserve.client, locationId: reserve.locationId, run: reserve.reserveRun,
        promptsFile: reserve.promptsPath,
        generatore: 'ask-ai', promptTotali: workflows.length, eseguiti: 0, riusciti: 0, falliti: 0,
        fermato: stop, finitoAt: reserve.finishedAt, workflows,
      });
      return reserve;
    }
    const uninstallSignalHandler = installReserveSignalHandler({ ...options, reserveFile: reserve.file, reserve });
    try {
      const code = await execute('riserva Ask AI', ['bin/ghl.mjs', 'askai', '--client', options.client,
        '--prompts', relative(options.root, reserve.promptsPath), '--run', reserve.reserveRun,
        '--deadline-at', window.deadlineAt, '--reserve-file', relative(options.root, reserve.file)]);
      if (uninstallSignalHandler.shutdown) await uninstallSignalHandler.shutdown;
      reserve.finishedAt = new Date().toISOString();
      reserve.status = statoRiserva(code);
      reserve.exitCode = code;
      completeReserveReport(reserve, options);
      persist();
      reserve.collectionExitCode = await execute('raccolta candidati Ask AI', ['bin/ghl.mjs', 'raccogli-candidati',
        '--client', options.client, '--run', reserve.reserveRun]);
      if (uninstallSignalHandler.shutdown) await uninstallSignalHandler.shutdown;
      reserve.reason = code === USCITA.ok
        ? 'Ask AI ha completato la riserva; ogni voce è classificata dalla rilettura del relativo workflow.'
        : reserve.status === 'failed'
          ? `Riserva Ask AI fermata prima di aprire il browser (uscita ${code}), nessuna scrittura: vedi il log del comando.`
        : code === USCITA.rateLimit
          ? 'Ask AI ha fermato la riserva sul rate limit giornaliero di build-workflow; le voci successive non sono state tentate.'
          : 'Ask AI ha prodotto un esito parziale; ogni voce è classificata dalla rilettura del relativo workflow.';
    } catch {
      if (uninstallSignalHandler.shutdown) await uninstallSignalHandler.shutdown;
      reserve.finishedAt = new Date().toISOString();
      completeReserveReport(reserve, options);
      reserve.status = 'failed';
      reserve.reason = 'Esecuzione riserva interrotta; nessuna ripetizione automatica della scrittura.';
    } finally {
      uninstallSignalHandler();
    }
  }
  reserve.finishedAt = new Date().toISOString();
  persist();
  return reserve;
}

/**
 * Gli id che si conoscono per un prompt: quello del referto e quelli delle catture
 * su disco. Servono tutti. Il referto puo' non avere mai visto la cattura, perche' la
 * lane scrive `lane.run-<R>.json` mentre la ripresa legge `applied.run-<R>.json`; e la
 * cattura viene riscritta dal tentativo successivo, che archivia la precedente sotto
 * `history/`. Un id archiviato e' un workflow vivo sul CRM: ignorarlo lo rigenera.
 * La camminata e' quella di `proprieta-run.mjs`, non una seconda copia.
 */
export function idConosciuti({ row, artifactsDir, reserveRun, n }) {
  const ids = [];
  const aggiungi = (id) => { if (id && !ids.includes(id)) ids.push(id); };
  aggiungi(row?.id);
  const dir = artifactsDir && reserveRun ? cartellaCattura(join(artifactsDir, 'askai', reserveRun), n) : null;
  // Un albero di cattura illeggibile non deve abortire la ripresa: resta il primo livello.
  let cartelle = dir ? [dir] : [];
  try { if (dir) cartelle = catture(dir); } catch { /* albero illeggibile */ }
  for (const cartella of cartelle) {
    for (const file of ['esito.json', 'readback.json']) {
      try { aggiungi(JSON.parse(readFileSync(join(cartella, file))).id); } catch { /* cattura assente o illeggibile */ }
    }
  }
  return ids;
}

/**
 * Restituisce solo le voci che non hanno piu' un workflow valido riletto dal
 * server. Un workflow gia' chiuso non entra mai nella lista da passare ad Ask AI.
 *
 * Il verdetto del referto non basta a dichiarare mancante una voce. Il 26/10/2026 su
 * oak-street-bakery le voci 05-08 erano `ok: false` nel registro e vive sul CRM, e una
 * ripresa le avrebbe duplicate. Ogni id conosciuto va al server, unico arbitro: una
 * voce manca solo quando nessuno dei suoi id rilegge un workflow valido.
 */
export async function missingReservePromptNumbers({ reserve, report, promptsText, readWorkflow, artifactsDir }) {
  const prompts = estraiPrompt(promptsText);
  const byN = new Map((report?.workflows || []).map((workflow) => [workflow.n, workflow]));
  const missing = [];
  for (const prompt of prompts) {
    const row = byN.get(prompt.n);
    if (!readWorkflow) {
      if (!(row?.ok && row.id)) missing.push(prompt.n);
      continue;
    }
    let valid = false;
    for (const id of idConosciuti({ row, artifactsDir, reserveRun: reserve?.reserveRun, n: prompt.n })) {
      try {
        const back = await readWorkflow(id);
        valid = back.steps > 0 && (!prompt.richiedeTrigger || (back.triggers || []).length > 0);
      } catch {
        valid = false;
      }
      if (valid) break;
    }
    if (!valid) missing.push(prompt.n);
  }
  return missing;
}

function loadExistingReserve(options) {
  const file = join(options.artifactsDir, `askai-reserve.run-${options.run}.json`);
  if (!existsSync(file)) throw new Error(`riserva assente: ${file}`);
  const reserve = JSON.parse(readFileSync(file));
  if (reserve.client !== options.client || reserve.locationId !== options.locationId || reserve.run !== options.run) {
    throw new Error('riserva da riprendere con binding diverso');
  }
  const promptsPath = join(options.root, reserve.promptsPath);
  if (!existsSync(promptsPath)) throw new Error(`prompt riserva assente: ${promptsPath}`);
  if (createHash('sha256').update(readFileSync(promptsPath)).digest('hex') !== reserve.promptSha256) {
    throw new Error('prompt riserva alterato o non legato alla ricevuta');
  }
  return { ...reserve, file, promptsPath };
}

/**
 * Ripresa esplicita e idempotente della riserva. Il comando non riusa lo stato
 * "partial" alla cieca: rilegge ogni workflow gia' chiuso e invia ad Ask AI solo
 * i numeri ancora senza una prova server valida. La consegna viene rigenerata anche
 * quando non resta nulla da tentare, cosi' il referto locale non rimane indietro.
 *
 * La ripresa automatica del turno passa `voci` (la DecisioneRipresa del piano di recovery,
 * con le esclusioni live gia' fatte) ed `escluse`: qui non si sceglie di nuovo. Ogni ripresa
 * automatica lascia una riga in `ripreseTempo`, con le voci che la lane ha davvero tentato
 * misurate dopo, dal referto; una ripresa fermata prima della lane resta con `tentate: []`.
 * Una lane che non ha tentato niente perche' il profilo del browser era dell'altro slot lo
 * scrive nella riga (`attesa`), e la decisione non la conta come una ripresa vuota.
 */
export async function resumeReserve(options, execute, {
  readWorkflow,
  runDelivery = true,
} = {}) {
  const reserve = options.spec && options.specPath ? prepareReserve(options) : loadExistingReserve(options);
  if (!reserve) return null;
  const persist = () => {
    const { file, ...saved } = reserve;
    saved.promptsPath = relative(options.root, reserve.promptsPath);
    writeArtifactJson(file, saved);
  };
  const startedAt = new Date().toISOString();
  const ripresa = Array.isArray(options.voci)
    ? { at: startedAt, inviate: options.voci.map((voce) => voce.n), escluse: options.escluse ?? [], tentate: [], esito: 'non-avviata' } : null;
  if (ripresa) reserve.ripreseTempo = [...(reserve.ripreseTempo ?? []), ripresa];
  const rule = JSON.parse(readFileSync(join(options.root, 'locations.allow.json')))[options.locationId];
  if (!rule?.allowWrite || !rule?.laneAskAi) {
    reserve.status = 'awaiting-ratification';
    reserve.reason = 'laneAskAi non ratificata per questa location; nessuna ripresa Ask AI';
    persist();
    return reserve;
  }

  const canonicalSpecPath=options.specPath ?? join(options.root,'specs',options.client+'.run-'+options.run+'.json');
  const canonicalSpec=options.spec ?? (existsSync(canonicalSpecPath) ? JSON.parse(readFileSync(canonicalSpecPath,'utf8')) : null);
  let eligibility=null;
  if(canonicalSpec) eligibility=loadSemanticExecution({...options,spec:canonicalSpec,specPath:canonicalSpecPath});
  else {
    const statePath=join(options.artifactsDir,'turno.json');
    const state=existsSync(statePath) ? JSON.parse(readFileSync(statePath,'utf8')) : null;
    if(state?.authoringPacket?.semanticPolicy==='groups-v2'||state?.author?.semanticReviewSha256)throw new Error('spec canonico assente per ripresa semantica');
  }
  const reportFile = join(options.artifactsDir, `applied.run-${reserve.reserveRun}.json`);
  const report = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile)) : null;
  const text = readFileSync(reserve.promptsPath, 'utf8');
  let missing = ripresa ? ripresa.inviate
    : await missingReservePromptNumbers({ reserve, report, promptsText: text, readWorkflow, artifactsDir: options.artifactsDir });
  const semanticExcluded=eligibility ? missing.filter(n=>{
    const item=reserve.items[n-1];
    const logical=reserve.workflowLayout?.workflows?.find(row=>row.finalName===item?.name)?.logicalName;
    return !eligibility.approved.includes(logical);
  }) : [];
  missing=missing.filter(n=>!semanticExcluded.includes(n));
  if(ripresa) {ripresa.inviate=missing; ripresa.escluse.push(...semanticExcluded.map(n=>({n,causa:'semantic-blocked'})));}
  reserve.lastResume = {
    ...(semanticExcluded.length ? {semanticExcluded} : {}),
    startedAt,
    missingBefore: missing,
    skippedClosed: estraiPrompt(text).map((prompt) => prompt.n).filter((n) => !missing.includes(n)),
  };
  if(!missing.length && semanticExcluded.length){
    reserve.status='partial';reserve.reason='Ripresa non avviata: voci semanticamente bloccate';reserve.lastResume.finishedAt=new Date().toISOString();persist();return reserve;
  }
  if (!missing.length) {
    reserve.status = 'attempted';
    reserve.reason = 'Ripresa idempotente: tutte le voci hanno gia\' un workflow valido riletto dal server.';
    completeReserveReport(reserve, options);
    if (runDelivery) {
      execute('consegna Ask AI', ['bin/ghl.mjs', 'deliver-askai', '--client', options.client, '--run', reserve.reserveRun]);
      if (options.specPath) execute('consegna completa', ['bin/ghl.mjs', 'deliver', '--client', options.client, '--spec', relative(options.root, options.specPath)]);
    }
    reserve.lastResume.finishedAt = new Date().toISOString();
    persist();
    return reserve;
  }

  if (deferForAccess(reserve, options)) return reserve;

  /*
   * Lo stesso pre-controllo che executeReserve fa sul budget del worker. Senza, la ripresa
   * apriva il browser, non apriva nessuna voce e chiudeva con la causa sbagliata: il
   * referto diceva "sulle sole voci senza workflow valido" dove la causa era il budget.
   */
  const residue = generazioniResidue(registroLane({ root: options.root, client: options.client, locationId: options.locationId }).dir);
  if (!capVoce({ residue, vociRimaste: missing.length })) {
    const at = new Date().toISOString();
    reserve.status = 'partial';
    reserve.reason = `Ripresa Ask AI non avviata: il budget giornaliero non apre nessuna delle ${missing.length} voci mancanti (${residue} generazioni residue).`;
    reserve.budget = { motivo: 'budget', causa: 'budget-giornaliero', residue, vociRimaste: missing.length, at };
    reserve.finishedAt = at;
    reserve.lastResume.finishedAt = at;
    persist();
    return reserve;
  }

  reserve.status = 'executing';
  reserve.startedAt = reserve.lastResume.startedAt;
  persist();
  try {
    const code = execute('ripresa Ask AI', ['bin/ghl.mjs', 'askai', '--client', options.client,
      '--prompts', relative(options.root, reserve.promptsPath), '--run', reserve.reserveRun,
      '--only', missing.join(','), '--reserve-file', relative(options.root,reserve.file),
      ...(options.deadlineAt ? ['--deadline-at', options.deadlineAt] : [])]);
    reserve.exitCode = code;
    reserve.status = statoRiserva(code);
    completeReserveReport(reserve, options);
    reserve.collectionExitCode = execute('raccolta candidati Ask AI', ['bin/ghl.mjs', 'raccogli-candidati',
      '--client', options.client, '--run', reserve.reserveRun]);
    if (runDelivery) {
      execute('consegna Ask AI', ['bin/ghl.mjs', 'deliver-askai', '--client', options.client, '--run', reserve.reserveRun]);
      if (options.specPath) execute('consegna completa', ['bin/ghl.mjs', 'deliver', '--client', options.client, '--spec', relative(options.root, options.specPath)]);
    }
    reserve.reason = code === USCITA.ok
      ? 'Ripresa Ask AI completata sulle sole voci senza workflow valido; le altre sono state lasciate intatte.'
      : code === USCITA.rifiutata
        ? 'Ripresa Ask AI rifiutata prima di aprire il browser, nessuna scrittura: il manifest della run riserva non accetta il file dei prompt (vedi il log). Serve una review della run riserva.'
        : code === USCITA.comandoInvalido
          ? 'Ripresa Ask AI fermata prima di aprire il browser, nessuna scrittura: bin/ghl.mjs ha rifiutato il comando o l\'ambiente del cliente (vedi il log).'
        : code === USCITA.rateLimit
          ? 'Ripresa Ask AI fermata dal rate limit giornaliero; le voci chiuse restano intatte.'
          : 'Ripresa Ask AI parziale sulle sole voci senza workflow valido; le altre sono state lasciate intatte.';
  } catch (error) {
    reserve.status = 'failed';
    reserve.reason = `Ripresa Ask AI interrotta: ${String(error?.message || error).slice(0, 300)}`;
  }
  if (ripresa) {
    const referto = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile)) : null;
    ripresa.esito = reserve.status;
    ripresa.tentate = vociTentate(referto, { inviate: missing, dal: startedAt });
    const attesa = attesaDellaRipresa(referto, { dal: startedAt });
    if (attesa && !ripresa.tentate.length) ripresa.attesa = attesa;
  }
  reserve.lastResume.finishedAt = new Date().toISOString();
  persist();
  return reserve;
}

export function reserveCliEnv(env) {
  const clean = {...env};
  // Il binario figlio deve verificare l'ambiente del cliente prima di caricare
  // l'identita' comune dell'agent. Se eredita queste chiavi, il suo guard le
  // vede come variabili GHL estranee al file clients/<slug>.env.
  for (const key of ['GHL_EMAIL', 'GHL_PASSWORD', 'GHL_OTP_EMAIL', 'GHL_OTP_APP_PASSWORD']) {
    delete clean[key];
  }
  delete clean.GHL_SPEC_SHA256;
  delete clean.GHL_MANIFEST_ID;
  delete clean.GHL_IMPLEMENTATION_DEADLINE_AT;
  delete clean.RUN;
  return clean;
}
