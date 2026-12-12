import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// Dati del cliente, non codice: il turno committa specs e client-docs a ogni consegna.
const CLIENT_DATA = ['specs/', 'client-docs/', 'clients/', 'artifacts/', '.audit/', 'locations.allow.json'];

/**
 * Il codice committato in HEAD, dati del cliente esclusi: include knowledge, prompts e quanto
 * il runtime legge accanto al codice. Un file lasciato sulla macchina senza commit non conta.
 */
export function recoveryCodeVersion(root) {
  // Dentro un hook git esporta GIT_DIR e GIT_INDEX_FILE, che scavalcano root.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  const tree = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], { cwd: root, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  const code = tree.split('\0').filter(entry => entry && !CLIENT_DATA.some(prefix => entry.slice(entry.indexOf('\t') + 1).startsWith(prefix)));
  return createHash('sha256').update(code.join('\0')).digest('hex');
}

let versioneCodice;
/** Il turno legge l'albero una volta per processo, non una per cliente. */
export const turnoCodeVersion = root => versioneCodice ??= recoveryCodeVersion(root);
