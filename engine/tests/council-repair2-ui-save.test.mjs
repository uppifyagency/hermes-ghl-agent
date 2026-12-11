import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as scrittura from '../src/ghl/scrittura.mjs';
import * as guard from '../src/ghl/guard.mjs';
import * as letture from '../src/ghl/letture-workflow.mjs';
import * as folders from '../src/ghl/workflow-folders.mjs';
import * as httpResponseError from '../src/ghl/http-response-error.mjs';
import * as schema from '../src/ghl/wf-schema.mjs';
import * as impostazioni from '../src/ghl/impostazioni-workflow.mjs';
import * as campi from '../src/compile/campi.mjs';
import * as crypto from 'node:crypto';

// Real wf.saveWorkflow -> real eseguiScrittura. Only transport/identity and the
// unrelated secret resolver are synthetic; no real client/session/env is imported.
async function workflowFixture({ active = false, fault, activateAfterWrite = false } = {}) {
  const location = 'syntheticlocation001', id = 'workflow001', calls = [], writes = [];
  const doc = { id, name: 'Synthetic', type: 'workflow', locationId: location, status: 'draft', version: 1, workflowData: { templates: [] } };
  const read = async (method, path) => {
    calls.push({ method, path });
    assert.equal(method, 'GET');
    if (path.includes('/list?')) return { rows: [{ id, name: doc.name, status: 'draft' }], hasMore: false };
    if (path.includes('/trigger?')) {
      if (fault === 'trigger') throw new Error('injected trigger read failure');
      return { ok: true, status: 200, data: { triggers: [{ id: 'trigger001', active }] } };
    }
    assert.equal(path, `/workflow/${location}/${id}`);
    if (fault === 'doc') throw new Error('injected document read failure');
    return structuredClone(doc);
  };
  const muta = richiesta => scrittura.eseguiScrittura(richiesta, {
    location, chiama: read,
    leggiIdentita: async () => { calls.push({ method: 'identity' }); },
    scrivi: async body => {
      writes.push({ path: richiesta.path, body });
      calls.push({ method: richiesta.metodo, path: richiesta.path });
      if (activateAfterWrite) active = true;
      if (richiesta.metodo === 'PUT') Object.assign(doc, body, { version: doc.version + 1 });
      const data = richiesta.path.endsWith('commit-auto-save') ? { msg: 'Workflow committed successfully' }
        : richiesta.path.endsWith('validate-workflows') ? { valid: true } : {};
      return richiesta.raw ? { ok: true, status: 200, data } : data;
    },
  });
  const context = vm.createContext({ console, URL, structuredClone, process: { env: {} } });
  const namespaces = {
    './client.mjs': { ghl: read, muta, ROOT: '/synthetic-no-config', LOCATION: location, USER: 'synthetic-actor' },
    './guard.mjs': guard, './scrittura.mjs': scrittura, './letture-workflow.mjs': letture,
    './workflow-folders.mjs': folders, './http-response-error.mjs': httpResponseError, 'node:crypto': crypto,
    './wf-schema.mjs': schema, './impostazioni-workflow.mjs': impostazioni,
    '../compile/campi.mjs': campi,
    '../compile/azioni/famiglia3-strumenti.mjs': { risolviSegreti: templates => structuredClone(templates) },
    'node:fs': { existsSync: () => false, readFileSync: () => { throw new Error('config read forbidden'); } },
    'node:util': { parseEnv: () => { throw new Error('config parse forbidden'); } },
  };
  const modules = new Map();
  const load = async specifier => {
    assert.ok(Object.hasOwn(namespaces, specifier), `unexpected dependency ${specifier}`);
    if (!modules.has(specifier)) {
      const ns = namespaces[specifier];
      modules.set(specifier, new vm.SyntheticModule(Object.keys(ns), function () {
        for (const [key, value] of Object.entries(ns)) this.setExport(key, value);
      }, { context }));
    }
    return modules.get(specifier);
  };
  const module = new vm.SourceTextModule(readFileSync(new URL('../src/ghl/wf.mjs', import.meta.url), 'utf8'), {
    context,
    importModuleDynamically: async specifier => {
      const dependency = await load(specifier);
      if (dependency.status === 'unlinked') await dependency.link(load);
      if (dependency.status === 'linked') await dependency.evaluate();
      return dependency;
    },
  });
  await module.link(load);
  await module.evaluate();
  return { save: () => module.namespace.saveWorkflow(id, [{ id: 'step001', type: 'wait', name: 'Wait', attributes: {} }]), writes, calls };
}
for (const [name, options, expected] of [
  ['active trigger', { active: true }, /trigger attivo/],
  ['failed trigger observation', { fault: 'trigger' }, /injected trigger/],
  ['failed document observation', { fault: 'doc' }, /injected document/],
]) {
  test(`#5 actual saveWorkflow refuses ${name} before first write`, async () => {
    const f = await workflowFixture(options);
    await assert.rejects(f.save(), expected);
    assert.deepEqual(f.writes, []);
  });
}
test('#5 actual saveWorkflow rereads trigger before auto-save after first PUT', async () => {
  const f = await workflowFixture({ activateAfterWrite: true });
  await assert.rejects(f.save(), /trigger attivo/);
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0].path, '/workflow/syntheticlocation001/workflow001');
  assert.equal(f.calls.filter(c => c.path?.includes('/trigger?')).length, 2);
});
test('#5 actual saveWorkflow draft + inactive trigger completes PUT/auto-save/commit/validate', async () => {
  const f = await workflowFixture();
  const result = await f.save();
  assert.equal(result.validate.ok, true);
  assert.equal(result.commit.ok, true);
  assert.deepEqual(f.writes.map(w => w.path.split('/').at(-1)), ['workflow001', 'auto-save', 'commit-auto-save', 'validate-workflows']);
  assert.equal(f.calls.filter(c => c.path?.includes('/trigger?')).length, 4);
});
