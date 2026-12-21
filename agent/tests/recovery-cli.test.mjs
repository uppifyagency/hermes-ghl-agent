import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runTurnoWorker } from '../scripts/turno-worker.mjs';
import { recoveryFingerprint } from '../src/turno/lifecycle.mjs';
import { loadConfig } from '../src/config.mjs';
import { recoveryDesiredHash } from '../../engine/src/run/recovery.mjs';
import { dopoRecovery, pianoParziale } from '../src/turno/ripresa-askai.mjs';
import { lockCliente, lockPresenti } from '../src/turno/locks.mjs';
import { liberaLock, tieniLock } from './fixtures/turno-cli/locks.mjs';
import { AGENT, ENGINE, fixtureConfig, stageAgent, stageEngine, workspace } from './helpers/workspace.mjs';
const TURNO_SCRIPT = join(AGENT, 'scripts', 'turno.mjs');
const WORKER_SCRIPT = join(AGENT, 'scripts', 'turno-worker.mjs');

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';

const PROJECT = resolve(import.meta.dirname, '..');
const digest = value => createHash('sha256').update(value).digest('hex');
const read = file => JSON.parse(readFileSync(file, 'utf8'));
function fixture(t, { mode = 'reuse', compilerExcludesLead = false, missingInternalTarget = false, riserva = null, riservaItems = null, laneExecuting = false, clientLockAlive = false, review = 'passed', exits = {}, protectedRefresh = false, rebindRefused = false, lockRefused = false, applyCorrente = false, location = { id: 'location-fixture', activeStatusDetails: { isActive: true } }, inventoryError = null, sourceReserve = 0, laneTempo = null, turno = {}, statoAskai = 'draft' } = {}) {
  if (laneTempo) riservaItems ??= ['chiusa', 'non_chiusa', 'non_tentata'];
  mkdirSync(join(PROJECT, 'artifacts'), { recursive: true });
  const root = mkdtempSync(join(PROJECT, 'artifacts', '_recovery-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file, content) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), content); };
  const slug = 'recovery-fixture', run = 'R1', name = '[R1] Lead', id = 'workflow-fixture';
  const artifact = file => join(root, 'artifacts', slug, file);
  // Only these engine files are real; the fixture stubs the rest of the engine below.
  for (const file of ['src/run/setup-preview.mjs', 'src/setup/utm.mjs', 'bin/ghl.mjs', 'scripts/recover-client.mjs', 'src/paths.mjs', 'src/run/recovery.mjs', 'src/run/recovery-action.mjs', 'src/run/source-residuals.mjs', 'src/run/semantic-scope.mjs', 'src/run/workflow-layout.mjs', 'src/run/riserva-askai.mjs', 'src/run/askai-fermo.mjs', 'src/run/askai-cause.mjs', 'src/run/ripresa-askai.mjs', 'src/askai/budget.mjs', 'src/run/access-block.mjs', 'src/run/rirun.mjs', 'src/run/spec-revision.mjs', 'src/compile/workflow-dependencies.mjs']) {
    mkdirSync(dirname(join(root, file)), { recursive: true }); cpSync(join(ENGINE, file), join(root, file));
  }
  put('clients/recovery-fixture.env', 'GHL_LOCATION_ID=location-fixture\nGHL_COMPANY_ID=company-fixture\nGHL_FROM_NAME=Fixture\nGHL_FROM_EMAIL=fixture@example.test\n');
  put('identity.env', 'GHL_EMAIL=service@example.test\nGHL_PASSWORD=fixture-placeholder\n');
  put('src/ghl/client.mjs', `import { resolve } from 'node:path'; import { fileURLToPath } from 'node:url';
export const ROOT=resolve(fileURLToPath(new URL('../../',import.meta.url))), CLIENT=process.env.GHL_CLIENT,
ARTIFACTS=ROOT+'/artifacts/'+CLIENT, LOCATION=process.env.GHL_LOCATION_ID, COMPANY=process.env.GHL_COMPANY_ID;
export const isMain=url=>resolve(fileURLToPath(url))===resolve(process.argv[1]);`);
  put('src/ghl/guard.mjs', `export const assertSpecMatchesLocation=()=>{}; export const loadAllowlist=()=>({});
export { assertUiReadTarget, assertProbeAllowed } from ${JSON.stringify(pathToFileURL(join(ENGINE, 'src/ghl/guard.mjs')).href)};`);
  put('src/ghl/discover.mjs', inventoryError
    ? `export const inventory=async()=>{throw new Error(${JSON.stringify(inventoryError)})};`
    : `import { readFileSync } from 'node:fs'; export const inventory=async()=>JSON.parse(readFileSync('inventory.json','utf8'));`);
  put('src/ghl/wf.mjs', `import { writeFileSync } from 'node:fs'; export const osserva=async()=>({wf:{},triggers:[]}); export const fotoDa=()=>({impronta:'fingerprint',version:2});
export const readBack=async id=>({id,steps:String(id).startsWith('askai-')?4:0,triggers:[{type:'manual'}]});
export const workflowCancellato=async id=>{ writeFileSync('child-result-workflowCancellato-'+id,'letto'); return ${JSON.stringify(laneTempo?.cancellati ?? [])}.includes(id); };`);
  put('src/compile/registro.mjs', `export {voceAzione} from ${JSON.stringify(pathToFileURL(join(ENGINE, 'src/compile/registro.mjs')).href)};`);
  put('src/compile/compile.mjs', compilerExcludesLead
    ? 'export const compile=()=>({plan:[]});'
    : missingInternalTarget
      ? 'export const compile=(spec, inv)=>({plan:spec.workflows.filter(w=>w.name!=="Lead"||inv.workflowsPublic.some(r=>r.name==="[R1] Target"))});'
    : 'export const compile=spec=>({plan:spec.workflows});');
  put('src/run/recipient-preflight.mjs', 'export const buildRecipientPolicy=()=>({});');
  put('src/run/recovery-prerequisites.mjs', protectedRefresh
    ? `export const rebindPartialRecoveryApply=()=>{}; export const refreshRecoveryPrerequisites=()=>{throw new Error('recovery prerequisites protected: resolved recipient changed')};`
    : `import {writeFileSync} from 'node:fs'; export const rebindPartialRecoveryApply=({desiredHashes})=>{writeFileSync('partial-receipt-checked',JSON.stringify(desiredHashes));
${rebindRefused ? "throw new Error('recovery prerequisites protected: partial recovery live readback not proved');" : ''}};
export const refreshRecoveryPrerequisites=()=>writeFileSync('prerequisites-refreshed','read-only');`);
  put('src/run/workflow-ledger.mjs', 'export const trustedReservedWorkflow=()=>false; export const workflowWriteReceipt=()=>false;');
  put('src/run/manifest.mjs', `import {readFileSync,writeFileSync} from 'node:fs'; import {createHash} from 'node:crypto';
export const loadManifest=p=>JSON.parse(readFileSync(p,'utf8')); export const validateManifest=()=>[]; export const initializeManifest=()=>({}); export const manifestFile=(dir,run)=>dir+'/run-manifest.run-'+run+'.json';
export const sha256File=p=>createHash('sha256').update(readFileSync(p)).digest('hex');
export const writeArtifactJson=(p,v)=>writeFileSync(p,JSON.stringify(v));
export { applyCurrent } from ${JSON.stringify(pathToFileURL(join(ENGINE, 'src/run/manifest.mjs')).href)};`);
  put('src/run/run-lock.mjs', `import {existsSync,readFileSync,writeFileSync} from 'node:fs'; import {join} from 'node:path';
export const acquireRunLock=()=>{${lockRefused ? "throw new Error('run lock occupato o non acquisibile: fixture');" : ''}writeFileSync('run-lock-state','held');return()=>writeFileSync('run-lock-state','released')};
export const leggiRunLock=({root,client})=>{const file=join(root,'.locks','clienti',client+'.d','implement.pid');if(!existsSync(file))return null;const [pidText,boundClient,phase,start,identity]=readFileSync(file,'utf8').split('\\n');const pid=/^[1-9][0-9]*$/.test(pidText??'')?Number(pidText):null;return {file,pid,client:boundClient||null,phase:phase||null,start:start||null,identity:identity||null,leggibile:Boolean(pid&&boundClient===client&&phase&&start)};};
export const runLockVivo=(lock,{ignorePid=null}={})=>{if(!lock)return false;if(!lock.leggibile)return null;if(ignorePid!==null&&lock.pid===Number(ignorePid))return false;try{process.kill(lock.pid,0);const stat=readFileSync('/proc/'+lock.pid+'/stat','utf8');return stat.slice(stat.lastIndexOf(')')+2).split(' ')[19]===lock.start;}catch{return false;}};`);
  put('src/run/recovery-revision.mjs', `import {writeFileSync} from 'node:fs'; export const archiveRecoveryEvidence=()=>writeFileSync('evidence-archived','yes');`);
  put('src/run/semantic-review.mjs', `export * from ${JSON.stringify(pathToFileURL(join(ENGINE, 'src/run/semantic-review.mjs')).href)};
export const validateSemanticReview=review=>{if(review.approved===false)throw new Error('review semantica bloccante o malformata')};`);
  const child = `import {appendFileSync,readFileSync,writeFileSync} from 'node:fs'; import {basename} from 'node:path';
const action=basename(process.argv[1],'.mjs');
appendFileSync('commands.jsonl',JSON.stringify({action,args:process.argv.slice(2),client:process.env.GHL_CLIENT,run:process.env.RUN,identityLoaded:process.env.GHL_EMAIL==='service@example.test'})+'\\n');
writeFileSync('child-result-'+action,'observed'); process.exitCode=JSON.parse(readFileSync('exits.json','utf8'))[action]??0;`;
  for (const file of ['src/run/implement.mjs', 'src/run/review.mjs', 'src/run/deliver.mjs']) put(file, child);
  put('exits.json', JSON.stringify(exits));
  const spec = { client: 'Fixture', run, workflows: [{ name: 'Lead', steps: [{ type: 'wait', value: 1, unit: 'days' }] }] };
  if (missingInternalTarget) {
    spec.workflows[0].steps.push({ type: 'add_to_workflow', workflow: 'Target' });
    spec.workflows.push({ name: 'Target', steps: [{ type: 'wait', value: 2, unit: 'days' }] });
  }
  if (sourceReserve) spec.askai_reserve=Array.from({length:sourceReserve},(_,i)=>({name:`Riserva ${i+1}`,source_section:`riga ${i+1}`,reason:'capability non governata',prompt:'Costruisci il workflow richiesto dalla fonte.'}));
  put('specs/recovery-fixture.run-R1.json', JSON.stringify(spec));
  const applied = mode === 'apply' ? [{ name, ok: false, error: 'missing.internal.workflow' }]
    : [{ name, id, ok: true, nostro: true, impronta: 'fingerprint', version: 2 }];
  put('artifacts/recovery-fixture/applied.run-R1.json', JSON.stringify(applied));
  put('inventory.json', JSON.stringify({ location, workflowsPublic: [...(mode === 'apply' ? [] : [{ name, id, status: 'draft' }]), ...(laneTempo?.live ?? [])] }));
  const manifest = { manifestId: 'manifest-fixture', client: slug, run, locationId: 'location-fixture', companyId: 'company-fixture', specSha256: digest(JSON.stringify(spec)), expectedWorkflowNames: [name], phases: {
    plan: { status: 'passed', evidence: { present: true, sha256: digest('piano corrente') } },
    // applyCurrent e' quello vero: la ricevuta vale se porta lo sha del piano registrato.
    apply: { status: mode === 'apply' ? 'partial' : 'passed', evidence: { present: true, sha256: digest(readFileSync(artifact('applied.run-R1.json'))) },
      planSha256: digest(applyCorrente ? 'piano corrente' : 'piano di prima') } } };
  if (missingInternalTarget) manifest.expectedWorkflowNames.push('[R1] Target');
  if (riserva || riservaItems) {
    put('artifacts/recovery-fixture/review.run-R1.json', JSON.stringify({ appliedSha256: digest(readFileSync(artifact('applied.run-R1.json'))), esiti: [{ name, ok: review === 'passed' ? true : review === 'partial' ? null : false }] }));
    manifest.phases.review = { status: review, evidence: { present: true, sha256: digest(readFileSync(artifact('review.run-R1.json'))) } };
  }
  put('artifacts/recovery-fixture/run-manifest.run-R1.json', JSON.stringify(manifest));
  if (riserva || riservaItems) {
    const stati = riservaItems ?? [riserva];
    const items = stati.map((stato, index) => ({ name: !riservaItems && index === 0 ? '[R1] R01 Recensioni alta priorita' : `[R1] R0${index + 1} ${stato === 'non_tentata' ? 'Mai tentata' : stato === 'chiusa' ? 'Chiusa' : 'Fallita'}`,
      source_section: `Righe ${index + 1}-${index + 2}`, reason: 'priorita alta non governata' }));
    const workflows = stati.flatMap((stato, index) => stato === 'non_tentata' ? [] : [stato === 'chiusa' || stato === 'chiusa_unsupported'
      ? { nomeRichiesto: items[index].name, esito: 'ok', ok: true, id: `askai-workflow-${index + 1}`, steps: 4, tentativi: 1, status: 'draft',
        ...(stato === 'chiusa_unsupported' ? { pendenze: [{ id: 'req_1', testo: 'Avviso al titolare', disposizione: 'unsupported', motivo: 'Ask AI non scrive questa azione' }] } : {}) }
      : stato === 'guscio_cancellato'
      ? { nomeRichiesto: items[index].name, esito: 'vuoto', ok: false, causa: 'senza-trigger', id: `askai-workflow-${index + 1}`, steps: 3, tentativi: 2, guscioCancellato: true,
        errore: '3 passi ma 0 trigger dopo 2 tentativi: il prompt chiede un trigger, il workflow non scatterebbe mai' }
      : { nomeRichiesto: items[index].name, esito: 'vuoto', causa: 'salvataggio-ui-assente', tentativi: 1, steps: 0, errore: '0 step dopo 1 tentativo (causa: salvataggio-ui-assente)' }]);
    // I draft che la lane ha salvato sono sul CRM: la lista live li porta, come in produzione.
    // statoAskai: come la lista live porta i draft salvati dopo la lane (una persona puo' pubblicarli o cancellarli).
    const salvati = statoAskai === 'assente' ? [] : workflows.filter(w => w.ok && w.id).map(w => ({ id: w.id, name: w.nomeRichiesto, status: statoAskai }));
    const inv = JSON.parse(readFileSync(join(root, 'inventory.json'), 'utf8'));
    put('inventory.json', JSON.stringify({ ...inv, workflowsPublic: [...inv.workflowsPublic, ...salvati] }));
    put('artifacts/recovery-fixture/askai-reserve.run-R1.json', JSON.stringify({ schemaVersion: 1, client: slug, locationId: 'location-fixture', run, reserveRun: 'R1R',
      specSha256: digest(JSON.stringify(spec)), status: laneExecuting || clientLockAlive ? 'executing' : 'partial', items }));
    put('artifacts/recovery-fixture/applied.run-R1R.json', JSON.stringify({ client: slug, run: 'R1R', generatore: 'ask-ai', workflows }));
    if (laneExecuting || clientLockAlive) {
      const stat = readFileSync(`/proc/${process.pid}/stat`, 'utf8');
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      put(`.locks/clienti/${slug}.d/state`, ['fixture-lane', new Date().toISOString(), slug, 'askai', String(process.pid), start].join('\n') + '\n');
      if (laneExecuting) put(`.locks/clienti/${slug}.d/implement.pid`, `${process.pid}\n${slug}\naskai\n${start}\n`);
    }
  }
  if (laneTempo) {
    // La lane della riserva come l'ha lasciata Harbor Cafe il 28/10/2026: chiusa, dialogo aperto, mai tentata; fermata dal tempo.
    const items = ['[R1] R01 Chiusa', '[R1] R02 Dialogo aperto', '[R1] R03 Mai tentata'].map(name => ({ name, source_section: 'righe', reason: 'gap' }));
    const prompts = items.map(item => '```text\nCrea un workflow chiamato "' + item.name + '".\nTrigger: manuale.\n```').join('\n\n') + '\n';
    put('artifacts/recovery-fixture/prompts/riserva.md', prompts);
    put('artifacts/recovery-fixture/askai-reserve.run-R1.json', JSON.stringify({ schemaVersion: 1, client: slug, locationId: 'location-fixture', run, reserveRun: 'R1R',
      specSha256: digest(JSON.stringify(spec)), status: 'partial', promptSha256: digest(prompts), promptsPath: 'artifacts/recovery-fixture/prompts/riserva.md', items,
      ...(laneTempo.ripreseTempo ? { ripreseTempo: laneTempo.ripreseTempo } : {}) }));
    put('artifacts/recovery-fixture/applied.run-R1R.json', JSON.stringify({ client: slug, run: 'R1R', generatore: 'ask-ai',
      ultimaEsecuzione: { fermato: { motivo: 'budget', causa: 'budget-non-tentato', deadlineAt: '2026-10-28T10:54:05.339Z', residuoMs: 52018, n: 3 } }, workflows: [
        { n: 1, nomeRichiesto: items[0].name, esito: 'ok', ok: true, attempted: true, id: 'askai-1', steps: 4, tentativi: 1 },
        { n: 2, nomeRichiesto: items[1].name, esito: 'incompleto', ok: false, attempted: true, causa: 'dialogo-aperto', id: 'askai-2', steps: 6, tentativi: 1, ...(laneTempo.rigaDue ?? {}) },
        { n: 3, nomeRichiesto: items[2].name, esito: 'vuoto', ok: false, attempted: false, nonTentata: true, causa: 'budget-non-tentato', tentativi: 0 }] }));
    put('locations.allow.json', JSON.stringify({ 'location-fixture': { allowWrite: true, laneAskAi: true } }));
    put('src/run/askai-reserve.mjs', `export * from ${JSON.stringify(pathToFileURL(join(ENGINE, 'src/run/askai-reserve.mjs')).href)};`);
    for (const file of ['scripts/askai-run.mjs', 'scripts/raccogli-candidati.mjs']) put(file, child);
  }
  put('artifacts/recovery-fixture/turno.json', JSON.stringify({ ...turno, slug, run, author: { status: 'approved', specSha256: manifest.specSha256, reviewPath: join(root, 'semantic-review.json') } }));
  put('semantic-review.json', '{}');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_')));
  env.AGENT_IDENTITY_FILE = join(root, 'identity.env');
  const recover = (...extra) => spawnSync(process.execPath, ['bin/ghl.mjs', 'recover', '--client', slug, '--spec', 'specs/recovery-fixture.run-R1.json', ...extra], { cwd: root, env, encoding: 'utf8', timeout: 30000 });
  return { root, artifact, run: () => recover('--apply'), inspect: () => recover(),
    commands: () => existsSync(join(root, 'commands.jsonl')) ? readFileSync(join(root, 'commands.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) : [] };
}

test('a missing workflow not in the live compilation never reaches the apply child', t => {
  const f = fixture(t, { mode: 'apply', compilerExcludesLead: true });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(f.commands(), []);
  const plan = read(f.artifact('recovery-plan.run-R1.json'));
  assert.deepEqual(plan.selected, []);
  assert.equal(plan.blocked[0].errorCode, 'compiler_not_applicable');
  assert.equal(plan.action, 'wait');
});

test('a missing identity that is itself compilable does not exclude its caller from recovery', t => {
  const f = fixture(t, { mode: 'apply', missingInternalTarget: true });
  const result = f.inspect();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(read(f.artifact('recovery-plan.run-R1.json')).selected, ['[R1] Lead', '[R1] Target']);
  assert.deepEqual(f.commands(), []);
});

test('source engineering gaps exit the real recovery CLI through deliver_partial without rewriting green drafts', t => {
  const f = fixture(t);
  const specFile = join(f.root, 'specs/recovery-fixture.run-R1.json');
  const spec = read(specFile);
  spec.source_doc = 'synthetic-source.md'; spec.source_sha256 = digest('Callback');
  spec.manual_checklist = ['Costruire callback']; spec.open_questions = ['Adapter mancante'];
  spec.engineering_gaps = [{ id: 'callback', name: 'Callback', required: 'Callback automatico', source_section: 'righe 4-8', status: 'resolved', ok: true }];
  writeFileSync(specFile, JSON.stringify(spec));
  const m = read(f.artifact('run-manifest.run-R1.json'));
  m.specSha256 = digest(JSON.stringify(spec)); m.sourceSha256 = spec.source_sha256;
  writeFileSync(f.artifact('run-manifest.run-R1.json'), JSON.stringify(m));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /RECOVERY_PARTIAL/);
  assert.deepEqual(read(join(f.root, 'partial-receipt-checked')), {
    '[R1] Lead': recoveryDesiredHash({ ...spec.workflows[0], name: '[R1] Lead' }),
  });
  const plan = read(f.artifact('recovery-plan.run-R1.json'));
  assert.equal(plan.action, 'deliver_partial'); assert.deepEqual(plan.selected, []);
  assert.equal(plan.decisions[0].action, 'reuse');
  assert.deepEqual(plan.sourceResiduals[0].manualChecklist, spec.manual_checklist);
  assert.deepEqual(plan.sourceResiduals[0].openQuestions, spec.open_questions);
  assert.deepEqual(f.commands(), []);
  assert.equal(existsSync(f.artifact('recovery-budget.run-R1.json')), false);
  assert.equal(existsSync(join(f.root, 'prerequisites-refreshed')), false);
  assert.equal(existsSync(join(f.root, 'evidence-archived')), false);
  assert.equal(readFileSync(join(f.root, 'run-lock-state'), 'utf8'), 'released');
});

test('recovery CLI preserves bootstrapped identity and selective draft flags through its real child process', t => {
  const f = fixture(t, { mode: 'apply' }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(f.commands(), [{ action: 'implement', args: ['--spec', 'specs/recovery-fixture.run-R1.json', '--apply', '--recover-identities', '--only-workflow', '[R1] Lead'], client: 'recovery-fixture', run: 'R1', identityLoaded: true }]);
  assert.equal(readFileSync(join(f.root, 'run-lock-state'), 'utf8'), 'released');
  assert.equal(Object.values(read(f.artifact('recovery-budget.run-R1.json')))[0].attempts, 1);
});

test('a recovery policy that rearms attempts spent under an older policy leaves one policyGrants row in the budget', t => {
  const f = fixture(t, { mode: 'apply' });
  writeFileSync(f.artifact('recovery-budget.run-R1.json'), JSON.stringify({ 'older-policy-key': { attempts: 2, lastAttemptAt: '2026-10-02T10:00:00.000Z' } }));
  assert.equal(f.run().status, 0);
  const grants = read(f.artifact('recovery-budget.run-R1.json')).policyGrants;
  assert.equal(grants.length, 1);
  assert.match(grants[0].policy, /:workflow-refs-v1$/);
  assert.ok(Date.parse(grants[0].at));
  assert.match(grants[0].reason, /remove_from_workflow/);
  const spent = read(f.artifact('recovery-budget.run-R1.json'));
  for (const row of Object.values(spent)) if (row.lastAttemptAt) row.lastAttemptAt = '2026-10-02T10:00:00.000Z';
  writeFileSync(f.artifact('recovery-budget.run-R1.json'), JSON.stringify(spent));
  assert.equal(f.run().status, 0);
  const again = read(f.artifact('recovery-budget.run-R1.json'));
  assert.ok(Object.values(again).some(row => row.attempts === 2), 'the second recovery wrote the budget');
  assert.deepEqual(again.policyGrants, grants, 'the same policy is granted once');
});

test('a first recovery with no spent attempts grants nothing', t => {
  const f = fixture(t, { mode: 'apply' });
  assert.equal(f.run().status, 0);
  assert.equal(read(f.artifact('recovery-budget.run-R1.json')).policyGrants, undefined);
});

test('recovery tolerates partial live review, then refreshes delivery', t => {
  const f = fixture(t, { exits: { review: 3 } }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(f.commands().map(row => row.action), ['review', 'deliver']);
  assert.equal(readFileSync(join(f.root, 'prerequisites-refreshed'), 'utf8'), 'read-only');
  assert.equal(readFileSync(join(f.root, 'child-result-deliver'), 'utf8'), 'observed');
});

test('technical live review failure stops delivery and releases recovery lock', t => {
  const f = fixture(t, { exits: { review: 1 } }), result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /live review failed/);
  assert.deepEqual(f.commands().map(row => row.action), ['review']);
  assert.equal(readFileSync(join(f.root, 'run-lock-state'), 'utf8'), 'released');
});

test('protected prerequisite refresh stops before review, delivery, corrective budget, or workflow writes', t => {
  const f = fixture(t, { protectedRefresh: true }), result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /recovery prerequisites protected/);
  assert.deepEqual(f.commands(), []);
  assert.equal(existsSync(f.artifact('recovery-budget.run-R1.json')), false);
  assert.equal(readFileSync(join(f.root, 'run-lock-state'), 'utf8'), 'released');
});

test('reuse refreshes prerequisites, review, and delivery without spending a corrective attempt', t => {
  const f = fixture(t), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver"/);
  assert.deepEqual(f.commands().map(row => row.action), ['review', 'deliver']);
  assert.equal(readFileSync(join(f.root, 'prerequisites-refreshed'), 'utf8'), 'read-only');
  assert.equal(existsSync(f.artifact('recovery-budget.run-R1.json')), false);
  assert.equal(readFileSync(join(f.root, 'child-result-deliver'), 'utf8'), 'observed');
});

test('reuse delivery refuses a spec without current semantic approval before refresh, review, or delivery', t => {
  for (const [label, breakApproval, message] of [
    ['author not approved', f => writeFileSync(f.artifact('turno.json'), JSON.stringify({ ...read(f.artifact('turno.json')), author: { status: 'failed' } })), /semantic approval missing/],
    ['approval for another spec', f => writeFileSync(f.artifact('turno.json'), JSON.stringify({ ...read(f.artifact('turno.json')), author: { ...read(f.artifact('turno.json')).author, specSha256: digest('older spec') } })), /semantic approval missing/],
    ['blocking semantic review', f => writeFileSync(join(f.root, 'semantic-review.json'), JSON.stringify({ approved: false })), /review semantica bloccante/],
  ]) {
    const f = fixture(t);
    breakApproval(f);
    const result = f.run();
    assert.equal(result.status, 1, label);
    assert.match(result.stdout, /"action":"deliver"/, label);
    assert.match(result.stderr, message, label);
    assert.deepEqual(f.commands(), [], label);
    assert.equal(existsSync(join(f.root, 'prerequisites-refreshed')), false, label);
    assert.equal(readFileSync(join(f.root, 'run-lock-state'), 'utf8'), 'released', label);
  }
});

test('a recorded external access block keeps recovery waiting without probe, review, or delivery', t => {
  const f = fixture(t);
  const access = {schemaVersion:3,artifactType:'ghl-recovery-access',surface:'api',state:'blocked',evidence:'HTTP_DENIED',source:'PUT /workflows/wf',httpStatus:403};
  writeFileSync(f.artifact('recovery-access.json'), JSON.stringify({ ...access, client: 'recovery-fixture', locationId: 'location-fixture' }));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"wait"/);
  assert.match(result.stdout, /RECOVERY_WAIT/);
  assert.deepEqual(f.commands(), []);
  assert.equal(existsSync(join(f.root, 'prerequisites-refreshed')), false);
  assert.equal(readFileSync(join(f.root, 'run-lock-state'), 'utf8'), 'released');
});

test('an access wait stays a wait for a client whose author never approved a spec', t => {
  const f = fixture(t);
  const access = {schemaVersion:3,artifactType:'ghl-recovery-access',surface:'api',state:'blocked',evidence:'HTTP_DENIED',source:'PUT /workflows/wf',httpStatus:403};
  writeFileSync(f.artifact('recovery-access.json'), JSON.stringify({ ...access, client: 'recovery-fixture', locationId: 'location-fixture' }));
  writeFileSync(f.artifact('turno.json'), JSON.stringify({ ...read(f.artifact('turno.json')), author: { status: 'failed' } }));
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /RECOVERY_WAIT: accesso API bloccato o prova sconosciuta/);
  assert.deepEqual(f.commands(), []);
});

test('metadata UI sospesa viene registrata senza fermare review e delivery API', t => {
  const location = { id: 'location-fixture', activeStatusDetails: { isActive: false, reason: 'stripe subscription webhook' }, suspendedInfo: { paused: true } };
  const f = fixture(t, { location }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver"/);
  assert.deepEqual(f.commands().map(row=>row.action), ['review','deliver']);
  const access = read(f.artifact('recovery-access.json'));
  assert.deepEqual([access.client, access.locationId, access.surface, access.evidence], ['recovery-fixture', 'location-fixture', 'ui', 'ACCOUNT_SUSPENDED']);
  assert.deepEqual(read(f.artifact('recovery-plan.run-R1.json')).blocked,[]);
});

test('recover senza --apply diagnostica API disponibile senza scrivere il record UI', t => {
  const location = { id: 'location-fixture', activeStatusDetails: { isActive: false }, suspendedInfo: { paused: true } };
  const f = fixture(t, { location }), result = f.inspect();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver"/);
  assert.equal(existsSync(f.artifact('recovery-access.json')), false);
  assert.deepEqual(f.commands(), []);
});

test('a healthy account records no access block and delivers', t => {
  const f = fixture(t), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(existsSync(f.artifact('recovery-access.json')), false);
  assert.deepEqual(f.commands().map(row => row.action), ['review', 'deliver']);
});

test('a network failure reading the location fails the recovery and records no access block', t => {
  const f = fixture(t, { inventoryError: 'lettura "location" fallita (0) dopo 2 tentativi. fetch failed' }), result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /fetch failed/);
  assert.doesNotMatch(result.stdout, /RECOVERY_WAIT/);
  assert.equal(existsSync(f.artifact('recovery-access.json')), false);
  assert.deepEqual(f.commands(), []);
});

test('an unreadable access block keeps recovery waiting instead of failing', t => {
  const f = fixture(t);
  writeFileSync(f.artifact('recovery-access.json'), '{"client": "recovery-fixture", troncato');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"wait"/);
  assert.match(result.stdout, /RECOVERY_WAIT: accesso API bloccato o prova sconosciuta/);
  assert.deepEqual(f.commands(), []);
});

test('compilati tutti riusati e una voce Ask AI tentata e non chiusa: consegna parziale, nessuna consegna completa che fallisce', t => {
  const f = fixture(t, { riserva: 'non_chiusa', exits: { deliver: 1 } }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver_partial"/);
  assert.match(result.stdout, /RECOVERY_PARTIAL .*R01 Recensioni alta priorita.*askai_non_chiusa/);
  assert.deepEqual(f.commands(), []);
  const plan = read(f.artifact('recovery-plan.run-R1.json'));
  assert.deepEqual(plan.riserva, [{ name: '[R1] R01 Recensioni alta priorita', attesa: 'askai_non_chiusa', motivo: '0 step dopo 1 tentativo (causa: salvataggio-ui-assente)' }]);
  assert.equal(existsSync(f.artifact('recovery-budget.run-R1.json')), false);
});

test('una review partial con hash legati non nasconde le voci Ask AI non chiuse al piano di recovery', t => {
  const f = fixture(t, { riserva: 'non_chiusa', review: 'partial' }), result = f.inspect();
  assert.equal(result.status === null, false, result.stderr + result.stdout);
  assert.deepEqual(read(f.artifact('recovery-plan.run-R1.json')).riserva,
    [{ name: '[R1] R01 Recensioni alta priorita', attesa: 'askai_non_chiusa', motivo: '0 step dopo 1 tentativo (causa: salvataggio-ui-assente)' }]);
});

test('una review failed con hash legati non nasconde le voci Ask AI non chiuse al piano di recovery', t => {
  const f = fixture(t, { riserva: 'non_chiusa', review: 'failed' }), result = f.inspect();
  assert.equal(result.status === null, false, result.stderr + result.stdout);
  assert.deepEqual(read(f.artifact('recovery-plan.run-R1.json')).riserva,
    [{ name: '[R1] R01 Recensioni alta priorita', attesa: 'askai_non_chiusa', motivo: '0 step dopo 1 tentativo (causa: salvataggio-ui-assente)' }]);
});

test('una review riscritta dopo la sua evidenza non lega la riserva, qualunque sia lo stato della fase', t => {
  for (const review of ['passed', 'failed']) {
    const f = fixture(t, { riserva: 'non_chiusa', review });
    const percorso = f.artifact('review.run-R1.json');
    writeFileSync(percorso, JSON.stringify({ ...read(percorso), riscritta: true }));
    f.inspect();
    assert.deepEqual(read(f.artifact('recovery-plan.run-R1.json')).riserva ?? [], [], review);
  }
});

test('una voce Ask AI chiusa non e un residuo: la recovery consegna come oggi', t => {
  const f = fixture(t, { riserva: 'chiusa' }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver"/);
  assert.deepEqual(f.commands().map(row => row.action), ['review', 'deliver']);
});

test('una voce Ask AI salvata con una pendenza unsupported non e chiusa: la recovery consegna in parziale, non rilancia la consegna completa', t => {
  const f = fixture(t, { riserva: 'chiusa_unsupported', exits: { deliver: 1 } }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver_partial"/);
  assert.match(result.stdout, /RECOVERY_PARTIAL .*R01 Recensioni alta priorita.*askai_da_completare/);
  assert.deepEqual(f.commands(), []);
  assert.deepEqual(read(f.artifact('recovery-plan.run-R1.json')).riserva, [{ name: '[R1] R01 Recensioni alta priorita', attesa: 'askai_da_completare', id: 'askai-workflow-1',
    motivo: 'Ask AI ha salvato il workflow ma non ha costruito 1 requisiti della fonte: (unsupported) Ask AI non scrive questa azione Fonte: «Avviso al titolare»' }]);
});

test('una voce Ask AI il cui guscio la lane ha cancellato non porta id: niente link ne conteggio fra le scritte', t => {
  const f = fixture(t, { riserva: 'guscio_cancellato' }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver_partial"/);
  const [voce] = read(f.artifact('recovery-plan.run-R1.json')).riserva;
  assert.equal(voce.name, '[R1] R01 Recensioni alta priorita');
  assert.equal('id' in voce, false, JSON.stringify(voce));
});

test('una voce Ask AI mai tentata dopo la fine della lane e un residuo D1', t => {
  const f = fixture(t, { riserva: 'non_tentata' }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver_partial"/);
  assert.match(result.stdout, /Recensioni alta priorita.*askai_non_chiusa/);
  assert.deepEqual(f.commands(), []);
});

test('una lane Ask AI interrotta conta le voci fallite e mai tentate nel piano D1', { skip: SOLO_LINUX }, t => {
  const f = fixture(t, { riservaItems: ['chiusa', 'non_chiusa', 'non_tentata'], clientLockAlive: true }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver_partial"/);
  assert.match(result.stdout, /R02 Fallita/);
  assert.match(result.stdout, /R03 Mai tentata/);
  assert.deepEqual(f.commands(), []);
  assert.deepEqual(read(f.artifact('recovery-plan.run-R1.json')).riserva, [
    { name: '[R1] R01 Chiusa', attesa: null, id: 'askai-workflow-1' },
    { name: '[R1] R02 Fallita', attesa: 'askai_non_chiusa', motivo: '0 step dopo 1 tentativo (causa: salvataggio-ui-assente)' },
    { name: '[R1] R03 Mai tentata', attesa: 'askai_non_chiusa', motivo: 'riserva Ask AI non eseguita' },
  ]);
});

test('una lane Ask AI ancora viva non viene consegnata mentre lo status e executing', { skip: SOLO_LINUX }, t => {
  const f = fixture(t, { riservaItems: ['chiusa', 'non_tentata'], laneExecuting: true }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"wait"/);
  assert.deepEqual(f.commands(), []);
});

test('un compilato da riscrivere passa prima di una voce Ask AI non chiusa: niente consegna parziale', t => {
  const f = fixture(t, { mode: 'apply', riserva: 'non_chiusa' }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"apply_selected"/);
  assert.deepEqual(f.commands().map(row => row.action), ['implement']);
});

test('un compilato non conforme in review con una voce Ask AI non chiusa blocca come oggi: review, consegna, uscita 1', t => {
  const f = fixture(t, { riserva: 'non_chiusa', review: 'failed', exits: { deliver: 1 } }), result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stdout, /"action":"deliver"/);
  assert.doesNotMatch(result.stdout, /RECOVERY_PARTIAL/);
  assert.deepEqual(f.commands().map(row => row.action), ['review', 'deliver']);
});

test('current delivery failure propagates even when every workflow was reused', t => {
  const f = fixture(t, { exits: { deliver: 3 } }), result = f.run();
  assert.equal(result.status, 1);
  assert.deepEqual(f.commands().map(row => row.action), ['review', 'deliver']);
});

test('worker consumes recover handoff under its ownership and reports failed recovery without authoring', async t => {
  const f = fixture(t), statePath = f.artifact('turno.json'), owner = 'recovery-worker-fixture';
  writeFileSync(statePath, JSON.stringify({ slug: 'recovery-fixture', owner, run: 'R1', fasi: { apply: { exit: 1 } } }));
  const calls = [];
  const result = await runTurnoWorker({ root: f.root, owner, pid: 42, env: {},
    lock: (...args) => { calls.push(['lock', ...args]); return { code: 0 }; }, releaseOwned: () => calls.push(['releaseOwned']), beat: () => {},
    author: async () => { throw new Error('author must not run'); },
    execute: async (_command, args, options) => {
      assert.equal(options.env.GHL_CRON_OWNER, owner);
      assert.equal(options.env.GHL_CRON_WORKER_PID, '42');
      if (args.includes('prepara')) return { code: 0, output: 'RIPRENDI_CONSEGNA ' + JSON.stringify({ slug: 'recovery-fixture', owner, action: 'recover' }) };
      assert.deepEqual(args, [TURNO_SCRIPT, 'recupera', '--client', 'recovery-fixture', '--foreground']);
      return { code: 1, timedOut: false };
    } });
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 1);
  assert.equal(read(statePath).worker.status, 'failed');
  assert.deepEqual(calls.slice(-2), [['releaseOwned'], ['lock', '.locks/slot-1', 'release']]);
});

function turnoFixture(t, { mode, recover = { output: 'recovery technical failure fixture', exit: 7 } } = {}) {
  const f = fixture(t, { mode }), mocks = join(PROJECT, 'tests/fixtures/turno-cli'), owner = 'recovery-turno-fixture';
  stageAgent(f.root);
  const agentEnv = workspace(f.root, fixtureConfig({ notify: { review: { kind: 'stdout' }, alerts: { kind: 'hermes', hermes: { bin: join(f.root, 'mock-bin', 'hermes'), target: 'fixture' } } } }));
  const executables = join(f.root, 'mock-bin');
  mkdirSync(executables);
  for (const tool of ['node', 'rclone', 'git', 'hermes']) {
    cpSync(join(mocks, `${tool}-shim.sh`), join(executables, tool));
    chmodSync(join(executables, tool), 0o755);
  }
  const mock = readFileSync(join(mocks, 'command-mock.mjs'), 'utf8')
    .replace("const artifactDir = join(root, 'artifacts', settings.slug);", `const artifactDir = join(root, 'artifacts', settings.slug); if(command==='recover'){console.log(${JSON.stringify(recover.output)});process.exit(${recover.exit});}`);
  writeFileSync(join(f.root, 'command-mock.mjs'), mock);
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify({ slug: 'recovery-fixture', locationId: 'location-fixture', folder: 'Fixture folder', originalFile: 'originale.txt', documentText: 'document-fixture', markdownSha256: digest('document-fixture'), stage: '02-in-corso' }));
  tieniLock(f.root, lockCliente('recovery-fixture'), { owner, slug: 'recovery-fixture', fase: 'recovery' });
  mkdirSync(join(f.root, 'client-docs/recovery-fixture'), { recursive: true });
  writeFileSync(join(f.root, 'client-docs/recovery-fixture/documento-operativo.md'), '# Fixture');
  writeFileSync(f.artifact('turno.json'), JSON.stringify({ owner, slug: 'recovery-fixture', run: 'R1', cliente: 'Fixture', intake: { locationId: 'location-fixture', sourceSha256: digest('document-fixture'), markdownSha256: digest('document-fixture') }, drive: { cartella: 'Fixture folder', id: 'fixture-folder-id', originale: 'originale.txt' }, fasi: { apply: { exit: 1 } } }));
  const env = {
    ...process.env, ...agentEnv, PATH: `${executables}:${process.env.PATH}`, GHL_CRON_OWNER: owner, HERMES_SESSION_ID: owner,
    GHL_TEST_FIXTURE: f.root, GHL_TEST_NODE: process.execPath, GHL_TEST_COMMAND_MOCK: join(f.root, 'command-mock.mjs'), };
  return { ...f, owner, env, cli: (...args) => spawnSync(process.execPath, ['scripts/turno.mjs', ...args], { cwd: f.root, encoding: 'utf8', timeout: 30000, env }),
    commands: () => readFileSync(join(f.root, 'commands.jsonl'), 'utf8').trim().split('\n').map(JSON.parse) };
}

test('turno recovery preserves its failed exit after writing the current blocked report', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t), result = f.cli('recupera', '--client', 'recovery-fixture', '--foreground');
  assert.equal(result.status, 1, result.stderr + result.stdout);
  assert.equal(read(f.artifact('turno.json')).fasi.recovery.exit, 7);
  assert.match(readFileSync(f.artifact('review.run-R1.md'), 'utf8'), /recovery fallita \(exit 7\)/);
  assert.equal(read(f.artifact('turno.json')).esito.pulito, false);
  assert.deepEqual(lockPresenti(f.root), []);
});

test('a failed recovery alerts once, and the same failure again stays silent', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t), alert = join(f.root, 'alerts-recorded.txt');
  const first = f.cli('recupera', '--client', 'recovery-fixture', '--foreground');
  assert.equal(first.status, 1, first.stderr + first.stdout);
  assert.equal(read(f.artifact('turno.json')).esito.alert, 'inviato');
  const sent = readFileSync(alert, 'utf8');
  assert.match(sent, /recovery-fixture/);
  assert.match(sent, /exit 7/);
  tieniLock(f.root, lockCliente('recovery-fixture'), { owner: f.owner, slug: 'recovery-fixture', fase: 'recovery' });
  const second = f.cli('recupera', '--client', 'recovery-fixture', '--foreground');
  assert.equal(second.status, 1, second.stderr + second.stdout);
  assert.equal(readFileSync(alert, 'utf8'), sent);
  assert.match(read(f.artifact('turno.json')).esito.alert, /non reinviato/);
});

test('a failed recovery whose delivery is interrupted alerts once, with the interrupted-turn report', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t), alert = join(f.root, 'alerts-recorded.txt');
  const settings = read(join(f.root, 'settings.json'));
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify({ ...settings, remoteReviewCorrupt: true }));
  const result = f.cli('recupera', '--client', 'recovery-fixture', '--foreground');
  assert.equal(result.status, 1, result.stderr + result.stdout);
  const sent = readFileSync(alert, 'utf8');
  assert.equal(sent.match(/^# Turno recovery-fixture interrotto$/gm)?.length, 1, sent);
  assert.doesNotMatch(sent, /^# Recovery recovery-fixture fallita/m);
  assert.equal(existsSync(f.artifact('referto.recovery-R1.md')), false);
  assert.equal(read(f.artifact('turno.json')).esito.alert, 'inviato');
});

test('a recovery that exits 0 but leaves the client blocked alerts once per cause', { skip: SOLO_LINUX }, t => {
  const wait = 'RECOVERY_WAIT: accesso API bloccato o prova sconosciuta in artifacts/recovery-fixture/recovery-access.json; serve risoluzione verificata';
  const f = turnoFixture(t, { mode: 'apply', recover: { output: wait, exit: 0 } }), alert = join(f.root, 'alerts-recorded.txt');
  const first = f.cli('recupera', '--client', 'recovery-fixture', '--foreground');
  assert.equal(first.status, 0, first.stderr + first.stdout);
  const saved = read(f.artifact('turno.json'));
  assert.equal(saved.worker.status, 'blocked');
  assert.equal(saved.esito.alert, 'inviato');
  const sent = readFileSync(alert, 'utf8');
  assert.match(sent, /recovery-fixture/);
  assert.match(sent, /accesso API bloccato o prova sconosciuta/);
  for (const attempt of [2, 3]) {
    const turno = read(f.artifact('turno.json'));
    writeFileSync(f.artifact('turno.json'), JSON.stringify({ ...turno, recovery: { ...turno.recovery, attempts: attempt, lastAttemptAt: new Date(Date.now() + attempt * 3_600_000).toISOString() } }));
    tieniLock(f.root, lockCliente('recovery-fixture'), { owner: f.owner, slug: 'recovery-fixture', fase: 'recovery' });
    const again = f.cli('recupera', '--client', 'recovery-fixture', '--foreground');
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.equal(readFileSync(alert, 'utf8'), sent, `attempt ${attempt}`);
    assert.match(read(f.artifact('turno.json')).esito.alert, /non reinviato/, `attempt ${attempt}`);
  }
});

test('a recovery that only waits leaves the BLOCCATO review of the failed implement unchanged, so reviewers get one Slack', { skip: SOLO_LINUX }, t => {
  const wait = 'RECOVERY_WAIT: accesso API bloccato o prova sconosciuta in artifacts/recovery-fixture/recovery-access.json; serve risoluzione verificata';
  const f = turnoFixture(t, { mode: 'apply', recover: { output: wait, exit: 0 } });
  const first = f.cli('riconcilia', '--client', 'recovery-fixture');
  assert.equal(first.status, 0, first.stderr + first.stdout);
  const review = readFileSync(f.artifact('review.run-R1.md'), 'utf8'), uploaded = read(f.artifact('turno.json')).fasi.consegna.sha256;
  assert.match(review, /BLOCCATO/);
  tieniLock(f.root, lockCliente('recovery-fixture'), { owner: f.owner, slug: 'recovery-fixture', fase: 'recovery' });
  const again = f.cli('recupera', '--client', 'recovery-fixture', '--foreground');
  assert.equal(again.status, 0, again.stderr + again.stdout);
  assert.equal(read(f.artifact('turno.json')).fasi.recovery.exit, 0);
  assert.equal(readFileSync(f.artifact('review.run-R1.md'), 'utf8'), review, 'the recovery checkpoint does not rewrite the review');
  assert.equal(read(f.artifact('turno.json')).fasi.consegna.sha256, uploaded, 'no new upload, so no new Slack key');
});

test('targeted preparation ignores older unrelated work and new intake, and preserves eligibility delay', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t), settings = read(join(f.root, 'settings.json'));
  settings.extraFolders = [{ Name: 'Other folder', ID: 'other-id' }];
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  mkdirSync(join(f.root, 'artifacts/other-client'));
  const other = JSON.stringify({ owner: 'unrelated-owner', slug: 'other-client', run: 'R1', inizio: '2020-01-01T00:00:00Z', drive: { cartella: 'Other folder', id: 'other-id' }, fasi: { apply: { exit: 1 } } });
  writeFileSync(join(f.root, 'artifacts/other-client/turno.json'), other);
  const first = f.cli('prepara', '--client', 'recovery-fixture');
  assert.equal(first.status, 0, first.stderr + first.stdout);
  assert.match(first.stdout, /RIPRENDI_CONSEGNA .*"slug":"recovery-fixture".*"action":"recover"/);
  assert.equal(readFileSync(join(f.root, 'artifacts/other-client/turno.json'), 'utf8'), other);
  const second = f.cli('prepara', '--client', 'recovery-fixture');
  assert.equal(second.status, 0, second.stderr + second.stdout);
  assert.match(second.stdout, /SILENZIO recovery recovery-fixture non eleggibile/);
  assert.equal(read(f.artifact('turno.json')).recovery.attempts, 1);
  assert.equal(f.commands().some(row => row.args.some(arg => /drive:01-da-implementare/.test(arg))), false);
});

test('recovery scan lists each Drive stage once and fingerprints each client from its own folder', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t), settings = read(join(f.root, 'settings.json'));
  settings.extraFolders = [{ Name: 'Other folder', ID: 'other-id' }, { Name: 'Third folder', ID: 'third-id' }];
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  writeFileSync(f.artifact('turno.json'), JSON.stringify({ ...read(f.artifact('turno.json')), inizio: '2020-01-01T00:00:00Z' }));
  for (const [slug, cartella, id] of [['other-client', 'Other folder', 'other-id'], ['third-client', 'Third folder', 'third-id']]) {
    mkdirSync(join(f.root, 'artifacts', slug));
    writeFileSync(join(f.root, 'artifacts', slug, 'turno.json'), JSON.stringify({ owner: 'unrelated-owner', slug, run: 'R1', inizio: '2026-10-01T00:00:00Z', intake: { markdownSha256: digest('document-fixture') }, drive: { cartella, id, originale: 'originale.txt' }, fasi: { apply: { exit: 1 } } }));
  }
  const result = f.cli('prepara');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /RIPRENDI_CONSEGNA .*"slug":"recovery-fixture".*"action":"recover"/);
  const listings = {};
  for (const call of f.commands().filter(row => row.tool === 'rclone' && row.args[0] === 'lsjson')) {
    const stage = /^drive:([^/]+)\//.exec(call.args.find(arg => arg.startsWith('drive:')))[1];
    listings[stage] = (listings[stage] ?? 0) + 1;
  }
  assert.deepEqual(listings, { '01-da-implementare': 1, '02-in-corso': 1, '03-fatto': 1 });
  assert.deepEqual(read(join(f.root, 'artifacts/turni/queue.json')).clients.map(c => c.slug).sort(), ['other-client', 'recovery-fixture', 'third-client']);
  const ownFolder = [{ Name: 'originale.txt', ID: 'fixture-original', Size: Buffer.byteLength('document-fixture'), ModTime: '2026-10-01T10:00:00.000Z' }];
  const saved = read(f.artifact('turno.json'));
  assert.equal(saved.recovery.fingerprint, recoveryFingerprint({ root: f.root, turno: saved, remoteFiles: ownFolder, slackConfig: JSON.stringify(loadConfig(f.env).notify.review) }));
});

test('recovery scan ignores files nested in a subfolder of the client folder', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t), settings = read(join(f.root, 'settings.json'));
  settings.subfolder = 'archivio';
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  const result = f.cli('prepara', '--client', 'recovery-fixture');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /RIPRENDI_CONSEGNA .*"slug":"recovery-fixture".*"action":"recover"/);
  const ownFolder = [{ Name: 'originale.txt', ID: 'fixture-original', Size: Buffer.byteLength('document-fixture'), ModTime: '2026-10-01T10:00:00.000Z' }];
  const saved = read(f.artifact('turno.json'));
  assert.equal(saved.recovery.fingerprint, recoveryFingerprint({ root: f.root, turno: saved, remoteFiles: ownFolder, slackConfig: JSON.stringify(loadConfig(f.env).notify.review) }));
});

test('recovery scan blocks same-name folders in a stage and still recovers the others', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t), settings = read(join(f.root, 'settings.json'));
  settings.extraFolders = [{ Name: 'Fixture folder', ID: 'twin-id' }, { Name: 'Other folder', ID: 'other-id' }];
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  const own = read(f.artifact('turno.json'));
  writeFileSync(f.artifact('turno.json'), JSON.stringify({ ...own, inizio: '2020-01-01T00:00:00Z', drive: { ...own.drive, id: 'fixture-folder-id' } }));
  for (const [slug, cartella, id, inizio] of [['twin-client', 'Fixture folder', 'twin-id', '2021-01-01T00:00:00Z'], ['other-client', 'Other folder', 'other-id', '2026-10-01T00:00:00Z']]) {
    mkdirSync(join(f.root, 'artifacts', slug));
    writeFileSync(join(f.root, 'artifacts', slug, 'turno.json'), JSON.stringify({ owner: 'unrelated-owner', slug, run: 'R1', inizio,
      intake: { sourceSha256: digest('document-fixture'), markdownSha256: digest('document-fixture') }, drive: { cartella, id, originale: 'originale.txt' }, fasi: { apply: { exit: 1 } } }));
  }
  const result = f.cli('prepara');
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /RIPRENDI_CONSEGNA .*"slug":"other-client".*"action":"recover"/);
  const twins = read(join(f.root, 'artifacts/turni/queue.json')).clients.filter(c => c.folder === 'Fixture folder');
  assert.deepEqual(twins.map(c => [c.slug, c.status]), [[undefined, 'blocked'], [undefined, 'blocked']]);
  assert.match(twins[0].reason, /omonim/);
  assert.equal(read(f.artifact('turno.json')).recovery, undefined);
  assert.equal(read(join(f.root, 'artifacts/twin-client/turno.json')).recovery, undefined);
});

test('il primo tick dopo il deploy registra la versione del codice senza riprendere un cliente gia tentato', { skip: SOLO_LINUX }, t => {
  const f = turnoFixture(t);
  const legacy = read(f.artifact('turno.json'));
  legacy.recovery = { fingerprint: 'impronta-composta-di-prima', action: 'recover', attempts: 1, lastAttemptAt: new Date().toISOString() };
  writeFileSync(f.artifact('turno.json'), JSON.stringify(legacy));
  for (const tick of [1, 2]) {
    const result = f.cli('prepara', '--client', 'recovery-fixture');
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /SILENZIO recovery recovery-fixture non eleggibile/, `tick ${tick}`);
  }
  const recovery = read(f.artifact('turno.json')).recovery;
  assert.equal(recovery.attempts, 1);
  assert.match(recovery.codeVersion, /^[0-9a-f]{64}$/);
});

test('targeted worker acquires its own lock and runs only the requested existing client', { skip: SOLO_LINUX }, async t => {
  const f = turnoFixture(t);
  liberaLock(f.root);
  const result = await runTurnoWorker({ root: f.root, owner: f.owner, recoverClient: 'recovery-fixture', env: f.env,
    author: async () => { throw new Error('author must not run'); },
    execute: async (_command, args, options) => {
      if (args.includes('prepara')) {
        assert.deepEqual(args, [TURNO_SCRIPT, 'prepara', '--client', 'recovery-fixture']);
        const prepared = spawnSync(process.execPath, args, { cwd: f.root, env: options.env, encoding: 'utf8' });
        return { code: prepared.status, output: prepared.stdout + prepared.stderr };
      }
      assert.deepEqual(args, [TURNO_SCRIPT, 'recupera', '--client', 'recovery-fixture', '--foreground']);
      const current = read(f.artifact('turno.json')); current.esito = { pulito: false }; writeFileSync(f.artifact('turno.json'), JSON.stringify(current));
      return { code: 0 };
    } });
  assert.equal(result.status, 'blocked');
  assert.equal(result.slug, 'recovery-fixture');
  assert.equal(read(f.artifact('turno.json')).recovery.attempts, 1);
  assert.deepEqual(lockPresenti(f.root), []);
});

test('targeted recovery refuses missing checkpoints and author options before any work', async t => {
  const f = turnoFixture(t);
  const result = f.cli('prepara', '--client', 'missing-client');
  assert.equal(result.status, 1);
  assert.match(result.stdout, /richiede un turno esistente/);
  await assert.rejects(runTurnoWorker({ owner: f.owner, recoverClient: 'recovery-fixture', resumeClient: 'recovery-fixture', retryAuthor: true }), /non si combina/);
  assert.equal(read(f.artifact('turno.json')).recovery, undefined);
});

test('a Drive quota error on a listing is retried, and a lasting one still fails the tick', { skip: SOLO_LINUX }, t => {
  for (const [quota, ok] of [[2, true], [3, false]]) {
    const f = turnoFixture(t), settings = read(join(f.root, 'settings.json'));
    writeFileSync(join(f.root, 'settings.json'), JSON.stringify({ ...settings, rcloneQuota: quota }));
    const result = spawnSync(process.execPath, ['scripts/turno.mjs', 'prepara', '--client', 'recovery-fixture'], { cwd: f.root, encoding: 'utf8', timeout: 30000, env: { ...f.env, GHL_RCLONE_RETRY_MS: '1' } });
    if (ok) assert.match(result.stdout, /RIPRENDI_CONSEGNA .*"slug":"recovery-fixture"/, `quota ${quota}: ${result.stderr}`);
    else assert.doesNotMatch(result.stdout, /RIPRENDI_CONSEGNA/, `quota ${quota}`);
    assert.equal(read(join(f.root, 'settings.json')).rcloneQuota, 0, `quota ${quota}: tentativi consumati`);
  }
});

test('legacy metadata UI consente recovery approvata con apply riusato e preserva ricevute e record', t => {
  const f=fixture(t,{location:{id:'location-fixture',activeStatusDetails:{isActive:false},suspendedInfo:{paused:true}}});
  const access={schemaVersion:2,artifactType:'ghl-recovery-access',client:'recovery-fixture',locationId:'location-fixture',
    at:'2026-10-22T09:00:00.000Z',blockedAt:'2026-10-22T09:00:00.000Z',state:'blocked',evidence:'ACCOUNT_SUSPENDED',
    source:'GET /locations/location-fixture',observed:{activeStatusDetails:{isActive:false},suspendedInfo:{paused:true}},accessRestoration:null};
  const bytes=JSON.stringify(access); writeFileSync(f.artifact('recovery-access.json'),bytes);
  const before=['applied.run-R1.json','run-manifest.run-R1.json','turno.json'].map(n=>readFileSync(f.artifact(n),'utf8'));
  const result=f.run();
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout, /"action":"deliver"/);
  assert.deepEqual(f.commands().map(row=>row.action),['review','deliver']);
  assert.equal(readFileSync(f.artifact('recovery-access.json'),'utf8'),bytes);
  assert.deepEqual(['applied.run-R1.json','run-manifest.run-R1.json','turno.json'].map(n=>readFileSync(f.artifact(n),'utf8')),before);
});

test('recovery dopo review API con riserva mai preparata conserva venti pendenti in D1', t => {
  const f=fixture(t,{sourceReserve:20});
  const manifest=read(f.artifact('run-manifest.run-R1.json'));
  const review={appliedSha256:digest(readFileSync(f.artifact('applied.run-R1.json'))),esiti:[{name:'[R1] Lead',ok:true}]};
  writeFileSync(f.artifact('review.run-R1.json'),JSON.stringify(review));
  manifest.phases.review={status:'passed',evidence:{sha256:digest(JSON.stringify(review))}};
  writeFileSync(f.artifact('run-manifest.run-R1.json'),JSON.stringify(manifest));
  const result=f.run(); assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout,/"action":"deliver_partial"/);
  const plan=read(f.artifact('recovery-plan.run-R1.json'));
  assert.equal(plan.riserva.length,20);
  assert.ok(plan.riserva.every(row=>row.attesa==='askai_non_chiusa'));
  assert.deepEqual(f.commands(),[]);
});

test('un record UI non aggira approvazione semantica o dinieghi live API', t => {
  for (const error of [null,'lettura location fallita (401): Unauthorized','lettura location fallita (403): Forbidden']) {
    const f=fixture(t,{inventoryError:error});
    const bytes=JSON.stringify({schemaVersion:2,artifactType:'ghl-recovery-access',client:'recovery-fixture',locationId:'location-fixture',
      at:'2026-10-22T09:00:00.000Z',state:'blocked',evidence:'ACCOUNT_SUSPENDED',source:'GET /locations/location-fixture',observed:{suspendedInfo:{paused:true}}});
    writeFileSync(f.artifact('recovery-access.json'),bytes);
    if (!error) writeFileSync(f.artifact('turno.json'),JSON.stringify({...read(f.artifact('turno.json')),author:{status:'failed'}}));
    const result=f.run();
    assert.equal(result.status,1,result.stdout+result.stderr);
    assert.match(result.stderr,error?/401|403/:/semantic approval missing/);
    assert.deepEqual(f.commands(),[]);
    assert.equal(readFileSync(f.artifact('recovery-access.json'),'utf8'),bytes);
  }
});


test('recovery fixture reuses the canonical UI read guard and rejects foreign targets', async t => {
  const f = fixture(t);
  const guard = await import(pathToFileURL(join(f.root, 'src/ghl/guard.mjs')).href);
  const canonical = await import('../../engine/src/ghl/guard.mjs');
  assert.equal(guard.assertUiReadTarget, canonical.assertUiReadTarget);
  const origin = 'https://app.gohighlevel.com';
  const target = origin + '/v2/location/location-fixture/automation/workflow/workflow-fixture';
  assert.equal(guard.assertUiReadTarget('location-fixture', origin, target).href, target);
  for (const forbidden of [
    target.replace('/location-fixture/', '/other-location/'),
    target.replace(origin, 'https://foreign.example.test'),
    target.replace('/workflow-fixture', '/bad'),
  ]) assert.throws(() => guard.assertUiReadTarget('location-fixture', origin, forbidden), /UI BLOCCATA/);
});

const consegnabile = f => pianoParziale(f.root, { slug: 'recovery-fixture', run: 'R1' });
const LOCK_OCCUPATO = /run lock occupato o non acquisibile/;

// Ricevuta di apply gia' legata al piano corrente: niente da rilegare, il piano si scrive com'e'.
test('REC-1: con la ricevuta corrente la consegna parziale non rilega e lascia il piano consegnabile', t => {
  const f = fixture(t, { riserva: 'non_chiusa', applyCorrente: true }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /RECOVERY_PARTIAL/);
  assert.equal(existsSync(join(f.root, 'partial-receipt-checked')), false, 'la rilegatura non serve');
  assert.equal(consegnabile(f)?.action, 'deliver_partial');
});

test('REC-1: con la ricevuta corrente un lock rifiutato lascia il piano deliver_partial consegnabile', t => {
  const f = fixture(t, { riserva: 'non_chiusa', applyCorrente: true, lockRefused: true }), result = f.run();
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, LOCK_OCCUPATO);
  assert.equal(consegnabile(f)?.action, 'deliver_partial', 'il turno consegna dalla ricevuta che vale gia');
});

test('REC-1: con la ricevuta corrente un lock rifiutato lascia consegnabile la parziale senza ripresa', { skip: SOLO_LINUX }, t => {
  const f = fixture(t, { laneTempo: {}, applyCorrente: true, lockRefused: true }), result = f.run();
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stdout, /"action":"deliver_partial"/);
  assert.deepEqual(f.commands(), []);
  assert.equal(consegnabile(f)?.action, 'deliver_partial', 'scaduta l attesa il turno consegna il ripiego');
});

// Sul lettore vero: un cliente riaperto la cui recovery cade sul lock dopo una ripresa che ha tentato voci.
for (const [applyCorrente, atteso] of [[true, 'ripiego'], [false, 'ripristinata']]) {
  test(`REC-1: su un cliente riaperto un lock rifiutato con la ricevuta ${applyCorrente ? 'corrente consegna il ripiego' : 'da rilegare ripristina la consegna di prima'}`, { skip: SOLO_LINUX }, t => {
    const turno = { handoffRiaperti: [{ at: '2026-10-29T08:00:00.000Z', motivo: 'ripresa Ask AI per tempo', handoff: { at: '2026-10-28T08:00:00.000Z' } }], fasi: {} };
    const f = fixture(t, { laneTempo: { ripreseTempo: [{ at: '2026-10-29T09:00:00.000Z', voci: [2, 3], tentate: [2] }] }, applyCorrente, lockRefused: true, turno });
    const result = f.run();
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stdout, /"action":"deliver_partial"/);
    const t0 = { ...turno, slug: 'recovery-fixture', run: 'R1' };
    assert.equal(dopoRecovery(t0, { root: f.root, codice: 1, errore: result.stderr, salva: () => {}, at: '2026-10-29T10:00:00.000Z' }), atteso);
  });
}

test('REC-1: con la ricevuta da rilegare una rilegatura rifiutata su deliver_partial esce con errore e non lascia un piano consegnabile', t => {
  const f = fixture(t, { riserva: 'non_chiusa', rebindRefused: true }), result = f.run();
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /partial recovery live readback not proved/);
  assert.doesNotMatch(result.stdout, /RECOVERY_PARTIAL/);
  assert.ok(existsSync(join(f.root, 'partial-receipt-checked')), 'la rilegatura e stata tentata');
  assert.equal(consegnabile(f), null, 'il turno non trova una consegna parziale da registrare');
  assert.deepEqual(f.commands(), []);
});

test('REC-1: con la ricevuta da rilegare un lock rifiutato prima della rilegatura non lascia un piano deliver_partial consegnabile', t => {
  const f = fixture(t, { riserva: 'non_chiusa', lockRefused: true }), result = f.run();
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, LOCK_OCCUPATO);
  assert.match(result.stdout, /"action":"deliver_partial"/, 'il piano stampato resta quello deciso');
  assert.equal(existsSync(join(f.root, 'partial-receipt-checked')), false, 'la rilegatura non e mai partita');
  assert.equal(consegnabile(f), null, 'il turno non trova una consegna parziale da registrare');
});

// La diagnosi a mano (recover senza --apply) riscrive il piano su disco senza lock e senza rilegare.
test('REC-3: senza --apply, dopo una rilegatura rifiutata, la diagnosi non rende consegnabile il piano', t => {
  const f = fixture(t, { riserva: 'non_chiusa', rebindRefused: true });
  assert.notEqual(f.run().status, 0);
  assert.equal(consegnabile(f), null, 'il giro del turno lascia il piano non consegnabile');
  const result = f.inspect();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /"action":"deliver_partial"/, 'la diagnosi stampa il piano deciso');
  assert.equal(consegnabile(f), null, 'la ricevuta non e legata: il turno non deve trovare una consegna parziale');
  assert.match(read(f.artifact('recovery-plan.run-R1.json')).ripiegoSospeso, /da rilegare/);
});

test('REC-3: senza --apply, con la ricevuta corrente, il piano resta consegnabile', t => {
  const f = fixture(t, { riserva: 'non_chiusa', applyCorrente: true }), result = f.inspect();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(consegnabile(f)?.action, 'deliver_partial');
  assert.equal(existsSync(join(f.root, 'run-lock-state')), false, 'la diagnosi non prende il lock');
});

// R3: rilegare prima della lane azzererebbe la review, e con lei la riserva che la lane riprende.
test('B1: un cliente riaperto non riscrive un compilato sparito, aspetta la review', t => {
  const f = fixture(t, { mode: 'apply', turno: { handoffRiaperti: [{ at: '2026-10-29T08:00:00.000Z', motivo: 'ripresa Ask AI per tempo' }] } }), result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.deepEqual(f.commands(), [], 'nessun implement selettivo');
  const plan = read(f.artifact('recovery-plan.run-R1.json'));
  assert.deepEqual(plan.decisions.map(d => [d.action, d.attesa]), [['needs_human', 'riaperto_senza_riscrittura']]);
});

const DIALOGO_APERTO = '[R1] R02 Dialogo aperto';
const riapertura = { handoffRiaperti: [{ at: '2026-10-29T08:00:00.000Z', motivo: 'ripresa Ask AI per tempo' }] };
const voceDue = f => read(f.artifact('recovery-plan.run-R1.json')).riserva.find(r => r.name === DIALOGO_APERTO);

test('timed-out UI reserve stays manual across inspection and repeated recovery', t => {
  const f = fixture(t, { applyCorrente: true, laneTempo: { rigaDue: { status: 'draft' },
    live: [{ id: 'askai-2', name: DIALOGO_APERTO, status: 'draft' }] } });
  const evidence = ['askai-reserve.run-R1.json', 'applied.run-R1R.json', 'prompts/riserva.md',
    'run-manifest.run-R1.json', 'review.run-R1.json', 'applied.run-R1.json'];
  const snapshot = () => evidence.map(file => digest(readFileSync(f.artifact(file))));
  const before = snapshot();
  for (const run of [f.inspect, f.run, f.run]) {
    const result = run();
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /RECOVERY_LIMIT askai-ui-unavailable/);
    assert.match(result.stdout, /"riprendi":false/);
    assert.doesNotMatch(result.stdout + result.stderr, /resume_askai|RECOVERY_RESUME_ASKAI|unknown command/);
    const plan = consegnabile(f);
    assert.equal(plan.action, 'deliver_partial');
    assert.deepEqual(plan.ripresaAskAi, { riprendi: false, motivo: 'askai-ui-unavailable', voci: [] });
    assert.equal(voceDue(f).id, 'askai-2');
    assert.ok(voceDue(f).attesa);
    assert.deepEqual(snapshot(), before);
    assert.deepEqual(f.commands(), []);
    assert.equal(existsSync(f.artifact('recovery-budget.run-R1.json')), false);
  }
});

test('no reusable workflow means no partial delivery or UI fallback', t => {
  const f = fixture(t, { laneTempo: {}, mode: 'apply', compilerExcludesLead: true });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /RECOVERY_LIMIT askai-ui-unavailable/);
  assert.match(result.stdout, /RECOVERY_WAIT/);
  assert.equal(read(f.artifact('recovery-plan.run-R1.json')).action, 'wait');
  assert.equal(consegnabile(f), null);
  assert.deepEqual(f.commands(), []);
});

test('F3: un draft Ask AI pubblicato da una persona dopo la lane non e una scritta spenta; uno ancora draft si', { skip: SOLO_LINUX }, t => {
  for (const [status, atteso] of [['published', false], ['draft', true]]) {
    const f = fixture(t, { laneTempo: { rigaDue: { status: 'draft' }, live: [{ id: 'askai-2', name: DIALOGO_APERTO, status }] } });
    f.inspect();
    assert.equal('id' in voceDue(f), atteso, `lista live ${status}`);
  }
});

test('voce Ask AI chiusa e poi pubblicata o cancellata da una persona: non e consegnata, niente link ne scritte', t => {
  for (const [statoAskai, attesa] of [['published', 'protected'], ['assente', 'askai_da_completare']]) {
    const f = fixture(t, { riserva: 'chiusa', statoAskai, exits: { deliver: 1 } }), result = f.run();
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /"action":"deliver_partial"/, statoAskai);
    const [voce] = read(f.artifact('recovery-plan.run-R1.json')).riserva;
    assert.equal(voce.attesa, attesa, statoAskai);
    assert.equal('id' in voce, false, `${statoAskai}: la lista live non lo porta in draft`);
    assert.match(voce.motivo, statoAskai === 'published' ? /pubblicato/ : /non c'e' piu'/, statoAskai);
  }
});
