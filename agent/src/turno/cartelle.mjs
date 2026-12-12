// Quale cartella di 01-da-implementare/ lavorare, da `rclone lsjson -R --files-only`.
//
// Pura: nessun I/O, l'ora arriva da fuori. Pronta quando il file piu' recente e' fermo
// da 10 minuti.
// I file che scriviamo noi (BLOCCATO.md, la consegna) non contano: senza, ogni nostro
// referto rimetterebbe la cartella "in caricamento" per dieci minuti.
import { createHash } from 'node:crypto';
import { isIntakeCandidateName, isModuloRevisione } from '../intake/source-names.mjs';

export const PRONTA_DOPO_MS = 10 * 60 * 1000;
const NOSTRI = /^(BLOCCATO\.md|(?:delivery|review)\.run-[A-Za-z0-9_-]+\.md)$/;
const NON_PROCESSARE = 'NON_PROCESSARE.md';
const isSorgente = (name) => !name.startsWith('~$') && isIntakeCandidateName(name);

export function cartelle(files, now = Date.now()) {
  const perCartella = new Map();
  for (const f of files) {
    if (f.IsDir || !f.Path?.includes('/')) continue;
    const [top, ...resto] = f.Path.split('/');
    const rel = resto.join('/');
    if (!perCartella.has(top)) perCartella.set(top, { files: [], esclusa: false });
    const cartella = perCartella.get(top);
    if (rel === NON_PROCESSARE) {
      cartella.esclusa = true;
      continue;
    }
    if (NOSTRI.test(rel) || isModuloRevisione(rel)) continue;
    cartella.files.push({ rel, size: f.Size ?? 0, modTime: f.ModTime ?? '', mime: f.MimeType ?? null });
  }
  return [...perCartella.entries()].map(([nome, { files: fs, esclusa }]) => {
    const newest = Math.max(0, ...fs.map((f) => Date.parse(f.modTime) || 0));
    const documenti = fs.filter((f) => isSorgente(f.rel.split('/').pop())).map((f) => f.rel).sort();
    const stato = esclusa ? 'esclusa'
      : now - newest < PRONTA_DOPO_MS ? 'in-caricamento'
      : documenti.length === 0 ? 'senza-documento'
      : 'pronta';
    const impronta = createHash('sha256')
      .update(JSON.stringify([nome, fs.map((f) => [f.rel, f.size, f.modTime]).sort()]))
      .digest('hex');
    return { nome, stato, newest, documenti, entries: fs, file: fs.map((f) => f.rel).sort(), impronta };
  }).sort((a, b) => a.newest - b.newest || a.nome.localeCompare(b.nome));
}

/**
 * La prima cartella da lavorare: la piu' vecchia fra quelle che non sono in caricamento
 * e non sono gia' state segnalate con la stessa impronta. Una cartella bloccata non deve
 * fermare le altre: senza `segnalate`, la piu' vecchia rotta verrebbe ripresa a ogni tick.
 */
export function prossima(lista, segnalate = new Set()) {
  return lista.find((c) => c.stato !== 'in-caricamento' && c.stato !== 'esclusa' && !segnalate.has(c.impronta)) ?? null;
}

/**
 * Le impronte delle cartelle gia' segnalate in `segnalate.json`, dove la chiave e' l'impronta.
 * Un blocco dopo l'identificazione porta `cliente` e `config`, e vale finche' l'env e la voce
 * di allowlist del cliente restano quelle: `configCliente(cliente)` ne da' l'impronta.
 * Una chiave `impronta:<config>` e' la forma precedente, con la config nella chiave.
 */
export const impronteSegnalate = (segnalate, configCliente, now = Date.now(), inbox = []) => new Set(Object.entries(segnalate)
  .map(([chiave, { cliente, config, riprovaDopo, titolo, discoveryVersion }]) => {
    const [impronta, configChiave] = chiave.split(':');
    return { impronta, cliente, config: config ?? configChiave, riprovaDopo, titolo, discoveryVersion };
  })
  // Only an old extension-only absence diagnosis becomes obsolete. Identity and
  // ownership blocks keep their exact fingerprints. New byte diagnoses stay held.
  .filter(({ impronta, titolo, discoveryVersion }) => !(titolo === 'nessun documento' && !discoveryVersion
    && inbox.some(c => c.impronta === impronta && c.documenti.some(name => !/\.(?:docx|pdf|doc|txt|md)$/i.test(name)))))
  // Un blocco transitorio (ATTESE intake_transitorio) torna eleggibile al suo ritento.
  .filter(({ riprovaDopo }) => !riprovaDopo || now < Date.parse(riprovaDopo))
  .filter(({ cliente, config }) => !cliente || config === configCliente(cliente))
  .map(({ impronta }) => impronta));
