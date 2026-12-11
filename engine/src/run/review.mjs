// Review: quello che il server ha davvero combacia col piano?
//
// La rilettura che fa `run.mjs` conta gli step e i trigger, e per due mesi e'
// stato l'unico controllo automatico. Conta poco: un workflow con 12 step giusti
// nel numero e un oggetto email sbagliato passa, e passa anche uno con l'attesa
// di 3 giorni diventata 3 ore. Il cliente lo scopre a workflow pubblicato.
//
// Qui il confronto e' campo per campo, e il criterio e' questo: **il piano e'
// l'asserzione**. Ogni valore che il compilatore ha deciso deve ritrovarsi
// identico sul server, allo stesso percorso. I campi che il server aggiunge di
// suo non sono un problema e non vengono guardati: sono suoi, non nostri.
//
// La regola vale anche al contrario, ed e' la ragione per cui non c'e' una
// tabella di comparatori per tipo di azione. Una tabella va aggiornata a ogni
// azione nuova, e il giorno che si dimentica una riga la review diventa una
// bugia silenziosa. Un confronto ricorsivo sul piano non si dimentica niente.
//
//   node bin/ghl.mjs review --client <slug> --spec specs/<file>.json
//
// Esce 1 se un workflow non combacia: e' pensato per stare in mezzo a una catena
// e fermarla, non per essere letto da un umano che si fida.
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ROOT, ARTIFACTS, CLIENT, LOCATION, COMPANY, hasSession, isMain } from '../ghl/client.mjs';
import { getWorkflow, getTriggers, validateWorkflow, chain, snapshot, listWorkflows, impronta } from '../ghl/wf.mjs';
import { IMPOSTAZIONI_WORKFLOW, impostazioniDifformi } from '../ghl/impostazioni-workflow.mjs';
import { findWorkflowRow } from './rirun.mjs';
import { normalizeControlFlowGraph as normalizeSavedGraph } from '../ghl/wf-router-control-flow.mjs';
import { controllaCatena } from '../ghl/wf-schema.mjs';
import { isDeepStrictEqual } from 'node:util';
import { assertExistingPathInside } from '../paths.mjs';
import { applyCurrent, loadManifest, validateManifest, manifestFile, sha256File, recordPhase, writeArtifactJson } from './manifest.mjs';
import { RECIPIENT_RESOLVER_VERSION } from '../compile/recipient-resolver.mjs';
import { checkSpec } from '../compile/compile.mjs';
import { eSegnaposto, mascheraRiletto } from '../compile/azioni/famiglia3-strumenti.mjs';
import { inventoryFingerprint, resolutionFingerprint, validateRecipientResolutionArtifact } from './recipient-resolution.mjs';

export { controllaCatena };

/**
 * Dove il piano ha un segnaposto `[REDACTED:env:NOME]` il server deve avere un valore:
 * se rilegge il segnaposto o niente, `risolviSegreti()` non e' stata chiamata. Il valore
 * vero non entra mai nella differenza.
 */
export function segretiNonRisolti(atteso, ottenuto, percorso = 'step') {
  const out = [];
  const visita = (a, o, p) => {
    if (eSegnaposto(a)) {
      if (typeof o !== 'string' || !o.trim() || eSegnaposto(o)) {
        out.push({ percorso: p, atteso: a, ottenuto: eSegnaposto(o) ? o : (o ?? null), perche: 'segreto non risolto sul server: risolviSegreti() saltata o variabile vuota' });
      }
      return;
    }
    if (Array.isArray(a)) return a.forEach((x, i) => visita(x, Array.isArray(o) ? o[i] : undefined, `${p}[${i}]`));
    if (a && typeof a === 'object') for (const [k, x] of Object.entries(a)) visita(x, o && typeof o === 'object' ? o[k] : undefined, `${p}.${k}`);
  };
  visita(atteso?.attributes, ottenuto?.attributes, `${percorso}.attributes`);
  return out;
}

const log = (...a) => console.log('[review]', ...a);

const arg = (flag, def) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : def;
};

/**
 * Confronto ricorsivo asimmetrico: tutto cio' che sta nell'atteso deve stare
 * nell'ottenuto, allo stesso percorso e con lo stesso valore. Il contrario no.
 *
 * L'asimmetria e' il punto. Il server arricchisce i documenti di campi suoi
 * (`meta`, `uiData`, flag di stato) e confrontare per uguaglianza piena
 * produrrebbe centinaia di differenze irrilevanti, che e' il modo piu' rapido
 * per far ignorare un referto.
 *
 * Gli array si confrontano per indice e per lunghezza: un tag in piu' o in meno
 * conta, e l'ordine degli step conta.
 */
export function diff(atteso, ottenuto, percorso = '', out = [], { strictNull = false } = {}) {
  if (atteso === undefined) return out;
  if (atteso === null) {
    if (!strictNull) return out;
    if (ottenuto !== null) out.push({ percorso, atteso: null, ottenuto: taglia(ottenuto), perche: 'valore diverso' });
    return out;
  }

  if (Array.isArray(atteso)) {
    if (!Array.isArray(ottenuto)) {
      out.push({ percorso, atteso, ottenuto: ottenuto ?? null, perche: 'atteso un array' });
      return out;
    }
    if (atteso.length !== ottenuto.length) {
      out.push({ percorso, atteso: `${atteso.length} elementi`, ottenuto: `${ottenuto.length} elementi`, perche: 'lunghezza diversa' });
    }
    atteso.forEach((v, i) => diff(v, ottenuto[i], `${percorso}[${i}]`, out, { strictNull }));
    return out;
  }

  if (typeof atteso === 'object') {
    if (typeof ottenuto !== 'object' || ottenuto === null) {
      out.push({ percorso, atteso, ottenuto: ottenuto ?? null, perche: 'atteso un oggetto' });
      return out;
    }
    for (const k of Object.keys(atteso)) {
      diff(atteso[k], ottenuto[k], percorso ? `${percorso}.${k}` : k, out, { strictNull });
    }
    return out;
  }

  // Foglia. I numeri arrivano a volte come stringa dal server ("3" per 3): e' una
  // differenza di trasporto, non di contenuto, e segnalarla nasconderebbe quelle vere.
  const uguale = typeof atteso === 'number' || typeof ottenuto === 'number'
    ? String(atteso) === String(ottenuto)
    : atteso === ottenuto;
  if (!uguale) {
    out.push({ percorso, atteso: taglia(atteso), ottenuto: taglia(ottenuto), perche: 'valore diverso' });
  }
  return out;
}

/** I corpi email sono lunghi: nel referto va la differenza, non il documento. */
const taglia = (v) => (typeof v === 'string' && v.length > 120 ? v.slice(0, 117) + '...' : v ?? null);

export function triggerBindingErrors(trigger, workflowId, prefix = 'trigger') {
  const errors = [];
  const snake = trigger?.workflow_id;
  const camel = trigger?.workflowId;
  if (snake === undefined && camel === undefined) {
    errors.push({ percorso: `${prefix}.workflowId`, atteso: workflowId, ottenuto: null, perche: 'binding workflow assente' });
    return errors;
  }
  if (snake !== undefined && snake !== workflowId) {
    errors.push({ percorso: `${prefix}.workflow_id`, atteso: workflowId, ottenuto: snake, perche: 'binding workflow errato' });
  }
  if (camel !== undefined && camel !== workflowId) {
    errors.push({ percorso: `${prefix}.workflowId`, atteso: workflowId, ottenuto: camel, perche: 'binding workflow errato' });
  }
  if (snake !== undefined && camel !== undefined && snake !== camel) {
    errors.push({ percorso: `${prefix}.workflowId`, atteso: snake, ottenuto: camel, perche: 'binding camelCase e snake_case in conflitto' });
  }
  return errors;
}

// Un workflow saltato dal cancello della ri-run e' una decisione di
// conservazione, non un readback da validare contro il piano corrente.
export function reviewableAppliedRow(applied) {
  return applied?.saltato !== true;
}

export function expectedReuseTemplates(pianificato, applicato) {
  const templates = applicato?.save?.templates;
  if (!Array.isArray(templates) || !templates.length
    || applicato.save.autoSave?.ok !== true || applicato.save.commit?.ok !== true || applicato.save.validate?.ok !== true) {
    throw new Error('selective reuse lacks successful saved templates');
  }
  if (!isDeepStrictEqual(normalizeSavedGraph(chain(pianificato.steps)), normalizeSavedGraph(templates))) {
    throw new Error('selective reuse saved templates differ from current plan');
  }
  return templates;
}

/*
 * Il validate e' una scrittura: su un workflow che non e' nostro, o che la run ha
 * lasciato intatto perche' non in draft, non parte. La review lo dice nell'esito.
 * `validaDalVivo`: la riga non scritta da questa run e' proprio quella che
 * `--repair-reused` vuole confermare, e la conferma e' il validate dal vivo.
 */
function percheNonSiValida(applicato, { validaDalVivo = false } = {}) {
  if (applicato.nostro === false) return 'workflow non scritto da questa pipeline: lasciato intatto, non si valida';
  if (applicato.status && applicato.status !== 'draft') return `workflow ${applicato.status}, non draft: lasciato intatto, non si valida`;
  if (applicato.scritto === false && applicato.riusato !== true && !validaDalVivo) {
    return `workflow lasciato intatto da questa run${applicato.error ? ` (${String(applicato.error).slice(0, 160)})` : ''}: non si valida`;
  }
  return null;
}

/*
 * Documento e trigger in una lettura. Con `riusaValidate` (la review della run appena
 * scritta) il validate di apply vale se version e impronta sono quelle della prova e il
 * validate non ha cambiato il workflow: il contenuto e' lo stesso che il validatore ha
 * gia' visto. Una ricevuta di un'altra run, un contenuto cambiato, o un validate che ha
 * cambiato il workflow (o di cui non si sa), si rivalida.
 */
export const SPUNTA_SPENTA = 'spunta del workflow non accesa';

async function rileggiPerReview(id) {
  const [wf, triggers] = await Promise.all([
    getWorkflow(id).catch(e => e),
    getTriggers(id).catch(e => e),
  ]);
  // I guasti di trasporto o di sistema seguono la politica di ritento del chiamante.
  for (const e of [wf, triggers]) if (e instanceof Error && (e.transitorio || e.sistemico)) throw e;
  if (wf instanceof Error) return { wf: { error: String(wf.message || wf) }, triggers: [] };
  if (triggers instanceof Error) throw triggers;
  return { wf, triggers };
}

export async function revisionaUno(pianificato, applicato, { riusaValidate = false, nonValidare = null, validaDalVivo = false } = {}) {
  if (!applicato?.id) return revisionaReadback(pianificato, applicato, {}, []);
  let { wf, triggers } = await rileggiPerReview(applicato.id);
  if (wf.error) return revisionaReadback(pianificato, applicato, wf, triggers);
  const provato = riusaValidate && applicato.scritto !== false && applicato.save?.validate?.ok === true
    && applicato.validateHaCambiatoIlWorkflow === false
    && wf.version === applicato.version
    && impronta({ templates: wf.workflowData?.templates || wf.templates || [], triggers, workflowId: applicato.id }) === applicato.impronta;
  const motivo = percheNonSiValida(applicato, { validaDalVivo }) ?? nonValidare;
  const validate = provato ? applicato.save.validate
    : motivo ? { ok: null, motivo } : await validateWorkflow(applicato.id, { wf, triggers });
  if (validate.transitorio) {
    throw Object.assign(new Error(`validate-workflows ${validate.status || 'errore di rete'}: ${validate.message}`), { transitorio: true });
  }
  if (!provato && !motivo) {
    ({ wf, triggers } = await rileggiPerReview(applicato.id));
  }
  return revisionaReadback(pianificato, applicato, wf, triggers, { validate });
}

export function revisionaReadback(pianificato, applicato, wf, trigServer, { validate = null } = {}) {
  const esito = {
    name: pianificato.name,
    id: applicato?.id ?? null,
    ok: false,
    differenze: [],
    catena: [],
    validate: null,
    note: [],
  };

  if (!applicato?.id) {
    esito.note.push('non presente in applied.json: non e\' mai stato scritto.');
    return esito;
  }

  if (wf.error) {
    esito.note.push(`rilettura fallita: ${wf.error.slice(0, 200)}`);
    return esito;
  }

  if (wf.name !== pianificato.name) {
    esito.differenze.push({ percorso: 'name', atteso: pianificato.name, ottenuto: wf.name, perche: 'nome diverso' });
  }
  for (const k of impostazioniDifformi(wf)) {
    esito.differenze.push({ percorso: k, atteso: IMPOSTAZIONI_WORKFLOW[k], ottenuto: wf[k] ?? null, perche: SPUNTA_SPENTA });
  }

  const templates = wf.workflowData?.templates || wf.templates || [];

  /*
   * Il piano porta gli step come li ha compilati; il server porta la forma SCRITTA,
   * che e' `chain(steps)`. Su una catena diritta le due liste coincidono, quindi per
   * un anno confrontarle direttamente e' bastato. Su un albero no: un passo con
   * `rami` diventa un nodo condizione, un nodo per ramo e i passi sotto, e il
   * confronto per indice troverebbe "1 step atteso, 6 ottenuti" su un workflow
   * corretto. Quindi si chiama la stessa funzione della scrittura.
   */
  let attesi;
  try {
    attesi = applicato.riusato === true ? expectedReuseTemplates(pianificato, applicato) : chain(pianificato.steps);
  } catch (e) {
    esito.note.push(`il piano non e' scrivibile: ${String(e.message).slice(0, 200)}`);
    return esito;
  }

  if (templates.length !== attesi.length) {
    esito.differenze.push({
      percorso: 'steps',
      atteso: `${attesi.length} step`,
      ottenuto: `${templates.length} step`,
      perche: 'numero di step diverso',
    });
  }

  attesi.forEach((atteso, i) => {
    // Il riletto porta i segreti veri: ogni confronto qui sotto (e la review su disco)
    // vede la copia mascherata. Prima si guarda che il server abbia un valore dove il
    // piano ha un segnaposto, senza stamparlo.
    if (templates[i]) esito.differenze.push(...segretiNonRisolti(atteso, templates[i], `steps[${i}]`));
    const ottenuto = templates[i] ? mascheraRiletto(atteso, templates[i]) : templates[i];
    if (!ottenuto) {
      esito.differenze.push({ percorso: `steps[${i}]`, atteso: atteso.type, ottenuto: null, perche: 'step mancante' });
      return;
    }
    // L'id combaciante e' cio' che dice che e' lo STESSO step, non uno che
    // gli assomiglia: senza, un riordino silenzioso passerebbe inosservato.
    if (atteso.id !== ottenuto.id) {
      esito.differenze.push({ percorso: `steps[${i}].id`, atteso: atteso.id, ottenuto: ottenuto.id, perche: 'step sostituito o riordinato' });
    }
    const attesoContenuto = {
      type: atteso.type,
      name: atteso.name,
      attributes: atteso.attributes,
      workflowsActionType: atteso.workflowsActionType,
      settings: atteso.settings,
    };
    diff(attesoContenuto, ottenuto, `steps[${i}]`, esito.differenze);

    const normalizzaLink = (step) => ({
      next: step?.next ?? null,
      parentKey: step?.parentKey ?? null,
      parent: step?.parent ?? null,
      sibling: step?.sibling ?? null,
      order: step?.order ?? null,
      ...(Object.hasOwn(step || {}, 'nodeType') ? { nodeType: step.nodeType } : {}),
    });
    diff(normalizzaLink(atteso), normalizzaLink(ottenuto), `steps[${i}].graph`, esito.differenze, { strictNull: true });
    if (ottenuto.active === false) {
      esito.differenze.push({ percorso: `steps[${i}].active`, atteso: true, ottenuto: false, perche: 'step disabilitato' });
    }
    if (ottenuto.deleted === true) {
      esito.differenze.push({ percorso: `steps[${i}].deleted`, atteso: false, ottenuto: true, perche: 'step cancellato' });
    }
  });

  esito.catena = controllaCatena(templates);

  if (trigServer.length < pianificato.triggers.length) {
    esito.differenze.push({
      percorso: 'triggers',
      atteso: `${pianificato.triggers.length}`,
      ottenuto: `${trigServer.length}`,
      perche: 'trigger non materializzato: il workflow non scattera\'',
    });
  }
  /*
   * Un trigger IN PIU' e' una differenza, e prima non lo era: il confronto scorreva
   * solo i trigger pianificati e ignorava tutto il resto. Su un workflow che ne porta
   * uno che non abbiamo messo noi — un residuo di una run interrotta, o qualcosa
   * aggiunto a mano — la review diceva "conforme". Un trigger di troppo fa entrare
   * contatti nell'automazione da una porta che il piano non prevede: e' esattamente il
   * genere di cosa che una review esiste per vedere.
   */
  if (trigServer.length > pianificato.triggers.length) {
    const inPiu = trigServer.slice(pianificato.triggers.length);
    esito.differenze.push({
      percorso: 'triggers',
      atteso: `${pianificato.triggers.length}`,
      ottenuto: `${trigServer.length}`,
      perche: `trigger non previsti dal piano: ${inPiu.map((t) => `"${t.name || t.type}"`).join(', ')}`,
    });
  }
  /*
   * Un trigger `active` fa entrare contatti veri; su un workflow in draft non deve
   * esserlo. E' la garanzia numero uno del progetto, e nessun livello di prova la
   * guardava: `setTriggers` scrive `active: publish` e nessuno rileggeva il campo.
   */
  const attesoActive = applicato.status === 'published';
  pianificato.triggers.forEach((atteso, i) => {
    const ottenuto = trigServer[i];
    if (!ottenuto) return; // gia' segnalato sopra
    /*
     * `filters` non esiste: non lo scrive il compilatore e non lo restituisce il
     * server, quindi la riga precedente confrontava `undefined` con `undefined` e
     * passava sempre. Una condizione che non puo' fallire in una review si legge come
     * un controllo in piu' e vale meno di zero. Al suo posto ci sono i campi che
     * esistono davvero e che cambiano il comportamento: il nome (e' cio' che una
     * persona legge nella UI), `active` e `deleted`.
     */
    const actions = (atteso.actions || []).map((action) => ({
      ...action,
      workflow_id: applicato.id,
    }));
    const conditions = (atteso.conditions || []).map((condition) => {
      const { id: _conditionId, ...stable } = condition || {};
      return stable;
    });
    const triggerExpected = {
      type: atteso.type,
      masterType: atteso.masterType,
      name: atteso.name,
      conditions,
      schedule_config: atteso.schedule_config,
      actions,
      workflow_id: applicato.id,
      active: attesoActive,
      deleted: false,
      ...(ottenuto.status !== undefined && ottenuto.status !== null ? { status: 'draft' } : {}),
    };
    diff(
      triggerExpected,
      ottenuto,
      `triggers[${i}]`,
      esito.differenze,
    );
    esito.differenze.push(...triggerBindingErrors(ottenuto, applicato.id, `triggers[${i}]`));
  });

  // Il validatore di GHL, lo stesso che chiama la UI. Non e' il nostro giudizio:
  // e' il server che dice se il workflow e' sano.
  esito.validate = validate;

  // Tre stati, e ogni consumatore legge questo: true conforme e valido, false non conforme
  // o non valido, null conforme al piano ma non validato. null e' falsy: chi lo ignora non
  // lo conta come valido.
  const conforme = esito.differenze.length === 0 && esito.catena.length === 0;
  esito.ok = !conforme || validate?.ok === false ? false : validate?.ok === true ? true : null;
  return esito;
}

export async function review({ specPath } = {}) {
  const safeSpecPath = assertExistingPathInside(ROOT, specPath, 'spec');
  const spec = JSON.parse(readFileSync(safeSpecPath, 'utf8'));
  const specErrors = checkSpec(spec);
  if (specErrors.length) {
    console.error('\n✗ review bloccata: spec non valido.');
    for (const error of specErrors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return null;
  }
  const RUN = spec.run;
  const manifestPath = manifestFile(ARTIFACTS, RUN);
  const manifest = loadManifest(manifestPath);
  const requiredPhases = ['identity', 'plan'];
  if (manifest?.phases?.resolution?.status && manifest.phases.resolution.status !== 'not_run') requiredPhases.push('resolution');
  if (manifest?.phases?.proposal?.status && manifest.phases.proposal.status !== 'not_run') requiredPhases.push('proposal');
  const manifestErrors = validateManifest(manifest, {
    root: ROOT,
    requiredPhases,
    client: CLIENT,
    location: LOCATION,
    companyId: COMPANY,
    run: RUN,
    specSha256: sha256File(specPath),
    allowPartialPhases: true,
  });
  if (!['passed', 'partial'].includes(manifest?.phases?.apply?.status)) {
    manifestErrors.push('fase apply non passata: review non autorizzata');
  } else if (!applyCurrent(manifest)) {
    manifestErrors.push('fase apply scritta da un piano diverso da quello corrente: review non autorizzata');
  }
  if (manifestErrors.length) {
    console.error('\n✗ review bloccata: manifest/provenienza non verificabili.');
    for (const error of [...new Set(manifestErrors)]) console.error(`  - ${error}`);
    process.exitCode = 1;
    return null;
  }

  const pianoFile = join(ARTIFACTS, `plan.run-${RUN}.json`);
  const appliedFile = join(ARTIFACTS, `applied.run-${RUN}.json`);
  const resolutionFile = join(ARTIFACTS, `recipient-resolution.run-${RUN}.json`);
  const inventoryFile = join(ARTIFACTS, 'discovery', 'inventory.json');
  for (const f of [pianoFile, appliedFile]) {
    if (!existsSync(f)) {
      // Un artifact assente non e' "niente da revisionare": e' una review che non
      // e' mai avvenuta. Passare in silenzio qui vale come mentire.
      console.error(
        `\n✗ manca ${f.replace(ROOT + '/', '')}\n` +
        `  La review confronta il piano con il server: senza quei due file non c'e' confronto.\n` +
        `  Lancia prima: node bin/ghl.mjs apply --client ${CLIENT} --spec <spec>\n`
      );
      process.exitCode = 1;
      return null;
    }
  }

  const piano = JSON.parse(readFileSync(pianoFile, 'utf8'));
  const applied = JSON.parse(readFileSync(appliedFile, 'utf8'));
  if (manifest?.phases?.resolution?.status && manifest.phases.resolution.status !== 'not_run') {
    if (!existsSync(resolutionFile)) {
      console.error(`\n✗ manca ${resolutionFile.replace(ROOT + '/', '')}: resolution richiesta dal manifest.\n`);
      process.exitCode = 1;
      return null;
    }
    const resolution = JSON.parse(readFileSync(resolutionFile, 'utf8'));
    if (!existsSync(inventoryFile)) {
      console.error(`\n✗ manca ${inventoryFile.replace(ROOT + '/', '')}: inventory richiesta dalla resolution.\n`);
      process.exitCode = 1;
      return null;
    }
    const currentInventory = JSON.parse(readFileSync(inventoryFile, 'utf8'));
    const resolutionErrors = validateRecipientResolutionArtifact(resolution, {
      client: CLIENT,
      locationId: LOCATION,
      companyId: COMPANY,
      run: RUN,
      manifestId: manifest.manifestId,
      resolverVersion: RECIPIENT_RESOLVER_VERSION,
      specSha256: manifest.specSha256,
      inventorySha256: inventoryFingerprint(currentInventory),
    });
    if (piano.resolutionSha256 !== resolutionFingerprint(resolution)) {
      resolutionErrors.push('plan: resolutionSha256 non corrente');
    }
    if (resolutionErrors.length) {
      console.error('\n✗ review bloccata: resolution non verificabile.');
      for (const error of [...new Set(resolutionErrors)]) console.error(`  - ${error}`);
      process.exitCode = 1;
      return null;
    }
  }
  const perNome = new Map(applied.map((a) => [a.name, a]));
  const blocked = (piano.workflowResults || []).filter((row) => !row.applicable);

  log(`RUN ${RUN} · ${piano.plan.length} workflow pianificati · location ${LOCATION}`);

  const esiti = [];
  let erroreDiSistema = null;
  const repairReused = process.argv.includes('--repair-reused');
  if(repairReused && !manifest.specRevision?.archiveRoot)throw new Error('reuse repair requires an archived spec revision');
  const liveRows=repairReused?await listWorkflows({allowDuplicateNames:true}):null;
  const daRiparare = (a) => repairReused && a?.ok===false && a.scritto===false && a.nostro===true && !a.saltato && !a.error
    && a.save?.autoSave?.ok===true && a.save?.commit?.ok===true && a.save?.validate?.ok===true;
  let repaired=0;
  for (const w of piano.plan) {
    const a=perNome.get(w.name);
    if (!reviewableAppliedRow(a)) {
      log(`· ${w.name} lasciato intatto: escluso dalla review di conformità`);
      continue;
    }
    const began=new Date().toISOString(),started=Date.now();
    // Un errore su un workflow e' il suo esito, non la caduta della review: gli altri arrivano al referto.
    // Un errore di trasporto si ritenta una volta. Uno di sistema (allowlist, configurazione,
    // identita', membership) vale da li' in poi: si scrive una volta in testa e non si valida piu'.
    const revisiona = () => revisionaUno(w, a, { riusaValidate: true, validaDalVivo: daRiparare(a),
      nonValidare: erroreDiSistema && `errore di sistema in testa al referto, dal workflow ${erroreDiSistema.dalWorkflow}: non si valida` })
      .catch((error) => error);
    let e = await revisiona();
    if (e instanceof Error && e.transitorio) {
      log(`↻ ${w.name}: errore di trasporto, riprovo una volta (${String(e.message || e).slice(0, 120)})`);
      e = await revisiona();
    }
    if (e instanceof Error && e.sistemico && !erroreDiSistema) {
      erroreDiSistema = { messaggio: String(e.message || e).slice(0, 300), dalWorkflow: w.name };
      log(`✗ errore di sistema dal workflow ${w.name}, la review non valida piu': ${erroreDiSistema.messaggio}`);
      e = await revisiona();
    }
    if (e instanceof Error) {
      e = { name: w.name, id: a?.id ?? null, ok: false, differenze: [], catena: [], validate: null,
        note: [`review non completata: ${String(e.message || e).slice(0, 300)}`] };
    }
    if(daRiparare(a) && e.ok===true) {
      const live=findWorkflowRow(w.name,liveRows);
      if(!live || live.id!==a.id || live.status!=='draft')throw new Error(`reuse repair scope/status changed: ${w.name}`);
      const foto=await snapshot(live.id,live.status);
      if(foto.impronta!==a.impronta || foto.version!==a.version)throw new Error(`reuse repair drift: ${w.name}`);
      Object.assign(a,foto,{ok:true,riusato:true,scritto:false,startedAt:began,finishedAt:new Date().toISOString(),durationMs:Date.now()-started});
      repaired++;
    }
    esiti.push(e);
    if (e.ok === true) {
      log(`✓ ${e.name}`);
    } else if (e.ok === null) {
      log(`· ${e.name}: conforme al piano, validate-workflows non eseguito: ${e.validate?.motivo ?? 'validate assente'}`);
    } else {
      log(`✗ ${e.name}`);
      e.note.forEach((n) => console.log(`     ${n}`));
      e.catena.forEach((c) => console.log(`     catena: ${c}`));
      for (const d of e.differenze.slice(0, 6)) {
        console.log(`     ${d.percorso}: ${d.perche} · atteso ${JSON.stringify(d.atteso)} · letto ${JSON.stringify(d.ottenuto)}`);
      }
      if (e.differenze.length > 6) console.log(`     ...e altre ${e.differenze.length - 6} differenze (vedi il referto)`);
      if (e.validate?.ok === false) console.log(`     validate-workflows: ${e.validate.message}`);
    }
  }

  if(repairReused) {
    if(!esiti.every(e=>e.ok===true) || applied.some(a=>!a.ok))throw new Error('reuse repair incomplete; no evidence rewritten');
    writeArtifactJson(appliedFile,applied);
    recordPhase({root:ROOT,manifestFilePath:manifestPath,phase:'apply',artifactFile:appliedFile,status:'passed',extra:{readbackOnly:true,repairedReused:repaired}});
    log(`${repaired} righe riusate confermate da snapshot e review live; nessuna scrittura CRM.`);
  }
  const brutti = esiti.filter((e) => e.ok === false);
  const nonValidati = esiti.filter((e) => e.ok === null);
  const conformi = esiti.length - brutti.length - nonValidati.length;
  const file = join(ARTIFACTS, `review.run-${RUN}.json`);
  mkdirSync(ARTIFACTS, { recursive: true });
  writeArtifactJson(file, {
    reviewedAt: new Date().toISOString(),
    client: CLIENT,
    specClient: spec.client,
    run: RUN,
    location: LOCATION,
    manifestId: manifest.manifestId,
    specSha256: manifest.specSha256,
    planSha256: manifest.phases.plan.evidence.sha256,
    appliedSha256: sha256File(appliedFile),
    ...(erroreDiSistema ? { erroreDiSistema } : {}),
    totale: esiti.length,
    conformi,
    nonValidati: nonValidati.length,
    expectedTotal: piano.workflowResults?.length ?? piano.plan.length,
    partial: blocked.length > 0,
    blocked,
    esiti,
  });
  const incompleta = blocked.length > 0 || nonValidati.length > 0 || !esiti.length;
  recordPhase({
    root: ROOT,
    manifestFilePath: manifestPath,
    phase: 'review',
    artifactFile: file,
    status: brutti.length ? 'failed' : incompleta ? 'partial' : 'passed',
    extra: {
      total: esiti.length,
      conformi,
      nonValidati: nonValidati.length,
      expectedTotal: piano.workflowResults?.length ?? piano.plan.length,
      blocked: blocked.length,
    },
  });

  console.log('');
  log(`${conformi}/${esiti.length} workflow eleggibili conformi al piano e validi.`);
  if (nonValidati.length) log(`${nonValidati.length} conformi al piano ma non validati: la review non chiude la run.`);
  if (blocked.length) log(`${blocked.length} workflow in attesa: la review del sottoinsieme non chiude la run.`);
  log('referto:', file.replace(ROOT + '/', ''));

  if (brutti.length) {
    log(`non conformi: ${brutti.map((b) => b.name).join(', ')}`);
    process.exitCode = 1;
  } else if (incompleta) {
    process.exitCode = 3;
  }
  return esiti;
}

if (isMain(import.meta.url)) {
  if (!hasSession()) {
    log('serve la sessione admin: la review rilegge dall\'API interna.');
    process.exitCode = 1;
  } else {
    const s = arg('--spec', null);
    if (!s) {
      console.error('manca --spec: la review non sa quale RUN confrontare.');
      process.exit(2);
    }
    await review({ specPath: resolve(ROOT, s) });
  }
}
