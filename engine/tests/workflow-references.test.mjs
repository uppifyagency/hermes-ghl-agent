// Riferimenti fra workflow dello stesso spec: remove_from_workflow risolto all'id,
// destinatari interni riservati prima della prima scrittura, ripresa selettiva che non
// si ferma su un workflow non selezionato e non nostro, trigger incerto riletto per
// tipo. Casi reali: highcourt-events, cedar-tech e maple-academy (AI1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inv = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inv.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));
const { planWorkflowDependencies, workflowExecutionCycleErrors, siblingReservationTargets } = await import(join(ROOT, 'src/compile/workflow-dependencies.mjs'));
const { previewSetupInventory } = await import(join(ROOT, 'src/run/setup-preview.mjs'));
const { sameCompiledWorkflow } = await import(join(ROOT, 'src/run/spec-revision.mjs'));
const { selectiveReuseOwnership } = await import(join(ROOT, 'src/run/rirun.mjs'));
const { resolveUncertainTriggers, workflowWriteReceipt, ensureWorkflowIdentities } = await import(join(ROOT, 'src/run/workflow-ledger.mjs'));
const { writeArtifactJson } = await import(join(ROOT, 'src/run/manifest.mjs'));

const opts = { fromName: 'F', fromEmail: 'f@example.invalid' };
const sms = (body) => ({ type: 'sms', name: body, body });
const corte = {
  client: 'fixture',
  run: 'AI1',
  workflows: [
    { name: 'Appuntamento prenotato', trigger: { kind: 'contact_created' }, steps: [sms('promemoria')] },
    { name: 'Appuntamento cancellato', trigger: { kind: 'contact_created' },
      steps: [{ type: 'remove_from_workflow', name: 'Ferma i reminder', workflowIds: ['Appuntamento prenotato'] }] },
  ],
};
const removeIds = (c) => c.plan.find((w) => w.name === 'Appuntamento cancellato')?.steps[0].attributes.workflow_id;

test('remove_from_workflow: il fratello si risolve all\'id di "[RUN] Nome", non al nome nudo ne\' all\'omonimo', () => {
  const c = compile(corte, { ...inv, workflowsPublic: [
    { id: 'id-prenotato', name: '[AI1] Appuntamento prenotato', status: 'draft' },
    { id: 'id-omonimo', name: 'Appuntamento prenotato', status: 'draft' },
  ] }, opts);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(removeIds(c), ['id-prenotato']);
});

test('remove_from_workflow: id gia\' letto passa, nome inesistente e fratello non ancora creato sono errori', () => {
  const byId = compile({ ...corte, workflows: [corte.workflows[0], { ...corte.workflows[1],
    steps: [{ type: 'remove_from_workflow', workflowIds: ['id-esterno'] }] }] },
  { ...inv, workflowsPublic: [{ id: 'id-esterno', name: 'Lavoro del cliente', status: 'draft' }] }, opts);
  assert.deepEqual(removeIds(byId), ['id-esterno']);

  const unknown = compile({ ...corte, workflows: [corte.workflows[0], { ...corte.workflows[1],
    steps: [{ type: 'remove_from_workflow', workflowIds: ['Non esiste'] }] }] }, { ...inv, workflowsPublic: [] }, opts);
  assert.equal(removeIds(unknown), undefined);
  assert.ok(unknown.errors.some((e) => e.includes('workflow "Non esiste" non esiste')), unknown.errors.join('\n'));

  const first = compile(corte, { ...inv, workflowsPublic: [] }, opts);
  assert.ok(first.errors.some((e) => e.includes('remove_from_workflow verso "Appuntamento prenotato"') && e.includes('non esiste ancora')),
    first.errors.join('\n'));
});

test('remove_from_workflow verso un workflow pubblicato: fermo senza allowPublished, con allowPublished scrive e lascia la riga manuale', () => {
  const spec = (step) => ({ ...corte, workflows: [corte.workflows[0], { ...corte.workflows[1], steps: [{ type: 'remove_from_workflow', workflowIds: ['Attivo'], ...step }] }] });
  const live = { ...inv, workflowsPublic: [{ id: 'id-attivo', name: 'Attivo', status: 'published' }] };
  const blocked = compile(spec({}), live, opts);
  assert.equal(removeIds(blocked), undefined);
  assert.ok(blocked.errors.some((e) => e.includes('remove_from_workflow verso "Attivo"') && e.includes('PUBBLICATO')), blocked.errors.join('\n'));

  const allowed = compile(spec({ allowPublished: true }), live, opts);
  assert.deepEqual(removeIds(allowed), ['id-attivo']);
  assert.ok(allowed.manual.some((m) => m.includes('remove_from_workflow verso "Attivo"') && m.includes('PUBBLICATO')), allowed.manual.join('\n'));
});

test('dipendenze: remove_from_workflow e\' un arco da riservare ma non un ciclo di esecuzione', () => {
  const spec = { run: 'A', workflows: [
    { name: 'A', steps: [{ type: 'add_to_workflow', workflow: 'B' }] },
    { name: 'B', steps: [{ type: 'remove_from_workflow', workflowIds: ['A', 'esterno'] }] },
  ] };
  const plan = planWorkflowDependencies(spec);
  const b = plan.nodes.find((node) => node.name === '[A] B');
  assert.deepEqual(b.dependencies.map((ref) => [ref.kind, ref.target]), [['remove', '[A] A']]);
  assert.deepEqual(b.externalReferences.map((ref) => ref.target), ['esterno']);
  assert.deepEqual(plan.cycles, []);
  assert.deepEqual(workflowExecutionCycleErrors(spec, plan), []);
});

test('riserva: solo destinatari interni assenti, e solo se destinatario e chiamante si compilano', () => {
  const spec = { run: 'AI1', workflows: [
    { name: 'Saldo Pagato', steps: [{ type: 'add_to_workflow', workflow: 'Recensione' }, { type: 'add_to_workflow', workflow: 'Referral' }] },
    { name: 'Recensione', steps: [] },
    { name: 'Referral', steps: [] },
    { name: 'Bloccato', steps: [{ type: 'add_to_workflow', workflow: 'Altro' }] },
    { name: 'Altro', steps: [] },
  ] };
  const targets = siblingReservationTargets(spec, {
    applicable: ['[AI1] Saldo Pagato', '[AI1] Recensione', '[AI1] Referral', '[AI1] Altro'],
    liveNames: ['[AI1] Referral'],
  });
  assert.deepEqual(targets, ['[AI1] Recensione']);
});

test('dry-run della prima run: i fratelli hanno un id planned e il chiamante non resta fuori', () => {
  const { inventory, plannedResources } = previewSetupInventory(corte, { ...inv, workflowsPublic: [] });
  const c = compile(corte, inventory, opts);
  assert.deepEqual(c.errors, []);
  assert.equal(c.plan.length, 2);
  const planned = inventory.workflowsPublic.find((row) => row.name === '[AI1] Appuntamento prenotato');
  assert.deepEqual(removeIds(c), [planned.id]);
  assert.match(planned.id, /^planned:workflow:/);
  assert.equal(plannedResources.some((row) => row.kind === 'workflow'), false, 'i workflow non sono asset di setup');
});

test('piano archiviato e piano nuovo dello stesso spec coincidono anche con gli __id degli operatori', () => {
  const step = (uuid) => ({ id: '11111111-1111-4111-8111-111111111111', type: 'update_custom_value',
    attributes: { operators: [{ __id: uuid, operator: 'add', value: 1 }] } });
  const left = { name: '[AI1] Revisione Conforme', steps: [step('97a614d9-1b6d-4a01-8dd3-e2ccb5a0bc46')] };
  const right = { name: '[AI1] Revisione Conforme', steps: [step('024d6a8e-806d-4b49-b579-4c1695f47697')] };
  assert.equal(sameCompiledWorkflow(left, right), true);
  const different = structuredClone(right);
  different.steps[0].attributes.operators[0].value = 2;
  assert.equal(sameCompiledWorkflow(left, different), false);
});

test('ripresa selettiva: non selezionato senza ricordo resta intatto, un ricordo che non torna ferma', () => {
  assert.equal(selectiveReuseOwnership('[AI1] Appuntamento cancellato', undefined, { id: '0972c517' }).via, 'lascia');
  assert.equal(selectiveReuseOwnership('[AI1] X', { id: 'a' }, { id: 'a' }).via, 'riusa');
  assert.throws(() => selectiveReuseOwnership('[AI1] X', { id: 'a' }, { id: 'b' }), /selective reuse lacks ownership/);
  assert.throws(() => selectiveReuseOwnership('[AI1] X', { id: 'a' }, null), /selective reuse lacks ownership/);
});

const fingerprint = ({ templates, triggers, workflowId }) => createHash('md5')
  .update(JSON.stringify({ workflowId, templates, triggers: triggers.map((t) => t.type) })).digest('hex');
const lumenRow = (observed) => ({
  id: 'wf-lumen', state: 'write_uncertain', triggerIds: [],
  desired: { name: '[AI1] In trattativa', triggers: [{ type: 'pipeline_stage_updated' }], steps: [] },
  observedFingerprint: observed, observedVersion: 2,
  operations: [{ kind: 'create', state: 'response', id: 'wf-lumen' }, { kind: 'apply', state: 'intent', id: 'wf-lumen' },
    { opId: 'o1', stage: 'trigger_create', state: 'intent' }],
});
const templates = [{ id: 't1', type: 'sms' }];
const observed = fingerprint({ templates, triggers: [], workflowId: 'wf-lumen' });

// Lumen AI1, 02/10: il POST del trigger risponde 503 e il trigger non nasce. La rilettura
// e' identica all'osservazione registrata prima del POST, alla stessa version.
test('trigger incerto (503), caso Lumen: trigger mai nato, rilettura uguale all\'osservazione, si riprende', () => {
  assert.deepEqual(resolveUncertainTriggers({ row: lumenRow(observed), live: { templates, version: 2, triggers: [] }, fingerprint }),
    { adopted: [] });
});

test('trigger incerto: un trigger che potrebbe essere nato, piu\' intenti, step o version cambiati, nessuna rilettura restano bloccati', () => {
  const row = lumenRow(observed);
  const live = (patch) => ({ templates, version: 2, triggers: [], ...patch });
  assert.equal(resolveUncertainTriggers({ row, live: live({ triggers: [{ id: 'tr-1', type: 'pipeline_stage_updated', active: false }] }), fingerprint }), null);
  assert.equal(resolveUncertainTriggers({ row, live: live({ templates: [{ id: 't1', type: 'email' }] }), fingerprint }), null);
  assert.equal(resolveUncertainTriggers({ row, live: live({ version: 3 }), fingerprint }), null);
  const twoIntents = { ...row, operations: [...row.operations, { opId: 'o2', stage: 'trigger_create', state: 'intent' }] };
  assert.equal(resolveUncertainTriggers({ row: twoIntents, live: live(), fingerprint }), null);
  assert.equal(resolveUncertainTriggers({ row, live: null, fingerprint }), null);
  assert.equal(resolveUncertainTriggers({ row, live: live() }), null);
});

function ledgerFixture(t, workflows, rows = {}) {
  const root = mkdtempSync(resolve(ROOT, '.workflow-references-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const manifestPath = 'artifacts/client/run-manifest.run-AI1.json';
  mkdirSync(resolve(root, 'artifacts/client'), { recursive: true });
  const binding = { client: 'client', run: 'AI1', locationId: 'loc', sourceSha256: 'source', specSha256: 's' };
  writeArtifactJson(resolve(root, manifestPath), { schemaVersion: 2, manifestId: 'm', client: 'client', run: 'AI1',
    locationId: 'loc', specSha256: 's', sourceSha256: 'source', phases: { identity: { status: 'passed' } },
    expectedWorkflowNames: workflows.map((w) => '[AI1] ' + w.name),
    workflowRecovery: { schemaVersion: 1, binding, workflows: rows } });
  return { root, manifestPath };
}

test('workflowWriteReceipt: Lumen, ownership dal ledger e trigger mai nato riletto, senza --adopt', (t) => {
  const row = { name: '[AI1] In trattativa', ...lumenRow(observed) };
  const f = ledgerFixture(t, [{ name: 'In trattativa' }], { '[AI1] In trattativa': row });
  const snapshot = { id: 'wf-lumen', status: 'draft', version: 2, impronta: observed, triggerIds: [], steps: 1 };
  const base = { root: f.root, manifestPath: f.manifestPath, client: 'client', run: 'AI1', name: '[AI1] In trattativa',
    desired: row.desired, snapshot, allowUnobservedCompletion: true };
  assert.equal(workflowWriteReceipt(base), null, 'senza rilettura il trigger incerto resta bloccato');
  const receipt = workflowWriteReceipt({ ...base, live: { templates, triggers: [] }, fingerprint });
  assert.equal(receipt.nostro, true);
  assert.equal(receipt.completionOnly, false);
  assert.deepEqual(receipt.triggerIds, []);
  const born = [{ id: 'tr-1', type: 'pipeline_stage_updated', active: false }];
  assert.equal(workflowWriteReceipt({ ...base, snapshot: { ...snapshot, impronta: fingerprint({ templates, triggers: born, workflowId: 'wf-lumen' }) },
    live: { templates, triggers: born }, fingerprint }), null, 'un trigger comparso non si prende in carico');
});

function fakeWorkflowApi() {
  const store = new Map();
  const api = {
    list: async () => [...store.values()].map((w) => ({ id: w.id, name: w.name, status: w.status })),
    get: async (id) => structuredClone(store.get(id)),
    triggers: async () => [],
    name: async (id, name) => store.set(id, { ...store.get(id), name, status: 'draft', version: store.get(id).version + 1 }),
    create: async (name, options) => {
      const id = 'id-' + (store.size + 1);
      store.set(id, { id, type: 'workflow', locationId: 'loc', version: 0, workflowData: { templates: [] } });
      const shell = await options.onCreated(id);
      await api.name(id, name, shell);
      return id;
    },
  };
  return api;
}

test('riserva al primo giro: includeDependencies false crea solo i destinatari nominati', async (t) => {
  const workflows = [{ name: 'Chiamante', steps: [{ type: 'add_to_workflow', workflow: 'Destinatario' }] },
    { name: 'Destinatario', steps: [{ type: 'add_to_workflow', workflow: 'Terzo' }] }, { name: 'Terzo', steps: [] }];
  const f = ledgerFixture(t, workflows);
  const api = fakeWorkflowApi();
  const result = await ensureWorkflowIdentities({ root: f.root, client: 'client', run: 'AI1', manifestPath: f.manifestPath,
    spec: { run: 'AI1', workflows }, inventory: { workflowsPublic: [] }, onlyNames: ['[AI1] Destinatario'],
    includeDependencies: false, api });
  assert.deepEqual(result.blocked, []);
  assert.deepEqual(Object.keys(result.identities), ['[AI1] Destinatario']);
  assert.deepEqual(result.inventory.workflowsPublic.map((row) => row.name), ['[AI1] Destinatario']);
});

test('riserva: chi toglie contatti da un ciclo non sicuro non e\' nel ciclo e si riserva', async (t) => {
  const workflows = [{ name: 'A', steps: [{ type: 'add_to_workflow', workflow: 'B' }] },
    { name: 'B', steps: [{ type: 'add_to_workflow', workflow: 'A' }] },
    { name: 'C', steps: [{ type: 'remove_from_workflow', workflowIds: ['A'] }] },
    { name: 'D', steps: [{ type: 'add_to_workflow', workflow: 'A' }] }];
  const f = ledgerFixture(t, workflows);
  const result = await ensureWorkflowIdentities({ root: f.root, client: 'client', run: 'AI1', manifestPath: f.manifestPath,
    spec: { run: 'AI1', workflows }, inventory: { workflowsPublic: [] }, onlyNames: ['[AI1] C', '[AI1] D'],
    includeDependencies: false, api: fakeWorkflowApi() });
  assert.deepEqual(Object.keys(result.identities), ['[AI1] C']);
  assert.deepEqual(result.blocked.map((row) => [row.name, row.code]), [['[AI1] D', 'execution_cycle_unsafe']]);
});
