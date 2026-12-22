// Consegna: l'unico file che una persona legge alla fine di una run.
//
// Prima la run finiva con due righe di log e tre artifact JSON. Chi doveva
// consegnare al cliente apriva `applied.json`, `plan.json` e la UI, e ricostruiva
// a mano cosa era stato fatto — cioe' il lavoro che questa pipeline esiste per
// togliere. Un artifact di consegna non e' burocrazia: e' il punto in cui la run
// diventa comunicabile.
//
// Non fa nessuna chiamata a GHL. Legge quello che i passi precedenti hanno
// scritto, e questo e' deliberato: se la consegna rileggesse il server da se',
// direbbe una verita' diversa da quella su cui la review ha dato il verdetto.
//
//   node bin/ghl.mjs deliver --client <slug> --spec specs/<file>.json
//
// Il risultato e' `artifacts/<slug>/delivery.run-<RUN>.md`, e sulla VM e' anche il
// messaggio che l'agent manda su Telegram: la notifica non e' un canale in piu',
// e' questo file letto ad alta voce.
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assertExistingPathInside } from '../paths.mjs';
import { ROOT, ARTIFACTS, CLIENT, LOCATION, COMPANY, isMain } from '../ghl/client.mjs';
import { buchiDelPiano } from '../compile/buchi.mjs';
import { checkSpec } from '../compile/compile.mjs';
import { reserveChecklist } from '../compile/askai-reserve.mjs';
import { rigaManualeWallet } from '../setup/wallet.mjs';
import { rigaManualeAutoSave } from '../setup/autosave.mjs';
import { rigaManualeOpportunita } from '../setup/opportunita.mjs';
import { righeManualiKpi } from '../setup/vendite.mjs';
import { conteggioWorkflowConsegna, draftSulCrm, leggiRiserva } from './riserva-askai.mjs';
import { loadManifest, validateManifest, manifestFile, sha256File, recordPhase, writeArtifactText } from './manifest.mjs';
import { RECIPIENT_RESOLVER_VERSION, candidateLabels, isAmbiguousPersonCode } from '../compile/recipient-resolver.mjs';
import { inventoryFingerprint, resolutionFingerprint, validateRecipientResolutionArtifact } from './recipient-resolution.mjs';

import { sourceResiduals as extractSourceResiduals, sourceResidualText, TITOLO_REQUISITI_SORGENTE } from './source-residuals.mjs';
import { righeRientriDoppioni } from '../compile/simulazione-contatto.mjs';

const log = (...a) => console.log('[deliver]', ...a);

const arg = (flag, def) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : def;
};

const ORIGIN = process.env.GHL_APP_ORIGIN || 'https://app.gohighlevel.com';
const linkWorkflow = (id) => `${ORIGIN}/v2/location/${LOCATION}/automation/workflow/${id}`;

// I nomi dei workflow iniziano col prefisso di run fra parentesi quadre ("[A] 01. ...")
// e in markdown le quadre delimitano il testo del link: senza escape il link si
// rompe e resta a vista nel documento.
const escQuadre = (s) => String(s).replace(/([[\]])/g, '\\$1');

const leggi = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);

export function rigaRiserva(esito) {
  if (esito.chiusa) {
    return {
      name: esito.name,
      id: esito.esito.id,
      steps: esito.esito.steps,
      trigger: esito.esito.triggers?.[0]?.type ?? null,
      stato: esito.esito.status === undefined ? 'ignoto' : (esito.esito.status ?? 'mai pubblicato'),
      simbolo: '✓',
      testo: esito.pendenze?.length
        ? `creato da Ask AI e riletto alla creazione, con ${esito.pendenze.length} configurazioni da scegliere in review (sotto, Da fare a mano)`
        : 'creato da Ask AI e riletto alla creazione, review completa non provata',
      lane: 'ask-ai',
    };
  }
  // Il draft rimasto sul CRM e' il punto da cui la review lo completa: la riga tiene il link.
  return {
    name: esito.name,
    id: draftSulCrm(esito.esito) ? esito.esito.id : null,
    steps: esito.esito?.steps || 0,
    trigger: esito.esito?.triggers?.[0]?.type ?? null,
    stato: null,
    simbolo: esito.nonTentata ? '·' : '✗',
    testo: esito.nonTentata ? esito.motivo : `Ask AI non ha chiuso la voce: ${esito.motivo}`,
    lane: 'ask-ai',
  };
}

/** Le voci della riserva Ask AI che restano a una persona: le non chiuse e le configurazioni di una chiusa. */
export const vociDaFareRiserva = ({ riservaFallita, riservaDaConfigurare }) => [
  ...riservaFallita.map((item) => `${item.name}: ${item.motivo}`),
  ...riservaDaConfigurare.flatMap((item) => item.pendenze.map((pendenza) =>
    `Configurare in review in ${item.name} (${pendenza.disposizione}): ${pendenza.motivo}${pendenza.testo ? ` Fonte: «${pendenza.testo}»` : ''}`)),
];

// Conforme al piano ma non validato: ne' conforme ne' rotto, ne' saltato dal cancello della ri-run.
const NON_VALIDATO = '○';

export function calcolaStatoConsegna({ righe, applied, review, blocked = [], manifest, riserva = [], sourceResiduals = [] }) {
  const conformi = righe.filter((x) => x.simbolo === '✓').length;
  const rotti = righe.filter((x) => x.simbolo === '✗');
  const saltati = righe.filter((x) => x.simbolo === '·');
  const nonValidati = righe.filter((x) => x.simbolo === NON_VALIDATO);
  const riservaNonTentata = riserva.filter((x) => x.nonTentata);
  const riservaFallita = riserva.filter((x) => !x.nonTentata && !x.chiusa);
  // Le configurazioni da scegliere in review (esitiRiserva) vanno in checklist come quelle dei
  // compilati, che la voce sia chiusa o no: la logica non costruita la rende solo non chiusa.
  const riservaDaConfigurare = riserva.filter((x) => x.pendenze?.length);
  const partialRun = sourceResiduals.length > 0 || (manifest?.sourceResiduals?.length ?? 0) > 0 || blocked.length > 0
    || riservaNonTentata.length > 0
    || riservaFallita.length > 0
    || manifest?.phases?.plan?.status === 'partial'
    || manifest?.phases?.apply?.status === 'partial'
    || manifest?.phases?.review?.status === 'partial';
  return {
    conformi,
    rotti,
    saltati,
    nonValidati,
    riservaNonTentata,
    riservaFallita,
    riservaDaConfigurare,
    partialRun,
    stato: !applied ? 'solo-piano'
      : riservaNonTentata.length ? 'consegna-parziale-non-tentata'
        : rotti.length ? 'da-sistemare'
          : !review ? 'review-assente'
            : nonValidati.length ? 'non-validata'
            : saltati.length ? 'non-riscritta'
              : partialRun ? 'consegna-parziale'
                : 'completa',
  };
}

/** Lo stato di pubblicazione com'e', non com'era previsto che fosse. */
function descriviStati(stati, pubblicati) {
  if (!stati.size) return '';
  if (pubblicati.length) {
    return `⚠ **${pubblicati.length} workflow risultano PUBBLICATI** sul server: ` +
           pubblicati.map((a) => `"${a.name}"`).join(', ') + '. ' +
           'Un workflow pubblicato con un trigger attivo scrive a contatti reali.';
  }
  const voci = [...stati.entries()].map(([k, n]) => (k === 'sconosciuto' ? `${n} **di stato ignoto**` : `${n} ${k}`));
  return `Stato di pubblicazione${stati.has('sconosciuto') ? '' : ', letto dalla lista dei workflow'}: ${voci.join(', ')}.`;
}

/**
 * Lo stato di un workflow in una riga. Tiene distinte tre cose che e' facile
 * confondere, e confonderle e' il modo in cui si consegna un workflow rotto:
 * scritto (il server ha accettato), conforme (combacia col piano), valido
 * (il validatore di GHL non protesta).
 */
export function esitoRiga(applicato, revisione) {
  if (!applicato) return { simbolo: '✗', testo: 'non scritto' };
  /*
   * Saltato non e' ne' scritto ne' rotto: e' un workflow che il cancello della
   * ri-run ha lasciato com'era (pubblicato, modificato a mano, o non nostro).
   * Va detto qui, altrimenti la riga eredita l'esito della run precedente e la
   * consegna afferma di aver fatto un lavoro che questa run non ha fatto.
   */
  if (applicato.saltato) return { simbolo: '·', testo: `non riscritto in questa run — ${applicato.saltatoPerche || applicato.error || 'saltato'}` };
  if (applicato.save?.autoSave?.kind === 'not-draft') {
    return {
      simbolo: '✗',
      testo: `auto-save ${applicato.save.autoSave.status} not draft: salvataggio dell'editor non confermato`,
    };
  }
  if (!applicato.ok) return { simbolo: '✗', testo: `scritto male: ${applicato.error || 'rilettura incompleta'}` };
  if (!revisione) return { simbolo: '·', testo: 'scritto, review non eseguita' };
  // Non validato non e' valido: la riga dice perche' e non conta fra i conformi.
  if (revisione.ok === null) {
    const motivo = revisione.validate?.motivo ?? 'validate-workflows non eseguito';
    return { simbolo: NON_VALIDATO, testo: `conforme al piano, non validato: ${motivo}`, motivo };
  }
  const nonCompletata = revisione.ok === false && revisione.note?.find((n) => n.startsWith('review non completata'));
  if (nonCompletata) return { simbolo: '✗', testo: nonCompletata };
  if (revisione.ok !== true) {
    const q = revisione.differenze?.length || 0;
    const v = revisione.validate?.ok === false;
    return { simbolo: '✗', testo: v ? `non valido per GHL: ${revisione.validate.message}` : `${q} differenze dal piano` };
  }
  return { simbolo: '✓', testo: applicato.prova === 'creazione'
    ? 'conforme e valido, riscritto (D2): draft creato da noi con un contenuto diverso dal piano' : 'conforme e valido' };
}

export function deliver({ specPath } = {}) {
  const safeSpecPath = assertExistingPathInside(ROOT, specPath, 'spec');
  const spec = JSON.parse(readFileSync(safeSpecPath, 'utf8'));
  const specErrors = checkSpec(spec);
  if (specErrors.length) {
    console.error('\n✗ delivery bloccata: spec non valido.');
    for (const error of specErrors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return null;
  }
  const RUN = spec.run;
  const manifestPath = manifestFile(ARTIFACTS, RUN);
  const manifest = loadManifest(manifestPath);
  const pianoFile = join(ARTIFACTS, `plan.run-${RUN}.json`);
  const appliedFile = join(ARTIFACTS, `applied.run-${RUN}.json`);
  const reviewFile = join(ARTIFACTS, `review.run-${RUN}.json`);
  const resolutionFile = join(ARTIFACTS, `recipient-resolution.run-${RUN}.json`);
  const hasAppliedFile = existsSync(appliedFile);
  const requiredPhases = hasAppliedFile ? ['identity', 'plan', 'apply', 'review'] : ['plan'];
  if (manifest?.phases?.resolution?.status && manifest.phases.resolution.status !== 'not_run') requiredPhases.push('resolution');
  if (manifest?.phases?.proposal?.status && manifest.phases.proposal.status !== 'not_run') requiredPhases.push('proposal');
  const manifestErrors = validateManifest(manifest, {
    root: ROOT,
    requiredPhases,
    client: CLIENT,
    location: LOCATION,
    companyId: COMPANY,
    run: RUN,
    specSha256: sha256File(safeSpecPath),
    allowPartialPhases: true,
  });
  if (hasAppliedFile && !manifest?.phases?.apply?.evidence?.present) {
    manifestErrors.push('applied presente senza fase apply registrata nel manifest');
  }
  if (manifestErrors.length) {
    console.error('\n✗ delivery bloccata: catena di evidenze non verificabile.');
    for (const error of [...new Set(manifestErrors)]) console.error(`  - ${error}`);
    process.exitCode = 1;
    return null;
  }

  const piano = leggi(pianoFile);
  const applied = leggi(appliedFile);
  const review = leggi(reviewFile);
  const resolution = leggi(resolutionFile);
  const inventoryFile = join(ARTIFACTS, 'discovery', 'inventory.json');
  if (!piano) {
    console.error(`\n✗ manca artifacts/${CLIENT}/plan.run-${RUN}.json: non c'e' nulla da consegnare.\n`);
    process.exitCode = 1;
    return null;
  }
  if (!Array.isArray(piano.plan) || (!piano.plan.length && !(piano.workflowResults || []).length)) {
    console.error('\n✗ delivery bloccata: il piano non contiene workflow né risultati bloccati.\n');
    process.exitCode = 1;
    return null;
  }

  const provenanceErrors = [];
  const checkProvenance = (label, value) => {
    if (!value) return;
    if (value.manifestId !== manifest.manifestId) provenanceErrors.push(`${label}: manifestId diverso`);
    if (value.specSha256 !== manifest.specSha256) provenanceErrors.push(`${label}: specSha256 diverso`);
    if (value.client && value.client !== CLIENT) provenanceErrors.push(`${label}: client diverso`);
    if (value.run && value.run !== RUN) provenanceErrors.push(`${label}: run diversa`);
    if (label === 'review') {
      if (value.planSha256 !== manifest.phases.plan?.evidence?.sha256) provenanceErrors.push(`${label}: planSha256 non corrente`);
      if (value.appliedSha256 !== manifest.phases.apply?.evidence?.sha256) provenanceErrors.push(`${label}: appliedSha256 non corrente`);
    }
  };

  checkProvenance('plan', piano);
  checkProvenance('review', review);
  if (resolution) {
    const currentInventory = existsSync(inventoryFile) ? leggi(inventoryFile) : null;
    const resolutionErrors = validateRecipientResolutionArtifact(resolution, {
      client: CLIENT,
      locationId: LOCATION,
      companyId: COMPANY,
      run: RUN,
      manifestId: manifest.manifestId,
      specSha256: manifest.specSha256,
      resolverVersion: RECIPIENT_RESOLVER_VERSION,
      inventorySha256: currentInventory ? inventoryFingerprint(currentInventory) : null,
    });
    if (!currentInventory) resolutionErrors.push('inventory: artifact discovery assente');
    provenanceErrors.push(...resolutionErrors.map((error) => `resolution: ${error}`));
    if (piano?.resolutionSha256 && piano.resolutionSha256 !== resolutionFingerprint(resolution)) {
      provenanceErrors.push('plan: resolutionSha256 non corrente');
    }
  } else if (manifest?.phases?.resolution?.status && manifest.phases.resolution.status !== 'not_run') {
    provenanceErrors.push('resolution: artifact assente');
  }
  if (hasAppliedFile && !Array.isArray(applied)) provenanceErrors.push('applied: artifact non e\' un array');
  if (provenanceErrors.length) {
    console.error('\n✗ delivery bloccata: metadata degli artifact incoerenti.');
    for (const error of provenanceErrors) console.error(`  - ${error}`);
    process.exitCode = 1;
    return null;
  }


  const { reserve, esiti: riserva } = leggiRiserva({ artifactsDir: ARTIFACTS, client: CLIENT, locationId: LOCATION, run: RUN, specSha256: sha256File(specPath), spec });
  const attesi = conteggioWorkflowConsegna(spec, riserva);
  const perNome = new Map((applied || []).map((a) => [a.name, a]));
  const revPerNome = new Map((review?.esiti || []).map((e) => [e.name, e]));
  const blocked = (piano.workflowResults || []).filter((row) => !row.applicable);

  // Le ricevute precedenti potevano dedurre 'draft' dai trigger quando la riga era assente.
  const statoLetto = a => a?.statoDaLista === true || a?.status === 'published' ? a.status : undefined;
  const righeCompiler = piano.plan.map((w) => {
    const a = perNome.get(w.name);
    const r = revPerNome.get(w.name);
    return {
      name: w.name,
      id: a?.id ?? null,
      steps: a?.steps ?? '—',
      trigger: w.triggers[0]?.type ?? null,
      stato: !a ? null : statoLetto(a) === undefined ? 'ignoto' : (a.status ?? 'mai pubblicato'),
      ...esitoRiga(a, r),
    };
  });
  const righe = [...righeCompiler, ...riserva.map(rigaRiserva)];
  const sourceResiduals = extractSourceResiduals(spec, manifest);
  const statoConsegna = calcolaStatoConsegna({ righe, applied, review, blocked, manifest, riserva, sourceResiduals });
  const { conformi, rotti, saltati, nonValidati, partialRun } = statoConsegna;

  /*
   * Lo stato di pubblicazione, letto dalla lista e registrato da `apply`. Prima qui
   * c'era la frase fissa "Tutti in **draft**" — cioe' la garanzia numero uno del
   * progetto affermata da una didascalia invece che da un dato. `getWorkflow` non
   * espone `status`, quindi per settimane il campo e' rimasto `undefined` in
   * applied.json mentre la consegna dichiarava lo stato di tutti e 26.
   */
  const stati = new Map();
  for (const a of applied || []) {
    // `null` dalla lista e' un dato: vuol dire mai pubblicato. `undefined` e' l'assenza
    // del dato — un artifact scritto prima che qualcuno leggesse lo stato. Confonderli
    // farebbe dire "mai pubblicato" a una riga che non lo sa.
    const k = statoLetto(a) === undefined ? 'sconosciuto' : (a.status ?? 'mai pubblicato');
    stati.set(k, (stati.get(k) || 0) + 1);
  }
  // Un'altra run o un altro spec possono aver lasciato una ricevuta con lo stesso nome.
  const ricevutaVendite = (nome) => {
    const file = join(ARTIFACTS, `${nome}.run-${RUN}.json`);
    const d = existsSync(file) ? leggi(file) : null;
    return d?.location === LOCATION && d.manifestId === manifest.manifestId && d.specSha256 === sha256File(safeSpecPath) ? d : null;
  };
  const [dashboard, kpi] = ['dashboard', 'kpi'].map(ricevutaVendite);
  const pubblicati = [...(applied || []), ...(kpi?.workflow ?? []).map((w) => ({ ...w, status: w.stato }))].filter((a) => a.status === 'published');

  const md = [];
  const p = (s = '') => md.push(s);

  p(`# Consegna — ${spec.client} · RUN ${RUN}`);
  p();
  p(`Location \`${LOCATION}\` · cliente configurato \`${CLIENT}\` · ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);
  p();
  if (typeof review?.erroreDiSistema === 'string') {
    p(`**Errore di sistema nella review**, vale per ogni workflow: ${review.erroreDiSistema}`);
    p();
  } else if (review?.erroreDiSistema) {
    p(`**Errore di sistema nella review**: dal workflow "${review.erroreDiSistema.dalWorkflow}" in poi il validate e' saltato. ${review.erroreDiSistema.messaggio}`);
    p();
  }

  /*
   * Il verdetto sta in cima e dice anche cosa NON e' stato provato. Un documento
   * di consegna che afferma "funziona" senza dire fin dove si e' guardato e' il
   * modo in cui un draft mai innescato diventa una promessa al cliente.
   */
  if (!applied) {
    p('## Stato: solo piano, nulla e\' stato scritto');
    p();
    p('Questa e\' una dry-run. Sull\'account del cliente non e\' stato creato niente.');
  } else if (statoConsegna.riservaNonTentata.length) {
    p(`## Stato: consegna parziale · ${statoConsegna.riservaNonTentata.length} voci Ask AI non tentate`);
    p();
    p('La riserva non è stata eseguita fino a queste voci. La consegna non è completa.');
    for (const item of statoConsegna.riservaNonTentata) p(`- ${item.name}: ${item.motivo}`);
    if (rotti.length) p(`- ${rotti.length} voci già tentate da sistemare: sono elencate nella tabella e nella checklist.`);
  } else if (rotti.length) {
    p(`## Stato: ${conformi}/${righe.length} conformi, ${rotti.length} da sistemare` +
      (nonValidati.length ? `, ${nonValidati.length} non validati` : '') +
      (saltati.length ? `, ${saltati.length} non riscritti` : ''));
    p();
    p('**Non consegnare** finche\' i workflow elencati come non conformi non tornano verdi.');
  } else if (!review) {
    p(`## Stato: ${righe.length} workflow scritti, review non eseguita`);
    p();
    p('Gli step sono stati riletti dal server, ma nessuno ha confrontato i contenuti col');
    p('piano. Lancia `node bin/ghl.mjs review` prima di considerare chiusa la consegna.');
  } else if (nonValidati.length) {
    const motivi = [...new Set(nonValidati.map((r) => r.motivo))].join('; ');
    p(`## Stato: ${conformi} conformi al piano, ${nonValidati.length} non validati: ${motivi}` +
      (saltati.length ? `; ${saltati.length} non riscritti in questa run` : ''));
    p();
    p('Le righe con `○` combaciano col piano, ma `validate-workflows` di GHL non le ha');
    p('guardate: non sono valide per GHL finche\' una review non le valida.');
  } else if (saltati.length) {
    p(`## Stato: ${conformi}/${righe.length} conformi, ${saltati.length} non riscritti in questa run`);
    p();
    p('Nessun workflow e\' rotto, ma la run non ha toccato tutto quello che il piano');
    p('prevede: le righe con `·` dicono perche\'. Guarda quelle prima di consegnare —');
    p('quello che c\'e\' sul server per quei nomi puo\' essere di qualcun altro, o piu\'');
    p('recente del piano.');
  } else if (sourceResiduals.length) {
    p(`## Stato: consegna parziale · ${new Set(sourceResiduals.map(row=>row.id)).size} requisiti ${sourceResiduals.some(row=>row.disposition==='semantic-blocked') ? 'sorgente' : 'engineering'} non implementati`);
    p(`${conformi}/${righe.length} workflow conformi al piano. La rilettura dei draft non prova i requisiti sorgente ancora da costruire. Nessuna verifica di esecuzione su contatti reali.`);
  } else if (partialRun) {
    p(`## Stato: PARTIAL RUN · ${conformi}/${manifest?.expectedWorkflowCount || righe.length} workflow eleggibili`);
    p();
    p('Il sottoinsieme eleggibile può essere stato scritto e verificato. Alcuni workflow');
    p('sono rimasti in attesa: questa non è una delivery completa e non abilita la release.');
  } else {
    p(`## Stato: ${attesi}/${attesi} conformi al piano e validi per GHL`);
    p();
    p(descriviStati(stati, pubblicati));
    p();
    p('Cosa e\' stato verificato, e cosa no:');
    p();
    p('- ogni campo del piano ritrovato identico sul server, step per step;');
    p('- catena `next`/`parentKey` integra, step dopo step;');
    p('- `validate-workflows` di GHL senza obiezioni;');
    p('- trigger materializzati, del tipo giusto e non attivi (un `200` sulla creazione non basta come prova).');
    p();
    p('**Non** e\' verificato che i workflow scattino: quello si prova solo pubblicando');
    p('con un contatto di test, ed e\' una scelta da prendere dopo la consegna.');
  }
  p();
  if (applied && pubblicati.length && !rotti.length) {
    p(descriviStati(stati, pubblicati));
    p();
  }

  /*
   * Per chi legge la consegna senza conoscere la pipeline: i meccanismi che
   * spiegano perche' un workflow c'e' anche se il documento non dava tutto.
   * Vale per i revisori Acme Agency e per il cliente: le informazioni di un cliente
   * arrivano in tre, quattro call, e la run non aspetta l'ultima.
   */
  const provvisori = (resolution?.entries || []).filter((e) => e.code === 'service_assignee_fallback');
  const tolti = (resolution?.entries || []).filter((e) => e.stepDropped === true);
  const riservaChecklist = new Set(reserveChecklist(spec));
  const manual = [
    ...(piano.manual || []).filter((item) => !riservaChecklist.has(item)),
    ...vociDaFareRiserva(statoConsegna),
  ];
  const walletFile = join(ARTIFACTS, `wallet.run-${RUN}.json`);
  const rigaWallet = existsSync(walletFile) ? rigaManualeWallet(JSON.parse(readFileSync(walletFile, 'utf8'))) : null;
  if (rigaWallet) manual.push(rigaWallet);
  const autoSaveFile = join(ARTIFACTS, `autosave.run-${RUN}.json`);
  const rigaAutoSave = existsSync(autoSaveFile) ? rigaManualeAutoSave(JSON.parse(readFileSync(autoSaveFile, 'utf8'))) : null;
  if (rigaAutoSave) manual.push(rigaAutoSave);
  const opportunitaFile = join(ARTIFACTS, `opportunita.run-${RUN}.json`);
  const rigaOpportunita = existsSync(opportunitaFile) ? rigaManualeOpportunita(JSON.parse(readFileSync(opportunitaFile, 'utf8'))) : null;
  if (rigaOpportunita) manual.push(rigaOpportunita);
  if (hasAppliedFile) {
    p('## Vendite e acquisizione');
    p();
    if (!dashboard || !kpi) p(`- ⚠ ${[!kpi && 'KPI', !dashboard && 'Dashboard'].filter(Boolean).join(' e ')}: nessuna ricevuta di questa implementazione. Controllare sul CRM cosa esiste e completarlo a mano.`);
    if (dashboard) {
      const titolo = dashboard.id ? `[Dashboard](${ORIGIN}/v2/location/${LOCATION}/dashboard/${dashboard.id})` : 'Dashboard';
      p(`- ${titolo} · ${dashboard.esito} · ${dashboard.verificati?.length || 0}/${dashboard.attesi.length} widget verificati.`);
      if (dashboard.verificati?.length) p('- ' + dashboard.verificati.join(', '));
      p('- Le fasi mostrano la posizione attuale delle opportunità create nel periodo. Gli UTM della tabella usano la prima attribuzione di GHL.');
    }
    if (kpi?.pipeline) {
      p(`- KPI sulla pipeline «${kpi.pipeline}», ${kpi.esito}: ${kpi.workflow.map((w) => `${w.id ? `[${escQuadre(w.name)}](${linkWorkflow(w.id)})` : w.name} (${w.esito})`).join(', ') || 'nessun workflow'}.`);
      if (kpi.fasiMute?.length) p(`- Contano come non risposto le fasi: ${kpi.fasiMute.join(', ')}.`);
      p('- Il periodo scelto in alto filtra le opportunità per data di creazione, anche nelle vinte e nel valore vinto.');
    }
    if (dashboard) p('- Campi UTM trovati in inventario · ' + (dashboard.utm.presenti.join(', ') || 'nessuno'));
    p();
    if (dashboard) {
      if (dashboard.motivo) manual.push('Dashboard vendite: ' + dashboard.motivo);
      manual.push(...dashboard.note, ...dashboard.utm.note, ...dashboard.utm.aggiungi.map(f => `Campo ${f.model === 'opportunity' ? 'opportunità' : 'contatto'} da verificare: ${f.name}`));
      manual.push('Verificare con un lead di prova la mappatura dei parametri UTM da form e integrazioni ai campi del contatto o dell’opportunità e all’attribuzione GHL.');
    }
    if (kpi) manual.push(...righeManualiKpi(kpi, spec.workflows
      .filter((w) => [w.triggers ?? w.trigger].flat().some((t) => t?.kind === 'opportunity_changed')).map((w) => w.name)));
  }
  p('## Come leggere questa consegna');
  p();
  p('Il documento del cliente non dava tutte le informazioni, e la run non le ha aspettate:');
  p('quello che manca e\' scritto come tale dentro il CRM, e si riempie tra una call e l\'altra.');
  p();
  // Solo se la lista non ha letto pubblicati: l'avviso in cima direbbe il contrario.
  if (pubblicati.length) {
    p(`- **Non tutto in draft.** ${pubblicati.length} workflow risultano pubblicati (vedi l'avviso sopra): quelli`);
    p('  possono gia\' scrivere ai contatti. Controlla lo stato di ogni riga prima della release.');
  } else if (!righe.length || righe.some(r => !['draft', 'mai pubblicato'].includes(r.stato))) {
    p('- **Stato di pubblicazione incompleto.** La lista non prova lo stato di tutti i workflow.');
  } else {
    p('- **Tutto in draft.** Nessun workflow e\' pubblicato: niente parte verso i contatti finche\'');
    p('  una persona completa la review e segue la procedura separata di pubblicazione.');
  }
  p('- **Marche `[[DA CONFERMARE: ...]]`.** Un fatto che il documento non dava (prezzo, tempo,');
  p('  indirizzo, persona) e\' scritto cosi\' dentro il workflow, dove si vede. La lista completa e\'');
  p('  in «Da riempire prima di pubblicare». Finche\' ne resta una, la pubblicazione si rifiuta.');
  p(`- **Destinatari provvisori (${provvisori.length}).** Un task o una notifica destinati a una persona che non e\'`);
  p('  ancora un utente GHL della location, o a un nome che corrisponde a piu\' utenti, sono assegnati');
  p('  all\'utente di servizio dell\'agenzia, con la marca nel titolo. La run non sceglie fra i candidati.');
  p('  Quando la persona viene invitata o scelta, si dichiara `setup.user_map` e si rilancia: la');
  p('  pipeline verifica gli scostamenti prima di riscrivere i draft autorizzati.');
  p(`- **Passi tolti (${tolti.length}).** L\'assegnazione di un\'opportunita\' o di un contatto a una persona`);
  p('  inesistente o ambigua non ammette un ripiego: il passo e\' stato tolto e il workflow resta in piedi.');
  p('  Sono elencati in «Da fare a mano» e tornano al loro posto alla ri-run.');
  p('- **Workflow non scritti.** Restano fuori i workflow con un errore nello spec (forma, o un');
  p('  nome che la location non ha), quelli rimasti senza nemmeno un passo e quelli bloccati dalla');
  p('  review semantica (`SEMANTIC-BLOCKED`). Ognuno riporta la causa.');
  p();
  p('## Workflow');
  p();
  p('| | Workflow | Step | Trigger | Pubblicazione | Stato |');
  p('|---|---|---|---|---|---|');
  for (const r of righe) {
    const nome = r.id ? `[${escQuadre(r.name)}](${linkWorkflow(r.id)})` : escQuadre(r.name);
    p(`| ${r.simbolo} | ${nome} | ${r.steps} | ${r.trigger ?? 'manuale'} | ${r.stato ?? '—'} | ${r.testo} |`);
  }
  p();

  if (blocked.length) {
    p(`## Workflow non scritti (${blocked.length})`);
    p();
    p('Errori dello spec, workflow rimasti senza passi o bloccati dalla review semantica: una');
    p('persona mancante da sola non ferma piu\' un workflow (vedi «Come leggere questa consegna»).');
    p();
    for (const row of blocked) {
      p(`- **${escQuadre(row.name)}** · ${String(row.outcome || 'blocked').toUpperCase()}`);
      for (const error of row.errors || []) p(`  - ${error}`);
    }
    p();
  }

  if (reserve) {
    p('## Riserva Ask AI');
    p();
    const riservaRiuscita = reserve.status === 'attempted' && riserva.length > 0 && riserva.every((item) => item.chiusa);
    const motivoLane = riservaRiuscita
      ? 'Ask AI ha completato la riserva; ogni voce è classificata dalla rilettura del relativo workflow.'
      : (reserve.reason || 'Non eseguita.');
    p(`Stato lane: ${reserve.status}. ${motivoLane}`);
    p(`Referto: artifacts/${CLIENT}/askai-reserve.run-${RUN}.json. Le voci riuscite sono nella tabella Workflow con il link al readback server.`);
    for (const item of riserva.filter((x) => x.nonTentata)) p(`- Non tentata: ${item.name}: ${item.motivo}`);
    for (const item of riserva.filter((x) => !x.nonTentata && !x.chiusa)) p(`- Tentata ma non chiusa: ${item.name}: ${item.motivo}`);
    for (const item of statoConsegna.riservaDaConfigurare.filter((x) => x.chiusa)) p(`- Chiusa con ${item.pendenze.length} configurazioni da scegliere in review: ${item.name} (sotto, Da fare a mano)`);
    p();
  }

  if (sourceResiduals.length) {
    p(`## ${TITOLO_REQUISITI_SORGENTE}`);
    for (const row of sourceResiduals) p(`- [ ] ${sourceResidualText(row)}`);
    p();
  }

  const couplings = manifest?.phases?.plan?.semanticExecution?.couplings ?? [];
  if (couplings.length) {
    p('## Workflow consegnati che dipendono da uno non consegnato');
    for (const row of couplings) p(`- [ ] ${row.workflow} parte, ma la fase ${row.stage} la emette un workflow non consegnato (${row.emittedBy.join(', ')})`);
    p();
  }

  if (manual.length) {
    p(`## Da fare a mano (${manual.length})`);
    p();
    p('Configurazioni umane, integrazioni da collegare e attività assegnate dal documento.');
    p('Una dipendenza assente non dimostra un limite dell API. Il draft trasferisce la strategia e conserva i pendenti per la review umana.');
    p();
    manual.forEach((m) => p(`- [ ] ${m}`));
    p();
  }

  /*
   * I buchi, in ordine di lettura e uno per riga.
   *
   * E' la sezione che una persona compila con GHL aperto di fianco, quindi e'
   * numerata e dice sempre tre cose: quale workflow, quale step, quale campo. Una
   * lista di «manca il prezzo» senza il posto dove sta manda a cercarlo a mano in
   * 56 step, ed e' cosi' che un buco resta dentro.
   *
   * Sta prima delle domande aperte di proposito: quelle si girano al cliente, questi
   * bloccano `--publish`.
   */
  if (provvisori.length || tolti.length) {
    const nomeWf = (path) => {
      const m = /^\/workflows\/(\d+)(?:\/steps\/(\d+))?/.exec(String(path || ''));
      const wf = m ? spec?.workflows?.[Number(m[1])] : null;
      const st = m && m[2] !== undefined ? wf?.steps?.[Number(m[2])] : null;
      return { workflow: wf?.name ?? path, step: st ? (st.name || st.type) : null };
    };
    const richiesto = (e) => e.requestedIntent?.name || e.requestedIntent?.email || e.requestedIntent?.role || e.intent?.name || e.intent?.role || '(non indicato)';
    const motivo = (code, candidates) => (isAmbiguousPersonCode(code)
      ? `ambiguo, candidati: ${candidateLabels(candidates).join(', ')} [${code}]`
      : code ?? '\u2014');
    p(`## Persone che il CRM non conosce (${provvisori.length + tolti.length})`);
    p();
    p('Nomi e ruoli citati dal documento che non corrispondono a un utente GHL della location, o che');
    p('corrispondono a piu\' utenti (ambigui: la run non sceglie, elenca i candidati).');
    p('Per ognuno: invitare la persona, poi `setup.user_map: { "<nome nel documento>": "<nome esatto su GHL>" }`');
    p('nello spec e ri-run. Per un ambiguo il valore e\' l\'id o l\'email del candidato giusto.');
    p('Se il ruolo non ha una persona dietro, va deciso chi lo copre.');
    p();
    if (provvisori.length) {
      p('| Workflow | Passo | Chiesto dal documento | Ora assegnato a | Motivo |');
      p('|---|---|---|---|---|');
      for (const e of provvisori) {
        const { workflow, step } = nomeWf(e.path);
        p(`| ${escQuadre(workflow)} | ${escQuadre(step ?? '\u2014')} | ${escQuadre(richiesto(e))} | ${escQuadre(e.selected?.name ?? '\u2014')} (provvisorio) | ${escQuadre(motivo(e.requestedCode, e.candidates))} |`);
      }
      p();
    }
    if (tolti.length) {
      p('**Passi tolti**');
      p();
      for (const e of tolti) {
        const { workflow, step } = nomeWf(e.path);
        const perche = isAmbiguousPersonCode(e.code) ? escQuadre(motivo(e.code, e.candidates)) : `[${e.code ?? '\u2014'}]`;
        p(`- ${escQuadre(workflow)} · passo «${escQuadre(step ?? '\u2014')}» → "${escQuadre(richiesto(e))}" ${perche}`);
      }
      p();
    }
  }

  /*
   * Cosa abbiamo creato sul CRM, e cosa c'era gia'.
   *
   * E' la prima domanda di chi apre l'account di un cliente dopo una run: quali di
   * queste pipeline le avete messe voi? Il registro lo scrive `setup --apply`; i nomi
   * sul CRM restano puliti di proposito, perche' un prefisso "[A]" davanti a una
   * pipeline del cliente rompe i suoi report esattamente come rinominargli una fase.
   *
   * Nessuna di queste voci blocca niente: creare le pipeline che il documento del
   * cliente prevede E' implementare il documento. La sezione serve a dire chi ha fatto
   * cosa, non a chiedere il permesso.
   */
  const registro = leggi(join(ARTIFACTS, `setup.run-${RUN}.json`));
  const creato = [
    ['pipeline create', registro?.pipelines],
    ['pipeline estese con fasi nuove', registro?.stages],
    ['tag creati', registro?.tags],
    ['campi creati', registro?.fields],
    ['lost reason creati', registro?.lostReasons],
  ].filter(([, v]) => v?.length);
  if (creato.length) {
    const totale = creato.reduce((n, [, v]) => n + v.length, 0);
    p(`## Creato da noi sul CRM (${totale})`);
    p();
    p('Quello che sull\'account non c\'era e che abbiamo aggiunto seguendo il documento.');
    p('Niente di preesistente e\' stato rinominato o cancellato.');
    p();
    for (const [titolo, voci] of creato) {
      p(`**${titolo} (${voci.length})**`);
      p();
      voci.forEach((v) => p(`- ${typeof v === 'string' ? v : (v.name ?? JSON.stringify(v))}`));
      p();
    }
    if (registro?.failed?.length) {
      p(`**non riusciti (${registro.failed.length})**`);
      p();
      registro.failed.forEach((f) => p(`- ${f.kind} "${f.name}": ${f.status}`));
      p();
    }
  }

  const buchi = buchiDelPiano(piano.plan ?? []);
  if (buchi.length) {
    p(`## Da riempire prima di pubblicare (${buchi.length})`);
    p();
    p('Fatti che il documento del cliente non dava. L\'agent non li ha inventati: ha');
    p('lasciato una marca `[[DA CONFERMARE: ...]]` al loro posto, e la marca e\' dentro il');
    p('workflow in draft. Finche\' ne resta una, il workflow non va pubblicato.');
    p();
    let wfCorrente = null;
    let n = 0;
    for (const b of buchi) {
      if (b.workflow !== wfCorrente) {
        wfCorrente = b.workflow;
        p();
        p(`**${escQuadre(wfCorrente)}**`);
        p();
      }
      n += 1;
      p(`${n}. **${b.cosa}**  `);
      p(`   ${b.step ?? '—'} → campo \`${b.campo}\``);
    }
    p();
  }

  if (piano.openQuestions?.length) {
    p(`## Da confermare col cliente (${piano.openQuestions.length})`);
    p();
    piano.openQuestions.forEach((q) => p(`- ${q}`));
    p();
  }

  if (piano.warnings?.length) {
    p(`## Avvisi (${piano.warnings.length})`);
    p();
    piano.warnings.forEach((w) => p(`- ${w}`));
    p();
  }

  // E' un avviso: un suo errore non deve togliere la consegna di workflow gia' scritti.
  let rientri;
  try { rientri = righeRientriDoppioni(spec); } catch (error) {
    rientri = [`Simulazione non eseguita (${String(error.message || error).slice(0, 200)}): giri e doppioni non controllati.`];
  }
  if (rientri.length) {
    p(`## Rientri e doppioni (${rientri.length})`);
    p();
    p('Un contatto finto passato offline in tutti i workflow, con il rientro acceso. E\' un avviso:');
    p('non ha fermato la scrittura. Ogni riga va guardata prima di pubblicare.');
    p();
    rientri.forEach((riga) => p(`- ${riga}`));
    p();
  }

  if (piano.unverified?.length) {
    p('## Trigger dalla forma non confermata');
    p();
    p(`${piano.unverified.join(', ')} — non ne abbiamo un esemplare catturato dalla UI di`);
    p('questa location, quindi potrebbero non scattare. Configurane uno a mano e rilancia');
    p('`discover` per catturarne il payload.');
    p();
  }

  p('## Tracce');
  p();
  p(`- piano: \`artifacts/${CLIENT}/plan.run-${RUN}.json\``);
  if (applied) p(`- esiti di scrittura: \`artifacts/${CLIENT}/applied.run-${RUN}.json\``);
  if (resolution) p(`- risoluzioni destinatari: \`artifacts/${CLIENT}/recipient-resolution.run-${RUN}.json\``);
  if (existsSync(join(ARTIFACTS, `proposal.run-${RUN}.json`))) p(`- proposal read-only: \`artifacts/${CLIENT}/proposal.run-${RUN}.json\``);
  if (review) p(`- referto della review: \`artifacts/${CLIENT}/review.run-${RUN}.json\``);
  p(`- log delle scritture: \`artifacts/audit.log\``);
  p();

  const file = join(ARTIFACTS, `delivery.run-${RUN}.md`);
  mkdirSync(ARTIFACTS, { recursive: true });
  writeArtifactText(file, md.join('\n'));
  const deliveryStatus = !applied
    ? 'failed'
    : (rotti.length === 0 && !partialRun ? 'passed' : 'failed');
  recordPhase({
    root: ROOT,
    manifestFilePath: manifestPath,
    phase: 'delivery',
    artifactFile: file,
    status: deliveryStatus,
    extra: {
      conformi,
      totale: righe.length,
      eleggibili: righe.length,
      blocked: blocked.length,
      riservaTotale: riserva.length,
      riservaNonTentata: statoConsegna.riservaNonTentata.length,
      riservaFallita: statoConsegna.riservaFallita.length,
      riservaDaConfigurare: statoConsegna.riservaDaConfigurare.length,
      partial: partialRun,
      sourceResiduals,
    },
  });

  log(`${conformi}/${righe.length} conformi · ${manual.length} voci in checklist · ${piano.openQuestions?.length || 0} domande aperte · ${buchi.length} buchi da riempire`);
  log('consegna:', file.replace(ROOT + '/', ''));
  if (!applied) {
    log('solo piano: delivery informativa, nessuna scrittura verificata.');
    process.exitCode = 3;
  }
  if (rotti.length) {
    log(`${rotti.length} workflow da sistemare prima di consegnare.`);
    process.exitCode = 1;
  }
  if (partialRun) {
    log(`run parziale: ${blocked.length + statoConsegna.riservaNonTentata.length + statoConsegna.riservaFallita.length + sourceResiduals.length} voci in attesa, da sistemare o requisiti sorgente non implementati; delivery non verde.`);
    process.exitCode = 1;
  }
  return file;
}

if (isMain(import.meta.url)) {
  const s = arg('--spec', null);
  if (!s) {
    console.error('manca --spec: la consegna non sa quale RUN raccontare.');
    process.exit(2);
  }
  deliver({ specPath: resolve(ROOT, s) });
}
