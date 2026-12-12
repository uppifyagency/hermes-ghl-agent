import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { prepareHumanHandoff, approvazioneParziale, supersedeHumanHandoff, completaNomiFinali } from '../src/turno/human-handoff.mjs';
import { corpoSlack } from '../src/turno/messaggio-slack.mjs';
import { planRecovery } from '../../engine/src/run/recovery.mjs';
import { azionePiano, ATTESE } from '../src/turno/attese.mjs';
import { completionStatus, recoveryAction } from '../src/turno/lifecycle.mjs';
import { statoPulito, rigaStato } from '../src/turno/testi.mjs';
import { gruppo, voci } from './helpers/slack-voci.mjs';

const slack = checkpoint => corpoSlack({ cliente: 'Lumen', humanHandoff: checkpoint }, { esito: 'parziale', stato: null, attesi: checkpoint.expected, link: 'L' });

const hash = value => createHash('sha256').update(value).digest('hex');
const NAME = '[AI1] In trattativa (Corsi finanziati)';
const RISERVA = [{ name: '[AI1] R01 Raccolta recensioni – task ad alta priorità', attesa: 'askai_non_chiusa',
  motivo: '0 step dopo 1 tentativo (causa: salvataggio-ui-assente)' }];
const CHIUSA = { name: '[AI1] R02 Privacy firmata', attesa: null, id: 'askai-closed-id' };
const DA_COMPLETARE = { name: '[AI1] R03 Avviso al titolare', attesa: 'askai_da_completare', id: 'askai-unsupported-id',
  motivo: 'Ask AI ha salvato il workflow ma non ha costruito 1 requisiti della fonte: (unsupported) Ask AI non scrive questa azione Fonte: «Avviso al titolare»' };
function fixture(t, { residuo = 'drift', riserva = [], semantico = null, residui = null, ricalcolata = null } = {}) {
  const root = mkdtempSync(join(import.meta.dirname, 'handoff-fixture-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const slug = 'northwind-academy', run = 'AI1', locationId = 'northwind-location', companyId = 'northwind-company';
  for (const dir of [`artifacts/${slug}`, 'clients', 'specs', `client-docs/${slug}`]) mkdirSync(join(root, dir), { recursive: true });
  const document = 'Lumen operational source';
  const specObject = { run, workflows: [...Array.from({ length: 37 }, (_, i) => ({ name: `Saved ${i}` })), { name: 'In trattativa (Corsi finanziati)' }] };
  const spec = JSON.stringify(specObject);
  writeFileSync(join(root, `client-docs/${slug}/documento-operativo.md`), document);
  writeFileSync(join(root, `specs/${slug}.run-${run}.json`), spec);
  writeFileSync(join(root, `clients/${slug}.env`), `GHL_LOCATION_ID=${locationId}\nGHL_COMPANY_ID=${companyId}\n`);
  const workflowId = 'a1b389c5-58e2-4f74-992f-5dc99489feb0';
  const applied = [...Array.from({ length: 37 }, (_, i) => ({ name: `[AI1] Saved ${i}`, id: `id-${i}`, status: 'draft', stepsOk: true, triggersOk: true, ok: true, nostro: true, impronta: `f${i}`, version: 4 })),
    { name: NAME, id: workflowId, status: 'draft', ok: true, nostro: true, impronta: 'ours', version: 2 }];
  const bytes = JSON.stringify(applied);
  writeFileSync(join(root, `artifacts/${slug}/applied.run-${run}.json`), bytes);
  const manifest = { client: slug, run, locationId, companyId, manifestId: 'manifest-lumen', updatedAt: '2026-10-02T23:25:55Z',
    sourceDoc: `client-docs/${slug}/documento-operativo.md`, sourceSha256: hash(document), specPath: `specs/${slug}.run-${run}.json`, specSha256: hash(spec),
    expectedWorkflowCount: 38, expectedWorkflowNames: applied.map(x => x.name),
    phases: { setup: { status: 'passed' }, plan: { status: 'passed', evidence: { present: true, sha256: 'plan-a' } },
      apply: { status: 'failed', evidence: { present: true, sha256: hash(bytes) }, planSha256: 'plan-a' }, review: { status: 'not_run' }, verify: { status: 'not_run' } } };
  if (semantico) manifest.phases.plan.semanticExecution = { approved: specObject.workflows.slice(0, 37).map(w => w.name), couplings: [], decisionSha256: 'semantic-decision',
    residuals: [{ id: 'trattativa', text: 'Segui le trattative dei corsi finanziati', reason: 'Manca il controllo', source_lines: [1, 1], disposition: 'semantic-blocked',
      cause: 'requisito-bloccato', workflows: ['In trattativa (Corsi finanziati)'], inBreve: semantico, sourceDoc: manifest.sourceDoc, sourceSha256: manifest.sourceSha256 }] };
  if (semantico && residui) manifest.phases.plan.semanticExecution.residuals = residui(manifest.phases.plan.semanticExecution.residuals[0]);
  const manifestFile = join(root, `artifacts/${slug}/run-manifest.run-${run}.json`);
  writeFileSync(manifestFile, JSON.stringify(manifest));
  const live = applied.map(row => ({ name: row.name, id: row.id, status: residuo === 'protected' && row.name === NAME ? 'published' : 'draft' }));
  const edited = residuo !== 'nessuno';
  const liveSnapshots = Object.fromEntries(applied.map(row => [row.id, { id: row.id, status: 'draft', impronta: row.name === NAME && edited ? 'edited-by-hand' : row.impronta, version: row.name === NAME && edited ? 3 : row.version }]));
  const planned = planRecovery({ spec: specObject, manifest, applied, live, liveSnapshots,
    accessBlocked: residuo === 'access_blocked', riserva,
    ...(ricalcolata ? { semanticExecution: ricalcolata(manifest.phases.plan.semanticExecution) } : {}) });
  const plan = { ...planned, action: azionePiano(planned) };
  const turno = { slug, run, intake: { locationId, markdownSha256: hash(document) } };
  const approval = approvazioneParziale({ root, turno, plan, at: '2026-10-04T10:00:00Z' });
  const args = { root, turno, approval, plan, previousDelivery: '# Historical delivery\n\n## Da fare a mano\n\nFull original checklist: link, recipient, WhatsApp, sender.\n' };
  return { args, approval, plan, manifest, manifestFile, turno };
}

test('37/38 reread workflows become a policy partial report, with the residue named by its ATTESE code', t => {
  const f = fixture(t);
  assert.equal(f.plan.action, 'deliver_partial');
  const { report, checkpoint } = prepareHumanHandoff(f.args);
  assert.match(report, /## Stato: CONSEGNATO PARZIALE, 37\/38 workflow consegnati in draft \(97\.4%\)/);
  assert.match(report, /senza approvazione umana/);
  assert.match(report, /Review campo per campo: not_run\. Nessun PASS completo dichiarato/);
  assert.match(report, /### \[AI1\] In trattativa \(Corsi finanziati\)[\s\S]*Codice: `drift`[\s\S]*modificato sul server dopo la nostra ultima scrittura[\s\S]*impronta edited-by-hand, version 3/);
  assert.match(report, /a1b389c5-58e2-4f74-992f-5dc99489feb0/);
  assert.doesNotMatch(report, /Consegna al revisore autorizzata esplicitamente/);
  assert.ok(report.endsWith(f.args.previousDelivery));
  assert.equal(statoPulito(rigaStato(report), 38), false);
  assert.equal(checkpoint.fullVerification, false);
  assert.equal(checkpoint.saved, 37);
  assert.deepEqual(checkpoint.residui, [{ name: NAME, attesa: 'drift' }]);
  assert.equal(checkpoint.approval.publish, false);
  assert.match(slack(checkpoint), /^Lumen: 37 automazioni su 38 sono scritte nel CRM, ancora spente\.\n\n/);
  assert.deepEqual(voci(slack(checkpoint)), [`${NAME}: ${ATTESE.drift.slack.it}`]);
});

test('38 compilati riletti, una voce Ask AI chiusa e una non chiusa: la consegna la chiude da completare, nessun avviso promesso', t => {
  const f = fixture(t, { residuo: 'nessuno', riserva: [...RISERVA, CHIUSA] });
  assert.equal(f.plan.action, 'deliver_partial');
  const { report, checkpoint } = prepareHumanHandoff(f.args);
  assert.match(report, /## Stato: CONSEGNATO PARZIALE, 39\/40 workflow consegnati in draft \(97\.5%\)/);
  assert.match(report, /## Workflow non consegnati \(1\)/);
  assert.match(report, /\| \[AI1\] R02 Privacy firmata \| creato da Ask AI e riletto alla creazione, review completa non provata \| \[Apri\]\(https:\/\/app\.gohighlevel\.com\/v2\/location\/northwind-location\/automation\/workflow\/askai-closed-id\) \|/);
  assert.match(report, /### \[AI1\] R01 Raccolta recensioni – task ad alta priorità[\s\S]*Codice: `askai_da_completare`[\s\S]*0 step dopo 1 tentativo \(causa: salvataggio-ui-assente\)/);
  assert.match(report, /\| \[AI1\] R01 Raccolta recensioni – task ad alta priorità \| non consegnato: askai_da_completare \| - \|/);
  assert.doesNotMatch(report, /askai_non_chiusa/);
  assert.equal(checkpoint.saved, 39);
  assert.equal(checkpoint.expected, 40);
  assert.deepEqual(checkpoint.residui, [{ name: RISERVA[0].name, attesa: 'askai_da_completare' }]);
  assert.deepEqual(checkpoint.approval.residui, [{ name: RISERVA[0].name, attesa: 'askai_non_chiusa' }]);
  assert.equal(slack(checkpoint), ['Lumen: 39 automazioni su 40 sono scritte nel CRM, ancora spente.', '',
    `Inizia da qui (2 minuti): apri la review e leggi "${RISERVA[0].name}".`, 'L', '',
    'Manca questa:', `1. ${RISERVA[0].name}: ${ATTESE.askai_da_completare.slack.it}`].join('\n'));
  assert.doesNotMatch(slack(checkpoint), /in lavorazione|vi avvisiamo/i);
});

test('il ripiego parziale di un piano che riprendeva la lane chiude da completare anche le voci che la ripresa avrebbe tentato', t => {
  const f = fixture(t, { residuo: 'nessuno', riserva: [...RISERVA, CHIUSA] });
  // Come pianoParziale (src/turno/ripresa-askai.mjs) su un piano resume_askai con ripiego deliver_partial.
  const plan = { ...f.plan, action: 'deliver_partial', ripiego: 'deliver_partial', ripresaAskAi: { riprendi: false, motivo: 'attesa-recovery-scaduta', voci: [{ n: 1 }] } };
  const approval = approvazioneParziale({ root: f.args.root, turno: f.turno, plan, at: '2026-10-04T10:00:00Z' });
  const { checkpoint } = prepareHumanHandoff({ ...f.args, approval, plan });
  assert.deepEqual(checkpoint.residui.map(r => r.attesa), ['askai_da_completare']);
  assert.doesNotMatch(slack(checkpoint), /in lavorazione|vi avvisiamo/i);
});

test('una voce Ask AI col draft sul CRM e una senza: scritte e mancanti tornano col totale', t => {
  const SENZA_DRAFT = { ...RISERVA[0], attesa: 'askai_da_completare' };
  const f = fixture(t, { residuo: 'nessuno', riserva: [DA_COMPLETARE, SENZA_DRAFT] });
  assert.equal(f.plan.action, 'deliver_partial');
  const { checkpoint } = prepareHumanHandoff(f.args);
  assert.deepEqual([checkpoint.saved, checkpoint.scritte, checkpoint.expected], [38, 39, 40]);
  assert.deepEqual(checkpoint.residui, [{ name: DA_COMPLETARE.name, attesa: 'askai_da_completare', draft: true }, { name: SENZA_DRAFT.name, attesa: 'askai_da_completare' }]);
  const testo = slack(checkpoint);
  assert.match(testo, /^Lumen: 39 automazioni su 40 sono scritte nel CRM, ancora spente, e 1 di queste è da completare a mano\.\n/);
  assert.deepEqual(gruppo(testo, 'Da completare a mano, la bozza è già nel CRM:'), [`${DA_COMPLETARE.name}: ${ATTESE.askai_da_completare.slack.it}`]);
  assert.deepEqual(gruppo(testo, 'Manca questa:'), [`${SENZA_DRAFT.name}: ${ATTESE.askai_da_completare.slack.it}`]);
});

test('una voce Ask AI salvata con un requisito unsupported non e in lavorazione: Slack la dice da completare e la conta fra le scritte', t => {
  const f = fixture(t, { residuo: 'nessuno', riserva: [DA_COMPLETARE, CHIUSA] });
  assert.equal(f.plan.action, 'deliver_partial');
  const { report, checkpoint } = prepareHumanHandoff(f.args);
  assert.match(report, /## Stato: CONSEGNATO PARZIALE, 39\/40 workflow consegnati in draft/);
  assert.match(report, /### \[AI1\] R03 Avviso al titolare\n\n\[Apri workflow\]\(https:\/\/app\.gohighlevel\.com\/v2\/location\/northwind-location\/automation\/workflow\/askai-unsupported-id\)[\s\S]*Codice: `askai_da_completare`/);
  assert.match(report, /\| \[AI1\] R03 Avviso al titolare \| non consegnato: askai_da_completare \| \[Apri\]\(https:\/\/app\.gohighlevel\.com\/v2\/location\/northwind-location\/automation\/workflow\/askai-unsupported-id\) \|/);
  assert.deepEqual([checkpoint.saved, checkpoint.scritte, checkpoint.expected], [39, 40, 40]);
  assert.equal(slack(checkpoint), ['Lumen: 40 automazioni su 40 sono scritte nel CRM, ancora spente, e 1 di queste è da completare a mano.', '',
    `Inizia da qui (2 minuti): apri la review e leggi "${DA_COMPLETARE.name}".`, 'L', '',
    'Da completare a mano, la bozza è già nel CRM:', `1. ${DA_COMPLETARE.name}: Ask AI non l'ha finita e non la ritentiamo: va completata a mano, cosa manca è nella review.`].join('\n'));
  assert.doesNotMatch(slack(checkpoint), /in lavorazione/);
});

test('un compilato saltato e una voce Ask AI non chiusa: la nota li dice entrambi, ognuno col suo testo', t => {
  const f = fixture(t, { riserva: RISERVA });
  assert.equal(f.plan.action, 'deliver_partial');
  const { checkpoint } = prepareHumanHandoff(f.args);
  const testo = slack(checkpoint);
  assert.deepEqual(gruppo(testo, 'Mancano queste 2:'), [`${NAME}: ${ATTESE.drift.slack.it}`, `${RISERVA[0].name}: ${ATTESE.askai_da_completare.slack.it}`]);
});

test('un requisito bloccato porta nel checkpoint il nome finale dei suoi workflow, e Slack mette la sua frase su quella voce', t => {
  const f = fixture(t, { residuo: 'nessuno', semantico: 'i corsi finanziati non partirebbero mai.' });
  assert.equal(f.plan.action, 'deliver_partial');
  const { checkpoint } = prepareHumanHandoff(f.args);
  assert.deepEqual(checkpoint.residui.find(r => r.disposition).finalNames, [NAME]);
  assert.equal('finalNames' in f.approval.residui.find(r => r.disposition), false, 'l approvazione resta quella del piano');
  assert.deepEqual(voci(slack(checkpoint)), [`${NAME}: i corsi finanziati non partirebbero mai.`]);
});

test('un handoff accettato prima di finalNames li riprende dal checkpoint preparato, e Slack lega di nuovo la frase', t => {
  const f = fixture(t, { residuo: 'nessuno', semantico: 'i corsi finanziati non partirebbero mai.' });
  const { checkpoint } = prepareHumanHandoff(f.args);
  const salvato = structuredClone(checkpoint);
  for (const r of salvato.residui) delete r.finalNames;
  assert.deepEqual(voci(slack(salvato)), [NAME, 'i corsi finanziati non partirebbero mai.'], 'senza nomi finali la frase resta staccata dal workflow');
  assert.equal(completaNomiFinali(salvato, checkpoint), true);
  assert.deepEqual(salvato, checkpoint);
  assert.equal(completaNomiFinali(salvato, checkpoint), false, 'una seconda volta non cambia niente');
});

const condiviso = r => ({ ...r, cause: 'workflow-condiviso', reason: 'Il workflow serve anche un requisito bloccato' });

test('una recovery che ricalcola i residui in modo diverso dal piano consegna quelli registrati dal piano', t => {
  const f = fixture(t, { residuo: 'nessuno', semantico: 'i corsi finanziati non partirebbero mai.',
    ricalcolata: s => ({ ...s, residuals: [...s.residuals, condiviso(s.residuals[0])] }) });
  assert.equal(f.plan.action, 'deliver_partial');
  const { report } = prepareHumanHandoff(f.args);
  assert.match(report, /Manca il controllo/);
  assert.doesNotMatch(report, /Il workflow serve anche un requisito bloccato/, 'il testo dei residui e quello registrato dal piano');
});

test('una review cambiata dopo il piano ferma ancora la consegna parziale', t => {
  const f = fixture(t, { residuo: 'nessuno', semantico: 'i corsi finanziati non partirebbero mai.',
    ricalcolata: s => ({ ...s, reviewSha256: 'review-nuova', residuals: [...s.residuals, condiviso(s.residuals[0])] }) });
  assert.throws(() => prepareHumanHandoff(f.args), /residui sorgente non legati allo spec corrente/);
});

test('un requisito con due residui conta una volta nel titolo del referto parziale', t => {
  const f = fixture(t, { residuo: 'nessuno', semantico: 'i corsi finanziati non partirebbero mai.', residui: r => [r, condiviso(r)] });
  const { report } = prepareHumanHandoff(f.args);
  assert.match(report, /## Requisiti sorgente non implementati \(1\)/);
  assert.match(report, /Manca il controllo/);
  assert.match(report, /Il workflow serve anche un requisito bloccato/);
});

test('voci Ask AI tutte chiuse non sono un residuo: il piano consegna come oggi', t => {
  const f = fixture(t, { residuo: 'nessuno', riserva: [CHIUSA] });
  assert.equal(f.plan.action, 'deliver');
});

test('una voce Ask AI non chiusa senza nessun compilato riletto uguale non consegna niente', t => {
  const f = fixture(t, { riserva: RISERVA });
  const nessuno = { ...f.plan, action: 'wait', decisions: f.plan.decisions.map(d => ({ ...d, action: 'needs_human', attesa: 'protected' })) };
  assert.equal(azionePiano(nessuno), 'wait');
});

test('an Ask AI residue removed from the plan no longer matches its id', t => {
  const f = fixture(t, { residuo: 'nessuno', riserva: RISERVA });
  const tampered = structuredClone(f.plan); tampered.riserva = [];
  assert.throws(() => prepareHumanHandoff({ ...f.args, plan: tampered }), /piano di recovery non legato/);
});

test('every skippable workflow-level wait yields the same partial delivery', t => {
  for (const residuo of ['protected', 'drift']) {
    const f = fixture(t, { residuo });
    assert.equal(f.plan.action, 'deliver_partial', residuo);
    assert.match(prepareHumanHandoff(f.args).report, new RegExp(`Codice: \`${residuo}\``));
  }
});

test('an access block is not a skippable residue: the plan waits and no partial is accepted', t => {
  const f = fixture(t, { residuo: 'access_blocked' });
  assert.equal(f.plan.action, 'wait');
  assert.throws(() => prepareHumanHandoff(f.args), /non da consegna parziale|non e' saltarlo/);
});

test('a manifest written without the verify phase still produces the partial report', t => {
  const f = fixture(t);
  const { verify: _legacy, ...phases } = f.manifest.phases;
  writeFileSync(f.manifestFile, JSON.stringify({ ...f.manifest, phases }));
  const { report } = prepareHumanHandoff(f.args);
  assert.match(report, /Review campo per campo: not_run\. Nessun PASS completo dichiarato/);
  assert.doesNotMatch(report, /visuale|canvas/i);
});

test('wrong binding, plan, residues or publish flag cannot authorize partial delivery', t => {
  const f = fixture(t);
  assert.throws(() => prepareHumanHandoff({ ...f.args, approval: { ...f.approval, binding: { ...f.approval.binding, client: 'other-client' } } }), /approvazione/);
  assert.throws(() => prepareHumanHandoff({ ...f.args, approval: { ...f.approval, publish: true } }), /approvazione/);
  assert.throws(() => prepareHumanHandoff({ ...f.args, approval: { ...f.approval, residui: [] } }), /residui esatti/);
  assert.throws(() => prepareHumanHandoff({ ...f.args, approval: { ...f.approval, type: 'human-partial-handoff-approval' } }), /approvazione/);
  const tampered = structuredClone(f.plan); tampered.decisions[37].attesa = null;
  assert.throws(() => prepareHumanHandoff({ ...f.args, plan: tampered, approval: { ...f.approval, planId: tampered.planId } }), /piano di recovery non legato/);
  writeFileSync(join(f.args.root, f.manifest.sourceDoc), 'changed document');
  assert.throws(() => prepareHumanHandoff(f.args), /non attuale/);
});

test('an apply receipt written by another plan is refused after a re-run records a new plan', t => {
  const f = fixture(t);
  assert.doesNotThrow(() => prepareHumanHandoff(f.args));
  const rerun = { ...f.manifest, phases: { ...f.manifest.phases, plan: { status: 'passed', evidence: { present: true, sha256: 'plan-b' } } } };
  writeFileSync(f.manifestFile, JSON.stringify(rerun));
  assert.throws(() => prepareHumanHandoff(f.args), /piano diverso da quello registrato/);
  assert.throws(() => approvazioneParziale({ root: f.args.root, turno: f.turno, plan: f.plan, at: '2026-10-04T11:00:00Z' }), /piano diverso/);
});

test('handoff needs prior complete checklist and immutable current apply evidence', t => {
  const f = fixture(t);
  assert.throws(() => prepareHumanHandoff({ ...f.args, previousDelivery: '' }), /checklist completa/);
  writeFileSync(join(f.args.root, `artifacts/${f.turno.slug}/applied.run-AI1.json`), '[]');
  assert.throws(() => prepareHumanHandoff(f.args), /non attuale/);
});

test('terminal partial delivery needs Drive hash and both Slack receipts, and never becomes completed', t => {
  const f = fixture(t);
  const prepared = prepareHumanHandoff(f.args);
  const state = { ...f.turno, humanHandoff: { ...prepared.checkpoint, reportSha256: 'report-hash' }, reviewFileId: 'drive-review', esito: { pulito: false },
    fasi: { consegna: { sha256: 'report-hash' }, slack: { status: 'sent' }, drive03: { kind: 'human_handoff', reviewFileId: 'drive-review', reviewSha256: 'report-hash', sourceSha256: f.turno.intake.markdownSha256 } },
    slackDelivery: { recipient: { id: 'U123' }, messages: { channel: { status: 'sent', ts: '1.234' }, dm: { status: 'uncertain' } } } };
  state.intake.sourceSha256 = 'original-source-hash';
  assert.equal(recoveryAction(state), null);
  assert.equal(completionStatus(state), 'notification_pending');
  state.slackDelivery.messages.dm = { status: 'sent', ts: '1.235' };
  assert.equal(completionStatus(state), 'delivered_partial');
  state.esito.pulito = true;
  assert.equal(completionStatus(state), 'delivered_partial');
  state.fasi.consegna.sha256 = 'other-content';
  assert.equal(completionStatus(state), 'human_handoff');
  assert.equal(recoveryAction(state), null);
});

function supersedable() {
  const delivery = '# Consegna\n\n## Stato: 38/38 conformi al piano e validi per GHL\n';
  const binding = { client: 'northwind-academy', run: 'AI1', locationId: 'northwind-location', sourceSha256: 'markdown-hash' };
  const t = { slug: 'northwind-academy', run: 'AI1', reviewFileId: 'partial-file', intake: { locationId: 'northwind-location', markdownSha256: 'markdown-hash', sourceSha256: 'docx-hash' },
    humanHandoff: { type: 'human-partial-handoff', status: 'accepted', binding, saved: 37, expected: 38, reportSha256: 'partial-report' },
    fasi: { consegna: { sha256: 'partial-report' }, drive03: { kind: 'human_handoff', at: '2026-10-03T07:49:49.850Z' } }, esito: { pulito: false },
    slackDelivery: { messages: { channel: { status: 'sent' }, dm: { status: 'sent' } } } };
  const manifest = { client: t.slug, run: 'AI1', manifestId: 'manifest-lumen', locationId: 'northwind-location', sourceSha256: 'markdown-hash', specSha256: 'spec-hash',
    phases: Object.fromEntries(['identity', 'setup', 'plan', 'apply', 'review', 'delivery'].map(phase => [phase, { status: 'passed', evidence: { sha256: `${phase}-hash` } }])) };
  manifest.phases.delivery.evidence.sha256 = hash(delivery);
  const evidence = { manifest, manifestSha256: 'manifest-file-hash', delivery, expected: 38, completionVerified: true, envLocationId: 'northwind-location', driveSourceSha256: 'markdown-hash', at: '2026-10-04T12:00:00.000Z' };
  return { t, evidence };
}

test('a proven clean full delivery supersedes the handoff and records its history', () => {
  const { t, evidence } = supersedable();
  const partialDrive03 = t.fasi.drive03;
  assert.deepEqual(supersedeHumanHandoff(t, evidence), { superseded: true });
  assert.equal(t.humanHandoff.status, 'superseded');
  assert.equal(t.humanHandoff.reportSha256, 'partial-report');
  assert.deepEqual(t.humanHandoff.supersededBy.previous.drive03, partialDrive03);
  assert.equal(t.humanHandoff.supersededBy.deliverySha256, evidence.manifest.phases.delivery.evidence.sha256);
  assert.equal(t.fasi.drive03, undefined);
  assert.equal(t.fasi.consegna, undefined);
  assert.equal(recoveryAction(t), 'finish');
  assert.notEqual(completionStatus(t), 'completed');
  assert.match(corpoSlack(t, { esito: 'pulita', stato: null, attesi: 38, link: 'L' }), /\nSostituisce la consegna parziale del 03\/10\/2026 \(37 su 38 scritte nel CRM\)\./);
  assert.deepEqual(supersedeHumanHandoff(t, evidence), { superseded: false, reason: 'nessun handoff accettato' });
});

test('supersession refuses every unproven condition and leaves the handoff untouched', () => {
  const cases = [
    ['location cambiata', ({ evidence }) => { evidence.envLocationId = 'other-location'; }],
    ['location cambiata', ({ evidence }) => { evidence.manifest.locationId = 'other-location'; }],
    ['fonte cambiata', ({ evidence }) => { evidence.manifest.sourceSha256 = 'other-markdown'; }],
    ['fonte cambiata', ({ t }) => { t.intake.markdownSha256 = 'other-markdown'; }],
    ['originale Drive cambiato', ({ evidence }) => { evidence.driveSourceSha256 = 'other-docx'; }],
    ['originale Drive cambiato', ({ evidence }) => { evidence.driveSourceSha256 = null; }],
    ['delivery non pulita', ({ evidence }) => { evidence.expected = 39; }],
    ['delivery diversa', ({ evidence }) => { evidence.delivery += '\nedited after proof\n'; }],
    ['fasi non tutte passed', ({ evidence }) => { evidence.manifest.phases.review.status = 'failed'; }],
    ['prove del manifest', ({ evidence }) => { evidence.completionVerified = false; }],
    ['altro cliente o run', ({ evidence }) => { evidence.manifest.run = 'AI2'; }],
    ['notifica parziale incerta', ({ t }) => { t.slackDelivery.messages.dm.status = 'uncertain'; }],
  ];
  for (const [reason, change] of cases) {
    const f = supersedable();
    change(f);
    const before = structuredClone(f.t);
    const result = supersedeHumanHandoff(f.t, f.evidence);
    assert.equal(result.superseded, false, reason);
    assert.match(result.reason, new RegExp(reason));
    assert.deepEqual(f.t, before, reason);
    assert.equal(recoveryAction(f.t), null, reason);
  }
});
