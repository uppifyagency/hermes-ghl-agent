import { test } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cartelle } from '../src/turno/cartelle.mjs';
import { leggiRegistro, scriviVoce } from '../src/turno/registri.mjs';
import { leggiLock, lockCliente, lockPresenti } from '../src/turno/locks.mjs';
import { liberaLock, tieniLock } from './fixtures/turno-cli/locks.mjs';
import { ATTESE } from '../src/turno/attese.mjs';

import { voci } from './helpers/slack-voci.mjs';
import { AGENT, ENGINE, fixtureConfig, REVIEW_CHANNEL, slackServer, stageAgent, stageEngine, workspace } from './helpers/workspace.mjs';

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';

const PROJECT = resolve(import.meta.dirname, '..');
const MOCKS = join(PROJECT, 'tests', 'fixtures', 'turno-cli');
const SLUG = 'cliente-fixture';
const LOCATION = 'aBcDeFgHiJkLmNoPqRsT';
const OWNER = 'turno-cli-fixture-owner';
const digest = (value) => createHash('sha256').update(value).digest('hex');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

function fixture(t, changes = {}) {
  mkdirSync(join(PROJECT, 'artifacts'), { recursive: true });
  const root = mkdtempSync(join(PROJECT, 'artifacts', '_turno-cli-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  stageAgent(root);
  stageEngine(root);
  const executables = join(root, 'mock-bin');
  mkdirSync(executables);
  for (const tool of ['node', 'rclone', 'git', 'hermes']) {
    cpSync(join(MOCKS, `${tool}-shim.sh`), join(executables, tool));
    chmodSync(join(executables, tool), 0o755);
  }
  const dir = join(root, 'artifacts', SLUG);
  const docs = join(root, 'client-docs', SLUG);
  for (const path of [dir, docs, join(root, 'clients'), join(root, 'specs'), join(dir, 'discovery')]) mkdirSync(path, { recursive: true });
  const document = `# Cliente fixture\n\nLocation ID: ${LOCATION}\n\nConsulente strategico: Jordan Reed\n\nPipeline Acquisizione. Fase Nuovo lead.\n`;
  const markdownSha256 = digest(document);
  const folder = `Cliente fixture - ${LOCATION}`;
  writeFileSync(join(docs, 'documento-operativo.md'), document);
  writeFileSync(join(docs, 'documento-operativo.txt'), document);
  const sourceSha256 = digest(document);
  writeFileSync(join(root, 'clients', `${SLUG}.env`), `GHL_LOCATION_ID=${LOCATION}\nGHL_COMPANY_ID=company-fixture\nGHL_USER_ID=actor-fixture\n`);
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ [LOCATION]: { client: 'Cliente fixture', allowWrite: true } }));
  const spec = { client: 'Cliente fixture', run: 'AI1', source_doc: `client-docs/${SLUG}/documento-operativo.md`, source_sha256: markdownSha256,
    setup: { pipelines: [{ name: 'Acquisizione', stages: ['Nuovo lead'] }], tags: [], custom_fields: [] },
    workflows: [{ name: 'Nuovo lead', trigger: { kind: 'contact_created' }, steps: [{ type: 'add_notes', body: 'Nuovo lead' }] }] };
  const specPath = join(root, 'specs', `${SLUG}.run-AI1.json`);
  writeFileSync(specPath, JSON.stringify(spec, null, 2) + '\n');
  writeFileSync(join(dir, 'intake.json'), JSON.stringify({ schemaVersion: 1, slug: SLUG, locationId: LOCATION, remoteFolder: folder, originalFile: 'originale.txt', sourceSha256, markdownSha256 }));
  writeFileSync(join(dir, 'discovery', 'inventory.json'), JSON.stringify({ stale: true }));
  const state = { schemaVersion: 1, slug: SLUG, owner: OWNER, run: 'AI1', cliente: 'Cliente fixture', utenteServizio: 'actor-fixture', inizio: new Date().toISOString(),
    intake: { locationId: LOCATION, sourceSha256, markdownSha256 }, drive: { cartella: folder, originale: 'originale.txt', impronta: digest('cartella-fixture'), id: 'fixture-folder-id' },
    fasi: { intake: { at: new Date().toISOString() }, identita: { at: new Date().toISOString() }, drive02: { status: 'moved_verified' } } };
  writeFileSync(join(dir, 'turno.json'), JSON.stringify(state));
  tieniLock(root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'spec' });
  for (const entry of changes.inbox ?? []) if (!entry.Path.endsWith('/NOTE.md')) entry.Size = Buffer.byteLength(changes.originalText ?? changes.documentText ?? document);
  writeFileSync(join(root, 'settings.json'), JSON.stringify({ slug: SLUG, locationId: LOCATION, folder, originalFile: 'originale.txt', documentText: document, sourceSha256, markdownSha256, stage: '02-in-corso', ...changes }));
  const slackApi = slackServer(root, t);
  const agentEnv = workspace(root, fixtureConfig({ notify: { review: { kind: 'slack', slack: { channel: REVIEW_CHANNEL, api_base: slackApi } }, alerts: { kind: 'hermes', hermes: { bin: join(executables, 'hermes'), target: 'fixture' } } } }));
  const env = { ...process.env, ...agentEnv, PATH: `${executables}:${process.env.PATH}`, GHL_CRON_OWNER: OWNER, HERMES_SESSION_ID: OWNER,
    GHL_TEST_FIXTURE: root, GHL_TEST_NODE: process.execPath, GHL_TEST_COMMAND_MOCK: join(MOCKS, 'command-mock.mjs'), SLACK_BOT_TOKEN: 'fixture-token' };
  return { root, dir, state, spec, specPath, env,
    saveState: () => writeFileSync(join(dir, 'turno.json'), JSON.stringify(state)),
    commands: () => existsSync(join(root, 'commands.jsonl')) ? readFileSync(join(root, 'commands.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [],
    run: (...args) => spawnSync(process.execPath, ['scripts/turno.mjs', ...args], { cwd: root, env, encoding: 'utf8', timeout: 10000 }),
  };
}

function mutations(f) {
  return f.commands().filter((call) => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs' && call.args.includes('--apply'));
}

for (const originalFile of ['documento', 'documento.txt']) test(`CLI intake realmente converte DOCX chiamato ${originalFile} senza copy ricorsivo`, { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  liberaLock(f.root);
  rmSync(f.dir, { recursive: true, force: true }); mkdirSync(f.dir);
  const docs = join(f.root, 'client-docs', SLUG); rmSync(docs, { recursive: true, force: true }); mkdirSync(docs);
  const bytes = readFileSync(join(PROJECT, 'tests', 'fixtures', 'documents', 'oak-street-bakery.docx'));
  const folder = `Cliente fixture - ${LOCATION}`;
  const settings = json(join(f.root, 'settings.json'));
  settings.driveFolders = { '01-da-implementare': [{ Name: folder, ID: 'new-folder', files: { [originalFile]: { base64: bytes.toString('base64'), id: 'source' } } }], '02-in-corso': [], '03-fatto': [] };
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^SCRIVI_SPEC /m);
  const receipt = json(join(f.dir, 'intake.json'));
  assert.equal(receipt.originalFile, originalFile); assert.equal(receipt.sourceFormat, 'docx');
  assert.deepEqual(readFileSync(join(docs, 'documento-operativo.docx')), bytes);
  assert.equal(f.commands().some(call => call.tool === 'rclone' && call.args[0] === 'copy'), false);
  assert.deepEqual(mutations(f), []);
});

for (const [failure, title, retry] of [
  ['backend: i/o timeout', 'lettura sorgente temporaneamente indisponibile', true],
  ['googleapi: Error 401: Unauthorized', 'lettura sorgente fallita', false],
  ['backend: unexpected failure', 'lettura sorgente fallita', false],
]) test(`CLI lettura sorgente distingue ${failure} dal formato del documento`, { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  liberaLock(f.root);
  rmSync(f.dir, { recursive: true, force: true }); mkdirSync(f.dir);
  const folder = `Cliente fixture - ${LOCATION}`;
  const settings = json(join(f.root, 'settings.json'));
  settings.sourceReadFailure = failure;
  settings.driveFolders = {
    '01-da-implementare': [{ Name: folder, ID: 'new-folder', files: { 'documento.txt': { text: settings.documentText, id: 'source' } } }],
    '02-in-corso': [], '03-fatto': [],
  };
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, new RegExp(`BLOCCATO ${title}`));
  assert.doesNotMatch(result.stdout, /BLOCCATO documento illeggibile|SCRIVI_SPEC/);
  const row = Object.values(leggiRegistro(join(f.root, 'artifacts', 'turni', 'segnalate'), join(f.root, 'artifacts', 'turni', 'segnalate.json')))
    .find(record => record.cartella === folder);
  assert.equal(Boolean(row.riprovaDopo), retry);
  assert.equal(existsSync(join(f.dir, 'turno.json')), false);
  assert.deepEqual(mutations(f), []);
  if (retry) assert.equal(f.commands().some(call => call.tool === 'hermes'), false, 'il transitorio non manda un allarme definitivo');
});

const segnalata = (f, titolo) => Object.values(leggiRegistro(join(f.root, 'artifacts', 'turni', 'segnalate'), join(f.root, 'artifacts', 'turni', 'segnalate.json')))
  .find((record) => record.titolo === titolo);

test('CLI prepara: un inventario che i dati della location rendono inutilizzabile aspetta una persona, non la rete', { skip: SOLO_LINUX }, (t) => {
  const voci = [{ id: 'a1', name: 'Budget', model: 'contact' }, { id: 'b2', name: 'budget', model: 'contact' }];
  const motivo = 'customFields contact con nome duplicato "budget": risoluzione ambigua';
  const f = fixture(t, { discoverExit: 1, discoverOutput: `[discover] avvio\nINVENTARIO_INUTILIZZABILE ${JSON.stringify({ collezione: 'customFields', motivo, voci })}\nError: ${motivo}, mi fermo` });
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^BLOCCATO inventario inutilizzabile$/m);
  assert.equal(segnalata(f, 'inventario inutilizzabile').riprovaDopo, undefined, 'nessun ritento automatico: ritentare non cambia i dati');
  const bloccato = readFileSync(join(f.dir, 'BLOCCATO.md'), 'utf8');
  assert.ok(bloccato.includes(motivo), bloccato);
  assert.match(bloccato, /contact "Budget" \(id a1\)/);
  assert.match(bloccato, /contact "budget" \(id b2\)/);
  assert.doesNotMatch(bloccato, /sessione o rete/);
  assert.equal(json(join(f.dir, 'turno.json')).esito.bloccato, 'inventario inutilizzabile');
  assert.equal(f.commands().some((call) => call.args.includes('author-packet')), false);
  assert.deepEqual(mutations(f), []);
});

test('CLI prepara: un marcatore illeggibile resta transitorio e il referto porta la riga Error', { skip: SOLO_LINUX }, (t) => {
  const stack = Array.from({ length: 10 }, (_, i) => `    at grab (file:///src/ghl/discover.mjs:${120 + i}:15)`).join('\n');
  const f = fixture(t, { discoverExit: 1, discoverOutput: `INVENTARIO_INUTILIZZABILE {"collezione":\nError: lettura "users" fallita (503) dopo 2 tentativi.\n${stack}` });
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^BLOCCATO inventario$/m);
  assert.ok(segnalata(f, 'inventario').riprovaDopo, 'il transitorio si ritenta da solo');
  assert.match(readFileSync(join(f.dir, 'BLOCCATO.md'), 'utf8'), /^- Error: lettura "users" fallita \(503\) dopo 2 tentativi\.$/m);
});

test('CLI prepara non accetta inventory vecchio quando discover fallisce', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t, { discoverExit: 1 });
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /BLOCCATO inventario/);
  assert.doesNotMatch(result.stdout, /SCRIVI_SPEC/);
  assert.equal(f.commands().some((call) => call.args.includes('author-packet')), false);
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(lockPresenti(f.root), []);
  assert.equal(f.commands().some(call => call.tool === 'hermes'), false);
  assert.match(json(join(f.dir, 'turno.json')).esito.alert, /rimandato.*fallimento definitivo/);
  assert.ok(existsSync(join(f.dir, 'BLOCCATO.md')));
  assert.ok(existsSync(join(f.dir, `referto.${OWNER}.md`)));
});

test('CLI prepara restituisce il pacchetto solo dopo inventario riuscito', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t);
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^SCRIVI_SPEC /m);
  assert.equal(json(join(f.dir, 'turno.json')).fasi.inventario.discoverExit, 0);
  assert.deepEqual(mutations(f), []);
});

test('CLI and worker retry-author open four new attempts on a legacy record, ignoring the old policy chain', { skip: SOLO_LINUX }, async t => {
  const f = fixture(t);
  f.state.author = { attempts: 5, status: 'failed', error: 'fifth failed' };
  f.state.authorHistory = [{ attempts: 1 }, { attempts: 2 }, { attempts: 3 }, { attempts: 4 }];
  f.state.authorProgressRecovery = { policy: 'source-bound-author-progress-v1', previousAttempts: 2, maxAttempts: 4, evidence: {} };
  f.state.authorRecovery = { policy: 'attese-author-auto-v1', previousAttempts: 4, status: 'consumed', at: 'auto-time' };
  f.saveState();
  const { AUTHOR_REFERENCE_FILES } = await import('../../engine/src/author/authoring.mjs');
  const { authorAndReview } = await import('../src/turno/runtime.mjs');
  const { runTurnoWorker } = await import('../scripts/turno-worker.mjs');
  for (const ref of AUTHOR_REFERENCE_FILES) {
    const destination = join(f.root, ref.path);
    mkdirSync(resolve(destination, '..'), { recursive: true });
    cpSync(join(ENGINE, ref.path), destination);
  }
  f.env.GHL_CRON_WORKER_PID = String(process.pid);
  let writers = 0;
  const worker = await runTurnoWorker({ root: f.root, owner: OWNER, env: f.env, resumeClient: SLUG, retryAuthor: true, author: authorAndReview,
    execute: async (_command, args) => {
      if (args[0].endsWith('/scripts/turno.mjs') && args.includes('riprendi')) {
        const run = f.run(...args.slice(1));
        return { code: run.status, output: run.stdout, timedOut: false };
      }
      assert.ok(args.includes('--access-log'), 'no CRM or review invocation');
      writers++;
      assert.equal(json(join(f.dir, 'turno.json')).author.attempts, 5 + writers, 'reservation persisted before execute');
      return { code: 1, timedOut: false, elapsedMs: 1 };
    } });
  assert.equal(worker.status, 'failed', worker.error);
  assert.equal(writers, 4, worker.error);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.author.attempts, 9);
  assert.deepEqual(after.authorWindows.map(row => [row.base, row.reason, row.owner]), [[5, '--retry-author', OWNER]]);
  assert.deepEqual(after.authorHistory.slice(0, 4), f.state.authorHistory);
  assert.deepEqual(mutations(f), []);
});

test('CLI riprendi autore conserva storia, rigenera inventario e packet, apre una sola finestra finche non si esaurisce', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t);
  f.state.author = { attempts: 4, status: 'failed', error: 'autore scaduto dopo 242 secondi' };
  f.state.esito = { errore: f.state.author.error };
  f.saveState();
  const implicit = f.run('riprendi', '--client', SLUG);
  assert.equal(implicit.status, 2);
  assert.match(implicit.stdout, /^RIPRESA_RIFIUTATA /m);
  assert.match(implicit.stdout, /retry-author/);
  const first = f.run('riprendi', '--client', SLUG, '--retry-author');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^SCRIVI_SPEC /m);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.author.attempts, 4);
  assert.equal(after.authorWindows.length, 1);
  assert.equal(after.authorWindows[0].base, 4);
  assert.equal(after.fasi.inventario.discoverExit, 0);
  assert.equal(after.esito, undefined);
  assert.deepEqual(mutations(f), []);
  const repeat = f.run('riprendi', '--client', SLUG, '--retry-author');
  assert.equal(repeat.status, 2);
  assert.match(repeat.stdout, /^RIPRESA_RIFIUTATA .*finestra nuova/);
  assert.deepEqual(json(join(f.dir, 'turno.json')).authorWindows, after.authorWindows);
});

test('CLI implementa usa il preflight offline e non una dry-run di rete', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t, { authorCheckExit: 1 });
  const result = f.run('implementa', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /SPEC_ERRATO/);
  const commands = f.commands().filter((call) => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs');
  assert.deepEqual(commands.map((call) => call.args[1]), ['author-check']);
  assert.deepEqual(mutations(f), []);
});

test('CLI implementa non avvia apply senza review semantica indipendente', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t);
  const result = f.run('implementa', '--client', SLUG, '--foreground');
  assert.match(result.stdout, /review semantica indipendente assente/);
  assert.equal(result.status, 1);
  assert.deepEqual(mutations(f), []);
});

test('CLI prosegui diretto non aggira la review semantica prima di apply', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t);
  f.state.fasi.spec = { workflow: 1 };
  f.saveState();
  const result = f.run('prosegui', '--client', SLUG);
  const after = json(join(f.dir, 'turno.json'));
  assert.match(result.stdout + JSON.stringify(after.esito), /review semantica/);
  assert.deepEqual(mutations(f), []);
});

test('the interrupted-turn report names the command that the state accepts', { skip: SOLO_LINUX }, (t) => {
  const beforeApply = fixture(t);
  beforeApply.state.fasi.spec = { workflow: 1 };
  beforeApply.saveState();
  beforeApply.run('prosegui', '--client', SLUG);
  const resumable = readFileSync(join(beforeApply.dir, 'referto.turno-AI1.md'), 'utf8');
  assert.match(resumable, /node agent\/scripts\/turno\.mjs riprendi --client cliente-fixture/);

  const incompleteApply = fixture(t);
  incompleteApply.state.fasi.spec = { workflow: 1 };
  incompleteApply.state.fasi.apply = { exit: 1 };
  incompleteApply.saveState();
  incompleteApply.run('prosegui', '--client', SLUG);
  const forced = readFileSync(join(incompleteApply.dir, 'referto.turno-AI1.md'), 'utf8');
  assert.match(forced, /touch artifacts\/cliente-fixture\/recovery-force/);
  assert.doesNotMatch(forced, /riprendi --client/);
});

test('riprendi refuses an apply that the manifest does not prove, before any command', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t);
  f.state.fasi.spec = { workflow: 1 };
  f.state.fasi.apply = { exit: 1 };
  f.saveState();
  const result = f.run('riprendi', '--client', SLUG);
  assert.equal(result.status, 2);
  assert.match(result.stdout, /^RIPRESA_RIFIUTATA apply incompleto: rivedi gli artifact/m);
  assert.doesNotMatch(result.stdout, /^GUASTO /m);
  assert.deepEqual(f.commands().filter((call) => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs'), []);
  assert.deepEqual(json(join(f.dir, 'turno.json')).fasi.apply, { exit: 1 });
});

test('CLI implementa respinge review approved con una discrepanza bloccante', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t);
  const reviewPath = join(f.dir, 'semantic-review.json');
  const specSha256 = digest(readFileSync(f.specPath));
  f.state.author = { status: 'approved', specSha256, reviewPath };
  writeFileSync(reviewPath, JSON.stringify({ approved: true, specSha256, issues: [{ severity: 'blocking', reason: 'Workflow inventato', sourceLines: '1-3' }] }));
  f.saveState();
  const result = f.run('implementa', '--client', SLUG, '--foreground');
  assert.match(result.stdout, /review semantica/);
  assert.equal(result.status, 1);
  assert.deepEqual(mutations(f), []);
});

async function appliedFixture(t, { legacyVerify = true, run = 'AI1' } = {}) {
  const f = fixture(t);
  if (run !== 'AI1') {
    f.spec.run = run; f.state.run = run;
    f.specPath = join(f.root, 'specs', `${SLUG}.run-${run}.json`);
    writeFileSync(f.specPath, JSON.stringify(f.spec));
  }
  const { initializeManifest, recordPhase, loadManifest, sha256File } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  const init = initializeManifest({ root: f.root, artifactsDir: f.dir, client: SLUG, location: LOCATION, run, specPath: f.specPath, spec: f.spec, workflowNames: [`[${run}] Nuovo lead`] });
  init.manifest.companyId = 'company-fixture';
  writeFileSync(init.file, JSON.stringify(init.manifest));
  const writePhase = (phase, name, data, extra = {}) => {
    const file = join(f.dir, name);
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    recordPhase({ root: f.root, manifestFilePath: init.file, phase, artifactFile: file, status: 'passed', extra });
  };
  writePhase('identity', `identity.run-${run}.json`, { status: 'PASS', manifestId: init.manifest.manifestId, client: SLUG, locationId: LOCATION, companyId: 'company-fixture', actorId: 'actor-fixture' }, { manifestId: init.manifest.manifestId, companyId: 'company-fixture', actorId: 'actor-fixture' });
  writePhase('setup', `setup.run-${run}.json`, { created: [] });
  writePhase('plan', `plan.run-${run}.json`, { plan: [{ name: `[${run}] Nuovo lead` }] });
  writePhase('apply', `applied.run-${run}.json`, [{ id: 'wf-fixture', name: `[${run}] Nuovo lead`, ok: true }]);
  let manifest = loadManifest(init.file);
  const bound = { planSha256: manifest.phases.plan.evidence.sha256, appliedSha256: manifest.phases.apply.evidence.sha256 };
  writePhase('review', `review.run-${run}.json`, bound);
  if (!legacyVerify) {
    const fresh = loadManifest(init.file);
    delete fresh.phases.verify;
    writeFileSync(init.file, JSON.stringify(fresh));
  } else {
    const verifyFile = join(f.dir, `verify.run-${run}.json`);
    writeFileSync(verifyFile, JSON.stringify({ ...bound, esito: 'passed' }));
    const legacy = loadManifest(init.file);
    legacy.phases.verify = { status: 'passed', recordedAt: new Date().toISOString(),
      evidence: { path: `artifacts/${SLUG}/verify.run-${run}.json`, present: true, sha256: sha256File(verifyFile) } };
    writeFileSync(init.file, JSON.stringify(legacy));
  }
  const delivery = '# Consegna Cliente fixture\n\n## Stato: 1/1 conformi al piano e validi per GHL\n\n## Workflow\n\n| # | Nome |\n|---|---|\n| 1 | Nuovo lead |\n';
  writePhase('delivery', `delivery.run-${run}.md`, delivery);
  manifest = loadManifest(init.file);
  f.state.fasi.spec = { workflow: 1 };
  f.state.fasi.apply = { exit: 0 };
  f.state.fasi.commit = { esito: 'fixture-commit' };
  f.state.author = { status: 'approved', specSha256: sha256File(f.specPath), reviewPath: join(f.dir, 'semantic-review.json') };
  writeFileSync(f.state.author.reviewPath, JSON.stringify({ approved: true, specSha256: f.state.author.specSha256, issues: [] }));
  f.saveState();
  return f;
}

const ASKAI_RESERVE = {
  name: '[AI1] R01 Raccolta recensioni',
  source_section: 'Righe 1-2',
  reason: 'capability non governata dal compilatore',
  prompt: 'Crea il workflow della riserva Ask AI',
};

const CLEAN_WITH_RESERVE = '# Consegna Cliente fixture\n\n## Stato: 2/2 conformi al piano e validi per GHL\n\n## Workflow\n\n| # | Nome |\n|---|---|\n| 1 | Nuovo lead |\n| 2 | R01 Raccolta recensioni |\n';

async function deliveryCountFixture(t, { reserve = false, delivery = CLEAN_WITH_RESERVE } = {}) {
  const f = await appliedFixture(t);
  const manifestPath = join(f.dir, 'run-manifest.run-AI1.json');
  const { recordPhase } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  if (reserve) {
    f.spec.askai_reserve = [ASKAI_RESERVE];
    writeFileSync(f.specPath, JSON.stringify(f.spec));
    const manifest = json(manifestPath);
    manifest.specSha256 = digest(readFileSync(f.specPath));
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(f.dir, 'askai-reserve.run-AI1.json'), JSON.stringify({
      schemaVersion: 1, client: SLUG, locationId: LOCATION, run: 'AI1', reserveRun: 'AI1R',
      specSha256: manifest.specSha256, status: 'attempted', items: [ASKAI_RESERVE],
    }));
    writeFileSync(join(f.dir, 'applied.run-AI1R.json'), JSON.stringify({
      client: SLUG, run: 'AI1R', generatore: 'ask-ai', workflows: [{
        nomeRichiesto: ASKAI_RESERVE.name, esito: 'ok', ok: true, id: 'askai-workflow', steps: 4, tentativi: 1,
      }],
    }));
    f.state.author.specSha256 = manifest.specSha256;
    f.saveState();
  }
  const deliveryFile = join(f.dir, 'delivery.run-AI1.md');
  writeFileSync(deliveryFile, delivery);
  recordPhase({ root: f.root, manifestFilePath: manifestPath, phase: 'delivery', artifactFile: deliveryFile, status: 'passed' });
  return f;
}

test('il tick chiude una consegna pulita con una voce Ask AI chiusa e provata nella riserva', { skip: SOLO_LINUX }, async t => {
  const f = await deliveryCountFixture(t, { reserve: true });
  const result = f.run('riconcilia', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.esito?.pulito, true, JSON.stringify(after.esito));
  assert.equal(after.worker.status, 'completed', JSON.stringify(after));
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
  assert.match(after.esito.stato, /2\/2 conformi al piano e validi per GHL/);
});

test('il conteggio spec-only N/N resta una consegna completata', { skip: SOLO_LINUX }, async t => {
  const f = await deliveryCountFixture(t, { delivery: '# Consegna Cliente fixture\n\n## Stato: 1/1 conformi al piano e validi per GHL\n\n## Workflow\n\n| # | Nome |\n|---|---|\n| 1 | Nuovo lead |\n' });
  const result = f.run('riconcilia', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.esito?.pulito, true, JSON.stringify(after.esito));
  assert.equal(after.worker.status, 'completed');
});

test('un numero piu grande senza una riserva Ask AI chiusa e provata non basta', { skip: SOLO_LINUX }, async t => {
  const f = await deliveryCountFixture(t);
  const result = f.run('riconcilia', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.notEqual(after.esito?.pulito, true, JSON.stringify(after.esito));
  assert.notEqual(after.worker.status, 'completed');
  assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
});

test('an interrupted turn whose apply proof cannot be read names the cause and the recovery-force way out', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  f.state.fasi.apply = { exit: 1 };
  f.saveState();
  rmSync(f.specPath);
  f.run('prosegui', '--client', SLUG);
  const report = readFileSync(join(f.dir, 'referto.turno-AI1.md'), 'utf8');
  assert.match(report, /prova dell'apply illeggibile \(ENOENT[^)]*cliente-fixture\.run-AI1\.json'\), riprendi la rifiuta/);
  assert.match(report, /touch artifacts\/cliente-fixture\/recovery-force/);
  assert.doesNotMatch(report, /riprendi --client/);
  assert.deepEqual(mutations(f), []);
});

test('a commit the hook refuses records the hook verdict, not its first line', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  delete f.state.fasi.commit;
  f.saveState();
  const settings = json(join(f.root, 'settings.json'));
  settings.commitRifiutato = 'not ok 12 - un test\n\u2717 npm test rosso: il commit si ferma qui.';
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  f.run('riprendi', '--client', SLUG, '--foreground');
  assert.equal(json(join(f.dir, 'turno.json')).fasi.commit?.esito, 'non fatto: \u2717 npm test rosso: il commit si ferma qui.');
});

// La presa in carico registra il binding in locations.allow.json (resolve-client
// --authorize-intake): senza il commit della consegna resta sporco nel checkout del cron.
test('the delivery commit carries spec, client document and the allowlist binding', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  delete f.state.fasi.commit;
  f.saveState();
  f.run('riprendi', '--client', SLUG, '--foreground');
  const commit = f.commands().find(c => c.tool === 'git' && c.args[0] === 'commit');
  assert.ok(commit, 'a delivery commit');
  const paths = commit.args.slice(commit.args.indexOf('--') + 1);
  assert.deepEqual(paths, [`specs/${SLUG}.run-AI1.json`, `client-docs/${SLUG}/`, 'locations.allow.json']);
  assert.equal(commit.commitConsegna, '1', 'il hook riconosce il commit della consegna da GHL_COMMIT_CONSEGNA');
  assert.equal(f.commands().find(c => c.tool === 'git' && c.args[0] === 'add').commitConsegna, undefined);
});

test('la fase commit registra durate separate per prova Drive, add e commit con hook', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  delete f.state.fasi.commit;
  f.saveState();
  f.run('riprendi', '--client', SLUG, '--foreground');
  const file = join(f.dir, 'timings.jsonl');
  const righe = (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : []).filter(Boolean).map((r) => JSON.parse(r))
    .filter((r) => String(r.phase).startsWith('commit:'));
  assert.deepEqual(righe.map((r) => r.phase), ['commit:prova-drive', 'commit:git-add', 'commit:git-commit']);
  for (const r of righe) assert.ok(Number.isFinite(r.elapsedMs) && r.elapsedMs >= 0, `${r.phase} senza elapsedMs`);
  assert.deepEqual(righe.map((r) => r.code), [0, 0, 0]);
});

test('la fase CLI ruota il timing globale senza ruotare quello del cliente', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  const tempi = join(f.root, 'artifacts', 'turni', 'timings.jsonl');
  mkdirSync(join(f.root, 'artifacts', 'turni'), { recursive: true });
  writeFileSync(tempi, (JSON.stringify({ phase: 'vecchio', padding: 'x'.repeat(1000) }) + '\n').repeat(1100));
  const clientTiming = join(f.dir, 'timings.jsonl');
  const previous = (JSON.stringify({ command: 'vecchio', padding: 'x'.repeat(1000) }) + '\n').repeat(1100);
  writeFileSync(clientTiming, previous);
  const result = f.run('riprendi', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(statSync(tempi).size <= 1024 * 1024);
  assert.ok(readFileSync(tempi, 'utf8').trim().split('\n').map(JSON.parse).some(r => r.slug === SLUG));
  assert.ok(readFileSync(clientTiming, 'utf8').startsWith(previous));
  assert.equal(existsSync(`${clientTiming}.1`), false);
});

test('prepara limita il timing globale e mantiene le durate del giro corrente', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  const tempi = join(f.root, 'artifacts', 'turni', 'timings.jsonl');
  const max = 1024 * 1024;
  const old = JSON.stringify({ at: '2020-01-01T00:00:00.000Z', phase: 'vecchio', padding: 'è'.repeat(1000) }) + '\n';
  writeFileSync(tempi, old.repeat(Math.ceil(max * 3 / Buffer.byteLength(old))));
  const result = f.tick();
  assert.match(result.stdout, /^SILENZIO /m);
  assert.ok(statSync(tempi).size <= max, 'timing corrente oltre 1 MiB');
  assert.ok(statSync(`${tempi}.1`).size <= max, 'archivio oltre 1 MiB');
  const records = readFileSync(tempi, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(records.some(r => r.phase === 'scan:indice'));
  assert.ok(records.every(r => r.phase !== 'vecchio'));
});

test('una durata che non si puo scrivere non ferma la fase commit', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  delete f.state.fasi.commit;
  f.saveState();
  const tempi = join(f.dir, 'timings.jsonl');
  rmSync(tempi, { force: true });
  mkdirSync(tempi);
  const result = f.run('riprendi', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(json(join(f.dir, 'turno.json')).fasi.commit, 'la fase commit e chiusa');
});

test('CLI riprendi con apply provata consegna e notifica senza riscrivere CRM o inviare avvisi', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  const result = f.run('riprendi', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.esito?.pulito, true, JSON.stringify(after.esito));
  assert.deepEqual(mutations(f), []);
  assert.equal(f.commands().some((call) => call.tool === 'hermes'), false);
  assert.equal(f.commands().filter((call) => call.tool === 'slack' && call.name === 'chat.postMessage').length, 2);
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
  const uploads = json(join(f.root, 'settings.json')).uploads;
  assert.equal(uploads.length, 2);
  const pdf = uploads.find(upload => /\/modulo-revisione\.run-AI1-[a-f0-9]{12}\.pdf$/.test(upload.remote));
  assert.ok(pdf, 'modulo PDF presente nella cartella');
  const nome = pdf.remote.split('/').pop();
  const ricevuta = after.moduliRevisione[nome];
  assert.equal(ricevuta.id, pdf.id);
  const bytes = Buffer.from(pdf.base64, 'base64');
  assert.equal(ricevuta.sha256, digest(bytes));
  for (const post of slackPosts(f)) {
    assert.ok(post.args.text.includes('https://drive.google.com/file/d/' + pdf.id + '/view'));
    assert.ok(post.args.text.includes('https://drive.google.com/file/d/' + after.reviewFileId + '/view'));
  }
  const compilato = await PDFDocument.load(bytes);
  compilato.getForm().getTextField('note').setText('Verificata la fase Nuovo lead');
  pdf.base64 = Buffer.from(await compilato.save()).toString('base64');
  impostazioni(f, { uploads });
  assert.match(uploads[0].remote, /delivery\.run-AI1\.md$/);
  const again = f.run('riprendi', '--client', SLUG, '--foreground');
  assert.equal(again.status, 0, again.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).esito?.pulito, true);
  assert.deepEqual(mutations(f), []);
  assert.equal(f.commands().some((call) => call.tool === 'hermes'), false);
  assert.equal(f.commands().filter((call) => call.tool === 'slack' && call.name === 'chat.postMessage').length, 2);
  const salvati = json(join(f.root, 'settings.json')).uploads;
  assert.equal(salvati.length, 2);
  assert.equal(salvati.find(upload => upload.id === pdf.id).base64, pdf.base64);
  assert.equal(f.commands().filter(call => call.tool === 'rclone' && call.args[0] === 'copyto' && call.args.includes(pdf.file)).length, 1);
});

test('CLI riprendi promuove in 03 una run il cui manifest non ha mai avuto la fase verify', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t, { legacyVerify: false });
  const result = f.run('riprendi', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).esito?.pulito, true, JSON.stringify(json(join(f.dir, 'turno.json')).esito));
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
  assert.deepEqual(mutations(f), []);
});

test('CLI riprendi non riscrive CRM quando la prova apply è stata alterata', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  writeFileSync(join(f.dir, 'applied.run-AI1.json'), JSON.stringify([{ id: 'altro-workflow', ok: true }]));
  const result = f.run('riprendi', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.match(after.esito?.errore || '', /apply registrato senza prove valide/);
  assert.deepEqual(mutations(f), []);
});

test('02 recovery chooses handoff and does not author or apply again', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  f.state.esito = { pulito: false };
  f.state.worker = { status: 'completed', implementationRequested: true };
  f.saveState();
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA /m);
  assert.doesNotMatch(prepared.stdout, /SCRIVI_SPEC/);
  const finished = f.run('riconcilia', '--client', SLUG, '--foreground');
  assert.equal(finished.status, 0, finished.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'completed');
  assert.equal(after.reviewFileId, 'fixture-review-file');
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
  assert.deepEqual(mutations(f), []);
  const posts = f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');
  assert.deepEqual(posts.map(post => post.args.channel), ['CREVIEWERS1', 'DTEST']);
  assert.ok(posts.every(post => post.args.text.includes('https://drive.google.com/file/d/fixture-review-file/view')));
});

test('missing recipient delivers report to channel but keeps client in 02', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  const settings = json(join(f.root, 'settings.json')); settings.missingRecipient = true;
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  const finished = f.run('riconcilia', '--client', SLUG);
  assert.equal(finished.status, 0, finished.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'awaiting_recipient');
  assert.equal(after.reviewFileId, 'fixture-review-file');
  assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
  assert.deepEqual(mutations(f), []);
});

// Il primo giro carica il referto in 02 senza tecnico; al secondo il tecnico si risolve e la nota del destinatario cambia.
async function refertoCaricatoSenzaTecnico(t) {
  const f = await appliedFixture(t);
  impostazioni(f, { missingRecipient: true });
  assert.equal(f.run('riconcilia', '--client', SLUG).status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'awaiting_recipient');
  impostazioni(f, { missingRecipient: false });
  return f;
}

test('CONS-1: la nota del destinatario cambiata non sovrascrive il referto corretto dal revisore in 02, nemmeno al giro dopo', { skip: SOLO_LINUX }, async t => {
  const f = await refertoCaricatoSenzaTecnico(t);
  const uploads = json(join(f.root, 'settings.json')).uploads;
  uploads[0].text += '\nCorrezione del revisore.\n';
  impostazioni(f, { uploads });
  for (const giro of ['primo', 'secondo']) {
    tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
    f.run('riconcilia', '--client', SLUG);
    assert.equal(json(join(f.root, 'settings.json')).uploads[0].text, uploads[0].text, `${giro} giro: la correzione del revisore resta su Drive`);
    assert.match(json(join(f.dir, 'turno.json')).esito.errore ?? '', /diverso dall'ultimo caricamento/);
    assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
  }
  assert.deepEqual(mutations(f), []);
});

test('CONS-1: senza modifiche su Drive la nota del destinatario cambiata ricarica il referto', { skip: SOLO_LINUX }, async t => {
  const f = await refertoCaricatoSenzaTecnico(t);
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  assert.equal(f.run('riconcilia', '--client', SLUG).status, 0);
  const locale = readFileSync(join(f.dir, 'delivery.run-AI1.md'), 'utf8');
  assert.match(locale, /Jordan Reed \(U123\)/);
  assert.equal(json(join(f.root, 'settings.json')).uploads[0].text, locale);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.fasi.consegna.sha256, digest(locale));
  assert.equal(after.esito.errore, undefined);
});

test('CONS-1: un ricaricamento fallito non fa perdere la ricevuta, e il giro dopo non copre la correzione del revisore', { skip: SOLO_LINUX }, async t => {
  const f = await refertoCaricatoSenzaTecnico(t);
  const shim = join(f.root, 'mock-bin', 'rclone');
  const originale = readFileSync(shim, 'utf8');
  writeFileSync(shim, originale.replace('\n', '\nif [ "$1" = copyto ]; then exit 17; fi\n'));
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  f.run('riconcilia', '--client', SLUG);
  writeFileSync(shim, originale);
  assert.ok(json(join(f.dir, 'turno.json')).fasi.consegna?.sha256, 'la ricevuta del caricamento provato resta nel checkpoint');
  const uploads = json(join(f.root, 'settings.json')).uploads;
  uploads[0].text += '\nCorrezione del revisore.\n';
  impostazioni(f, { uploads });
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  f.run('riconcilia', '--client', SLUG);
  assert.equal(json(join(f.root, 'settings.json')).uploads[0].text, uploads[0].text);
  assert.match(json(join(f.dir, 'turno.json')).esito.errore ?? '', /diverso dall'ultimo caricamento/);
});

test('CONS-4: il referto completo diverso su Drive ferma la sola consegna con un codice suo, e riparte quando il file viene tolto', { skip: SOLO_LINUX }, async t => {
  const f = await refertoCaricatoSenzaTecnico(t);
  const settingsFile = join(f.root, 'settings.json');
  const uploads = json(settingsFile).uploads;
  uploads[0].text += '\nCorrezione del revisore.\n';
  impostazioni(f, { uploads });
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  assert.equal(f.run('riconcilia', '--client', SLUG).status, 1);
  const fermo = json(join(f.dir, 'turno.json'));
  assert.equal(fermo.esito.codice, 'referto_diverso_su_drive');
  assert.equal(fermo.worker.status, 'blocked');
  assert.match(readFileSync(join(f.dir, 'referto.turno-AI1.md'), 'utf8'), /cancella il file dalla cartella/);
  const primaDelTick = f.commands().length;
  assert.match(f.run('prepara', '--client', SLUG).stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m, 'il tick ritenta la sola consegna, non la recovery');
  impostazioni(f, { uploads: json(settingsFile).uploads.filter(u => !u.remote.endsWith('/delivery.run-AI1.md')) });
  const ripresa = f.run('riconcilia', '--client', SLUG);
  assert.equal(ripresa.status, 0, ripresa.stderr + JSON.stringify(json(join(f.dir, 'turno.json')).esito));
  const dopo = json(join(f.dir, 'turno.json'));
  assert.equal(dopo.esito.errore, undefined);
  assert.equal(dopo.esito.codice, undefined);
  assert.equal(json(settingsFile).uploads.find(u => u.remote.endsWith('/delivery.run-AI1.md')).text, readFileSync(join(f.dir, 'delivery.run-AI1.md'), 'utf8'));
  assert.equal(f.commands().slice(primaDelTick).some(c => c.tool === 'node' && /recover/.test(c.args.join(' '))), false);
  assert.deepEqual(mutations(f), []);
});

const commitDiConsegna = f => f.commands().filter(c => c.tool === 'git' && c.args[0] === 'commit');

test('CONS-2: la riconciliazione che chiude una consegna completa committa spec, documento cliente e allowlist', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  delete f.state.fasi.commit;
  f.saveState();
  assert.equal(f.run('riconcilia', '--client', SLUG, '--foreground').status, 0);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'completed');
  assert.equal(after.fasi.commit?.esito, 'fixture-commit');
  const commits = commitDiConsegna(f);
  assert.equal(commits.length, 1);
  assert.deepEqual(commits[0].args.slice(commits[0].args.indexOf('--') + 1), [`specs/${SLUG}.run-AI1.json`, `client-docs/${SLUG}/`, 'locations.allow.json']);
});

test('CONS-2: una run gia in 03 senza commit, riconciliata dal tick, committa una volta sola', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  const turno = join(f.dir, 'turno.json');
  const chiusa = json(turno);
  delete chiusa.fasi.commit;
  writeFileSync(turno, JSON.stringify(chiusa));
  f.editDrive(s => { s.notes = 'Nota aggiunta dopo la consegna.\n'; });
  assert.match(f.tick().stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
  assert.equal(f.run('riconcilia', '--client', SLUG, '--foreground').status, 0);
  assert.equal(json(turno).worker.status, 'completed');
  assert.equal(json(turno).fasi.commit?.esito, 'fixture-commit');
  assert.equal(commitDiConsegna(f).length, 1);
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  assert.equal(f.run('riconcilia', '--client', SLUG, '--foreground').status, 0);
  assert.equal(commitDiConsegna(f).length, 1, 'il secondo giro trova la fase commit registrata');
});

test('partial apply yields blocked review with actual ID, never another CRM write', { skip: SOLO_LINUX }, async t => {
  const f = await failedSetupFixture(t);
  const finished = f.run('riconcilia', '--client', SLUG);
  assert.equal(finished.status, 0, finished.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'blocked');
  assert.equal(after.reviewFileId, 'fixture-review-file');
  const settings = json(join(f.root, 'settings.json'));
  assert.equal(settings.stage, '02-in-corso');
  assert.match(settings.uploads[0].remote, /review\.run-AI1\.md$/);
  assert.match(settings.uploads[0].text, /BLOCCATO/);
  assert.deepEqual(mutations(f), []);
});

test('fallback review is materialized locally before upload when its recipient section is unchanged', { skip: SOLO_LINUX }, async t => {
  const f = await failedSetupFixture(t);
  const report = join(f.dir, 'delivery.run-AI1.md');
  const recipient = 'consulente strategico: Jordan Reed (U123). Notifica nel canale delivery e nel DM autorizzato.';
  writeFileSync(report, `# Referto precedente\n\n## Stato: BLOCCATO, completamento non verificato\n\n## Destinatario della review\n\n${recipient}\n`);
  const result = f.run('riconcilia', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  const review = join(f.dir, 'review.run-AI1.md');
  assert.equal(existsSync(review), true);
  const state = json(join(f.dir, 'turno.json'));
  assert.equal(state.worker.status, 'blocked');
  const upload = f.commands().find(call => call.tool === 'rclone' && call.args[0] === 'copyto' && call.args[2].endsWith('/review.run-AI1.md'));
  assert.ok(upload, JSON.stringify(f.commands()));
  assert.equal(json(join(f.root, 'settings.json')).uploads[0].text, readFileSync(review, 'utf8'));
  assert.deepEqual(mutations(f), []);
});

test('the same BLOCCATO review on the same Drive file notifies Slack once, a new status notifies again', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  const posts = () => f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');
  const log = join(f.dir, 'implement.log');
  const holdLock = () => tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  appendFileSync(log, 'tentativo 1\n');
  const first = f.run('riconcilia', '--client', SLUG);
  assert.equal(first.status, 0, first.stderr);
  const blocked = json(join(f.dir, 'turno.json'));
  assert.match(blocked.esito.stato, /BLOCCATO, completamento non verificato/);
  assert.equal(posts().length, 2);
  const review = readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8');

  appendFileSync(log, 'tentativo 2\n');
  holdLock();
  const second = f.run('riconcilia', '--client', SLUG);
  assert.equal(second.status, 0, second.stderr);
  const again = json(join(f.dir, 'turno.json'));
  assert.notEqual(readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'), review, 'the review text changed between the two passes');
  assert.equal(again.esito.stato, blocked.esito.stato);
  assert.equal(again.reviewFileId, blocked.reviewFileId);
  assert.equal(posts().length, 2, 'same status and same Drive file: no new Slack message');
  assert.equal(again.slackDelivery.key, blocked.slackDelivery.key);
  assert.equal(again.slackHistory, undefined);

  holdLock();
  const partial = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(partial.status, 0, partial.stderr);
  const delivered = json(join(f.dir, 'turno.json'));
  assert.match(delivered.esito.stato, /CONSEGNATO PARZIALE, 1\/2/);
  assert.equal(posts().length, 4, 'a new status notifies again');
  assert.notEqual(delivered.slackDelivery.key, blocked.slackDelivery.key);
  assert.equal(delivered.slackHistory.at(-1).key, blocked.slackDelivery.key);
});

test('reconciling a legacy delivery that was red on the visual check keeps the client in 02 and runs no pipeline command', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  const { recordPhase } = await import(pathToFileURL(join(f.root, 'src/run/manifest.mjs')));
  const file = join(f.dir, 'delivery.run-AI1.md');
  writeFileSync(file, '# Review\n\n## Stato: 1/1 conformi al piano, ma la verifica visuale non passa\n');
  recordPhase({ root: f.root, manifestFilePath: join(f.dir, 'run-manifest.run-AI1.json'),
    phase: 'delivery', artifactFile: file, status: 'failed' });
  f.state.fasi.apply.exit = 1;
  f.saveState();
  f.run('riconcilia', '--client', SLUG);
  assert.equal(json(join(f.dir, 'turno.json')).reviewFileId, 'fixture-review-file');
  assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
  const checks = f.commands().filter(call => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs');
  assert.deepEqual(checks, []);
  assert.equal(f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage').length, 2);
});

test('corrupted Drive review prevents notification and promotion', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  const settings = json(join(f.root, 'settings.json')); settings.remoteReviewCorrupt = true;
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  f.run('riconcilia', '--client', SLUG);
  assert.match(json(join(f.dir, 'turno.json')).esito.errore, /file di review Drive/);
  assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
  assert.equal(f.commands().some(call => call.tool === 'slack' && call.name === 'chat.postMessage'), false);
  assert.deepEqual(mutations(f), []);
});

test('CLI riprendi non promuove una delivery verde alterata dopo le prove', { skip: SOLO_LINUX }, async (t) => {
  const f = await appliedFixture(t);
  const file = join(f.dir, 'delivery.run-AI1.md');
  writeFileSync(file, readFileSync(file, 'utf8') + '\nContenuto non verificato.\n');
  const result = f.run('riprendi', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.notEqual(after.esito?.pulito, true);
  assert.equal(after.worker.status, 'blocked');
  assert.equal(after.reviewFileId, 'fixture-review-file');
  assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
  assert.deepEqual(mutations(f), []);
  assert.ok(f.commands().some((call) => call.tool === 'slack' && call.name === 'chat.postMessage'));
});

test('crash after Drive move recovers observed 03 without duplicating notifications', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  f.run('riconcilia', '--client', SLUG);
  const after = json(join(f.dir, 'turno.json'));
  delete after.fasi.drive03;
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(after));
  const prepare = f.run('prepara');
  assert.match(prepare.stdout, /^RIPRENDI_CONSEGNA /m);
  assert.equal(json(join(f.dir, 'turno.json')).observedDriveStage, '03-fatto');
  const finish = f.run('riconcilia', '--client', SLUG);
  assert.equal(finish.status, 0, finish.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'completed');
  assert.equal(f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage').length, 2);
  assert.deepEqual(mutations(f), []);
});

async function closedFixture(t, options) {
  const f = await appliedFixture(t, options);
  assert.equal(f.run('riconcilia', '--client', SLUG).status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'completed');
  const settingsFile = join(f.root, 'settings.json');
  const delivery = json(settingsFile).uploads[0];
  return { ...f, deliveryName: delivery.remote.split('/').pop(),
    editDrive: change => { const s = json(settingsFile); change(s); writeFileSync(settingsFile, JSON.stringify(s)); },
    tick: () => {
      const before = f.commands().length;
      const result = f.run('prepara');
      assert.equal(result.status, 0, result.stderr);
      return { stdout: result.stdout, downloads: f.commands().slice(before).filter(call => call.tool === 'rclone' && call.args[0] !== 'lsjson').map(call => call.args.join(' ')) };
    },
    table: () => f.run('stato').stdout.split('\n').filter(line => line.startsWith('|')).join('\n') };
}

for (const conflict of ['03 occupied', 'historical snapshot changed', 'folder ID changed after move']) {
  test(`intake conflict ${conflict} writes BLOCCATO and is not retried at the next tick`, { skip: SOLO_LINUX }, async t => {
    const f = await closedFixture(t);
    const settingsPath = join(f.root, 'settings.json');
    const settings = json(settingsPath);
    const previous = json(join(f.dir, 'turno.json'));
    if (conflict === 'historical snapshot changed') {
      const { beginIntakeRun } = await import(pathToFileURL(join(f.root, 'src/turno/run-start.mjs')));
      const start = beginIntakeRun({ root: f.root, client: SLUG, previous, receipt: json(join(f.dir, 'intake.json')), folderId: 'new-intake-folder', fingerprint: 'previous-attempt' });
      writeFileSync(join(f.root, start.snapshotRoot, 'client-docs', SLUG, 'documento-operativo.md'), 'alterato');
    }
    const original = { Name: settings.folder, ID: 'new-intake-folder', files: {
      [settings.originalFile]: { id: 'new-original', text: settings.documentText } } };
    settings.driveFolders = { '01-da-implementare': [original], '02-in-corso': [], '03-fatto': conflict === '03 occupied'
      ? [{ Name: `${settings.folder} [AI-bis]`, ID: 'occupied-final', files: {} }] : [] };
    settings.inboxIntake = true;
    if (conflict === 'folder ID changed after move') settings.moveFolderId = 'changed-after-move';
    writeFileSync(settingsPath, JSON.stringify(settings));
    const blocked = f.run('prepara');
    assert.equal(blocked.status, 0, blocked.stdout + blocked.stderr);
    assert.match(blocked.stdout, /^BLOCCATO intake/m);
    assert.doesNotMatch(blocked.stdout, /^GUASTO/m);
    const blockedStage = conflict === 'folder ID changed after move' ? '02-in-corso' : '01-da-implementare';
    const drive = json(settingsPath).driveFolders;
    assert.match(drive[blockedStage][0].files['BLOCCATO.md']?.text ?? '', /03-fatto.*occupata|Snapshot storico incompleto o modificato|ID cartella Drive cambiato/);
    assert.ok(f.commands().some(call => call.tool === 'rclone' && call.args[0] === 'copyto'
      && call.args[2] === `drive:${blockedStage}/${drive[blockedStage][0].Name}/BLOCCATO.md`));
    if (blockedStage === '02-in-corso') assert.deepEqual(drive['01-da-implementare'], []);
    liberaLock(f.root);
    const before = f.commands().length;
    const next = f.run('prepara');
    assert.equal(next.status, 0, next.stdout + next.stderr);
    assert.equal(f.commands().slice(before).some(call => call.args[0] === 'scripts/resolve-client.mjs'), false);
    assert.doesNotMatch(next.stdout, /^GUASTO/m);
    assert.equal(f.commands().slice(before).some(call => call.tool === 'rclone' && ['move', 'copyto'].includes(call.args[0])), false);
    if (blockedStage === '02-in-corso') assert.deepEqual(json(settingsPath).driveFolders['01-da-implementare'], []);
    if (conflict === 'folder ID changed after move') {
      const requested = json(settingsPath);
      requested.documentText += '\nUna nuova richiesta dopo il conflitto.\n';
      requested.driveFolders['01-da-implementare'] = [{ Name: settings.folder, ID: 'another-request-folder', files: {
        [settings.originalFile]: { id: 'another-original', text: requested.documentText } } }];
      writeFileSync(settingsPath, JSON.stringify(requested));
      liberaLock(f.root);
      const again = f.run('prepara');
      assert.equal(again.status, 0, again.stdout + again.stderr);
      assert.match(again.stdout, /^BLOCCATO intake/m);
      assert.doesNotMatch(again.stdout, /^GUASTO/m);
      assert.match(json(settingsPath).driveFolders['01-da-implementare'][0].files['BLOCCATO.md']?.text ?? '', /entrambe le fasi/);
      liberaLock(f.root);
      const beforeRetry = f.commands().length;
      const retry = f.run('prepara');
      assert.equal(retry.status, 0, retry.stdout + retry.stderr);
      assert.doesNotMatch(retry.stdout, /^GUASTO/m);
      assert.equal(f.commands().slice(beforeRetry).some(call => call.args[0] === 'scripts/resolve-client.mjs'), false);
      assert.equal(f.commands().slice(beforeRetry).some(call => call.tool === 'rclone' && call.args[0] === 'move'), false);
    }
  });
}

for (const { copied, partial, changed, corrected, interrupted, historicalRun } of [{ copied: true, interrupted: true, historicalRun: 'AI1R' }, { copied: true, interrupted: true, historicalRun: 'AI2-extra' }, { copied: true, interrupted: true }, { copied: true }, { copied: false }, { copied: true, partial: true }, { copied: true, changed: true }, { copied: true, corrected: true }]) {
  test(`AI-bis from ${copied ? 'copied' : 'moved'} 01 after ${partial ? 'delivered_partial' : 'completed'} with ${interrupted ? `failed author and new tick after ${historicalRun ?? 'AI1'}` : corrected ? 'scarta then corrected' : changed ? 'changed' : 'equal'} source preserves AI1 and delivers in a distinct 03 folder`, { skip: SOLO_LINUX }, async t => {
    const f = partial ? await partialHandoffFixture(t, { residuo: 'protected' }) : await closedFixture(t, { run: historicalRun === 'AI2-extra' ? 'AI1' : historicalRun ?? 'AI1' });
    if (partial) {
      assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
      f.deliveryName = `review.run-AI1.md`;
    }
    const settingsPath = join(f.root, 'settings.json');
    const s = json(settingsPath);
    const old = json(join(f.dir, 'turno.json'));
    if (historicalRun === 'AI2-extra') {
      const ai2 = await appliedFixture(t, { run: 'AI2' });
      for (const name of ['run-manifest', 'identity', 'setup', 'plan', 'applied', 'review', 'verify', 'delivery']) {
        const suffix = name === 'delivery' ? 'md' : 'json';
        cpSync(join(ai2.dir, `${name}.run-AI2.${suffix}`), join(f.dir, `${name}.run-AI2.${suffix}`));
      }
      cpSync(ai2.specPath, join(f.root, 'specs', `${SLUG}.run-AI2.json`));
    }
    const priorPaths = [f.specPath, join(f.dir, `run-manifest.run-${old.run}.json`), join(f.dir, `delivery.run-${old.run}.md`)];
    if (historicalRun === 'AI2-extra') priorPaths.push(join(f.root, 'specs', `${SLUG}.run-AI2.json`), join(f.dir, 'run-manifest.run-AI2.json'), join(f.dir, 'delivery.run-AI2.md'));
    const priorBytes = priorPaths.map(path => readFileSync(path, 'utf8'));
    writeFileSync(join(f.root, 'client-docs', SLUG, 'NOTE.md'), 'NOTE della run AI1');
    const oldFolder = { Name: s.folder, ID: old.drive.id, files: { [s.originalFile]: { id: 'old-original', text: s.documentText },
      [f.deliveryName]: { id: old.reviewFileId, text: s.uploads[0].text } } };
    const newDocument = changed ? s.documentText + '\nNuovo requisito della seconda run.\n' : s.documentText;
    const source = { Name: s.folder, ID: copied ? 'new-intake-folder' : old.drive.id,
      files: { [s.originalFile]: { id: 'new-original', text: newDocument }, [f.deliveryName]: { id: 'copied-review', text: s.uploads[0].text } } };
    s.documentText = newDocument;
    s.driveFolders = { '01-da-implementare': [source], '02-in-corso': [], '03-fatto': copied ? [oldFolder] : [] };
    s.inboxIntake = true; s.materializeImplementation = true;
    s.workflowsPublic = [{ id: 'old-published', name: '[AI1] Nuovo lead', status: 'published' },
      { id: 'old-reserve', name: '[AI1R] Riserva', status: 'draft' }, { id: 'manual', name: 'Manuale', status: 'draft' }];
    writeFileSync(settingsPath, JSON.stringify(s));
    const prepared = f.run('prepara');
    assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
    assert.match(prepared.stdout, /^SCRIVI_SPEC /m);
    let state = json(join(f.dir, 'turno.json'));
    assert.equal(state.run, 'AI-bis');
    assert.equal(state.drive.cartella, `${s.folder} [AI-bis]`);
    assert.equal(state.authoringPacket.specPath, join(f.root, 'specs', `${SLUG}.run-AI-bis.json`));
    assert.equal(existsSync(join(f.root, 'client-docs', SLUG, 'NOTE.md')), false);
    const snapshotRoot = join(f.root, state.redo.snapshotRoot);
    assert.equal(readFileSync(join(snapshotRoot, 'client-docs', SLUG, 'NOTE.md'), 'utf8'), 'NOTE della run AI1');
    const { completionErrors } = await import(pathToFileURL(join(f.root, 'src/turno/chiuso.mjs')));
    if (!partial) assert.deepEqual(completionErrors(old, { root: snapshotRoot }), [], 'real manifest replay resolves historical source and artifacts');
    else {
      assert.throws(() => completionErrors(old, { root: snapshotRoot }), /paths\[1\]/);
      assert.throws(() => completionErrors(old, { root: f.root }), /paths\[1\]/);
    }
    const nuova = corrected ? 'AI-bis3' : 'AI-bis';
    if (corrected) {
      const scartata = f.run('scarta', '--client', SLUG, '--motivo', 'Correggere il documento');
      assert.equal(scartata.status, 0, scartata.stdout + scartata.stderr);
      const returning = json(settingsPath);
      assert.deepEqual(returning.driveFolders['01-da-implementare'].map(folder => folder.Name), [s.folder], 'the AI-bis folder is back in 01 with the requested name');
      returning.documentText += '\nRequisito corretto dopo scarta.\n';
      returning.driveFolders['01-da-implementare'][0].files[s.originalFile].text = returning.documentText;
      writeFileSync(settingsPath, JSON.stringify(returning));
      const retry = f.run('prepara');
      assert.equal(retry.status, 0, retry.stdout + retry.stderr);
      assert.match(retry.stdout, /^SCRIVI_SPEC /m);
      state = json(join(f.dir, 'turno.json'));
      assert.equal(state.run, nuova, 'a closed run is history: the corrected document is a new run');
      assert.equal(state.redo.snapshotRoot, `artifacts/${SLUG}/run-history/AI-bis/root`);
      assert.equal(json(join(f.root, state.redo.snapshotRoot, 'artifacts', SLUG, 'turno.json')).chiusura.motivo, 'scartata');
      assert.ok(state.redo.previousRuns.includes('AI1') && state.redo.previousRuns.includes('AI-bis'));
      assert.equal(state.drive.cartella, `${s.folder} [${nuova}]`);
    }
    if (interrupted) {
      if (historicalRun === 'AI2-extra') assert.ok(state.redo.previousRuns.includes('AI2'));
      if (['AI1R', 'AI2-extra'].includes(historicalRun)) state.redo.previousRuns = ['AI1'];
      state.author = { status: 'failed', error: 'autore scaduto' };
      state.worker = { status: 'failed' };
      writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
      liberaLock(f.root, lockCliente(SLUG), OWNER);
      const beforeTick = f.commands().length;
      const tick = f.run('prepara');
      assert.equal(tick.status, 0, tick.stdout + tick.stderr);
      assert.equal(json(join(f.dir, 'turno.json')).run, 'AI-bis');
      assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA.*recover/);
      assert.equal(f.commands().slice(beforeTick).some(call => call.args[0] === 'scripts/recover-client.mjs'), false);
      assert.deepEqual(priorPaths.map(path => readFileSync(path, 'utf8')), priorBytes);
      return;
    }
    const specPath = join(f.root, 'specs', `${SLUG}.run-${nuova}.json`);
    const spec = { ...f.spec, run: nuova, source_sha256: state.intake.markdownSha256 };
    writeFileSync(specPath, JSON.stringify(spec));
    const specSha256 = digest(readFileSync(specPath));
    state.author = { status: 'approved', specSha256, reviewPath: join(f.dir, 'semantic-review.json') };
    writeFileSync(state.author.reviewPath, JSON.stringify({ approved: true, specSha256, issues: [] }));
    writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
    const delivered = f.run('implementa', '--client', SLUG, '--foreground');
    assert.equal(delivered.status, 0, delivered.stdout + delivered.stderr);
    const after = json(join(f.dir, 'turno.json'));
    assert.equal(after.worker.status, 'completed', JSON.stringify(after.esito));
    const delivery = readFileSync(join(f.dir, `delivery.run-${nuova}.md`), 'utf8');
    assert.match(delivery, /\[AI1\] Nuovo lead \(old-published\): published/);
    assert.match(delivery, /\[AI1R\] Riserva/);
    assert.match(delivery, /persona in review decide quali cancellare/);
    assert.doesNotMatch(delivery, /Manuale/);
    assert.deepEqual(priorPaths.map(path => readFileSync(path, 'utf8')), priorBytes);
    if (!partial) assert.deepEqual(completionErrors(old, { root: snapshotRoot }), [], 'old manifest still replays after the new delivery and changed source');
    assert.deepEqual(completionErrors(after, { root: f.root }), [], 'delivery note retains valid manifest evidence');
    const drive = json(settingsPath).driveFolders;
    assert.equal(drive['01-da-implementare'].length, 0);
    assert.equal(drive['02-in-corso'].length, 0);
    assert.equal(drive['03-fatto'].length, copied ? 2 : 1);
    if (copied) assert.deepEqual(drive['03-fatto'].find(folder => folder.Name === s.folder), oldFolder);
    const applyCalls = mutations(f);
    assert.equal(applyCalls.length, 1);
    assert.ok(applyCalls[0].args.includes(`specs/${SLUG}.run-${nuova}.json`));
    assert.ok(applyCalls.every(call => !call.args.some(arg => ['--publish', '--adopt', '--skip-drifted'].includes(arg))));
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, tick.stdout + tick.stderr);
    assert.match(tick.stdout, /^SILENZIO /m);
    if (copied) assert.equal(json(join(f.root, 'artifacts/turni/queue.json')).clients.find(entry => entry.folder === s.folder).status, 'outside_queue');
  });
}

test('closed client with unchanged Drive is verified with downloads once, then only listed', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  const table = f.table();
  const first = f.tick();
  assert.match(first.stdout, /^SILENZIO /m);
  assert.ok(first.downloads.some(call => call.endsWith(`/${f.deliveryName}`)), first.downloads.join('\n'));
  assert.ok(first.downloads.some(call => call.endsWith('/originale.txt')), first.downloads.join('\n'));
  const second = f.tick();
  assert.match(second.stdout, /^SILENZIO /m);
  assert.deepEqual(second.downloads, []);
  assert.equal(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients[0].status, 'completed');
  assert.equal(f.table(), table);
});

test('closed client whose delivery ModTime changed is verified again, and an equal hash keeps it closed', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  f.editDrive(s => { s.modTimes = { [f.deliveryName]: '2026-10-03T09:00:00.000Z' }; });
  const touched = f.tick();
  assert.match(touched.stdout, /^SILENZIO /m);
  assert.ok(touched.downloads.some(call => call.endsWith(`/${f.deliveryName}`)), touched.downloads.join('\n'));
  assert.deepEqual(f.tick().downloads, []);
});

test('closed client whose delivery changed on Drive is delivered again', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  f.editDrive(s => { s.uploads[0].text += '\nRiga aggiunta su Drive.\n'; s.modTimes = { [f.deliveryName]: '2026-10-03T09:00:00.000Z' }; });
  assert.match(f.tick().stdout, /^RIPRENDI_CONSEGNA /m);
});

test('riga G: a closed client whose original really changed stays delivered, keeps its proof and warns once per version', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  const prima = json(join(f.dir, 'turno.json'));
  const avvisi = () => (alertsOf(f).match(/attesa fonte_dopo_consegna scaduta/g) ?? []).length;
  f.editDrive(s => { s.originalText = 'document-fixturX'; });
  const cambiato = f.tick();
  assert.match(cambiato.stdout, /^SILENZIO /m, 'a delivered run is not delivered again');
  let state = json(join(f.dir, 'turno.json'));
  assert.equal(state.esito.pulito, true);
  assert.deepEqual(state.closedProof, prima.closedProof);
  assert.equal(state.chiusura, undefined, 'a delivered run is closed by its delivery, not by the tick');
  assert.equal(state.attesa.codice, 'fonte_dopo_consegna');
  assert.notEqual(state.fonteDopoConsegna.markdownSha256, state.intake.markdownSha256);
  assert.equal(avvisi(), 1);
  assert.match(alertsOf(f), /rimetti la cartella in 01-da-implementare/);
  const fermo = f.tick();
  assert.match(fermo.stdout, /^SILENZIO /m);
  assert.deepEqual(fermo.downloads, [], 'the same version is not downloaded again');
  assert.equal(avvisi(), 1, 'one alert per version, not one per tick');
  f.editDrive(s => { s.originalText = 'document-fixturY'; });
  assert.match(f.tick().stdout, /^SILENZIO /m);
  assert.equal(avvisi(), 2, 'a new version warns again');
  f.editDrive(s => { delete s.originalText; });
  assert.match(f.tick().stdout, /^SILENZIO /m);
  state = json(join(f.dir, 'turno.json'));
  assert.deepEqual([state.fonteDopoConsegna, state.attesa, state.esito.pulito], [undefined, undefined, true], 'the delivered document back on Drive ends the wait');
  assert.equal(avvisi(), 2);
  assert.deepEqual(mutations(f), []);
});

test('riga K: a closed client whose checkpoint expects another conversion of the same bytes is verified again and stays delivered', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  const state = json(join(f.dir, 'turno.json'));
  state.intake.markdownSha256 = digest('previous-original-document');
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  const tick = f.tick();
  assert.match(tick.stdout, /^SILENZIO /m);
  assert.ok(tick.downloads.some(call => call.endsWith('/originale.txt')), tick.downloads.join('\n'));
  const dopo = json(join(f.dir, 'turno.json'));
  assert.deepEqual([dopo.esito.pulito, dopo.fonteDopoConsegna, dopo.attesa], [true, undefined, undefined]);
});

test('NOTE.md added after closure is read and restarts the delivery', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  f.editDrive(s => { s.notes = 'Revisore: Marta Bianchi\n'; });
  const noted = f.tick();
  assert.ok(noted.downloads.some(call => call.endsWith('/NOTE.md')), noted.downloads.join('\n'));
  assert.match(noted.stdout, /^RIPRENDI_CONSEGNA /m);
});

test('ogni lettura Drive ha una durata, con 01 letta una volta prima dei chiusi', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  const tempi = join(f.root, 'artifacts', 'turni', 'timings.jsonl');
  const cartella = `drive:03-fatto/Cliente fixture - ${LOCATION}`;
  const liste = ['lsjson -R --max-depth 2 --hash --hash-type md5 drive:02-in-corso/', 'lsjson -R --max-depth 2 --hash --hash-type md5 drive:03-fatto/'];
  const inbox = 'lsjson -R --files-only drive:01-da-implementare/';
  const lettureDiMain = [[inbox, ...liste, `cat ${cartella}/originale.txt`, `cat ${cartella}/delivery.run-AI1.md`], [inbox, ...liste]];
  for (const [giro, attese] of lettureDiMain.entries()) {
    const righePrima = readFileSync(tempi, 'utf8').trim().split('\n').length;
    const comandiPrima = f.commands().length;
    assert.match(f.tick().stdout, /^SILENZIO /m);
    const letture = f.commands().slice(comandiPrima).filter(call => call.tool === 'rclone').map(call => call.args.join(' '));
    assert.deepEqual(letture, attese, `giro ${giro + 1}: ordine delle letture Drive`);
    const durate = readFileSync(tempi, 'utf8').trim().split('\n').slice(righePrima).map(JSON.parse);
    assert.deepEqual(durate.map(r => r.phase), ['scan:lista:01-da-implementare', 'scan:lista:02-in-corso', 'scan:cartelle:02-in-corso', 'scan:lista:03-fatto', 'scan:cartelle:03-fatto', 'scan:indice'], `giro ${giro + 1}`);
    for (const r of durate) assert.ok(r.owner === OWNER && !('slug' in r) && Number.isFinite(r.elapsedMs) && r.code === 0 && r.rcloneTentativi === r.rclone, JSON.stringify(r));
    assert.equal(durate.reduce((n, r) => n + r.rclone, 0), letture.length, `giro ${giro + 1}: ogni chiamata rclone sta dentro una durata`);
  }
});


test('una durata che non si puo scrivere non cambia l esito della scansione di prepara', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  const tempi = join(f.root, 'artifacts', 'turni', 'timings.jsonl');
  rmSync(tempi, { force: true });
  mkdirSync(tempi);
  assert.match(f.tick().stdout, /^SILENZIO /m);
});

test('ripresa dopo blocco riporta la cartella da 01 a 02 prima di produrre il packet', { skip: SOLO_LINUX }, (t) => {
  const f = fixture(t, { stage: '01-da-implementare' });
  f.state.fasi.drive01 = { at: new Date().toISOString() };
  f.saveState();
  const result = f.run('riprendi', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^SCRIVI_SPEC /m);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.fasi.drive01, undefined);
  assert.equal(after.fasi.drive02.status, 'moved_verified');
  assert.deepEqual(mutations(f), []);
});


test('a blocked inbox folder stays blocked across a new intake, and the same block alerts once', { skip: SOLO_LINUX }, t => {
  const f = fixture(t, { stage: 'nessuna', inbox: [{ Path: 'Cartella rotta/NOTE.md', Name: 'appunti.csv', Size: 1, ModTime: '2026-10-01T10:00:00.000Z', IsDir: false }] });
  liberaLock(f.root);
  const alerts = () => existsSync(join(f.root, 'alerts-recorded.txt')) ? readFileSync(join(f.root, 'alerts-recorded.txt'), 'utf8') : '';
  const first = f.run('prepara');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^BLOCCATO nessun documento/m);
  const sent = alerts();
  assert.match(sent, /Cartella rotta/);
  assert.equal(f.commands().filter(call => call.tool === 'hermes').length, 1, 'intake_input avvisa subito');
  const bloccato = json(join(f.root, 'settings.json')).uploads.find(u => u.remote === 'fonte:01-da-implementare/Cartella rotta/BLOCCATO.md').text;
  assert.match(bloccato, /riprova --cartella/);
  assert.doesNotMatch(bloccato, /locations\.allow\.json/);

  writeFileSync(join(f.root, 'locations.allow.json'), JSON.stringify({ altra: { client: 'Cliente nuovo', allowWrite: true } }));
  writeFileSync(join(f.root, 'clients', 'cliente-nuovo.env'), 'GHL_LOCATION_ID=altra\n');
  const afterIntake = f.run('prepara');
  assert.equal(afterIntake.status, 0, afterIntake.stderr);
  assert.match(afterIntake.stdout, /^SILENZIO nessuna cartella pronta .*1 gia' segnalate/m);

  assert.equal(f.run('riprova', '--cartella', 'Cartella rotta').status, 0);
  const again = f.run('prepara');
  assert.match(again.stdout, /^BLOCCATO nessun documento/m);
  assert.match(again.stdout, /non reinviato/);
  assert.equal(alerts(), sent);
});

test('riga H\': a 01 folder named like the open run in 02, with the same document, is a duplicate blocked before intake, and the next tick moves on', { skip: SOLO_LINUX }, t => {
  const folder = `Cliente fixture - ${LOCATION}`;
  const inbox = [{ Path: `${folder}/originale.txt`, Name: 'originale.txt', Size: 16, ModTime: '2026-10-01T10:00:00.000Z', IsDir: false },
    { Path: 'Cartella rotta/NOTE.md', Name: 'appunti.csv', Size: 1, ModTime: '2026-10-01T11:00:00.000Z', IsDir: false }];
  const f = fixture(t, { inbox, inboxIntake: true });
  liberaLock(f.root);
  mkdirSync(join(f.root, 'artifacts', 'turni'), { recursive: true });
  writeFileSync(join(f.root, 'artifacts', 'turni', 'queue.json'), JSON.stringify({ lastKind: 'recovery' }));
  const checkpoint = readFileSync(join(f.dir, 'turno.json'), 'utf8');
  const first = f.run('prepara');
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /^BLOCCATO run aperta in 02-in-corso/m);
  const uploads = json(join(f.root, 'settings.json')).uploads ?? [];
  const bloccato = uploads.find(u => u.remote === `fonte:01-da-implementare/${folder}/BLOCCATO.md`)?.text ?? '';
  assert.match(bloccato, /doppione/);
  assert.match(bloccato, /scarta --client cliente-fixture/);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), checkpoint, 'the 02 checkpoint is untouched');
  assert.equal(f.commands().some(call => call.tool === 'rclone' && call.args[0] === 'copy'), false, 'no intake copy from 01');
  assert.match(readFileSync(join(f.root, 'alerts-recorded.txt'), 'utf8'), /run aperta/);
  writeFileSync(join(f.root, 'artifacts', 'turni', 'queue.json'), JSON.stringify({ lastKind: 'recovery' }));
  const next = f.run('prepara');
  assert.equal(next.status, 0, next.stdout + next.stderr);
  assert.match(next.stdout, /^BLOCCATO nessun documento/m);
});

function sameLocationIntake(t, { folder = `Cliente fixture - ${LOCATION}`, state = {}, stage = '02-in-corso' } = {}) {
  const inbox = [{ Path: `${folder}/originale.txt`, Name: 'originale.txt', Size: 16, ModTime: '2026-10-01T10:00:00.000Z', IsDir: false }];
  const f = fixture(t, { inbox, inboxIntake: true, stage });
  Object.assign(f.state, state);
  f.saveState();
  liberaLock(f.root);
  mkdirSync(join(f.root, 'artifacts', 'turni'), { recursive: true });
  writeFileSync(join(f.root, 'artifacts', 'turni', 'queue.json'), JSON.stringify({ lastKind: 'recovery' }));
  return { ...f, checkpoint: readFileSync(join(f.dir, 'turno.json'), 'utf8'), receipt: readFileSync(join(f.dir, 'intake.json'), 'utf8') };
}

test('a renamed 01 folder of a client whose run is open in 02 is blocked before any intake write', { skip: SOLO_LINUX }, t => {
  const f = sameLocationIntake(t, { folder: `Cliente fixture nuova versione - ${LOCATION}` });
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^BLOCCATO run aperta in 02-in-corso/m);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), f.checkpoint, 'the open run checkpoint is untouched');
  assert.equal(readFileSync(join(f.dir, 'intake.json'), 'utf8'), f.receipt, 'the open run intake receipt is untouched');
  const bloccato = (json(join(f.root, 'settings.json')).uploads ?? []).find(u => u.remote === `fonte:01-da-implementare/Cliente fixture nuova versione - ${LOCATION}/BLOCCATO.md`)?.text ?? '';
  assert.match(bloccato, /scarta --client cliente-fixture --motivo/);
  assert.match(bloccato, /lo slug viene dalla location/);
});

test('a same-location 01 folder is taken in when the old run is closed and its folder left 02', { skip: SOLO_LINUX }, t => {
  const f = sameLocationIntake(t, { stage: '03-fatto', state: {
    reviewFileId: 'review-old', esito: { pulito: true }, reviewRecipientSourceSha256: 'x',
    slackDelivery: { recipient: { id: 'U1' }, messages: { channel: { status: 'sent', ts: '1.1' }, dm: { status: 'sent', ts: '1.2' } } },
    fasi: { intake: { at: '2026-09-01T00:00:00.000Z' }, drive02: { status: 'moved_verified' }, slack: { status: 'sent' }, consegna: { sha256: 'a' }, drive03: { at: '2026-09-02T00:00:00.000Z' } } } });
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^SCRIVI_SPEC /m);
  assert.notEqual(json(join(f.dir, 'turno.json')).inizio, JSON.parse(f.checkpoint).inizio, 'a new run starts');
  assert.equal(json(join(f.dir, 'turno.json')).run, 'AI-bis', 'a closed client reinserted in 01 gets a new prefix');
});

test('a folder blocked before it reached 02 is taken in again after the block clears', { skip: SOLO_LINUX }, t => {
  const f = sameLocationIntake(t, { stage: 'nessuna', state: {
    esito: { bloccato: 'accesso location non confermato', at: '2026-10-01T00:00:00.000Z' }, fasi: { intake: { at: '2026-10-01T00:00:00.000Z' } } } });
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^SCRIVI_SPEC /m);
});

test('a recovery that exits 0 and leaves the client delivered or waiting sends no alert', { skip: SOLO_LINUX }, async t => {
  for (const [label, settings, status] of [['completed', {}, 'completed'], ['awaiting recipient', { missingRecipient: true }, 'awaiting_recipient']]) {
    const f = await appliedFixture(t);
    writeFileSync(join(f.root, 'settings.json'), JSON.stringify({ ...json(join(f.root, 'settings.json')), ...settings, recoverOutput: 'RECOVERY_PLAN {"action":"deliver"}', recoverExit: 0 }));
    const result = f.run('recupera', '--client', SLUG, '--foreground');
    assert.equal(result.status, 0, `${label}: ${result.stdout}${result.stderr}`);
    const after = json(join(f.dir, 'turno.json'));
    assert.equal(after.worker.status, status, label);
    assert.equal(after.esito.alert, undefined, label);
    assert.equal(existsSync(join(f.root, 'alerts-recorded.txt')), false, label);
    assert.equal(f.commands().some(call => call.tool === 'hermes'), false, label);
  }
});

function accessBlockedFixture(t) {
  const folder = `Cliente fixture - ${LOCATION}`;
  const inbox = [{ Path: `${folder}/originale.txt`, Name: 'originale.txt', Size: 16, ModTime: '2026-10-01T10:00:00.000Z', IsDir: false }];
  const f = fixture(t, { identityExit: 1, inbox });
  f.state.drive.impronta = cartelle(inbox)[0].impronta;
  f.saveState();
  const blocked = f.run('prepara');
  assert.match(blocked.stdout, /^BLOCCATO accesso location non confermato/m, blocked.stderr);
  const bloccato = json(join(f.root, 'settings.json')).uploads.find(u => u.remote.endsWith(`${folder}/BLOCCATO.md`)).text;
  assert.match(bloccato, /clients\/cliente-fixture\.env/);
  assert.doesNotMatch(bloccato, /Non serve modificare locations\.allow\.json/);
  const beforeIntake = f.commands().length;
  const intakeStarted = () => f.commands().slice(beforeIntake).some(call => call.tool === 'rclone' && call.args[0] === 'cat' && call.args[1] === `drive:01-da-implementare/${folder}/originale.txt`);
  const allow = () => json(join(f.root, 'locations.allow.json'));
  return { ...f, intakeStarted, allow };
}

test('an access block survives changes to other clients, and reopens when its own env changes', { skip: SOLO_LINUX }, t => {
  const f = accessBlockedFixture(t);
  writeFileSync(join(f.root, 'locations.allow.json'), JSON.stringify({ ...f.allow(), altra: { client: 'Cliente nuovo', allowWrite: true } }));
  writeFileSync(join(f.root, 'clients', 'cliente-nuovo.env'), 'GHL_LOCATION_ID=altra\n');
  const otherClient = f.run('prepara');
  assert.match(otherClient.stdout, /^SILENZIO nessuna cartella pronta .*1 gia' segnalate/m, otherClient.stderr);
  assert.equal(f.intakeStarted(), false);

  const reported = leggiRegistro(join(f.root, 'artifacts', 'turni', 'segnalate'), join(f.root, 'artifacts', 'turni', 'segnalate.json'));
  assert.deepEqual(Object.keys(reported), [f.state.drive.impronta]);
  assert.match(reported[f.state.drive.impronta].config, /^[0-9a-f]{64}$/);

  writeFileSync(join(f.root, 'clients', 'cliente-fixture.env'), `GHL_LOCATION_ID=${LOCATION}\nGHL_COMPANY_ID=company-corretta\nGHL_USER_ID=actor-fixture\n`);
  f.run('prepara');
  assert.equal(f.intakeStarted(), true);
});

test('an access block reopens when the allowlist entry of its location changes', { skip: SOLO_LINUX }, t => {
  const f = accessBlockedFixture(t);
  writeFileSync(join(f.root, 'locations.allow.json'), JSON.stringify({ ...f.allow(), [LOCATION]: { ...f.allow()[LOCATION], allowWrite: false } }));
  f.run('prepara');
  assert.equal(f.intakeStarted(), true);
});

test('a folder reported before the per-client key stays blocked', { skip: SOLO_LINUX }, t => {
  const inbox = [{ Path: 'Acme/appunti.csv', Name: 'appunti.csv', Size: 1, ModTime: '2026-10-01T10:00:00.000Z', IsDir: false }];
  const f = fixture(t, { stage: 'nessuna', inbox });
  liberaLock(f.root);
  mkdirSync(join(f.root, 'artifacts', 'turni'), { recursive: true });
  writeFileSync(join(f.root, 'artifacts', 'turni', 'segnalate.json'), JSON.stringify({ [`${cartelle(inbox)[0].impronta}:${digest('vecchia-config')}`]: { cartella: 'Acme', titolo: 'slug occupato', at: '2026-10-03T20:58:32.595Z' } }));
  const result = f.run('prepara');
  assert.match(result.stdout, /^SILENZIO nessuna cartella pronta .*1 gia' segnalate/m, result.stderr);
});

test('CLI prepara verifica accesso senza richiedere una location già registrata', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  writeFileSync(join(f.root, 'locations.allow.json'), '{}');
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^SCRIVI_SPEC /m);
  const resolver = f.commands().find(call => call.args[0] === 'scripts/resolve-client.mjs');
  assert.ok(resolver.args.includes('--authorize-intake'));
  assert.equal(resolver.args.includes('--check'), false);
  assert.deepEqual(mutations(f), []);
});

async function registraSetupFallito(f, kind = 'tag-readback') {
  const { initializeManifest, recordPhase } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  const init = initializeManifest({ root: f.root, artifactsDir: f.dir, client: SLUG, location: LOCATION,
    run: 'AI1', specPath: f.specPath, spec: f.spec, workflowNames: ['[AI1] Nuovo lead'] });
  init.manifest.companyId = 'company-fixture';
  writeFileSync(init.file, JSON.stringify(init.manifest));
  const identity = join(f.dir, 'identity.run-AI1.json');
  writeFileSync(identity, JSON.stringify({ status: 'PASS', manifestId: init.manifest.manifestId, client: SLUG,
    locationId: LOCATION, companyId: 'company-fixture', actorId: 'actor-fixture' }));
  recordPhase({ root: f.root, manifestFilePath: init.file, phase: 'identity', artifactFile: identity, status: 'passed',
    extra: { manifestId: init.manifest.manifestId, locationId: LOCATION, companyId: 'company-fixture', actorId: 'actor-fixture' } });
  const setup = join(f.dir, 'setup.run-AI1.json');
  writeFileSync(setup, JSON.stringify({ failed: [{ kind, name: 'Fixture' }] }));
  recordPhase({ root: f.root, manifestFilePath: init.file, phase: 'setup', artifactFile: setup, status: 'failed' });
}

async function failedSetupFixture(t, changes = {}, kind) {
  const f = fixture(t);
  await registraSetupFallito(f, kind);
  const { sha256File } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  Object.assign(f.state, changes);
  f.state.fasi.spec = { workflow: 1 };
  f.state.fasi.apply = { exit: 1 };
  const reviewPath = join(f.dir, 'semantic-review.json');
  const specSha256 = sha256File(f.specPath);
  f.state.author = { status: 'approved', specSha256, reviewPath };
  writeFileSync(reviewPath, JSON.stringify({ approved: true, specSha256, issues: [] }));
  f.saveState();
  return f;
}

test('CLI riprendi può ripetere un implement bloccato solo dal setup, con retry esplicito', { skip: SOLO_LINUX }, async (t) => {
  const f = await failedSetupFixture(t);
  const result = f.run('riprendi', '--client', SLUG, '--retry-setup-failure', '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const calls = f.commands().filter((call) => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs');
  assert.ok(calls.some((call) => call.args[1] === 'discover'));
  assert.ok(calls.some((call) => call.args[1] === 'author-check'));
  const apply = calls.filter((call) => call.args[1] === 'implement' && call.args.includes('--apply'));
  assert.equal(apply.length, 1);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.fasi.apply.exit, 0);
  assert.equal(after.implementationRecoveryHistory[0].previousExit, 1);
});

// Accademia, 19/10: implement esce con 1 nel layout, prima del manifest e di ogni scrittura.
function applyFallitoSenzaManifest(t) {
  const f = fixture(t);
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  f.state.fasi.spec = { workflow: 1 };
  f.state.fasi.apply = { exit: 1 };
  f.state.esito = { pulito: false, errore: 'riconciliazione fallita (recover, exit 1)' };
  f.state.worker = { status: 'failed', implementationRequested: true, implementationStartedAt: startedAt };
  f.state.author = { status: 'approved', specSha256: digest(readFileSync(f.specPath)), reviewPath: join(f.dir, 'semantic-review.json') };
  writeFileSync(f.state.author.reviewPath, JSON.stringify({ approved: true, specSha256: f.state.author.specSha256, issues: [] }));
  f.saveState();
  return { f, startedAt, audit: join(f.root, 'artifacts', 'audit.log') };
}
const azioneRipresa = (stdout) => JSON.parse(/^RIPRENDI_CONSEGNA (.*)$/m.exec(stdout)?.[1] ?? 'null')?.action;

test('apply fallito senza manifest e senza scritture: il tick rifa implement e ne conserva la storia', { skip: SOLO_LINUX }, (t) => {
  const { f, startedAt, audit } = applyFallitoSenzaManifest(t);
  appendFileSync(audit, JSON.stringify({ at: startedAt, event: 'write_attempt', locationId: 'altra-location' }) + '\n');
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(azioneRipresa(prepared.stdout), 'implement', prepared.stdout);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.fasi.apply, undefined);
  assert.equal(after.applyFallitoHistory.length, 1);
  assert.equal(after.applyFallitoHistory[0].previousExit, 1);
  assert.deepEqual(mutations(f), []);
  const implemented = f.run('implementa', '--client', SLUG, '--foreground');
  assert.equal(implemented.status, 0, implemented.stderr);
  assert.equal(mutations(f).length, 1, 'implement --apply rilanciato una volta');
});

test('dopo la ripresa da apply fallito, un setup fallito sui tag ha ancora il suo setup_retry', { skip: SOLO_LINUX }, async (t) => {
  const { f } = applyFallitoSenzaManifest(t);
  const ripresa = f.run('prepara');
  assert.equal(azioneRipresa(ripresa.stdout), 'implement', ripresa.stdout);
  await registraSetupFallito(f);
  const dopo = json(join(f.dir, 'turno.json'));
  dopo.fasi.apply = { exit: 1 };
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(dopo));
  writeFileSync(join(f.dir, 'recovery-force'), '');
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(azioneRipresa(prepared.stdout), 'setup_retry', prepared.stdout);
});

// Accademia, 19/10: i calendari creati senza utenti non rileggevano slug. Il setup riusa per
// nome, quindi rifarlo dopo il fix non duplica: un solo setup_retry, come per i tag.
test('un setup fallito solo sulla rilettura dei calendari ha il suo setup_retry', { skip: SOLO_LINUX }, async (t) => {
  const { f } = applyFallitoSenzaManifest(t);
  await registraSetupFallito(f, 'calendar-readback');
  writeFileSync(join(f.dir, 'recovery-force'), '');
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(azioneRipresa(prepared.stdout), 'setup_retry', prepared.stdout);
  const f2 = await failedSetupFixture(t, {}, 'calendar-readback');
  const result = f2.run('riprendi', '--client', SLUG, '--retry-setup-failure', '--foreground');
  assert.equal(result.status, 0, result.stderr);
});

test('apply fallito senza manifest ma con una scrittura nell audit dopo l avvio resta recover', { skip: SOLO_LINUX }, (t) => {
  const { f, startedAt, audit } = applyFallitoSenzaManifest(t);
  appendFileSync(audit, JSON.stringify({ at: startedAt, event: 'write_attempt', locationId: LOCATION }) + '\n');
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(azioneRipresa(prepared.stdout), 'recover', prepared.stdout);
  const after = json(join(f.dir, 'turno.json'));
  assert.deepEqual(after.fasi.apply, { exit: 1 });
  assert.equal(after.applyFallitoHistory, undefined);
});

test('apply fallito con audit illeggibile resta recover: senza prova di zero scritture non si rifa', { skip: SOLO_LINUX }, (t) => {
  const { f, audit } = applyFallitoSenzaManifest(t);
  mkdirSync(audit);
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(azioneRipresa(prepared.stdout), 'recover', prepared.stdout);
  assert.deepEqual(json(join(f.dir, 'turno.json')).fasi.apply, { exit: 1 });
});

test('CLI riprendi rifiuta setup-retry se plan o apply erano già partiti', { skip: SOLO_LINUX }, async (t) => {
  const f = await failedSetupFixture(t);
  const manifestPath = join(f.dir, 'run-manifest.run-AI1.json');
  const manifest = json(manifestPath);
  manifest.phases.plan.status = 'failed';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const result = f.run('riprendi', '--client', SLUG, '--retry-setup-failure', '--foreground');
  assert.equal(result.status, 2);
  assert.match(result.stdout, /^RIPRESA_RIFIUTATA /m);
  assert.match(result.stdout + result.stderr, /piano.*apply|setup deve essere l’unica fase fallita/i);
  assert.deepEqual(mutations(f), []);
});

// Il piano di recovery che la policy D1 consegna in parziale: un workflow riletto uguale alla nostra
// scrittura, l'altro in un'attesa che lo salta (di default un draft senza ricevuta di creazione).
async function partialPlan(f, { residuo = 'ownership_unproved', riserva = [] } = {}) {
  const { planRecovery } = await import(pathToFileURL(join(ENGINE, 'src', 'run', 'recovery.mjs')));
  const { azionePiano } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'attese.mjs')));
  const run = f.spec.run;
  const manifest = json(join(f.dir, `run-manifest.run-${run}.json`));
  const applied = json(join(f.dir, `applied.run-${run}.json`));
  const name = `[${run}] In trattativa (Corsi finanziati)`;
  const live = [{ name: `[${run}] Nuovo lead`, id: 'wf-fixture', status: 'draft' },
    { name, id: 'uncertain-workflow', status: residuo === 'protected' ? 'published' : 'draft' }];
  const liveSnapshots = { 'wf-fixture': { id: 'wf-fixture', status: 'draft', impronta: 'fixture-print', version: 4 },
    'uncertain-workflow': { id: 'uncertain-workflow', status: 'draft', impronta: 'edited', version: 3 } };
  const spec = { ...f.spec, workflows: f.spec.workflows };
  const ownApplied = residuo === 'drift' ? applied.map(row => row.name === name ? { ...row, id: 'uncertain-workflow', ok: true, nostro: true, impronta: 'ours', version: 2 } : row) : applied;
  const planned = planRecovery({ spec, manifest, applied: ownApplied, live, liveSnapshots, riserva });
  return { ...planned, action: azionePiano(planned) };
}

async function partialHandoffFixture(t, { residuo, riserva = [], run = 'AI1' } = {}) {
  const f = await appliedFixture(t, { run });
  const manifestPath = join(f.dir, `run-manifest.run-${run}.json`);
  const manifest = json(manifestPath);
  const name = `[${run}] In trattativa (Corsi finanziati)`;
  const applied = [{ id: 'wf-fixture', name: `[${run}] Nuovo lead`, ok: true, nostro: true, impronta: 'fixture-print', version: 4, status: 'draft', stepsOk: true, triggersOk: true }, { name, ok: false, error: 'POST trigger -> 503 upstream reset' }];
  const bytes = JSON.stringify(applied);
  writeFileSync(join(f.dir, `applied.run-${run}.json`), bytes);
  f.spec.workflows.push({ name: 'In trattativa (Corsi finanziati)', trigger: { kind: 'pipeline_stage_updated' }, steps: [] });
  writeFileSync(f.specPath, JSON.stringify(f.spec));
  manifest.specSha256 = digest(readFileSync(f.specPath));
  manifest.expectedWorkflowNames.push(name); manifest.expectedWorkflowCount = 2;
  manifest.phases.apply = { status: 'failed', evidence: { present: true, sha256: digest(bytes) }, planSha256: manifest.phases.plan.evidence.sha256 };
  manifest.phases.review.status = 'not_run'; manifest.phases.delivery.status = 'not_run';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const plan = await partialPlan(f, { residuo, riserva });
  assert.equal(plan.action, 'deliver_partial');
  writeFileSync(join(f.dir, `recovery-plan.run-${run}.json`), JSON.stringify(plan));
  f.state.fasi.apply.exit = 1; f.saveState();
  return { ...f, plan, manifestBytes: readFileSync(manifestPath, 'utf8'),
    alerts: () => existsSync(join(f.root, 'alerts-recorded.txt')) ? readFileSync(join(f.root, 'alerts-recorded.txt'), 'utf8') : '' };
}

test('AI-bis partial handoff includes earlier live inventory and keeps its report binding on repeat', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t, { run: 'AI-bis', residuo: 'protected' });
  f.state.redo = { previousRuns: ['AI1'], previousRun: 'AI1', requestedFolder: f.state.drive.cartella };
  f.state.fasi.inventario = { discoverExit: 0, previousWorkflows: { locationId: LOCATION,
    rows: [{ id: 'old-live', name: '[AI1] Old workflow', status: 'published' }] } };
  f.saveState();
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial', JSON.stringify(after.esito));
  const report = readFileSync(join(f.dir, 'review.run-AI-bis.md'), 'utf8');
  assert.match(report, /\[AI1\] Old workflow \(old-live\): published/);
  assert.match(report, /persona in review decide quali cancellare/);
  assert.equal(after.humanHandoff.reportSha256, digest(report));
  assert.equal(after.fasi.drive03.reviewSha256, digest(report));
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
  assert.equal(readFileSync(join(f.dir, 'review.run-AI-bis.md'), 'utf8'), report);
  assert.deepEqual(mutations(f), []);
});

test('AI-bis fallback without a new discovery never claims old shared inventory as current', { skip: SOLO_LINUX }, async t => {
  const f = fixture(t);
  f.state.run = 'AI-bis';
  f.state.redo = { previousRuns: ['AI1'], previousRun: 'AI1' };
  writeFileSync(join(f.dir, 'discovery/inventory.json'), JSON.stringify({ location: { id: LOCATION },
    workflowsPublic: [{ id: 'stale', name: '[AI1] Stale workflow', status: 'draft' }] }));
  f.saveState();
  const result = f.run('riconcilia', '--client', SLUG);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const report = readFileSync(join(f.dir, 'review.run-AI-bis.md'), 'utf8');
  assert.match(report, /Elenco.*non verificato in questa run/);
  assert.doesNotMatch(report, /Stale workflow|\(stale\)|Nessun workflow/);
});

test('the policy partial handoff reuses Drive and Slack proof, never writes CRM, never creates full PASS and repeats idempotently', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  const refused = f.run('consegna-parziale', '--client', SLUG, '--approval', 'approval.json');
  assert.equal(refused.status, 1);
  assert.match(refused.stdout + refused.stderr, /--approval non esiste piu/);
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  let after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial', JSON.stringify(after.esito));
  assert.equal(after.esito.pulito, false);
  assert.equal(after.humanHandoff.approval.type, 'policy-partial-handoff-approval');
  assert.equal(after.humanHandoff.planId, f.plan.planId);
  assert.equal(after.fasi.drive03.kind, 'human_handoff');
  assert.equal(after.fasi.drive03.reviewFileId, after.reviewFileId);
  assert.equal(after.fasi.drive03.reviewSha256, after.fasi.consegna.sha256);
  assert.equal(after.fasi.drive03.sourceSha256, after.intake.markdownSha256);
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
  assert.equal(readFileSync(join(f.dir, 'run-manifest.run-AI1.json'), 'utf8'), f.manifestBytes);
  assert.equal(f.commands().some(call => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs'), false);
  assert.deepEqual(mutations(f), []);
  const posts = f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');
  assert.equal(posts.length, 2);
  assert.match(posts[0].args.text, /: 1 automazione su 2 è scritta nel CRM, ancora spenta\.\n/);
  assert.ok(voci(posts[0].args.text).some(v => v.endsWith(`In trattativa (Corsi finanziati): ${ATTESE.ownership_unproved.slack.it}`)), posts[0].args.text);
  const report = readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8');
  assert.match(report, /CONSEGNATO PARZIALE, 1\/2/);
  assert.match(report, /Codice: `ownership_unproved`/);
  assert.match(report, /Referto precedente e checklist completa/);
  const again = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(again.status, 0, again.stderr);
  after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial');
  assert.equal(readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'), report);
  assert.equal(json(join(f.root, 'settings.json')).uploads.length, 2);
  assert.equal(f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage').length, 2);
  const recovery = f.run('prepara', '--client', SLUG);
  assert.equal(recovery.status, 0, recovery.stderr);
  assert.equal(json(join(f.root, 'settings.json')).uploads.length, 2);
  assert.equal(f.commands().some(call => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs'), false);
  assert.equal(f.alerts(), '');
  impostazioni(f, { originalText: `${json(join(f.root, 'settings.json')).documentText}\nRequisito nuovo dopo la consegna.\n` });
  for (const giro of [1, 2]) {
    const changed = f.run('prepara', '--client', SLUG);
    assert.equal(changed.status, 0, changed.stderr);
    assert.equal(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients[0].status, 'new_revision_pending');
    assert.equal(json(join(f.root, 'settings.json')).uploads.length, 2);
    assert.equal(f.commands().some(call => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs'), false);
    assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial', `giro ${giro}: riga F, the partial delivery stays`);
    assert.equal((f.alerts().match(/attesa fonte_dopo_consegna scaduta/g) ?? []).length, 1, `giro ${giro}: one alert for the new version`);
  }
});

test('D1 committa spec e documento con lo stesso messaggio della consegna completa', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  delete f.state.fasi.commit;
  f.saveState();
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  const commit = f.commands().find(call => call.tool === 'git' && call.args[0] === 'commit');
  assert.ok(commit, 'a partial delivery commit');
  assert.match(commit.args[commit.args.indexOf('-m') + 1], /^Run cliente-fixture AI1 del .*: spec e documento cliente, ## Stato: CONSEGNATO PARZIALE, 1\/2 workflow/);
  const paths = commit.args.slice(commit.args.indexOf('--') + 1);
  assert.deepEqual(paths, [`specs/${SLUG}.run-AI1.json`, `client-docs/${SLUG}/`, 'locations.allow.json']);
});

test('una run fallita senza consegna non committa spec e documento', { skip: SOLO_LINUX }, async t => {
  const f = await failedSetupFixture(t);
  const result = f.run('riconcilia', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.commands().some(call => call.tool === 'git' && call.args[0] === 'commit'), false);
});

test('D1 elenca in Slack le voci Ask AI fallite e mai tentate e porta la review in 03-fatto', { skip: SOLO_LINUX }, async t => {
  const riserva = [
    { name: '[AI1] R01 Voce chiusa', attesa: null, id: 'askai-closed' },
    { name: '[AI1] R02 Voce fallita', attesa: 'askai_non_chiusa', motivo: 'salvataggio-ui-assente' },
    { name: '[AI1] R03 Voce mai tentata', attesa: 'askai_non_chiusa', motivo: 'riserva Ask AI non eseguita' },
  ];
  const f = await partialHandoffFixture(t, { riserva });
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial');
  assert.equal(after.fasi.drive03.kind, 'human_handoff');
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
  const report = readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8');
  assert.match(report, /R02 Voce fallita/);
  assert.match(report, /R03 Voce mai tentata/);
  assert.match(report, /Codice: `askai_da_completare`/g);
  assert.doesNotMatch(report, /askai_non_chiusa/);
  const posts = f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');
  assert.equal(posts.length, 2);
  assert.match(posts[0].args.text, /\nMancano queste 3:\n/);
  assert.doesNotMatch(posts[0].args.text, /in lavorazione|vi avvisiamo/i);
  for (const nome of ['R02 Voce fallita', 'R03 Voce mai tentata']) assert.ok(voci(posts[0].args.text).some(v => v.includes(`${nome}: `)), posts[0].args.text);
});

// Hallyu 2.0 del 07/10: compilati tutti conformi e riletti uguali, una voce della riserva Ask AI chiusa senza passi.
async function askaiPartialFixture(t) {
  const f = await appliedFixture(t);
  const manifestPath = join(f.dir, 'run-manifest.run-AI1.json');
  const { recordPhase } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  const applied = [{ id: 'wf-fixture', name: '[AI1] Nuovo lead', ok: true, nostro: true, impronta: 'fixture-print', version: 4, status: 'draft', stepsOk: true, triggersOk: true }];
  writeFileSync(join(f.dir, 'applied.run-AI1.json'), JSON.stringify(applied));
  recordPhase({ root: f.root, manifestFilePath: manifestPath, phase: 'apply', artifactFile: join(f.dir, 'applied.run-AI1.json'), status: 'passed' });
  const manifest = json(manifestPath);
  manifest.phases.apply.planSha256 = manifest.phases.plan.evidence.sha256;
  manifest.phases.delivery.status = 'failed';
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const { planRecovery } = await import(pathToFileURL(join(ENGINE, 'src', 'run', 'recovery.mjs')));
  const { azionePiano } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'attese.mjs')));
  const planned = planRecovery({ spec: f.spec, manifest, applied, live: [{ name: '[AI1] Nuovo lead', id: 'wf-fixture', status: 'draft' }],
    liveSnapshots: { 'wf-fixture': { id: 'wf-fixture', status: 'draft', impronta: 'fixture-print', version: 4 } },
    riserva: [{ name: '[AI1] R01 Raccolta recensioni', attesa: 'askai_non_chiusa', motivo: '0 step dopo 1 tentativo (causa: salvataggio-ui-assente)' }] });
  const plan = { ...planned, action: azionePiano(planned) };
  assert.equal(plan.action, 'deliver_partial');
  writeFileSync(join(f.dir, 'recovery-plan.run-AI1.json'), JSON.stringify(plan));
  f.state.fasi.apply.exit = 1; f.saveState();
  return { ...f, plan };
}

test('compilati conformi e una voce Ask AI non chiusa: una consegna parziale in 03, una notifica che la dice da completare, senza promettere avvisi', { skip: SOLO_LINUX }, async t => {
  const f = await askaiPartialFixture(t);
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial', JSON.stringify(after.esito));
  assert.equal(after.fasi.drive03.kind, 'human_handoff');
  assert.deepEqual(after.humanHandoff.residui, [{ name: '[AI1] R01 Raccolta recensioni', attesa: 'askai_da_completare' }]);
  assert.deepEqual(mutations(f), []);
  const posts = f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');
  assert.equal(posts.length, 2);
  for (const post of posts) {
    assert.match(post.args.text, /\nManca questa:\n/);
    assert.doesNotMatch(post.args.text, /in lavorazione|vi avvisiamo/i);
    assert.ok(voci(post.args.text).some(v => v.includes("R01 Raccolta recensioni: ")), post.args.text);
    assert.doesNotMatch(JSON.stringify(post), /BLOCCATO/);
  }
  const report = readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8');
  assert.match(report, /CONSEGNATO PARZIALE, 1\/2/);
  assert.match(report, /Codice: `askai_da_completare`/);
});

test('a policy partial refuses a plan bound to another source and does not move or send review', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  const plan = json(join(f.dir, 'recovery-plan.run-AI1.json'));
  plan.sourceSha256 = digest('other source');
  writeFileSync(join(f.dir, 'recovery-plan.run-AI1.json'), JSON.stringify(plan));
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 1);
  assert.match(f.alerts(), /piano di recovery non legato/);
  assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
  assert.equal(f.commands().some(call => call.tool === 'slack' && call.name === 'chat.postMessage'), false);
  assert.equal(f.commands().some(call => call.tool === 'rclone' && call.args[0] === 'copyto'), false);
  assert.deepEqual(mutations(f), []);
});


test('partial CLI bad Drive readback exits nonzero, remains in 02 and resumes without duplicate upload', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  const settingsFile = join(f.root, 'settings.json');
  const settings = json(settingsFile); settings.remoteReviewCorrupt = true;
  writeFileSync(settingsFile, JSON.stringify(settings));
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 1);
  assert.equal(json(settingsFile).stage, '02-in-corso');
  assert.equal(json(settingsFile).uploads.length, 1);
  assert.equal(f.commands().some(call => call.tool === 'slack' && call.name === 'chat.postMessage'), false);
  assert.match(f.alerts(), /file di review Drive/);
  const updated = json(settingsFile); updated.remoteReviewCorrupt = false;
  writeFileSync(settingsFile, JSON.stringify(updated));
  const resumed = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  assert.equal(json(settingsFile).stage, '03-fatto');
  assert.equal(json(settingsFile).uploads.length, 2);
  assert.equal(f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage').length, 2);
  assert.deepEqual(mutations(f), []);
});

test('partial CLI missing DM receipt exits nonzero, preserves outbox and the tick resumes it without repeated channel notification', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  const settingsFile = join(f.root, 'settings.json');
  const settings = json(settingsFile); settings.missingRecipient = true;
  writeFileSync(settingsFile, JSON.stringify(settings));
  const result = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(result.status, 1);
  assert.equal(json(settingsFile).stage, '02-in-corso');
  assert.equal(json(join(f.dir, 'turno.json')).slackDelivery.messages.channel.status, 'sent');
  assert.equal(f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage').length, 1);
  const updated = json(settingsFile); updated.missingRecipient = false;
  writeFileSync(settingsFile, JSON.stringify(updated));
  const prepared = f.run('prepara', '--client', SLUG);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"action":"partial"/m, 'il tick riprende da solo la consegna parziale interrotta');
  const resumed = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  assert.equal(json(settingsFile).stage, '03-fatto');
  assert.equal(f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage').length, 2);
  assert.deepEqual(mutations(f), []);
});

for (const residuo of ['ownership_unproved', 'protected', 'drift']) {
  test(`a recovery whose only residue waits in ${residuo} exits by itself to a partial delivery on the same tick`, { skip: SOLO_LINUX }, async t => {
    const f = await partialHandoffFixture(t, { residuo });
    rmSync(join(f.dir, 'recovery-plan.run-AI1.json'));
    const settingsFile = join(f.root, 'settings.json');
    const settings = json(settingsFile); settings.recoveryPlan = { plan: f.plan };
    writeFileSync(settingsFile, JSON.stringify(settings));
    f.state.worker = { status: 'blocked', implementationRequested: true };
    f.saveState();
    const prepared = f.run('prepara', '--client', SLUG);
    assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m, prepared.stderr);
    const recovered = f.run('recupera', '--client', SLUG, '--foreground');
    assert.equal(recovered.status, 0, recovered.stderr);
    const after = json(join(f.dir, 'turno.json'));
    assert.equal(after.worker.status, 'delivered_partial', JSON.stringify(after.esito));
    assert.deepEqual(after.humanHandoff.residui.map(r => r.attesa), [residuo]);
    assert.match(readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'), new RegExp(`Codice: \`${residuo}\``));
    // L'unica chiamata con --apply e' la recovery della fixture, che col piano parziale non scrive niente.
    assert.deepEqual(mutations(f).map(call => call.args[1]), ['recover']);
    assert.equal(f.alerts(), '');
  });
}

const CLEAN_FULL = '# Consegna Cliente fixture\n\n## Stato: 2/2 conformi al piano e validi per GHL\n\n## Workflow\n\n| # | Nome |\n|---|---|\n| 1 | Nuovo lead |\n| 2 | In trattativa (Corsi finanziati) |\n';

async function promotableFixture(t, { delivery = CLEAN_FULL } = {}) {
  const f = await partialHandoffFixture(t);
  const partial = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(partial.status, 0, partial.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  const { recordPhase, loadManifest } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  const manifestPath = join(f.dir, 'run-manifest.run-AI1.json');
  const write = (phase, name, data) => {
    const file = join(f.dir, name);
    writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    recordPhase({ root: f.root, manifestFilePath: manifestPath, phase, artifactFile: file, status: 'passed' });
  };
  write('apply', 'applied.run-AI1.json', [{ id: 'wf-fixture', name: '[AI1] Nuovo lead', ok: true }, { id: 'uncertain-workflow', name: '[AI1] In trattativa (Corsi finanziati)', ok: true }]);
  const manifest = loadManifest(manifestPath);
  const bound = { planSha256: manifest.phases.plan.evidence.sha256, appliedSha256: manifest.phases.apply.evidence.sha256 };
  write('review', 'review.run-AI1.json', bound);
  write('delivery', 'delivery.run-AI1.md', delivery);
  const posts = () => f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');
  const uploads = () => json(join(f.root, 'settings.json')).uploads;
  const ghlCalls = () => f.commands().filter(call => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs');
  return { ...f, posts, uploads, ghlCalls, state: () => json(join(f.dir, 'turno.json')), queue: () => json(join(f.root, 'artifacts', 'turni', 'queue.json')) };
}

async function atScheduledRetry(f) {
  const { recoveryRetryAt } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'lifecycle.mjs')));
  const state = f.state();
  const retryAt = recoveryRetryAt(state);
  assert.notEqual(retryAt, null, 'una consegna rifallita ha sempre un prossimo tentativo');
  state.recovery.lastAttemptAt = new Date(Date.parse(state.recovery.lastAttemptAt) - (retryAt - Date.now())).toISOString();
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
}

test('a verified full delivery after an accepted handoff is promoted to completed by the automatic path, keeping the handoff history', { skip: SOLO_LINUX }, async t => {
  const f = await promotableFixture(t);
  const partial = f.state();
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"slug":"cliente-fixture".*"action":"finish"/m);
  const finished = f.run('riconcilia', '--client', SLUG, '--foreground');
  assert.equal(finished.status, 0, finished.stderr);
  const after = f.state();
  assert.equal(after.worker.status, 'completed', JSON.stringify(after.esito));
  assert.equal(after.esito.pulito, true);
  assert.match(after.esito.stato, /2\/2 conformi/);
  assert.equal(after.humanHandoff.status, 'superseded');
  assert.equal(after.humanHandoff.approvalSha256, partial.humanHandoff.approvalSha256);
  assert.equal(after.humanHandoff.reportSha256, partial.humanHandoff.reportSha256);
  const by = after.humanHandoff.supersededBy;
  assert.equal(by.type, 'verified-full-delivery');
  assert.ok(Number.isFinite(Date.parse(by.at)));
  assert.equal(by.locationId, LOCATION);
  assert.equal(by.sourceSha256, partial.humanHandoff.binding.sourceSha256);
  assert.equal(by.deliverySha256, digest(CLEAN_FULL));
  assert.deepEqual(by.previous.drive03, partial.fasi.drive03);
  assert.deepEqual(by.previous.consegna, partial.fasi.consegna);
  assert.equal(by.previous.reviewFileId, partial.reviewFileId);
  assert.equal(after.fasi.drive03.kind, undefined, 'completed rests on a new 03 proof, not on the partial one');
  assert.match(after.fasi.consegna.file, /delivery\.run-AI1\.md$/);
  const uploads = f.uploads();
  assert.deepEqual(uploads.filter(u => u.remote.endsWith('.md')).map(u => u.remote.split('/').pop()).sort(), ['delivery.run-AI1.md', 'review.run-AI1.md']);
  const moduli = uploads.filter(u => u.remote.endsWith('.pdf'));
  assert.equal(moduli.length, 2);
  assert.equal(new Set(moduli.map(u => u.id)).size, 2);
  assert.ok(f.posts().slice(0, 2).every(post => post.args.text.includes(moduli[0].id)));
  assert.ok(f.posts().slice(2).every(post => post.args.text.includes(moduli[1].id)));
  assert.ok(uploads.every(u => u.remote.startsWith('fonte:03-fatto/')));
  const full = uploads.find(u => u.remote.endsWith('delivery.run-AI1.md'));
  assert.equal(full.text, readFileSync(join(f.dir, 'delivery.run-AI1.md'), 'utf8'));
  assert.equal(digest(full.text), after.fasi.consegna.sha256);
  const posts = f.posts();
  assert.equal(posts.length, 4);
  assert.deepEqual(posts.slice(2).map(p => p.args.channel), ['CREVIEWERS1', 'DTEST']);
  for (const post of posts.slice(2)) {
    assert.match(post.args.text, /: tutte le 2 automazioni sono pronte, ancora spente\.\nSostituisce la consegna parziale del .* \(1 su 2 scritte nel CRM\)/);
  }
  assert.notEqual(after.slackDelivery.key, partial.slackDelivery.key);
  assert.equal(after.slackHistory.at(-1).key, partial.slackDelivery.key);
  assert.deepEqual(f.ghlCalls(), [], 'promotion never runs a CRM command');
  assert.equal(f.commands().some(call => call.tool === 'hermes'), false);

  const again = f.run('prepara', '--client', SLUG);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /SILENZIO recovery cliente-fixture non eleggibile/);
  assert.equal(f.state().worker.status, 'completed');
  assert.equal(f.uploads().length, 4);
  assert.equal(f.posts().length, 4);
  assert.deepEqual(f.ghlCalls(), []);
});

test('a promotion interrupted after Slack resumes with finish, never recover, and sends nothing twice', { skip: SOLO_LINUX }, async t => {
  const f = await promotableFixture(t);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(f.run('riconcilia', '--client', SLUG, '--foreground').status, 0);
  const crashed = f.state();
  assert.equal(crashed.fasi.slack.status, 'sent');
  delete crashed.fasi.drive03;
  crashed.worker.status = 'finishing';
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(crashed));
  await atScheduledRetry(f);
  const prepared = f.run('prepara', '--client', SLUG);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
  const finished = f.run('riconcilia', '--client', SLUG, '--foreground');
  assert.equal(finished.status, 0, finished.stderr);
  assert.equal(f.state().worker.status, 'completed');
  assert.equal(f.state().humanHandoff.supersededBy.at, crashed.humanHandoff.supersededBy.at);
  assert.equal(f.posts().length, 4);
  assert.equal(f.uploads().length, 4);
  assert.deepEqual(f.ghlCalls(), []);
});

test('a full manifest with an unclean delivery leaves the accepted handoff untouched', { skip: SOLO_LINUX }, async t => {
  const f = await promotableFixture(t, { delivery: CLEAN_FULL.replace('2/2 conformi al piano e validi per GHL', '1/2 conformi al piano e validi per GHL') });
  const before = f.state();
  const prepared = f.run('prepara', '--client', SLUG);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.doesNotMatch(prepared.stdout, /RIPRENDI_CONSEGNA/);
  const { fonteUguale, ...resto } = f.state();
  assert.deepEqual(resto, before, 'only the key of the original read equal is written');
  assert.equal(fonteUguale.length, 5);
  assert.match(f.queue().clients[0].reason, /delivery non pulita/);
  assert.equal(f.queue().clients[0].status, 'delivered_partial');
  assert.equal(f.uploads().length, 2);
  assert.equal(f.posts().length, 2);
  assert.deepEqual(f.ghlCalls(), []);
});

test('a changed Drive source blocks the promotion even with a clean full delivery', { skip: SOLO_LINUX }, async t => {
  const f = await promotableFixture(t);
  const state = f.state();
  impostazioni(f, { originalText: `${json(join(f.root, 'settings.json')).documentText}\nRequisito nuovo dopo la consegna.\n` });
  const prepared = f.run('prepara', '--client', SLUG);
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.doesNotMatch(prepared.stdout, /RIPRENDI_CONSEGNA/);
  const { fonteDopoConsegna, attesa, ...resto } = f.state();
  assert.deepEqual(resto, state, 'only the new version and its warning are written');
  assert.equal(attesa.codice, 'fonte_dopo_consegna');
  assert.ok(fonteDopoConsegna.markdownSha256);
  assert.equal(f.queue().clients[0].status, 'new_revision_pending');
  assert.equal(f.uploads().length, 2);
  assert.equal(f.posts().length, 2);
  assert.deepEqual(f.ghlCalls(), []);
});

const BREAKS = {
  'spec toccato': f => writeFileSync(f.specPath, readFileSync(f.specPath, 'utf8') + '\n'),
  'manifest riscritto': f => {
    const file = join(f.dir, 'run-manifest.run-AI1.json');
    const manifest = json(file); manifest.phases.review.status = 'failed';
    writeFileSync(file, JSON.stringify(manifest));
  },
  'env cambiato': f => writeFileSync(join(f.root, 'clients', `${SLUG}.env`), `GHL_LOCATION_ID=${LOCATION}\nGHL_COMPANY_ID=other-company\nGHL_USER_ID=actor-fixture\n`),
};

for (const [label, breakProof] of Object.entries(BREAKS)) {
  test(`proof broken after supersession (${label}) restores the partial handoff without writing to Drive or Slack`, { skip: SOLO_LINUX }, async t => {
    const f = await promotableFixture(t);
    const partial = f.state();
    const partialReview = readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8');
    const partialUploads = f.uploads();
    const prepared = f.run('prepara');
    assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
    assert.equal(f.state().humanHandoff.status, 'superseded');
    breakProof(f);
    const finished = f.run('riconcilia', '--client', SLUG, '--foreground');
    assert.equal(finished.status, 0, finished.stderr);
    const after = f.state();
    assert.equal(after.humanHandoff.status, 'accepted');
    assert.equal(after.humanHandoff.supersededBy, undefined);
    assert.equal(after.humanHandoff.revertedSupersessions.length, 1);
    assert.match(after.humanHandoff.revertedSupersessions[0].reason, /non piu valida/);
    assert.deepEqual(after.fasi.drive03, partial.fasi.drive03);
    assert.deepEqual(after.fasi.consegna, partial.fasi.consegna);
    assert.equal(after.reviewFileId, partial.reviewFileId);
    assert.deepEqual(after.esito, partial.esito);
    assert.equal(after.worker.status, label === 'spec toccato' ? 'human_handoff' : 'delivered_partial');
    if (label === 'spec toccato') {
      // The historical partial remains accepted, not a current proof for changed spec bytes.
      assert.equal(after.humanHandoff.binding.specSha256, partial.humanHandoff.binding.specSha256);
      assert.notEqual(digest(readFileSync(f.specPath)), after.humanHandoff.binding.specSha256);
      assert.notEqual(digest(readFileSync(f.specPath)), json(join(f.dir, 'run-manifest.run-AI1.json')).specSha256);
    }
    assert.equal(readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'), partialReview);
    assert.deepEqual(f.uploads(), partialUploads);
    assert.equal(f.posts().length, 2, 'no Slack message after the broken proof');
    assert.deepEqual(f.ghlCalls(), []);
  });
}

test('a supersedable handoff not chosen in the tick stays accepted on disk', { skip: SOLO_LINUX }, async t => {
  const f = await promotableFixture(t);
  const settings = json(join(f.root, 'settings.json')); settings.extraFolders = [{ Name: 'Other folder', ID: 'other-id' }];
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  mkdirSync(join(f.root, 'artifacts', 'other-client'));
  writeFileSync(join(f.root, 'artifacts', 'other-client', 'turno.json'), JSON.stringify({ slug: 'other-client', owner: 'unrelated-owner', run: 'AI1', inizio: '2020-01-01T00:00:00Z',
    intake: { locationId: 'other-location-id-0000', sourceSha256: digest('document-fixture'), markdownSha256: json(join(f.root, 'settings.json')).markdownSha256 }, drive: { cartella: 'Other folder', id: 'other-id', originale: 'originale.txt' }, fasi: { apply: { exit: 1 } } }));
  const before = f.state();
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"slug":"other-client"/m);
  const { fonteUguale, ...resto } = f.state();
  assert.deepEqual(resto, before, 'only the key of the original read equal is written');
  assert.equal(fonteUguale.length, 5);
  assert.equal(f.state().humanHandoff.status, 'accepted');
});

test('an unreadable access block holds only its own client, and the scan goes on with the others', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  f.state.esito = { pulito: false };
  f.state.worker = { status: 'completed', implementationRequested: true };
  f.saveState();
  writeFileSync(join(f.dir, 'recovery-access.json'), '{"client": "cliente-fixture", troncato');
  const settings = json(join(f.root, 'settings.json')); settings.extraFolders = [{ Name: 'Other folder', ID: 'other-id' }];
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  mkdirSync(join(f.root, 'artifacts', 'other-client'));
  writeFileSync(join(f.root, 'artifacts', 'other-client', 'turno.json'), JSON.stringify({ slug: 'other-client', owner: 'unrelated-owner', run: 'AI1', inizio: '2020-01-01T00:00:00Z',
    intake: { locationId: 'other-location-id-0000', sourceSha256: digest('document-fixture'), markdownSha256: json(join(f.root, 'settings.json')).markdownSha256 }, drive: { cartella: 'Other folder', id: 'other-id', originale: 'originale.txt' }, fasi: { apply: { exit: 1 } } }));
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"slug":"other-client"/m);
  const queued = json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients.map(c => c.slug).sort();
  assert.deepEqual(queued, ['cliente-fixture', 'other-client']);
});

test('a superseded finish that fails twice is still resumed at its scheduled retry', { skip: SOLO_LINUX }, async t => {
  const f = await promotableFixture(t);
  const settingsFile = join(f.root, 'settings.json');
  const corrupt = value => { const s = json(settingsFile); s.remoteReviewCorrupt = value; writeFileSync(settingsFile, JSON.stringify(s)); };
  corrupt(true);
  for (const attempt of [1, 2]) {
    if (attempt > 1) await atScheduledRetry(f);
    assert.match(f.run('prepara', '--client', SLUG).stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m, `tentativo ${attempt}`);
    f.run('riconcilia', '--client', SLUG, '--foreground');
    assert.match(f.state().esito.errore, /file di review Drive/);
    assert.equal(f.state().recovery.attempts, attempt);
  }
  assert.equal(f.posts().length, 2);
  corrupt(false);
  await atScheduledRetry(f);
  assert.match(f.run('prepara', '--client', SLUG).stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
  assert.equal(f.run('riconcilia', '--client', SLUG, '--foreground').status, 0);
  assert.equal(f.state().worker.status, 'completed');
  assert.equal(f.posts().length, 4);
  assert.deepEqual(f.ghlCalls(), []);
});

test('a failure during the superseded finish before 03 restores delivered_partial, and the next tick completes', { skip: SOLO_LINUX }, async t => {
  const f = await promotableFixture(t);
  const partial = f.state();
  const settingsFile = join(f.root, 'settings.json');
  const corrupt = value => { const s = json(settingsFile); s.remoteReviewCorrupt = value; writeFileSync(settingsFile, JSON.stringify(s)); };
  assert.equal(f.run('prepara').status, 0);
  corrupt(true);
  f.run('riconcilia', '--client', SLUG, '--foreground');
  const failed = f.state();
  assert.match(failed.esito.errore, /file di review Drive/);
  assert.equal(failed.humanHandoff.status, 'accepted');
  assert.match(failed.humanHandoff.revertedSupersessions[0].reason, /consegna completa interrotta/);
  assert.deepEqual(failed.fasi.drive03, partial.fasi.drive03);
  assert.equal(failed.reviewFileId, partial.reviewFileId);
  const { completionStatus } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'lifecycle.mjs')));
  assert.equal(completionStatus(failed), 'delivered_partial');
  assert.equal(f.posts().length, 2);
  corrupt(false);
  await atScheduledRetry(f);
  const prepared = f.run('prepara', '--client', SLUG);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
  assert.equal(f.run('riconcilia', '--client', SLUG, '--foreground').status, 0);
  assert.equal(f.state().worker.status, 'completed');
  assert.equal(f.state().humanHandoff.status, 'superseded');
  assert.equal(f.posts().length, 4);
  assert.deepEqual(f.ghlCalls(), []);
});

// --- ATTESE: l'orologio delle attese sul tick reale ---------------------------------------

async function suspendedFixture(t, { attempts = 5, lastAttemptAt = new Date(Date.now() - 60_000).toISOString() } = {}) {
  const f = await appliedFixture(t);
  f.state.esito = { pulito: false, stato: '## Stato: BLOCCATO' };
  f.state.reviewFileId = 'fixture-review-file';
  f.state.worker = { status: 'blocked', implementationRequested: true };
  f.state.recovery = { action: 'recover', attempts, lastAttemptAt };
  f.saveState();
  writeFileSync(join(f.dir, 'recovery-access.json'), JSON.stringify({ client: SLUG, locationId: LOCATION, state: 'blocked',
    evidence: 'ACCOUNT_SUSPENDED', blockedAt: '2026-10-03T03:52:59.080Z' }));
  return { ...f, state: () => json(join(f.dir, 'turno.json')),
    alerts: () => existsSync(join(f.root, 'alerts-recorded.txt')) ? readFileSync(join(f.root, 'alerts-recorded.txt'), 'utf8') : '' };
}

test('a suspended client written before ATTESE starts its clock at the first tick, with no message', { skip: SOLO_LINUX }, async t => {
  const f = await suspendedFixture(t);
  const before = Date.now();
  assert.equal(f.run('prepara').status, 0);
  const first = f.state().attesa;
  assert.equal(first.codice, 'access_blocked');
  assert.ok(Date.parse(first.dal) >= before - 1000, `dal ${first.dal} deve essere adesso, non il blocco del 03/10`);
  assert.equal(Date.parse(first.scadenzaAt) - Date.parse(first.dal), 72 * 60 * 60_000);
  assert.equal(first.esito, null);
  assert.equal(f.run('prepara').status, 0);
  assert.deepEqual(f.state().attesa, first, 'un secondo tick non riavvia l\'orologio');
  assert.equal(f.alerts(), '');
  assert.equal(f.commands().filter(call => call.tool === 'slack').length, 0);
});

test('a closed client is not rewritten by the attese clock', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  const before = readFileSync(join(f.dir, 'turno.json'), 'utf8');
  f.tick();
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), before);
  assert.equal(json(join(f.dir, 'turno.json')).attesa, undefined);
});

// --- ATTESE: ogni attesa del cliente esce da sola dopo la sua scadenza ----------------------
// L'orologio iniettato e' quello registrato: il test porta indietro `t.attesa`, come
// atScheduledRetry porta indietro `lastAttemptAt`.

function scaduta(f, ms = 1) {
  const state = json(join(f.dir, 'turno.json'));
  state.attesa.scadenzaAt = new Date(Date.now() - ms).toISOString();
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
}
const alertsOf = f => existsSync(join(f.root, 'alerts-recorded.txt')) ? readFileSync(join(f.root, 'alerts-recorded.txt'), 'utf8') : '';
const posts = f => f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');

test('access_blocked: after 72 hours the client leaves the queue with one alert and no Slack, and comes back when the block is removed', { skip: SOLO_LINUX }, async t => {
  const f = await suspendedFixture(t);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(f.state().attesa.codice, 'access_blocked');
  // Come oak-street-bakery: impronta gia' registrata dal primo tick e 8 tentativi consumati prima.
  const spesi = f.state(); assert.ok(spesi.recovery.fingerprint); spesi.recovery.attempts = 8;
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(spesi));
  liberaLock(f.root);
  scaduta(f);
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stderr);
  assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA/);
  const after = f.state();
  assert.equal(after.attesa.esito.uscita, 'fuori_coda');
  assert.match(after.attesa.esito.riga, /avviso: inviato/);
  assert.match(f.alerts(), /attesa access_blocked scaduta[\s\S]*Rientra quando il blocco API risulta risolto/);
  assert.equal(posts(f).length, 0, 'D3: nessuna notifica ai revisori');
  const queued = json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients.find(c => c.slug === SLUG);
  assert.match(queued.reason, /fuori coda/);
  assert.equal(queued.attesa, 'access_blocked');
  assert.equal(f.run('prepara').status, 0);
  assert.equal(f.alerts().match(/attesa access_blocked scaduta/g).length, 1, 'un solo avviso');
  rmSync(join(f.dir, 'recovery-access.json'));
  const back = f.run('prepara');
  assert.match(back.stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m, 'il blocco tolto rimette il cliente in coda');
  assert.notEqual(f.state().attesa?.codice, 'access_blocked');
});

test('human_handoff: a partial delivery whose proof no longer holds warns the operator once', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
  const state = json(join(f.dir, 'turno.json'));
  assert.equal(state.worker.status, 'delivered_partial');
  state.fasi.consegna.sha256 = 'review-riscritta';
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  liberaLock(f.root);
  assert.equal(f.run('prepara').status, 0);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.attesa?.codice, 'human_handoff');
  assert.equal(after.attesa.esito.uscita, 'avviso');
  assert.equal(f.run('prepara').status, 0);
  assert.equal(alertsOf(f).match(/attesa human_handoff scaduta/g)?.length, 1, 'un solo avviso');
  assert.deepEqual(mutations(f), []);
});

async function retryFixture(t, attempts) {
  const f = await suspendedFixture(t, { attempts });
  rmSync(join(f.dir, 'recovery-access.json'));
  return f;
}

test('recovery_retry: after 8 attempts without a deliverable plan the client leaves the queue with the last error, and recovery-force brings it back', { skip: SOLO_LINUX }, async t => {
  const f = await retryFixture(t, 8);
  const entered = f.run('prepara');
  assert.match(entered.stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m, 'un record con 8 tentativi non esce al primo tick');
  assert.equal(f.state().attesa.codice, 'recovery_retry');
  liberaLock(f.root);
  const state = f.state(); state.recovery.attempts = 8; state.recovery.lastError = 'recovery source evidence invalid: fixture';
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stderr);
  assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA/);
  assert.equal(f.state().attesa.codice, 'recovery_retry');
  assert.match(f.state().attesa.esito.riga, /nessun piano da consegnare: fuori coda/);
  assert.match(f.alerts(), /attesa recovery_retry scaduta[\s\S]*recovery source evidence invalid: fixture/);
  assert.deepEqual(mutations(f), []);
  assert.doesNotMatch(f.run('prepara').stdout, /RIPRENDI_CONSEGNA/, 'fuori coda finche\' non arriva un input nuovo');
  appendFileSync(join(f.root, 'slack.fixture.yaml'), '# config Hermes cambiata\n');
  assert.doesNotMatch(f.run('prepara').stdout, /RIPRENDI_CONSEGNA/, 'la config Slack di Hermes non e\' un input del cliente');
  writeFileSync(join(f.dir, 'recovery-force'), '');
  const forced = f.run('prepara');
  assert.match(forced.stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m, 'touch recovery-force lo rimette in coda');
  assert.equal(f.state().attesa.esito, null, 'l\'attesa riparte da capo');
});

const impostazioni = (f, changes) => {
  const file = join(f.root, 'settings.json');
  writeFileSync(file, JSON.stringify({ ...json(file), ...changes }));
};
const inCoda = f => json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients.find(c => c.slug === SLUG);

async function fuoriCodaFixture(t) {
  const f = await retryFixture(t, 8);
  assert.match(f.run('prepara').stdout, /^RIPRENDI_CONSEGNA /m);
  liberaLock(f.root);
  const state = f.state(); state.recovery.attempts = 8; state.recovery.lastError = 'recovery source evidence invalid: fixture';
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  assert.equal(f.run('prepara').status, 0);
  assert.match(f.state().attesa.esito.riga, /nessun piano da consegnare: fuori coda/);
  return f;
}

test('a Drive listing without the original leaves a client out of the queue untouched, like Manfrini on 07/10', { skip: SOLO_LINUX }, async t => {
  const f = await fuoriCodaFixture(t);
  const prima = f.state(), alert = f.alerts(), slack = posts(f).length;
  impostazioni(f, { originaleAssente: 'sempre' });
  for (const giro of [1, 2]) {
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, tick.stderr);
    assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA/, `giro ${giro}: un originale non elencato non e' un input nuovo`);
    assert.deepEqual(f.state().attesa, prima.attesa, `giro ${giro}: l'attesa resta quella di prima`);
    assert.deepEqual(f.state().recovery, prima.recovery, `giro ${giro}: tentativi e sourceChanged invariati`);
    assert.equal(inCoda(f).reason, 'originale assente nel listing di Drive: riprovo al prossimo tick');
  }
  impostazioni(f, { originaleAssente: 'listing' });
  assert.doesNotMatch(f.run('prepara').stdout, /RIPRENDI_CONSEGNA/, 'la rilettura della cartella trova l\'originale');
  assert.deepEqual(f.state().attesa, prima.attesa);
  assert.deepEqual(f.state().recovery, prima.recovery);
  assert.match(inCoda(f).reason, /^fuori coda dal /);
  impostazioni(f, { originaleAssente: null });
  assert.doesNotMatch(f.run('prepara').stdout, /RIPRENDI_CONSEGNA/, 'l\'originale tornato nel listing non e\' un input nuovo');
  assert.deepEqual(f.state().attesa, prima.attesa);
  assert.ok(f.alerts().startsWith(alert));
  assert.equal((f.alerts().match(/originale assente su Drive/g) ?? []).length, 1, 'un avviso, con chiave stabile: non uno per tick');
  assert.equal(posts(f).length, slack, 'nessuno Slack');
  assert.deepEqual(mutations(f), []);
});

test('a Drive read error on a due client is not a changed source: no attempt spent, retried at the next tick', { skip: SOLO_LINUX }, async t => {
  const f = await suspendedFixture(t, { attempts: 1, lastAttemptAt: new Date(Date.now() - 24 * 60 * 60_000).toISOString() });
  rmSync(join(f.dir, 'recovery-access.json'));
  impostazioni(f, { catOriginaleFallisce: true });
  const prima = f.state();
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stderr);
  assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA/);
  assert.equal(f.state().recovery.sourceChanged, undefined, 'un 500 di Drive non e\' una fonte cambiata');
  assert.equal(f.state().recovery.lastAttemptAt, prima.recovery.lastAttemptAt, 'nessun tentativo consumato');
  assert.notEqual(f.state().attesa?.codice, 'source_changed');
  assert.equal(inCoda(f).reason, 'originale illeggibile su Drive: riprovo al prossimo tick');
  const fonte = readFileSync(join(f.root, 'artifacts', 'turni', 'timings.jsonl'), 'utf8').trim().split('\n').map(r => JSON.parse(r)).findLast(r => r.phase === 'scan:fonte-candidato');
  assert.equal(fonte?.code, 1, 'la durata della fonte illeggibile porta code 1');
  impostazioni(f, { catOriginaleFallisce: false });
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  assert.match(f.run('prepara').stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m, 'al tick dopo riprende');
  assert.equal(f.state().recovery.sourceChanged, undefined);
});

test('riga E: an original really rewritten on Drive closes a run with CRM writes, and its drafts stay', { skip: SOLO_LINUX }, async t => {
  const f = await fuoriCodaFixture(t);
  const scrittureprima = mutations(f).length;
  impostazioni(f, { originalText: `# Cliente fixture\n\nLocation ID: ${LOCATION}\n\nDocumento riscritto dal cliente.\n` });
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stderr);
  assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA/);
  const state = f.state();
  assert.deepEqual([state.chiusura.motivo, state.chiusura.crm], ['fonte_cambiata', 'scritture_possibili']);
  assert.equal(json(join(f.root, 'settings.json')).stage, '01-da-implementare');
  assert.match(f.alerts(), /scritture CRM presenti: i draft \[AI1\] restano intatti/);
  assert.equal(mutations(f).length, scrittureprima, 'no CRM write on closure');
});

test('a corrupt remote document is unreadable, not proof of a changed source', { skip: SOLO_LINUX }, async t => {
  const f = await suspendedFixture(t, { attempts: 1, lastAttemptAt: new Date(Date.now() - 24 * 60 * 60_000).toISOString() });
  rmSync(join(f.dir, 'recovery-access.json'));
  impostazioni(f, { originalText: '%PDF-1.4\ncorrupt' });
  const before = f.state();
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /RIPRENDI_CONSEGNA/);
  assert.equal(f.state().recovery.sourceChanged, undefined);
  assert.equal(f.state().recovery.lastAttemptAt, before.recovery.lastAttemptAt);
  assert.equal(inCoda(f).reason, 'originale illeggibile su Drive: riprovo al prossimo tick');
});

test('recovery_retry: after 24 hours with a deliverable plan the tick delivers in partial', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  f.state.esito = { pulito: false, stato: '## Stato: BLOCCATO' };
  f.state.reviewFileId = 'fixture-review-file';
  f.state.worker = { status: 'blocked', implementationRequested: true };
  f.state.recovery = { action: 'recover', attempts: 2, lastAttemptAt: new Date().toISOString() };
  f.saveState();
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).attesa.codice, 'recovery_retry');
  scaduta(f);
  const tick = f.run('prepara');
  assert.match(tick.stdout, /^RIPRENDI_CONSEGNA .*"action":"partial"/m, tick.stderr);
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).attesa, undefined, 'consegnato: il tick dopo toglie l\'attesa');
});

test('author_failed: quattro tentativi contati portano fuori coda con BLOCCATO.md, e i tick dopo non ne aggiungono', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  f.state.author = { attempts: 3, status: 'failed', error: 'autore fallito o scaduto dopo 720 secondi', feedback: { kind: 'semantic-review', issues: [] } };
  f.saveState();
  liberaLock(f.root);
  const first = f.run('prepara');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^SCRIVI_SPEC /m, 'con un tentativo residuo il tick riparte dall\'autore');
  let state = json(join(f.dir, 'turno.json'));
  state.author = { ...state.author, attempts: 4, status: 'failed', error: 'autore fallito al quarto tentativo' };
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  liberaLock(f.root);
  const second = f.run('prepara');
  assert.equal(second.status, 0, second.stderr);
  assert.doesNotMatch(second.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
  state = json(join(f.dir, 'turno.json'));
  assert.equal(state.attesa.codice, 'author_failed');
  assert.equal(state.attesa.esito.uscita, 'fuori_coda');
  const bloccato = json(join(f.root, 'settings.json')).uploads.find(u => u.remote.endsWith('/BLOCCATO.md'));
  assert.match(bloccato.text, /autore fallito al quarto tentativo/);
  assert.match(bloccato.text, /NOTE\.md[\s\S]*documento originale/);
  assert.match(bloccato.text, /li riaprono anche[\s\S]*specs\/[\s\S]*recovery-force[\s\S]*blocco d.accesso API/, 'il messaggio nomina ogni input che riapre i tentativi');
  assert.doesNotMatch(bloccato.text, /riprova --cartella/);
  assert.match(f.commands().length && alertsOf(f), /attesa author_failed scaduta/);
  assert.equal(posts(f).length, 0, 'nessuna review BLOCCATO ai revisori');
  for (const tick of [1, 2]) {
    liberaLock(f.root);
    const again = f.run('prepara');
    assert.equal(again.status, 0, again.stderr);
    assert.doesNotMatch(again.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/, `tick ${tick} dopo l'uscita`);
    assert.equal(json(join(f.dir, 'turno.json')).author.attempts, 4);
  }
  writeFileSync(join(f.dir, 'recovery-force'), '');
  liberaLock(f.root);
  const forzato = f.run('prepara');
  assert.equal(forzato.status, 0, forzato.stderr);
  assert.match(forzato.stdout, /^SCRIVI_SPEC /m, 'recovery-force e\' un input nuovo: riapre quattro tentativi, come NOTE.md');
  assert.deepEqual(json(join(f.dir, 'turno.json')).authorWindows.map(w => [w.base, w.reason]), [[4, 'input nuovo dopo author_failed']]);
  assert.equal(alertsOf(f).match(/attesa author_failed scaduta/g).length, 1, 'il rientro non rimanda l\'avviso dell\'uscita');
  assert.deepEqual(mutations(f), []);
});

test('un fallimento di infrastruttura dell\'autore non consuma uno dei quattro tentativi', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  f.state.authorHistory = [1, 2, 3].map(attempts => ({ attempts, status: 'failed', failureKind: 'exit' }));
  f.state.author = { attempts: 4, status: 'failed', failureKind: 'spawn', error: 'avvio autore fallito: ENOENT' };
  f.saveState();
  liberaLock(f.root);
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stderr);
  assert.match(tick.stdout, /^SCRIVI_SPEC /m);
  assert.equal(json(join(f.dir, 'turno.json')).attesa, undefined);
  assert.deepEqual(mutations(f), []);
});

test('author_failed partial: uploaded BLOCCATO explains source-bound correction without blaming a valid source', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  f.state.author = { attempts: 3, status: 'failed', error: 'spec parziale salvato: completare la fonte' };
  f.saveState();
  liberaLock(f.root);
  assert.match(f.run('prepara').stdout, /^SCRIVI_SPEC /m);
  const recovered = json(join(f.dir, 'turno.json'));
  recovered.author = { ...recovered.author, attempts: 4, status: 'failed', error: 'spec incompleto: authoring_progress.complete=false' };
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(recovered));
  liberaLock(f.root);
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
  const remote = `fonte:02-in-corso/${f.state.drive.cartella}/BLOCCATO.md`;
  const uploaded = json(join(f.root, 'settings.json')).uploads.find(u => u.remote === remote);
  assert.ok(uploaded, 'BLOCCATO uploaded to the exact fixture folder');
  assert.equal(uploaded.text, readFileSync(join(f.dir, 'BLOCCATO.md'), 'utf8'));
  assert.match(uploaded.text, /spec incompleto non dimostra che il documento sorgente sia invalido/);
  assert.match(uploaded.text, /candidate completo in un file distinto/);
  assert.ok(uploaded.text.includes(`artifacts/${SLUG}/spec-correction.run-AI1.json`));
  assert.match(uploaded.text, /Non sovrascrivere lo spec canonico o gli archivi/);
  assert.match(uploaded.text, /candidate non equivale ad approvazione e non autorizza apply/);
  assert.match(uploaded.text, /node agent\/scripts\/turno-worker\.mjs --owner <owner> --resume-client cliente-fixture --review-correction --by "<operatore>" --reason "<motivazione>"/);
  assert.match(uploaded.text, /source-bound[\s\S]*binding[\s\S]*review semantica indipendente/);
  assert.match(uploaded.text, /fonte valida non richiede modifiche/);
  assert.match(uploaded.text, /riprendi --client cliente-fixture/);
  const state = json(join(f.dir, 'turno.json'));
  assert.equal(state.author.attempts, 4);
  assert.equal(state.attesa.esito.uscita, 'fuori_coda');
  liberaLock(f.root);
  assert.doesNotMatch(f.run('prepara').stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
  assert.equal(json(join(f.dir, 'turno.json')).author.attempts, 4);
  assert.deepEqual(mutations(f), []);
});

test('author_failed rientra quando cambia NOTE.md e passa la nota al nuovo packet', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  f.state.author = { attempts: 3, status: 'failed', error: 'autore fallito o scaduto dopo 720 secondi' };
  f.saveState();
  liberaLock(f.root);
  assert.match(f.run('prepara').stdout, /^SCRIVI_SPEC /m);
  let state = json(join(f.dir, 'turno.json'));
  state.author = { ...state.author, attempts: 4, status: 'failed', error: 'autore fallito al quarto tentativo' };
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  liberaLock(f.root);
  const blocked = f.run('prepara');
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.doesNotMatch(blocked.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
  assert.equal(json(join(f.dir, 'turno.json')).attesa.codice, 'author_failed');
  const blockedText = json(join(f.root, 'settings.json')).uploads.find(u => u.remote.endsWith('/BLOCCATO.md')).text;
  assert.match(blockedText, /NOTE\.md[\s\S]*documento originale/);
  assert.doesNotMatch(blockedText, /riprova --cartella/);
  const before = json(join(f.dir, 'turno.json'));
  liberaLock(f.root);
  const unchanged = f.run('prepara');
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.doesNotMatch(unchanged.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
  assert.deepEqual(json(join(f.dir, 'turno.json')).attesa, before.attesa);

  impostazioni(f, { notes: 'Rientro: correggere il passaggio in Bozza non accettata.\n' });
  liberaLock(f.root);
  const resumed = f.run('prepara');
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.match(resumed.stdout, /^SCRIVI_SPEC /m);
  state = json(join(f.dir, 'turno.json'));
  assert.deepEqual(state.authorWindows.map(row => [row.base, row.reason]), [[4, 'input nuovo dopo author_failed']]);
  assert.equal(readFileSync(join(f.dir, 'authoring.run-AI1.md'), 'utf8'), 'Rientro: correggere il passaggio in Bozza non accettata.\n');
  assert.ok(f.commands().some(call => call.tool === 'rclone' && call.args[0] === 'cat' && call.args.at(-1).endsWith('/NOTE.md')));
});

test('author_failed: un documento corretto chiude la run senza bruciare una finestra autore, e l\'intake lo riprende come AI-bis', { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  f.state.author = { attempts: 3, status: 'failed', error: 'autore fallito o scaduto dopo 720 secondi' };
  f.saveState();
  assert.match(f.run('prepara').stdout, /^SCRIVI_SPEC /m);
  const state = json(join(f.dir, 'turno.json'));
  state.author = { ...state.author, attempts: 4, status: 'failed', error: 'autore fallito al quarto tentativo' };
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  liberaLock(f.root);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).attesa.codice, 'author_failed');
  const bloccato = json(f.settingsPath).driveFolders['02-in-corso'][0].files['BLOCCATO.md'].text;
  assert.match(bloccato, /NOTE\.md nuova o aggiornata[^.]*riapre quattro tentativi dell'autore sulla stessa run AI1/);
  assert.match(bloccato, /documento originale corretto[^.]*chiude la run AI1/);
  assert.match(bloccato, /run nuova/);
  assert.doesNotMatch(bloccato, /Non sostituire ne' modificare il documento originale/);

  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  const s = json(f.settingsPath);
  s.driveFolders['02-in-corso'][0].files[s.originalFile] = { id: 'original-v2', text: nuovo };
  s.documentText = nuovo;
  writeFileSync(f.settingsPath, JSON.stringify(s));
  liberaLock(f.root);
  const chiusura = f.run('prepara');
  assert.equal(chiusura.status, 0, chiusura.stderr);
  assert.doesNotMatch(chiusura.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
  const chiuso = json(join(f.dir, 'turno.json'));
  assert.deepEqual([chiuso.chiusura.motivo, chiuso.chiusura.crm, chiuso.chiusura.fonteNuova.markdownSha256], ['fonte_cambiata', 'nessuna_scrittura', digest(nuovo)]);
  assert.equal(chiuso.authorWindows, undefined, 'no author window is spent on a document that closes the run');
  assert.equal(chiuso.author.attempts, 4);
  assert.deepEqual(f.drive(), { '01-da-implementare': [`${f.s.folder}#${f.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
  assert.equal(json(f.settingsPath).driveFolders['01-da-implementare'][0].files['BLOCCATO.md'], undefined, 'the BLOCCATO.md of the closed run does not travel to 01');
  assert.match(alertsOf(f), /run AI1 chiusa[\s\S]*nessuna scrittura CRM/);
  assert.equal(posts(f).length, 0, 'no BLOCCATO review to the reviewers');

  liberaLock(f.root);
  const ripresa = f.run('prepara');
  assert.equal(ripresa.status, 0, ripresa.stderr);
  assert.match(ripresa.stdout, /^SCRIVI_SPEC /m);
  const nuova = json(join(f.dir, 'turno.json'));
  assert.deepEqual([nuova.run, nuova.intake.markdownSha256, nuova.author], ['AI-bis', digest(nuovo), undefined]);
  assert.equal(json(join(f.dir, 'run-history/AI1/root/artifacts', SLUG, 'turno.json')).chiusura.motivo, 'fonte_cambiata');
  assert.deepEqual(mutations(f), []);
});

test('awaiting_recipient: after 2 hours the channel post counts as the notification and the client completes', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  const settings = json(join(f.root, 'settings.json')); settings.missingRecipient = true;
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  assert.equal(f.run('riconcilia', '--client', SLUG).status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'awaiting_recipient');
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).attesa.codice, 'awaiting_recipient');
  liberaLock(f.root);
  scaduta(f);
  const tick = f.run('prepara');
  assert.match(tick.stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m, tick.stderr);
  assert.ok(json(join(f.dir, 'turno.json')).slackDelivery.soloCanale);
  assert.equal(f.run('riconcilia', '--client', SLUG, '--foreground').status, 0);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'completed', JSON.stringify(after.esito));
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
  assert.deepEqual(posts(f).map(p => p.args.channel), ['CREVIEWERS1'], 'solo canale, una volta');
  assert.match(readFileSync(join(f.dir, 'delivery.run-AI1.md'), 'utf8'), /## Destinatario della review[\s\S]*non risolto/);
});

for (const [codice, rompi] of [
  ['notification_pending', s => { s.slackDelivery.messages.dm = { ...s.slackDelivery.messages.dm, status: 'uncertain' }; }],
  ['delivery_pending', s => { delete s.fasi.consegna.sha256; }],
]) {
  test(`${codice}: after 24 hours the operator gets one alert and the retries go on`, { skip: SOLO_LINUX }, async t => {
    const f = await appliedFixture(t);
    assert.equal(f.run('riconcilia', '--client', SLUG).status, 0);
    const settings = json(join(f.root, 'settings.json')); settings.stage = '02-in-corso';
    for (const u of settings.uploads) u.remote = u.remote.replace('03-fatto', '02-in-corso');
    writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
    const state = json(join(f.dir, 'turno.json'));
    delete state.fasi.drive03; rompi(state);
    state.recovery = { action: 'finish', attempts: 1, lastAttemptAt: new Date().toISOString() };
    writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
    assert.equal(f.run('prepara').status, 0);
    assert.equal(json(join(f.dir, 'turno.json')).attesa.codice, codice);
    assert.equal(alertsOf(f), '');
    liberaLock(f.root);
    scaduta(f);
    assert.equal(f.run('prepara').status, 0);
    const after = json(join(f.dir, 'turno.json'));
    assert.equal(after.attesa.esito.uscita, 'avviso');
    assert.match(alertsOf(f), new RegExp(`attesa ${codice} scaduta`));
    assert.match(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients[0].reason ?? '', /prossimo tentativo/, 'resta in coda col suo backoff');
  });
}

test('intake_transitorio: a transient intake block retries by itself with backoff, and stays blocked after 24 hours', { skip: SOLO_LINUX }, t => {
  const f = accessBlockedFixture(t);
  const registro = [join(f.root, 'artifacts', 'turni', 'segnalate'), join(f.root, 'artifacts', 'turni', 'segnalate.json')];
  const entry = () => Object.values(leggiRegistro(...registro))[0];
  assert.equal(entry().attesa, 'intake_transitorio');
  assert.equal(f.commands().some(call => call.tool === 'hermes'), false, 'nessun avviso finche resta un ritento');
  assert.match(json(join(f.dir, 'turno.json')).esito.alert, /rimandato.*fallimento definitivo/);
  assert.equal(entry().tentativi, 1);
  assert.ok(Date.parse(entry().riprovaDopo) - Date.now() > 14 * 60_000);
  const bloccato = json(join(f.root, 'settings.json')).uploads.find(u => u.remote.endsWith('/BLOCCATO.md')).text;
  assert.match(bloccato, /Blocco transitorio: il turno ritenta da solo/);
  const rewind = (change) => { for (const [k, v] of Object.entries(leggiRegistro(...registro))) { change(v); scriviVoce(registro[0], k, v); } };
  liberaLock(f.root);
  const intake = json(join(f.root, 'settings.json')); intake.inboxIntake = true; writeFileSync(join(f.root, 'settings.json'), JSON.stringify(intake));
  assert.match(f.run('prepara').stdout, /^SILENZIO/m, 'prima del ritento resta ferma');
  rewind(e => { e.riprovaDopo = new Date(Date.now() - 1).toISOString(); });
  const retried = f.run('prepara');
  assert.match(retried.stdout, /^BLOCCATO accesso location non confermato/m, 'al ritento rifa l\'intake');
  assert.equal(entry().tentativi, 2);
  assert.equal(f.commands().some(call => call.tool === 'hermes'), false, 'anche il secondo blocco ha un ritento');
  liberaLock(f.root);
  rewind(e => { e.primaAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString(); e.riprovaDopo = new Date(Date.now() - 1).toISOString(); });
  const settings = json(join(f.root, 'settings.json')); settings.identityExit = 0; writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  assert.doesNotMatch(f.run('prepara').stdout, /^BLOCCATO/m, 'l\'ultimo ritento parte');
  liberaLock(f.root);
});

test('intake_transitorio: the definitive failure alerts once even with an earlier legacy warning', { skip: SOLO_LINUX }, t => {
  const f = accessBlockedFixture(t);
  const registro = [join(f.root, 'artifacts', 'turni', 'segnalate'), join(f.root, 'artifacts', 'turni', 'segnalate.json')];
  for (const [k, v] of Object.entries(leggiRegistro(...registro))) {
    scriviVoce(registro[0], k, { ...v, primaAt: new Date(Date.now() - 25 * 60 * 60_000).toISOString(), riprovaDopo: new Date(Date.now() - 1).toISOString() });
    const legacy = `bloccato:${k}:${v.config}:accesso location non confermato:INTAKE_ACCESS ${JSON.stringify({ name: 'Cliente fixture', locationId: LOCATION })}`;
    writeFileSync(join(f.root, 'artifacts', 'turni', 'avvisi.json'), JSON.stringify({ [digest(legacy)]: { at: new Date().toISOString(), testo: legacy } }));
  }
  const sentBefore = f.commands().filter(call => call.tool === 'hermes').length;
  liberaLock(f.root);
  const intake = json(join(f.root, 'settings.json')); intake.inboxIntake = true; writeFileSync(join(f.root, 'settings.json'), JSON.stringify(intake));
  assert.match(f.run('prepara').stdout, /^BLOCCATO accesso location non confermato/m);
  assert.equal(Object.values(leggiRegistro(...registro))[0].riprovaDopo, undefined, 'niente piu ritento');
  assert.equal(f.commands().filter(call => call.tool === 'hermes').length, sentBefore + 1, 'il dedup legacy non sopprime l avviso definitivo');
  assert.equal(json(join(f.dir, 'turno.json')).esito.alert, 'inviato');
  assert.match(alertsOf(f), /accesso location non confermato/);
  liberaLock(f.root);
  assert.match(f.run('prepara').stdout, /^SILENZIO/m);
  assert.equal(f.commands().filter(call => call.tool === 'hermes').length, sentBefore + 1, 'il tick seguente non ripete l avviso');
});

async function writtenApplyAfterFailedImplement(t) {
  const f = fixture(t, { applyExit: 1 });
  const { initializeManifest, recordPhase, sha256File } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  const init = initializeManifest({ root: f.root, artifactsDir: f.dir, client: SLUG, location: LOCATION, run: 'AI1', specPath: f.specPath, spec: f.spec, workflowNames: ['[AI1] Nuovo lead'] });
  init.manifest.companyId = 'company-fixture'; writeFileSync(init.file, JSON.stringify(init.manifest));
  const phase = (name, file, data, extra = {}) => { writeFileSync(join(f.dir, file), JSON.stringify(data)); recordPhase({ root: f.root, manifestFilePath: init.file, phase: name, artifactFile: join(f.dir, file), status: 'passed', extra }); };
  phase('identity', 'identity.run-AI1.json', { status: 'PASS', manifestId: init.manifest.manifestId, client: SLUG, locationId: LOCATION, companyId: 'company-fixture', actorId: 'actor-fixture' }, { manifestId: init.manifest.manifestId, companyId: 'company-fixture', actorId: 'actor-fixture' });
  phase('setup', 'setup.run-AI1.json', { created: [] });
  phase('plan', 'plan.run-AI1.json', { plan: [{ name: '[AI1] Nuovo lead' }] });
  phase('apply', 'applied.run-AI1.json', [{ id: 'wf-fixture', name: '[AI1] Nuovo lead', ok: true }]);
  f.state.fasi.spec = { workflow: 1 };
  f.state.fasi.apply = { exit: 1 };
  f.state.author = { status: 'approved', specSha256: sha256File(f.specPath), reviewPath: join(f.dir, 'semantic-review.json') };
  writeFileSync(f.state.author.reviewPath, JSON.stringify({ approved: true, specSha256: f.state.author.specSha256, issues: [] }));
  f.saveState();
  const ghlCommands = () => f.commands().filter(c => c.args?.[0] === 'bin/ghl.mjs').map(c => c.args[1]);
  return { ...f, ghlCommands };
}

test('riprendi on a client with a recorded account block says why, fails, and keeps the original error and review', async (t) => {
  const f = await writtenApplyAfterFailedImplement(t);
  f.state.esito = { errore: 'implement fallito: account GHL sospeso', at: '2026-10-05T08:00:00.000Z' };
  f.saveState();
  writeFileSync(join(f.dir, 'review.run-AI1.md'), '# Review umana\n\n## Stato: BLOCCATO, completamento non verificato\n\nimplement fallito: account GHL sospeso\n');
  const review = readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8');
  writeFileSync(join(f.dir, 'recovery-access.json'), JSON.stringify({ schemaVersion: 2, artifactType: 'ghl-recovery-access', client: SLUG, locationId: LOCATION, state: 'blocked', evidence: 'ACCOUNT_SUSPENDED' }));
  const result = f.run('riprendi', '--client', SLUG, '--foreground');
  assert.notEqual(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout + result.stderr, /accesso API bloccato o prova sconosciuta in artifacts\/cliente-fixture\/recovery-access\.json: riprendi rifiutato/);
  assert.deepEqual(f.ghlCommands().filter(c => ['review', 'deliver'].includes(c)), []);
  assert.deepEqual(json(join(f.dir, 'turno.json')).esito, { errore: 'implement fallito: account GHL sospeso', at: '2026-10-05T08:00:00.000Z' });
  assert.equal(readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'), review);
  assert.ok(existsSync(join(f.dir, 'recovery-access.json')));
});

test('riprendi without an account block still resumes review and delivery', { skip: SOLO_LINUX }, async (t) => {
  const f = await writtenApplyAfterFailedImplement(t);
  f.run('riprendi', '--client', SLUG, '--foreground');
  assert.deepEqual(f.ghlCommands().filter(c => ['review', 'deliver'].includes(c)), ['review', 'deliver']);
});

// --- R6: un cliente tenuto da un altro turno -------------------------------------------------

const tieniAltro = (f, fase = 'consegna') => tieniLock(f.root, lockCliente(SLUG), { owner: 'altro-turno', slug: SLUG, fase });

test('the scan leaves a client another turn holds byte for byte, and takes it up once free', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  liberaLock(f.root);
  tieniAltro(f);
  const prima = readFileSync(join(f.dir, 'turno.json'), 'utf8');
  const busy = f.run('prepara');
  assert.equal(busy.status, 0, busy.stderr);
  assert.doesNotMatch(busy.stdout, /RIPRENDI_CONSEGNA/);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), prima, 'turno.json of a held client is not rewritten');
  assert.match(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients.find(c => c.slug === SLUG).reason, /in lavorazione in un altro turno/);
  assert.equal(leggiLock(f.root, lockCliente(SLUG)).owner, 'altro-turno');
  assert.equal(leggiLock(f.root, '.cron.lock'), null, 'the barrier is released');
  liberaLock(f.root);
  assert.match(f.run('prepara').stdout, /^RIPRENDI_CONSEGNA /m);
});

test('the scan works on the turno.json written after its first read, not on the copy it read before taking the lock', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  liberaLock(f.root);
  const finale = { ...json(join(f.dir, 'turno.json')), esito: { stato: 'scritto dall\'altro turno', pulito: false }, marcatore: 'ultima-scrittura' };
  const settings = json(join(f.root, 'settings.json'));
  settings.riscriviAlListing = { stage: '02-in-corso', file: join(f.dir, 'turno.json'), text: JSON.stringify(finale) };
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).marcatore, 'ultima-scrittura', 'the last write of the other turn survives the scan');
});

test('an intake on a client another turn holds is silence: no block, no intake write, folder left for the next tick', { skip: SOLO_LINUX }, t => {
  const f = sameLocationIntake(t, { folder: `Cliente fixture nuova versione - ${LOCATION}` });
  tieniAltro(f);
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^SILENZIO cliente-fixture e' in lavorazione in un altro turno/m);
  assert.doesNotMatch(result.stdout, /BLOCCATO/);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), f.checkpoint);
  assert.equal(readFileSync(join(f.dir, 'intake.json'), 'utf8'), f.receipt);
  assert.deepEqual(leggiRegistro(join(f.root, 'artifacts', 'turni', 'segnalate'), join(f.root, 'artifacts', 'turni', 'segnalate.json')), {});
  assert.equal(leggiLock(f.root, '.cron.lock'), null);
  assert.equal(leggiLock(f.root, lockCliente(SLUG)).owner, 'altro-turno');
});

// F7 del giudice di R6: con due slot, un cliente al lavoro non deve fermare le cartelle dietro di lui.
test('an intake on a held client does not stop the 01 folders behind it in the same tick', { skip: SOLO_LINUX }, t => {
  const f = sameLocationIntake(t, { folder: `Cliente fixture nuova versione - ${LOCATION}` });
  const settings = json(join(f.root, 'settings.json'));
  settings.inbox = [...settings.inbox, { Path: 'Altra cartella/NOTE.md', Name: 'note.csv', Size: 4, ModTime: '2026-10-01T10:05:00.000Z', IsDir: false }];
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  tieniAltro(f);
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^BLOCCATO nessun documento/m, 'the next folder is worked in the same tick');
  assert.doesNotMatch(result.stdout, /SILENZIO/);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), f.checkpoint);
  assert.equal(readFileSync(join(f.dir, 'intake.json'), 'utf8'), f.receipt);
  assert.equal(leggiLock(f.root, lockCliente(SLUG)).owner, 'altro-turno');
  assert.equal(leggiLock(f.root, '.cron.lock'), null);
  const bloccati = (json(join(f.root, 'settings.json')).uploads ?? []).map(u => u.remote);
  assert.ok(bloccati.includes('fonte:01-da-implementare/Altra cartella/BLOCCATO.md'), bloccati.join(', '));
  assert.ok(!bloccati.some(r => r.includes('Cliente fixture nuova versione')), 'the held client folder gets no report');
});

test('an intake on a held client lets the next client in the queue be taken in the same tick', { skip: SOLO_LINUX }, t => {
  const altra = 'zYxWvUtSrQpOnMlKjIhG';
  const f = sameLocationIntake(t, { folder: `Cliente fixture nuova versione - ${LOCATION}` });
  const settings = json(join(f.root, 'settings.json'));
  settings.inbox = [...settings.inbox, { Path: `Altro cliente - ${altra}/altro.docx`, Name: 'altro.docx', Size: Buffer.byteLength(`# Documento fixture\n\nLocation ID: ${altra}\n`), ModTime: '2026-10-01T10:05:00.000Z', IsDir: false }];
  settings.locationPerFile = { 'altro.docx': altra };
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  writeFileSync(join(f.root, 'clients', 'altro-cliente.env'), `GHL_LOCATION_ID=${altra}\nGHL_COMPANY_ID=company-fixture\nGHL_USER_ID=actor-fixture\n`);
  tieniAltro(f);
  // La fixture di Drive conosce una sola cartella: lo spostamento in 02 del secondo cliente
  // finisce in GUASTO. Qui conta che il secondo cliente sia stato preso in carico.
  const result = f.run('prepara');
  assert.doesNotMatch(result.stdout, /^SILENZIO/m);
  assert.equal(json(join(f.root, 'artifacts', 'altro-cliente', 'intake.json')).locationId, altra, result.stdout);
  assert.equal(readFileSync(join(f.dir, 'intake.json'), 'utf8'), f.receipt, 'the held client receipt is untouched');
  assert.equal(leggiLock(f.root, lockCliente(SLUG)).owner, 'altro-turno');
});

// 05/10: la location di prova stava in clients/acme-sailing.env e in clients/test-location.env, e
// l'intake prendeva il primo in ordine alfabetico.
test('a location that two client env files claim is blocked at intake, naming both, instead of taking the first', { skip: SOLO_LINUX }, t => {
  const f = sameLocationIntake(t, { folder: `Cliente fixture nuova versione - ${LOCATION}` });
  writeFileSync(join(f.root, 'clients', 'alias-fixture.env'), `GHL_LOCATION_ID=${LOCATION}\nGHL_COMPANY_ID=company-fixture\nGHL_USER_ID=actor-fixture\n`);
  const result = f.run('prepara');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /^BLOCCATO location condivisa/m);
  const bloccato = (json(join(f.root, 'settings.json')).uploads ?? []).find(u => u.remote.endsWith('/BLOCCATO.md'))?.text ?? '';
  assert.match(bloccato, /clients\/alias-fixture\.env e clients\/cliente-fixture\.env/);
  assert.equal(readFileSync(join(f.dir, 'intake.json'), 'utf8'), f.receipt);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), f.checkpoint);
});

test('a shared-location block reopens when any of the claiming env files goes, not only the first', { skip: SOLO_LINUX }, t => {
  const f = sameLocationIntake(t, { folder: `Cliente fixture nuova versione - ${LOCATION}` });
  const env = `GHL_LOCATION_ID=${LOCATION}\nGHL_COMPANY_ID=company-fixture\nGHL_USER_ID=actor-fixture\n`;
  writeFileSync(join(f.root, 'clients', 'alias-a.env'), env);
  writeFileSync(join(f.root, 'clients', 'zeta-fixture.env'), env);
  assert.match(f.run('prepara').stdout, /^BLOCCATO location condivisa/m);
  rmSync(join(f.root, 'clients', 'zeta-fixture.env'));
  writeFileSync(join(f.root, 'artifacts', 'turni', 'queue.json'), JSON.stringify({ lastKind: 'recovery' }));
  const dopo = f.run('prepara');
  assert.doesNotMatch(dopo.stdout, /gia' segnalate/, 'the folder is evaluated again');
  assert.match(dopo.stdout, /compare in clients\/alias-a\.env e clients\/cliente-fixture\.env:/);
});

test('a block under a worker releases the barrier and leaves the client lock to the worker', { skip: SOLO_LINUX }, t => {
  const f = fixture(t, { discoverExit: 1 });
  const result = spawnSync(process.execPath, ['scripts/turno.mjs', 'prepara'], { cwd: f.root, env: { ...f.env, GHL_CRON_WORKER_PID: String(process.pid) }, encoding: 'utf8', timeout: 10000 });
  assert.match(result.stdout, /BLOCCATO inventario/, result.stderr);
  assert.equal(leggiLock(f.root, '.cron.lock'), null, 'barrier released by blocca');
  assert.equal(leggiLock(f.root, lockCliente(SLUG))?.owner, OWNER, 'the worker finally releases the client after its last turno.json write');
});

test('access_blocked under the new locks: a held client keeps its wait untouched, once free it leaves the queue as before', { skip: SOLO_LINUX }, async t => {
  const f = await suspendedFixture(t);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(f.state().attesa.codice, 'access_blocked');
  liberaLock(f.root);
  scaduta(f);
  tieniAltro(f, 'ripresa');
  const prima = readFileSync(join(f.dir, 'turno.json'), 'utf8');
  assert.equal(f.run('prepara').status, 0);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), prima, 'no exit while another turn holds the client');
  assert.equal(f.alerts(), '');
  liberaLock(f.root);
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stderr);
  assert.equal(f.state().attesa.esito.uscita, 'fuori_coda');
  assert.match(f.alerts(), /attesa access_blocked scaduta/);
  assert.equal(posts(f).length, 0);
  assert.deepEqual(lockPresenti(f.root), [], 'the scan releases every client it claimed');
});

// --- R6, dal giudice: comandi a mano e figli del worker sui lock nuovi --------------------------

const sottoWorker = (f, ...args) => spawnSync(process.execPath, ['scripts/turno.mjs', ...args], { cwd: f.root, env: { ...f.env, GHL_CRON_WORKER_PID: String(process.pid) }, encoding: 'utf8', timeout: 10000 });
const comeAltro = (f, owner, ...args) => spawnSync(process.execPath, ['scripts/turno.mjs', ...args], { cwd: f.root, env: { ...f.env, GHL_CRON_OWNER: owner, HERMES_SESSION_ID: owner }, encoding: 'utf8', timeout: 10000 });

test('riprendi rifiutato sotto il worker lascia il lock al worker e non viene classificato come guasto', { skip: SOLO_LINUX }, async t => {
  const f = fixture(t);
  f.state.fasi.spec = { workflow: 1 };
  f.state.fasi.apply = { exit: 1 };
  f.saveState();

  const result = sottoWorker(f, 'riprendi', '--client', SLUG);

  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stdout, /^RIPRESA_RIFIUTATA /m);
  assert.doesNotMatch(result.stdout, /^GUASTO /m);
  assert.equal(leggiLock(f.root, lockCliente(SLUG))?.owner, OWNER, 'only the worker finally releases the client, after its last checkpoint write');
  assert.equal(existsSync(join(f.root, 'alerts-recorded.txt')), false);
});

test('consegna-parziale under a worker leaves the client lock to the worker', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  const r = sottoWorker(f, 'consegna-parziale', '--client', SLUG);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(leggiLock(f.root, lockCliente(SLUG))?.owner, OWNER, 'only the worker finally releases the client');
});

test('scarta on a delivered run is refused, and leaves no lock and no write behind', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  liberaLock(f.root);
  const prima = readFileSync(join(f.dir, 'turno.json'), 'utf8');
  const r = comeAltro(f, 'estraneo', 'scarta', '--client', SLUG, '--motivo', 'prova');
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr + r.stdout, /gia' chiusa dalla consegna/);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), prima);
  assert.equal(alertsOf(f), '');
  assert.deepEqual(lockPresenti(f.root), []);
});

test('a manual consegna during a maintenance is refused before any Drive or Slack write', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  liberaLock(f.root);
  tieniLock(f.root, '.cron.lock', { owner: 'manutenzione-operatore', fase: 'manutenzione' });
  const prima = f.commands().length;
  const r = comeAltro(f, 'manuale-x', 'consegna', '--client', SLUG);
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr + r.stdout, /manutenzione in corso/);
  const dopo = f.commands().slice(prima);
  assert.deepEqual(dopo.filter(c => c.tool === 'slack' || (c.tool === 'rclone' && !['lsjson', 'cat'].includes(c.args[0]))), []);
  assert.equal(leggiLock(f.root, lockCliente(SLUG)), null, 'the client lock taken for the check is released');
  assert.equal(leggiLock(f.root, '.cron.lock').owner, 'manutenzione-operatore');
});

for (const request of ['same folder ID', 'other folder ID', 'other file ID', 'other folder ID malformed token', 'no named ID']) {
  test(`closed verification deferral respects ${request}`, { skip: SOLO_LINUX }, async t => {
    const f = await closedFixture(t);
    const settingsPath = join(f.root, 'settings.json');
    const settings = json(settingsPath);
    const previous = json(join(f.dir, 'turno.json'));
    delete previous.closedProof;
    writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(previous));
    const other = 'zYxWvUtSrQpOnMlKjIhG';
    const requestedFolder = request === 'same folder ID' ? `Nuova ${LOCATION}`
      : request === 'other folder ID' ? `Altra ${other}` : request === 'other folder ID malformed token' ? `Altra ${other} abc123` : 'Altra richiesta';
    const requestedFile = request === 'other file ID' ? `originale-${other}.txt` : 'originale.txt';
    settings.driveFolders = { '01-da-implementare': [{ Name: requestedFolder, ID: 'new-request', files: {
      [requestedFile]: { id: 'new-original', text: settings.documentText } } }], '02-in-corso': [], '03-fatto': [{ Name: settings.folder, ID: previous.drive.id,
      files: { [settings.originalFile]: { id: 'old-original', text: settings.documentText },
        [f.deliveryName]: { id: previous.reviewFileId, text: settings.uploads[0].text } } }] };
    settings.inboxIntake = true;
    writeFileSync(settingsPath, JSON.stringify(settings));
    liberaLock(f.root);
    const before = f.commands().length;
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, tick.stdout + tick.stderr);
    const verified = f.commands().slice(before).some(call => call.tool === 'rclone' && call.args[0] === 'cat'
      && call.args[1] === `drive:03-fatto/${settings.folder}/${settings.originalFile}`);
    assert.equal(verified, request.startsWith('other'), tick.stdout);
  });
}

test('ordinary AI1 intake block already signaled still resumes its applied delivery', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  f.state.esito = { bloccato: 'intake' };
  f.saveState();
  scriviVoce(join(f.root, 'artifacts', 'turni', 'segnalate'), f.state.drive.impronta,
    { cartella: f.state.drive.cartella, titolo: 'intake', at: new Date().toISOString() });
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA /m);
  assert.equal(json(join(f.dir, 'turno.json')).run, 'AI1');
  assert.doesNotMatch(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients[0].reason ?? '', /intake gia segnalato/);
});

test('AI-bis intake block already signaled keeps its redo waiting without a recovery', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t, { run: 'AI-bis' });
  f.state.redo = { previousRuns: ['AI1'] };
  f.state.esito = { bloccato: 'intake' };
  f.saveState();
  scriviVoce(join(f.root, 'artifacts', 'turni', 'segnalate'), f.state.drive.impronta,
    { cartella: f.state.drive.cartella, titolo: 'intake', at: new Date().toISOString() });
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
  assert.match(prepared.stdout, /^SILENZIO /m);
  assert.equal(json(join(f.dir, 'turno.json')).run, 'AI-bis');
  assert.match(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients[0].reason ?? '', /intake gia segnalato/);
  assert.equal(f.commands().some(call => call.args[0] === 'scripts/recover-client.mjs'), false);
});

test('riprendi con metadata UI storica conserva apply approvato e raggiunge review e delivery', { skip: SOLO_LINUX }, async t => {
  const f=await writtenApplyAfterFailedImplement(t);
  const access={schemaVersion:2,artifactType:'ghl-recovery-access',client:SLUG,locationId:LOCATION,
    at:'2026-10-22T09:00:00.000Z',state:'blocked',evidence:'ACCOUNT_SUSPENDED',source:`GET /locations/${LOCATION}`,
    observed:{activeStatusDetails:{isActive:false},suspendedInfo:{paused:true}}};
  const bytes=JSON.stringify(access);writeFileSync(join(f.dir,'recovery-access.json'),bytes);
  f.run('riprendi','--client',SLUG,'--foreground');
  assert.deepEqual(f.ghlCommands().filter(c=>['review','deliver'].includes(c)),['review','deliver']);
  assert.equal(readFileSync(join(f.dir,'recovery-access.json'),'utf8'),bytes);
});

test('tick con metadata UI riconosciuta pianifica recovery senza attesa access_blocked', { skip: SOLO_LINUX }, async t => {
  const f=await writtenApplyAfterFailedImplement(t);
  f.state.esito={pulito:false,errore:'arresto storico dopo apply'};
  f.state.worker={status:'blocked',implementationRequested:true}; f.saveState();
  const bytes=JSON.stringify({schemaVersion:2,artifactType:'ghl-recovery-access',client:SLUG,locationId:LOCATION,
    at:'2026-10-22T09:00:00.000Z',state:'blocked',evidence:'ACCOUNT_SUSPENDED',source:`GET /locations/${LOCATION}`,
    observed:{suspendedInfo:{paused:true}}});
  writeFileSync(join(f.dir,'recovery-access.json'),bytes);
  liberaLock(f.root);
  const result=f.run('prepara');
  assert.equal(result.status,0,result.stdout+result.stderr);
  assert.match(result.stdout,/^RIPRENDI_CONSEGNA .*"action":"recover"/m);
  assert.notEqual(json(join(f.dir,'turno.json')).attesa?.codice,'access_blocked');
  assert.equal(readFileSync(join(f.dir,'recovery-access.json'),'utf8'),bytes);
});

// La lane della riserva come l'ha lasciata Harbor Cafe il 28/10/2026: voce 1 chiusa, voce 2 mai tentata.
const STOP_TEMPO = { motivo: 'budget', causa: 'budget-non-tentato', at: '2026-10-28T10:53:13.321Z', deadlineAt: '2026-10-28T10:54:05.339Z', residuoMs: 52018, typicalAttemptMs: 136000, n: 1 };
function laneFermata(f, fermato) {
  const items = ['[AI1] R01 Voce chiusa', '[AI1] R02 Voce mai tentata'].map(name => ({ ...ASKAI_RESERVE, name }));
  writeFileSync(join(f.dir, 'askai-reserve.run-AI1.json'), JSON.stringify({ schemaVersion: 1, client: SLUG, locationId: LOCATION, run: 'AI1', reserveRun: 'AI1R',
    specSha256: digest(readFileSync(f.specPath)), status: 'partial', items }));
  writeFileSync(join(f.dir, 'applied.run-AI1R.json'), JSON.stringify({ client: SLUG, run: 'AI1R', generatore: 'ask-ai', ultimaEsecuzione: { eseguiti: 1, riusciti: 1, fermato },
    workflows: [{ n: 1, nomeRichiesto: items[0].name, attempted: true, ok: true, esito: 'ok', id: 'askai-1', steps: 3, tentativi: 1 },
      { n: 2, nomeRichiesto: items[1].name, attempted: false, nonTentata: true, ok: false, esito: 'vuoto', causa: 'budget-non-tentato', tentativi: 0, errore: 'non tentato' }] }));
  const allow = json(join(f.root, 'locations.allow.json'));
  writeFileSync(join(f.root, 'locations.allow.json'), JSON.stringify({ ...allow, [LOCATION]: { ...allow[LOCATION], laneAskAi: true } }));
}
const slackPosts = f => f.commands().filter(call => call.tool === 'slack' && call.name === 'chat.postMessage');
const caricati = f => json(join(f.root, 'settings.json')).uploads ?? [];
// Spec approvato e implement che esce con 1 senza manifest: prosegui lancia davvero implement.
function implementDaLanciare(t) {
  const f = fixture(t, { applyExit: 1 });
  f.state.fasi.spec = { workflow: 1 };
  f.state.author = { status: 'approved', specSha256: digest(readFileSync(f.specPath)), reviewPath: join(f.dir, 'semantic-review.json') };
  writeFileSync(f.state.author.reviewPath, JSON.stringify({ approved: true, specSha256: f.state.author.specSha256, issues: [] }));
  f.saveState();
  return { ...f, ghlCommands: () => f.commands().filter(c => c.args?.[0] === 'bin/ghl.mjs').map(c => c.args[1]) };
}
// Consegnata in parziale prima di questa regola: l'handoff non porta la sua decisione di ripresa.
async function consegnataPrimaDellaRegola(t) {
  const f = await partialHandoffFixture(t);
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
  const consegnato = json(join(f.dir, 'turno.json'));
  assert.equal(consegnato.worker.status, 'delivered_partial');
  assert.deepEqual(consegnato.humanHandoff.ripresaAskAi, { motivo: 'nessuna-riserva' }, 'ogni handoff nuovo registra la decisione con cui si chiude');
  delete consegnato.humanHandoff.ripresaAskAi;
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(consegnato));
  laneFermata(f, STOP_TEMPO);
  return { ...f, consegnato };
}

test('implement con la lane fermata dal tempo e quota residua non consegna: segna la ripresa per la recovery', { skip: SOLO_LINUX }, async t => {
  const f = implementDaLanciare(t);
  laneFermata(f, STOP_TEMPO);
  const result = f.run('prosegui', '--client', SLUG);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.deepEqual(after.esito.ripresaAskAi, { motivo: 'tempo', voci: [2] }, JSON.stringify(after.esito));
  assert.equal(after.fasi.apply.exit, 1);
  assert.equal(after.fasi.consegna, undefined);
  assert.equal(after.humanHandoff, undefined);
  assert.deepEqual(slackPosts(f), []);
  assert.deepEqual(caricati(f), []);
  assert.deepEqual(f.ghlCommands().filter(c => c === 'implement'), ['implement']);
});

test('implement con la lane fermata dalla quota consegna come prima, senza ripresa', { skip: SOLO_LINUX }, async t => {
  const f = implementDaLanciare(t);
  laneFermata(f, { motivo: 'budget', causa: 'budget-giornaliero', residue: 0, at: '2026-10-28T10:53:13.321Z' });
  const result = f.run('prosegui', '--client', SLUG);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.esito.ripresaAskAi, undefined);
  assert.ok(caricati(f).length, 'la review va su Drive come oggi');
});

test('dopo una recovery che ha ripreso la lane il turno non consegna e non notifica', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  f.state.fasi.apply.exit = 1; f.saveState();
  // recover e' finto qui: il piano e' quello che recover-client scrive per una lane da riprendere (tests/recovery-cli.test.mjs, Q5).
  const ripresaAskAi = { riprendi: true, motivo: 'tempo', voci: [{ n: 2, nome: '[AI1] R02 Voce mai tentata', ritenta: false, causa: 'tempo-non-tentato' }] };
  impostazioni(f, { recoveryPlan: { plan: { action: 'resume_askai', ripiego: 'deliver_partial', ripresaAskAi } } });
  const result = f.run('recupera', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.deepEqual(after.esito.ripresaAskAi, { motivo: 'tempo', voci: [2] });
  assert.equal(after.fasi.consegna, undefined);
  assert.deepEqual(slackPosts(f), []);
  assert.deepEqual(caricati(f), []);
  assert.equal(existsSync(join(f.root, 'alerts-recorded.txt')), false);
});

test('consegnata in parziale prima della regola, con la lane fermata dal tempo: il tick la riapre e la manda alla recovery', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  const tick = f.run('prepara', '--client', SLUG);
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.match(tick.stdout, /^RIPRENDI_CONSEGNA \{.*"action":"recover"/m);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.humanHandoff, undefined);
  assert.equal(after.fasi.drive03, undefined);
  assert.deepEqual(after.esito.ripresaAskAi, { motivo: 'tempo', voci: [2] });
  assert.equal(after.handoffRiaperti.length, 1);
  assert.deepEqual(after.handoffRiaperti[0].handoff, f.consegnato.humanHandoff, 'l handoff accettato resta nello storico');
  assert.equal(f.commands().some(call => call.tool === 'node' && call.args[0] === 'bin/ghl.mjs'), false, 'la scansione non scrive sul CRM');
  assert.equal(slackPosts(f).length, 2, 'nessuna notifica nuova alla riapertura');
});

test('B3 e B10: riaperta una volta, la consegna nuova sostituisce la parziale su Slack e non si riapre piu', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  assert.equal(f.run('prepara', '--client', SLUG).status, 0);
  // La recovery dopo la riapertura decide la consegna parziale (es. quota finita): il plan del fixture.
  impostazioni(f, { recoveryPlan: { plan: { ...f.plan, ripresaAskAi: { riprendi: false, motivo: 'quota', voci: [] } } } });
  const recupero = f.run('recupera', '--client', SLUG, '--foreground');
  assert.equal(recupero.status, 0, recupero.stdout + recupero.stderr);
  const riconsegnato = json(join(f.dir, 'turno.json'));
  assert.equal(riconsegnato.worker.status, 'delivered_partial', JSON.stringify(riconsegnato.esito));
  assert.deepEqual(riconsegnato.humanHandoff.ripresaAskAi, { motivo: 'quota' });
  assert.match(slackPosts(f).at(-1).args.text, /\nSostituisce la consegna parziale del .* \(1 su 2 scritte nel CRM\)\./);
  const posts = slackPosts(f).length;
  const tick = f.run('prepara', '--client', SLUG);
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA/, 'la quota si ricarica ma la consegna riaperta e richiusa resta chiusa');
  const dopo = json(join(f.dir, 'turno.json'));
  assert.equal(dopo.humanHandoff.status, 'accepted');
  assert.equal(dopo.handoffRiaperti.length, 1);
  assert.equal(slackPosts(f).length, posts);
});

for (const caso of ['ricreata', 'mancante', 'ambigua', 'id-non-registrato']) {
  test(`U5: cartella ${caso} dopo la riapertura ferma la riconsegna prima di upload e Slack`, { skip: SOLO_LINUX }, async t => {
    const f = await consegnataPrimaDellaRegola(t);
    assert.equal(f.run('prepara', '--client', SLUG).status, 0);
    const riaperto = json(join(f.dir, 'turno.json'));
    const before = f.commands().length, posts = slackPosts(f).length;
    const changes = caso === 'ricreata' ? { folderId: 'replacement-folder-id' }
      : caso === 'mancante' ? { folder: 'Cartella diversa' }
        : caso === 'ambigua' ? { extraFolders: [{ Name: riaperto.drive.cartella, ID: 'duplicate-folder-id' }] } : {};
    if (caso === 'id-non-registrato') {
      delete riaperto.drive.id;
      writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(riaperto));
    }
    impostazioni(f, { ...changes, recoveryPlan: { plan: { ...f.plan, ripresaAskAi: { riprendi: false, motivo: 'quota', voci: [] } } } });
    const recupero = f.run('recupera', '--client', SLUG, '--foreground');
    assert.equal(recupero.status, 0, recupero.stdout + recupero.stderr);
    const after = json(join(f.dir, 'turno.json'));
    assert.equal(f.commands().slice(before).some(call => call.tool === 'rclone' && call.args[0] === 'copyto'), false, 'nessun nuovo upload');
    assert.equal(slackPosts(f).length, posts, 'nessuna nuova notifica');
    assert.match(after.esito.errore, /cartella Drive/i);
    assert.deepEqual(after.handoffRiaperti, riaperto.handoffRiaperti);
    assert.equal(after.drive.id, riaperto.drive.id, 'nessuna adozione del nuovo ID');
  });
}

test('U5: cartella ricreata dopo upload ferma Slack e conserva l handoff riaperto', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  assert.equal(f.run('prepara', '--client', SLUG).status, 0);
  const riaperto = json(join(f.dir, 'turno.json'));
  const before = f.commands().length, posts = slackPosts(f).length;
  impostazioni(f, { folderIdAfterUpload: 'replacement-after-upload',
    recoveryPlan: { plan: { ...f.plan, ripresaAskAi: { riprendi: false, motivo: 'quota', voci: [] } } } });
  const recupero = f.run('recupera', '--client', SLUG, '--foreground');
  assert.equal(recupero.status, 0, recupero.stdout + recupero.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(f.commands().slice(before).filter(call => call.tool === 'rclone' && call.args[0] === 'copyto').length, 1);
  assert.equal(slackPosts(f).length, posts, 'la cartella riletta prima di Slack ha un altro ID');
  assert.match(after.esito.errore, /ID cartella Drive diverso/);
  assert.deepEqual(after.handoffRiaperti, riaperto.handoffRiaperti);
  assert.equal(after.drive.id, riaperto.drive.id);
});

test('B5: un errore della recovery dopo la riapertura non carica un BLOCCATO, ripristina la parziale o aspetta', { skip: SOLO_LINUX }, async t => {
  for (const [errore, ripristinata] of [['Error: piano di recovery illeggibile', true], ['Error: fetch failed', false]]) {
    const f = await consegnataPrimaDellaRegola(t);
    assert.equal(f.run('prepara', '--client', SLUG).status, 0);
    const posts = slackPosts(f).length, upload = caricati(f).map(u => u.text);
    impostazioni(f, { recoverExit: 1, recoverOutput: errore });
    assert.equal(f.run('recupera', '--client', SLUG, '--foreground').status, 0);
    const after = json(join(f.dir, 'turno.json'));
    assert.deepEqual(caricati(f).map(u => u.text), upload, `${errore}: nessuna review nuova su Drive`);
    assert.equal(slackPosts(f).length, posts, `${errore}: nessuna notifica`);
    assert.match(f.alerts(), /Recovery cliente-fixture fallita/, `${errore}: l errore arriva come avviso`);
    if (ripristinata) {
      assert.equal(after.humanHandoff.status, 'accepted');
      assert.deepEqual(after.slackDelivery, f.consegnato.slackDelivery, 'la notifica provata torna con la consegna');
      assert.deepEqual(after.fasi.drive03, f.consegnato.fasi.drive03);
      assert.equal(after.humanHandoff.ripresaAskAi.motivo, 'recovery-fallita');
      assert.ok(after.handoffRiaperti[0].ripristinato);
    } else {
      assert.equal(after.humanHandoff, undefined, 'transitorio: resta alla recovery col suo backoff');
      assert.match(after.esito.errore, /recovery fallita/);
    }
  }
});

test('L1: dopo la riapertura una recovery che esce 0 senza consegnare non ricarica la consegna vecchia', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  assert.equal(f.run('prepara', '--client', SLUG).status, 0);
  const posts = slackPosts(f).length, upload = caricati(f).map(u => u.text);
  impostazioni(f, { recoveryPlan: { plan: { ...f.plan, action: 'wait' } } });
  const recupero = f.run('recupera', '--client', SLUG, '--foreground');
  assert.equal(recupero.status, 0, recupero.stdout + recupero.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.deepEqual(caricati(f).map(u => u.text), upload, 'nessuna review nuova su Drive');
  assert.equal(slackPosts(f).length, posts, 'nessuna notifica');
  assert.equal(after.humanHandoff, undefined, 'resta alla recovery');
  assert.equal(after.fasi.consegna, undefined);
});

test('M1: una ripresa che ha gia tentato voci e poi fallisce consegna il ripiego parziale invece di ripristinare la consegna vecchia', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  assert.equal(f.run('prepara', '--client', SLUG).status, 0);
  const riapertura = json(join(f.dir, 'turno.json')).handoffRiaperti[0].at;
  const ricevuta = json(join(f.dir, 'askai-reserve.run-AI1.json'));
  ricevuta.ripreseTempo = [{ at: new Date(Date.parse(riapertura) + 60_000).toISOString(), inviate: [2], escluse: [], tentate: [2], esito: 'partial' }];
  writeFileSync(join(f.dir, 'askai-reserve.run-AI1.json'), JSON.stringify(ricevuta));
  const posts = slackPosts(f).length;
  const ripresaAskAi = { riprendi: true, motivo: 'tempo', voci: [{ n: 2, nome: '[AI1] R02 Voce mai tentata', ritenta: true, causa: 'tempo-esaurito' }] };
  impostazioni(f, { recoverExit: 1, recoverOutput: 'Error: piano di recovery illeggibile',
    recoveryPlan: { plan: { ...f.plan, action: 'resume_askai', ripiego: 'deliver_partial', ripresaAskAi } } });
  assert.equal(f.run('recupera', '--client', SLUG, '--foreground').status, 0);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial', JSON.stringify(after.esito));
  assert.equal(after.handoffRiaperti[0].ripristinato, undefined, 'la consegna vecchia non torna');
  assert.equal(after.humanHandoff.ripresaAskAi.motivo, 'recovery-fallita');
  assert.notDeepEqual(after.humanHandoff, f.consegnato.humanHandoff);
  assert.ok(slackPosts(f).length > posts, 'la consegna nuova notifica');
  assert.match(slackPosts(f).at(-1).args.text, /\nSostituisce la consegna parziale del /);
  assert.match(f.alerts(), /Recovery cliente-fixture fallita/);
});

test('L2: dopo la riapertura la consegna parziale nuova parte da una delivery rigenerata, non da quella vecchia', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  assert.equal(f.run('prepara', '--client', SLUG).status, 0);
  const rigenerata = '# Consegna Cliente fixture\n\n## Stato: 1/2, voce Ask AI R02 ripresa e riletta\n';
  impostazioni(f, { deliveryRigenerata: rigenerata, recoveryPlan: { plan: { ...f.plan, ripresaAskAi: { riprendi: false, motivo: 'quota', voci: [] } } } });
  const recupero = f.run('recupera', '--client', SLUG, '--foreground');
  assert.equal(recupero.status, 0, recupero.stdout + recupero.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial', JSON.stringify(after.esito));
  const comandi = f.commands().filter(c => c.args?.[0] === 'bin/ghl.mjs').map(c => c.args.slice(1));
  assert.deepEqual(comandi.filter(([c]) => c.startsWith('deliver')).map(a => a.join(' ')),
    ['deliver-askai --client cliente-fixture --run AI1R', 'deliver --client cliente-fixture --spec specs/cliente-fixture.run-AI1.json']);
  assert.match(readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'), /voce Ask AI R02 ripresa e riletta/);
});

test('B8: una ricevuta della riserva illeggibile non ferma la scansione', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  // Con delivery.run-AI1.md presente la legge anche superaHandoff, prima della decisione di ripresa.
  writeFileSync(join(f.dir, 'askai-reserve.run-AI1.json'), '{ rotto');
  const tick = f.run('prepara', '--client', SLUG);
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  const reason = json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients[0].reason;
  assert.match(reason, /promozione a completa non provata: ricevuta della riserva illeggibile/);
  assert.match(reason, /ripresa Ask AI non decidibile/);
  assert.equal(json(join(f.dir, 'turno.json')).humanHandoff.status, 'accepted');
});

test('consegnata in parziale con la lane fermata dalla quota resta chiusa come oggi', { skip: SOLO_LINUX }, async t => {
  const f = await consegnataPrimaDellaRegola(t);
  laneFermata(f, { motivo: 'budget', causa: 'budget-giornaliero', residue: 0, at: '2026-10-28T10:53:13.321Z' });
  const tick = f.run('prepara', '--client', SLUG);
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.doesNotMatch(tick.stdout, /RIPRENDI_CONSEGNA/);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'delivered_partial');
  assert.equal(after.humanHandoff.status, 'accepted');
  assert.match(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients[0].reason, /recovery automatica disabilitata/);
});

// Riserva Ask AI con la voce salvata sul server e le pendenze lasciate dal builder: la consegna vera,
// poi la decisione vera della recovery (riservaNonChiusa, planRecovery, azionePiano), poi il turno.
async function riservaConPendenzeFixture(t, disposizioni) {
  const f = await appliedFixture(t);
  const run = 'AI1', manifestPath = join(f.dir, `run-manifest.run-${run}.json`), lead = `[${run}] Nuovo lead`;
  const { recordPhase } = await import(pathToFileURL(join(f.root, 'src', 'run', 'manifest.mjs')));
  f.spec.askai_reserve = [ASKAI_RESERVE];
  writeFileSync(f.specPath, JSON.stringify(f.spec));
  const manifest = json(manifestPath);
  manifest.specSha256 = digest(readFileSync(f.specPath));
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const fase = (phase, name, data) => {
    writeFileSync(join(f.dir, name), JSON.stringify(data));
    recordPhase({ root: f.root, manifestFilePath: manifestPath, phase, artifactFile: join(f.dir, name), status: 'passed' });
    return json(manifestPath);
  };
  let m = fase('plan', `plan.run-${run}.json`, { client: SLUG, run, locationId: LOCATION, manifestId: manifest.manifestId, specSha256: manifest.specSha256,
    plan: [{ name: lead, steps: [{ type: 'add_notes' }], triggers: [] }], errors: [], warnings: [], unverified: [], manual: [], openQuestions: [] });
  const applied = [{ name: lead, id: 'wf-fixture', ok: true, nostro: true, impronta: 'fixture-print', version: 4, status: null,
    save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } }];
  m = fase('apply', `applied.run-${run}.json`, applied);
  fase('review', `review.run-${run}.json`, { client: SLUG, run, location: LOCATION, manifestId: m.manifestId, specSha256: m.specSha256,
    planSha256: m.phases.plan.evidence.sha256, appliedSha256: m.phases.apply.evidence.sha256, totale: 1, conformi: 1,
    esiti: [{ name: lead, id: 'wf-fixture', ok: true, validate: { ok: true } }] });
  writeFileSync(join(f.dir, `askai-reserve.run-${run}.json`), JSON.stringify({ schemaVersion: 1, client: SLUG, locationId: LOCATION, run, reserveRun: 'AI1R',
    specSha256: manifest.specSha256, status: 'attempted', items: [ASKAI_RESERVE] }));
  writeFileSync(join(f.dir, 'applied.run-AI1R.json'), JSON.stringify({ client: SLUG, run: 'AI1R', generatore: 'ask-ai', workflows: [{
    n: 1, nomeRichiesto: ASKAI_RESERVE.name, esito: 'ok', ok: true, attempted: true, id: 'askai-workflow', steps: 4, status: 'draft', tentativi: 1,
    pendenze: disposizioni.map((disposizione, i) => ({ id: `req_${i + 1}`, testo: `Requisito ${i + 1} della fonte`, disposizione, motivo: `Motivo ${disposizione}` })) }] }));
  f.state.author.specSha256 = manifest.specSha256;
  f.saveState();
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_'))),
    GHL_CLIENT: SLUG, GHL_LOCATION_ID: LOCATION, GHL_COMPANY_ID: 'company-fixture', GHL_USER_ID: 'actor-fixture' };
  const consegna = spawnSync(process.execPath, ['src/run/deliver.mjs', '--spec', `specs/${SLUG}.run-${run}.json`], { cwd: f.root, env, encoding: 'utf8', timeout: 10000 });
  const pianoRecovery = async () => {
    const prima = Object.fromEntries(['GHL_CLIENT', 'GHL_LOCATION_ID', 'GHL_COMPANY_ID'].map(key => [key, process.env[key]]));
    Object.assign(process.env, { GHL_CLIENT: SLUG, GHL_LOCATION_ID: LOCATION, GHL_COMPANY_ID: 'company-fixture' });
    let riservaNonChiusa;
    try {
      cpSync(join(ENGINE, 'scripts', 'recover-client.mjs'), join(f.root, 'scripts', 'recover-client.mjs'));
      ({ riservaNonChiusa } = await import(pathToFileURL(join(f.root, 'scripts', 'recover-client.mjs'))));
    } finally {
      for (const [key, value] of Object.entries(prima)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    const { planRecovery } = await import(pathToFileURL(join(ENGINE, 'src', 'run', 'recovery.mjs')));
    const { azionePiano } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'attese.mjs')));
    const attuale = json(manifestPath);
    const { riserva } = riservaNonChiusa({ manifest: attuale, run, specPath: f.specPath, appliedPath: join(f.dir, `applied.run-${run}.json`),
      live: [{ name: lead, id: 'wf-fixture', status: 'draft' }, { name: ASKAI_RESERVE.name, id: 'askai-workflow', status: 'draft' }] });
    const planned = planRecovery({ spec: f.spec, manifest: attuale, applied, riserva, live: [{ name: lead, id: 'wf-fixture', status: 'draft' }],
      liveSnapshots: { 'wf-fixture': { id: 'wf-fixture', status: 'draft', impronta: 'fixture-print', version: 4 } } });
    return { ...planned, action: azionePiano(planned) };
  };
  return { ...f, consegna, pianoRecovery, delivery: () => json(manifestPath).phases.delivery };
}

test('turno: voci Ask AI chiuse con sole configurazioni da scegliere in review: consegna completa, cliente completed, checklist', { skip: SOLO_LINUX }, async t => {
  const f = await riservaConPendenzeFixture(t, ['setup_required', 'setup_required']);
  assert.equal(f.consegna.status, 0, f.consegna.stdout + f.consegna.stderr);
  assert.equal(f.delivery().status, 'passed');
  const testo = readFileSync(join(f.dir, 'delivery.run-AI1.md'), 'utf8');
  assert.match(testo, /Configurare in review in \[AI1\] R01 Raccolta recensioni \(setup_required\): Motivo setup_required Fonte: «Requisito 1 della fonte»/);
  assert.deepEqual((await f.pianoRecovery()).riserva ?? [], [], 'nessuna voce Ask AI resta alla recovery');
  const result = f.run('riconcilia', '--client', SLUG, '--foreground');
  assert.equal(result.status, 0, result.stderr);
  const after = json(join(f.dir, 'turno.json'));
  assert.equal(after.worker.status, 'completed', JSON.stringify(after));
  assert.equal(after.esito?.pulito, true, JSON.stringify(after.esito));
  assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
});

for (const disposizioni of [['setup_required', 'not_applied'], ['unsupported']]) {
  test(`turno: una voce Ask AI chiusa con una pendenza ${disposizioni.at(-1)} non e chiusa: consegna parziale, cliente delivered_partial, nessun ritentativo`, { skip: SOLO_LINUX }, async t => {
    const f = await riservaConPendenzeFixture(t, disposizioni);
    assert.equal(f.consegna.status, 1, f.consegna.stdout + f.consegna.stderr);
    assert.equal(f.delivery().status, 'failed');
    const plan = await f.pianoRecovery();
    assert.equal(plan.action, 'deliver_partial', JSON.stringify(plan));
    assert.deepEqual(plan.riserva.map(r => [r.name, r.attesa, Boolean(r.id)]), [[ASKAI_RESERVE.name, 'askai_da_completare', true]], 'salvata e senza riprese: non in lavorazione, col suo draft');
    assert.match(plan.riserva[0].motivo, new RegExp(`non ha costruito 1 requisiti della fonte: \\(${disposizioni.at(-1)}\\) Motivo ${disposizioni.at(-1)}`));
    const testo = readFileSync(join(f.dir, 'delivery.run-AI1.md'), 'utf8');
    for (const d of disposizioni.filter(d => d === 'setup_required')) assert.match(testo, /Configurare in review in \[AI1\] R01 Raccolta recensioni \(setup_required\): Motivo setup_required/, 'F2: la configurazione resta in checklist anche con la voce non chiusa');
    impostazioni(f, { recoveryPlan: { plan } });
    const result = f.run('recupera', '--client', SLUG, '--foreground');
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const after = json(join(f.dir, 'turno.json'));
    assert.equal(after.worker.status, 'delivered_partial', JSON.stringify(after.esito));
    assert.deepEqual(after.humanHandoff.residui, [{ name: ASKAI_RESERVE.name, attesa: 'askai_da_completare', draft: true }]);
    assert.equal(after.humanHandoff.scritte, after.humanHandoff.saved + 1, 'il draft Ask AI salvato sta fra le scritte nel CRM');
    assert.equal(after.attesa, undefined, 'nessuna attesa di recovery resta aperta');
    assert.equal(json(join(f.root, 'settings.json')).stage, '03-fatto');
    assert.deepEqual(mutations(f).map(call => call.args[1]), ['recover'], 'nessun implement: solo la recovery, che col piano parziale non scrive');
  });
}

/** Una run AI1 aperta in 02 su Drive, con l'impronta vera della cartella presa in carico da 01. */
function runApertaSuDrive(t, { nome02, in01 = null, owner = OWNER } = {}) {
  const f = fixture(t);
  const settingsPath = join(f.root, 'settings.json');
  const s = json(settingsPath);
  const files = { [s.originalFile]: { id: 'original', text: s.documentText } };
  f.state.owner = owner;
  f.state.drive.impronta = cartelle([{ Path: `${s.folder}/${s.originalFile}`, Name: s.originalFile, Size: Buffer.byteLength(s.documentText),
    ModTime: '2026-10-01T10:00:00.000Z', IsDir: false }], Date.parse('2026-11-01T00:00:00.000Z'))[0].impronta;
  f.saveState();
  s.driveFolders = { '01-da-implementare': in01 ? [{ Name: s.folder, ID: 'request-new', files: { [s.originalFile]: { id: 'new-original', text: in01 } } }] : [],
    '02-in-corso': [{ Name: nome02 ?? s.folder, ID: f.state.drive.id, files }], '03-fatto': [] };
  s.inboxIntake = true;
  writeFileSync(settingsPath, JSON.stringify(s));
  liberaLock(f.root);
  const drive = () => Object.fromEntries(Object.entries(json(settingsPath).driveFolders).map(([stage, folders]) => [stage, folders.map(folder => `${folder.Name}#${folder.ID}`)]));
  return { ...f, s, settingsPath, drive, checkpoint: () => readFileSync(join(f.dir, 'turno.json'), 'utf8') };
}
const daNonRiprendere = f => f.commands().filter(call => ['scripts/recover-client.mjs', 'scripts/authoring.mjs'].includes(call.args[0]) || call.tool === 'hermes' && call.args.includes('chat'));

test('F1: a discarded open run never comes back as a candidate, and its folder in 01 stays muted', { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t);
  const r = comeAltro(f, 'operatore-shell', 'scarta', '--client', SLUG, '--motivo', 'manca la pipeline');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^BLOCCATO documento non processabile/m);
  const chiuso = json(join(f.dir, 'turno.json'));
  assert.deepEqual([chiuso.chiusura.motivo, chiuso.chiusura.da, chiuso.chiusura.run], ['scartata', 'operatore-shell', 'AI1']);
  assert.deepEqual(f.drive(), { '01-da-implementare': [`${f.s.folder}#${f.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
  assert.match(json(f.settingsPath).driveFolders['01-da-implementare'][0].files['BLOCCATO.md']?.text ?? '', /manca la pipeline/);
  assert.deepEqual(lockPresenti(f.root), []);
  const congelato = f.checkpoint();
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.match(tick.stdout, /^SILENZIO /m);
  assert.deepEqual(daNonRiprendere(f), []);
  assert.equal(f.checkpoint(), congelato, 'a closed checkpoint is frozen until the next intake');
  const riga = json(join(f.root, 'artifacts/turni/queue.json')).clients.find(entry => entry.slug === SLUG);
  assert.match(riga.reason, /run AI1 chiusa \(scartata\).*in 01 bloccata: documento non processabile/);
  assert.equal(riga.attesa, 'rientro_in_attesa');
  // Due ore dopo la chiusura l'intake non l'ha ancora presa: una run scartata da una persona non avvisa, basta stato.
  const scaduto = json(join(f.dir, 'turno.json'));
  scaduto.attesa.scadenzaAt = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(scaduto));
  const alertsBefore = alertsOf(f);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(alertsOf(f), alertsBefore, 'a discarded run is not announced again');
  assert.match(f.run('stato').stdout, /run AI1 chiusa: scartata/);
  assert.deepEqual(daNonRiprendere(f), []);
});

test('F1: scarta with a same-name folder in 01 sets the old one aside in 02 and the next tick takes the new one as AI-bis', { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t, { in01: null });
  const nuovo = f.s.documentText + '\nRequisito corretto dal team.\n';
  const s = json(f.settingsPath);
  s.driveFolders['01-da-implementare'] = [{ Name: s.folder, ID: 'request-new', files: { [s.originalFile]: { id: 'new-original', text: nuovo } } }];
  s.documentText = nuovo;
  writeFileSync(f.settingsPath, JSON.stringify(s));
  const r = comeAltro(f, 'operatore-shell', 'scarta', '--client', SLUG, '--motivo', 'sostituito dalla versione in 01');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(f.drive(), { '01-da-implementare': [`${s.folder}#request-new`], '02-in-corso': [`${s.folder} [chiusa AI1]#${f.state.drive.id}`], '03-fatto': [] });
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.match(tick.stdout, /^SCRIVI_SPEC /m);
  const state = json(join(f.dir, 'turno.json'));
  assert.equal(state.run, 'AI-bis');
  assert.equal(state.intake.markdownSha256, digest(nuovo));
  assert.equal(state.drive.cartella, `${s.folder} [AI-bis]`);
  assert.equal(json(join(f.dir, 'run-history/AI1/root/artifacts', SLUG, 'turno.json')).chiusura.motivo, 'scartata');
  assert.equal(f.commands().some(call => call.args[0] === 'scripts/recover-client.mjs'), false);
  assert.deepEqual(mutations(f), []);
  liberaLock(f.root);
  assert.equal(f.run('prepara').status, 0);
  const accantonata = json(join(f.root, 'artifacts/turni/queue.json')).clients.find(entry => entry.folder === `${s.folder} [chiusa AI1]`);
  assert.equal(accantonata?.status, 'outside_queue', 'the set-aside folder is history, not a missing checkpoint');
});

test('F3: scarta finds an open run folder renamed by hand in 02 by its Drive ID', { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t, { nome02: `Cliente fixture - ${LOCATION} (in lavorazione)` });
  const r = comeAltro(f, 'operatore-shell', 'scarta', '--client', SLUG, '--motivo', 'sostituito');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(f.drive(), { '01-da-implementare': [`${f.s.folder}#${f.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
  assert.equal(json(join(f.dir, 'turno.json')).chiusura.motivo, 'scartata');
});

test('F4: scarta from a person shell closes a run owned by a tick; while a tick holds the client it is refused without writes', { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t, { owner: 'tick-1794500000000-abc' });
  tieniLock(f.root, lockCliente(SLUG), { owner: 'tick-1794500000000-abc', slug: SLUG, fase: 'spec' });
  const prima = f.checkpoint();
  const occupato = comeAltro(f, 'operatore-shell', 'scarta', '--client', SLUG, '--motivo', 'sostituito');
  assert.notEqual(occupato.status, 0, occupato.stdout);
  assert.match(occupato.stderr + occupato.stdout, /in lavorazione in un altro turno/);
  assert.equal(f.checkpoint(), prima);
  liberaLock(f.root);
  const r = comeAltro(f, 'operatore-shell', 'scarta', '--client', SLUG, '--motivo', 'sostituito');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).chiusura.da, 'operatore-shell');
  assert.deepEqual(lockPresenti(f.root), []);
});

/** Sostituisce l'originale della cartella che la run tiene in 02, come fa un consulente su Drive. */
function cambiaDocumento(f, testo) {
  const s = json(f.settingsPath);
  const [cartella] = s.driveFolders['02-in-corso'];
  cartella.files[s.originalFile] = { id: `original-${digest(testo).slice(0, 8)}`, text: testo };
  s.documentText = testo;
  writeFileSync(f.settingsPath, JSON.stringify(s));
  liberaLock(f.root);
}
const ADESSO = () => new Date().toISOString();
const approvato = f => ({ status: 'approved', specSha256: digest(readFileSync(f.specPath)), reviewPath: join(f.dir, 'semantic-review.json') });

// Disegno B §2, righe A-F': la stessa fonte nuova, in qualunque fase della run aperta, fa la stessa cosa.
const FASI_APERTE = {
  'A: intake fatto, autore mai partito': () => ({}),
  'B: author_retry': () => ({ author: { status: 'failed', attempts: 1, failureKind: 'spawn', error: 'avvio fallito' },
    recovery: { attempts: 1, fingerprint: 'vecchia', codeVersion: 'vecchia', lastAttemptAt: ADESSO() } }),
  'C: author_failed fuori coda': () => ({ author: { status: 'failed', attempts: 4, error: 'autore fallito al quarto tentativo' },
    attesa: { codice: 'author_failed', dal: ADESSO(), scadenzaAt: ADESSO(), esito: { uscita: 'fuori_coda', at: ADESSO(), riga: 'BLOCCATO.md su Drive', impronta: 'vecchia' } } }),
  'D: spec approvato, zero CRM': f => ({ author: approvato(f) }),
  'E: apply parziale, draft sul CRM': f => ({ author: approvato(f), fasi: { ...f.state.fasi, spec: { workflow: 1 }, apply: { exit: 1 } },
    worker: { status: 'blocked', implementationRequested: true, implementationStartedAt: ADESSO() } }),
  "F': handoff non ancora consegnato": f => ({ author: approvato(f), reviewFileId: 'review-old', fasi: { ...f.state.fasi, spec: { workflow: 1 }, apply: { exit: 1 } },
    humanHandoff: { type: 'human-partial-handoff', status: 'accepted', binding: { client: 'altro' } } }),
};

for (const [fase, stato] of Object.entries(FASI_APERTE)) {
  test(`riga ${fase}: una fonte nuova chiude la run senza scrivere sul CRM, la cartella torna in 01 e riparte come AI-bis`, { skip: SOLO_LINUX }, t => {
    const f = runApertaSuDrive(t);
    Object.assign(f.state, stato(f));
    f.saveState();
    const scritture = Boolean(f.state.fasi.apply);
    const s = json(f.settingsPath);
    if (scritture) s.workflowsPublic = [{ id: 'wf-ai1', name: '[AI1] Nuovo lead', status: 'draft' }];
    writeFileSync(f.settingsPath, JSON.stringify(s));
    const nuovo = f.s.documentText + 'Fase Cliente.\n';
    cambiaDocumento(f, nuovo);

    const chiusura = f.run('prepara');
    assert.equal(chiusura.status, 0, chiusura.stdout + chiusura.stderr);
    assert.doesNotMatch(chiusura.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
    const chiuso = json(join(f.dir, 'turno.json'));
    assert.deepEqual([chiuso.chiusura?.motivo, chiuso.chiusura?.crm], ['fonte_cambiata', scritture ? 'scritture_possibili' : 'nessuna_scrittura'], JSON.stringify(chiuso.chiusura ?? chiuso.esito));
    assert.equal(chiuso.authorWindows, undefined, 'no author window is opened');
    assert.deepEqual(f.drive(), { '01-da-implementare': [`${f.s.folder}#${f.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
    assert.deepEqual(mutations(f), []);
    assert.deepEqual(daNonRiprendere(f), []);
    assert.match(alertsOf(f), scritture ? /run AI1 chiusa[\s\S]*scritture CRM presenti: i draft \[AI1\] restano intatti/ : /run AI1 chiusa[\s\S]*nessuna scrittura CRM/);
    assert.equal(posts(f).length, 0);

    liberaLock(f.root);
    const ripresa = f.run('prepara');
    assert.equal(ripresa.status, 0, ripresa.stdout + ripresa.stderr);
    assert.match(ripresa.stdout, /^SCRIVI_SPEC /m);
    const nuova = json(join(f.dir, 'turno.json'));
    assert.deepEqual([nuova.run, nuova.intake.markdownSha256, nuova.drive.cartella], ['AI-bis', digest(nuovo), `${f.s.folder} [AI-bis]`]);
    assert.equal(json(join(f.dir, 'run-history/AI1/root/artifacts', SLUG, 'turno.json')).chiusura.motivo, 'fonte_cambiata');
    if (scritture) assert.deepEqual(nuova.fasi.inventario.previousWorkflows.rows.map(w => w.name), ['[AI1] Nuovo lead'], 'the AI1 drafts stay and the new run records them as an earlier run');
    assert.deepEqual(mutations(f), []);
  });
}

test('un worker morto dopo aver visto la fonte cambiata: il tick dopo chiude la run; morto dopo la chiusura: la cartella torna in 01 e il checkpoint resta congelato', { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t);
  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  cambiaDocumento(f, nuovo);
  Object.assign(f.state, { recovery: { sourceChanged: true, fonteNuova: { sourceSha256: digest(nuovo), markdownSha256: digest(nuovo) } },
    attesa: { codice: 'source_changed', dal: ADESSO(), scadenzaAt: ADESSO(), esito: null } });
  f.saveState();
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).chiusura?.motivo, 'fonte_cambiata');
  assert.deepEqual(f.drive()['01-da-implementare'], [`${f.s.folder}#${f.state.drive.id}`]);

  const g = runApertaSuDrive(t);
  const { chiudiRun } = await import(pathToFileURL(join(g.root, 'src', 'turno', 'chiusura.mjs')));
  chiudiRun(g.state, { motivo: 'fonte_cambiata', at: ADESSO(), da: 'tick-morto', stato: 'blocked', crm: 'nessuna_scrittura', fonteNuova: { sourceSha256: digest(nuovo), markdownSha256: digest(nuovo) } });
  g.saveState();
  const congelato = g.checkpoint();
  const dopo = g.run('prepara');
  assert.equal(dopo.status, 0, dopo.stdout + dopo.stderr);
  assert.deepEqual(g.drive(), { '01-da-implementare': [`${g.s.folder}#${g.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
  assert.equal(g.checkpoint(), congelato);
  assert.deepEqual([...mutations(f), ...mutations(g), ...daNonRiprendere(g)], []);
});

test('riga K: stessi byte e markdown diverso non chiude niente, e avvisa una volta per versione del codice', { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  f.state.intake.markdownSha256 = digest('markdown di un convertitore vecchio');
  f.saveState();
  const avvisi = () => (alertsOf(f).match(/conversione del documento cambiata/g) ?? []).length;
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.match(tick.stdout, /^SCRIVI_SPEC /m, 'the run goes on with the document it took in');
  const state = json(join(f.dir, 'turno.json'));
  assert.deepEqual([state.chiusura, state.recovery.sourceChanged], [undefined, undefined]);
  assert.equal(avvisi(), 1);
  writeFileSync(join(f.dir, 'recovery-force'), '');
  liberaLock(f.root);
  assert.match(f.run('prepara').stdout, /^SCRIVI_SPEC /m);
  assert.equal(avvisi(), 1, 'same code version, no second warning');
  assert.deepEqual(mutations(f), []);
});

test('riga H: una cartella nuova in 01 con un documento diverso chiude la run aperta, la vecchia resta in 02 accantonata e la nuova parte nello stesso tick', { skip: SOLO_LINUX }, t => {
  const nuovo = `# Cliente fixture\n\nLocation ID: ${LOCATION}\n\nConsulente strategico: Jordan Reed\n\nPipeline Acquisizione. Fase Nuovo lead. Fase Cliente.\n`;
  const f = runApertaSuDrive(t, { in01: nuovo });
  mkdirSync(join(f.root, 'artifacts', 'turni'), { recursive: true });
  writeFileSync(join(f.root, 'artifacts', 'turni', 'queue.json'), JSON.stringify({ lastKind: 'recovery' }));
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.match(tick.stdout, /^SCRIVI_SPEC /m);
  const state = json(join(f.dir, 'turno.json'));
  assert.deepEqual([state.run, state.intake.markdownSha256], ['AI-bis', digest(nuovo)]);
  assert.deepEqual(f.drive(), { '01-da-implementare': [], '02-in-corso': [`${f.s.folder} [chiusa AI1]#${f.state.drive.id}`, `${f.s.folder} [AI-bis]#request-new`], '03-fatto': [] });
  const archiviato = json(join(f.dir, 'run-history/AI1/root/artifacts', SLUG, 'turno.json'));
  assert.deepEqual([archiviato.chiusura.motivo, archiviato.chiusura.fonteNuova.markdownSha256], ['richiesta_nuova_in_01', digest(nuovo)]);
  assert.match(alertsOf(f), /richiesta con un documento diverso da quello della run AI1 aperta[\s\S]*resta in 02-in-corso come/);
  assert.deepEqual(mutations(f), []);
});

test('riprendi e implementa rifiutano una fonte cambiata non ancora vista dal tick e una run chiusa, senza scrivere e senza lock', { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  cambiaDocumento(f, nuovo);
  const prima = f.checkpoint();
  for (const comando of ['riprendi', 'implementa']) {
    const r = f.run(comando, '--client', SLUG);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /^RIPRESA_RIFIUTATA fonte Drive cambiata/m, comando);
    if (comando === 'riprendi') assert.equal(f.checkpoint(), prima, 'riprendi reads before taking the lock and writes nothing');
    else assert.deepEqual(json(join(f.dir, 'turno.json')).recovery, { sourceChanged: true, fonteNuova: { sourceSha256: digest(nuovo), markdownSha256: digest(nuovo) } },
      'implementa holds the lock: it leaves the new source to the next tick');
    assert.deepEqual(lockPresenti(f.root), [], comando);
  }
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).chiusura.motivo, 'fonte_cambiata');
  liberaLock(f.root);
  const chiuso = f.checkpoint();
  for (const comando of ['riprendi', 'implementa']) {
    const r = f.run(comando, '--client', SLUG);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout, /^RIPRESA_RIFIUTATA run AI1 chiusa .*fonte_cambiata/m, comando);
    assert.equal(f.checkpoint(), chiuso, comando);
    assert.deepEqual(lockPresenti(f.root), [], comando);
  }
  assert.deepEqual(mutations(f), []);
  assert.deepEqual(daNonRiprendere(f), []);
});

test('due chiusure di fila: la prima fonte nuova apre AI-bis, la seconda AI-bis3, e le due run chiuse restano in archivio', { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  const testi = [f.s.documentText + 'Fase Cliente.\n', f.s.documentText + 'Fase Cliente. Fase Perso.\n'];
  for (const [i, testo] of testi.entries()) {
    cambiaDocumento(f, testo);
    assert.equal(f.run('prepara').status, 0);
    assert.equal(json(join(f.dir, 'turno.json')).chiusura?.motivo, 'fonte_cambiata', `chiusura ${i + 1}`);
    assert.deepEqual(json(f.settingsPath).driveFolders['01-da-implementare'].map(c => c.Name), [f.s.folder], 'back in 01 with the requested name');
    liberaLock(f.root);
    const ripresa = f.run('prepara');
    assert.match(ripresa.stdout, /^SCRIVI_SPEC /m, ripresa.stdout + ripresa.stderr);
    const state = json(join(f.dir, 'turno.json'));
    assert.deepEqual([state.run, state.intake.markdownSha256], [['AI-bis', 'AI-bis3'][i], digest(testo)]);
  }
  for (const run of ['AI1', 'AI-bis']) assert.equal(json(join(f.dir, `run-history/${run}/root/artifacts`, SLUG, 'turno.json')).chiusura.run, run);
  assert.deepEqual(mutations(f), []);
});

test("il documento di un altro cliente chiude la run, l'intake lo ferma col location ID, e l'avviso di rientro si ripete ogni 24 ore", { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  const allow = readFileSync(join(f.root, 'locations.allow.json'), 'utf8');
  cambiaDocumento(f, '# Altro cliente\n\nLocation ID: ZzYyXxWwVvUuTtSsRrQq\n\nPipeline Vendite.\n');
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).chiusura.motivo, 'fonte_cambiata');
  liberaLock(f.root);
  assert.match(f.run('prepara').stdout, /^BLOCCATO location ID/m);
  const scaduto = json(join(f.dir, 'turno.json'));
  scaduto.attesa.scadenzaAt = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(scaduto));
  const congelato = f.checkpoint();
  const rientri = () => (alertsOf(f).match(/run AI1 chiusa e non ancora ripresa/g) ?? []).length;
  liberaLock(f.root);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(rientri(), 1);
  assert.match(alertsOf(f), /in 01 bloccata: location ID/);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(rientri(), 1, 'not resent within 24 hours');
  const avvisi = join(f.root, 'artifacts', 'turni', 'avvisi');
  for (const file of readdirSync(avvisi)) {
    const voce = json(join(avvisi, file));
    if (voce.testo?.startsWith(`attesa:${SLUG}:AI1:rientro_in_attesa`)) writeFileSync(join(avvisi, file), JSON.stringify({ ...voce, at: new Date(Date.now() - 25 * 3600_000).toISOString() }));
  }
  assert.equal(f.run('prepara').status, 0);
  assert.equal(rientri(), 2, 'resent after 24 hours, with the same key');
  assert.equal(f.checkpoint(), congelato, 'the closed checkpoint is not written');
  assert.equal(readFileSync(join(f.root, 'locations.allow.json'), 'utf8'), allow);
  assert.deepEqual(mutations(f), []);
});

test("un documento cambiato mentre l'autore lavora non arriva al CRM: il prossimo tick chiude la run e l'intake la riprende come AI-bis", { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t);
  Object.assign(f.state, { author: approvato(f) });
  writeFileSync(f.state.author.reviewPath, JSON.stringify({ approved: true, specSha256: f.state.author.specSha256, issues: [] }));
  f.saveState();
  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  impostazioni(f, { documentoDopoAuthorCheck: nuovo });

  // Come turno-worker: implementa in foreground, cosi' prosegui gira nel processo che ha gia' letto la fonte.
  const implementa = f.run('implementa', '--client', SLUG, '--foreground');
  assert.equal(implementa.status, 0, implementa.stdout + implementa.stderr);
  assert.deepEqual(mutations(f), [], 'no CRM write on a source that changed after the approved spec');
  const fermo = json(join(f.dir, 'turno.json'));
  assert.equal(fermo.recovery.sourceChanged, true);
  assert.equal(fermo.recovery.fonteNuova.markdownSha256, digest(nuovo));
  assert.equal(fermo.fasi.apply, undefined);

  liberaLock(f.root);
  const chiusura = f.run('prepara');
  assert.equal(chiusura.status, 0, chiusura.stdout + chiusura.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).chiusura?.motivo, 'fonte_cambiata');
  assert.deepEqual(f.drive()['01-da-implementare'], [`${f.s.folder}#${f.state.drive.id}`]);

  liberaLock(f.root);
  const ripresa = f.run('prepara');
  assert.equal(ripresa.status, 0, ripresa.stdout + ripresa.stderr);
  assert.match(ripresa.stdout, /^SCRIVI_SPEC /m);
  const nuova = json(join(f.dir, 'turno.json'));
  assert.deepEqual([nuova.run, nuova.intake.markdownSha256], ['AI-bis', digest(nuovo)]);
  assert.deepEqual(mutations(f), []);
});

test("Drive illeggibile subito prima dell'apply: nessuna scrittura CRM, nessun tentativo consumato, il giro dopo applica", { skip: SOLO_LINUX }, async t => {
  const f = implementDaLanciare(t);
  f.state.recovery = { attempts: 2, fingerprint: 'impronta', codeVersion: 'codice', action: 'implement', lastAttemptAt: new Date().toISOString() };
  f.saveState();
  impostazioni(f, { catOriginaleFallisce: true });
  const fermo = f.run('prosegui', '--client', SLUG);
  assert.equal(fermo.status, 0, fermo.stdout + fermo.stderr);
  assert.deepEqual(mutations(f), []);
  const dopo = json(join(f.dir, 'turno.json'));
  assert.equal(dopo.fasi.apply, undefined);
  assert.equal(dopo.recovery.attempts, 1, 'the attempt that never started is given back');
  assert.equal(dopo.recovery.sourceChanged, undefined);
  assert.equal(alertsOf(f), '', 'a transient Drive error is not an alarm');

  impostazioni(f, { catOriginaleFallisce: false });
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'consegna' });
  const ripreso = f.run('prosegui', '--client', SLUG);
  assert.equal(ripreso.status, 0, ripreso.stdout + ripreso.stderr);
  assert.equal(mutations(f).length, 1, 'with Drive back the apply starts');
});

/** La cartella della run passa in 03-fatto, come il move del worker prima di `fatto drive03`, e il documento cambia li'. */
function cartellaIn03ConDocumento(f, testo) {
  const s = json(f.settingsPath);
  if (s.driveFolders['02-in-corso'].length) [s.driveFolders['03-fatto'], s.driveFolders['02-in-corso']] = [s.driveFolders['02-in-corso'], []];
  s.driveFolders['03-fatto'][0].files[s.originalFile] = { id: 'original-v2', text: testo };
  s.documentText = testo;
  writeFileSync(f.settingsPath, JSON.stringify(s));
}

for (const [caso, fase] of [['M1: handoff accettato e non ancora consegnato', "F': handoff non ancora consegnato"],
  ['M1 e T1: run bloccata, worker morto fra lo spostamento in 03 e fatto drive03', 'E: apply parziale, draft sul CRM']]) {
  test(`${caso}: una cartella vista in 03-fatto non si chiude mai, il documento nuovo e' fonte_dopo_consegna`, { skip: SOLO_LINUX }, t => {
    const f = runApertaSuDrive(t);
    Object.assign(f.state, FASI_APERTE[fase](f));
    f.saveState();
    const nuovo = f.s.documentText + 'Fase Cliente.\n';
    cartellaIn03ConDocumento(f, nuovo);
    for (const giro of [1, 2]) {
      liberaLock(f.root);
      const tick = f.run('prepara');
      assert.equal(tick.status, 0, tick.stdout + tick.stderr);
      const state = json(join(f.dir, 'turno.json'));
      assert.equal(state.chiusura, undefined, `giro ${giro}: ${JSON.stringify(state.chiusura)}`);
      assert.equal(state.recovery?.sourceChanged, undefined, `giro ${giro}`);
      assert.equal(state.fonteDopoConsegna?.markdownSha256, digest(nuovo), `giro ${giro}`);
      assert.equal(state.attesa?.codice, 'fonte_dopo_consegna', `giro ${giro}`);
      assert.deepEqual(f.drive(), { '01-da-implementare': [], '02-in-corso': [], '03-fatto': [`${f.s.folder}#${f.state.drive.id}`] }, `giro ${giro}`);
    }
    assert.doesNotMatch(alertsOf(f), /run AI1 chiusa|torna in 01/);
    assert.equal((alertsOf(f).match(/attesa fonte_dopo_consegna scaduta/g) ?? []).length, 1, 'one warning per version');
    cartellaIn03ConDocumento(f, f.s.documentText);
    liberaLock(f.root);
    assert.equal(f.run('prepara').status, 0);
    const tornato = json(join(f.dir, 'turno.json'));
    assert.deepEqual([tornato.chiusura, tornato.fonteDopoConsegna], [undefined, undefined], 'the delivered document back on Drive ends the wait');
    assert.notEqual(tornato.attesa?.codice, 'fonte_dopo_consegna');
    assert.deepEqual(mutations(f), []);
    assert.deepEqual(daNonRiprendere(f), []);
  });
}

test('B8: a closed client whose original changed and whose review was altered reports the conflict', { skip: SOLO_LINUX }, async t => {
  const f = await closedFixture(t);
  f.tick();
  f.editDrive(s => { s.originalText = 'document-fixturX'; s.uploads[0].text += '\nRiga aggiunta su Drive.\n'; s.modTimes = { [f.deliveryName]: '2026-10-03T09:00:00.000Z' }; });
  assert.match(f.tick().stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
  assert.equal(f.run('riconcilia', '--client', SLUG).status, 1);
  const dopo = json(join(f.dir, 'turno.json'));
  assert.match(dopo.esito.errore, /file di review Drive non corrisponde/, 'the finish path sees the altered review, as it does without a new document');
  assert.equal(dopo.chiusura, undefined);
});

test("T2: un documento corretto prima del tick che mette author_failed fuori coda chiude la run invece di farla uscire dalla coda", { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  f.state.author = { attempts: 3, status: 'failed', error: 'autore fallito o scaduto dopo 720 secondi' };
  f.saveState();
  assert.match(f.run('prepara').stdout, /^SCRIVI_SPEC /m);
  const state = json(join(f.dir, 'turno.json'));
  state.author = { ...state.author, attempts: 4, status: 'failed', error: 'autore fallito al quarto tentativo' };
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  cambiaDocumento(f, nuovo);

  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.doesNotMatch(tick.stdout, /SCRIVI_SPEC|RIPRENDI_CONSEGNA/);
  const chiuso = json(join(f.dir, 'turno.json'));
  assert.deepEqual([chiuso.chiusura?.motivo, chiuso.chiusura?.fonteNuova?.markdownSha256], ['fonte_cambiata', digest(nuovo)], JSON.stringify(chiuso.attesa));
  assert.equal(chiuso.attesa.codice, 'rientro_in_attesa');
  assert.deepEqual(f.drive(), { '01-da-implementare': [`${f.s.folder}#${f.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
  assert.doesNotMatch(alertsOf(f), /attesa author_failed scaduta/, 'the client never left the queue');

  liberaLock(f.root);
  const ripresa = f.run('prepara');
  assert.match(ripresa.stdout, /^SCRIVI_SPEC /m, ripresa.stdout + ripresa.stderr);
  assert.deepEqual([json(join(f.dir, 'turno.json')).run, json(join(f.dir, 'turno.json')).intake.markdownSha256], ['AI-bis', digest(nuovo)]);
  assert.deepEqual(mutations(f), []);
});

test('B5: una fonte cambiata che torna quella presa in carico toglie sourceChanged e non chiude la run', { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  Object.assign(f.state, { recovery: { sourceChanged: true, fonteNuova: { sourceSha256: digest('versione intermedia'), markdownSha256: digest('versione intermedia') } },
    attesa: { codice: 'source_changed', dal: ADESSO(), scadenzaAt: ADESSO(), esito: null } });
  f.saveState();
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  const state = json(join(f.dir, 'turno.json'));
  assert.equal(state.chiusura, undefined, JSON.stringify(state.chiusura));
  assert.deepEqual([state.recovery?.sourceChanged, state.recovery?.fonteNuova], [undefined, undefined]);
  assert.notEqual(state.attesa?.codice, 'source_changed');
  assert.deepEqual(f.drive(), { '01-da-implementare': [], '02-in-corso': [`${f.s.folder}#${f.state.drive.id}`], '03-fatto': [] });
  assert.doesNotMatch(alertsOf(f), /run AI1 chiusa/);
  assert.deepEqual(mutations(f), []);
});

test("T3: uno scarta morto fra la chiusura e la segnalazione: il tick riporta la cartella in 01 segnalata, e l'intake non riprende il documento scartato", { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t);
  const { chiudiRun } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'chiusura.mjs')));
  chiudiRun(f.state, { motivo: 'scartata', at: ADESSO(), da: 'operatore-shell', stato: 'blocked', crm: 'nessuna_scrittura', fonteNuova: null, nota: 'manca la pipeline' });
  f.saveState();
  const restituzione = f.run('prepara');
  assert.equal(restituzione.status, 0, restituzione.stdout + restituzione.stderr);
  assert.deepEqual(f.drive(), { '01-da-implementare': [`${f.s.folder}#${f.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
  assert.match(json(f.settingsPath).driveFolders['01-da-implementare'][0].files['BLOCCATO.md']?.text ?? '', /manca la pipeline/);
  for (const giro of [1, 2]) {
    liberaLock(f.root);
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, tick.stdout + tick.stderr);
    assert.doesNotMatch(tick.stdout, /SCRIVI_SPEC/, `giro ${giro}: the discarded document does not come back`);
    assert.equal(json(join(f.dir, 'turno.json')).run, 'AI1');
  }
  assert.match(json(join(f.root, 'artifacts/turni/queue.json')).clients.find(entry => entry.slug === SLUG).reason, /in 01 bloccata: documento non processabile/);
  assert.deepEqual(mutations(f), []);
});

test("B7: scarta su una run gia' chiusa da una fonte nuova segnala la cartella com'e' adesso in 01, e l'intake non la riprende", { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  cambiaDocumento(f, f.s.documentText + 'Fase Cliente.\n');
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).chiusura.motivo, 'fonte_cambiata');
  assert.deepEqual(f.drive()['01-da-implementare'], [`${f.s.folder}#${f.state.drive.id}`]);
  liberaLock(f.root);
  const r = comeAltro(f, 'operatore-shell', 'scarta', '--client', SLUG, '--motivo', 'anche questa versione non va');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.doesNotMatch(tick.stdout, /SCRIVI_SPEC/, 'the discarded folder stays in 01');
  assert.equal(json(join(f.dir, 'turno.json')).run, 'AI1');
  assert.deepEqual(mutations(f), []);
});

test("T2: recovery_retry senza piano e con il documento riscritto prima del tick che lo mette fuori coda: la run si chiude", { skip: SOLO_LINUX }, async t => {
  const f = await retryFixture(t, 8);
  assert.match(f.run('prepara').stdout, /^RIPRENDI_CONSEGNA /m);
  liberaLock(f.root);
  const state = f.state(); state.recovery.attempts = 8; state.recovery.lastError = 'recovery source evidence invalid: fixture';
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  impostazioni(f, { originalText: `# Cliente fixture\n\nLocation ID: ${LOCATION}\n\nDocumento riscritto dal cliente.\n` });
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  const dopo = f.state();
  assert.deepEqual([dopo.chiusura?.motivo, dopo.chiusura?.crm], ['fonte_cambiata', 'scritture_possibili'], JSON.stringify(dopo.attesa));
  assert.equal(json(join(f.root, 'settings.json')).stage, '01-da-implementare');
  assert.doesNotMatch(f.alerts(), /nessun piano da consegnare/, 'the client never left the queue');
});

test('M2: implementa rifiutato sotto il worker lascia il lock al worker e registra la fonte nuova, che il tick dopo chiude', { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  cambiaDocumento(f, nuovo);
  tieniLock(f.root, lockCliente(SLUG), { owner: OWNER, slug: SLUG, fase: 'implementazione' });
  const r = spawnSync(process.execPath, ['scripts/turno.mjs', 'implementa', '--client', SLUG, '--foreground'],
    { cwd: f.root, env: { ...f.env, GHL_CRON_WORKER_PID: String(process.pid) }, encoding: 'utf8', timeout: 10000 });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /^RIPRESA_RIFIUTATA fonte Drive cambiata/m);
  assert.equal(leggiLock(f.root, lockCliente(SLUG))?.owner, OWNER, 'the worker still holds its client and writes the checkpoint after the child');
  const fermo = json(join(f.dir, 'turno.json'));
  assert.deepEqual([fermo.recovery?.sourceChanged, fermo.recovery?.fonteNuova?.markdownSha256], [true, digest(nuovo)]);
  liberaLock(f.root);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).chiusura?.motivo, 'fonte_cambiata');
  assert.deepEqual(mutations(f), []);
});

/** author_failed fuori coda con BLOCCATO.md, come dopo il quarto tentativo. */
function autoreFuoriCoda(t) {
  const f = runApertaSuDrive(t);
  f.state.author = { attempts: 3, status: 'failed', error: 'autore fallito o scaduto dopo 720 secondi' };
  f.saveState();
  assert.match(f.run('prepara').stdout, /^SCRIVI_SPEC /m);
  const state = json(join(f.dir, 'turno.json'));
  state.author = { ...state.author, attempts: 4, status: 'failed', error: 'autore fallito al quarto tentativo' };
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(state));
  liberaLock(f.root);
  assert.equal(f.run('prepara').status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).attesa.esito.uscita, 'fuori_coda');
  return f;
}
const sostituisciDocumenti = (f, documenti) => {
  const s = json(f.settingsPath);
  const cartella = s.driveFolders['02-in-corso'][0];
  delete cartella.files[s.originalFile];
  for (const [nome, text] of Object.entries(documenti)) cartella.files[nome] = { id: `doc-${digest(nome).slice(0, 8)}`, text };
  writeFileSync(f.settingsPath, JSON.stringify(s));
  liberaLock(f.root);
};

test('M3: il documento corretto caricato con un nome nuovo al posto del vecchio chiude la run fuori coda, e riparte come AI-bis', { skip: SOLO_LINUX }, t => {
  const f = autoreFuoriCoda(t);
  const bloccato = json(f.settingsPath).driveFolders['02-in-corso'][0].files['BLOCCATO.md'].text;
  assert.match(bloccato, /al posto della vecchia[^.]*anche con un nome diverso/);
  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  sostituisciDocumenti(f, { 'Documento corretto.txt': nuovo });
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  const chiuso = json(join(f.dir, 'turno.json'));
  assert.deepEqual([chiuso.chiusura?.motivo, chiuso.chiusura?.fonteNuova?.markdownSha256], ['fonte_cambiata', digest(nuovo)], JSON.stringify(chiuso.attesa));
  assert.deepEqual(f.drive()['01-da-implementare'], [`${f.s.folder}#${f.state.drive.id}`]);
  liberaLock(f.root);
  const ripresa = f.run('prepara');
  assert.match(ripresa.stdout, /^SCRIVI_SPEC /m, ripresa.stdout + ripresa.stderr);
  const nuova = json(join(f.dir, 'turno.json'));
  assert.deepEqual([nuova.run, nuova.intake.markdownSha256], ['AI-bis', digest(nuovo)]);
  assert.deepEqual(mutations(f), []);
});

test("M3: un originale tolto con due documenti al suo posto non chiude niente e avvisa una volta, con chiave stabile", { skip: SOLO_LINUX }, t => {
  const f = autoreFuoriCoda(t);
  sostituisciDocumenti(f, { 'Versione A.txt': f.s.documentText + 'A.\n', 'Versione B.txt': f.s.documentText + 'B.\n' });
  for (const giro of [1, 2]) {
    liberaLock(f.root);
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, tick.stdout + tick.stderr);
    assert.equal(json(join(f.dir, 'turno.json')).chiusura, undefined, `giro ${giro}`);
    assert.equal(inCoda(f).reason, 'originale assente nel listing di Drive: riprovo al prossimo tick');
  }
  assert.equal((alertsOf(f).match(/originale assente su Drive/g) ?? []).length, 1);
  assert.match(alertsOf(f), /al posto della vecchia/);
  assert.deepEqual(mutations(f), []);
});

test("B4: una run con la sola richiesta d'implementazione e nessuna scrittura chiude dicendo nessuna scrittura CRM", { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  Object.assign(f.state, { author: approvato(f), worker: { status: 'failed', implementationRequested: true, implementationStartedAt: ADESSO() } });
  f.saveState();
  cambiaDocumento(f, f.s.documentText + 'Fase Cliente.\n');
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.deepEqual([json(join(f.dir, 'turno.json')).chiusura?.motivo, json(join(f.dir, 'turno.json')).chiusura?.crm], ['fonte_cambiata', 'nessuna_scrittura']);
  assert.match(alertsOf(f), /run AI1 chiusa[\s\S]*nessuna scrittura CRM/);
  assert.deepEqual(mutations(f), []);
});

const ALTRO = 'altro-cliente';
const LOCATION_ALTRO = 'zYxWvUtSrQpOnMlKjIhG';
/** Un secondo cliente con la run aperta in 02 e un apply fallito: candidato alla recovery a ogni tick. */
function altroClienteDaRiprendere(f) {
  const testo = `# Altro cliente\n\nLocation ID: ${LOCATION_ALTRO}\n\nPipeline Vendite.\n`;
  const cartella = `Altro cliente - ${LOCATION_ALTRO}`;
  const s = json(f.settingsPath);
  s.driveFolders['02-in-corso'].push({ Name: cartella, ID: 'altro-folder-id', files: { 'originale.txt': { id: 'altro-original', text: testo } } });
  writeFileSync(f.settingsPath, JSON.stringify(s));
  mkdirSync(join(f.root, 'artifacts', ALTRO), { recursive: true });
  writeFileSync(join(f.root, 'artifacts', ALTRO, 'turno.json'), JSON.stringify({ schemaVersion: 1, slug: ALTRO, owner: 'altro-owner', run: 'AI1', inizio: ADESSO(),
    intake: { locationId: LOCATION_ALTRO, sourceSha256: digest(testo), markdownSha256: digest(testo) },
    drive: { cartella, id: 'altro-folder-id', originale: 'originale.txt' }, fasi: { drive02: { status: 'moved_verified' }, apply: { exit: 1 } } }));
}

test("N1: una run non terminale vista in 03 con il documento cambiato non ferma la recovery di un altro cliente", { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  Object.assign(f.state, FASI_APERTE['E: apply parziale, draft sul CRM'](f), { inizio: '2020-01-01T00:00:00.000Z' });
  f.saveState();
  cartellaIn03ConDocumento(f, f.s.documentText + 'Fase Cliente.\n');
  altroClienteDaRiprendere(f);
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.match(tick.stdout, new RegExp(`^RIPRENDI_CONSEGNA .*"slug":"${ALTRO}"`, 'm'), tick.stdout);
  const state = json(join(f.dir, 'turno.json'));
  assert.deepEqual([state.chiusura, state.attesa?.codice], [undefined, 'fonte_dopo_consegna']);
  assert.equal(state.recovery, undefined, 'the run seen in 03 spends no attempt');
  assert.deepEqual(mutations(f), []);
});

test("N5: una run in 02 gia' vista in 03 con il documento cambiato non va in guasto e non si chiude", { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  f.state.observedDriveStage = '03-fatto';
  f.saveState();
  const nuovo = f.s.documentText + 'Fase Cliente.\n';
  cambiaDocumento(f, nuovo);
  for (const giro of [1, 2]) {
    liberaLock(f.root);
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, `giro ${giro}: ${tick.stdout}${tick.stderr}`);
    const state = json(join(f.dir, 'turno.json'));
    assert.deepEqual([state.chiusura, state.recovery?.sourceChanged, state.fonteDopoConsegna?.markdownSha256], [undefined, undefined, digest(nuovo)], `giro ${giro}`);
  }
  assert.deepEqual(f.drive(), { '01-da-implementare': [], '02-in-corso': [`${f.s.folder}#${f.state.drive.id}`], '03-fatto': [] });
  assert.deepEqual(mutations(f), []);
});

test("N6: l'originale tolto da una cartella consegnata in 03 resta in inventario, senza avviso", { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  Object.assign(f.state, FASI_APERTE['E: apply parziale, draft sul CRM'](f));
  f.saveState();
  cartellaIn03ConDocumento(f, f.s.documentText);
  const s = json(f.settingsPath);
  const [cartella] = s.driveFolders['03-fatto'];
  delete cartella.files[s.originalFile];
  Object.assign(cartella.files, { 'Versione A.txt': { id: 'doc-a', text: s.documentText + 'A.\n' }, 'Versione B.txt': { id: 'doc-b', text: s.documentText + 'B.\n' } });
  writeFileSync(f.settingsPath, JSON.stringify(s));
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.equal(inCoda(f).reason, 'originale assente nel listing di Drive: riprovo al prossimo tick');
  assert.doesNotMatch(alertsOf(f), /originale assente su Drive/);
  assert.deepEqual(mutations(f), []);
});

test('N7: una run chiusa da uno scarta fra la lettura dei checkpoint e il lock della scansione torna in 01 nello stesso tick', { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t);
  Object.assign(f.state, FASI_APERTE["F': handoff non ancora consegnato"](f));
  f.saveState();
  const { chiudiRun } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'chiusura.mjs')));
  const chiuso = chiudiRun(structuredClone(f.state), { motivo: 'scartata', at: ADESSO(), da: 'operatore-shell', stato: 'human_handoff', crm: 'scritture_possibili', fonteNuova: null, nota: 'manca la pipeline' });
  const s = json(f.settingsPath);
  s.riscriviAlListing = { stage: '02-in-corso', file: join(f.dir, 'turno.json'), text: JSON.stringify(chiuso) };
  writeFileSync(f.settingsPath, JSON.stringify(s));
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.deepEqual(f.drive(), { '01-da-implementare': [`${f.s.folder}#${f.state.drive.id}`], '02-in-corso': [], '03-fatto': [] });
  assert.equal(f.checkpoint(), JSON.stringify(chiuso), 'the closed checkpoint stays frozen');
  assert.match(inCoda(f).reason, /run AI1 chiusa \(scartata\)/);
  assert.deepEqual(mutations(f), []);
});

for (const [variante, osservata] of [['cartella in 03 e checkpoint che non lo sa', false], ["cartella in 03 gia' osservata da una ripresa", true]]) {
  test(`N2: ${variante}, un documento diverso in 01 e' una richiesta nuova su un consegnato: AI-bis, e la run in 03 non si chiude`, { skip: SOLO_LINUX }, t => {
    const nuovo = `# Cliente fixture\n\nLocation ID: ${LOCATION}\n\nConsulente strategico: Jordan Reed\n\nPipeline Acquisizione. Fase Nuovo lead. Fase Cliente.\n`;
    const f = runApertaSuDrive(t, { in01: nuovo });
    Object.assign(f.state, FASI_APERTE["F': handoff non ancora consegnato"](f), osservata ? { observedDriveStage: '03-fatto' } : {});
    f.saveState();
    cartellaIn03ConDocumento(f, f.s.documentText);
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, tick.stdout + tick.stderr);
    assert.match(tick.stdout, /^SCRIVI_SPEC /m);
    const state = json(join(f.dir, 'turno.json'));
    assert.deepEqual([state.run, state.intake.markdownSha256], ['AI-bis', digest(nuovo)]);
    const archiviato = json(join(f.dir, 'run-history/AI1/root/artifacts', SLUG, 'turno.json'));
    assert.equal(archiviato.chiusura, undefined, 'a delivered run is history, not a closed one');
    assert.deepEqual(f.drive(), { '01-da-implementare': [], '02-in-corso': [`${f.s.folder} [AI-bis]#request-new`], '03-fatto': [`${f.s.folder}#${f.state.drive.id}`] });
    assert.doesNotMatch(alertsOf(f), /run AI1 chiusa|resta in 02-in-corso/);
    assert.deepEqual(mutations(f), []);
  });
}

test("ScartataNonRiparte: uno scarta che segnala la cartella dopo che il tick ha letto segnalate non fa ripartire il documento scartato", { skip: SOLO_LINUX }, async t => {
  const f = runApertaSuDrive(t);
  const { chiudiRun } = await import(pathToFileURL(join(f.root, 'src', 'turno', 'chiusura.mjs')));
  chiudiRun(f.state, { motivo: 'scartata', at: ADESSO(), da: 'operatore-shell', stato: 'blocked', crm: 'nessuna_scrittura', fonteNuova: null, nota: 'manca la pipeline' });
  f.saveState();
  // Lo scarta della persona ha chiuso la run e riportato la cartella in 01, e tiene ancora il lock del cliente.
  const s = json(f.settingsPath);
  s.driveFolders['01-da-implementare'] = s.driveFolders['02-in-corso'];
  s.driveFolders['02-in-corso'] = [];
  s.allaLettura01 = { argomenti: ['scarta', '--client', SLUG, '--motivo', 'manca la pipeline'], owner: 'operatore-shell', lock: `${lockCliente(SLUG)}.d` };
  writeFileSync(f.settingsPath, JSON.stringify(s));
  tieniLock(f.root, lockCliente(SLUG), { owner: 'operatore-shell', slug: SLUG, fase: 'scarta' });
  for (const giro of [1, 2]) {
    const tick = f.run('prepara');
    assert.equal(tick.status, 0, tick.stdout + tick.stderr);
    assert.doesNotMatch(tick.stdout, /SCRIVI_SPEC/, `giro ${giro}: the discarded document does not come back`);
    assert.equal(json(join(f.dir, 'turno.json')).run, 'AI1');
    liberaLock(f.root);
  }
  assert.equal(json(f.settingsPath).allaLettura01, undefined, 'the person command ran during the tick');
  assert.ok(segnalata(f, 'documento non processabile'));
  assert.deepEqual(mutations(f), []);
});

test('N3: riprova dopo uno scarta rimette in coda la cartella, e il tick dopo non la risegnala', { skip: SOLO_LINUX }, t => {
  const f = runApertaSuDrive(t);
  const r = comeAltro(f, 'operatore-shell', 'scarta', '--client', SLUG, '--motivo', 'manca la pipeline');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(f.run('riprova', '--cartella', f.s.folder).status, 0);
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.match(tick.stdout, /^SCRIVI_SPEC /m, tick.stdout);
  assert.equal(json(join(f.dir, 'turno.json')).run, 'AI-bis');
  assert.equal(segnalata(f, 'documento non processabile'), undefined);
  assert.deepEqual(mutations(f), []);
});

for (const primaCopia of ['fallita', 'completata senza ricevuta', 'con cambio di destinatario', 'con cambio di destinatario in una nuova run', 'con modifica umana']) {
  test(`il tick riprende la parziale dopo la prima copia Markdown ${primaCopia}`, { skip: SOLO_LINUX }, async t => {
    const f = await partialHandoffFixture(t);
    const shim = join(f.root, 'mock-bin', 'rclone');
    const originale = readFileSync(shim, 'utf8');
    const cambiaDestinatario = primaCopia.startsWith('con ');
    if (primaCopia.endsWith('in una nuova run')) {
      const statePath = join(f.dir, 'turno.json');
      const turno = json(statePath);
      turno.redo = { previousRuns: ['R0'] };
      writeFileSync(statePath, JSON.stringify(turno));
    }
    if (cambiaDestinatario) impostazioni(f, { missingRecipient: true });
    const eseguiPoiFallisci = primaCopia === 'fallita' ? '' : 'sh "$0.orig" "$@" || exit $?';
    writeFileSync(shim + '.orig', originale);
    writeFileSync(shim, originale.replace('\n', `\nif [ "$1" = copyto ]; then\n${eseguiPoiFallisci}\nexit 17\nfi\n`));
    assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 1);
    writeFileSync(shim, originale);
    const checkpoint = json(join(f.dir, 'turno.json'));
    assert.equal(checkpoint.humanHandoff.status, 'accepted');
    assert.ok(!checkpoint.reviewFileId);
    if (cambiaDestinatario) impostazioni(f, { missingRecipient: false });
    const settingsPath = join(f.root, 'settings.json');
    if (primaCopia === 'con modifica umana') {
      const settings = json(settingsPath);
      settings.uploads[0].text = 'nota salvata dal revisore';
      writeFileSync(settingsPath, JSON.stringify(settings));
    }
    const preparato = f.run('prepara', '--client', SLUG);
    assert.match(preparato.stdout, /^RIPRENDI_CONSEGNA .*"action":"partial"/m);
    const ripresa = f.run('consegna-parziale', '--client', SLUG);
    if (primaCopia === 'con modifica umana') {
      assert.equal(ripresa.status, 1);
      assert.equal(json(settingsPath).stage, '02-in-corso');
      assert.equal(json(settingsPath).uploads[0].text, 'nota salvata dal revisore');
      assert.ok(!json(join(f.dir, 'turno.json')).reviewFileId);
      assert.ok(!f.commands().some(c => c.tool === 'slack' && c.name === 'chat.postMessage'));
      return;
    }
    assert.equal(ripresa.status, 0, ripresa.stderr);
    assert.equal(f.commands().filter(c => c.tool === 'slack' && c.name === 'chat.postMessage').length, 2);
    assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
    const drive = json(join(f.root, 'settings.json'));
    assert.equal(drive.stage, '03-fatto');
    assert.equal(drive.uploads.length, 2);
    assert.deepEqual(mutations(f), []);
  });
}

// CONS-6: la parziale col primo caricamento gia' provato. Il tecnico si risolve al giro dopo e la nota del referto cambia.
async function parzialeCaricataSenzaTecnico(t) {
  const f = await partialHandoffFixture(t);
  impostazioni(f, { missingRecipient: true });
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 1);
  const caricata = json(join(f.dir, 'turno.json'));
  assert.ok(caricata.reviewFileId && caricata.fasi.consegna?.sha256, 'il primo caricamento della parziale e provato');
  impostazioni(f, { missingRecipient: false });
  return f;
}
const refertoParzialeSuDrive = f => json(join(f.root, 'settings.json')).uploads.find(u => u.remote.endsWith('/review.run-AI1.md'));
function revisoreCorreggeLaParziale(f) {
  const uploads = json(join(f.root, 'settings.json')).uploads;
  uploads.find(u => u.remote.endsWith('/review.run-AI1.md')).text += '\nCorrezione del revisore.\n';
  impostazioni(f, { uploads });
  return refertoParzialeSuDrive(f).text;
}

test('CONS-6: sulla parziale la nota cambiata non copre il referto corretto dal revisore in 02, nemmeno al giro dopo', { skip: SOLO_LINUX }, async t => {
  const f = await parzialeCaricataSenzaTecnico(t);
  const corretto = revisoreCorreggeLaParziale(f);
  for (const giro of ['primo', 'secondo']) {
    assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 1);
    assert.equal(refertoParzialeSuDrive(f).text, corretto, `${giro} giro: la correzione del revisore resta su Drive`);
    assert.equal(json(join(f.root, 'settings.json')).stage, '02-in-corso');
  }
  assert.deepEqual(mutations(f), []);
});

test('CONS-6: sulla parziale un ricaricamento fallito non fa perdere la ricevuta, e il giro dopo non copre la correzione del revisore', { skip: SOLO_LINUX }, async t => {
  const f = await parzialeCaricataSenzaTecnico(t);
  const shim = join(f.root, 'mock-bin', 'rclone');
  const originale = readFileSync(shim, 'utf8');
  writeFileSync(shim, originale.replace('\n', '\nif [ "$1" = copyto ]; then exit 17; fi\n'));
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 1);
  writeFileSync(shim, originale);
  const corretto = revisoreCorreggeLaParziale(f);
  f.run('consegna-parziale', '--client', SLUG);
  assert.equal(refertoParzialeSuDrive(f).text, corretto, 'la correzione del revisore resta su Drive');
});

test('CONS-6: sulla parziale un ricaricamento fallito, senza modifiche su Drive, si riprende da solo e chiude in 03', { skip: SOLO_LINUX }, async t => {
  const f = await parzialeCaricataSenzaTecnico(t);
  const shim = join(f.root, 'mock-bin', 'rclone');
  const originale = readFileSync(shim, 'utf8');
  writeFileSync(shim, originale.replace('\n', '\nif [ "$1" = copyto ]; then exit 17; fi\n'));
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 1);
  writeFileSync(shim, originale);
  assert.match(f.run('prepara', '--client', SLUG).stdout, /^RIPRENDI_CONSEGNA .*"action":"partial"/m, 'il tick riprende la parziale');
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  assert.equal(refertoParzialeSuDrive(f).text, readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'));
});

test('CONS-4: sulla parziale il referto diverso su Drive resta ripreso dal tick, e chiude in 03 quando il file viene tolto', { skip: SOLO_LINUX }, async t => {
  const f = await parzialeCaricataSenzaTecnico(t);
  revisoreCorreggeLaParziale(f);
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 1);
  assert.match(readFileSync(join(f.dir, 'referto.turno-AI1.md'), 'utf8'), /cancella il file dalla cartella/);
  assert.match(f.run('prepara', '--client', SLUG).stdout, /^RIPRENDI_CONSEGNA .*"action":"partial"/m, 'la parziale resta ripresa dal tick');
  impostazioni(f, { uploads: json(join(f.root, 'settings.json')).uploads.filter(u => !u.remote.endsWith('/review.run-AI1.md')) });
  const ripresa = f.run('consegna-parziale', '--client', SLUG);
  assert.equal(ripresa.status, 0, ripresa.stderr);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  assert.equal(refertoParzialeSuDrive(f).text, readFileSync(join(f.dir, 'review.run-AI1.md'), 'utf8'));
  assert.deepEqual(mutations(f), []);
});

for (const [tipo, cambio] of [['byte', { text: 'annotazione umana' }], ['ID', { id: 'altro-file-stessi-byte' }]]) {
  test(`conflitto sul referto completo durante il move in 03 (${tipo})`, { skip: SOLO_LINUX }, async t => {
    const f = await appliedFixture(t);
    const settingsFile = join(f.root, 'settings.json');
    impostazioni(f, { cambioRefertoNelMove: cambio });
    const prima = f.run('riprendi', '--client', SLUG, '--foreground');
    assert.equal(prima.status, 1, prima.stdout + prima.stderr);
    const stato = () => json(join(f.dir, 'turno.json'));
    assert.equal(json(settingsFile).stage, '03-fatto');
    assert.equal(stato().fasi.drive03, undefined);
    assert.notEqual(stato().worker.status, 'completed');
    assert.match(stato().esito.errore, /file di review Drive/);
    const azione = f.run('prepara', '--client', SLUG);
    assert.match(azione.stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
    const primaDiRiprovare = f.commands().length;
    impostazioni(f, { missingRecipient: true });
    assert.equal(f.run('riconcilia', '--client', SLUG).status, 1);
    const md = json(settingsFile).uploads.find(u => u.remote.endsWith('/delivery.run-AI1.md'));
    for (const [k, v] of Object.entries(cambio)) assert.equal(md[k], v);
    assert.equal(f.commands().slice(primaDiRiprovare).some(c => c.tool === 'rclone' && c.args[0] === 'copyto'), false);
    const settings = json(settingsFile);
    const originale = settings.uploads.find(u => u.remote === md.remote);
    originale.id = 'fixture-review-file';
    originale.text = readFileSync(join(f.dir, 'delivery.run-AI1.md'), 'utf8');
    settings.missingRecipient = false;
    writeFileSync(settingsFile, JSON.stringify(settings));
    await atScheduledRetry({ dir: f.dir, root: f.root, state: stato });
    assert.match(f.run('prepara', '--client', SLUG).stdout, /^RIPRENDI_CONSEGNA .*"action":"finish"/m);
    const chiusura = f.run('riconcilia', '--client', SLUG);
    assert.equal(chiusura.status, 0, chiusura.stderr + JSON.stringify(stato().esito));
    assert.equal(stato().worker.status, 'completed');
    assert.equal(f.commands().filter(c => c.tool === 'slack' && c.name === 'chat.postMessage').length, 2);
    assert.deepEqual(mutations(f), []);
  });
}

function specApprovatoPerIlTick(t, settings) {
  const f = fixture(t, settings);
    cpSync(join(AGENT, 'scripts', 'turno-worker.mjs'), join(f.root, 'scripts', 'turno-worker.mjs'));
  f.state.author = approvato(f);
  f.state.worker = { status: 'review-approved' };
  writeFileSync(f.state.author.reviewPath, JSON.stringify({ approved: true, specSha256: f.state.author.specSha256, issues: [] }));
  f.saveState();
  liberaLock(f.root);
  return { ...f, stato: () => json(join(f.dir, 'turno.json')),
    tick: () => spawnSync(process.execPath, ['scripts/turno-worker.mjs', '--owner', OWNER], { cwd: f.root, env: f.env, encoding: 'utf8', timeout: 30000 }) };
}

test('implement ritentato dopo review: preflight persistente termina fuori coda', {skip: SOLO_LINUX}, async t => {
  const f = specApprovatoPerIlTick(t, {authorCheckExit: 2});
  assert.notEqual(f.tick().status, 0);
  const giro = f.stato();
  assert.equal(giro.recovery.action, 'implement');
  const { codiceAttesa } = await import(pathToFileURL(join(f.root, 'src/turno/lifecycle.mjs')));
  assert.equal(codiceAttesa(giro), 'recovery_retry');
  await atScheduledRetry({root:f.root, dir:f.dir, state:f.stato});
  assert.notEqual(f.tick().status, 0);
  const attesa = f.stato();
  assert.equal(attesa.attesa.codice, 'recovery_retry');
  attesa.attesa.scadenzaAt = new Date(Date.now()-1000).toISOString();
  writeFileSync(join(f.dir, 'turno.json'), JSON.stringify(attesa));
  f.tick();
  assert.ok(f.stato().attesa.esito);
  assert.deepEqual(mutations(f), []);
});

test('implement ritentato dopo review: registra la richiesta prima del comando e riconcilia una scrittura interrotta', {skip: SOLO_LINUX}, async t => {
  const f = specApprovatoPerIlTick(t);
  const shim = join(f.root,'mock-bin','node'), originale = readFileSync(shim,'utf8');
  writeFileSync(shim, originale.replace('\n','\nif [ "$1" = bin/ghl.mjs ] && [ "$2" = implement ]; then cp artifacts/cliente-fixture/turno.json prima-apply.json; fi\n'));
  f.tick();
  const inVolo = json(join(f.root,'prima-apply.json'));
  assert.equal(inVolo.worker.implementationRequested, true);
  assert.ok(Number.isFinite(Date.parse(inVolo.worker.implementationStartedAt)));
  assert.ok(!inVolo.fasi.apply);
  writeFileSync(join(f.root,'artifacts','audit.log'), JSON.stringify({at: new Date().toISOString(), locationId: LOCATION, event:'write_attempt'})+'\n');
  writeFileSync(join(f.dir,'turno.json'),JSON.stringify(inVolo));
  liberaLock(f.root);
  await atScheduledRetry({root:f.root,dir:f.dir,state:f.stato});
  assert.match(f.run('prepara').stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m);
  assert.equal(mutations(f).length, 1);
});

test('checkpoint storico dopo spec e scrittura auditata: il tick sceglie recovery selettiva', {skip: SOLO_LINUX}, t => {
  const f = specApprovatoPerIlTick(t);
  f.state.fasi.spec = { at: new Date().toISOString(), workflow:1 };
  f.saveState();
  writeFileSync(join(f.root, 'artifacts','audit.log'), JSON.stringify({at:new Date().toISOString(),event:'write_attempt',locationId:LOCATION})+'\n');
  assert.match(f.run('prepara','--client',SLUG).stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m);
  assert.deepEqual(mutations(f), []);
});

function nuovaPresaSuDrive(t, discoverExit = 0) {
  const f = runApertaSuDrive(t);
  const s = json(f.settingsPath);
  s.driveFolders['01-da-implementare'] = s.driveFolders['02-in-corso'];
  s.driveFolders['02-in-corso'] = [];
  s.stage = '01-da-implementare';
  s.discoverExit = discoverExit;
  writeFileSync(f.settingsPath, JSON.stringify(s));
  rmSync(f.dir, { recursive: true });
  rmSync(join(f.root, 'client-docs', SLUG), { recursive: true });
  rmSync(f.specPath);
  return f;
}

function intercettaDrive(f, istruzioni) {
  const shim = join(f.root, 'mock-bin', 'rclone');
  const originale = readFileSync(shim, 'utf8');
  writeFileSync(shim + '.orig', originale);
  writeFileSync(shim, originale.replace('#!/bin/sh', '#!/bin/sh\n' + istruzioni));
}

test('intake concorrente: un secondo turno durante il move non segnala un errore della fonte', { skip: SOLO_LINUX }, async t => {
  const { spawn } = await import('node:child_process');
  const f = nuovaPresaSuDrive(t);
  intercettaDrive(f, `if [ "$1" = move ] && [ "$GHL_CRON_OWNER" = primo ]; then
  touch "$GHL_TEST_FIXTURE/move-pendente"
  for i in $(seq 1 400); do test -e "$GHL_TEST_FIXTURE/secondo" && break; sleep 0.025; done
  test -e "$GHL_TEST_FIXTURE/secondo" || exit 62
  sh "$0.orig" "$@" || exit $?
  touch "$GHL_TEST_FIXTURE/move-fatto"; exit 0
fi
if [ "$1" = cat ] && [ "$GHL_CRON_OWNER" = secondo ]; then
  case "$2" in drive:01-da-implementare/*)
    touch "$GHL_TEST_FIXTURE/secondo"
    for i in $(seq 1 400); do test -e "$GHL_TEST_FIXTURE/move-fatto" && break; sleep 0.025; done;;
  esac
fi`);
  const primo = spawn(process.execPath, ['scripts/turno.mjs','prepara'], {
    cwd: f.root, env: { ...f.env, GHL_CRON_OWNER: 'primo', HERMES_SESSION_ID: 'primo' }, timeout: 25000,
  });
  let uno = '';
  primo.stdout.on('data', chunk => { uno += chunk; });
  const fine = new Promise(resolve => primo.once('close', resolve));
  for (let n = 0; n < 500 && !existsSync(join(f.root,'move-pendente')); n++) await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(existsSync(join(f.root, 'move-pendente')));
  const b = comeAltro(f, 'secondo', 'prepara');
  writeFileSync(join(f.root, 'secondo'), '');
  assert.equal(await fine, 0);
  assert.match(uno, /^SCRIVI_SPEC /m);
  assert.equal(b.status, 0, b.stderr);
  assert.match(b.stdout, /^SILENZIO /m);
  assert.equal(f.commands().filter(c => c.tool === 'hermes').length, 0);
});

for (const storico of [false, true]) test(`intake: un worker morto dopo il ritorno in 01 lascia il blocco riconciliabile (checkpoint storico: ${storico})`, { skip: SOLO_LINUX }, t => {
  const f = nuovaPresaSuDrive(t, 1);
  intercettaDrive(f, `if [ "$1" = move ]; then
  case "$3" in drive:01-da-implementare/*)
    sh "$0.orig" "$@" || exit $?
    kill -KILL "$PPID"; exit 0;;
  esac
fi`);
  assert.equal(f.run('prepara').signal, 'SIGKILL');
  assert.equal(f.drive()['01-da-implementare'].length, 1);
  const shim = join(f.root, 'mock-bin', 'rclone');
  writeFileSync(shim, readFileSync(shim + '.orig'));
  if (storico) {
    const file = join(f.dir, 'turno.json');
    const turno = json(file);
    delete turno.ritorno01;
    writeFileSync(file, JSON.stringify(turno));
  }
  liberaLock(f.root);
  const nuovo = comeAltro(f, 'nuovo', 'prepara');
  assert.equal(nuovo.status, 0, nuovo.stderr);
  assert.match(nuovo.stdout, /^BLOCCATO inventario$/m);
  const ck = json(join(f.dir, 'turno.json'));
  assert.equal(ck.esito.bloccato, 'inventario');
  assert.ok(ck.fasi.drive01);
  assert.doesNotMatch(json(f.settingsPath).driveFolders['01-da-implementare'][0].files['BLOCCATO.md'].text, /doppione/);
});

test('intake: un ritorno incerto si ritenta preservando il lavoro delle altre cartelle', { skip: SOLO_LINUX }, t => {
  const f = nuovaPresaSuDrive(t, 1);
  const marcatore = join(f.root, 'lettura-ritorno-indisponibile');
  intercettaDrive(f, `if [ "$1" = move ]; then
  case "$3" in drive:01-da-implementare/*) sh "$0.orig" "$@" || exit $?; touch "$GHL_TEST_FIXTURE/lettura-ritorno-indisponibile"; exit 17;; esac
fi
if test -f "$GHL_TEST_FIXTURE/lettura-ritorno-indisponibile" && [ "$1" = lsjson ]; then
  case " $* " in *" --dirs-only "*) case " $* " in *" drive:01-da-implementare/ "*) exit 17;; esac;; esac
fi`);
  assert.match(f.run('prepara').stdout, /BLOCCATO inventario/);
  const ck = () => json(join(f.dir, 'turno.json'));
  assert.ok(ck().ritorno01);
  assert.ok(!ck().fasi.drive01);
  const drive = json(f.settingsPath);
  drive.driveFolders['01-da-implementare'].push({ Name: 'Seconda cartella', ID: 'seconda',
    files: { 'NOTE.md': { id: 'nota', text: 'Senza documento operativo' } } });
  writeFileSync(f.settingsPath, JSON.stringify(drive));
  const altro = comeAltro(f, 'prossimo', 'prepara');
  assert.equal(altro.status, 0, altro.stderr + altro.stdout);
  assert.match(altro.stdout, /BLOCCATO nessun documento/);
  assert.ok(ck().ritorno01);
  rmSync(marcatore);
  assert.match(comeAltro(f, 'ripresa', 'prepara').stdout, /BLOCCATO inventario/);
  assert.ok(ck().fasi.drive01);
  assert.ok(!ck().ritorno01);
  assert.equal(ck().esito.bloccato, 'inventario');
  assert.equal(f.commands().filter(c => c.tool === 'hermes').length, 1, 'solo la cartella senza documento manda un avviso');
});

test('retry setup-only storico dopo la scrittura del tag completa la ripresa autorizzata', { skip: SOLO_LINUX }, async t => {
  const f = await failedSetupFixture(t);
  assert.equal(f.state.worker?.implementationRequested, undefined);
  writeFileSync(join(f.root, 'artifacts', 'audit.log'), JSON.stringify({
    event: 'write_attempt', at: new Date().toISOString(), client: SLUG, run: 'AI1', locationId: LOCATION,
    channel: 'pit', method: 'POST', path: `/locations/${LOCATION}/tags`,
  }) + '\n');
  const result = f.run('riprendi', '--client', SLUG, '--retry-setup-failure', '--foreground');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(mutations(f).length, 1, JSON.stringify(json(join(f.dir, 'turno.json')).esito));
  assert.equal(json(join(f.dir, 'turno.json')).fasi.apply.exit, 0);
});

test('retry setup-only conserva il checkpoint quando resta un intento workflow incerto', { skip: SOLO_LINUX }, async t => {
  const f = await failedSetupFixture(t);
  f.state.worker = { implementationRequested: true, implementationStartedAt: f.state.inizio };
  f.saveState();
  const { updateWorkflowLedger } = await import(pathToFileURL(join(f.root, 'src/run/workflow-ledger.mjs')));
  updateWorkflowLedger({ root: f.root, client: SLUG, run: 'AI1', manifestPath: join(f.dir, 'run-manifest.run-AI1.json') },
    '[AI1] Nuovo lead', row => ({ ...row, state: 'write_uncertain', id: 'workflow-fixture' }));
  const prima = readFileSync(join(f.dir, 'turno.json'), 'utf8');
  const result = f.run('riprendi', '--client', SLUG, '--retry-setup-failure', '--foreground');
  assert.equal(result.status, 2, result.stderr + result.stdout);
  assert.match(result.stdout, /^RIPRESA_RIFIUTATA /m);
  assert.equal(readFileSync(join(f.dir, 'turno.json'), 'utf8'), prima);
  assert.deepEqual(mutations(f), []);
});

for (const evidenza of ['applied', 'setup']) {
  test(`checkpoint storico con ricevuta ${evidenza} ma senza audit: nessun apply completo`, {skip: SOLO_LINUX}, t => {
    const f = specApprovatoPerIlTick(t);
    f.state.fasi.spec = { at: new Date().toISOString(), workflow: 1 };
    f.saveState();
    const dati = evidenza === 'applied' ? [{ id: 'wf-fixture', ok: true }] : { tags: [{id: 'tag-creato'}] };
    writeFileSync(join(f.dir, `${evidenza}.run-AI1.json`), JSON.stringify(dati));
    assert.match(f.run('prepara').stdout, /^RIPRENDI_CONSEGNA .*"action":"recover"/m);
    assert.deepEqual(mutations(f), []);
  });
}

test('MON-3: un guasto nella scansione di una cartella ferma solo quella cartella, la coda degli altri va avanti', { skip: SOLO_LINUX }, async t => {
  const f = await appliedFixture(t);
  f.state.esito = { pulito: false };
  f.state.worker = { status: 'completed', implementationRequested: true };
  f.state.run = '../x';
  f.saveState();
  const settings = json(join(f.root, 'settings.json')); settings.extraFolders = [{ Name: 'Other folder', ID: 'other-id' }];
  writeFileSync(join(f.root, 'settings.json'), JSON.stringify(settings));
  mkdirSync(join(f.root, 'artifacts', 'other-client'));
  writeFileSync(join(f.root, 'artifacts', 'other-client', 'turno.json'), JSON.stringify({ slug: 'other-client', owner: 'unrelated-owner', run: 'AI1', inizio: '2020-01-01T00:00:00Z',
    intake: { locationId: 'other-location-id-0000', sourceSha256: digest('document-fixture'), markdownSha256: settings.markdownSha256 }, drive: { cartella: 'Other folder', id: 'other-id', originale: 'originale.txt' }, fasi: { apply: { exit: 1 } } }));
  const prepared = f.run('prepara');
  assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
  assert.doesNotMatch(prepared.stdout, /^GUASTO/m);
  assert.match(prepared.stdout, /^RIPRENDI_CONSEGNA .*"slug":"other-client"/m);
  const rotta = json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients.find(c => c.folder === f.state.drive.cartella);
  assert.equal(rotta?.status, 'blocked', JSON.stringify(rotta));
  assert.match(rotta.reason, /^guasto nella scansione: run non valida nel checkpoint cliente-fixture/);
  assert.match(alertsOf(f), new RegExp(`Guasto nella scansione di 02-in-corso/${f.state.drive.cartella}`));
});

test('MON-3: una richiesta in 01 del cliente con la cartella rotta in 02 aspetta, la run aperta non si chiude', { skip: SOLO_LINUX }, t => {
  const nuovo = `# Cliente fixture\n\nLocation ID: ${LOCATION}\n\nConsulente strategico: Jordan Reed\n\nPipeline Acquisizione. Fase Nuovo lead. Fase Cliente.\n`;
  const f = runApertaSuDrive(t, { in01: nuovo });
  f.state.run = '../x';
  f.saveState();
  const prima = f.checkpoint(), drive = f.drive();
  const tick = f.run('prepara');
  assert.equal(tick.status, 0, tick.stdout + tick.stderr);
  assert.doesNotMatch(tick.stdout, /^(GUASTO|BLOCCATO|SCRIVI_SPEC)/m);
  assert.match(tick.stdout, /^SILENZIO nessuna cartella pronta/m);
  assert.equal(f.checkpoint(), prima, 'il checkpoint rotto resta com\'e\': nessuna chiusura');
  assert.deepEqual(f.drive(), drive, 'la richiesta resta in 01, la cartella della run resta in 02');
  assert.match(json(join(f.root, 'artifacts', 'turni', 'queue.json')).clients.find(c => c.folder === f.s.folder)?.reason ?? '', /^guasto nella scansione: run non valida/);
  assert.deepEqual(mutations(f), []);
});

test('MON-4: un consegnato in parziale non riscarica l\'originale finche\' il listing di Drive non cambia', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  const scaricaOriginale = () => {
    liberaLock(f.root);
    const prima = f.commands().length;
    const tick = f.run('prepara', '--client', SLUG);
    assert.equal(tick.status, 0, tick.stdout + tick.stderr);
    assert.doesNotMatch(tick.stdout, /^GUASTO/m);
    return f.commands().slice(prima).filter(call => call.tool === 'rclone' && call.args[0] === 'cat' && call.args.at(-1).endsWith('/originale.txt')).length;
  };
  assert.equal(scaricaOriginale(), 1, 'primo giro: legge la fonte');
  assert.equal(scaricaOriginale(), 0, 'listing invariato: nessun download');
  assert.equal(scaricaOriginale(), 0, 'ancora invariato');
  impostazioni(f, { modTimes: { 'originale.txt': '2026-11-01T10:00:00.000Z' } });
  assert.equal(scaricaOriginale(), 1, 'ModTime cambiato: un download');
  assert.equal(scaricaOriginale(), 0, 'la chiave nuova regge');
  assert.equal(json(join(f.dir, 'turno.json')).worker.status, 'delivered_partial');
  assert.equal(f.alerts(), '');
  assert.deepEqual(mutations(f), []);
});

test('MON-3: un errore di disco nella scansione non resta sulla cartella, ferma ancora il giro', { skip: SOLO_LINUX }, async t => {
  const f = await partialHandoffFixture(t);
  assert.equal(f.run('consegna-parziale', '--client', SLUG).status, 0);
  liberaLock(f.root);
  chmodSync(f.dir, 0o555);
  let tick;
  try { tick = f.run('prepara', '--client', SLUG); } finally { chmodSync(f.dir, 0o755); }
  assert.notEqual(tick.status, 0, tick.stdout);
  assert.match(tick.stdout, /^GUASTO .*EACCES/m);
  assert.equal(existsSync(join(f.root, 'artifacts', 'turni', 'queue.json')) && /guasto nella scansione/.test(readFileSync(join(f.root, 'artifacts', 'turni', 'queue.json'), 'utf8')), false);
});
