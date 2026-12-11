// Il rinnovo del claim vero (rinnovaClaim di src/ghl/session.mjs) con browser, profilo e Firebase finti:
// parte 250 ms dopo il via, mentre il refresh dell'altro worker aspetta securetoken.
import { mock } from 'node:test';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const modulo = (p) => pathToFileURL(join(process.env.SESSIONE_RADICE, p)).href;
const jwt = (payload) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;
const exp = Math.floor(Date.now() / 1000) + 3600;
const pagina = { goto: async () => {}, waitForTimeout: async () => {} };
const contesto = { pages: () => [pagina], close: async () => {}, cookies: async () => [{ name: 'custom-firebase-token', value: jwt({ exp }) }] };
mock.module(import.meta.resolve('playwright'), { namedExports: { chromium: { launchPersistentContext: async () => contesto } } });
mock.module(modulo('src/ghl/profilo-login.mjs'), { namedExports: {
  PROFILO_LOGIN: join(process.env.SESSIONE_RADICE, 'profilo'), PROFILO_OCCUPATO: 'PROFILO_OCCUPATO',
  erroreProfiloOccupato: (m) => new Error(m), prendiProfilo: async () => ({ preso: true, rilascia() {} }) } });
const altro = globalThis.fetch;
globalThis.fetch = async (url, options) => (new URL(String(url)).host === 'identitytoolkit.googleapis.com'
  ? new Response(JSON.stringify({ idToken: jwt({ exp, locations: ['nuova'] }), refreshToken: 'rt-claim', localId: 'u', expiresIn: '3600' }))
  : altro(url, options));
const { rinnovaClaim } = await import(modulo('src/ghl/session.mjs'));
await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(process.env.SESSIONE_VIA) + 250 - Date.now())));
await rinnovaClaim();
console.log('CLAIM_RINNOVATO');
