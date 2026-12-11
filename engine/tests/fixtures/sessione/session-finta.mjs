// Prende il posto di src/ghl/session.mjs nella radice di prova: un login che dura
// abbastanza da sovrapporsi a un secondo processo, e lascia una sessione fresca.
import { appendFileSync, writeFileSync } from 'node:fs';
import { SESSION_FILE } from './client.mjs';

export async function captureSession() {
  appendFileSync(process.env.SESSIONE_CHIAMATE, `${JSON.stringify({ pid: process.pid, chiamata: 'login' })}\n`);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  if (process.env.SESSIONE_LOGIN === 'ko') throw new Error('login non completato entro il timeout.');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const store = { 'token-id': `h.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.s`, refreshToken: 'rt-in', apiKey: 'chiave' };
  writeFileSync(SESSION_FILE, `${JSON.stringify(store)}\n`, { mode: 0o600 });
  return store;
}
