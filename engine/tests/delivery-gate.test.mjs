import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  initializeManifest,
  loadManifest,
  recordPhase,
  writeArtifactJson,
} from '../src/run/manifest.mjs';

process.env.GHL_CLIENT = 'manifest-fixture';
process.env.GHL_LOCATION_ID = 'TESTLOC0000000000001';
process.env.GHL_COMPANY_ID = 'LOC00000000000000004';
process.env.GHL_USER_ID = 'LOC00000000000000003';
process.env.GHL_EXPECTED_USER_EMAIL = 'agent@example.com';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const ARTIFACTS = join(ROOT, 'artifacts', 'manifest-fixture');
const { deliver, esitoRiga } = await import('../src/run/deliver.mjs');

function fixture(run, { reserveCount = 0 } = {}) {
  rmSync(ARTIFACTS, { recursive: true, force: true });
  mkdirSync(ARTIFACTS, { recursive: true });
  const specPath = join(ARTIFACTS, `spec-${run}.json`);
  const spec = {
    client: 'Fixture Client',
    source_doc: 'fixture-source.md',
    run,
    workflows: [{ name: 'W', steps: [{ type: 'add_notes', body: 'nota' }] }],
  };
  if (reserveCount) spec.askai_reserve = Array.from({ length: reserveCount }, (_,i) => ({name:`Riserva ${i+1}`,source_section:`riga ${i+1}`,reason:'capability non governata',prompt:'Costruisci il workflow richiesto dalla fonte.'}));
  writeFileSync(specPath, JSON.stringify(spec));
  const manifest = initializeManifest({
    root: ROOT,
    artifactsDir: ARTIFACTS,
    client: 'manifest-fixture',
    location: process.env.GHL_LOCATION_ID,
    run,
    specPath,
    spec,
    workflowNames: [`[${run}] W`],
  });
  const identityFile = join(ARTIFACTS, `identity.run-${run}.json`);
  writeArtifactJson(identityFile, {
    status: 'PASS', client: 'manifest-fixture', manifestId: manifest.manifest.manifestId, locationId: process.env.GHL_LOCATION_ID,
    companyId: process.env.GHL_COMPANY_ID, actorId: process.env.GHL_USER_ID,
  });
  recordPhase({ root: ROOT, manifestFilePath: manifest.file, phase: 'identity', artifactFile: identityFile, status: 'passed', extra: { manifestId: manifest.manifest.manifestId, locationId: process.env.GHL_LOCATION_ID, companyId: process.env.GHL_COMPANY_ID, actorId: process.env.GHL_USER_ID } });
  return { specPath, spec, manifest };
}

function plan(f, extra = {}) {
  const file = join(ARTIFACTS, `plan.run-${f.spec.run}.json`);
  writeArtifactJson(file, {
    client: 'manifest-fixture',
    run: f.spec.run,
    locationId: process.env.GHL_LOCATION_ID,
    manifestId: f.manifest.manifest.manifestId,
    specSha256: f.manifest.manifest.specSha256,
    plan: [{ name: `[${f.spec.run}] W`, steps: [{ type: 'add_notes' }], triggers: [] }],
    errors: [], warnings: [], unverified: [], manual: [], openQuestions: [],
  });
  recordPhase({ root: ROOT, manifestFilePath: f.manifest.file, phase: 'plan', artifactFile: file, status: 'passed', extra });
  return file;
}

function applied(f, readback = {}) {
  const file = join(ARTIFACTS, `applied.run-${f.spec.run}.json`);
  writeArtifactJson(file, [{
    name: `[${f.spec.run}] W`,
    id: 'workflow-fixture',
    ok: true,
    status: null,
    save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } },
    ...readback,
  }]);
  recordPhase({ root: ROOT, manifestFilePath: f.manifest.file, phase: 'apply', artifactFile: file, status: 'passed' });
  return file;
}

function review(f) {
  const m = loadManifest(f.manifest.file);
  const file = join(ARTIFACTS, `review.run-${f.spec.run}.json`);
  writeArtifactJson(file, {
    client: 'manifest-fixture', run: f.spec.run, location: process.env.GHL_LOCATION_ID,
    manifestId: m.manifestId, specSha256: m.specSha256,
    planSha256: m.phases.plan.evidence.sha256,
    appliedSha256: m.phases.apply.evidence.sha256,
    totale: 1, conformi: 1,
    esiti: [{ name: `[${f.spec.run}] W`, id: 'workflow-fixture', ok: true, validate: { ok: true } }],
  });
  recordPhase({ root: ROOT, manifestFilePath: f.manifest.file, phase: 'review', artifactFile: file, status: 'passed' });
  return file;
}

after(() => rmSync(ARTIFACTS, { recursive: true, force: true }));

test('identity, plan, apply e review conformi bastano: consegna verde che non dice nulla del canvas', () => {
  process.exitCode = 0;
  const f = fixture('API');
  plan(f); applied(f); review(f);
  mkdirSync(join(ARTIFACTS, 'screenshots'), { recursive: true });
  writeFileSync(join(ARTIFACTS, 'screenshots', 'vecchio.png'), 'png');
  writeArtifactJson(join(ARTIFACTS, 'verify.run-API.json'), { esito: 'failed', iniziato: '2026-10-01T00:00:00Z', finito: '2026-10-01T00:01:00Z',
    totali: { workflow: 1, passati: 0 }, esiti: [{ name: '[API] W', ok: false, motivo: 'referto di una run precedente' }] });
  const output = deliver({ specPath: f.specPath });
  assert.equal(output, join(ARTIFACTS, 'delivery.run-API.md'));
  assert.equal(process.exitCode, 0);
  const text = readFileSync(output, 'utf8');
  assert.match(text, /^## Stato: 1\/1 conformi al piano e validi per GHL$/m);
  assert.doesNotMatch(text, /canvas|visuale|screenshot/i);
  assert.equal(loadManifest(f.manifest.file).phases.delivery.status, 'passed');
});

test('un requisito con due residui conta una volta nel titolo della consegna parziale', () => {
  process.exitCode = 0;
  const f = fixture('DUE');
  const residuo = { id: 'trattativa', text: 'Segui le trattative', reason: 'Manca il controllo', source_lines: [1, 1], disposition: 'semantic-blocked',
    cause: 'chiama-bloccato', workflows: ['W'], sourceDoc: 'fixture-source.md', sourceSha256: null };
  plan(f, { semanticExecution: { residuals: [residuo, { ...residuo, cause: 'workflow-condiviso' }] } }); applied(f); review(f);
  const text = readFileSync(deliver({ specPath: f.specPath }), 'utf8');
  assert.match(text, /^## Stato: consegna parziale · 1 requisiti sorgente non implementati$/m);
});

test('la colonna Step mostra i template riletti dal server, non i passi di primo livello del piano', () => {
  process.exitCode = 0;
  const f = fixture('STP');
  plan(f); applied(f, { steps: 18, expectedSteps: 18 }); review(f);
  const text = readFileSync(deliver({ specPath: f.specPath }), 'utf8');
  const riga = text.split('\n').find((l) => l.includes('[\\[STP\\] W]('));
  assert.ok(riga, 'riga del workflow nella tabella');
  assert.equal(riga.split(' | ')[2], '18', riga);
});

test('delivery KPI di vendita: ricevuta assente o altrui dichiarata, workflow pubblicati non detti in draft', () => {
  process.exitCode = 0;
  const f = fixture('KP');
  plan(f); applied(f); review(f);
  const consegna = () => readFileSync(deliver({ specPath: f.specPath }), 'utf8');
  assert.match(consegna(), /KPI e Dashboard: nessuna ricevuta di questa implementazione/);
  const ricevuta = { location: process.env.GHL_LOCATION_ID, manifestId: f.manifest.manifest.manifestId, specSha256: f.manifest.manifest.specSha256,
    pipeline: 'Vendita', fasiMute: ['No risposta 1'], esito: 'pronti', note: [],
    workflow: [{ name: '[KPI] Vinta', id: 'wf-kpi', stato: 'published', esito: 'esistente' }, { name: '[KPI] Opportunità creata', id: 'wf-kpi2', stato: 'draft', esito: 'creato' }] };
  const scrivi = (dati) => writeArtifactJson(join(ARTIFACTS, 'kpi.run-KP.json'), dati);
  scrivi({ ...ricevuta, manifestId: 'altro' });
  assert.match(consegna(), /KPI e Dashboard: nessuna ricevuta/);
  scrivi(ricevuta);
  const testo = consegna();
  assert.match(testo, /⚠ Dashboard: nessuna ricevuta/);
  assert.match(testo, /KPI sulla pipeline «Vendita», pronti/);
  assert.match(testo, /non risposto le fasi: No risposta 1/);
  assert.match(testo, /pubblicare i workflow dei KPI \(\[KPI\] Opportunità creata\)/);
  assert.match(testo, /1 workflow risultano pubblicati/);
  assert.doesNotMatch(testo, /Tutto in draft/);
});

test('delivery integra la riserva Ask AI: successi con link, tentati falliti a mano e non tentati parziali', () => {
  process.exitCode = 0;
  const f = fixture('RS');
  plan(f); applied(f); review(f);
  writeArtifactJson(join(ARTIFACTS, 'askai-reserve.run-RS.json'), {
    schemaVersion: 1,
    client: 'manifest-fixture',
    locationId: process.env.GHL_LOCATION_ID,
    run: 'RS',
    reserveRun: 'RSR',
    specSha256: f.manifest.manifest.specSha256,
    status: 'partial',
    items: [
      { name: '[RS] R01 Checkbox', source_section: 'riga 1', reason: 'trigger non governato' },
      { name: '[RS] R02 Validation', source_section: 'riga 2', reason: 'trigger non governato' },
      { name: '[RS] R03 Rate limit', source_section: 'riga 3', reason: 'trigger non governato' },
    ],
  });
  writeArtifactJson(join(ARTIFACTS, 'applied.run-RSR.json'), {
    client: 'manifest-fixture', locationId: process.env.GHL_LOCATION_ID, run: 'RSR', generatore: 'ask-ai',
    promptTotali: 2, workflows: [
      {
        n: 1, nomeRichiesto: '[RS] R01 Checkbox', attempted: true, id: 'ask-ai-workflow-1',
        ok: true, steps: 2, status: 'draft', triggers: [{ type: 'opportunity_checkbox' }],
      },
      {
        n: 2, nomeRichiesto: '[RS] R02 Validation', attempted: true, id: 'ask-ai-workflow-2',
        ok: false, steps: 0, status: 'draft', causa: 'auto-save-fallito', errore: 'costruzione arrivata, ma il salvataggio della UI è stato rifiutato',
      },
      {
        n: 3, nomeRichiesto: '[RS] R03 Rate limit', attempted: false, ok: false,
        causa: 'rate-limit-non-tentato', errore: 'non tentato: rate limit di build-workflow; riprendere dopo 24h',
      },
    ],
  });

  const output = deliver({ specPath: f.specPath });
  const text = readFileSync(output, 'utf8');
  assert.match(text, /^## Stato: consegna parziale · 1 voci Ask AI non tentate$/m);
  assert.match(text, /\[\\\[RS\\\] R01 Checkbox\]\(https:\/\/app\.gohighlevel\.com\/v2\/location\/TESTLOC0000000000001\/automation\/workflow\/ask-ai-workflow-1\)/);
  assert.match(text, /R03 Rate limit: non tentato: rate limit di build-workflow/);
  assert.match(text, /## Da fare a mano \(1\)/);
  assert.match(text, /R02 Validation: costruzione arrivata, ma il salvataggio della UI è stato rifiutato/);
  assert.doesNotMatch(text, /R01 Checkbox.*Da fare a mano/);
  assert.equal(loadManifest(f.manifest.file).phases.delivery.status, 'failed');
  process.exitCode = 0;
});

test('una review rossa resta bloccante: consegna failed, exit 1, nessuna riga Stato pulita', () => {
  process.exitCode = 0;
  const f = fixture('RED');
  plan(f); applied(f);
  const file = review(f);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.conformi = 0;
  data.esiti[0] = { ...data.esiti[0], ok: false, differenze: [{ campo: 'body', perche: 'valore diverso' }] };
  writeArtifactJson(file, data);
  recordPhase({ root: ROOT, manifestFilePath: f.manifest.file, phase: 'review', artifactFile: file, status: 'passed' });
  const output = deliver({ specPath: f.specPath });
  assert.match(readFileSync(output, 'utf8'), /^## Stato: 0\/1 conformi, 1 da sistemare$/m);
  assert.equal(loadManifest(f.manifest.file).phases.delivery.status, 'failed');
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
});

test('delivery con applied senza review è bloccata', () => {
  process.exitCode = 0;
  const f = fixture('B');
  plan(f); applied(f);
  const output = deliver({ specPath: f.specPath });
  assert.equal(output, null);
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
});

test('delivery con applied alterato dopo il manifest è bloccata', () => {
  process.exitCode = 0;
  const f = fixture('C');
  plan(f);
  const appliedFile = applied(f);
  review(f);
  writeFileSync(appliedFile, JSON.stringify([{ name: '[C] W', id: 'tampered', ok: true }]));
  const output = deliver({ specPath: f.specPath });
  assert.equal(output, null);
  assert.equal(process.exitCode, 1);
  process.exitCode = 0;
});

test('un workflow non validato (validate.ok null) non e conforme ne valido per GHL: la consegna dice il motivo', () => {
  process.exitCode = 0;
  const f = fixture('NUL');
  plan(f); applied(f);
  const file = review(f);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.conformi = 0;
  data.nonValidati = 1;
  data.esiti[0] = { ...data.esiti[0], ok: null, validate: { ok: null, motivo: 'workflow lasciato intatto da questa run: non si valida' } };
  writeArtifactJson(file, data);
  recordPhase({ root: ROOT, manifestFilePath: f.manifest.file, phase: 'review', artifactFile: file, status: 'partial' });
  const text = readFileSync(deliver({ specPath: f.specPath }), 'utf8');
  assert.doesNotMatch(text, /validi per GHL/);
  assert.match(text, /^## Stato: 0 conformi al piano, 1 non validati: workflow lasciato intatto da questa run: non si valida$/m);
  assert.doesNotMatch(text, /non riscritt/, 'un non validato non e un saltato');
  assert.match(text, /^\| ○ \|.*conforme al piano, non validato/m);
  assert.equal(process.exitCode, 1, 'una consegna con un non validato non e verde');
  process.exitCode = 0;
});

test('un errore di sistema della review sta in testa alla consegna, una volta', () => {
  process.exitCode = 0;
  const f = fixture('SIS');
  plan(f); applied(f);
  const file = review(f);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.erroreDiSistema = { messaggio: 'membership non confermata per la location', dalWorkflow: '[SIS] W' };
  data.conformi = 0;
  data.nonValidati = 1;
  data.esiti[0] = { ...data.esiti[0], ok: null, validate: { ok: null, motivo: 'errore di sistema in testa al referto, dal workflow [SIS] W: non si valida' } };
  writeArtifactJson(file, data);
  recordPhase({ root: ROOT, manifestFilePath: f.manifest.file, phase: 'review', artifactFile: file, status: 'partial' });
  const text = readFileSync(deliver({ specPath: f.specPath }), 'utf8');
  const righe = text.split('\n');
  const errore = righe.findIndex((l) => l.includes('membership non confermata per la location'));
  assert.ok(errore >= 0 && errore < righe.findIndex((l) => l.startsWith('## Stato')), 'errore di sistema prima dello stato');
  assert.equal(righe.filter((l) => l.includes('membership non confermata per la location')).length, 1);
  assert.match(righe[errore], /dal workflow "\[SIS\] W" in poi il validate e' saltato/);
  assert.doesNotMatch(text, /vale per ogni workflow/);
  process.exitCode = 0;
});

test('un review.run scritto prima della fusione, con erroreDiSistema stringa, si consegna col testo di allora', () => {
  process.exitCode = 0;
  const f = fixture('VEC');
  plan(f); applied(f);
  const file = review(f);
  const data = JSON.parse(readFileSync(file, 'utf8'));
  data.erroreDiSistema = 'membership non confermata per la location';
  writeArtifactJson(file, data);
  recordPhase({ root: ROOT, manifestFilePath: f.manifest.file, phase: 'review', artifactFile: file, status: 'partial' });
  const text = readFileSync(deliver({ specPath: f.specPath }), 'utf8');
  assert.match(text, /^\*\*Errore di sistema nella review\*\*, vale per ogni workflow: membership non confermata per la location$/m);
  assert.doesNotMatch(text, /undefined/);
  process.exitCode = 0;
});

test('una review non completata si consegna come tale, non come 0 differenze dal piano', () => {
  const riga = esitoRiga({ name: '[INC] W', id: 'wf1', ok: true },
    { name: '[INC] W', id: 'wf1', ok: false, differenze: [], catena: [], validate: null, note: ['review non completata: lettura trigger fallita per wf1: 503'] });
  assert.deepEqual(riga, { simbolo: '✗', testo: 'review non completata: lettura trigger fallita per wf1: 503' });
});

test('apply e review verdi con riserva mai preparata: delivery conserva venti pendenti e manifest non verde', () => {
  process.exitCode=0;
  const f=fixture('UIP',{reserveCount:20}); plan(f); applied(f); review(f);
  const output=deliver({specPath:f.specPath});
  assert.ok(output);
  const text=readFileSync(output,'utf8');
  assert.match(text,/^## Stato: consegna parziale · 20 voci Ask AI non tentate$/m);
  assert.match(text,/Riserva 20/);
  const manifest=loadManifest(f.manifest.file);
  assert.equal(manifest.phases.apply.status,'passed');
  assert.equal(manifest.phases.review.status,'passed');
  assert.equal(manifest.phases.delivery.status,'failed');
  assert.equal(manifest.phases.delivery.riservaNonTentata,20);
  assert.notEqual(process.exitCode,0);
  process.exitCode=0;
});

test("la consegna dice \"tutto in draft\" solo se la lista non ha letto workflow pubblicati", () => {
  for (const [run, status, tuttoDraft] of [["DRF", "draft", true], ["PUB", "published", false]]) {
    process.exitCode = 0;
    const f = fixture(run);
    plan(f); applied(f, { status, statoDaLista: true }); review(f);
    const text = readFileSync(deliver({ specPath: f.specPath }), "utf8");
    if (tuttoDraft) assert.match(text, /Tutto in draft\.\*\* Nessun workflow e. pubblicato/);
    else {
      assert.doesNotMatch(text, /Nessun workflow e. pubblicato/);
      assert.match(text, /1 workflow risultano PUBBLICATI/);
      assert.match(text, /Non tutto in draft\.\*\* 1 workflow risultano pubblicati/);
    }
  }
  process.exitCode = 0;
});

test('una ricevuta storica senza prova della lista non dichiara tutto in draft', () => {
  const f = fixture('LEG');
  plan(f); applied(f, { status: 'draft', statusOk: true }); review(f);
  const text = readFileSync(deliver({ specPath: f.specPath }), 'utf8');
  assert.doesNotMatch(text, /Tutto in draft/);
  assert.match(text, /Stato di pubblicazione incompleto/);
  process.exitCode = 0;
});
