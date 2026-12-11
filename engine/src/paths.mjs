import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';

export const CLIENT_SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function assertClientSlug(value) {
  const slug = String(value ?? '');
  if (!CLIENT_SLUG_RE.test(slug)) {
    throw new Error(`client slug non valido: ${slug || '(vuoto)'}`);
  }
  return slug;
}

function inside(root, file) {
  const rel = relative(resolve(root), resolve(file));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function nearestExisting(file) {
  let current = resolve(file);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return current;
}

function assertRealContainment(root, candidate, label) {
  const realRoot = realpathSync(root);
  const existing = nearestExisting(candidate);
  const realExisting = realpathSync(existing);
  if (!inside(realRoot, realExisting)) {
    throw new Error(`${label} punta fuori dalla radice tramite symlink`);
  }
  if (existsSync(candidate)) {
    const realCandidate = realpathSync(candidate);
    if (!inside(realRoot, realCandidate)) {
      throw new Error(`${label} punta fuori dalla radice tramite symlink`);
    }
  }
}

export function resolveRepoPath(root, input, label, { mustExist = true } = {}) {
  if (typeof input !== 'string' || !input.trim() || isAbsolute(input)) {
    throw new Error(`${label} deve essere un percorso relativo alla radice del progetto`);
  }
  const projectRoot = resolve(root);
  const candidate = resolve(projectRoot, input);
  if (!inside(projectRoot, candidate)) throw new Error(`${label} esce dalla radice del progetto`);
  try { assertRealContainment(projectRoot, candidate, label); }
  catch (error) {
    if (/symlink/.test(String(error.message))) throw error;
    throw new Error(`${label} non è leggibile: ${input}`);
  }
  if (!existsSync(candidate)) {
    if (mustExist) throw new Error(`${label} non esiste: ${input}`);
    return candidate;
  }
  return realpathSync(candidate);
}

export function assertExistingPathInside(root, file, label) {
  if (file === undefined || file === null || file === '') throw new Error(`${label} mancante`);
  const projectRoot = resolve(root);
  const candidate = isAbsolute(file) ? resolve(file) : resolve(projectRoot, file);
  if (!inside(projectRoot, candidate)) throw new Error(`${label} esce dalla radice del progetto`);
  try { assertRealContainment(projectRoot, candidate, label); }
  catch (error) {
    if (/symlink/.test(String(error.message))) throw error;
    throw new Error(`${label} non è leggibile`);
  }
  return candidate;
}

/** Rifiuta symlink in qualunque componente esistente prima di creare/rename un file. */
export function assertNoSymlinkComponent(file, label = 'path') {
  let current = resolve(file);
  while (true) {
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error(`${label} contiene un componente symlink`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return resolve(file);
}
