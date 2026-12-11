// Precaricato con --import: sostituisce fetch per securetoken e per il backend GHL.
// SESSIONE_MODO=rinnovo risponde con un id_token nuovo, morto con invalid_grant, appeso non risponde.
import { appendFileSync } from 'node:fs';

export const jwt = (exp) => `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`;
const registra = (riga) => appendFileSync(process.env.SESSIONE_CHIAMATE, `${JSON.stringify({ pid: process.pid, ...riga })}\n`);

globalThis.fetch = async (url, options = {}) => {
  const host = new URL(String(url)).host;
  if (host === 'securetoken.googleapis.com') {
    registra({ chiamata: 'securetoken' });
    await new Promise((resolve) => setTimeout(resolve, process.env.SESSIONE_MODO === 'appeso' ? 600_000 : 600));
    if (process.env.SESSIONE_MODO === 'morto') {
      return new Response(JSON.stringify({ error: { message: 'invalid_grant' } }), { status: 400 });
    }
    return new Response(JSON.stringify({ id_token: jwt(Math.floor(Date.now() / 1000) + 3600), refresh_token: 'rt-new' }), { status: 200 });
  }
  registra({ chiamata: 'backend', token: options.headers?.['token-id'] ?? null });
  return new Response('{}', { status: 200 });
};
