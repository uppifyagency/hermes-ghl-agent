import test from 'node:test';
import assert from 'node:assert/strict';
import { campiUtm } from '../src/setup/utm.mjs';
import { pianoVendite, dashboardVendite } from '../src/setup/dashboard.mjs';

const pipeline = { name: 'Vendite', id: 'p', stages: ['Non risposto', 'Preventivo fatto', 'Contratto inviato',
  'Contratto firmato', 'Contratto da inviare'].map((name, i) => ({ id: 'fase' + i, name })) };

test('UTM su contatto e opportunità, riuso per chiave o nome, nessuna modifica allo spec', () => {
  const campi = campiUtm([], []).aggiungi;
  assert.deepEqual(campi.map(f => f.name), Array(2).fill(['UTM Source','UTM Medium','UTM Campaign','UTM Term','UTM Content']).flat());
  assert.ok(campi.every((f, i) => f.dataType === 'TEXT' && f.model === (i < 5 ? 'contact' : 'opportunity')));
  const input = Object.freeze([{ name: 'utm_source', dataType: 'TEXT' }]);
  const r = campiUtm(input, [
    { name: 'UTM Term', model: 'opportunity', dataType: 'TEXT' }, { name: 'Campagna', fieldKey: 'contact.utm_campaign', dataType: 'TEXT' },
    { name: 'UTM-Medium', dataType: 'TEXT' }, { name: 'UTM Content', dataType: 'DATE' },
  ]);
  assert.deepEqual(r.aggiungi.map(f => f.model + ' ' + f.name), ['contact UTM Term', ...['Source', 'Medium', 'Campaign', 'Content'].map(n => 'opportunity UTM ' + n)]);
  assert.equal(r.note.length, 1);
  assert.deepEqual(campiUtm([], campi).aggiungi, []);
});

test('un campo con nome e chiave UTM discordanti non conferma due parametri', () => {
  const r = campiUtm([], [{ name: 'UTM Source', fieldKey: 'contact.utm_medium', dataType: 'TEXT' }]);
  assert.deepEqual(r.presenti, []);
  assert.deepEqual(r.aggiungi.filter(f => f.model === 'contact').map(f => f.name), ['UTM Campaign', 'UTM Term', 'UTM Content']);
  assert.equal(r.note.length, 2);
});

test('solo fasi esplicite, nessuna equivalenza implicita fra vinto e firmato', () => {
  const { widgets, note } = pianoVendite([pipeline, { name: 'Assistenza', stages: [] }]);
  assert.deepEqual(note, []);
  assert.equal(widgets.length, 9);
  assert.equal(widgets.at(-2).identifier, 'crm-opportunities-total-value');
  assert.equal(widgets.at(-2).filters.at(-1).value, 'fase3');
  assert.equal(widgets.at(-1).filters.at(-1).field, 'attributions.is_first');
  const dubbio = pianoVendite([pipeline, { ...pipeline, name: 'Commerciale' }]);
  assert.ok(!dubbio.pipeline && dubbio.note.length);
  assert.ok(!dubbio.widgets.some(w => /firmat/i.test(w.title)));
  assert.equal(pianoVendite([], []).widgets.at(-1).chartType, 'table');
});

function catalogo() {
  const d = { definitions: {}, groups: {}, filters: {}, tableColumns: {} };
  for (const modulo of ['crm-contacts', 'crm-opportunities']) {
    d.definitions[modulo] = ['counts', 'total-value'].map(tipo => ({
      identifier: modulo + '-' + tipo, chartType: ['numeric', 'donut', 'table'], visibleIn: ['dashboard'],
      options: { aggregations: [{ operator: tipo === 'counts' ? 'count' : 'sum', field: tipo === 'counts' ? 'id' : 'monetary_value' }] },
      _settings: { apiConfig: { method: 'POST' } },
    }));
    d.groups[modulo] = { fields: [{ value: 'attributions.utm_session_source.keyword' }] };
    d.filters[modulo] = { fields: ['pipeline_id', 'pipeline_stage_id', 'attributions.is_first', 'status']
      .map(field => ({ field, operators: [{ value: 'eq' }] })) };
    d.tableColumns[modulo] = { columns: ['name','pipelineName','stage','status','monetaryValue','source','utmSource',
      'utmMedium','utmCampaign','utmKeyword','utmContent'].map(key => ({ key })) };
  }
  return d;
}

function server({ stale = false, negato = false, vuota = false, accessoUtenti = 'no-access', admin = 'read', dopoCommit = false } = {}) {
  const writes = [];
  const _id = 'a'.repeat(24);
  let dashboard = vuota ? { _id, title: 'Vendite e acquisizione' } : null;
  let widgets = [], dashboardWidgets = [];
  const response = data => ({ ok: true, status: 200, data: { success: true, data } });
  const ghl = async (method, url, { body }) => {
    const path = new URL(url).pathname.split('/dashboards')[1];
    if (method === 'GET') {
      if (path === '/widgets-definitions') return response(catalogo());
      if (path === '') return response({ dashboard: dashboard ? [dashboard] : [], sharedDashboards: [] });
      if (path.endsWith('/permissions')) return response({ isPrivate: false, permission: [{ role: 'account_admin', permission: admin }, { role: 'account_user', permission: dopoCommit && !widgets.length ? 'no-access' : accessoUtenti }] });
      if (path !== '/' + _id) throw Error(path);
      const data = { dashboard: { ...dashboard, locationId: 'loc', deleted: false, curVer: 1, __v: 0 }, widgets, dashboardWidgets };
      return negato && writes.length > 1 ? { ...response(data), ok: false, status: 403 } : response(data);
    }
    writes.push(method + path);
    if (!path) {
      assert.deepEqual(body.permissionAccess, [
        { role: 'account_admin', permission: 'read' }, { role: 'account_user', permission: 'no-access' },
      ]);
      dashboard = { _id, title: body.title };
      return response(dashboard);
    }
    if (method === 'PUT') {
      assert.equal(body.version, 0);
      widgets = body.activityBuffer.create.map(row => Object.values(row)[0]);
      dashboardWidgets = widgets.map(w => ({ dashboardId: _id, locationId: 'loc', widgetId: w._id, layout: w.layout }));
      if (stale) widgets[3] = { ...widgets[3], options: { ...widgets[3].options, filters: [] } };
    }
    return response({});
  };
  return { writes, esegui: (apply = true) => dashboardVendite({ ghl, location: 'loc', pipelines: [pipeline], apply }) };
}

test('dry-run senza scritture, creazione, commit e rilettura idempotente', async () => {
  const s = server();
  assert.equal((await s.esegui(false)).esito, 'dry-run');
  assert.deepEqual(s.writes, []);
  const r = await s.esegui();
  assert.equal(r.esito, 'creata', r.motivo);
  assert.deepEqual(r.verificati, r.attesi);
  assert.equal((await s.esegui()).esito, 'esistente');
  assert.deepEqual(s.writes, ['POST','PUT/' + r.id,'POST/' + r.id + '/versions/commit']);
});
test('permessi inattesi alla creazione impediscono il PUT', async () => {
  for (const opzioni of [{ accessoUtenti: 'read' }, { admin: 'no-access' }, { admin: 'write' }]) {
    const s = server(opzioni);
    const r = await s.esegui();
    assert.equal(r.esito, 'fallito');
    assert.match(r.motivo, /permessi/);
    assert.deepEqual(s.writes, ['POST']);
  }
});

test('accesso utenti più ampio del richiesto, segnala senza correggere una dashboard esistente', async () => {
  const s = server({ accessoUtenti: 'read', dopoCommit: true });
  const r = await s.esegui();
  assert.equal(r.esito, 'fallito');
  assert.match(r.motivo, /permessi/);
  const scritture = [...s.writes];
  assert.equal((await s.esegui()).esito, 'fallito');
  assert.deepEqual(s.writes, scritture);
});

test('non basta HTTP 200, non toccare dashboard preesistenti né fidarsi di GET negati', async () => {
  const vuota = server({ vuota: true });
  const recupero = await vuota.esegui();
  assert.equal(recupero.esito, 'fallito');
  assert.match(recupero.motivo, /manualmente/);
  assert.deepEqual(vuota.writes, []);
  const stale = await server({ stale: true }).esegui();
  assert.equal(stale.esito, 'fallito');
  assert.equal(stale.verificati.length, 8);
  assert.match((await server({ negato: true }).esegui()).motivo, /403/);
});

test('setup di Hermes senza campi dichiarati, con una ri-run senza POST', async t => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(tmpdir() + '/ghl-utm-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const customFields = [];
    const pit = async (method, path, options) => {
      if (method === 'POST' && path === '/locations/local/customFields') {
        const f = { ...options.body, id: String(customFields.length) };
        customFields.push(f);
        return {ok: true, status: 201, data: {customField: f}};
      }
      if (method === 'GET' && path === '/locations/local/customFields?model=all') return {ok: true, status: 200, data: {customFields}};
      throw Error('Chiamata inattesa ' + method + ' ' + path);
    };
    mock.module('./src/ghl/client.mjs', {namedExports: {ROOT: process.cwd(), ARTIFACTS: ${JSON.stringify(dir)}, LOCATION:'local', pit, isMain: () => false}});
    mock.module('./src/ghl/guard.mjs', {namedExports: {assertSpecMatchesLocation: () => {}, assertLaneCanFinish: () => {}, loadAllowlist: () => ({})}});
    mock.module('./src/compile/compile.mjs', {namedExports: {preflightSpec: () => []}});
    mock.module('./src/ghl/discover.mjs', {namedExports: {inventory: async () => ({customFields})}});
    const {setup} = await import('./src/setup/setup.mjs');
    const spec = {client:'offline', run:'A', workflows:[]};
    const run = apply => setup(spec,{apply,standardVendite:true});
    assert.equal((await run(false)).fields.missing.length,10);
    assert.equal(customFields.length,0);
    const primo = await run(true);
    assert.deepEqual(primo.created.failed, []);
    assert.equal(primo.created.fields.length, 10);
    assert.equal((await run(true)).created.fields.length,0);
    assert.equal(customFields.length,10);
    assert.equal(spec.setup,undefined);
    customFields[0].name = 'Origine';
    customFields[0].fieldKey = 'contact.utm_source';
    spec.setup = { custom_fields: [{ name: 'UTM Source', dataType: 'TEXT' }] };
    assert.equal((await run(true)).created.fields.length, 0);
    customFields.splice(1, 1);
    const contatto = await run(true);
    assert.deepEqual(contatto.created.failed, []);
    assert.deepEqual(contatto.created.fields, ['UTM Medium']);
    assert.equal(customFields.length, 10);
    assert.equal(customFields.at(-1).model, 'contact');
  `], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr + r.stdout);
});
