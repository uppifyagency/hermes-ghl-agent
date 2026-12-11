import test from 'node:test';
import assert from 'node:assert/strict';
import { eseguiScrittura, nuovoTentativo, PROVA_RESET } from '../src/ghl/scrittura.mjs';

const location = 'syntheticlocation001', id = 'workflow001';
function fixture({ active = false, status = 'draft', fault, rows, doc } = {}) {
  const calls = [], writes = [];
  const porta = {
    location,
    leggiIdentita: async () => { calls.push('identity'); if (fault === 'identity') throw new Error('injected identity failure'); },
    chiama: async (method, path) => {
      assert.equal(method, 'GET');
      if (path.includes('/list?')) {
        calls.push('list');
        if (fault === 'list') throw new Error('injected list failure');
        const righe = (new URL(path, 'https://synthetic.invalid').searchParams.get('parentId') ?? 'root') === 'root'
          ? rows ?? [{ id, name: 'Synthetic', status: 'draft' }] : [];
        return { rows: righe, count: righe.length, hasMore: false };
      }
      if (path.includes('/trigger?')) {
        calls.push('trigger');
        if (fault === 'trigger') throw new Error('injected trigger failure');
        if (fault === 'trigger-shape') return { ok: true, data: {} };
        return { ok: true, data: { triggers: [{ id: 'trigger001', active }] } };
      }
      assert.equal(path, `/workflow/${location}/${id}`);
      calls.push('doc');
      if (fault === 'doc') throw new Error('injected document failure');
      return doc ?? { id, type: 'workflow', locationId: location, status, version: 7, workflowData: { templates: [] } };
    },
    scrivi: async body => { calls.push('write'); writes.push(body); return { id }; },
  };
  return { porta, calls, writes };
}
const save = (extra = {}) => ({ metodo: 'PUT', path: `/workflow/${location}/${id}`, leggi: { doc: true },
  corpo: oss => ({ status: 'draft', version: oss.doc.version }), ...extra });

test('#5 real eseguiScrittura save: list draft cannot hide active trigger', async () => {
  const f = fixture({ active: true });
  await assert.rejects(eseguiScrittura(save(), f.porta), /trigger attivo/);
  assert.deepEqual(f.writes, []);
  assert.ok(f.calls.includes('trigger'));
});
for (const fault of ['identity', 'list', 'doc', 'trigger', 'trigger-shape']) {
  test(`#5 failure injection before write: ${fault}`, async () => {
    const f = fixture({ fault });
    await assert.rejects(eseguiScrittura(save(), f.porta));
    assert.deepEqual(f.writes, []);
  });
}
test('#5 unknown trigger activation state cannot supply safety evidence', async () => {
  for (const active of [null, 'false', 'true', 1]) {
    const f = fixture({ active });
    await assert.rejects(eseguiScrittura(save(), f.porta), /stato non provato/);
    assert.deepEqual(f.writes, []);
  }
});

test('#5 each save reads fresh document and triggers even without caller flags', async () => {
  const f = fixture();
  for (let i = 0; i < 2; i++) await eseguiScrittura(save({ leggi: {} }), f.porta);
  assert.equal(f.writes.length, 2);
  assert.equal(f.calls.filter(c => c === 'doc').length, 2);
  assert.equal(f.calls.filter(c => c === 'trigger').length, 2);
  assert.ok(f.calls.indexOf('trigger') < f.calls.indexOf('write'));
});
test('#5 published document vetoes draft list without caller flags', async () => {
  const f = fixture({ status: 'published' });
  await assert.rejects(eseguiScrittura(save({ leggi: {}, corpo: () => ({ status: 'draft' }) }), f.porta), /non è in draft/);
  assert.deepEqual(f.writes, []);
});
test('#5 authorized reset still deletes published workflow with active trigger', async () => {
  const f = fixture({ status: 'published', active: true });
  await eseguiScrittura({ metodo: 'DELETE', path: `/workflow/${location}/${id}`, [PROVA_RESET]: true }, { ...f.porta, resetAmmesso: true });
  assert.equal(f.writes.length, 1);
  const denied = fixture({ status: 'published', active: true });
  await assert.rejects(eseguiScrittura({ metodo: 'DELETE', path: `/workflow/${location}/${id}`, [PROVA_RESET]: true }, denied.porta), /RESET BLOCCATO/);
  assert.deepEqual(denied.writes, []);
});
test('#5 created proof still permits missing list row, never an active trigger', async () => {
  for (const active of [false, true]) {
    const f = fixture({ active, rows: [] }), tentativo = nuovoTentativo();
    await eseguiScrittura({ metodo: 'POST', path: `/workflow/${location}`, tentativo }, f.porta);
    const promise = eseguiScrittura(save({ tentativo }), f.porta);
    if (active) await assert.rejects(promise, /trigger attivo/);
    else await promise;
    assert.equal(f.writes.length, active ? 1 : 2);
  }
});
test('#5 folder exception proves empty directory from live tree, no workflow document', async () => {
  const f = fixture({ rows: [{ id, type: 'directory', name: 'Empty' }] });
  await eseguiScrittura({ metodo: 'DELETE', path: `/workflow/${location}/${id}`, cartellaDaCancellare: { id, name: 'Empty' } }, f.porta);
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.calls, ['identity', 'list', 'list', 'list', 'write']);
});
