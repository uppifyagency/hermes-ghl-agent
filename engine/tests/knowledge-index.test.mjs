/*
 * knowledge/INDEX.md names every file of knowledge/, and every file it names exists.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** I percorsi citati fra backtick, relativi a knowledge/. */
export function citati(testo) {
  return new Set([...testo.matchAll(/`([\w./-]+\.(?:md|json|mjs))`/g)].map((m) => m[1]));
}

/** I file che l'indice non cita col percorso relativo a knowledge/. */
export function mancanti(testo, file) {
  const c = citati(testo);
  return file.filter((f) => f !== 'INDEX.md' && !c.has(f));
}

const indice = () => readFileSync(`${ROOT}/knowledge/INDEX.md`, 'utf8');
/* Tracciati e nuovi non ignorati: una scheda aggiunta e non ancora in stage conta gia'. */
const fileKnowledge = () => execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'knowledge'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter(Boolean).filter((f) => existsSync(`${ROOT}/${f}`)).map((f) => f.slice('knowledge/'.length));

test('un file assente dall indice viene nominato, uno omonimo in un altra cartella non lo copre', () => {
  assert.deepEqual(mancanti('vedi `api/a.md`', ['INDEX.md', 'api/a.md', 'api/b.md', 'trigger/a.md']), ['api/b.md', 'trigger/a.md']);
});

test('ogni file di knowledge/ ha una voce in INDEX.md', () => {
  const file = fileKnowledge();
  assert.ok(file.length > 20, `letti solo ${file.length} file: la ricerca non funziona`);
  assert.deepEqual(mancanti(indice(), file), [], 'aggiungi il file alla tabella della sua cartella in knowledge/INDEX.md');
});

test('ogni percorso di knowledge/ citato dall indice esiste', () => {
  /* Un percorso puo' partire da knowledge/ o, per i documenti fuori, dalla radice del repo.
     Gli artifact stanno solo sulla macchina che li ha generati: non si controllano. */
  const rotti = [...citati(indice())].filter((f) => !f.startsWith('artifacts/') && !existsSync(`${ROOT}/knowledge/${f}`) && !existsSync(`${ROOT}/${f}`));
  assert.deepEqual(rotti, []);
});
