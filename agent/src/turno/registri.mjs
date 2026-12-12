// Registri del turno (segnalate, avvisi): un file per voce.
//
// Ogni voce e' un fatto di una cartella o di un avviso, scritto da chi la lavora. Con un
// file solo due worker che bloccano due cartelle diverse si perdevano la voce l'uno
// dell'altro (lettura, modifica, riscrittura). Il vecchio file unico resta in lettura:
// le voci scritte prima del deploy valgono ancora, e lo riscrive solo `togliVoci`.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from '@hermes-ghl-agent/engine';

const nomeVoce = (chiave) => `${createHash('sha256').update(chiave).digest('hex')}.json`;
const leggiJson = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

/** { chiave: valore } dal vecchio file unico e dalla cartella; la cartella vince. */
export function leggiRegistro(cartella, vecchio) {
  const voci = { ...(existsSync(vecchio) ? leggiJson(vecchio) ?? {} : {}) };
  for (const nome of existsSync(cartella) ? readdirSync(cartella) : []) {
    if (!/^[0-9a-f]{64}\.json$/.test(nome)) continue;
    const voce = leggiJson(join(cartella, nome));
    if (!voce || typeof voce.chiave !== 'string') continue;
    const { chiave, ...valore } = voce;
    voci[chiave] = valore;
  }
  return voci;
}

export function leggiVoce(cartella, vecchio, chiave) {
  const voce = leggiJson(join(cartella, nomeVoce(chiave)));
  if (voce) { const { chiave: _chiave, ...valore } = voce; return valore; }
  return (existsSync(vecchio) ? leggiJson(vecchio) ?? {} : {})[chiave] ?? null;
}

export function scriviVoce(cartella, chiave, valore) {
  writeJsonAtomic(join(cartella, nomeVoce(chiave)), { chiave, ...valore });
}

/** Toglie le voci che soddisfano `scarta(valore, chiave)`, nella cartella e nel vecchio file. */
export function togliVoci(cartella, vecchio, scarta) {
  const tolte = [];
  for (const [chiave, valore] of Object.entries(leggiRegistro(cartella, vecchio))) {
    if (!scarta(valore, chiave)) continue;
    rmSync(join(cartella, nomeVoce(chiave)), { force: true });
    tolte.push(chiave);
  }
  const unico = existsSync(vecchio) ? leggiJson(vecchio) : null;
  if (unico && tolte.some((chiave) => chiave in unico)) {
    for (const chiave of tolte) delete unico[chiave];
    writeJsonAtomic(vecchio, unico);
  }
  return tolte;
}
