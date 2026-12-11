// Il marcatore `<sessione>.login-failed` di un login autonomo fallito (client.mjs, riprendiSessione).
// Sta fuori da client.mjs perche' il worker del turno lo legge senza un cliente: client.mjs vuole GHL_LOCATION_ID.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const improntaRefresh = (s) => createHash('sha256').update(String(s.refreshToken ?? '')).digest('hex');

/** I login falliti che fermano ancora una sessione in `root`: il marcatore porta l'impronta del refresh token sul disco. */
export function loginFermi(root) {
  let nomi = [];
  try { nomi = readdirSync(root).filter((f) => /^\.ghl-session.*\.json\.login-failed$/.test(f)); } catch { /* radice illeggibile */ }
  return nomi.flatMap((nome) => {
    const file = nome.slice(0, -'.login-failed'.length);
    try {
      const fallito = JSON.parse(readFileSync(join(root, nome), 'utf8'));
      return fallito.refreshSha256 === improntaRefresh(JSON.parse(readFileSync(join(root, file), 'utf8'))) ? [{ ...fallito, file }] : [];
    } catch { return []; }
  });
}
