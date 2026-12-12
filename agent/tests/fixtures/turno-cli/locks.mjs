// I lock delle fixture del turno con lo stesso formato di engine/scripts/lock.sh:
// `<lock>.d/state` con owner, ora, slug, fase, pid e avvio del worker.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function tieniLock(root, file, { owner, slug = '-', fase = 'raccolta' }) {
  const dir = join(root, `${file}.d`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'state'), [owner, new Date().toISOString().replace(/\.\d+Z$/, 'Z'), slug, fase, '', ''].join('\n') + '\n');
}

/** Il turno precedente e' finito: nessun lock resta, come dopo il finally del worker. */
export function liberaLock(root) {
  rmSync(join(root, '.cron.lock.d'), { recursive: true, force: true });
  rmSync(join(root, '.locks'), { recursive: true, force: true });
}
