import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT = fileURLToPath(new URL('../', import.meta.url));
const LOCATION = 'aBcDeFgHiJkLmNoPqRsT';
const COMPANY = 'company-fixture';
const USER = 'actor-fixture';
const EMAIL = 'agent@example.test';
const CLIENT_NAME = 'Acme Sailing';
const LOCATION_READ = `GET /locations/${LOCATION}`;
const CURRENT_READ = 'GET /oauth/2/login/current';
const USER_READ = `GET /users/${USER}`;
const WRITE = `POST /locations/${LOCATION}/tags`;

const DRIVER = `
const fx = JSON.parse(process.env.IDENTITY_ROUND_FIXTURE);
const log = [];
globalThis.fetch = async (url, init = {}) => {
  const key = (init.method ?? 'GET') + ' ' + new URL(url).pathname;
  log.push({ phase: 'start', key });
  await new Promise((resolve) => setTimeout(resolve, 20));
  log.push({ phase: 'end', key });
  if (fx.networkErrors.includes(key)) throw new TypeError('fetch failed');
  const status = fx.statuses[key]?.shift();
  if (status) return new Response('{}', { status });
  const body = Object.hasOwn(fx.responses, key) ? fx.responses[key] : { id: 'written' };
  return new Response(JSON.stringify(body), { status: 200 });
};
const { ghl } = await import('./src/ghl/client.mjs');
try {
  await ghl('POST', '/locations/${LOCATION}/tags', { body: { name: 'fixture' } });
  console.log(JSON.stringify({ log }));
} catch (error) {
  console.log(JSON.stringify({ log, error: error.message }));
}
`;

function confirmWrite(t, { location = {}, current = {}, user = {}, networkErrors = [], statuses = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'identity-round-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(PROJECT, 'src'), join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify({
    [LOCATION]: { client: CLIENT_NAME, companyId: COMPANY, allowWrite: true },
  }));
  const payload = Buffer.from(JSON.stringify({ exp: 4_102_444_800 })).toString('base64url');
  writeFileSync(join(root, '.ghl-session.json'), JSON.stringify({ 'token-id': `fixture.${payload}.fixture` }));
  writeFileSync(join(root, 'drive.mjs'), DRIVER);
  const responses = {
    [LOCATION_READ]: { location: { id: LOCATION, companyId: COMPANY, name: CLIENT_NAME, ...location } },
    [CURRENT_READ]: { data: { userId: USER, companyId: COMPANY, email: EMAIL, role: 'admin', ...current } },
    [USER_READ]: { id: USER, email: EMAIL, companyId: COMPANY, roles: { role: 'admin', locationIds: [LOCATION] }, ...user },
  };
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_') && key !== 'NODE_OPTIONS')),
    GHL_LOCATION_ID: LOCATION,
    GHL_COMPANY_ID: COMPANY,
    GHL_USER_ID: USER,
    GHL_EXPECTED_USER_EMAIL: EMAIL,
    GHL_EXPECTED_USER_ROLE: 'admin',
    IDENTITY_ROUND_FIXTURE: JSON.stringify({ responses, networkErrors, statuses }),
  };
  const result = spawnSync(process.execPath, ['drive.mjs'], { cwd: root, env, encoding: 'utf8', timeout: 10_000 });
  assert.equal(result.status, 0, result.stderr);
  const outcome = JSON.parse(result.stdout.trim().split('\n').at(-1));
  const index = (phase, key) => outcome.log.findIndex((entry) => entry.phase === phase && entry.key === key);
  return { ...outcome, index, wrote: index('start', WRITE) !== -1 };
}

test('una mutazione conferma location e principal in un solo giro di rete', (t) => {
  const { log, error, index, wrote } = confirmWrite(t);
  assert.equal(error, undefined);
  assert.ok(wrote, 'la scrittura confermata parte');
  const firstEnd = log.findIndex((entry) => entry.phase === 'end');
  for (const read of [LOCATION_READ, CURRENT_READ, USER_READ]) {
    assert.ok(index('start', read) !== -1 && index('start', read) < firstEnd, `${read} parte prima che una lettura finisca`);
    assert.ok(index('end', read) < index('start', WRITE), `${read} finisce prima della scrittura`);
  }
});

test('nome location diverso dal cliente: la scrittura non parte', (t) => {
  const { error, wrote } = confirmWrite(t, { location: { name: 'Mario Rossi SRL' } });
  assert.match(error, /IDENTITA' NON CONFERMATA[\s\S]*"Mario Rossi SRL"/);
  assert.equal(wrote, false);
});

test('actor autenticato diverso da GHL_USER_ID: la scrittura non parte', (t) => {
  const { error, wrote } = confirmWrite(t, { current: { userId: 'someone-else' } });
  assert.match(error, /IDENTITA' NON CONFERMATA.*userId/);
  assert.equal(wrote, false);
});

test('membership assente sulla location: la scrittura non parte', (t) => {
  const { error, wrote } = confirmWrite(t, { user: { roles: { locationIds: [] } } });
  assert.match(error, /IDENTITA' NON CONFERMATA.*membership assente/);
  assert.equal(wrote, false);
});

test('nome location sbagliato prevale su un errore di rete del principal', (t) => {
  const { error, wrote } = confirmWrite(t, { location: { name: 'Mario Rossi SRL' }, networkErrors: [CURRENT_READ] });
  assert.match(error, /IDENTITA' NON CONFERMATA[\s\S]*"Mario Rossi SRL"/);
  assert.equal(wrote, false);
});

test('un 503 passeggero sul principal non ferma la scrittura', (t) => {
  const { error, wrote, log } = confirmWrite(t, { statuses: { [USER_READ]: [503] } });
  assert.equal(error, undefined);
  assert.ok(wrote, 'la scrittura parte dopo il secondo tentativo');
  assert.equal(log.filter((entry) => entry.phase === 'start' && entry.key === USER_READ).length, 2);
});

test('un 401 sul principal ferma la scrittura senza ritentare', (t) => {
  const { error, wrote, log } = confirmWrite(t, { statuses: { [USER_READ]: [401] } });
  assert.match(error, /principal corrente non leggibile/);
  assert.equal(wrote, false);
  assert.equal(log.filter((entry) => entry.phase === 'start' && entry.key === USER_READ).length, 1);
});
