import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync, copyFileSync, renameSync, rmSync } from 'node:fs';
import { join, extname, resolve, relative, basename, dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { convertToMarkdownSync, readReceiptDocumentSync } from './document-identity.mjs';
import { readIntakeRegularSource, assertIntakePath } from './source-path.mjs';
import { assertIntakeSourceNames } from './client-intake.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const EXTENSIONS = new Set(['.docx', '.pdf', '.doc', '.txt', '.md', '.rtf', '.odt', '.html']);
const noSymlink = (root, target) => assertIntakePath(root, target, { allowMissing: true });

function writeAtomic(file, bytes) {
  const pending = `${file}.${randomUUID()}.pending`;
  let created = false;
  try {
    writeFileSync(pending, bytes, { flag: 'wx', mode: 0o600 }); created = true;
    // Replacing the directory entry also avoids writing through a destination hardlink.
    renameSync(pending, file);
  } finally { if (created) rmSync(pending, { force: true }); }
}

/** Un file locale che nessuna ricevuta attribuisce si sostituisce solo dopo averne riletto la copia. */
function setAside(root, directory, file) {
  const bytes = readIntakeRegularSource(directory, file);
  const aside = join(directory, 'revisioni', 'senza-ricevuta');
  const target = join(aside, `${sha(bytes).slice(0, 12)}-${basename(file)}`);
  noSymlink(root, target);
  mkdirSync(aside, { recursive: true, mode: 0o700 });
  if (!existsSync(target)) writeAtomic(target, bytes);
  if (!readIntakeRegularSource(aside, target).equals(bytes)) throw new Error(`Copia del documento locale senza ricevuta non provata: ${relative(root, file)}. Non sovrascrivo.`);
}

function setAsideList(root, directory) {
  const aside = join(directory, 'revisioni', 'senza-ricevuta');
  noSymlink(root, aside);
  if (!existsSync(aside)) return [];
  return readdirSync(aside).filter(name => !name.endsWith('.pending')).sort()
    .map(name => ({ file: relative(root, join(aside, name)), sha256: sha(readIntakeRegularSource(aside, join(aside, name))) }));
}

/** Only this locator understands old receipts. A suffix locates, bytes prove. */
export function readRetainedIntakeSource(root, receipt, directory = join(root, 'client-docs', receipt.slug)) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(receipt.slug)) throw new Error('Slug intake non valido.');
  assertIntakeSourceNames({ folderName: receipt.remoteFolder, fileName: receipt.originalFile });
  const extension = receipt.sourceExtension ?? extname(receipt.originalFile).toLowerCase();
  if (!EXTENSIONS.has(extension)) throw new Error('Formato/percorso sorgente intake non valido.');
  const sourceFile = join(directory, `documento-operativo${extension}`);
  const bytes = readIntakeRegularSource(directory, sourceFile);
  if (sha(bytes) !== receipt.sourceSha256) throw new Error('Fonte intake cambiata: hash sorgente diverso.');
  const conversion = readReceiptDocumentSync({ bytes, fileName: receipt.originalFile, intake: receipt });
  if (receipt.sourceFormat && (receipt.sourceFormat !== conversion.format || receipt.sourceExtension !== conversion.sourceExtension)
    || receipt.conversionPolicy && receipt.conversionPolicy !== conversion.conversionPolicy) throw new Error('Formato/policy sorgente intake incoerente.');
  return { sourceFile, bytes, ...conversion };
}

// Gli stessi byte possono tornare in una revisione successiva con una ricevuta diversa.
function revisionDirectory(root, directory, previous, intakeFile) {
  const base = join(directory, 'revisioni', previous.sourceSha256.slice(0, 12));
  const archived = join(base, 'intake.json');
  noSymlink(root, archived);
  const current = readIntakeRegularSource(dirname(intakeFile), intakeFile);
  return existsSync(archived) && !readIntakeRegularSource(base, archived).equals(current)
    ? base + '-' + sha(current).slice(0, 12) : base;
}

/** Prima di recuperare dalla copia di revisione, riprova fonte, Markdown e ricevuta originali. */
function retainedSource({ root, directory, previous, intakeFile }) {
  const targetDocument = join(directory, 'documento-operativo.md');
  const local = file => sha(readIntakeRegularSource(directory, file));
  try {
    const retained = readRetainedIntakeSource(root, previous);
    if (local(targetDocument) !== previous.markdownSha256) throw new Error('Fonte intake locale cambiata: hash markdown diverso.');
    return { ...retained, resumed: false };
  } catch (error) {
    const snapshot = revisionDirectory(root, directory, previous, intakeFile);
    try {
      const fromSnapshot = readRetainedIntakeSource(root, previous, snapshot);
      const proven = readIntakeRegularSource(snapshot, join(snapshot, 'intake.json')).equals(readIntakeRegularSource(dirname(intakeFile), intakeFile))
        && sha(readIntakeRegularSource(snapshot, join(snapshot, 'documento-operativo.md'))) === previous.markdownSha256;
      if (proven) return { ...fromSnapshot, sourceFile: join(directory, basename(fromSnapshot.sourceFile)), resumed: true };
    } catch { /* uno snapshot illeggibile non prova niente: resta l'errore della ricevuta */ }
    throw error;
  }
}

// This receipt records local provenance; live CRM identity is a separate gate.
export function prepareIntakeFiles({ root, receipt, sourceFile, documentFile, noteFile }) {
  root = resolve(root);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(receipt.slug)) throw new Error('Slug intake non valido.');
  assertIntakeSourceNames({ folderName: receipt.remoteFolder, fileName: receipt.originalFile });
  const bytes = readIntakeRegularSource(resolve(sourceFile, '..'), sourceFile);
  const markdownBytes = readIntakeRegularSource(resolve(documentFile, '..'), documentFile);
  const conversion = convertToMarkdownSync(bytes, receipt.originalFile);
  if (sha(bytes) !== receipt.sourceSha256 || sha(markdownBytes) !== receipt.markdownSha256
    || sha(conversion.markdown) !== receipt.markdownSha256) throw new Error('Fonte intake cambiata: sorgente, conversione e hash markdown non coincidono.');
  const directory = join(root, 'client-docs', receipt.slug);
  const artifactDirectory = join(root, 'artifacts', receipt.slug);
  const intakeFile = join(artifactDirectory, 'intake.json');
  const targetDocument = join(directory, 'documento-operativo.md');
  const targetNote = join(directory, 'NOTE.md');
  for (const target of [targetDocument, targetNote, intakeFile, ...[...EXTENSIONS].map(ext => join(directory, `documento-operativo${ext}`))]) noSymlink(root, target);
  const previous = existsSync(intakeFile) ? JSON.parse(readFileSync(intakeFile, 'utf8')) : null;
  if (previous && (previous.locationId !== receipt.locationId || previous.slug !== receipt.slug)) throw new Error('Collisione slug/intake esistente: location diversa.');
  const retained = previous ? retainedSource({ root, directory, previous, intakeFile }) : null;
  const markdownChanged = Boolean(previous && receipt.markdownSha256 !== previous.markdownSha256);
  const preserve = previous && !markdownChanged;
  const sourceExtension = preserve ? retained.sourceExtension : conversion.sourceExtension;
  const targetSource = join(directory, `documento-operativo${sourceExtension}`);
  const note = noteFile ?? join(resolve(sourceFile, '..'), 'NOTE.md');
  const hasNote = existsSync(note) || (() => { try { lstatSync(note); return true; } catch (e) { if (e.code !== 'ENOENT') throw e; return false; } })();
  const noteBytes = hasNote ? readIntakeRegularSource(resolve(note, '..'), note) : null;
  const incoming = new Map([[targetSource, preserve ? retained.bytes : bytes], [targetDocument, markdownBytes], ...(noteBytes ? [[targetNote, noteBytes]] : [])]);
  const provenByReceipt = new Set(retained && !retained.resumed ? [retained.sourceFile, targetDocument, targetNote] : []);
  // Una NOTE locale resta dov'e' quando la cartella non ne porta una e non e' una nuova run: la legge la consegna.
  const keptNote = !noteBytes && !receipt.intakeFolder;
  const unattributed = [...new Set([...[...EXTENSIONS].map(ext => join(directory, `documento-operativo${ext}`)), ...(keptNote ? [] : [targetNote])])]
    .filter(file => existsSync(file) && !provenByReceipt.has(file)
      && !(incoming.has(file) && readIntakeRegularSource(directory, file).equals(incoming.get(file))));
  for (const file of unattributed) setAside(root, directory, file);
  if (previous) {
    const folders = new Set([...(previous.remoteFolderHistory ?? []), previous.remoteFolder]);
    folders.delete(receipt.remoteFolder);
    if (folders.size) receipt.remoteFolderHistory = [...folders];
    receipt.revisions = previous.revisions ?? [];
  }
  if (markdownChanged) {
    const snapshot = revisionDirectory(root, directory, previous, intakeFile);
    noSymlink(root, snapshot);
    mkdirSync(snapshot, { recursive: true, mode: 0o700 });
    if (!retained.resumed) for (const file of new Set([retained.sourceFile, targetDocument, targetNote, intakeFile])) if (existsSync(file)) {
      const target = join(snapshot, file.split('/').pop()); noSymlink(root, target);
      if (existsSync(target) && sha(readFileSync(target)) !== sha(readFileSync(file))) throw new Error('Snapshot revisione già presente e diverso.');
      copyFileSync(file, target);
    }
    receipt.revisions = [...receipt.revisions, { previousSourceSha256: previous.sourceSha256,
      previousMarkdownSha256: previous.markdownSha256, snapshotDirectory: relative(root, snapshot), at: receipt.at ?? new Date().toISOString() }];
  }
  const proven = preserve ? retained : conversion;
  Object.assign(receipt, { sourceSha256: preserve ? previous.sourceSha256 : conversion.sourceSha256,
    sourceFormat: proven.format, sourceExtension, conversionPolicy: proven.conversionPolicy });
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  mkdirSync(artifactDirectory, { recursive: true, mode: 0o700 });
  if (!preserve || retained.resumed || retained.sourceFile !== targetSource) writeAtomic(targetSource, preserve ? retained.bytes : bytes);
  writeAtomic(targetDocument, markdownBytes);
  if (noteBytes) writeAtomic(targetNote, noteBytes);
  if (receipt.intakeFolder && !hasNote) rmSync(targetNote, { force: true });
  if (retained && retained.sourceFile !== targetSource && retained.sourceFile !== targetDocument) rmSync(retained.sourceFile, { force: true });
  // L'autore legge la cartella: un documento di origine ignota non resta accanto alla fonte nuova.
  for (const file of unattributed) if (!incoming.has(file)) rmSync(file, { force: true });
  const setAsideFiles = setAsideList(root, directory);
  if (setAsideFiles.length) receipt.senzaRicevuta = setAsideFiles;
  writeAtomic(intakeFile, JSON.stringify(receipt, null, 2) + '\n');
  return { sourceFile: targetSource, documentFile: targetDocument, intakeFile, revised: markdownChanged,
    unattributed: setAsideFiles.map(entry => entry.file) };
}
