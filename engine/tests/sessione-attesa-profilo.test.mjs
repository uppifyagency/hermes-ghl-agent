// captureSession con il profilo di login tenuto da un altro processo: una sola attesa, poi
// PROFILO_OCCUPATO. Prima erano due di fila, 120 s per il token dell'app e 180 s per il login.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const moduleUrl = (path) => JSON.stringify(new URL(path, import.meta.url).href);

test('profilo occupato: captureSession lo aspetta una volta sola e non apre il login', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'sessione-attesa-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sessionFile = join(dir, 'sessione.json');
  writeFileSync(sessionFile, JSON.stringify({ apiKey: 'chiave', 'token-id': 'x', refreshToken: 'rt' }));
  const script = `
    import { mock } from 'node:test';
    const attese = [];
    mock.module(import.meta.resolve('playwright'), { namedExports: { chromium: { launchPersistentContext: async () => { throw new Error('browser aperto col profilo occupato'); } } } });
    mock.module(${moduleUrl('../src/ghl/client.mjs')}, { namedExports: {
      ROOT: ${JSON.stringify(dir)}, SESSION_FILE: ${JSON.stringify(sessionFile)}, LOCATION: 'local', isMain: () => false, conLockSessione: async (lavoro) => lavoro() } });
    mock.module(${moduleUrl('../src/ghl/otp-mail.mjs')}, { namedExports: { attendiCodice: async () => { throw new Error('codice chiesto col profilo occupato'); } } });
    mock.module(${moduleUrl('../src/ghl/profilo-login.mjs')}, { namedExports: {
      PROFILO_LOGIN: ${JSON.stringify(join(dir, 'profilo'))}, PROFILO_OCCUPATO: 'PROFILO_OCCUPATO',
      erroreProfiloOccupato: (m) => Object.assign(new Error('PROFILO_OCCUPATO: ' + m), { code: 'PROFILO_OCCUPATO', transitorio: true }),
      prendiProfilo: async (_profilo, { scopo, entroMs }) => { attese.push({ scopo, entroMs }); return { preso: false, atteso: true, messaggio: 'profilo occupato, tenuto da: 4242 askai' }; } } });
    const scrivi = console.log; console.log = () => {};
    const { captureSession } = await import(${moduleUrl('../src/ghl/session.mjs')});
    const errore = await captureSession().then(() => null, (e) => e);
    scrivi(JSON.stringify({ attese, code: errore?.code ?? null, transitorio: errore?.transitorio ?? null }));
  `;
  const env = { ...process.env, GHL_EMAIL: 'agent@example.com', GHL_PASSWORD: 'x', GHL_CHROME_PROFILE: join(dir, 'chrome-assente') };
  const r = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url).pathname, env, encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  const esito = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.deepEqual({ code: esito.code, transitorio: esito.transitorio }, { code: 'PROFILO_OCCUPATO', transitorio: true });
  assert.equal(esito.attese.length, 1, JSON.stringify(esito.attese));
  assert.ok(esito.attese[0].entroMs <= 180_000);
});
