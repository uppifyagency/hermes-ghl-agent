// Il cancello sulla ri-run: possiamo riscrivere un workflow che esiste gia'?
//
// Sta in un file suo perche' e' l'unica parte di `apply` che si puo' provare senza
// toccare un account: nessuna rete, nessun ambiente, nessun segreto. `run.mjs` non
// e' importabile in un test — al caricamento pretende GHL_FROM_NAME e chiama
// process.exit — e una decisione che ha quattro rami e due vie d'uscita non puo'
// essere provata solo scrivendo su un CRM vero.
import { existsSync, readFileSync } from 'node:fs';
import { assertExistingPathInside } from '../paths.mjs';
import { join, resolve } from 'node:path';
import { loadManifest, validateManifest, sha256File } from './manifest.mjs';
import { recoveryDesiredHash } from './recovery.mjs';

// Una riga scritta o riusata e conforme porta il payload risolto del workflow del piano
// da cui nasce (Corte AI1, 04/10), cosi' una ri-run che riscrive il piano e si ferma
// dentro apply non rende la ricevuta illeggibile per il cancello della recovery. Una riga
// fallita non prova niente; un ricordo non riscritto tiene l'impronta del suo piano.
export function evidenceRowsForResults(results, memory, plan = []) {
  const desired = new Map(plan.map(workflow => [workflow.name, recoveryDesiredHash(workflow)]));
  return results.map(row=>{
    // I fallimenti catturati da apply non portano `scritto:false`: `ok:false`
    // e' il segnale che la scrittura non ha prodotto una ricevuta nuova.
    if((row.scritto!==false && row.ok !== false) || row.riusato===true) {
      const { desiredHash: _prior, ...rest } = row;
      return row.ok === true && desired.has(row.name) ? { ...rest, desiredHash: desired.get(row.name) } : rest;
    }
    const prior=memory.get(row.name);
    // Una riga non scritta non autorizza a perdere la ricevuta precedente:
    // quella ricevuta e' la prova di ownership della prossima ri-run. L'esito
    // corrente resta visibile per delivery/review, mentre `priorReceipt` tiene
    // la fotografia completa e immutata che serve al cancello successivo.
    return prior ? {...row, ...prior, ok:false, scritto:false,
      status: row.status, statoDaLista: row.statoDaLista === true && prior.id === row.id, statusOk: row.statusOk,
      saltato:!!row.saltato, saltatoPerche:row.error || row.saltatoPerche,
      priorReceipt: prior, nostro:true}
      : {...row,saltatoPerche:row.error,nostro:false};
  });
}

export function trustedRecoveryBasis({ root, manifestPath, client, location, companyId, run, specSha256 } = {}) {
  try {
    const current = loadManifest(manifestPath);
    if (current?.specRevision?.kind !== 'policy_recovery' || current.phases?.identity?.status !== 'passed') return null;
    const specPath = assertExistingPathInside(root, resolve(root, current.specPath), 'current recovery spec');
    const hash = sha256File(specPath);
    if (hash !== current.specSha256 || (specSha256 && hash !== specSha256)) return null;
    const spec = JSON.parse(readFileSync(specPath, 'utf8'));
    if (spec.run !== current.run || spec.source_doc !== current.sourceDoc || spec.source_sha256 !== current.sourceSha256) return null;
    if (validateManifest(current, { root, client, location, companyId, run, specSha256: hash,
      requiredPhases: ['identity'], allowPartialPhases: true }).length) return null;
    if (!current.sourceDoc || !/^[0-9a-f]{64}$/.test(current.sourceSha256 ?? '')) return null;
    const source = assertExistingPathInside(root, resolve(root, current.sourceDoc), 'current recovery source');
    if (sha256File(source) !== current.sourceSha256) return null;
    const revision = current.specRevision;
    if (!revision.archiveRoot?.startsWith(`artifacts/${current.client}/history/recovery-`)) return null;
    const archive = assertExistingPathInside(root, resolve(root, revision.archiveRoot), 'recovery archive');
    const artifactsDir = join(archive, 'artifacts', current.client);
    const prior = loadManifest(join(artifactsDir, `run-manifest.run-${current.run}.json`));
    if (!prior || prior.phases?.identity?.status !== 'passed' || ['client', 'locationId', 'companyId', 'run', 'sourceDoc', 'sourceSha256'].some(key => prior[key] !== current[key])
      || prior.manifestId !== revision.previousManifestId || prior.manifestId !== current.manifestId
      || prior.specSha256 !== revision.previousSpecSha256 || prior.specSha256 !== hash
      || JSON.stringify(prior.expectedWorkflowNames) !== JSON.stringify(current.expectedWorkflowNames)) return null;
    const archivedSpec = assertExistingPathInside(archive, resolve(archive, prior.specPath), 'archived recovery spec');
    const archivedSource = assertExistingPathInside(archive, resolve(archive, prior.sourceDoc), 'archived recovery source');
    if (sha256File(archivedSpec) !== prior.specSha256 || sha256File(archivedSource) !== prior.sourceSha256) return null;
    if (validateManifest(prior, { root: archive, client: current.client, location: current.locationId,
      companyId: current.companyId, run: current.run, specSha256: hash, workflowNames: current.expectedWorkflowNames,
      requiredPhases: ['identity', 'plan'], allowPartialPhases: true }).length) return null;
    const apply = ['passed', 'partial', 'failed'].includes(prior.phases.apply?.status) ? prior.phases.apply : null;
    if (!apply?.evidence?.present || apply.evidence.path !== `artifacts/${current.client}/applied.run-${current.run}.json`
      || !/^[0-9a-f]{64}$/.test(apply.evidence.sha256 ?? '')) return null;
    const appliedPath = assertExistingPathInside(archive, resolve(archive, apply.evidence.path), 'archived recovery applied');
    if (sha256File(appliedPath) !== apply.evidence.sha256) return null;
    const currentApply = ['passed', 'partial', 'failed'].includes(current.phases.apply?.status) ? current.phases.apply : null;
    const currentAppliedPath = assertExistingPathInside(root, resolve(root, apply.evidence.path), 'current recovery applied');
    if (!currentApply?.evidence?.present || currentApply.evidence.sha256 !== apply.evidence.sha256
      || currentApply.evidence.path !== apply.evidence.path || sha256File(currentAppliedPath) !== apply.evidence.sha256) return null;
    return { root: archive, manifest: prior, artifactsDir, appliedPath };
  } catch { return null; }
}

/**
 * Cosa la run precedente ha lasciato sul server, per nome di workflow.
 *
 * E' la memoria che permette di distinguere "l'ho scritto io" da "qualcuno l'ha
 * cambiato". Senza, una ri-run non ha modo di accorgersi della differenza, ed e'
 * esattamente cio' che succedeva: riscriveva tutto e usciva con successo.
 */
export function memoriaPrecedente(outDir, run) {
  const f = join(outDir, `applied.run-${run}.json`);
  const manifestPath = join(outDir, `run-manifest.run-${run}.json`);
  if (!existsSync(f) || !existsSync(manifestPath)) return new Map();

  const root = resolve(outDir, '..', '..');
  const manifest = loadManifest(manifestPath);
  // `allowPartialPhases`: un piano parziale (destinatari in attesa) e' lo stato normale di
  // un cliente che aspetta un dato; senza il flag la memoria era sempre vuota per lui
  // (pine-hill-studio, 15/09 00:04: 15 workflow nostri letti come lavoro altrui).
  const manifestErrors = validateManifest(manifest, { root, requiredPhases: ['identity', 'plan'], allowPartialPhases: true });
  if (manifestErrors.length) {
    if (manifest?.phases?.plan?.status !== 'not_run') return new Map();
    const basis = trustedRecoveryBasis({ root, manifestPath, client: manifest.client,
      location: manifest.locationId, companyId: manifest.companyId, run });
    return basis ? memoriaPrecedente(basis.artifactsDir, run) : new Map();
  }

  /*
   * La ricevuta di apply e' la memoria anche quando il piano corrente non e' quello da cui
   * e' stata scritta: la run corrente ha appena rieseguito setup e plan, e cio' che sta
   * sul server e' ancora quello che la ricevuta dice. L'artifact su disco deve avere
   * ANCORA l'impronta registrata: un applied.json toccato a mano non e' una memoria.
   */
  const applyRow = manifest.phases?.apply;
  const prova = ['passed', 'partial', 'failed'].includes(applyRow?.status) ? applyRow : null;
  if (!prova?.evidence?.sha256) {
    if(manifest.specRevision?.archiveRoot) {
      const archive=assertExistingPathInside(root,resolve(root,manifest.specRevision.archiveRoot),'revision archive');
      const priorDir=join(archive,'artifacts',manifest.client);
      const prior=loadManifest(join(priorDir,`run-manifest.run-${run}.json`));
      if(prior?.client!==manifest.client || prior?.locationId!==manifest.locationId || prior?.companyId!==manifest.companyId || prior?.run!==manifest.run
        || prior?.manifestId!==manifest.specRevision.previousManifestId || prior?.specSha256!==manifest.specRevision.previousSpecSha256
        || JSON.stringify(prior?.expectedWorkflowNames)!==JSON.stringify(manifest.expectedWorkflowNames))return new Map();
      const priorSpec=assertExistingPathInside(archive,resolve(archive,prior.specPath),'archived spec');
      if(sha256File(priorSpec)!==manifest.specRevision.previousSpecSha256)return new Map();
      return memoriaPrecedente(priorDir,run);
    }
    return new Map();
  }
  if(!prova.evidence.present || !/^[0-9a-f]{64}$/.test(prova.evidence.sha256) || prova.evidence.path!==`artifacts/${manifest.client}/applied.run-${run}.json`
    || sha256File(f)!==prova.evidence.sha256)return new Map();

  try {
    const rows = JSON.parse(readFileSync(f, 'utf8'));
    if (!Array.isArray(rows)) return new Map();
    const expected = Array.isArray(manifest.expectedWorkflowNames)
      ? new Set(manifest.expectedWorkflowNames)
      : new Set();
    if (!expected.size
      || rows.some(r=>!expected.has(r?.name)) || (new Set(rows.map(r=>r.name)).size!==rows.length)) return new Map();

    /*
     * Una riga fallita senza id e' un workflow che non esiste sul server (il cleanup
     * lo ha tolto): non e' un ricordo, e non deve nemmeno invalidare gli altri. Il
     * 14/09/2026 un solo 503 su 22 avrebbe fatto trattare 21 workflow nostri come
     * «lavoro di qualcun altro» alla ri-run.
     */
    // Le righe con ok=false (fallite, fermate al cancello, saltate) non sono ricordi e
    // non invalidano gli altri; la riga fallita tiene l'id del workflow poi cancellato,
    // quindi il criterio e' `ok`, non la presenza dell'id (trovato da Opus il 14/09).
    const candidati = rows.flatMap((row) => row?.ok === true
      ? [row]
      : row?.priorReceipt?.ok === true ? [row.priorReceipt] : []);
    const trusted = candidati.filter((row) => row?.name && row.nostro === true && (row.scritto !== false || row.riusato===true)
      && row.id
      && /^[0-9a-f]{32}$/i.test(String(row.impronta || ''))
      && Array.isArray(row.triggerIds)
      && row.triggerIds.every((id) => typeof id === 'string')
      && Number.isInteger(row.version)
      && row.save?.autoSave?.ok===true && row.save?.commit?.ok===true && row.save?.validate?.ok===true);
    if (trusted.length !== candidati.length || new Set(trusted.map((row) => row.name)).size !== trusted.length
      || trusted.some((row) => !expected.has(row.name))) return new Map();
    return new Map(trusted.map((row) => [row.name, row]));
  } catch {
    return new Map();
  }
}

/**
 * @param {string} nome
 * @param {{status: string|null, steps: number, triggerIds: string[], impronta: string, version: number}} foto
 *        com'e' il workflow sul server adesso
 * @param {{impronta?: string, version?: number, triggerIds?: string[]}|undefined} ricordo
 *        com'era quando l'abbiamo scritto noi
 * @returns {{via: 'scrivi'|'salta'|'ferma', perche?: string}}
 *
 * Prima la risposta era una sola — si', sempre, in silenzio. Rilanciare `apply` su
 * un account consegnato ritrovava il workflow per nome, cancellava **tutti** i suoi
 * trigger (compresi quelli aggiunti a mano dal cliente), rimpiazzava gli step e
 * usciva con `exit 0`. Su un workflow pubblicato lo faceva dal vivo.
 */
export function decidiRiscrittura(nome, foto, ricordo, { publish = false, adopt = false, skipDrifted = false } = {}) {
  const statoConosciuto = foto?.status === 'draft' || foto?.status === 'published';
  const snapshotCompleto = statoConosciuto
    && Number.isInteger(foto?.steps)
    && Array.isArray(foto?.triggerIds)
    && /^[0-9a-f]{32}$/i.test(String(foto?.impronta || ''))
    && Number.isInteger(foto?.version);
  if (!snapshotCompleto) {
    return {
      via: skipDrifted ? 'salta' : 'ferma',
      perche: `"${nome}" ha una fotografia incompleta o con stato non verificato ` +
        '(servono status draft/published, version, fingerprint e triggerIds). ' +
        'Non riscrivo senza una rilettura completa.',
    };
  }

  // 1. Pubblicato. Riscriverlo tocca un'automazione che sta girando su contatti veri.
  //    Qui `--adopt` non basta: prendere in carico un workflow e' un'altra cosa dal
  //    modificarne uno vivo, e la flag che dice "so che e' pubblicato" e' --publish.
  if (foto.status === 'published' && !publish) {
    return {
      via: skipDrifted ? 'salta' : 'ferma',
      perche: `"${nome}" e' PUBBLICATO sul server. Riscriverlo modifica un'automazione ` +
              `attiva su contatti reali, e la pipeline scrive solo draft: lo modifica a mano ` +
              `la review, o si rilancia con --skip-drifted per lasciarlo com'e'.`,
    };
  }

  // 2. Esiste, ha del contenuto, e non risulta scritto da noi. Puo' essere il lavoro
  //    manuale di qualcun altro con lo stesso nome, o una nostra run di cui abbiamo
  //    perso l'artifact — che e' facile, `artifacts/` e' gitignorato.
  if (!ricordo) {
    if (!foto.steps && !foto.triggerIds.length) return { via: 'scrivi' };
    return {
      via: adopt ? 'scrivi' : (skipDrifted ? 'salta' : 'ferma'),
      perche: `"${nome}" esiste gia' con ${foto.steps} step e ${foto.triggerIds.length} trigger, ` +
              `ma non risulta scritto da questa pipeline (nessuna traccia in applied.run-*.json). ` +
              `Potrebbe essere lavoro fatto a mano. --adopt per prenderlo in carico e sovrascriverlo, ` +
              `--skip-drifted per lasciarlo stare.`,
    };
  }

  // 3. ID cambiato: stesso nome non significa stesso oggetto.
  if (!ricordo.id || !foto.id || ricordo.id !== foto.id) {
    return {
      via: adopt ? 'scrivi' : (skipDrifted ? 'salta' : 'ferma'),
      perche: `"${nome}" ha un ID diverso da quello ricordato (${ricordo.id || '(assente)'} → ${foto.id || '(assente)'}). ` +
        'Il workflow potrebbe essere stato cancellato e ricreato: serve --adopt esplicito.',
    };
  }

  // 4. Lo abbiamo scritto noi, ma da allora e' cambiato.
  if (ricordo.impronta && ricordo.impronta !== foto.impronta) {
    return {
      via: adopt ? 'scrivi' : (skipDrifted ? 'salta' : 'ferma'),
      perche: `"${nome}" e' stato MODIFICATO dopo la nostra ultima scrittura ` +
              `(impronta ${ricordo.impronta.slice(0, 8)}… → ${foto.impronta.slice(0, 8)}…, ` +
              `version ${ricordo.version} → ${foto.version}). Riscrivendolo si perde la modifica. ` +
              `--adopt per sovrascrivere comunque, --skip-drifted per saltarlo.`,
    };
  }

  if (!ricordo.impronta || !/^[0-9a-f]{32}$/i.test(String(ricordo.impronta)) || !Array.isArray(ricordo.triggerIds) || !Number.isInteger(ricordo.version)) {
    return {
      via: adopt ? 'scrivi' : (skipDrifted ? 'salta' : 'ferma'),
      perche: `"${nome}" ha un ricordo legacy incompleto: fingerprint, version e triggerIds sono obbligatori. ` +
        'Serve una nuova run manifestata o --adopt esplicito.',
    };
  }

  // 5. Lo abbiamo scritto noi, ma da allora e' cambiato.
  if (ricordo.impronta !== foto.impronta) {
    return {
      via: adopt ? 'scrivi' : (skipDrifted ? 'salta' : 'ferma'),
      perche: `"${nome}" e' stato MODIFICATO dopo la nostra ultima scrittura ` +
        `(impronta ${ricordo.impronta.slice(0, 8)}… → ${foto.impronta.slice(0, 8)}…, ` +
        `version ${ricordo.version} → ${foto.version}). Riscrivendolo si perde la modifica. ` +
        `--adopt per sovrascrivere comunque, --skip-drifted per saltarlo.`,
    };
  }
  return { via: 'scrivi' };
}

/**
 * Quali trigger si possono cancellare prima di riscrivere.
 *
 * `null` = nessun vincolo, cioe' il vecchio comportamento (cancellali tutti);
 * una lista = si tocca solo cio' che risulta nostro. Prima era sempre `null`, e su
 * un account consegnato quello vuol dire buttare via il trigger che il cliente ha
 * aggiunto a mano, senza dirlo.
 */
export function trigCancellabili({ esiste, ricordo, foto }) {
  if (!esiste) return [];
  if (!ricordo || !Array.isArray(ricordo.triggerIds)) return [];
  return ricordo.triggerIds.filter((id) => typeof id === 'string' && id.length > 0);
}

/**
 * Cerca il workflow col nome dato dentro una lista gia' letta dal server.
 *
 * L'ambiguita' di nome deve fermare `apply` solo quando riguarda IL workflow che
 * stiamo per scrivere (il nome dello spec, gia' col prefisso di run): due righe
 * altrui con lo stesso nome fra loro (bozze Ask AI, lavoro a mano di un altro
 * cliente...) non ci riguardano. Per questo chi chiama `listWorkflows()` a monte
 * passa `allowDuplicateNames: true` — la lista intera puo' avere duplicati — e la
 * scoperta di un doppione VERO avviene solo qui, filtrando per il nome cercato.
 */
export function findWorkflowRow(nome, righe) {
  const matches = righe.filter((r) => r.name === nome);
  if (matches.length > 1) throw new Error(`workflow "${nome}" ambiguo: piu' righe hanno lo stesso nome`);
  return matches[0] || null;
}

/**
 * Un workflow NON selezionato in una ripresa selettiva (`--only-workflow`).
 *
 * Senza ricordo in applied non e' nostro per questa pipeline: non si riusa e non si
 * scrive, si lascia com'e' e la riga resta bloccata nell'artifact. Prima la run si
 * fermava tutta («selective reuse lacks ownership»), e con lei il workflow
 * selezionato che non c'entrava (highcourt-events AI1, 04/10: "[AI1] Appuntamento
 * cancellato" fermava "[AI1] Evento Terminato"). Un ricordo che non torna con il
 * server (id diverso o workflow sparito) resta invece un errore: e' nostro e non
 * sappiamo cosa gli e' successo.
 */
export function selectiveReuseOwnership(nome, prior, current) {
  if (!prior) {
    return { via: 'lascia', perche: `"${nome}" non selezionato e senza ricordo in applied: ownership non provata, lasciato intatto ` +
      '(serve la sua riconciliazione, o --adopt dopo averlo guardato).' };
  }
  if (!current || prior.id !== current.id) throw new Error(`selective reuse lacks ownership: ${nome}`);
  return { via: 'riusa' };
}

/*
 * D2 (decisioni.tsv, 04/10): un draft col nome della run, il cui contenuto non e' quello della
 * nostra ricevuta (scrittura interrotta da un 503, o spec cambiato dopo), si riscrive solo se e'
 * NOSTRO. Il nome da solo non lo prova: la riserva Ask AI crea draft `[RUN] ...` con lo stesso
 * attore, e un revisore puo' crearne a mano. La prova e' il ledger: una create con risposta il cui
 * id e' quello live, e una nostra scrittura in corso o verificata dopo. Torna il ricordo con cui
 * decidiRiscrittura lo lascia scrivere, o null.
 *
 * Trigger: solo gli ID con ricevuta nel ledger sono nostri. Un POST incerto non
 * attribuisce gli ID sconosciuti, nemmeno per tipo e quantità: serve riconciliazione.
 */
export function ricordoDiCreazione({ journal, foto, triggers, desired }) {
  if (!journal?.id || foto?.id !== journal.id || foto.status !== 'draft' || !Array.isArray(triggers)) return null;
  const operations = Array.isArray(journal.operations) ? journal.operations : [];
  if (!operations.some(op => op.kind === 'create' && op.state === 'response' && op.id === journal.id)) return null;
  if (!['write_intent', 'write_uncertain', 'applied'].includes(journal.state)) return null;
  const invariato = Number.isInteger(journal.observedVersion) && journal.observedVersion === foto.version
    && /^[0-9a-f]{32}$/i.test(journal.observedFingerprint ?? '') && journal.observedFingerprint === foto.impronta;
  if (!invariato) {
    // L'ultimo stadio deve provare proprio la PUT atterrata. La sola creazione non attribuisce
    // a noi i byte di una modifica successiva, anche quando il server aveva risposto 503.
    const ultimo = operations.at(-1);
    if (journal.state === 'applied' || ultimo?.stage !== 'workflow_put'
      || !['intent', 'response'].includes(ultimo.state) || ultimo.osservato === true
      || !Number.isInteger(ultimo.putVersion) || ultimo.putVersion !== foto.version
      || !/^[0-9a-f]{64}$/i.test(ultimo.putSha256 ?? '') || ultimo.putSha256 !== foto.improntaPut) return null;
  }
  if (triggers.some(trigger => trigger?.active === true)) return null;
  const nostri = new Set(journal.triggerIds || []);
  const ignoti = triggers.filter(trigger => !nostri.has(trigger.id));
  if (ignoti.length) return null;
  return { ...foto, nostro: true, prova: 'creazione',
    triggerIds: triggers.filter(trigger => nostri.has(trigger.id)).map(trigger => trigger.id) };
}

/** ricordoDiCreazione col giornale del manifest della run: null se manifest, binding o nome non tornano. */
export function ricordoDiCreazioneDalLedger({ root, manifestPath, client, run, name, foto, triggers, desired }) {
  const manifest = loadManifest(assertExistingPathInside(root, resolve(root, manifestPath), 'workflow manifest'));
  const recovery = manifest?.workflowRecovery;
  if (!manifest || manifest.client !== client || manifest.run !== run || !recovery
    || recovery.binding?.client !== client || recovery.binding.run !== run || recovery.binding.locationId !== manifest.locationId
    || recovery.binding.sourceSha256 !== (manifest.sourceSha256 ?? null) || recovery.binding.specSha256 !== (manifest.specSha256 ?? null)
    || !manifest.expectedWorkflowNames?.includes(name)) return null;
  return ricordoDiCreazione({ journal: recovery.workflows?.[name], foto, triggers, desired });
}
