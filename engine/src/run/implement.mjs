import {loadSemanticExecution} from './semantic-scope.mjs';
import { loadWorkflowLayout, layoutNames } from './workflow-layout.mjs';
import { startPhase, recordPhaseTiming } from './phase-timing.mjs';
import { prepareReserve } from './askai-reserve.mjs';
// Implementazione end-to-end in un comando solo.
//
//   npm run implement -- --spec specs/acme-sailing.run-a.json            fino al piano
//   npm run implement -- --spec specs/acme-sailing.run-a.json --apply    fino ai workflow verificati
//
// Il cancello sta in TESTA e non a meta': i passi che toccano l'account vengono dopo.
// Il probe non e' piu' nella catena — vedi la nota al punto 4.
// Ogni fase e' un cancello: se non passa, la catena si ferma e dice cosa fare.
// L'unico punto dove serve una persona e' il login (una password non si automatizza);
// da lì in avanti la run va da sola.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveRepoPath } from '../paths.mjs';
import { ROOT, ARTIFACTS, CLIENT, LOCATION, hasSession, isMain, ghl } from '../ghl/client.mjs';
import { clienteNuovo, impostaRicarica } from '../setup/wallet.mjs';
import { attivaAutoSave } from '../setup/autosave.mjs';
import { attivaOpportunitaMultiple } from '../setup/opportunita.mjs';
import { writeArtifactJson } from './manifest.mjs';
import { assertSpecMatchesLocation, loadAllowlist } from '../ghl/guard.mjs';
import { preflightSpec } from '../compile/compile.mjs';
import { initializeManifest, recordPhase, sha256File, manifestFile } from './manifest.mjs';
import { acquireRunLock } from './run-lock.mjs';
import { buildRecipientPolicy, preflightRecipients } from './recipient-preflight.mjs';
import { validateRecipientProposal } from '../proposal/proposal.mjs';
import { dashboardVendite, pianoVendite } from '../setup/dashboard.mjs';
import { kpiVendite } from '../setup/kpi.mjs';
import { campiKpi, norm, pipelineVendita } from '../setup/vendite.mjs';
import { campiUtm } from '../setup/utm.mjs';
import { runSetupCli } from '../setup/setup.mjs';
import { reviseSpecManifest } from './spec-revision.mjs';
import { recordAccountSuspension, recordedAccessBlock } from './access-block.mjs';
import { resolveLaneWindow } from './askai-lane.mjs';

const log = (...a) => console.log('\n[implement]', ...a);
const APPLY = process.argv.includes('--apply');
const PUBLISH = process.argv.includes('--publish');
// Le due vie d'uscita del cancello sulla ri-run. Non fanno nulla di loro: le
// inoltra a `run.mjs`, che e' l'unico posto dove la decisione ha senso.
const RIRUN = ['--adopt', '--skip-drifted'].filter((f) => process.argv.includes(f));
// Nessun default per --spec: vedi la nota in run.mjs. Un comando che non sa su
// quale spec lavorare non deve indovinare quello dell'ultimo cliente.
const specArg = (() => {
  const i = process.argv.indexOf('--spec');
  return i >= 0 ? process.argv[i + 1] : null;
})();

const prefixArg = (() => {
  const i = process.argv.indexOf('--prefix');
  return i >= 0 ? process.argv[i + 1] ?? '' : null;
})();

const sh = (label, cmd, args, { allowPartial = false } = {}) => {
  log(label);
  const start = startPhase();
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', env: process.env });
  recordPhaseTiming({ artifactsDir: ARTIFACTS, client: CLIENT, run: process.env.RUN || 'A', phase: label, start, code: r.status, manifestId: process.env.GHL_MANIFEST_ID || null });
  return r.status === 0 || (allowPartial && r.status === 3);
};

// Niente --env-file qui dentro: l'ambiente arriva da bin/ghl.mjs ed e' gia' quello
// del cliente giusto. Un percorso scritto a mano in questa riga e' esattamente il
// modo in cui si finisce per lavorare sul cliente sbagliato.
const node = (script, extra = []) => [join('src', script), ...extra];

async function main() {
  if (!specArg) {
    console.error(
      '\nmanca --spec.\n' +
      '  node bin/ghl.mjs implement --client <slug> --spec specs/<file>.json [--apply]\n'
    );
    process.exit(2);
  }
  const specPath = resolveRepoPath(ROOT, specArg, '--spec');
  if (!existsSync(specPath)) {
    console.error(`spec non trovato: ${specPath}`);
    process.exit(1);
  }
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const semanticExecution = loadSemanticExecution({root:ROOT, artifactsDir:ARTIFACTS, spec, specPath, client:CLIENT, locationId:LOCATION});
  if(semanticExecution && !semanticExecution.approved.length) throw new Error('nessun workflow semanticamente approvato: nessuna mutazione');
  const workerDeadlineAt = process.env.GHL_IMPLEMENTATION_DEADLINE_AT || null;
  if (workerDeadlineAt) resolveLaneWindow({ deadlineAt: workerDeadlineAt });
  const RUN = spec.run || 'A';
  const prefix = prefixArg ?? `[${RUN}] `;
  if (!/^\[[A-Za-z0-9_-]{1,32}\] $/.test(prefix)) {
    console.error('\n✗ prefisso run non valido: usa una label non vuota come "[A] ".\n');
    process.exit(1);
  }
  log(`cliente "${spec.client}" · RUN ${RUN} · ${(spec.workflows || []).length} workflow nello spec`);

  /*
   * 0. Lo spec appartiene a questa location?
   *
   * Era il passo 5, dentro `run.mjs`. Ma i passi 2, 3 e 4 toccano gia' l'account: il
   * setup crea tag e campi, il probe creava un workflow. Con lo spec di un cliente su
   * la location di un altro, il cancello arrivava **dopo** le scritture — e i tag non
   * si cancellano, in questo repo non c'e' un DELETE che li tolga.
   *
   * Qui e' il primo controllo che gira, prima di qualunque chiamata di rete.
   */
  try {
    assertSpecMatchesLocation(ROOT, LOCATION, spec.client);
    log('spec e location combaciano.');
  } catch (e) {
    if (APPLY) {
      console.error(`\n✗ ${e.message}\n`);
      process.exit(1);
    }
    log('⚠ ' + String(e.message).split('\n')[0]);
    log('  il dry-run prosegue, ma --apply si fermerebbe qui.');
  }

  const preflightErrors = preflightSpec(spec, { root: ROOT, requireSourceHash: APPLY, requireClientSource: APPLY });
  if (preflightErrors.length) {
    console.error('\n✗ preflight spec bloccante: nessuna mutazione di setup eseguita.');
    for (const error of preflightErrors) console.error('  - ' + error);
    process.exit(1);
  }
  log('preflight spec superato: requisiti e topologia validati offline.');

  if (PUBLISH) {
    console.error('\n✗ --publish rifiutato: implement è draft-only; la release richiede una procedura umana separata.\n');
    process.exit(2);
  }

  if (APPLY && recordedAccessBlock(ARTIFACTS, { client: CLIENT, locationId: LOCATION })) {
    throw new Error(`accesso API bloccato o prova sconosciuta in artifacts/${CLIENT}/recovery-access.json`);
  }

  // 1. Sessione admin. Senza, si arriva solo al piano: e' un limite dell'API GHL.
  if (!hasSession()) {
    if (!APPLY) {
      log('sessione admin assente. Il piano si fa comunque (usa solo il PIT in lettura).');
    } else {
      log('sessione admin assente: provo a catturarla.');
      if (!sh('cattura sessione', process.execPath, node('ghl/session.mjs'))) {
        console.error(
          '\n✗ cattura sessione fallita. E\' il solo passo che richiede una persona:\n' +
          '  compila GHL_EMAIL/GHL_PASSWORD in .env.local, oppure\n' +
          '  HEADED=1 npm run session e fai il login a mano una volta.\n'
        );
        process.exit(1);
      }
    }
  } else {
    log('sessione admin presente.');
  }

  process.env.RUN = RUN;
  process.env.GHL_SPEC_SHA256 = sha256File(specPath);
  delete process.env.GHL_MANIFEST_ID;
  const discoveryManifestFile = manifestFile(ARTIFACTS,RUN);
  const discoveryManifest = existsSync(discoveryManifestFile) ? JSON.parse(readFileSync(discoveryManifestFile)) : null;
  if (APPLY && discoveryManifest?.specSha256 === process.env.GHL_SPEC_SHA256) {
    const savedLayout = loadWorkflowLayout(spec,{artifactsDir:ARTIFACTS,prefix});
    const saved = initializeManifest({root:ROOT,artifactsDir:ARTIFACTS,client:CLIENT,location:LOCATION,
      run:RUN,specPath,spec,workflowLayout:savedLayout,workflowNames:layoutNames(savedLayout)});
    process.env.GHL_MANIFEST_ID = saved.manifest.manifestId;
  }

  if (!sh('inventario', process.execPath, node('ghl/discover.mjs', ['--solo-inventario']))) {
    console.error('✗ discovery fallita.');
    process.exit(1);
  }

  const layoutFile = manifestFile(ARTIFACTS,RUN);
  const savedLayout = existsSync(layoutFile) ? JSON.parse(readFileSync(layoutFile)) : null;
  const layoutInventory = savedLayout && !process.argv.includes('--previous-spec') ? {} : JSON.parse(readFileSync(join(ARTIFACTS,'discovery','inventory.json'),'utf8'));
  const workflowLayout = loadWorkflowLayout(spec, { artifactsDir:ARTIFACTS, inventory:layoutInventory, prefix, allowAppend:process.argv.includes('--previous-spec') });
  const layoutErrors = preflightSpec(spec,{root:ROOT,workflowLayout,requireSourceHash:APPLY,requireClientSource:APPLY});
  if (layoutErrors.length) throw new Error(`preflight layout bloccante: ${layoutErrors.join('; ')}`);
  const manifestArgs = {
    root: ROOT,
    artifactsDir: ARTIFACTS,
    client: CLIENT,
    location: LOCATION,
    run: RUN,
    specPath,
    spec,
    workflowLayout,
    workflowNames: layoutNames(workflowLayout),
  };
  const previousSpecIndex = process.argv.indexOf('--previous-spec');
  const previousSpec = previousSpecIndex >= 0 ? process.argv[previousSpecIndex + 1] : null;
  const manifest = APPLY ? (previousSpec ? reviseSpecManifest(manifestArgs, previousSpec) : initializeManifest(manifestArgs))
    : { file: null, manifest: { manifestId: null, specSha256: sha256File(specPath) } };
  process.env.RUN = RUN;
  process.env.GHL_SPEC_SHA256 = manifest.manifest.specSha256;
  if (manifest.manifest.manifestId) process.env.GHL_MANIFEST_ID = manifest.manifest.manifestId;
  else delete process.env.GHL_MANIFEST_ID;
  log(`manifest run: ${manifest.manifest.manifestId}`);

  if (APPLY) {
    // Identity live è parte della stessa catena: nessuna discovery/setup mutante
    // parte se account, location, company, actor o membership non sono riletti.
    if (!sh('preflight identity account/location/actor', process.execPath, ['scripts/preflight-identity.mjs'])) {
      console.error('✗ identity preflight fallito: nessuna scrittura GHL eseguita.');
      process.exit(1);
    }
    const identityFile = join(ARTIFACTS, `identity.run-${RUN}.json`);
    recordPhase({
      root: ROOT,
      manifestFilePath: manifest.file,
      phase: 'identity',
      artifactFile: identityFile,
      status: 'passed',
      extra: { manifestId: manifest.manifest.manifestId, locationId: LOCATION, companyId: process.env.GHL_COMPANY_ID, actorId: process.env.GHL_USER_ID },
    });
    log('identity preflight registrato nel manifest.');
  }

  /*
   * 2b. Risoluzione destinatari read-only, prima del setup mutante. Un account vergine
   * non e' un motivo per assegnare un task al primo utente della lista: se un item e'
   * ambiguo, il setup non deve lasciare side effect prima che la run abbia deciso cosa
   * e' realmente eleggibile. Gli item gia' risolti potranno comunque proseguire nella
   * fase `run`, che li applica in modo parziale.
   */
  let recipientPreflight = null;
  const inventoryFile = join(ARTIFACTS, 'discovery', 'inventory.json');
  let inv;
  try {
    inv = JSON.parse(readFileSync(inventoryFile, 'utf8'));
    const allowRule = loadAllowlist(ROOT)[LOCATION] || {};
    const recipientPolicy = buildRecipientPolicy({ spec, env: process.env, allowlistRule: allowRule });
    const virginTestRatified = recipientPolicy.environment === 'virgin-test'
      && allowRule.environment === 'virgin-test';
    if (recipientPolicy.environment === 'virgin-test' && !virginTestRatified) {
      recipientPolicy.environment = 'customer';
    }
    if (recipientPolicy.allowUniqueFuzzy === true && !virginTestRatified) {
      recipientPolicy.allowUniqueFuzzy = false;
    }
    const proposalFile = join(ARTIFACTS, `proposal.run-${RUN}.json`);
    let proposal = null;
    if (existsSync(proposalFile)) {
      proposal = JSON.parse(readFileSync(proposalFile, 'utf8'));
      const proposalErrors = validateRecipientProposal(proposal, {
        client: CLIENT,
        locationId: LOCATION,
        companyId: inv.location?.companyId ?? inv.location?.company?.id ?? null,
        run: RUN,
      });
      const structuralErrors = proposalErrors.filter((error) => !/selezione non approvata/.test(error));
      if (structuralErrors.length) {
        log(`proposal ignorata nel preflight: ${proposalErrors.join('; ')}`);
        proposal = null;
      } else if (proposalErrors.length) {
        log(`proposal in attesa di approvazione nel preflight: ${proposalErrors.length} selezione/i`);
      }
    }
    recipientPreflight = preflightRecipients({ spec, inventory: inv, proposal, policy: recipientPolicy });
    if (recipientPreflight.hasBlockers) {
      log(`destinatari in attesa: ${recipientPreflight.blocked.length}; nessun setup mutante prima della decisione.`);
      for (const item of recipientPreflight.blocked) log(`  ? ${item.path}: ${item.outcome} — ${item.reason}`);
    } else if (recipientPreflight.entries.length) {
      log(`destinatari risolti: ${recipientPreflight.entries.length} intenti, nessun blocker locale.`);
    }
  } catch (error) {
    console.error(`\n✗ preflight destinatari non verificabile: ${String(error.message || error)}\n`);
    process.exit(1);
  }

  /*
   * 3. Setup della location: pipeline, fasi, tag e campi che i workflow referenziano. Va PRIMA
   * dei workflow, altrimenti i trigger puntano a oggetti che non esistono ancora.
   *
   * Chiamata in-process, non piu' un sottoprocesso `node setup/setup.mjs --apply`: il
   * passo dopo (qui sotto, `run.mjs`) scrive i workflow via API con `allowWrite`, non
   * via UI con `laneAskAi`. `assertLaneCanFinish` deve saperlo per non fermare un
   * cliente che ha `allowWrite=true` e sceglie la lane API per il setup. Il segnale e'
   * `lane: 'api'`, un parametro JS passato qui: `setup.mjs` da
   * riga di comando non lo espone e resta sulla lane Ask AI (vedi guard.mjs).
   */
  log('setup location (pipeline, fasi, tag e campi)');
  const setupStarted = Date.now();
  const setupStart = startPhase();
  let setupSucceeded = false;
  try {
    const { created } = await runSetupCli(spec, specPath, { apply: APPLY, prefix, lane: 'api', inventario: inv, standardVendite: true });
    // Il piano legge inventory.json: se il setup ha creato qualcosa, una rilettura lo aggiorna.
    if (created && Object.entries(created).some(([kind, items]) => kind !== 'failed' && items.length)) {
      log('setup ha scritto: rileggo l\'inventario una volta per il piano');
      await (await import('../ghl/discover.mjs')).inventory();
    }
    setupSucceeded = true;
  } finally {
    recordPhaseTiming({ artifactsDir: ARTIFACTS, client: CLIENT, run: RUN, phase: 'setup', start: setupStart, code: setupSucceeded ? 0 : 1, manifestId: manifest.manifest.manifestId });
    if (process.env.CODEX_TIMING_CLIENT === CLIENT) appendFileSync(join(ARTIFACTS, 'codex-command-timings.jsonl'), JSON.stringify({
      client: CLIENT, pid: process.pid, command: 'in-process', script: 'setup.mjs', apply: APPLY,
      startedAt: new Date(setupStarted).toISOString(), finishedAt: new Date().toISOString(),
      elapsedMs: Date.now() - setupStarted, code: setupSucceeded ? 0 : 1,
    }) + '\n');
  }

  /*
   * Il probe non e' piu' un passo della catena, e non e' stato spostato sotto `--apply`:
   * e' stato tolto.
   *
   * Girava a ogni run, anche in dry-run — quindi il messaggio "nulla e' stato scritto
   * sull'account" era falso, perche' il probe **crea un workflow vero** per provare i
   * candidati (`src/ghl/probe.mjs:124`). E prova quattro candidati cablati di una sola
   * famiglia di azioni, scrive un JSON che nessun file legge, e stampa a una persona di
   * aggiornare `compileStep()` a mano: nessuna parte della catena consuma il suo esito.
   *
   * Quello che davvero impedisce un type string inventato e' lo `switch` di
   * `compile.mjs`, che e' offline e gratis. Il probe resta un comando esplicito, da
   * lanciare una volta per location all'onboarding o quando serve risolvere un dubbio:
   *
   *     node bin/ghl.mjs probe --client <slug>
   */

  // 5. Piano + gate + eventuale scrittura. run.mjs decide da se' se fermarsi.
  const runArgs = [
    '--spec', specArg,
    '--inventario-letto', sha256File(inventoryFile),
    '--prefix', prefix,
    ...(APPLY ? ['--apply'] : []),
    ...(PUBLISH ? ['--publish'] : []),
    ...(process.argv.includes('--recover-identities') ? ['--recover-identities'] : []),
    ...RIRUN,
    ...(previousSpec ? (manifest.manifest.specRevision?.appendedWorkflowNames??[]).flatMap(name=>['--only-workflow',name]) : []),
    ...process.argv.flatMap((value,index)=>value==='--only-workflow' ? [value,process.argv[index+1]] : []),
  ];
  const runOk = sh(APPLY ? 'piano e scrittura' : 'piano (dry-run)', process.execPath, node('run/run.mjs', runArgs), { allowPartial: true });

  if (!APPLY) {
    // Le pipeline dello spec che la location non ha ancora: l'anteprima le conta come create.
    const presenti = inv.pipelines || [];
    const pipelines = [...presenti, ...(spec.setup?.pipelines || []).filter(p => !presenti.some(v => norm(v.name) === norm(p.name)))
      .map(p => ({ id: p.name, name: p.name, stages: (p.stages || []).map(s => ({ id: s.name ?? s, name: s.name ?? s })) }))];
    const vendita = pipelineVendita(pipelines, spec.setup?.pipelines);
    const anteprima = pianoVendite(pipelines, spec.setup?.pipelines,
      vendita ? Object.fromEntries(campiKpi(vendita).map(c => [c.name, c.name])) : {});
    log(`dashboard vendite prevista dopo il setup · ${anteprima.widgets.map(w => w.title).join(', ')}`);
    log(`preview in artifacts/${CLIENT}/preview.run-${RUN}.md; consegne precedenti conservate.`);
    return;
  }

  // I metadati paused/isActive limitano la UI, non l'API che ha appena scritto e riletto.
  // Le prove storiche restano intatte; un diniego API o un record sconosciuto resta bloccante.
  const { location } = JSON.parse(readFileSync(join(ARTIFACTS, 'discovery', 'inventory.json'), 'utf8'));
  if (recordAccountSuspension(ARTIFACTS, { client: CLIENT, locationId: LOCATION, location })) {
    throw new Error(`accesso API bloccato o prova sconosciuta in artifacts/${CLIENT}/recovery-access.json`);
  }

  const aggiornato = JSON.parse(readFileSync(inventoryFile, 'utf8'));
  const utm = campiUtm([], aggiornato.customFields || []);
  const ricevuta = { at: new Date().toISOString(), location: LOCATION, manifestId: manifest.manifest.manifestId, specSha256: sha256File(specPath) };
  log('KPI di vendita: campi e workflow in draft');
  const kpiStart = startPhase();
  const kpi = await kpiVendite({ inventario: aggiornato, richieste: spec.setup?.pipelines, client: spec.client });
  recordPhaseTiming({ artifactsDir: ARTIFACTS, client: CLIENT, run: RUN, phase: 'kpi', start: kpiStart, code: kpi.esito === 'fallito' ? 1 : 0, manifestId: manifest.manifest.manifestId });
  writeArtifactJson(join(ARTIFACTS, `kpi.run-${RUN}.json`), { ...ricevuta, ...kpi });
  log(`KPI di vendita: ${kpi.esito}${kpi.motivo ? ` (${kpi.motivo})` : ''}, ${kpi.workflow.filter(w => ['creato', 'esistente'].includes(w.esito)).length}/${kpi.workflow.length} workflow`);
  // Una dashboard senza KPI non si completerebbe piu': quella omonima si controlla soltanto.
  const dashboard = kpi.esito === 'fallito'
    ? { esito: 'non creata', attesi: [], note: [], motivo: 'aspetta i campi dei KPI, che non sono pronti.' }
    : await dashboardVendite({ ghl, location: LOCATION, pipelines: aggiornato.pipelines,
      richieste: spec.setup?.pipelines, campi: kpi.campi, apply: true });
  writeArtifactJson(join(ARTIFACTS, `dashboard.run-${RUN}.json`), {
    ...ricevuta, utm, ...dashboard,
  });
  log(`dashboard vendite: ${dashboard.esito}, ${dashboard.verificati?.length || 0}/${dashboard.attesi.length} widget`);

  // Auto save dei workflow: la lane Ask AI salva il candidato da sola solo se e' attivo.
  // Mai bloccante: un esito `fallito` diventa una riga «Da fare a mano» della consegna
  // (src/setup/autosave.mjs, rigaManualeAutoSave). Gia' attivo vuol dire nessuna scrittura.
  log('auto save dei workflow');
  const autoSave = await attivaAutoSave({ ghl, location: LOCATION, apply: true });
  writeArtifactJson(join(ARTIFACTS, `autosave.run-${RUN}.json`), { at: new Date().toISOString(), location: LOCATION, ...autoSave });
  log(`auto save: ${autoSave.esito}${autoSave.motivo ? ` (${autoSave.motivo})` : ''}`);

  // Selective recovery also enters here. Keep the prompts and existing receipts,
  // even when an imported allowlist enables the unshipped UI writer.
  const reserve = prepareReserve({ root: ROOT, artifactsDir: ARTIFACTS, client: CLIENT, locationId: LOCATION, run: RUN, spec, specPath });
  if (reserve) log('Ask AI UI is not shipped. Review the reserve manually.');

  if (!runOk) {
    console.error('\n✗ la run si e\' fermata: leggi gli errori bloccanti sopra.');
    process.exit(1);
  }
  if (!sh('review: piano contro server', process.execPath, node('run/review.mjs', ['--spec', specArg]), { allowPartial: true })) {
    console.error(
      '\n✗ la review non passa: quello che il server ha non e\' quello che il piano dice.\n' +
      `  Referto in artifacts/${CLIENT}/review.run-${RUN}.json. Non consegnare.\n`
    );
    process.exit(1);
  }

  // Wallet e opportunita' multiple: solo un account nuovo, mai bloccanti. Un esito non riuscito
  // diventa una riga «Da fare a mano» della consegna (rigaManualeWallet, rigaManualeOpportunita).
  if (APPLY && clienteNuovo(ARTIFACTS, RUN)) {
    log('wallet: ricarica automatica');
    const rinnovaClaim = async () => (await import('../ghl/session.mjs')).rinnovaClaim();
    const wallet = await impostaRicarica({ ghl, location: LOCATION, apply: true, rinnovaClaim });
    writeArtifactJson(join(ARTIFACTS, `wallet.run-${RUN}.json`), { at: new Date().toISOString(), location: LOCATION, ...wallet });
    log(`wallet: ${wallet.esito}${wallet.motivo ? ` (${wallet.motivo})` : ''}`);

    // Opportunita' multiple per contatto: solo un account nuovo, perche' su uno gia' consegnato
    // potrebbe cambiare cosa fanno i workflow pubblicati sui contatti veri. Quelli si attivano con
    // `bin/ghl.mjs opportunita --attiva --apply` (knowledge/api/opportunita-multiple.md).
    log('opportunita\' multiple per contatto');
    const opportunita = await attivaOpportunitaMultiple({ ghl, location: LOCATION, apply: true });
    writeArtifactJson(join(ARTIFACTS, `opportunita.run-${RUN}.json`), { at: new Date().toISOString(), location: LOCATION, ...opportunita });
    log(`opportunita\' multiple: ${opportunita.esito}${opportunita.motivo ? ` (${opportunita.motivo})` : ''}`);
  }

  if (!sh('documento di consegna', process.execPath, node('run/deliver.mjs', ['--spec', specArg]))) {
    console.error(`\n✗ la consegna è bloccata: leggi artifacts/${CLIENT}/delivery.run-${RUN}.md o il manifest.`);
    process.exit(1);
  }

  log(`✓ implementazione completa e verificata. Workflow in DRAFT${PUBLISH ? ' e pubblicati' : ''}.`);
  log(`consegna: artifacts/${CLIENT}/delivery.run-${RUN}.md — e' il file da leggere, e da mandare.`);
  if (!PUBLISH) log('pubblicazione: questa pipeline è draft-only; chiudere la checklist e seguire la procedura umana di rilascio.');
}

if (isMain(import.meta.url)) {
  process.env.RUN ??= (() => {
    if (!specArg) return 'A';
    try {
      const safeSpec = resolveRepoPath(ROOT, specArg, '--spec');
      return JSON.parse(readFileSync(safeSpec, 'utf8')).run || 'A';
    }
    catch { return 'A'; }
  })();
  const release = APPLY ? acquireRunLock({ root: ROOT, client: CLIENT, phase: 'implement' }) : null;
  const releaseOnExit = () => { try { release?.(); } catch { /* best effort during process exit */ } };
  if (release) process.on('exit', releaseOnExit);
  try {
    await main();
  } finally {
    if (release) {
      process.off('exit', releaseOnExit);
      release();
    }
  }
}
