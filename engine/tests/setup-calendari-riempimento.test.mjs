// Il riempimento di un calendario riusato senza assegnatari (49f1ebc), guidato sulla vera
// `setup()` con un server finto: cosa manda, cosa registra, cosa dice in `manual`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const moduleUrl = (path) => JSON.stringify(new URL(path, import.meta.url).href);

function riempi(t, { calendar, live }) {
  const artifacts = mkdtempSync(join(tmpdir(), 'setup-riempimento-'));
  t.after(() => rmSync(artifacts, { recursive: true, force: true }));
  const script = `
    import { mock } from 'node:test';
    const live = ${JSON.stringify(live)};
    const put = [];
    const pit = async (method, path, options) => {
      if (method === 'GET' && path.startsWith('/calendars/?')) return { ok: true, status: 200, data: { calendars: live } };
      const calendar = live.find((c) => c.id === path.match(/^\\/calendars\\/([^?]+)/)?.[1]);
      if (method === 'GET' && calendar) return { ok: true, status: 200, data: { calendar } };
      if (method === 'PUT' && calendar) { put.push({ id: calendar.id, ...options.body }); Object.assign(calendar, options.body); return { ok: true, status: 200, data: { calendar } }; }
      throw new Error('chiamata inattesa ' + method + ' ' + path);
    };
    mock.module(${moduleUrl('../src/ghl/client.mjs')}, { namedExports: {
      ROOT: ${JSON.stringify(new URL('..', import.meta.url).pathname)}, ARTIFACTS: ${JSON.stringify(artifacts)}, LOCATION: 'local', pit, isMain: () => false } });
    mock.module(${moduleUrl('../src/ghl/guard.mjs')}, { namedExports: {
      assertSpecMatchesLocation: () => {}, assertLaneCanFinish: () => {}, loadAllowlist: () => ({}) } });
    mock.module(${moduleUrl('../src/compile/compile.mjs')}, { namedExports: { preflightSpec: () => [] } });
    mock.module(${moduleUrl('../src/ghl/discover.mjs')}, { namedExports: { inventory: async () => { throw new Error('inventario non passato'); } } });
    const { setup } = await import(${moduleUrl('../src/setup/setup.mjs')});
    const scrivi = console.log; console.log = () => {};
    const spec = { run: 'A', client: 'offline', workflows: [], setup: { calendars: [${JSON.stringify(calendar)}] } };
    const esito = await setup(spec, { apply: true, inventario: { users: [{ id: 'u1', name: 'Mario Rossi' }] } })
      .then((r) => ({ registro: r.created.calendars, manual: r.manual }), (e) => ({ errore: e.message }));
    scrivi(JSON.stringify({ put, ...esito }));
  `;
  const r = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}

const vuoto = (extra) => ({ id: 'vuoto', name: 'Consulenza', slug: null, teamMembers: [], ...extra });
const wanted = { name: 'Consulenza', slug: 'consulenza', users: ['Mario Rossi'] };

test('lo slug del riempimento e\' di un altro calendario: si ferma prima di scrivere', (t) => {
  const r = riempi(t, { calendar: wanted, live: [vuoto({ widgetSlug: 'abc' }), { id: 'altro', name: 'Altro', slug: 'consulenza', widgetSlug: 'consulenza', teamMembers: [{ userId: 'x' }] }] });
  assert.match(r.errore ?? '', /collisione slug "consulenza" con calendario esistente "Altro"/);
  assert.deepEqual(r.put, []);
});

test('un calendario nato senza assegnatari porta gia\' il suo slug in widgetSlug: si riempie, non e\' una collisione', (t) => {
  const r = riempi(t, { calendar: wanted, live: [vuoto({ widgetSlug: 'consulenza' })] });
  assert.equal(r.errore, undefined);
  assert.deepEqual(r.put.map((p) => [p.id, p.slug, p.teamMembers.map((m) => m.userId)]), [['vuoto', 'consulenza', ['u1']]]);
  assert.deepEqual(r.registro.map((c) => [c.id, c.assegnatariAggiunti]), [['vuoto', true]]);
});

test('il calendario riempito non viene descritto come non modificato', (t) => {
  const r = riempi(t, { calendar: wanted, live: [vuoto({ widgetSlug: 'abc' })] });
  assert.equal(r.put.length, 1);
  assert.equal(r.manual.length, 1);
  assert.match(r.manual[0], /widgetSlug="abc", atteso "consulenza"/);
  assert.doesNotMatch(r.manual[0], /non modificato/);
});
