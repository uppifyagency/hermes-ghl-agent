import { lstatSync, realpathSync, openSync, fstatSync, readSync, closeSync, constants } from 'node:fs';
import { resolve, join, relative, parse, isAbsolute } from 'node:path';
import { assertIntakeSourceNames } from './client-intake.mjs';
import { DOCUMENT_LIMITS } from './document-containers.mjs';

export function assertIntakePath(stage, source, { allowMissing = false } = {}) {
  const root = resolve(stage), target = resolve(source);
  const rel = relative(root, target);
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) throw new Error('Sorgente fuori dallo staging intake.');
  let current = parse(target).root;
  const parts = target.slice(current.length).split('/');
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    let stat;
    try { stat = lstatSync(current); }
    catch (error) { if (allowMissing && error.code === 'ENOENT') break; throw error; }
    if (stat.isSymbolicLink()) throw new Error('Symlink sorgente intake non ammesso.');
    if (index < parts.length - 1 && !stat.isDirectory()) throw new Error('Directory sorgente intake non valida.');
  }
  if (!lstatSync(root).isDirectory()) throw new Error('Staging intake non valido: directory reale richiesta.');
}

export function assertIntakeRegularSource(stage, source) {
  const root = resolve(stage), target = resolve(source);
  assertIntakePath(root, target);
  if (!lstatSync(target).isFile()) throw new Error('Sorgente intake non è un file regolare.');
  const realRelative = relative(realpathSync(root), realpathSync(target));
  if (realRelative === '..' || realRelative.startsWith('../') || isAbsolute(realRelative)) throw new Error('Sorgente fuori dallo staging intake.');
}

export function readIntakeRegularSource(stage, source) {
  assertIntakeRegularSource(stage, source);
  const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (stat.size > DOCUMENT_LIMITS.source) throw new Error('Limite byte sorgente intake superato.');
    if (!stat.isFile()) throw new Error('Sorgente intake non è un file regolare.');
    // A growing regular file must not bypass the fstat byte limit.
    const bytes = Buffer.alloc(Math.min(stat.size + 1, DOCUMENT_LIMITS.source + 1));
    let offset = 0, n;
    while (offset < bytes.length && (n = readSync(fd, bytes, offset, bytes.length - offset, null))) offset += n;
    if (offset !== stat.size) throw new Error('Sorgente intake cambiata durante la lettura.');
    return bytes.subarray(0, offset);
  } finally { closeSync(fd); }
}

export function validateIntakeSource({ stage, folderName, fileName }) {
  assertIntakeSourceNames({ folderName, fileName });
  const root = resolve(stage);
  if (lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) throw new Error('Staging intake non valido: directory reale richiesta.');
  const source = join(root, fileName);
  assertIntakeRegularSource(root, source);
  return { sourceFile: source, originalFile: fileName, remoteFolder: folderName };
}
