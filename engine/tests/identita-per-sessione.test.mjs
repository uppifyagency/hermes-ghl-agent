// Il vero client.mjs contro un GHL finto, per piu' scritture di fila nello stesso processo.
// Location e login/current dipendono dalla sessione, la membership no: queste prove dicono
// cosa si rilegge a ogni scrittura e cosa ferma la scrittura successiva.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const ALLOW = { [LOCATION]: { client: CLIENT_NAME, companyId: COMPANY, allowWrite: true } };
// Forma del record reale (GET /users/:id su test-location, 12/10/2026): ruolo e location in `roles`.
const MEMBRO = { id: USER, email: EMAIL, companyId: COMPANY, roles: { type: 'account', role: 'admin', locationIds: [LOCATION] } };
const REVOCATO = { ...MEMBRO, roles: { ...MEMBRO.roles, locationIds: [] } };
const DECLASSATO = { ...MEMBRO, roles: { ...MEMBRO.roles, role: 'user' } };
const SENZA_RUOLO = { ...MEMBRO, roles: { type: 'account', locationIds: [LOCATION] } };

const DRIVER = `
import { writeFileSync } from 'node:fs';
const fx = JSON.parse(process.env.FIXTURE);
const responses = fx.responses;
const log = [];
globalThis.fetch = async (url, init = {}) => {
  const key = (init.method ?? 'GET') + ' ' + new URL(url).pathname;
  log.push(key);
  const body = Object.hasOwn(responses, key) ? responses[key] : { id: 'written' };
  return new Response(JSON.stringify(body), { status: 200 });
};
const token = (name) => 'fixture.' + Buffer.from(JSON.stringify({ exp: 4_102_444_800, name })).toString('base64url') + '.fixture';
const t0 = Date.now();
const realNow = Date.now;
const { ghl } = await import('./src/ghl/client.mjs');
const esiti = [];
for (const passo of fx.passi) {
  if (passo.token) writeFileSync('.ghl-session.json', JSON.stringify({ 'token-id': token(passo.token) }));
  if (passo.responses) Object.assign(responses, passo.responses);
  if (passo.allow) writeFileSync('locations.allow.json', JSON.stringify(passo.allow));
  Date.now = passo.dopoMs === undefined ? realNow : () => t0 + passo.dopoMs;
  const inizio = log.length;
  try {
    await ghl('POST', '/locations/${LOCATION}/tags', { body: { name: 'fixture' } });
    esiti.push({ richieste: log.slice(inizio) });
  } catch (error) {
    esiti.push({ richieste: log.slice(inizio), errore: error.message });
  }
}
console.log(JSON.stringify(esiti));
`;

function scritture(t, passi, { location = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'identita-sessione-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(PROJECT, 'src'), join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'locations.allow.json'), JSON.stringify(ALLOW));
  writeFileSync(join(root, 'drive.mjs'), DRIVER);
  const responses = {
    [LOCATION_READ]: { location: { id: LOCATION, companyId: COMPANY, name: CLIENT_NAME, ...location } },
    [CURRENT_READ]: { data: { userId: USER, companyId: COMPANY, email: EMAIL, role: 'admin' } },
    [USER_READ]: MEMBRO,
  };
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_') && key !== 'NODE_OPTIONS')),
    GHL_LOCATION_ID: LOCATION,
    GHL_COMPANY_ID: COMPANY,
    GHL_USER_ID: USER,
    GHL_EXPECTED_USER_EMAIL: EMAIL,
    GHL_EXPECTED_USER_ROLE: 'admin',
    FIXTURE: JSON.stringify({ responses, passi: [{ token: 'prima', ...passi[0] }, ...passi.slice(1)] }),
  };
  const result = spawnSync(process.execPath, ['drive.mjs'], { cwd: root, env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(result.status, 0, result.stderr);
  const esiti = JSON.parse(result.stdout.trim().split('\n').at(-1));
  const auditFile = join(root, 'artifacts', 'audit.log');
  const audit = existsSync(auditFile) ? readFileSync(auditFile, 'utf8').trim().split('\n').map(JSON.parse) : [];
  return {
    esiti: esiti.map((esito) => ({ ...esito, scritto: esito.richieste.includes(WRITE) })),
    conferme: audit.filter((event) => event.event === 'identity_confirmed').length,
  };
}

const quante = (esiti, key) => esiti.flatMap((esito) => esito.richieste).filter((richiesta) => richiesta === key).length;

test('K scritture con la stessa sessione: location e login/current una volta, la membership K volte', (t) => {
  const K = 4;
  const { esiti, conferme } = scritture(t, Array.from({ length: K }, () => ({})));
  assert.deepEqual(esiti.map((esito) => esito.errore), Array(K).fill(undefined));
  assert.ok(esiti.every((esito) => esito.scritto), 'ogni scrittura parte');
  assert.equal(quante(esiti, LOCATION_READ), 1);
  assert.equal(quante(esiti, CURRENT_READ), 1);
  assert.equal(quante(esiti, USER_READ), K);
  for (const [i, esito] of esiti.entries()) {
    assert.ok(esito.richieste.indexOf(USER_READ) < esito.richieste.indexOf(WRITE), `scrittura ${i + 1}: membership letta prima`);
  }
  assert.equal(conferme, 1, 'identity_confirmed solo per la conferma completa');
});

test('token cambiato fra due scritture: location e principal riletti prima della seconda', (t) => {
  const { esiti, conferme } = scritture(t, [{}, { token: 'seconda' }]);
  assert.ok(esiti.every((esito) => esito.scritto && !esito.errore));
  const seconda = esiti[1].richieste;
  for (const read of [LOCATION_READ, CURRENT_READ, USER_READ]) {
    assert.ok(seconda.includes(read) && seconda.indexOf(read) < seconda.indexOf(WRITE), `${read} prima della seconda scrittura`);
  }
  assert.equal(conferme, 2);
});

test('token cambiato e location di un altro cliente: la seconda scrittura non parte', (t) => {
  const altro = { [LOCATION_READ]: { location: { id: LOCATION, companyId: COMPANY, name: 'Mario Rossi SRL' } } };
  const { esiti } = scritture(t, [{}, { token: 'seconda', responses: altro }]);
  assert.equal(esiti[0].scritto, true);
  assert.match(esiti[1].errore, /IDENTITA' NON CONFERMATA[\s\S]*"Mario Rossi SRL"/);
  assert.equal(esiti[1].scritto, false);
});

test('membership tolta alla scrittura N: la scrittura N non parte', (t) => {
  const { esiti } = scritture(t, [{}, {}, { responses: { [USER_READ]: REVOCATO } }, {}]);
  assert.deepEqual(esiti.map((esito) => esito.scritto), [true, true, false, false]);
  assert.match(esiti[2].errore, /membership assente/);
  assert.match(esiti[3].errore, /membership assente/);
});

test('nome location diverso dall\'allowlist alla prima scrittura: bloccata, e anche le successive', (t) => {
  const { esiti, conferme } = scritture(t, [{}, {}], { location: { name: 'Mario Rossi SRL' } });
  assert.deepEqual(esiti.map((esito) => esito.scritto), [false, false]);
  for (const esito of esiti) assert.match(esito.errore, /IDENTITA' NON CONFERMATA[\s\S]*"Mario Rossi SRL"/);
  assert.equal(quante(esiti, LOCATION_READ), 2, 'un esito negativo non si riusa: si rilegge');
  assert.equal(conferme, 0);
});

test('voce tolta da locations.allow.json a meta\' run: la scrittura successiva non parte', (t) => {
  const { esiti } = scritture(t, [{}, { allow: {} }]);
  assert.equal(esiti[0].scritto, true);
  assert.match(esiti[1].errore, /non e' in locations\.allow\.json|non autorizzat|allow/i);
  assert.equal(esiti[1].scritto, false);
});

test('allowlist che cambia il cliente a meta\' run: la location gia\' letta non vale piu\'', (t) => {
  const { esiti } = scritture(t, [{}, { allow: { [LOCATION]: { ...ALLOW[LOCATION], client: 'Mario Rossi SRL' } } }]);
  assert.equal(esiti[0].scritto, true);
  assert.match(esiti[1].errore, /IDENTITA' NON CONFERMATA/);
  assert.equal(esiti[1].scritto, false);
});

test('ruolo declassato nel record fra due scritture con lo stesso token: la seconda non parte', (t) => {
  const { esiti } = scritture(t, [{}, { responses: { [USER_READ]: DECLASSATO } }]);
  assert.equal(esiti[0].scritto, true);
  assert.match(esiti[1].errore, /ruolo actor inatteso/);
  assert.equal(esiti[1].scritto, false);
  assert.equal(quante(esiti, CURRENT_READ), 1, 'stesso token: login/current non si rilegge, il record si');
});

test('ruolo assente nel record: la scrittura non parte, anche se login/current dice admin', (t) => {
  const { esiti } = scritture(t, [{ responses: { [USER_READ]: SENZA_RUOLO } }]);
  assert.match(esiti[0].errore, /ruolo actor inatteso[^;]*assente/);
  assert.equal(esiti[0].scritto, false);
});

test('il ruolo in login/current non conta: record admin e current user passa', (t) => {
  const current = { [CURRENT_READ]: { data: { userId: USER, companyId: COMPANY, email: EMAIL, role: 'user' } } };
  const { esiti } = scritture(t, [{ responses: current }]);
  assert.equal(esiti[0].errore, undefined);
  assert.equal(esiti[0].scritto, true);
});

test('il ruolo in login/current non conta: record user e current admin si ferma', (t) => {
  const { esiti } = scritture(t, [{ responses: { [USER_READ]: DECLASSATO } }]);
  assert.match(esiti[0].errore, /ruolo actor inatteso/);
  assert.equal(esiti[0].scritto, false);
});
