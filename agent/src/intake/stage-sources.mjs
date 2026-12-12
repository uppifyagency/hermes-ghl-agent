import { mkdirSync, writeFileSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { assertIntakeSourceNames } from './client-intake.mjs';
import { convertToMarkdownSync, DOCUMENT_LIMITS } from './document-identity.mjs';
import { isIntakeCandidateName } from './source-names.mjs';
import { assertIntakeRegularSource, assertIntakePath } from './source-path.mjs';

/** Capture only the selected folder's bounded candidates, never a recursive copy.
 * read receives a byte budget; the transport must enforce it before returning.
 */
export function stageIntakeSources({ stage, folderName, entries, read }) {
  assertIntakePath(dirname(stage), stage);
  if (lstatSync(stage).isSymbolicLink() || !lstatSync(stage).isDirectory()) throw new Error('Staging intake non valido.');
  if (entries.length > DOCUMENT_LIMITS.files) throw new Error('Limite numero file staging superato.');
  const seen = new Set();
  let declared = 0;
  const candidates = entries.filter(({ rel }) => isIntakeCandidateName(rel));
  for (const { rel, size } of entries) {
    // Control names are excluded, but may not smuggle traversal or unbounded files.
    assertIntakeSourceNames({ folderName, fileName: isIntakeCandidateName(rel) ? rel : `${rel}/candidate` });
    if (seen.has(rel)) throw new Error('Percorso duplicato nello staging intake.');
    seen.add(rel);
    if (!Number.isSafeInteger(size) || size < 0 || size > DOCUMENT_LIMITS.source) throw new Error('Limite/dimensione file staging non valida.');
    declared += size;
  }
  if (declared > DOCUMENT_LIMITS.staging) throw new Error('Limite byte staging superato.');
  const sources = [], diagnostics = [], unknown = [], capturedFiles = [];
  let captured = 0;
  const started = Date.now();
  for (const entry of entries.filter(e => isIntakeCandidateName(e.rel) || e.rel === 'NOTE.md')) {
    if (Date.now() - started > 120_000) throw new Error('Limite tempo staging superato.');
    const maxBytes = Math.min(DOCUMENT_LIMITS.source, DOCUMENT_LIMITS.staging - captured);
    const bytes = read(entry.rel, { maxBytes });
    if (!Buffer.isBuffer(bytes) && !(bytes instanceof Uint8Array)) throw new Error('Lettura staging non binaria.');
    captured += bytes.length;
    if (bytes.length > maxBytes) throw new Error('Limite byte reali staging superato.');
    if (bytes.length !== entry.size) throw new Error('Dimensione sorgente cambiata durante lo staging intake.');
    let conversion, error;
    if (entry.rel !== 'NOTE.md') {
      try { conversion = convertToMarkdownSync(bytes, entry.rel); }
      catch (cause) { error = cause; }
    }
    if (error?.attachment) { diagnostics.push(`${entry.rel}: ${error.message}`); continue; }
    if (error) {
      if (error.format) sources.push({ originalFile: entry.rel, error });
      else unknown.push(`${entry.rel}: ${error.message}`);
      continue;
    }
    const sourceFile = join(stage, entry.rel);
    capturedFiles.push({ sourceFile, bytes });
    if (entry.rel !== 'NOTE.md') sources.push({ originalFile: entry.rel, sourceFile, conversion });
  }
  if (Date.now() - started > 120_000) throw new Error('Limite tempo staging superato.');
  if (sources.length > 1) throw Object.assign(new Error(`Più documenti sorgente (anche corrotti/cifrati): ${sources.map(s => s.originalFile).join(', ')}. Non scelgo fra fonti ambigue.`), { code: 'MULTIPLE_DOCUMENTS' });
  if (unknown.length) throw new Error(`File non classificabili: ${unknown.join('; ')}`);
  if (sources[0]?.error) throw sources[0].error;
  if (!sources.length) throw new Error(`Nessun documento leggibile fra ${candidates.length} candidati. ${diagnostics.join('; ')}`);
  const destinations = capturedFiles.map(({ sourceFile }) => sourceFile);
  if (destinations.some(path => destinations.some(parent => path !== parent && path.startsWith(`${parent}/`)))) {
    throw new Error('Percorsi staging in conflitto: un file è anche un antenato di un altro file.');
  }
  for (const { sourceFile } of capturedFiles) assertIntakePath(stage, sourceFile, { allowMissing: true });
  for (const { sourceFile, bytes } of capturedFiles) {
    assertIntakePath(stage, sourceFile, { allowMissing: true });
    mkdirSync(dirname(sourceFile), { recursive: true, mode: 0o700 });
    writeFileSync(sourceFile, bytes, { flag: 'wx', mode: 0o600 });
    assertIntakeRegularSource(stage, sourceFile);
  }
  return { ...sources[0], noteFile: join(stage, 'NOTE.md'), diagnostics };
}
