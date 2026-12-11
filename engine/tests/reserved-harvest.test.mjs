import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { initializeManifest, loadManifest, sha256File, writeArtifactJson } from '../src/run/manifest.mjs';
import { ensureWorkflowIdentities } from '../src/run/workflow-ledger.mjs';

process.env.GHL_LOCATION_ID ||= 'loc';
process.env.GHL_COMPANY_ID ||= 'company';
const { harvestShapes, inventory } = await import('../src/ghl/discover.mjs');

async function fixture({ interruptName = null } = {}) {
  const root = mkdtempSync(resolve('.reserved-harvest-test-'));
  const client = 'client', run = 'A', location = 'loc', companyId = 'company';
  writeFileSync(resolve(root, 'source.md'), 'Current client source document');
  const spec = { run, source_doc: 'source.md', source_sha256: sha256File(resolve(root, 'source.md')),
    workflows: [{ name: 'Reserved', steps: [] }] };
  mkdirSync(resolve(root, 'specs'), { recursive: true });
  writeFileSync(resolve(root, 'specs/spec.json'), JSON.stringify(spec));
  const previousCompany = process.env.GHL_COMPANY_ID;
  process.env.GHL_COMPANY_ID = companyId;
  const initialized = initializeManifest({ root, artifactsDir: resolve(root, 'artifacts/client'), client,
    location, run, specPath: 'specs/spec.json', spec, workflowNames: ['[A] Reserved'] });
  if (previousCompany === undefined) delete process.env.GHL_COMPANY_ID;
  else process.env.GHL_COMPANY_ID = previousCompany;
  const store = new Map(), triggerStore = new Map(), saved = {};
  let creates = 0;
  const api = {
    list: async () => [...store.values()].map(w => ({ id: w.id, name: w.name, status: w.status })),
    get: async id => structuredClone(store.get(id)),
    triggers: async id => structuredClone(triggerStore.get(id) || []),
    name: async (id, name) => store.set(id, { ...store.get(id), name, status: 'draft', version: store.get(id).version + 1 }),
    create: async (name, options) => {
      creates++;
      const id = 'reserved-id';
      store.set(id, { id, type: 'workflow', locationId: location, version: 0 });
      await options.onCreated(id);
      if (interruptName === 'before') throw new Error('interrupted before naming');
      await api.name(id, name);
      if (interruptName === 'after') throw new Error('interrupted after naming before journal receipt');
      return id;
    },
  };
  const ledger = { root, client, run, spec, manifestPath: initialized.file, inventory: { workflowsPublic: [] }, api };
  const first = await ensureWorkflowIdentities(ledger);
  assert.equal(first.blocked.length, interruptName ? 1 : 0);
  interruptName = null;
  const reservationContext = { root, client, run, location, companyId,
    specSha256: initialized.manifest.specSha256, manifestId: initialized.manifest.manifestId };
  const discoverInventory = () => inventory({
    read: async (_method, path) => ({ ok: true, data: path === '/locations/loc'
      ? { id: location, companyId, name: 'Client' }
      : { pipelines: [], tags: [], customFields: [], customValues: [], lostReasons: [], users: [],
        calendars: [], forms: [], workflows: await api.list() } }),
    saveInventory: inv => { saved['inventory.json'] = inv; }, reservationContext,
    getReservedWorkflow: api.get, readReservedTriggers: api.triggers,
  });
  const harvest = () => harvestShapes({ list: api.list, get: api.get, readTriggers: api.triggers,
    save: (name, data) => { saved[name] = data; }, reservationContext });
  return { root, store, triggerStore, saved, api, ledger, initialized, reservationContext, harvest, discoverInventory, creates: () => creates,
    close: () => rmSync(root, { recursive: true, force: true }) };
}

test('real harvest excludes only a journal-proven empty reservation and records incomplete evidence', async () => {
  const f = await fixture();
  try {
    f.store.set('completed-id', { id: 'completed-id', name: 'Existing', type: 'workflow', version: 3,
      status: 'draft', workflowData: { templates: [{ type: 'sms', attributes: { body: 'Hello' } }] } });
    f.triggerStore.set('completed-id', [{ type: 'contact_created', active: false }]);
    const result = await f.harvest();
    assert.deepEqual(result.shapes.map(row => row.id), ['completed-id']);
    assert.equal(result.shapes[0].status, 'draft');
    assert.deepEqual(Object.keys(result.triggerSamples), ['contact_created']);
    assert.deepEqual(result.skippedReservations, [{ id: 'reserved-id', name: '[A] Reserved', status: 'draft',
      listStatus: 'draft', draftVerified: true, version: 1, state: 'reserved', observedName: '[A] Reserved',
      listName: '[A] Reserved', reason: 'journal-proven empty reservation', completed: false,
      manifestId: f.initialized.manifest.manifestId,
      shellHash: loadManifest(f.initialized.file).workflowRecovery.workflows['[A] Reserved'].shellHash }]);
    assert.deepEqual(f.saved['skipped-reservations.json'], result.skippedReservations);
    assert.deepEqual(f.saved['workflow-shapes.json'], result.shapes);
  } finally { f.close(); }
});

test('foreign malformed workflow still fails harvest without writing discovery evidence', async () => {
  const f = await fixture();
  try {
    f.store.set('foreign-id', { id: 'foreign-id', name: 'Foreign', status: 'draft', type: 'workflow', version: 0 });
    await assert.rejects(f.harvest(), /foreign-id senza workflowData.templates/);
    assert.deepEqual(f.saved, {});
  } finally { f.close(); }
});

for (const listState of ['draft', 'unknown']) for (const change of ['version', 'id', 'name', 'location', 'content', 'malformed', 'active-trigger', 'published', 'deleted']) {
  test(`reservation ${change} drift with ${listState} list state fails harvest`, async () => {
    const f = await fixture();
    try {
      const row = f.store.get('reserved-id');
      if (listState === 'unknown') delete row.status;
      if (change === 'version') row.version++;
      if (change === 'id') row.id = 'changed-id';
      if (change === 'name') row.name = 'Changed';
      if (change === 'location') row.locationId = 'foreign';
      if (change === 'content') row.workflowData = { templates: [{ type: 'sms' }] };
      if (change === 'malformed') row.workflowData = { templates: {} };
      if (change === 'active-trigger') f.triggerStore.set('reserved-id', [{ type: 'contact_created', active: true }]);
      if (change === 'published') row.status = 'published';
      if (change === 'deleted') row.deleted = true;
      await assert.rejects(f.harvest(), /riserva corrente modificata|harvest incompleto/);
      assert.deepEqual(f.saved, {});
    } finally { f.close(); }
  });
}

for (const change of ['client', 'locationId', 'companyId', 'run', 'manifestId', 'specSha256', 'sourceSha256', 'ledger-binding', 'receipt', 'state', 'spec-file', 'source-file']) {
  test(`untrusted reservation ${change} cannot excuse missing templates`, async () => {
    const f = await fixture();
    try {
      const manifest = loadManifest(f.initialized.file);
      if (change === 'ledger-binding') manifest.workflowRecovery.binding.sourceSha256 = 'b'.repeat(64);
      else if (change === 'receipt') manifest.workflowRecovery.workflows['[A] Reserved'].operations = [];
      else if (change === 'state') manifest.workflowRecovery.workflows['[A] Reserved'].state = 'applied';
      else if (change === 'spec-file') writeFileSync(resolve(f.root, 'specs/spec.json'), '{}');
      else if (change === 'source-file') writeFileSync(resolve(f.root, 'source.md'), 'Altered source document');
      else manifest[change] = 'changed';
      writeArtifactJson(f.initialized.file, manifest);
      await assert.rejects(f.harvest(), /binding|source\/spec|source bytes|senza workflowData.templates|riserva corrente modificata/);
      assert.deepEqual(f.saved, {});
    } finally { f.close(); }
  });
}

test('standalone harvest without a current manifest does not infer reservation ownership', async () => {
  const f = await fixture();
  try {
    await assert.rejects(harvestShapes({ list: f.api.list, get: f.api.get, readTriggers: f.api.triggers,
      save: () => {}, reservationContext: null }), /senza workflowData.templates/);
  } finally { f.close(); }
});


test('implement restart harvests an exact unknown-status reservation before canonical draft identity repair', async () => {
  const f = await fixture();
  try {
    delete f.store.get('reserved-id').status;
    let names = 0;
    const name = f.api.name;
    f.api.name = async (...args) => { names++; return name(...args); };
    const before = structuredClone(f.store.get('reserved-id'));
    const discovery = await f.harvest();
    assert.deepEqual(discovery.shapes, []);
    assert.deepEqual(discovery.triggerSamples, {});
    assert.equal(discovery.skippedReservations[0].draftVerified, false);
    assert.equal(discovery.skippedReservations[0].listStatus, null);
    assert.equal(discovery.skippedReservations[0].status, null);
    assert.equal(discovery.skippedReservations[0].completed, false);
    assert.equal(names, 0);
    assert.deepEqual(f.store.get('reserved-id'), before);
    const identity = await ensureWorkflowIdentities(f.ledger);
    assert.deepEqual(identity.blocked, []);
    assert.equal(identity.identities['[A] Reserved'].id, 'reserved-id');
    assert.equal(identity.identities['[A] Reserved'].status, 'draft');
    assert.equal(names, 1);
    assert.equal(f.store.size, 1);
    const repaired = await f.harvest();
    assert.equal(repaired.skippedReservations[0].draftVerified, true);
    assert.equal(repaired.skippedReservations[0].listStatus, 'draft');
    assert.equal(repaired.skippedReservations[0].completed, false);
  } finally { f.close(); }
});

// maple-academy AI1, 04/10: the POST trigger of a1b389c5 got a 503, so its steps were
// never saved. GHL answered GET with workflowData {} on a draft, and the stored file was {}.
test('a draft whose saved workflowData is empty is harvested with no steps', async () => {
  const f = await fixture();
  try {
    f.store.set('shell-id', { id: 'shell-id', name: '[A] Shell', status: 'draft', type: 'workflow', version: 2, workflowData: {} });
    const result = await f.harvest();
    assert.deepEqual(result.shapes, [{ id: 'shell-id', name: '[A] Shell', status: 'draft', triggers: [], steps: [] }]);
    assert.deepEqual(f.saved['workflow-shapes.json'], result.shapes);
  } finally { f.close(); }
});

for (const [name, change] of [
  ['the workflow is published', row => { row.status = 'published'; }],
  ['the list gives no status', row => { delete row.status; }],
  ['workflowData carries other keys', row => { row.workflowData = { meta: {} }; }],
  ['workflowData is not an object', row => { row.workflowData = []; }],
  ['workflowData is null', row => { row.workflowData = null; }],
]) test(`an empty workflowData is still an incomplete harvest when ${name}`, async () => {
  const f = await fixture();
  try {
    const row = { id: 'shell-id', name: '[A] Shell', status: 'draft', type: 'workflow', version: 2, workflowData: {} };
    change(row);
    f.store.set('shell-id', row);
    await assert.rejects(f.harvest(), /shell-id senza workflowData.templates/);
    assert.deepEqual(f.saved, {});
  } finally { f.close(); }
});

test('missing status alone cannot exempt an unjournaled empty workflow', async () => {
  const f = await fixture();
  try {
    f.store.set('foreign-id', { id: 'foreign-id', name: 'Foreign', type: 'workflow', version: 0 });
    await assert.rejects(f.harvest(), /foreign-id senza workflowData.templates/);
    assert.deepEqual(f.saved, {});
  } finally { f.close(); }
});


for (const phase of ['before', 'before-draft', 'after']) {
  test(`name intent interrupted ${phase} naming harvests before repair without recreating the owned ID`, async () => {
    const f = await fixture({ interruptName: phase === 'before-draft' ? 'before' : phase });
    try {
      if (phase === 'before-draft') f.store.get('reserved-id').status = 'draft';
      const before = structuredClone(f.store.get('reserved-id'));
      const journal = loadManifest(f.initialized.file).workflowRecovery.workflows['[A] Reserved'];
      assert.equal(journal.state, 'name_intent');
      assert.equal(journal.observedName, null);
      assert.equal(journal.observedVersion, 0);
      const inv = await f.discoverInventory();
      assert.equal(inv.workflowsPublic.length, 1);
      assert.equal(inv.workflowsPublic[0].id, 'reserved-id');
      assert.equal(inv.workflowsPublic[0].name, '[A] Reserved');
      assert.equal(inv.workflowsPublic[0].status, phase === 'before' ? undefined : 'draft');
      const harvest = await f.harvest();
      assert.deepEqual(harvest.shapes, []);
      assert.deepEqual(harvest.triggerSamples, {});
      const omitted = harvest.skippedReservations[0];
      assert.equal(omitted.id, 'reserved-id');
      assert.equal(omitted.name, '[A] Reserved');
      assert.equal(omitted.state, 'name_intent');
      assert.equal(omitted.completed, false);
      assert.equal(omitted.observedName, phase === 'after' ? '[A] Reserved' : null);
      assert.equal(omitted.listName, phase === 'after' ? '[A] Reserved' : null);
      assert.equal(omitted.draftVerified, phase !== 'before');
      assert.deepEqual(f.store.get('reserved-id'), before);
      assert.equal(f.creates(), 1);
      const resumed = await ensureWorkflowIdentities({ ...f.ledger, inventory: inv });
      assert.deepEqual(resumed.blocked, []);
      assert.equal(resumed.identities['[A] Reserved'].id, 'reserved-id');
      assert.equal(resumed.identities['[A] Reserved'].status, 'draft');
      assert.equal(f.creates(), 1);
      const after = await f.harvest();
      assert.equal(after.skippedReservations[0].state, 'reserved');
      assert.equal(after.skippedReservations[0].draftVerified, true);
    } finally { f.close(); }
  });
}

for (const change of ['version', 'hash', 'foreign-id', 'active', 'published', 'unproved-create', 'wrong-state']) {
  test(`name intent ${change} is not exempted from harvest validation`, async () => {
    const f = await fixture({ interruptName: 'before' });
    try {
      const manifest = loadManifest(f.initialized.file);
      const row = manifest.workflowRecovery.workflows['[A] Reserved'];
      if (change === 'version') f.store.get('reserved-id').version++;
      if (change === 'hash') delete row.shellHash;
      if (change === 'foreign-id') f.store.get('reserved-id').id = 'foreign-id';
      if (change === 'active') f.triggerStore.set('reserved-id', [{ active: true }]);
      if (change === 'published') f.store.get('reserved-id').status = 'published';
      if (change === 'unproved-create') row.operations = [];
      if (change === 'wrong-state') row.state = 'created';
      writeArtifactJson(f.initialized.file, manifest);
      await assert.rejects(f.harvest(), /harvest incompleto/);
      assert.deepEqual(f.saved, {});
      assert.equal(f.creates(), 1);
    } finally { f.close(); }
  });
}


test('proof-scoped inventory preserves every named workflow alongside an owned unnamed shell', async () => {
  const f = await fixture({ interruptName: 'before' });
  try {
    f.store.set('manual-id', { id: 'manual-id', name: 'Manual', status: 'published' });
    const inv = await f.discoverInventory();
    assert.deepEqual(inv.workflowsPublic.map(row => ({ id: row.id, name: row.name, status: row.status })), [
      { id: 'reserved-id', name: '[A] Reserved', status: undefined },
      { id: 'manual-id', name: 'Manual', status: 'published' },
    ]);
    assert.equal(inv.workflowsPublic[0].recoveryIncomplete, true);
    assert.equal(inv.workflowsPublic[0].draftVerified, false);
    assert.equal(inv.workflowsPublic[0].observedName, null);
  } finally { f.close(); }
});

for (const change of ['foreign', 'unproved-create', 'version', 'active', 'published', 'source']) {
  test(`inventory missing-name exception rejects ${change} without saving`, async () => {
    const f = await fixture({ interruptName: 'before' });
    try {
      if (change === 'foreign') f.store.set('foreign-id', { id: 'foreign-id', type: 'workflow', version: 0 });
      if (change === 'unproved-create') {
        const manifest = loadManifest(f.initialized.file);
        manifest.workflowRecovery.workflows['[A] Reserved'].operations = [];
        writeArtifactJson(f.initialized.file, manifest);
      }
      if (change === 'version') f.store.get('reserved-id').version++;
      if (change === 'active') f.triggerStore.set('reserved-id', [{ active: true }]);
      if (change === 'published') f.store.get('reserved-id').status = 'published';
      if (change === 'source') writeFileSync(resolve(f.root, 'source.md'), 'tampered');
      await assert.rejects(f.discoverInventory(), /inventario incompleto|harvest incompleto|source bytes/);
      assert.deepEqual(f.saved, {});
    } finally { f.close(); }
  });
}
