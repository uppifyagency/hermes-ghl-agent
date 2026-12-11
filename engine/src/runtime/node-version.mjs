import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(fileURLToPath(new URL('../../', import.meta.url)));
export const VERSION_FILE = join(PROJECT_ROOT, '.node-version');
export const expectedNodeVersion = readFileSync(VERSION_FILE, 'utf8').trim();

if (!/^\d+\.\d+\.\d+$/.test(expectedNodeVersion)) {
  throw new Error(`.node-version non contiene una versione Node esatta: ${expectedNodeVersion || '(vuoto)'}`);
}

const expectedMajor = expectedNodeVersion.split('.')[0];

export function assertNodeRuntime({ version = process.versions.node, execPath = process.execPath } = {}) {
  if (version.split('.')[0] === expectedMajor) return { expected: expectedNodeVersion, found: version, execPath };
  const error = new Error(`Node atteso ${expectedMajor}.x (riferimento ${expectedNodeVersion}), trovato ${version} (${execPath}); ` +
    'usa il runtime dichiarato in .node-version');
  error.code = 'ERR_NODE_RUNTIME_MISMATCH';
  error.expected = expectedNodeVersion;
  error.found = version;
  error.execPath = execPath;
  throw error;
}
