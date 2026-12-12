import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/resolve-client.mjs');
const ID = 'Fk3Qm8Zt2Lp9Wx4Rv7Nc';
const OTHER = 'TESTLOC0000000000001';
const EMAIL = 'agent@example.com';
const NAME = 'Oak Street Bakery';
const ENV = {
  GHL_LOCATION_ID: ID,
  GHL_COMPANY_ID: 'company-fixture',
  GHL_USER_ID: 'actor-fixture',
  GHL_EXPECTED_USER_EMAIL: EMAIL,
  GHL_EXPECTED_USER_ROLE: 'admin',
  GHL_FROM_NAME: 'Mittente scelto',
};
const RULE = { client: NAME, companyId: ENV.GHL_COMPANY_ID, allowWrite: true, specClients: [NAME] };
const LOCATION = { id: ID, name: NAME, companyId: ENV.GHL_COMPANY_ID };
const CURRENT = { userId: ENV.GHL_USER_ID, companyId: ENV.GHL_COMPANY_ID, email: EMAIL, role: 'admin' };
const ACTOR = { id: ENV.GHL_USER_ID, email: EMAIL, roles: { companyId: ENV.GHL_COMPANY_ID, role: 'admin', locationIds: [ID] } };
const SEARCH = `/locations/search?companyId=${ENV.GHL_COMPANY_ID}&limit=100`;
const args = (...extra) => ['--location-id', ID, '--slug', 'oak-street-bakery', '--name', NAME, '--check', ...extra];

function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'resolve-client-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const clients = join(dir, 'clients');
  mkdirSync(clients);
  const envFile = join(clients, 'oak-street-bakery.env');
  const allowFile = join(dir, 'locations.allow.json');
  const sessionFile = join(dir, '.ghl-session.json');
  const callsFile = join(dir, 'calls.jsonl');
  if (options.env !== null) {
    const env = { ...ENV, ...options.env };
    writeFileSync(envFile, Object.entries(env).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
  }
  if (options.allow !== null) writeFileSync(allowFile, JSON.stringify(options.allow ?? { [ID]: RULE }));
  const cachedToken = options.cacheExpiry === undefined ? undefined : `fixture.${Buffer.from(JSON.stringify({ exp: options.cacheExpiry, locations: [] })).toString('base64url')}.fixture`;
  if (options.session !== false) writeFileSync(sessionFile, JSON.stringify({ apiKey: 'fixture-key', refreshToken: 'fake', ...(cachedToken ? { 'token-id': cachedToken } : {}) }));
  if (options.inbox) {
    const docs = join(dir, 'client-docs', 'oak-street-bakery');
    const artifacts = join(dir, 'artifacts', 'oak-street-bakery');
    mkdirSync(docs, { recursive: true }); mkdirSync(artifacts, { recursive: true });
    const md = `Cliente: ${NAME}\nLocation ID: ${ID}\n`; const source = md;
    const digest = value => createHash('sha256').update(value).digest('hex');
    writeFileSync(join(docs, 'documento-operativo.txt'), source);
    writeFileSync(join(docs, 'documento-operativo.md'), md);
    if (options.legacyTurn) writeFileSync(join(artifacts, 'turno.json'), JSON.stringify({ slug: 'oak-street-bakery', fasi: { intake: { at: 'fixture' } },
      drive: { cartella: 'oak-street-bakery' }, intake: { locationId: ID, sourceSha256: digest(source), markdownSha256: digest(md) }, ...options.legacyTurn }));
    writeFileSync(join(artifacts, 'intake.json'), JSON.stringify({ schemaVersion: 1, sourceStage: '01-da-implementare', slug: 'oak-street-bakery', locationId: ID,
      remoteFolder: 'oak-street-bakery', originalFile: 'documento.txt', sourceSha256: digest(source), markdownSha256: digest(md), ...options.receipt }));
  }
  const responses = {
    '/oauth/2/login/current': { data: options.current ?? CURRENT },
    [`/users/${options.current?.userId ?? CURRENT.userId}`]: options.actor ?? ACTOR,
    [`/locations/${ID}`]: options.locationBody ?? { location: options.location ?? LOCATION },
    ...options.responses,
  };
  const token = `fixture.${Buffer.from(JSON.stringify({ locations: [] })).toString('base64url')}.fixture`;
  const preload = `
    import { appendFileSync } from 'node:fs';
    const fixture = JSON.parse(process.env.RESOLVER_CLI_FIXTURE);
    globalThis.fetch = async (url, init = {}) => {
      const parsed = new URL(url);
      const method = init.method ?? 'GET';
      appendFileSync(fixture.callsFile, JSON.stringify({ host: parsed.host, path: parsed.pathname + parsed.search, method }) + '\\n');
      if (parsed.host === 'securetoken.googleapis.com' && parsed.pathname === '/v1/token' && method === 'POST') {
        const { readFileSync } = await import('node:fs');
        const fatte = readFileSync(fixture.callsFile, 'utf8').split('\\n').filter(r => r.includes('securetoken')).length;
        if (fatte <= (fixture.refresh429 ?? 0)) return new Response(JSON.stringify({ error: { message: 'QUOTA_EXCEEDED' } }), { status: 429 });
        return new Response(JSON.stringify({ id_token: fixture.token }), { status: 200 });
      }
      if (parsed.host !== 'backend.leadconnectorhq.com' || method !== 'GET') throw new Error('Rete inattesa: ' + url);
      const key = parsed.pathname + parsed.search;
      if (!Object.hasOwn(fixture.responses, key)) throw new Error('Nessun fallback: richiesta inattesa ' + key);
      const response = fixture.responses[key];
      return new Response(JSON.stringify(response.body ?? response), { status: response.status ?? 200 });
    };
  `;
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GHL_') && key !== 'NODE_OPTIONS')),
    GHL_RESOLVE_CLIENTS_DIR: clients,
    GHL_RESOLVE_INTAKE_ROOT: dir,
    GHL_RESOLVE_ALLOWLIST_FILE: allowFile,
    GHL_SESSION_FILE: sessionFile,
    GHL_REFRESH_RETRY_MS: '1',
    RESOLVER_CLI_FIXTURE: JSON.stringify({ responses, token, callsFile, refresh429: options.refresh429 }),
  };
  const snapshot = () => [envFile, allowFile, sessionFile].map((file) => existsSync(file) ? readFileSync(file, 'utf8') : null);
  return {
    envFile, allowFile,
    snapshot,
    calls: () => existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [],
    run: (argv = args()) => {
      const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, SCRIPT, ...argv], {
        cwd: dir, env, encoding: 'utf8', timeout: 10_000,
      });
      assert.equal(result.error, undefined, String(result.error));
      assert.equal(result.signal, null, result.stderr);
      return result;
    },
  };
}

function blocked(t, options, pattern, argv = args()) {
  const f = fixture(t, options);
  const before = f.snapshot();
  const result = f.run(argv);
  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, pattern);
  assert.deepEqual(f.snapshot(), before, 'Un check fallito non modifica env, allowlist o sessione');
  return f;
}

for (const id of [ID.slice(1), `${ID}x`, ` ${ID}`, `${ID} `, `${ID.slice(0, -1)}/`, `${ID.slice(0, -1)}_`]) {
  test(`CLI: ID malformato ${JSON.stringify(id)} bloccato prima di ogni richiesta`, (t) => {
    const f = blocked(t, {}, /Location ID non valido/, ['--location-id', id, '--slug', 'oak-street-bakery', '--name', NAME, '--check']);
    assert.deepEqual(f.calls(), []);
  });
}

test('CLI: --check richiede ID e nome, non fa onboarding per nome', (t) => {
  for (const argv of [['--name', NAME, '--slug', 'oak-street-bakery', '--check'], ['--location-id', ID, '--slug', 'oak-street-bakery', '--check']]) {
    const f = blocked(t, {}, /--check.*--location-id.*--name/, argv);
    assert.deepEqual(f.calls(), []);
  }
});

test('CLI: env mancante blocca prima della sessione o della rete', (t) => {
  const f = blocked(t, { env: null, session: false }, /env.*assente|manca.*oak-street-bakery\.env/i);
  assert.deepEqual(f.calls(), []);
});

for (const locationId of [OTHER, ID.toLowerCase(), ` ${ID}`]) {
  test(`CLI: binding env ${JSON.stringify(locationId)} non coincide con ID esatto`, (t) => {
    const f = blocked(t, { env: { GHL_LOCATION_ID: locationId.startsWith(' ') ? JSON.stringify(locationId) : locationId } }, /binding.*GHL_LOCATION_ID|GHL_LOCATION_ID.*divers/i);
    assert.deepEqual(f.calls(), []);
  });
}

for (const [label, allow, pattern] of [
  ['file allowlist mancante', null, /allowlist.*assente|manca.*locations\.allow\.json/i],
  ['location non ratificata', {}, /allowlist|locations\.allow\.json/i],
  ['allowWrite false', { [ID]: { ...RULE, allowWrite: false } }, /allowWrite/],
  ['allowWrite non booleano', { [ID]: { ...RULE, allowWrite: 'true' } }, /allowWrite/],
  ['specClients mancante', { [ID]: { ...RULE, specClients: undefined } }, /specClients/],
  ['specClients diverso', { [ID]: { ...RULE, specClients: ['Oak Street Bakery Nord'] } }, /specClients/],
  ['company allowlist diversa', { [ID]: { ...RULE, companyId: 'other-company' } }, /company|GHL_COMPANY_ID/i],
]) {
  test(`CLI: ${label} blocca prima della rete`, (t) => {
    const f = blocked(t, { allow }, pattern);
    assert.deepEqual(f.calls(), []);
  });
}

test('CLI: check ID-first accetta maiuscole/spazi del nome senza scrivere', (t) => {
  const f = fixture(t);
  const before = f.snapshot();
  const result = f.run(['--location-id', ID, '--slug', 'oak-street-bakery', '--name', '  OAK STREET   BAKERY  ', '--check']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /confermat|verificat/i);
  assert.match(result.stdout, new RegExp(ID));
  assert.deepEqual(f.snapshot(), before);
  assert.deepEqual(f.calls().filter((call) => call.host === 'backend.leadconnectorhq.com').map((call) => call.path).sort(), [
    '/oauth/2/login/current', `/users/${ENV.GHL_USER_ID}`, `/locations/${ID}`,
  ].sort());
});

for (const [label, options, pattern] of [
  ['nome live diverso', { location: { ...LOCATION, name: 'Oak Street Bakery Nord' } }, /nome live/i],
  ['ID live diverso', { location: { ...LOCATION, id: OTHER } }, /location ID live/],
  ['company location diversa', { location: { ...LOCATION, companyId: 'other-company' } }, /company/],
  ['membership assente', { actor: { ...ACTOR, roles: { ...ACTOR.roles, locationIds: [] } } }, /membership/],
  ['actor ID diverso', { actor: { ...ACTOR, id: 'other-actor' } }, /record utente|principal/],
  ['email diversa', { actor: { ...ACTOR, email: 'other@example.invalid' } }, /email/],
  ['current email diversa', { current: { ...CURRENT, email: 'other@example.invalid' } }, /email/],
  ['ruolo current non admin', { current: { ...CURRENT, role: 'user' } }, /admin|ruolo/],
  ['ruolo record non admin', { actor: { ...ACTOR, roles: { ...ACTOR.roles, role: 'user' } } }, /admin|ruolo/],
  ['company record diversa', { actor: { ...ACTOR, roles: { ...ACTOR.roles, companyId: 'other-company' } } }, /company/],
  ['company env diversa', { env: { GHL_COMPANY_ID: 'other-company' }, allow: { [ID]: { ...RULE, companyId: undefined } } }, /company|GHL_COMPANY_ID/i],
  ['actor env diverso', { env: { GHL_USER_ID: 'other-actor' } }, /actor|GHL_USER_ID/i],
  ['ruolo env diverso', { env: { GHL_EXPECTED_USER_ROLE: 'user' } }, /ruolo|GHL_EXPECTED_USER_ROLE/i],
]) {
  test(`CLI: check rifiuta ${label} senza fallback`, (t) => {
    const f = blocked(t, options, pattern);
    assert.ok(f.calls().every((call) => !call.path.startsWith('/locations/search')));
  });
}

test('CLI: nome documento ratificato resta legato al nome live canonico', (t) => {
  const alias = 'Oak Street Bakery SSD a R.L.';
  const f = fixture(t, { allow: { [ID]: { ...RULE, specClients: [NAME, alias] } } });
  const before = f.snapshot();
  const result = f.run(['--location-id', ID, '--slug', 'oak-street-bakery', '--name', alias, '--check']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.snapshot(), before);
  assert.ok(f.calls().every(call => !call.path.startsWith('/locations/search')));
});

test('CLI: location GET 404 non seleziona una location omonima', (t) => {
  const f = blocked(t, { responses: {
    [`/locations/${ID}`]: { status: 404, body: { message: 'not found' } },
    [SEARCH]: { locations: [{ _id: OTHER, name: NAME }] },
  } }, /404.*locations/);
  assert.ok(f.calls().some((call) => call.path === `/locations/${ID}`));
  assert.ok(f.calls().every((call) => !call.path.startsWith('/locations/search')));
});

for (const body of [{ data: { location: LOCATION } }, { data: LOCATION }, LOCATION]) {
  test(`CLI: location GET gestisce envelope ${JSON.stringify(body)}`, (t) => {
    const f = fixture(t, { locationBody: body });
    const before = f.snapshot();
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(f.snapshot(), before);
  });
}

test('CLI: onboarding ID senza nome non richiede allowlist e non fa ricerca', (t) => {
  const f = fixture(t, { env: null, allow: null });
  const before = f.snapshot();
  const result = f.run(['--location-id', ID, '--slug', 'oak-street-bakery']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(readFileSync(f.envFile, 'utf8'), new RegExp(`GHL_LOCATION_ID=${ID}`));
  assert.deepEqual(f.snapshot().slice(1), before.slice(1));
  assert.ok(f.calls().some((call) => call.path === `/locations/${ID}`));
  assert.ok(f.calls().every((call) => !call.path.startsWith('/locations/search')));
});

test('CLI: onboarding ID confronta il nome opzionale, non lo usa per cercare', (t) => {
  const f = blocked(t, { env: null, allow: null, location: { ...LOCATION, name: 'Altro cliente' } }, /nome live/,
    ['--location-id', ID, '--name', NAME, '--slug', 'oak-street-bakery']);
  assert.ok(f.calls().every((call) => !call.path.startsWith('/locations/search')));
});

test('CLI: onboarding non sovrascrive un env esistente', (t) => {
  const f = blocked(t, {}, /esiste gia.*Non lo sovrascrivo/i, ['--location-id', ID, '--slug', 'oak-street-bakery']);
  assert.deepEqual(f.calls(), []);
});

test('CLI: onboarding legacy per nome mantiene ricerca e creazione env isolate', (t) => {
  const f = fixture(t, { env: null, allow: null, responses: {
    [SEARCH]: { locations: [{ _id: ID, name: NAME }, { _id: OTHER, name: 'Oak Street Bakery Nord' }] },
  } });
  const before = f.snapshot();
  const result = f.run(['--name', '  OAK STREET   BAKERY  ', '--slug', 'oak-street-bakery', '--from-name', 'Scelto', '--from-email', 'sender@example.invalid']);
  assert.equal(result.status, 0, result.stderr);
  const written = readFileSync(f.envFile, 'utf8');
  assert.match(written, new RegExp(`GHL_LOCATION_ID=${ID}`));
  assert.match(written, /GHL_FROM_NAME=Scelto/);
  assert.match(written, /GHL_FROM_EMAIL=sender@example\.invalid/);
  assert.deepEqual(f.snapshot().slice(1), before.slice(1));
  assert.ok(f.calls().some((call) => call.path === SEARCH));
  assert.ok(f.calls().every((call) => call.path !== `/locations/${ID}`));
});

for (const [label, locations, pattern] of [
  ['nome assente', [{ _id: OTHER, name: 'Oak Street Bakery Nord' }], /nessuna location/],
  ['nome ambiguo', [{ _id: ID, name: NAME }, { _id: OTHER, name: NAME }], /2 location/],
]) {
  test(`CLI: onboarding legacy blocca ${label} senza scegliere il primo`, (t) => {
    const f = blocked(t, { env: null, allow: null, responses: { [SEARCH]: { locations } } }, pattern,
      ['--name', NAME, '--slug', 'oak-street-bakery']);
    assert.ok(f.calls().some((call) => call.path === SEARCH));
  });
}

test('CLI: onboarding legacy continua a richiedere la membership', (t) => {
  blocked(t, { env: null, allow: null, actor: { ...ACTOR, roles: { ...ACTOR.roles, locationIds: [] } }, responses: {
    [SEARCH]: { locations: [{ _id: ID, name: NAME }] },
  } }, /service user non e' fra i suoi utenti/, ['--name', NAME, '--slug', 'oak-street-bakery']);
});

for (const key of ['GHL_COMPANY_ID', 'GHL_USER_ID', 'GHL_EXPECTED_USER_EMAIL', 'GHL_EXPECTED_USER_ROLE']) {
  test(`CLI: check richiede il binding ${key} prima della rete`, (t) => {
    const f = blocked(t, { env: { [key]: '' } }, new RegExp(`binding ${key} mancante`));
    assert.deepEqual(f.calls(), []);
  });
}

test('CLI: specClients non sostituisce il nome identitario dell’allowlist', (t) => {
  blocked(t, { allow: { [ID]: { ...RULE, client: 'Altro cliente' } } }, /Nome live.*allowlist/);
});

test('CLI: check rispetta un alias identitario già ratificato', (t) => {
  const f = fixture(t, { allow: { [ID]: { ...RULE, client: 'Nome precedente', clientAliases: [NAME] } } });
  const before = f.snapshot();
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(f.snapshot(), before);
});

test('CLI: --location-id senza valore o duplicato blocca prima della rete', (t) => {
  for (const argv of [
    ['--location-id', '--name', NAME, '--slug', 'oak-street-bakery'],
    ['--name', NAME, '--slug', 'oak-street-bakery', '--location-id'],
    ['--location-id', ID, '--location-id', OTHER, '--slug', 'oak-street-bakery'],
  ]) {
    const f = blocked(t, {}, /--location-id.*richiede|--location-id.*duplicato/, argv);
    assert.deepEqual(f.calls(), []);
  }
});


test('check riusa token valido, rilegge principal e location senza refresh e senza modificare sessione', (t) => {
  const f = fixture(t, { cacheExpiry: Math.floor(Date.now() / 1000) + 3600 });
  const before = f.snapshot();
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.calls().some(call => call.host === 'securetoken.googleapis.com'), false);
  assert.deepEqual(f.calls().map(call => call.path), ['/oauth/2/login/current', '/users/actor-fixture', `/locations/${ID}`]);
  assert.deepEqual(f.snapshot(), before);
});

test('token valido non evita il blocco per membership revocata', (t) => {
  const f = blocked(t, { cacheExpiry: Math.floor(Date.now() / 1000) + 3600,
    actor: { ...ACTOR, roles: { ...ACTOR.roles, locationIds: [] } } }, /membership|location/i);
  assert.equal(f.calls().some(call => call.host === 'securetoken.googleapis.com'), false);
});

test('token scaduto viene rinnovato prima delle letture live', (t) => {
  const f = fixture(t, { cacheExpiry: Math.floor(Date.now() / 1000) - 10 });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.calls()[0].host, 'securetoken.googleapis.com');
});

// 05/10: un 429 di Google sul rinnovo (quota al minuto) fermava l'intake con un BLOCCATO all'operatore.
test('un 429 sul rinnovo si aspetta e si ritenta, come in session()', (t) => {
  const f = fixture(t, { cacheExpiry: Math.floor(Date.now() / 1000) - 10, refresh429: 2 });
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.calls().filter(call => call.host === 'securetoken.googleapis.com').length, 3);
});

test('un 429 che non passa ferma il check e dice che e\' la quota, non la sessione', (t) => {
  const f = fixture(t, { cacheExpiry: Math.floor(Date.now() / 1000) - 10, refresh429: 9 });
  const result = f.run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /429.*quota/i);
  assert.equal(f.calls().filter(call => call.host === 'securetoken.googleapis.com').length, 4);
});

const inboxArgs = ['--location-id', ID, '--slug', 'oak-street-bakery', '--authorize-intake'];

test('coda Drive: cliente nuovo accessibile viene configurato e autorizzato in draft senza ratifica', t => {
  const f = fixture(t, { inbox: true, env: null, allow: {} });
  const result = f.run(inboxArgs);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /INTAKE_ACCESS /);
  const rule = JSON.parse(readFileSync(f.allowFile, 'utf8'))[ID];
  assert.equal(rule.client, 'Oak Street Bakery');
  assert.equal(rule.companyId, 'company-fixture');
  assert.equal(rule.allowWrite, true); assert.equal(rule.allowPublish, false);
  assert.equal(rule.probeAllowed, false); assert.equal(rule.laneAskAi, true);
  assert.equal(rule.authorization.source, '01-da-implementare');
  assert.match(readFileSync(f.envFile, 'utf8'), new RegExp(`GHL_LOCATION_ID=${ID}`));
  assert.ok(f.calls().filter(call => call.host === 'backend.leadconnectorhq.com').every(call => call.method === 'GET'));
});

test('coda Drive: env esistente conservato, allowWrite riabilitato dal nuovo intake, ripetizione idempotente', t => {
  const f = fixture(t, { inbox: true, allow: { [ID]: { ...RULE, allowWrite: false } } });
  const before = readFileSync(f.envFile, 'utf8');
  assert.equal(f.run(inboxArgs).status, 0);
  const registered = readFileSync(f.allowFile, 'utf8');
  assert.equal(f.run(inboxArgs).status, 0);
  assert.equal(readFileSync(f.allowFile, 'utf8'), registered);
  assert.equal(readFileSync(f.envFile, 'utf8'), before);
});

for (const [label, options, pattern] of [
  ['membership assente', { actor: { ...ACTOR, roles: { ...ACTOR.roles, locationIds: [] } } }, /membership/],
  ['location 403', { responses: { [`/locations/${ID}`]: { status: 403, body: {} } } }, /403/],
  ['company diversa', { location: { ...LOCATION, companyId: 'altro' } }, /company/],
  ['actor errato', { actor: { ...ACTOR, email: 'altro@example.invalid' } }, /email/],
  ['intake altra location', { receipt: { locationId: OTHER } }, /intake/],
  ['origine intake assente', { receipt: { sourceStage: undefined } }, /intake/],
  ['fonte cambiata', { receipt: { markdownSha256: 'stale' } }, /Fonte intake cambiata/],
]) test(`coda Drive: ${label} non abilita scritture e non crea env`, t => {
  blocked(t, { inbox: true, allow: {}, env: null, ...options }, pattern, inboxArgs);
});

test('access-only: legge la location senza env o allowlist e senza scrivere file', t => {
  const f = fixture(t, { env: null, allow: null });
  const before = f.snapshot();
  const result = f.run(['--location-id', ID, '--slug', 'oak-street-bakery', '--access-only']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /LOCATION_ACCESS /);
  assert.deepEqual(f.snapshot(), before);
});

test('coda Drive: ricevuta storica accettata solo se il turno salvato prova lo stesso intake', t => {
  const f = fixture(t, { inbox: true, env: null, allow: {}, receipt: { sourceStage: undefined }, legacyTurn: {} });
  const result = f.run(inboxArgs);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(readFileSync(f.allowFile, 'utf8'))[ID].allowWrite, true);
  blocked(t, { inbox: true, env: null, allow: {}, receipt: { sourceStage: undefined }, legacyTurn: { intake: { locationId: OTHER } } }, /intake/, inboxArgs);
});
