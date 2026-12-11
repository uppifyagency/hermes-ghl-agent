// Due worker con la stessa sessione scaduta: un solo rinnovo, un solo login, una riga di log.
//
// La sessione e' condivisa da tutti i clienti. Con due worker in parallelo un rinnovo doppio
// brucia la quota al minuto di Google, e un login doppio brucia due codici OTP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const PROJECT = resolve(import.meta.dirname, '..');
const FIXTURE = join(PROJECT, 'tests', 'fixtures', 'sessione');
const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
const righe = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((r) => JSON.parse(r)) : []);

function radice(t, { scadenza, sessioneVera = false }) {
  mkdirSync(join(PROJECT, 'artifacts'), { recursive: true });
  const root = mkdtempSync(join(PROJECT, 'artifacts', '_sessione-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(PROJECT, 'src'), join(root, 'src'), { recursive: true });
  if (!sessioneVera) cpSync(join(FIXTURE, 'session-finta.mjs'), join(root, 'src', 'ghl', 'session.mjs'));
  writeFileSync(join(root, '.ghl-session.json'), JSON.stringify({ 'token-id': jwt(scadenza), refreshToken: 'rt-old', apiKey: 'chiave' }));
  return root;
}

function worker(root, { cliente, modo, via, extra = {}, script = 'figlio.mjs', flag = [] }) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GHL_')));
  Object.assign(env, {
    GHL_CLIENT: cliente, GHL_LOCATION_ID: 'aBcDeFgHiJkLmNoPqRsT', GHL_COMPANY_ID: 'company-fixture', GHL_USER_ID: 'actor-fixture',
    GHL_EXPECTED_USER_EMAIL: 'agent@example.com', GHL_EXPECTED_USER_ROLE: 'admin', GHL_CRON_OWNER: `owner-${cliente}`,
    SESSIONE_RADICE: root, SESSIONE_MODO: modo, SESSIONE_VIA: String(via), SESSIONE_CHIAMATE: join(root, 'chiamate.jsonl'), ...extra,
  });
  const figlio = spawn(process.execPath, [...flag, '--import', pathToFileURL(join(FIXTURE, 'fetch-finto.mjs')).href, join(FIXTURE, script)],
    { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  figlio.stdout.on('data', (d) => { output += d; });
  figlio.stderr.on('data', (d) => { output += d; });
  const fine = new Promise((done) => figlio.on('close', (code) => done({ code, output })));
  fine.figlio = figlio;
  return fine;
}

async function dueWorker(root, modo) {
  const via = Date.now() + 1500;
  const esiti = await Promise.all(['cliente-a', 'cliente-b'].map((cliente) => worker(root, { cliente, modo, via })));
  for (const e of esiti) assert.match(e.output, /LETTURA_OK/, e.output);
  const chiamate = righe(join(root, 'chiamate.jsonl'));
  const sessione = JSON.parse(readFileSync(join(root, '.ghl-session.json'), 'utf8'))['token-id'];
  return { chiamate, sessione, log: righe(join(root, 'artifacts', 'session-refresh.log')) };
}

test('token scaduto in due worker: un solo rinnovo, entrambi usano il token nuovo, una riga di log', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) - 60 });
  const { chiamate, sessione, log } = await dueWorker(root, 'rinnovo');
  assert.equal(chiamate.filter((c) => c.chiamata === 'securetoken').length, 1, JSON.stringify(chiamate));
  const usati = chiamate.filter((c) => c.chiamata === 'backend').map((c) => c.token);
  assert.deepEqual(usati, [sessione, sessione]);
  assert.equal(log.length, 1, JSON.stringify(log));
  assert.equal(log[0].evento, 'refresh');
  assert.ok(['cliente-a', 'cliente-b'].includes(log[0].client));
  assert.equal(log[0].owner, `owner-${log[0].client}`);
});

test('refresh token morto in due worker: un solo login, nessun secondo rinnovo, una riga di log', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) - 60 });
  const { chiamate, sessione, log } = await dueWorker(root, 'morto');
  assert.equal(chiamate.filter((c) => c.chiamata === 'login').length, 1, JSON.stringify(chiamate));
  assert.equal(chiamate.filter((c) => c.chiamata === 'securetoken').length, 1, JSON.stringify(chiamate));
  assert.deepEqual(chiamate.filter((c) => c.chiamata === 'backend').map((c) => c.token), [sessione, sessione]);
  assert.deepEqual(log.map((r) => r.evento), ['login']);
});

test('token ancora valido: nessun rinnovo e nessuna riga di log', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) + 3600 });
  const { chiamate, log } = await dueWorker(root, 'rinnovo');
  assert.equal(chiamate.filter((c) => c.chiamata !== 'backend').length, 0);
  assert.deepEqual(log, []);
});

test('login fallito: il secondo worker non tenta un altro login e non brucia un secondo codice', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) - 60 });
  const via = Date.now() + 1500;
  const esiti = await Promise.all(['cliente-a', 'cliente-b'].map((cliente) => worker(root, { cliente, modo: 'morto', via, extra: { SESSIONE_LOGIN: 'ko' } })));
  for (const e of esiti) assert.notEqual(e.code, 0, e.output);
  const chiamate = righe(join(root, 'chiamate.jsonl'));
  assert.equal(chiamate.filter((c) => c.chiamata === 'login').length, 1, JSON.stringify(chiamate));
  assert.match(esiti.map((e) => e.output).join('\n'), /login autonomo gia' fallito/);
  assert.deepEqual(righe(join(root, 'artifacts', 'session-refresh.log')), []);
});

test('chi rinnova muore col lock in mano: chi aspetta lo riprende subito, non dopo tre minuti', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) - 60 });
  const chiamate = join(root, 'chiamate.jsonl');
  const appeso = worker(root, { cliente: 'cliente-a', modo: 'appeso', via: Date.now() });
  while (!righe(chiamate).some((c) => c.chiamata === 'securetoken')) await new Promise((r) => setTimeout(r, 50));
  appeso.figlio.kill('SIGKILL');
  await appeso;
  const partenza = Date.now();
  const secondo = await worker(root, { cliente: 'cliente-b', modo: 'rinnovo', via: Date.now() });
  assert.match(secondo.output, /LETTURA_OK/, secondo.output);
  assert.ok(Date.now() - partenza < 10_000, `ripresa in ${Date.now() - partenza} ms`);
  assert.deepEqual(righe(join(root, 'artifacts', 'session-refresh.log')).map((r) => r.client), ['cliente-b']);
});

test('rinnovo del claim mentre un refresh e\' in volo: la sessione col claim nuovo resta sul disco', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) - 60, sessioneVera: true });
  const via = Date.now() + 1500;
  const [refresh, claim] = await Promise.all([
    worker(root, { cliente: 'cliente-a', modo: 'rinnovo', via }),
    worker(root, { cliente: 'cliente-b', modo: 'rinnovo', via, script: 'claim.mjs', flag: ['--experimental-test-module-mocks'] }),
  ]);
  assert.match(refresh.output, /LETTURA_OK/, refresh.output);
  assert.match(claim.output, /CLAIM_RINNOVATO/, claim.output);
  assert.equal(JSON.parse(readFileSync(join(root, '.ghl-session.json'), 'utf8')).refreshToken, 'rt-claim');
});

test('login fallito da piu\' di mezz\'ora con lo stesso refresh token: nessun altro login, nessun altro codice', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) - 60 });
  writeFileSync(join(root, '.ghl-session.json.login-failed'), JSON.stringify({ at: new Date(Date.now() - 31 * 60_000).toISOString(), pid: 1,
    refreshSha256: createHash('sha256').update('rt-old').digest('hex') }));
  const esito = await worker(root, { cliente: 'cliente-a', modo: 'morto', via: Date.now(), extra: { SESSIONE_LOGIN: 'ko' } });
  assert.notEqual(esito.code, 0, esito.output);
  assert.match(esito.output, /login autonomo gia' fallito/);
  assert.equal(righe(join(root, 'chiamate.jsonl')).filter((c) => c.chiamata === 'login').length, 0);
});

test('una sessione con un altro refresh token rende muto il marcatore: il login riparte', async (t) => {
  const root = radice(t, { scadenza: Math.floor(Date.now() / 1000) - 60 });
  writeFileSync(join(root, '.ghl-session.json.login-failed'), JSON.stringify({ at: new Date().toISOString(), pid: 1,
    refreshSha256: createHash('sha256').update('rt-di-prima').digest('hex') }));
  const esito = await worker(root, { cliente: 'cliente-a', modo: 'morto', via: Date.now() });
  assert.match(esito.output, /LETTURA_OK/, esito.output);
  assert.equal(righe(join(root, 'chiamate.jsonl')).filter((c) => c.chiamata === 'login').length, 1);
});
