// run.mjs --apply contro un GHL finto in memoria: la riserva dei destinatari interni
// alla prima run e la pulizia di un workflow creato che poi fallisce. Il processo e' il
// vero run.mjs; finti sono solo il trasporto (src/ghl/client.mjs) e l'inventario.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { buildRecipientProposal } from '../src/proposal/proposal.mjs';
import { initializeManifest, recordPhase, writeArtifactJson } from '../src/run/manifest.mjs';
import { memoriaPrecedente } from '../src/run/rirun.mjs';

const SOLO_LINUX = process.platform !== 'linux' && 'flock(1) e /proc: il lock del turno esiste solo sulla VM';

const project = fileURLToPath(new URL('../', import.meta.url));
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');

// Il server finto tiene i workflow in fake-ghl.json. Rifiuta il salvataggio degli step
// (PUT con workflowData): ogni workflow fallisce dopo essere stato creato o riservato.
const FAKE_CLIENT = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export const ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
export const CLIENT = process.env.GHL_CLIENT;
export const ARTIFACTS = join(ROOT, 'artifacts', CLIENT);
export const SESSION_FILE = join(ROOT, '.ghl-session.json');
export const LOCATION = process.env.GHL_LOCATION_ID, COMPANY = process.env.GHL_COMPANY_ID, USER = process.env.GHL_USER_ID;
export const PIT = undefined, ACTOR_EMAIL = undefined, ACTOR_ROLE = undefined;
export const hasSession = () => true;
export const isMain = url => resolve(fileURLToPath(url)) === resolve(process.argv[1]);
const STATE = join(ROOT, 'fake-ghl.json');
export const fakeState = () => existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { seq: 0, workflows: {} };
const fail = (method, path, status, data) => { throw new Error(method + ' ' + path + ' -> ' + status + ' ' + JSON.stringify(data)); };
export async function ghl(method, path, { body, raw = false } = {}) {
  const s = fakeState(), L = LOCATION;
  appendFileSync(join(ROOT, 'fake-ghl.calls.jsonl'), JSON.stringify({ method, path, keys: body ? Object.keys(body) : [] }) + '\\n');
  const save = value => { writeFileSync(STATE, JSON.stringify(s)); return value; };
  const live = Object.values(s.workflows).filter(w => !w.deleted);
  let m;
  if (method === 'GET' && path.startsWith('/workflow/' + L + '/list?')) {
    if (existsSync(join(ROOT, 'get-failed')) && existsSync(join(ROOT, 'fail-list'))) fail(method, path, 503, { message: 'upstream connect error' });
    const q = new URLSearchParams(path.split('?')[1]), offset = Number(q.get('offset')), limit = Number(q.get('limit'));
    return { rows: live.slice(offset, offset + limit).map(w => ({ id: w.id, name: w.name, type: 'workflow', status: w.status })), total: live.length };
  }
  if (method === 'GET' && (m = path.match(/^\\/workflow\\/[^/]+\\/trigger\\?workflowId=(.+)$/))) return { ok: true, status: 200, data: { triggers: [] } };
  if (method === 'POST' && path === '/workflow/' + L) {
    const id = 'fakewf' + String(++s.seq).padStart(10, '0');
    s.workflows[id] = { id, type: 'workflow', version: 0, locationId: L, workflowData: { templates: [] } };
    return save({ id });
  }
  if ((m = path.match(/^\\/workflow\\/[^/]+\\/([A-Za-z0-9_-]+)$/))) {
    const w = s.workflows[m[1]];
    if (!w) fail(method, path, 404, { message: 'not found' });
    if (method === 'GET') {
      if (existsSync(join(ROOT, 'fail-get-' + m[1]))) { writeFileSync(join(ROOT, 'get-failed'), ''); fail(method, path, 503, { message: 'upstream connect error' }); }
      return structuredClone(w);
    }
    if (method === 'PUT') {
      if (body.workflowData) fail(method, path, 422, { message: 'fake: salvataggio step rifiutato' });
      if (body.version !== w.version) fail(method, path, 409, { message: 'stale version' });
      Object.assign(w, { name: body.name, status: body.status ?? w.status, version: w.version + 1 });
      return save({});
    }
    if (method === 'DELETE') { w.deleted = true; save(null); return { ok: true, status: 200, data: {} }; }
  }
  fail(method, path, 501, { message: 'fake GHL: richiesta non prevista' });
}
import { eseguiScrittura } from './scrittura.mjs';
export const muta = (r) => eseguiScrittura(r, { leggiIdentita: async () => {}, chiama: ghl, location: LOCATION,
  scrivi: (body) => ghl(r.metodo, r.path, { body, raw: r.raw, beforeWrite: r.beforeWrite }) });
export const pit = ghl;
`;

const FAKE_DISCOVER = `
import { appendFileSync, readFileSync } from 'node:fs';
import { fakeState } from './client.mjs';
export async function inventory() {
  appendFileSync(new URL('../../inventory.calls', import.meta.url), 'inventory\\n');
  const inv = JSON.parse(readFileSync(new URL('../../tests/fixtures/inventory.json', import.meta.url), 'utf8'));
  inv.workflowsPublic = Object.values(fakeState().workflows).filter(w => !w.deleted && w.name).map(w => ({ id: w.id, name: w.name, status: w.status }));
  return inv;
}
`;

function fixture(t, { tail = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-first-apply-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ['src', 'knowledge']) cpSync(join(project, folder), join(root, folder), { recursive: true });
  for (const folder of ['scripts', 'specs', 'client-docs/fixture', 'artifacts/fixture', 'tests/fixtures', 'clients']) mkdirSync(join(root, folder), { recursive: true });
  cpSync(join(project, 'scripts/lock.sh'), join(root, 'scripts/lock.sh'));
  cpSync(join(project, 'tests/fixtures/inventory.json'), join(root, 'tests/fixtures/inventory.json'));
  writeFileSync(join(root, 'src/ghl/client.mjs'), FAKE_CLIENT);
  writeFileSync(join(root, 'src/ghl/discover.mjs'), FAKE_DISCOVER);
  writeFileSync(join(root, 'deny-network.mjs'), "globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN'); };");
  const inv = read(join(project, 'tests/fixtures/inventory.json'));
  const source = '# Fixture\nAppuntamenti: promemoria e cancellazione con richiamata.\n';
  writeFileSync(join(root, 'client-docs/fixture/documento-operativo.md'), source);
  // Corte Alta AI1, 03/10: "Appuntamento cancellato" toglie il contatto da "Appuntamento
  // prenotato", che alla prima run non esiste. Qui il chiamante ha anche un task per il
  // ruolo admin, che due utenti hanno: e' scrivibile solo con la proposta approvata.
  const spec = { client: 'Fixture', run: 'AI1', source_doc: 'client-docs/fixture/documento-operativo.md', source_sha256: sha(source), setup: {},
    workflows: [
      { name: 'Appuntamento prenotato', trigger: { kind: 'manual' }, steps: [{ type: 'add_notes', name: 'Nota', body: 'Promemoria' }] },
      { name: 'Appuntamento cancellato', trigger: { kind: 'manual' }, steps: [
        { type: 'task', name: 'Richiama', title: 'Richiama il cliente', body: 'Appuntamento cancellato', recipient_role: 'admin' },
        { type: 'remove_from_workflow', name: 'Ferma i promemoria', workflowIds: ['Appuntamento prenotato'] }] },
      ...(tail ? [{ name: 'Promemoria', trigger: { kind: 'manual' }, steps: [{ type: 'add_notes', name: 'Nota', body: 'Ricorda' }] }] : []),
    ] };
  const specText = JSON.stringify(spec);
  writeFileSync(join(root, 'specs/fixture.run-AI1.json'), specText);
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ [inv.location.id]: { client: 'Fixture', allowWrite: true } }));
  writeFileSync(join(root, '.ghl-session.json'), '{}');
  writeFileSync(join(root, 'clients/fixture.env'), '');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_')));
  Object.assign(env, { GHL_CLIENT: 'fixture', GHL_LOCATION_ID: inv.location.id, GHL_COMPANY_ID: inv.location.companyId,
    GHL_FROM_NAME: 'Fixture', GHL_FROM_EMAIL: 'fixture@example.invalid' });
  const proposal = buildRecipientProposal({ spec, inventory: inv, client: 'fixture', run: 'AI1', specSha256: sha(specText),
    suggestions: { '/workflows/1/steps/0': { selectedUserId: 'Fk3xrwWQmHf67aYvEG3m',
      approval: { approved: true, by: 'Alex Reviewer', at: '2026-10-04T08:00:00.000Z', method: 'human' } } } });
  writeFileSync(join(root, 'artifacts/fixture/proposal.run-AI1.json'), JSON.stringify(proposal));
  const run = args => spawnSync(process.execPath, ['--import', './deny-network.mjs', 'src/run/run.mjs', '--spec', 'specs/fixture.run-AI1.json', ...args],
    { cwd: root, env, encoding: 'utf8', timeout: 60_000 });
  // Come implement --apply: il manifest nasce prima dell'identity, il piano di prova non lo crea.
  const passIdentity = () => {
    const manifestFilePath = join(root, 'artifacts/fixture/run-manifest.run-AI1.json');
    if (!existsSync(manifestFilePath)) {
      const init = initializeManifest({ root, artifactsDir: join(root, 'artifacts/fixture'), client: 'fixture', location: inv.location.id,
        run: 'AI1', specPath: join(root, 'specs/fixture.run-AI1.json'), spec, workflowNames: spec.workflows.map(w => `[AI1] ${w.name}`) });
      writeArtifactJson(manifestFilePath, { ...init.manifest, companyId: inv.location.companyId });
    }
    const m = read(manifestFilePath);
    const artifactFile = join(root, 'artifacts/fixture/identity.run-AI1.json');
    writeFileSync(artifactFile, JSON.stringify({ status: 'PASS', client: 'fixture', locationId: inv.location.id, manifestId: m.manifestId,
      companyId: inv.location.companyId, actorId: 'actor' }));
    recordPhase({ root, manifestFilePath, phase: 'identity', artifactFile, status: 'passed',
      extra: { manifestId: m.manifestId, companyId: inv.location.companyId, actorId: 'actor' } });
  };
  const state = () => existsSync(join(root, 'fake-ghl.json')) ? read(join(root, 'fake-ghl.json')) : { workflows: {} };
  const calls = () => existsSync(join(root, 'fake-ghl.calls.jsonl'))
    ? readFileSync(join(root, 'fake-ghl.calls.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { root, run, passIdentity, state, calls, artifact: name => join(root, 'artifacts/fixture', name) };
}

test('prima run --apply: il destinatario di un chiamante scrivibile solo con la proposta approvata viene riservato e il chiamante lo usa', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  const dry = f.run([]);
  assert.ok([0, 3].includes(dry.status), dry.stdout + dry.stderr);
  assert.deepEqual(f.calls().filter(call => call.method !== 'GET'), [], 'il dry-run non scrive');
  f.passIdentity();
  const applied = f.run(['--apply']);
  const output = applied.stdout + applied.stderr;
  const byName = Object.fromEntries(Object.values(f.state().workflows).map(w => [w.name, w]));
  const reserved = byName['[AI1] Appuntamento prenotato'];
  assert.ok(reserved, output);
  const plan = read(f.artifact('plan.run-AI1.json'));
  const caller = plan.plan.find(w => w.name === '[AI1] Appuntamento cancellato');
  assert.ok(caller, `il chiamante e' nel piano: ${output}`);
  assert.deepEqual(caller.steps.find(step => step.type === 'remove_from_workflow').attributes.workflow_id, [reserved.id]);
  assert.equal(read(f.artifact('run-manifest.run-AI1.json')).workflowRecovery.workflows['[AI1] Appuntamento prenotato'].id, reserved.id);
});

test('prima run --apply senza identity provata: nessuna riserva e nessuna scrittura', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  f.run([]);
  const applied = f.run(['--apply']);
  assert.equal(applied.status, 1, applied.stdout + applied.stderr);
  assert.match(applied.stderr, /manca identity preflight/);
  assert.deepEqual(f.calls().filter(call => call.method !== 'GET'), []);
});

// Corte AI1, 04/10: `--adopt --only-workflow` ha scritto e poi il riuso selettivo ha
// lanciato un'eccezione. applied.json restava vecchio e la fase apply non registrata.
// Qui il selezionato viene prima; il non selezionato ha un ricordo nostro, e il riuso si
// ferma su di lui. Un terzo workflow resta non raggiunto.
function selectiveRun(t, { beforeRun = () => {} } = {}) {
  const f = fixture(t, { tail: true });
  f.run([]);
  f.passIdentity();
  f.run(['--apply']);
  const stateFile = join(f.root, 'fake-ghl.json'), s = read(stateFile);
  const cancellato = Object.values(s.workflows).find(w => w.name === '[AI1] Appuntamento cancellato');
  delete cancellato.deleted;
  writeFileSync(stateFile, JSON.stringify(s));
  const appliedFile = f.artifact('applied.run-AI1.json'), manifestFilePath = f.artifact('run-manifest.run-AI1.json');
  const ours = (row, id) => ({ ...row, id, ok: true, nostro: true, scritto: true, impronta: '0'.repeat(32), version: 1, triggerIds: [],
    save: { autoSave: { ok: true }, commit: { ok: true }, validate: { ok: true } } });
  const memory = ours({ ...read(appliedFile).find(row => row.name === cancellato.name), version: cancellato.version }, cancellato.id);
  const tail = ours({ name: '[AI1] Promemoria', startedAt: '2026-10-04T08:06:41.000Z' }, 'fakewf0000009999');
  writeFileSync(appliedFile, JSON.stringify(read(appliedFile).map(row => row.name === memory.name ? memory : row.name === tail.name ? tail : row)));
  recordPhase({ root: f.root, manifestFilePath, phase: 'apply', artifactFile: appliedFile, status: 'partial' });
  const archiveRoot = 'artifacts/fixture/history/recovery-00000000-0000-4000-8000-000000000001';
  mkdirSync(join(f.root, archiveRoot, 'artifacts/fixture'), { recursive: true });
  cpSync(f.artifact('plan.run-AI1.json'), join(f.root, archiveRoot, 'artifacts/fixture/plan.run-AI1.json'));
  const m = read(manifestFilePath);
  m.specRevision = { archiveRoot, kind: 'policy_recovery', policyVersion: 'workflow-recovery-v1' };
  writeFileSync(manifestFilePath, JSON.stringify(m));
  beforeRun({ f, cancellato });
  const startedAt = new Date().toISOString();
  const out = f.run(['--apply', '--only-workflow', '[AI1] Appuntamento prenotato']);
  const rows = Object.fromEntries(read(appliedFile).map(row => [row.name, row]));
  return { f, out, rows, memory, tail, startedAt, appliedFile, apply: read(manifestFilePath).phases.apply,
    remembered: () => [...memoriaPrecedente(join(f.root, 'artifacts/fixture'), 'AI1').keys()] };
}

test('una run selettiva che si ferma a meta\' apply salva le righe completate, registra apply come failed e poi rilancia', { skip: SOLO_LINUX }, t => {
  const r = selectiveRun(t);
  assert.notEqual(r.out.status, 0, r.out.stdout + r.out.stderr);
  assert.match(r.out.stderr, /selective reuse drift/);
  assert.ok(r.rows['[AI1] Appuntamento prenotato'].startedAt > r.startedAt, 'la riga completata prima dell\'eccezione e\' salvata');
  assert.equal(r.rows[r.memory.name].ok, false, 'un drift vero resta una riga fallita');
  assert.match(r.rows[r.memory.name].saltatoPerche, /selective reuse drift/);
  assert.deepEqual(r.rows[r.tail.name], r.tail, 'cio\' che la run interrotta non ha raggiunto resta il ricordo di prima');
  assert.equal(r.apply.status, 'failed');
  assert.equal(r.apply.evidence.sha256, sha(readFileSync(r.appliedFile)));
  assert.match(r.apply.interrotta, /selective reuse drift/);
});

// Revisione fixD: un 503 sul riuso selettivo non dice niente del workflow. Il ricordo di un
// workflow nostro resta tale; la fase apply resta failed.
test('un errore transitorio sul riuso selettivo lascia intatto il ricordo del workflow nostro', { skip: SOLO_LINUX }, t => {
  const r = selectiveRun(t, { beforeRun: ({ f, cancellato }) => writeFileSync(join(f.root, 'fail-get-' + cancellato.id), '') });
  assert.notEqual(r.out.status, 0, r.out.stdout + r.out.stderr);
  assert.match(r.out.stderr, /upstream connect error/);
  assert.deepEqual(r.rows[r.memory.name], r.memory);
  assert.equal(r.apply.status, 'failed');
  assert.ok(r.remembered().includes(r.memory.name), 'la ri-run lo riconosce ancora come nostro');
});

// Revisione fixD: se anche la lista finale cade dopo l'interruzione, la ricevuta si scrive
// lo stesso, lo stato di pubblicazione resta non verificato e si rilancia l'errore originale.
test('una lista finale che cade dopo l\'interruzione non impedisce la ricevuta e non nasconde l\'errore originale', { skip: SOLO_LINUX }, t => {
  const r = selectiveRun(t, { beforeRun: ({ f, cancellato }) => {
    writeFileSync(join(f.root, 'fail-get-' + cancellato.id), '');
    writeFileSync(join(f.root, 'fail-list'), '');
  } });
  assert.notEqual(r.out.status, 0, r.out.stdout + r.out.stderr);
  assert.match(r.out.stderr, new RegExp(`Error: GET /workflow/[^/]+/${r.memory.id} -> 503`), 'si rilancia l\'errore che ha interrotto la run, non quello della lista');
  const selected = r.rows['[AI1] Appuntamento prenotato'];
  assert.ok(selected.startedAt > r.startedAt, 'la ricevuta e\' stata scritta');
  assert.equal(selected.statusOk, null);
  assert.equal(r.apply.status, 'failed');
  assert.equal(r.apply.evidence.sha256, sha(readFileSync(r.appliedFile)));
});

test('una riga fallita di applied.json non dichiara il payload del piano', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  f.run([]);
  f.passIdentity();
  f.run(['--apply']);
  const rows = read(f.artifact('applied.run-AI1.json'));
  assert.ok(rows.length > 0 && rows.every(row => row.ok === false));
  for (const row of rows) assert.equal('desiredHash' in row, false, row.name);
});

test('un workflow creato dalla run che poi fallisce viene cancellato con verifica, la riserva del ledger resta, e le righe fallite hanno l\'id', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  f.run([]);
  f.passIdentity();
  f.run(['--apply']);
  const workflows = Object.values(f.state().workflows);
  const reserved = workflows.find(w => w.name === '[AI1] Appuntamento prenotato');
  const created = workflows.find(w => w.name === '[AI1] Appuntamento cancellato');
  assert.equal(reserved.deleted, undefined, 'la riserva del ledger non si cancella');
  assert.equal(created.deleted, true, 'il workflow creato e fallito non resta orfano');
  assert.ok(f.calls().some(call => call.method === 'DELETE' && call.path.endsWith('/' + created.id)));
  const rows = Object.fromEntries(read(f.artifact('applied.run-AI1.json')).map(row => [row.name, row]));
  assert.equal(rows['[AI1] Appuntamento cancellato'].ok, false);
  assert.equal(rows['[AI1] Appuntamento cancellato'].id, created.id);
  assert.equal(rows['[AI1] Appuntamento prenotato'].id, reserved.id);
});

const improntaFile = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

test('--inventario-letto: il piano usa l inventario della discovery e non lo rilegge', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  mkdirSync(f.artifact('discovery'), { recursive: true });
  writeFileSync(f.artifact('discovery/inventory.json'), JSON.stringify({ ...read(join(project, 'tests/fixtures/inventory.json')), workflowsPublic: [] }));
  const dry = f.run(['--inventario-letto', improntaFile(f.artifact('discovery/inventory.json'))]);
  assert.ok([0, 3].includes(dry.status), dry.stdout + dry.stderr);
  assert.match(dry.stdout, /PIANO[\s\S]*Appuntamento cancellato/);
  assert.equal(existsSync(join(f.root, 'inventory.calls')), false, 'inventory() non richiamato');
  f.run([]);
  assert.equal(existsSync(join(f.root, 'inventory.calls')), true, 'senza il flag il piano rilegge');
});

test('--inventario-letto: un inventario che non e quello letto da implement si rifiuta', { skip: SOLO_LINUX }, t => {
  const f = fixture(t);
  mkdirSync(f.artifact('discovery'), { recursive: true });
  writeFileSync(f.artifact('discovery/inventory.json'), JSON.stringify({ ...read(join(project, 'tests/fixtures/inventory.json')), workflowsPublic: [] }));
  const letto = improntaFile(f.artifact('discovery/inventory.json'));
  writeFileSync(f.artifact('discovery/inventory.json'), JSON.stringify({ ...read(join(project, 'tests/fixtures/inventory.json')), workflowsPublic: [{ id: 'altra-run', name: 'Altro', status: 'draft' }] }));
  const r = f.run(['--inventario-letto', letto]);
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr + r.stdout, /inventario/);
  assert.equal(existsSync(f.artifact('plan.run-AI1.json')), false, 'nessun piano da un inventario di un altra run');
  const senza = f.run(['--inventario-letto']);
  assert.notEqual(senza.status, 0, 'senza impronta il flag non vale');
});
