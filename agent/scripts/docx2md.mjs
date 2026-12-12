// documento-operativo.* -> markdown leggibile dal modello.
//
// Il turno usa la stessa tabella di conversione per creare il documento locale e per
// provare il contenuto riscaricato da Drive. Questo CLI resta volutamente sottile:
// non prende --client perché viene usato prima dell'autorizzazione della location.
//
//   node agent/scripts/docx2md.mjs <documento> <out.md>
// DOCX, PDF, DOC, testo/Markdown, RTF, ODT e HTML: il suffisso non decide il parser.
import { existsSync, lstatSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { convertToMarkdownSync } from '../src/intake/document-identity.mjs';
import { assertIntakeRegularSource, assertIntakePath, readIntakeRegularSource } from '../src/intake/source-path.mjs';

const [ingresso, uscita] = process.argv.slice(2);
if (!ingresso || !uscita) {
  console.error('uso: node agent/scripts/docx2md.mjs <documento> <out.md>');
  process.exit(2);
}
if (!existsSync(ingresso)) {
  console.error(`✗ non esiste: ${ingresso}`);
  process.exit(2);
}

let conversione;
try {
  const input = resolve(ingresso), output = resolve(uscita);
  assertIntakeRegularSource(dirname(input), input);
  assertIntakePath(dirname(output), output, { allowMissing: true });
  if (existsSync(output)) {
    assertIntakeRegularSource(dirname(output), output);
    const source = lstatSync(input), destination = lstatSync(output);
    if (source.dev === destination.dev && source.ino === destination.ino) throw new Error('Input e output coincidono (anche hardlink).');
  }
  if (input === output) throw new Error('Input e output coincidono.');
  conversione = convertToMarkdownSync(readIntakeRegularSource(dirname(input), input), ingresso);
  // Exclusive creation also refuses dangling symlinks and concurrent replacement.
  writeFileSync(output, conversione.markdown, { flag: 'wx', mode: 0o600 });
} catch (error) {
  console.error(`✗ conversione fallita: ${error.message}`);
  process.exit(1);
}

const { markdown, warnings } = conversione;
console.log(`✓ ${uscita} — ${markdown.trimEnd().length} caratteri, ${markdown.split('\n').length} righe`);
// Le immagini scartate e gli stili non mappati non sono errori, ma vanno detti: un
// documento che porta le tabelle come immagini si converte "bene" e perde tutto.
if (warnings.length) console.log(`⚠ ${warnings.length} avvisi di conversione (stili o immagini non mappati)`);
