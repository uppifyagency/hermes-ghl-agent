import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

// Run the actual workflow CRUD functions with a local transport. Module mocks stay
// in a child process so npm test needs no flags and cannot contact GHL.
test('reservation PUT establishes draft and requires list proof before identity reuse', () => {
  const script = `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const id = '11111111-1111-4111-8111-111111111111';
    const name = '[A] Reserved';
    let workflow, status, active = false, ignoreStatus = false, calls;
    function reset(initialStatus) {
      workflow = { id, name, type: 'workflow', version: 2, workflowData: { templates: [] } };
      status = initialStatus; active = false; ignoreStatus = false; calls = [];
    }
    const ghl = async (method, path, options = {}) => {
      calls.push({ method, path, body: options.body });
      if (path.includes('/list?')) return { hasMore:false, rows: [{ id, name: workflow.name, type: 'workflow', status }] };
      if (path.includes('/trigger?')) return { ok: true, data: { triggers: active ? [{ active: true }] : [] } };
      if (method === 'POST') { workflow.name = undefined; workflow.version = 0; return { id }; }
      if (method === 'PUT') {
        assert.equal(options.body.version, workflow.version);
        assert.equal(options.body.status, 'draft');
        workflow.name = options.body.name; workflow.version++;
        if (!ignoreStatus) status = options.body.status;
        return {};
      }
      if (method === 'GET') return structuredClone(workflow);
      throw new Error('Unexpected request ' + method + ' ' + path);
    };
    const { eseguiScrittura } = await import(${JSON.stringify(new URL('../src/ghl/scrittura.mjs', import.meta.url).href)});
    const muta = (r) => eseguiScrittura(r, { leggiIdentita: async () => {}, chiama: ghl, location: 'local',
      scrivi: (body) => ghl(r.metodo, r.path, { body, raw: r.raw }) });
    mock.module(${JSON.stringify(new URL('../src/ghl/client.mjs', import.meta.url).href)}, {
      namedExports: { ghl, muta, ROOT: '.', LOCATION: 'local', USER: 'service' }
    });
    const { nameReservedWorkflow, createWorkflow } = await import(${JSON.stringify(new URL('../src/ghl/wf.mjs', import.meta.url).href)});
    reset(undefined);
    assert.equal(await nameReservedWorkflow(id, name, structuredClone(workflow), { preserveIdentity: true }), id);
    assert.equal(status, 'draft');
    assert.deepEqual(calls.filter(c => c.method === 'PUT').map(c => c.body), [{ version: 2, name, status: 'draft' }]);
    await nameReservedWorkflow(id, name, structuredClone(workflow), { preserveIdentity: true });
    assert.equal(calls.filter(c => c.method === 'PUT').length, 1);
    reset(undefined); workflow.name = undefined;
    assert.equal(await createWorkflow(name, { preserveIdentity: true }), id);
    assert.equal(status, 'draft');
    assert.equal(calls.filter(c => c.method === 'POST').length, 1);
    assert.equal(calls.filter(c => c.method === 'PUT').length, 1);
    for (const change of ['version', 'name', 'content']) {
      reset(undefined); workflow.name = undefined;
      await assert.rejects(createWorkflow(name, { preserveIdentity: true, onCreated: async () => {
        const captured = structuredClone(workflow);
        if (change === 'version') workflow.version++;
        else if (change === 'name') workflow.name = name;
        else workflow.workflowData.meta = { changed: true };
        return captured;
      } }), /cambiata/);
      assert.equal(calls.filter(c => c.method === 'PUT').length, 0);
      assert.equal(calls.filter(c => c.method === 'POST').length, 1);
    }
    reset(undefined); ignoreStatus = true;
    await assert.rejects(nameReservedWorkflow(id, name, structuredClone(workflow), { preserveIdentity: true }), /draft riserva non applicato/);
    for (const protectedState of ['published', 'unknown']) {
      reset(protectedState);
      await assert.rejects(nameReservedWorkflow(id, name, structuredClone(workflow), { preserveIdentity: true }), /non (è in )?draft/);
      assert.equal(calls.filter(c => c.method === 'PUT').length, 0);
    }
    // null in lista e' mai pubblicato: una riserva del ledger ancora guscio vuoto si nomina.
    reset(null);
    assert.equal(await nameReservedWorkflow(id, name, structuredClone(workflow), { preserveIdentity: true }), id);
    assert.equal(calls.filter(c => c.method === 'PUT').length, 1);
    reset(null); workflow.workflowData.templates = [{ id: 'passo' }];
    await assert.rejects(nameReservedWorkflow(id, name, structuredClone(workflow), { preserveIdentity: true }), /non è vuoto/);
    assert.equal(calls.filter(c => c.method === 'PUT').length, 0);
    reset(undefined); active = true;
    await assert.rejects(nameReservedWorkflow(id, name, structuredClone(workflow), { preserveIdentity: true }), /trigger attivo/);
    assert.equal(calls.filter(c => c.method === 'PUT').length, 0);
    reset(undefined);
    const expected = structuredClone(workflow); workflow.version++;
    await assert.rejects(nameReservedWorkflow(id, name, expected, { preserveIdentity: true }), /cambiata/);
    assert.equal(calls.filter(c => c.method === 'PUT').length, 0);
  `;
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('a plain creation stays cleanable after a failed write, a ledger reservation does not', () => {
  const script = `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const workflows = new Map(); let seq = 0; const deletes = [];
    const ghl = async (method, path, options = {}) => {
      const id = path.split('/').at(-1);
      if (path.includes('/list?')) return { hasMore:false, rows: [...workflows.values()].filter(w => !w.deleted && w.name)
        .map(w => ({ id: w.id, name: w.name, type: 'workflow', status: w.status })) };
      if (path.includes('/trigger?')) return { ok: true, data: { triggers: [] } };
      if (method === 'POST') { const created = 'wf' + String(++seq).padStart(8, '0');
        workflows.set(created, { id: created, type: 'workflow', version: 0, workflowData: { templates: [] } }); return { id: created }; }
      const w = workflows.get(id);
      if (method === 'PUT') { Object.assign(w, { name: options.body.name, status: options.body.status, version: w.version + 1 }); return {}; }
      if (method === 'DELETE') { w.deleted = true; deletes.push(id); return { ok: true, status: 200 }; }
      if (method === 'GET') return structuredClone(w);
      throw new Error('Unexpected request ' + method + ' ' + path);
    };
    const { eseguiScrittura } = await import(${JSON.stringify(new URL('../src/ghl/scrittura.mjs', import.meta.url).href)});
    const muta = (r) => eseguiScrittura(r, { leggiIdentita: async () => {}, chiama: ghl, location: 'local',
      scrivi: (body) => ghl(r.metodo, r.path, { body, raw: r.raw }) });
    mock.module(${JSON.stringify(new URL('../src/ghl/client.mjs', import.meta.url).href)}, {
      namedExports: { ghl, muta, ROOT: '.', LOCATION: 'local', USER: 'service' }
    });
    const { createWorkflow, cancellaCreato, nameReservedWorkflow } = await import(${JSON.stringify(new URL('../src/ghl/wf.mjs', import.meta.url).href)});
    const { nuovoTentativo } = await import(${JSON.stringify(new URL('../src/ghl/scrittura.mjs', import.meta.url).href)});
    const tentativo = nuovoTentativo();
    const plain = await createWorkflow('[A] Plain', { preserveIdentity: false, tentativo });
    assert.equal(await cancellaCreato(nuovoTentativo()), false, 'un tentativo che non ha creato niente non cancella');
    assert.equal(await cancellaCreato({ creato: plain }), false, 'un tentativo finto non cancella');
    assert.deepEqual(deletes, []);
    assert.equal(await cancellaCreato(tentativo), true);
    assert.deepEqual(deletes, [plain]);
    const riserva = nuovoTentativo();
    await createWorkflow('[A] Reserved', { preserveIdentity: true, tentativo: riserva });
    assert.equal(await cancellaCreato(riserva), false);
    assert.deepEqual(deletes, [plain]);
    await assert.rejects(createWorkflow('[A] Senza scelta'), /preserveIdentity obbligatorio/);
    await assert.rejects(nameReservedWorkflow(plain, '[A] Senza scelta', null), /preserveIdentity obbligatorio/);
    assert.equal(seq, 2, 'nessun POST senza una scelta esplicita');
  `;
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
