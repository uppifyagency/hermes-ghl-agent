import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';

const moduleUrl = (path) => JSON.stringify(new URL(path, import.meta.url).href);

test('setup verifies every reused form before mutations and leaves incompatible forms intact', (t) => {
  const base = new URL('../tmp/pipeline-futuri/', import.meta.url);
  mkdirSync(base, { recursive: true });
  const artifacts = mkdtempSync(new URL('u4-artifacts-', base));
  t.after(() => rmSync(artifacts, { recursive: true, force: true }));
  const script = `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const root = ${JSON.stringify(new URL('..', import.meta.url).pathname)};
    const artifacts = ${JSON.stringify(artifacts)};
    globalThis.setTimeout = (callback) => { callback(); return 0; };
    let calls = [], response, liveName = 'Lead form', creating = false, createdForm;
    const field = { tag: 'email', label: 'Email richiesta', required: true, placeholder: 'Indirizzo' };
    const wanted = { name: 'Lead form', fields: [field] };
    const conforming = () => ({ _id: 'form-local', name: liveName, formData: { form: { fields: [field, { tag: 'phone' }] } } });
    const pit = async (method, path, options) => {
      calls.push({ method, path, body: options?.body });
      if (creating) {
        if (method === 'POST' && path === '/forms/') {
          createdForm = { _id: 'form-local', name: options.body.name, formData: {} };
          return { ok: true, status: 201, data: { form: createdForm } };
        }
        if (method === 'POST' && path.startsWith('/forms/form-local?')) {
          Object.assign(createdForm, options.body);
          return { ok: true, status: 200, data: {} };
        }
        if (method === 'GET' && path.startsWith('/forms/form-local?')) return { ok: true, status: 200, data: { form: createdForm } };
      }
      if (method !== 'GET') throw new Error('unexpected mutation ' + method + ' ' + path);
      if (path.startsWith('/forms/form-local?')) return response;
      throw new Error('unexpected read ' + path);
    };
    mock.module(${moduleUrl('../src/ghl/client.mjs')}, { namedExports: {
      ROOT: root, ARTIFACTS: artifacts, LOCATION: 'local', pit, isMain: () => false
    } });
    mock.module(${moduleUrl('../src/ghl/guard.mjs')}, { namedExports: {
      assertSpecMatchesLocation: () => {}, assertLaneCanFinish: () => {}, loadAllowlist: () => ({})
    } });
    mock.module(${moduleUrl('../src/compile/compile.mjs')}, { namedExports: { preflightSpec: () => [] } });
    mock.module(${moduleUrl('../src/ghl/discover.mjs')}, { namedExports: { inventory: async () => { throw new Error('inventory must be supplied'); } } });
    const { setup, leggiForm } = await import(${moduleUrl('../src/setup/setup.mjs')});
    const spec = { run: 'A', client: 'offline', workflows: [], setup: { forms: [wanted] } };
    const inventory = () => ({ forms: [{ id: 'form-local', name: liveName }] });
    const invalid = [
      ['HTTP 400 with document', () => ({ ok: false, status: 400, data: { form: conforming() } })],
      ['empty container', () => ({ ok: true, status: 200, data: { form: { _id: 'form-local', name: liveName, formData: {} } } })],
      ['wrong fields with same count', () => ({ ok: true, status: 200, data: { form: { ...conforming(), formData: { form: { fields: [{ tag: 'phone' }, { tag: 'first_name' }] } } } } })],
      ['different identity', () => ({ ok: true, status: 200, data: { form: { ...conforming(), _id: 'another' } } })],
      ['different name', () => ({ ok: true, status: 200, data: { form: { ...conforming(), name: 'Another form' } } })],
      ...['label', 'required', 'placeholder'].map(key => [key, () => ({ ok: true, status: 200, data: { form: { ...conforming(), formData: { form: { fields: [{ ...field, [key]: key === 'required' ? false : 'wrong' }] } } } } })])
    ];
    for (const [label, makeResponse] of invalid) {
      for (const apply of [false, true]) {
        calls = []; response = makeResponse();
        const withPendingTag = { ...spec, setup: { ...spec.setup, tags: ['offline-tag'] } };
        await assert.rejects(setup(withPendingTag, { apply, inventario: inventory() }), /form/i, label + ' must block');
        assert.ok(calls.some(c => c.method === 'GET'), label + ' requires detail read');
        assert.ok(calls.every(c => c.method === 'GET'), label + ' must not mutate');
      }
    }
    response = { ok: false, status: 400, data: { form: conforming() } };
    const failed = await leggiForm(pit, { id: 'form-local', location: 'local' }, () => true, { pause: [] });
    assert.equal(failed.doc, null, 'an HTTP error document is not proof');
    assert.equal(failed.status, 400);
    for (liveName of ['Lead form', 'Lead-form']) {
      for (const apply of [false, true]) {
        calls = []; response = { ok: true, status: 200, data: { form: conforming() } };
        const result = await setup(spec, { apply, inventario: inventory() });
        assert.equal(result.forms.missing.length, 0);
        assert.ok(calls.some(c => c.path.startsWith('/forms/form-local?')));
        assert.ok(calls.every(c => c.method === 'GET'));
      }
    }
    for (const forms of [[{ name: 'Lead form' }], [{ id: 'form-local', name: 'Lead form' }, { id: 'other', name: 'Lead-form' }]]) {
      calls = [];
      await assert.rejects(setup(spec, { apply: true, inventario: { forms } }), /form/i);
      assert.ok(calls.every(c => c.method === 'GET'));
    }
    calls = [];
    const missing = await setup(spec, { inventario: { forms: [] } });
    assert.deepEqual(missing.forms.missing, [wanted]);
    assert.deepEqual(calls, []);
    creating = true; calls = [];
    const created = await setup(spec, { apply: true, inventario: { forms: [] } });
    assert.deepEqual(created.created.failed, []);
    assert.equal(created.created.forms.length, 1);
    assert.equal(created.created.forms[0].fields, 3);
    assert.deepEqual(calls.filter(c => c.method === 'POST').map(c => c.path), ['/forms/', '/forms/form-local?locationId=local']);
  `;
  const result = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', script],
    { encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
