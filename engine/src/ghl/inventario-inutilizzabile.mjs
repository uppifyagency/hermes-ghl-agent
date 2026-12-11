// Il contratto fra discover e il turno. Un inventario che i dati della location rendono
// inutilizzabile non cambia ritentando: discover lo dichiara con una riga su stdout, e il turno
// lo blocca in attesa di una persona invece di ritentarlo per 24 ore come sessione o rete.
// Modulo senza dipendenze: il turno lo importa senza caricare l'ambiente di un cliente.

export const MARCATORE_INUTILIZZABILE = 'INVENTARIO_INUTILIZZABILE';

export class InventarioInutilizzabile extends Error {
  /** @param {string} collezione @param {string} motivo @param {{id?: string, name?: string, model?: string}[]} voci */
  constructor(collezione, motivo, voci = []) {
    super(`${motivo}, mi fermo`);
    Object.assign(this, { collezione, motivo, voci });
  }
}

/** Le chiavi di una voce che servono a chi la corregge su GHL. */
export const voce = (x) => ({ id: x?.id, name: x?.name, model: x?.model });

export const rigaMarcatore = (e) =>
  `${MARCATORE_INUTILIZZABILE} ${JSON.stringify({ collezione: e.collezione, motivo: e.motivo, voci: e.voci })}`;

/**
 * La causa dichiarata da discover, o null. Conta solo con un'uscita in errore, e vale l'ultima
 * riga; un marcatore illeggibile e' null, e il turno ricade sul blocco transitorio.
 */
export function leggiInutilizzabile({ code, testo }) {
  if (code === 0) return null;
  const righe = [...String(testo ?? '').matchAll(new RegExp(`^${MARCATORE_INUTILIZZABILE} (.+)$`, 'gm'))];
  if (!righe.length) return null;
  let dato;
  try { dato = JSON.parse(righe.at(-1)[1]); } catch { return null; }
  if (!dato || typeof dato !== 'object' || typeof dato.motivo !== 'string' || !dato.motivo.trim()) return null;
  return { collezione: String(dato.collezione ?? ''), motivo: dato.motivo, voci: Array.isArray(dato.voci) ? dato.voci : [] };
}

export const descriviVoce = (v) =>
  `${v?.model ? `${v.model} ` : ''}"${v?.name ?? '(senza nome)'}" (id ${v?.id ?? 'assente'})`;
