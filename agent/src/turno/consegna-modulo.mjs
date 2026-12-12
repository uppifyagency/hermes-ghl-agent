import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { writeArtifactBytes } from '@hermes-ghl-agent/engine';

const sha256 = value => createHash('sha256').update(value).digest('hex');

// Un PDF compilato resta la stessa copia Drive. Le consegne storiche non hanno questa ricevuta.
export function verificaModuloConsegnato(t, files) {
  const nome = t.fasi.consegna?.moduloRevisione;
  if (!nome) return null;
  const ricevuta = t.moduliRevisione?.[nome];
  if (!ricevuta) return false;
  const trovati = files.filter(f => f.Name === ricevuta.nome);
  return trovati.length === 1 && !trovati[0].IsDir && trovati[0].ID === ricevuta.id;
}

export function cercaModulo(files, nome) {
  const trovati = files.filter(f => f.Name === nome);
  if (!trovati.length) return null;
  if (trovati.length !== 1 || trovati[0].IsDir || !trovati[0].ID) throw new Error(`Modulo PDF ambiguo su Drive: ${nome}`);
  return trovati[0].ID;
}

// La prima lettura prova i byte del modulo vuoto. Dopo la consegna il revisore può salvare le sue risposte.
export async function consegnaModulo({ t, dir, cartella, rclone, chiaveConsegna }) {
  // La risoluzione tardiva del destinatario completa il DM della stessa consegna.
  const nome = `modulo-revisione.run-${t.run}-${sha256(chiaveConsegna).slice(0, 12)}.pdf`;
  const lista = () => JSON.parse(rclone(['lsjson', cartella]));
  const precedente = t.moduliRevisione?.[nome];
  let id = cercaModulo(lista(), nome);
  if (precedente) {
    if (!id || id !== precedente.id) throw new Error(`Modulo PDF già consegnato assente o sostituito: ${nome}`);
    return precedente;
  }

  const { generaModuloPdf } = await import('./modulo-pdf.mjs');
  const bytes = await generaModuloPdf({ cliente: t.cliente || t.slug, run: t.run, reviewFileId: t.reviewFileId });
  const hash = sha256(bytes);
  if (!id) {
    const file = join(dir, nome);
    writeArtifactBytes(file, bytes);
    rclone(['copyto', file, cartella + nome, '--ignore-existing']);
    id = cercaModulo(lista(), nome);
  }
  if (!id || sha256(rclone(['cat', cartella + nome], { encoding: 'buffer' })) !== hash) {
    throw new Error(`Rilettura del modulo PDF vuoto fallita: ${nome}`);
  }
  const ricevuta = { nome, id, sha256: hash };
  (t.moduliRevisione ??= {})[nome] = ricevuta;
  return ricevuta;
}
