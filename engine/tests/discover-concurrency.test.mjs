import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

process.env.GHL_LOCATION_ID = 'fixture-discover-concurrency';
process.env.GHL_COMPANY_ID = 'fixture-company';
const { inventory, InventarioInutilizzabile } = await import('../src/ghl/discover.mjs');
const { confirmIdentity } = await import('../src/ghl/guard.mjs');
const LOCATION = 'fixture-discover-concurrency';
const COMPANY = 'fixture-company';
const location = { id: LOCATION, name: 'Cliente fixture', companyId: COMPANY };
const paths = [
  `/locations/${LOCATION}`,
  `/opportunities/pipelines?locationId=${LOCATION}`,
  `/locations/${LOCATION}/tags`,
  `/locations/${LOCATION}/customFields?model=all`,
  `/locations/${LOCATION}/customValues`,
  `/opportunities/lost-reason?locationId=${LOCATION}`,
  `/users/?locationId=${LOCATION}`,
  `/calendars/?locationId=${LOCATION}`,
  `/forms/?locationId=${LOCATION}&limit=100`,
  `/workflows/?locationId=${LOCATION}`,
  `/locations/${LOCATION}/customFields/search?parentId=&skip=0&limit=500&documentType=field&model=contact&query=&includeStandards=true`,
  `/locations/${LOCATION}/customFields/search?parentId=&skip=0&limit=500&documentType=field&model=opportunity&query=&includeStandards=true`,
];
const replies = [
  { location },
  { pipelines: [{ id: 'p1', name: 'Acquisizione', stages: [{ id: 's1', name: 'Nuovo', position: 0 }] }] },
  { tags: [{ name: 'nuovo-lead' }] },
  { customFields: [{ id: 'f1', name: 'Interesse', dataType: 'TEXT', model: 'contact', fieldKey: 'contact.interesse' }] },
  { customValues: [{ id: 'v1', name: 'Firma' }] },
  { lostReasons: [{ _id: 'l1', name: 'Non interessato' }] },
  { users: [{ id: 'u1', name: 'Tecnico', companyId: COMPANY, roles: { role: 'admin', locationIds: [LOCATION] } }] },
  { calendars: [{ id: 'c1', name: 'Prova', slug: 'calendar-slug', widgetSlug: 'widget-slug', autoConfirm: true }, { id: 'c2', name: 'Legacy' }] },
  { forms: [{ _id: 'form1', name: 'Richiesta' }] },
  { workflows: [{ id: 'w1', name: 'Compleanno esistente', status: 'draft' }] },
  { customFields: [{ fieldKey: 'contact.first_name', standard: true }, { fieldKey: 'contact.interesse', standard: false }], totalItems: 2 },
  { customFields: [{ fieldKey: 'opportunity.monetary_value', standard: true }], totalItems: 1 },
];

function transport({ latency = 0, overrides = {}, fail = {} } = {}) {
  const state = { calls: [], active: 0, peak: 0, locationReady: false, attempts: {} };
  const read = async (method, path) => {
    assert.equal(method, 'GET');
    const index = paths.indexOf(path);
    assert.notEqual(index, -1, `endpoint inatteso ${path}`);
    if (index > 0) assert.equal(state.locationReady, true, 'location validata prima del catalogo');
    state.calls.push(path);
    state.attempts[path] = (state.attempts[path] || 0) + 1;
    state.peak = Math.max(state.peak, ++state.active);
    try {
      if (latency) await delay(latency);
      if (index === 0) state.locationReady = true;
      if (state.attempts[path] <= (fail[path] || 0)) return { ok: false, status: 503, data: null };
      return { ok: true, status: 200, data: overrides[path] ?? replies[index] };
    } finally {
      state.active--;
    }
  };
  return { read, state };
}

test('inventario concorrente mantiene endpoint, valori, ordine e metadati con massimo tre GET', async () => {
  const { read, state } = transport({ latency: 10 });
  const saved = [];
  const inv = await inventory({ read, saveInventory: (value) => saved.push(value) });
  assert.deepEqual(state.calls, paths);
  assert.equal(state.peak, 3);
  assert.equal(state.active, 0);
  assert.deepEqual(Object.keys(inv), [
    'location', 'pipelines', 'tags', 'customFields', 'customValues', 'lostReasons',
    'users', 'calendars', 'forms', 'workflowsPublic', 'standardFields', '_meta',
  ]);
  assert.deepEqual(inv.location, location);
  assert.deepEqual(inv.pipelines, [{ id: 'p1', name: 'Acquisizione', stages: [{ id: 's1', name: 'Nuovo', position: 0 }] }]);
  assert.deepEqual(inv.tags, ['nuovo-lead']);
  assert.deepEqual(inv.customFields, [{ id: 'f1', name: 'Interesse', dataType: 'TEXT', model: 'contact', fieldKey: 'contact.interesse', options: undefined, picklistOptions: undefined }]);
  assert.deepEqual(inv.standardFields, { contact: ['first_name'], opportunity: ['monetary_value'] });
  assert.deepEqual(inv.customValues, [{ id: 'v1', name: 'Firma' }]);
  assert.deepEqual(inv.lostReasons, [{ id: 'l1', name: 'Non interessato' }]);
  assert.equal(inv.users[0].id, 'u1');
  assert.deepEqual(inv.calendars, [{ id: 'c1', name: 'Prova', slug: 'calendar-slug', widgetSlug: 'widget-slug', autoConfirm: true }, { id: 'c2', name: 'Legacy', slug: null, widgetSlug: null, autoConfirm: null }]);
  assert.deepEqual(inv.forms, [{ id: 'form1', name: 'Richiesta' }]);
  assert.deepEqual(inv.workflowsPublic, [{ id: 'w1', name: 'Compleanno esistente', status: 'draft' }]);
  assert.deepEqual(inv._meta, { usersLocationScoped: true, usersCompanyScoped: true, locationId: LOCATION, source: `/users/?locationId=${LOCATION}` });
  assert.deepEqual(saved, [inv]);
});

test('location o company errata blocca prima di raccogliere il catalogo e salvare', async () => {
  for (const wrong of [{ ...location, id: 'altro-cliente' }, { ...location, companyId: 'altra-company' }]) {
    const { read, state } = transport({ overrides: { [paths[0]]: { location: wrong } } });
    let saved = false;
    await assert.rejects(inventory({ read, saveInventory: () => { saved = true; } }), /diversa dal target/);
    assert.deepEqual(state.calls, [paths[0]]);
    assert.equal(saved, false);
  }
});

test('risposta malformata ferma nuove letture, attende quelle attive e non salva dati parziali', async () => {
  const { read, state } = transport({ latency: 10, overrides: { [paths[1]]: { pipelines: null } } });
  let saved = false;
  await assert.rejects(inventory({ read, saveInventory: () => { saved = true; } }), /inventario parziale/);
  assert.equal(state.active, 0);
  assert.equal(state.calls.length, 4);
  assert.equal(saved, false);
});

test('container vuoti restano validi su una location vergine', async () => {
  const overrides = Object.fromEntries(paths.slice(1).map((path, index) => [path, { [Object.keys(replies[index + 1])[0]]: [] }]));
  const { read } = transport({ overrides });
  const inv = await inventory({ read, saveInventory: () => {} });
  for (const key of ['pipelines', 'tags', 'customFields', 'customValues', 'lostReasons', 'users', 'calendars', 'forms', 'workflowsPublic']) {
    assert.deepEqual(inv[key], []);
  }
  assert.equal(inv._meta.usersLocationScoped, false);
  assert.equal(inv.standardFields, null);
});

test('un campo custom senza fieldKey ferma l inventario: la chiave del merge tag non si indovina', async () => {
  const { read } = transport({ overrides: { [paths[3]]: { customFields: [{ id: 'f1', name: 'Interesse', model: 'contact' }] } } });
  let saved = false;
  await assert.rejects(inventory({ read, saveInventory: () => { saved = true; } }), /"Interesse" senza fieldKey contact\.\*/);
  assert.equal(saved, false);
});

test('gli standard illeggibili lasciano standardFields null e l inventario si salva', async () => {
  const { read } = transport({ fail: { [paths[11]]: 2 } });
  const inv = await inventory({ read, saveInventory: () => {} });
  assert.equal(inv.standardFields, null);
  assert.equal(inv.customFields[0].fieldKey, 'contact.interesse');
});

test('eccezione del trasporto anche senza Error non salva un inventario incompleto', async () => {
  const base = transport();
  let saved = false;
  const read = async (method, path) => {
    if (path === paths[1]) throw null;
    return base.read(method, path);
  };
  await assert.rejects(inventory({ read, saveInventory: () => { saved = true; } }), /lettura inventario fallita/);
  assert.equal(saved, false);
});

test('lettura obbligatoria fallita conserva il limite di due tentativi e non salva', async () => {
  const { read, state } = transport({ fail: { [paths[1]]: 10 } });
  let saved = false;
  await assert.rejects(inventory({ read, saveInventory: () => { saved = true; } }), /dopo 2 tentativi/);
  assert.equal(state.attempts[paths[1]], 2);
  assert.equal(state.active, 0);
  assert.equal(saved, false);
});

test('lettura opzionale fallita conserva null dopo due tentativi', async () => {
  const { read, state } = transport({ fail: { [paths[4]]: 10 } });
  const inv = await inventory({ read, saveInventory: () => {} });
  assert.equal(state.attempts[paths[4]], 2);
  assert.equal(inv.customValues, null);
  assert.deepEqual(inv.tags, ['nuovo-lead']);
});

test('benchmark simulato confronta dodici GET seriali e inventario concorrente', async () => {
  const serial = transport({ latency: 30 });
  const startSerial = performance.now();
  for (const path of paths) await serial.read('GET', path);
  const serialMs = performance.now() - startSerial;
  const parallel = transport({ latency: 30 });
  const startParallel = performance.now();
  await inventory({ read: parallel.read, saveInventory: () => {} });
  const parallelMs = performance.now() - startParallel;
  assert.equal(serial.state.calls.length, paths.length);
  assert.equal(parallel.state.calls.length, paths.length);
  assert.equal(parallel.state.peak, 3);
  assert.ok(parallelMs < serialMs, 'il catalogo concorrente completa prima nel benchmark simulato');
  console.log(JSON.stringify({ benchmark: 'inventory', simulated: true, latencyMs: 30, serialMs: Math.round(serialMs), parallelMs: Math.round(parallelMs), reductionPercent: Math.round((1 - parallelMs / serialMs) * 100) }));
});

test('revoca manuale membership blocca la conferma successiva senza cache', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ghl-revocation-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({ [LOCATION]: { client: location.name, allowWrite: true } }));
  const expected = { userId: 'actor1', email: 'agent@example.test', companyId: COMPANY, role: 'admin' };
  let locationReads = 0;
  let principalReads = 0;
  let locationIds = [LOCATION];
  const readLocation = async () => { locationReads++; return location; };
  const readPrincipal = async () => {
    principalReads++;
    return { id: 'actor1', email: 'agent@example.test', companyId: COMPANY, role: 'admin', type: 'agency', roles: { locationIds } };
  };
  const letture = {
    leggiLocation: readLocation,
    leggiFattiDelToken: async () => ({ userId: 'actor1', companyId: COMPANY, email: 'agent@example.test' }),
    leggiMembership: readPrincipal,
  };
  await confirmIdentity(root, LOCATION, letture, expected);
  locationIds = [];
  await assert.rejects(confirmIdentity(root, LOCATION, letture, expected), /membership assente/);
  assert.equal(locationReads, 2);
  assert.equal(principalReads, 2);
  const events = readFileSync(join(root, 'artifacts', 'audit.log'), 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(events.filter((event) => event.event === 'identity_confirmed').length, 1);
});

const campo = (id, name, model) => ({ id, name, dataType: 'TEXT', model, fieldKey: `${model}.${name.toLowerCase().replace(/ /g, '_')}` });
for (const [caso, overrides, fail, atteso] of [
  ['omonimi nello stesso modello', { [paths[3]]: { customFields: [campo('a1', 'Budget', 'contact'), campo('b2', 'budget', 'contact')] } }, {}, 'dato'],
  ['campo senza fieldKey', { [paths[3]]: { customFields: [{ id: 'f1', name: 'Interesse', model: 'contact' }] } }, {}, 'dato'],
  ['pipeline senza name', { [paths[1]]: { pipelines: [{ id: 'p1', stages: [] }] } }, {}, 'dato'],
  ['tag quasi-omonimi', { [paths[2]]: { tags: [{ name: 'nuovo-lead' }, { name: 'Nuovo Lead' }] } }, {}, 'dato'],
  ['utenti in 503', {}, { [paths[6]]: 2 }, 'transitorio'],
]) test(`inventario: ${caso} e' ${atteso === 'dato' ? 'un dato della location' : 'transitorio'}`, async () => {
  const { read } = transport({ overrides, fail });
  let saved = false;
  await assert.rejects(inventory({ read, saveInventory: () => { saved = true; } }),
    (e) => (e instanceof InventarioInutilizzabile) === (atteso === 'dato'));
  assert.equal(saved, false);
});

test('inventario: lo stesso nome su contact e opportunity entra due volte', async () => {
  const nicodemo = [campo('FkXJGGqSTw5AN6JSQqfD', 'Codice venditore', 'opportunity'), campo('FkTP4fQ6SuAZjxgJ9ciW', 'codice venditore', 'contact')];
  const { read } = transport({ overrides: { [paths[3]]: { customFields: nicodemo } } });
  const inv = await inventory({ read, saveInventory: () => {} });
  assert.deepEqual(inv.customFields.map((f) => f.fieldKey), ['opportunity.codice_venditore', 'contact.codice_venditore']);
});
