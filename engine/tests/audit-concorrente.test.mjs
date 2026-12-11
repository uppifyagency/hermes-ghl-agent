// Due worker scrivono l'audit insieme: nessuna riga persa, nessuna riga rotta.
//
// audit.log resta un file solo: e' la traccia di ogni scrittura nel CRM, per location.
// Basta l'append: O_APPEND e una write per riga.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRITTORE = resolve(import.meta.dirname, 'fixtures', 'audit', 'scrivi.mjs');
const esegui = (args) => new Promise((done, fail) => {
  const figlio = spawn(process.execPath, [SCRITTORE, ...args], { stdio: 'inherit' });
  figlio.on('error', fail);
  figlio.on('close', (code) => (code === 0 ? done() : fail(new Error(`scrittore uscito ${code}`))));
});

async function giro(t, quante) {
  const root = mkdtempSync(join(tmpdir(), 'ghl-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const via = String(Date.now() + 400);
  await Promise.all(['a', 'b'].map((chi) => esegui([root, chi, String(quante), via])));
  const righe = readFileSync(join(root, 'artifacts', 'audit.log'), 'utf8').split('\n');
  assert.equal(righe.pop(), '', 'il file finisce con un a capo');
  const voci = righe.map((riga) => JSON.parse(riga));
  for (const chi of ['a', 'b']) {
    assert.deepEqual(voci.filter((v) => v.chi === chi).map((v) => v.i), Array.from({ length: quante }, (_, i) => i), `righe di ${chi}`);
  }
}

test('due processi da 1000 righe: ogni riga si legge e nessuna manca', async (t) => {
  await giro(t, 1000);
});
