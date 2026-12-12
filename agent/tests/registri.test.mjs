// Segnalate e avvisi con due worker: nessuna voce persa, e le voci di prima del deploy valgono ancora.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { leggiRegistro, leggiVoce, scriviVoce, togliVoci } from '../src/turno/registri.mjs';

const SCRITTORE = resolve(import.meta.dirname, 'fixtures', 'registri', 'scrivi.mjs');
function radice(t) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-registri-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { cartella: join(root, 'segnalate'), vecchio: join(root, 'segnalate.json') };
}
const esegui = (args) => new Promise((done, fail) => {
  const figlio = spawn(process.execPath, [SCRITTORE, ...args], { stdio: 'inherit' });
  figlio.on('close', (code) => (code === 0 ? done() : fail(new Error(`scrittore uscito ${code}`))));
});

test('due worker bloccano cartelle diverse insieme: tutte le voci restano', async (t) => {
  const { cartella, vecchio } = radice(t);
  const via = String(Date.now() + 400);
  await Promise.all(['a', 'b'].map((chi) => esegui([cartella, vecchio, chi, '200', via])));
  const voci = leggiRegistro(cartella, vecchio);
  assert.equal(Object.keys(voci).length, 400);
  assert.equal(voci['a-7'].cartella, 'a-7');
  assert.equal(voci['b-199'].cartella, 'b-199');
});

test('le voci scritte prima del deploy nel file unico si leggono, e la cartella vince', (t) => {
  const { cartella, vecchio } = radice(t);
  writeFileSync(vecchio, JSON.stringify({ vecchia: { cartella: 'Acme', at: '2026-10-03T20:58:32.595Z' }, doppia: { cartella: 'prima' } }));
  scriviVoce(cartella, 'doppia', { cartella: 'dopo' });
  assert.deepEqual(leggiRegistro(cartella, vecchio), { vecchia: { cartella: 'Acme', at: '2026-10-03T20:58:32.595Z' }, doppia: { cartella: 'dopo' } });
  assert.deepEqual(leggiVoce(cartella, vecchio, 'vecchia'), { cartella: 'Acme', at: '2026-10-03T20:58:32.595Z' });
  assert.equal(leggiVoce(cartella, vecchio, 'assente'), null);
});

test('togliere una cartella la toglie da entrambi i posti e lascia le altre', (t) => {
  const { cartella, vecchio } = radice(t);
  writeFileSync(vecchio, JSON.stringify({ x: { cartella: 'Acme' }, y: { cartella: 'Altra' } }));
  scriviVoce(cartella, 'z', { cartella: 'Acme' });
  scriviVoce(cartella, 'w', { cartella: 'Altra' });
  assert.deepEqual(togliVoci(cartella, vecchio, (v) => v.cartella === 'Acme').sort(), ['x', 'z']);
  assert.deepEqual(leggiRegistro(cartella, vecchio), { y: { cartella: 'Altra' }, w: { cartella: 'Altra' } });
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(vecchio, 'utf8'))), ['y']);
});
