import {authorSourceDoc} from '@hermes-ghl-agent/engine';
import { workflowLink } from '../links.mjs';
import { planWorkflowLayout, layoutNames } from '@hermes-ghl-agent/engine';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { assertExistingPathInside } from '@hermes-ghl-agent/engine';
import { rigaStato, statoPulito } from './testi.mjs';
import { ATTESE, attesaInConsegna } from './attese.mjs';
import { applyCurrent, loadManifest } from '@hermes-ghl-agent/engine';

import { sourceResiduals as extractSourceResiduals, sourceResidualText, TITOLO_REQUISITI_SORGENTE } from '@hermes-ghl-agent/engine';

const hash = value => createHash('sha256').update(value).digest('hex');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sameBinding = (a, b) => a && Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([key, value]) => a[key] === value);

export function hasHumanHandoff(t) {
  return t.humanHandoff?.type === 'human-partial-handoff' && t.humanHandoff.status === 'accepted';
}

const FASI_COMPLETE = ['apply', 'review', 'delivery'];

/**
 * Una consegna completa provata dopo l'handoff lo supera: stesso cliente, run, fonte e location,
 * manifest con apply/review/delivery passed e delivery pulita con quelle stesse prove.
 * L'handoff resta in turno.json con `supersededBy`; le prove 03 della consegna parziale passano
 * in `supersededBy.previous`, cosi' la promozione a completed richiede ricevute nuove.
 */
export function supersedeHumanHandoff(t, { manifest, manifestSha256, delivery, expected, completionVerified, envLocationId, driveMarkdownSha256, driveSourceSha256, at }) {
  const driveIdentity = driveMarkdownSha256 ?? driveSourceSha256;
  if (!hasHumanHandoff(t)) return { superseded: false, reason: 'nessun handoff accettato' };
  const b = t.humanHandoff.binding;
  const reason = !manifest || !delivery ? 'nessuna consegna completa successiva'
    : manifest.client !== t.slug || manifest.run !== t.run || b.client !== t.slug || b.run !== t.run ? 'manifest di un altro cliente o run'
    : FASI_COMPLETE.some(phase => manifest.phases?.[phase]?.status !== 'passed')
      ? `fasi non tutte passed (${FASI_COMPLETE.map(phase => `${phase}: ${manifest.phases?.[phase]?.status ?? 'assente'}`).join(', ')})`
    : manifest.sourceResiduals?.length || manifest.phases?.delivery?.sourceResiduals?.length ? 'requisiti sorgente engineering non implementati'
    : completionVerified !== true ? 'prove del manifest non valide o non attuali'
    : hash(delivery) !== manifest.phases.delivery.evidence?.sha256 ? 'delivery diversa da quella provata nel manifest'
    : !statoPulito(rigaStato(delivery), expected) ? `delivery non pulita: ${rigaStato(delivery) ?? 'stato assente'}`
    : manifest.sourceSha256 !== b.sourceSha256 || b.sourceSha256 !== t.intake?.markdownSha256 ? 'fonte cambiata rispetto all handoff'
    : !driveIdentity || driveIdentity !== t.intake?.markdownSha256 ? 'originale Drive cambiato rispetto all handoff'
    : manifest.locationId !== b.locationId || b.locationId !== t.intake?.locationId || envLocationId !== b.locationId ? 'location cambiata rispetto all handoff'
    : Object.values(t.slackDelivery?.messages ?? {}).some(m => ['sending', 'uncertain'].includes(m.status)) ? 'notifica parziale incerta da riconciliare'
    : null;
  if (reason) return { superseded: false, reason };
  t.humanHandoff = { ...t.humanHandoff, status: 'superseded', supersededBy: { type: 'verified-full-delivery', at,
    run: manifest.run, manifestId: manifest.manifestId, manifestSha256, deliverySha256: hash(delivery),
    appliedSha256: manifest.phases.apply.evidence?.sha256 ?? null, specSha256: manifest.specSha256,
    sourceSha256: manifest.sourceSha256, locationId: manifest.locationId, expected,
    previous: { reviewFileId: t.reviewFileId ?? null, consegna: t.fasi?.consegna ?? null, drive03: t.fasi?.drive03 ?? null, esito: t.esito ?? null } } };
  delete t.fasi.consegna;
  delete t.fasi.drive03;
  return { superseded: true };
}

/** La consegna completa non si e' chiusa: torna l'handoff accettato con le sue prove 03, il tentativo resta nello storico. */
export function restoreHumanHandoff(t, reason, at) {
  const { previous, ...by } = t.humanHandoff.supersededBy;
  t.humanHandoff = { ...t.humanHandoff, status: 'accepted',
    revertedSupersessions: [...(t.humanHandoff.revertedSupersessions ?? []), { ...by, revertedAt: at, reason }] };
  delete t.humanHandoff.supersededBy;
  if (previous.reviewFileId) t.reviewFileId = previous.reviewFileId; else delete t.reviewFileId;
  for (const fase of ['consegna', 'drive03']) {
    if (previous[fase]) t.fasi[fase] = previous[fase]; else delete t.fasi[fase];
  }
  t.esito = previous.esito;
}

export const POLICY_PARZIALE = 'attese-v1';
const digest = value => hash(JSON.stringify(value));

/** Le evidenze della run su disco, legate fra loro: lancia se fonte, spec, location o apply non coincidono. */
function evidenze(root, t) {
  const read = file => readFileSync(assertExistingPathInside(root, file, 'evidenza handoff'));
  const manifestFile = `artifacts/${t.slug}/run-manifest.run-${t.run}.json`;
  const manifestBytes = read(manifestFile);
  const manifest = loadManifest(assertExistingPathInside(root, manifestFile, 'evidenza handoff'));
  const appliedBytes = read(`artifacts/${t.slug}/applied.run-${t.run}.json`);
  const env = parseEnv(read(`clients/${t.slug}.env`).toString());
  const spec = JSON.parse(read(manifest.specPath));
  const binding = { client: t.slug, run: t.run, locationId: t.intake.locationId,
    companyId: manifest.companyId, manifestId: manifest.manifestId,
    sourceSha256: manifest.sourceSha256, specSha256: manifest.specSha256,
    appliedSha256: hash(appliedBytes) };
  if (env.GHL_LOCATION_ID !== manifest.locationId || env.GHL_COMPANY_ID !== manifest.companyId
    || manifest.client !== t.slug || manifest.run !== t.run || manifest.locationId !== t.intake.locationId
    || manifest.sourceSha256 !== t.intake.markdownSha256
    || manifest.sourceDoc !== authorSourceDoc(t)
    || manifest.specPath !== `specs/${t.slug}.run-${t.run}.json`
    || hash(read(manifest.sourceDoc)) !== manifest.sourceSha256
    || hash(read(manifest.specPath)) !== manifest.specSha256
    || manifest.phases?.apply?.evidence?.sha256 !== binding.appliedSha256) {
    throw new Error('binding fonte/spec/client/run/apply handoff non attuale');
  }
  // Dopo una ri-run che registra un piano nuovo e si ferma prima di apply, la ricevuta resta
  // quella del piano vecchio: consegnarla vorrebbe dire consegnare un altro piano.
  if (!applyCurrent(manifest)) throw new Error('ricevuta di apply scritta da un piano diverso da quello registrato: handoff rifiutato');
  return { manifest, manifestBytes, applied: JSON.parse(appliedBytes), spec, binding };
}

const residuiDelPiano = plan => [...plan.decisions, ...(plan.riserva ?? [])].filter(d => d.attesa).map(d => ({ name: d.name, attesa: d.attesa })).concat((plan.sourceResiduals ?? []).map(r => ({ ...r, name: r.text, attesa: r.disposition==='semantic-blocked' ? 'semantic_blocked' : 'source_engineering_gap' })));

// Un residuo semantico nomina i workflow col nome logico dello spec; Slack lo lega ai workflow
// non consegnati col nome finale del layout. Solo nel checkpoint: l'approvazione resta quella del piano.
const conNomiFinali = (residui, layout) => residui.map(r => r.disposition !== 'semantic-blocked' ? r
  : { ...r, finalNames: (r.workflows ?? []).flatMap(name => layout.workflows.filter(row => row.logicalName === name).map(row => row.finalName)) });

/**
 * I residui come la consegna li chiude: ognuno col codice con cui entra nella parziale, e `draft`
 * sulla voce Ask AI il cui draft e' sul CRM (l'id che la recovery le lascia). L'approvazione resta
 * legata ai residui del piano.
 */
function residuiConsegnati(plan) {
  const draft = new Set((plan.riserva ?? []).filter(r => r.attesa && r.id).map(r => r.name));
  return residuiDelPiano(plan).map(r => ({ ...r, attesa: attesaInConsegna(r.attesa), ...(draft.has(r.name) ? { draft: true } : {}) }));
}

/**
 * Un handoff accettato prima di finalNames: approvazione e manifest sono gia' stati confrontati col
 * checkpoint preparato ora, quindi i suoi nomi finali valgono anche per i residui salvati.
 * Ritorna true se ha aggiunto qualcosa.
 */
export function completaNomiFinali(handoff, checkpoint) {
  let aggiunti = false;
  handoff.residui = handoff.residui.map(r => {
    if (r.disposition !== 'semantic-blocked' || 'finalNames' in r) return r;
    const preparato = checkpoint.residui.find(p => p.disposition === r.disposition && p.id === r.id && p.cause === r.cause);
    if (!preparato?.finalNames) return r;
    aggiunti = true;
    return { ...r, finalNames: preparato.finalNames };
  });
  return aggiunti;
}

/**
 * D1: la consegna parziale non aspetta una persona. L'approvazione la scrive il codice dal piano
 * di recovery, quando ogni workflow non consegnato ha in ATTESE un'uscita che lo salta.
 */
export function approvazioneParziale({ root, turno, plan, at }) {
  return { schemaVersion: 1, type: 'policy-partial-handoff-approval', policy: POLICY_PARZIALE,
    acceptedBy: `policy ${POLICY_PARZIALE} (D1)`, acceptedAt: at,
    approvalText: 'Consegna parziale decisa dal codice: ogni workflow non consegnato ha un codice di ATTESE la cui uscita e\' saltarlo. Nessuna pubblicazione.',
    binding: evidenze(root, turno).binding, planId: plan.planId, residui: residuiDelPiano(plan),
    publish: false, noAutomaticRetry: true, deliveryStage: '03-fatto' };
}

export function prepareHumanHandoff({ root, turno: t, approval, plan, previousDelivery = '' }) {
  const { manifest, manifestBytes, applied, spec, binding } = evidenze(root, t);
  if (approval?.type !== 'policy-partial-handoff-approval' || approval.schemaVersion !== 1 || approval.policy !== POLICY_PARZIALE
    || !sameBinding(approval.binding, binding) || !approval.acceptedBy?.trim() || !approval.approvalText?.trim()
    || !Number.isFinite(Date.parse(approval.acceptedAt)) || approval.publish !== false
    || approval.noAutomaticRetry !== true || approval.deliveryStage !== '03-fatto' || approval.planId !== plan?.planId) {
    throw new Error('approvazione parziale della policy non legata alle evidenze attuali');
  }
  const { manifestId, client, locationId, sourceSha256, specSha256, policyVersion, decisions, riserva = [], sourceResiduals = [], semanticDecision } = plan;
  if (!same(sourceResiduals, extractSourceResiduals(spec, manifest))) throw new Error('residui sorgente non legati allo spec corrente');
  if (plan.planId !== digest({ ...(sourceResiduals.length ? { sourceResiduals } : {}), ...(semanticDecision ? {semanticDecision} : {}), manifestId, client, locationId, sourceSha256, specSha256, policyVersion, decisions, ...(riserva.length ? { riserva } : {}) })
    || manifestId !== manifest.manifestId || client !== t.slug || locationId !== binding.locationId
    || sourceSha256 !== manifest.sourceSha256 || specSha256 !== manifest.specSha256 || plan.action !== 'deliver_partial') {
    throw new Error('piano di recovery non legato al manifest corrente o non da consegna parziale');
  }
  const names = manifest.expectedWorkflowNames;
  const layout = planWorkflowLayout(spec, { priorManifest: manifest });
  if (!Array.isArray(applied) || !Array.isArray(names) || names.length !== manifest.expectedWorkflowCount
    || !same(names, layoutNames(layout)) || new Set(names).size !== names.length
    || !same(decisions.map(d => d.name), names)) {
    throw new Error('elenco workflow handoff incompleto o ambiguo');
  }
  const residui = decisions.filter(d => d.attesa);
  const saved = decisions.filter(d => !d.attesa);
  const consegnata = r => r.attesa ? { ...r, attesa: attesaInConsegna(r.attesa) } : r;
  const riservaAperta = riserva.filter(r => r.attesa).map(consegnata);
  const riservaChiusa = riserva.filter(r => !r.attesa);
  const consegnati = saved.length + riservaChiusa.length;
  const totale = names.length + riserva.length;
  const ricevuta = name => applied.filter(row => row.name === name);
  if (!(residui.length + riservaAperta.length + sourceResiduals.length) || !saved.length) throw new Error('handoff richiede workflow consegnati e residui espliciti');
  for (const d of [...residui, ...riservaAperta]) {
    if (ATTESE[d.attesa]?.uscita !== 'salta_workflow') throw new Error(`residuo ${d.name} in attesa ${d.attesa}: la sua uscita non e' saltarlo`);
  }
  for (const d of saved) {
    const rows = ricevuta(d.name);
    if (d.action !== 'reuse' || d.verifiedPrior !== true || rows.length !== 1 || rows[0].ok !== true || rows[0].id !== d.id) {
      throw new Error(`workflow ${d.name} non riletto uguale alla nostra ultima scrittura`);
    }
  }
  if (!same(approval.residui, residuiDelPiano(plan))) throw new Error('approvazione non comprende i residui esatti del piano');
  const previousHash = typeof previousDelivery === 'string' ? hash(previousDelivery) : null;
  const deliveryHash = manifest.phases?.delivery?.evidence?.sha256;
  const currentHandoff = hasHumanHandoff(t) && sameBinding(t.humanHandoff.binding, binding)
    && t.humanHandoff.reportSha256 === previousHash && t.fasi?.consegna?.sha256 === previousHash;
  if (deliveryHash && previousHash !== deliveryHash && !currentHandoff) {
    throw new Error('referto precedente diverso dalla evidenza di consegna o handoff corrente');
  }
  const link = id => workflowLink(binding.locationId, id);
  const percent = (100 * consegnati / totale).toFixed(1);
  let report = `# Review umana parziale: ${t.cliente || t.slug}, RUN ${t.run}\n\n## Stato: CONSEGNATO PARZIALE, ${consegnati}/${totale} workflow consegnati in draft (${percent}%)\n\n`;
  report += 'Consegna parziale decisa dal codice con la policy delle attese (D1), senza approvazione umana. Sono consegnati i workflow che la recovery ha riletto uguali alla nostra ultima scrittura. Gli altri restano fuori, ognuno con la sua ragione qui sotto. La cartella 03-fatto indica il passaggio alla review umana, non la verifica completa. Nessuna pubblicazione autorizzata.\n\n';
  report += `## Policy e binding\n\n${approval.acceptedBy}, ${approval.acceptedAt}\n\n${approval.approvalText}\n\n`;
  report += [...Object.entries(binding), ['planId', plan.planId]].map(([key, value]) => `- ${key}: ${value}`).join('\n') + '\n\n';
  report += `## Prove e limiti\n\nManifest aggiornato ${manifest.updatedAt}. Setup: ${manifest.phases.setup?.status}. Apply: ${manifest.phases.apply.status}. Review campo per campo: ${manifest.phases.review?.status}. Nessun PASS completo dichiarato. Gli stati riportati sono quelli del piano di recovery e dell'ultima evidenza, non una nuova verifica campo per campo.\n\n`;
  report += `## Workflow non consegnati (${residui.length + riservaAperta.length})\n\n`;
  for (const d of residui) {
    const errore = ricevuta(d.name)[0]?.error;
    report += `### ${d.name}\n\n${d.id ? `[Apri workflow](${link(d.id)})\n\n- Workflow ID: ${d.id}\n` : ''}- Codice: \`${d.attesa}\`\n- Perche': ${ATTESE[d.attesa].consegna}\n- Piano: ${d.action}, ${d.errorCode ?? 'nessun codice'}\n`;
    if (d.observedFingerprint) report += `- Osservato sul server: impronta ${d.observedFingerprint}, version ${d.observedVersion}\n`;
    if (errore) report += `- Ultimo errore registrato: ${errore}\n`;
    report += '\n';
  }
  for (const r of riservaAperta) {
    report += `### ${r.name}\n\n${r.id ? `[Apri workflow](${link(r.id)})\n\n- Workflow ID: ${r.id}\n` : ''}- Codice: \`${r.attesa}\`\n- Perche': ${ATTESE[r.attesa].consegna}\n- Esito Ask AI: ${r.motivo}\n\n`;
  }
  if (sourceResiduals.length) report += `## ${TITOLO_REQUISITI_SORGENTE} (${new Set(sourceResiduals.map(r => r.id)).size})\n\n${sourceResiduals.map(r => `- ${sourceResidualText(r)}`).join('\n')}\n\nI draft riletti non provano questi meccanismi. Restano requisiti da completare, non prove di esecuzione.\n\n`;
  report += '## Workflow\n\n| Workflow | Evidenza | Link |\n|---|---|---|\n';
  for (const d of decisions) {
    report += `| ${d.name} | ${d.attesa ? `non consegnato: ${d.attesa}` : 'riletto uguale alla nostra ultima scrittura, review completa non provata'} | ${d.id ? `[Apri](${link(d.id)})` : '-'} |\n`;
  }
  for (const r of riserva.map(consegnata)) {
    report += r.attesa ? `| ${r.name} | non consegnato: ${r.attesa} | ${r.id ? `[Apri](${link(r.id)})` : '-'} |\n`
      : `| ${r.name} | creato da Ask AI e riletto alla creazione, review completa non provata | [Apri](${link(r.id)}) |\n`;
  }
  for (const [title, items] of [['Da fare a mano dallo spec corrente', spec.manual_checklist], ['Domande aperte dallo spec corrente', spec.open_questions]]) {
    if (Array.isArray(items) && items.length) report += `\n## ${title}\n\n${items.map(item => `- ${typeof item === 'string' ? item : JSON.stringify(item)}`).join('\n')}\n`;
  }
  if (!previousDelivery.trim()) throw new Error('referto precedente obbligatorio per conservare la checklist completa');
  report += '\n## Referto precedente e checklist completa\n\nLa checklist corrente sopra deriva dallo spec legato alla fonte. Il testo seguente conserva le attività della precedente consegna; le verifiche storiche non sono prove attuali e non sostituiscono i limiti dichiarati sopra.\n\n' + previousDelivery;
  return { report, checkpoint: { schemaVersion: 1, type: 'human-partial-handoff', status: 'accepted', binding,
    approval, approvalSha256: digest(approval), manifestSha256: hash(manifestBytes), planId: plan.planId,
    residui: conNomiFinali(residuiConsegnati(plan), layout), saved: consegnati, expected: totale,
    // Sul CRM ci sono anche i draft Ask AI salvati e non chiusi: Slack dice quante sono scritte, non quante consegnate.
    scritte: consegnati + riservaAperta.filter(r => r.id).length, fullVerification: false, noAutomaticRetry: true,
    // La decisione di ripresa della lane con cui si chiude: un handoff che la porta non si riapre (src/turno/ripresa-askai.mjs).
    ripresaAskAi: { motivo: plan.ripresaAskAi?.motivo ?? 'nessuna-riserva' } } };
}
