import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Revisore, piano, consegna e riletture leggono la versione della review da SEMANTIC_REVIEW_VERSION.
// Un confronto con un numero scritto a mano resterebbe indietro al prossimo cambio di contratto.
const root = fileURLToPath(new URL('../', import.meta.url));
const files = dir => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(dir, entry.name)) : entry.name.endsWith('.mjs') ? [join(dir, entry.name)] : []);

test('nessun punto confronta la versione della review con un numero scritto a mano', () => {
  const lagging = ['src', 'scripts', 'bin'].flatMap(files).flatMap(file => readFileSync(join(root, file), 'utf8').split('\n')
    .map((line, index) => /review[\w$)]*\??\.version\s*[!=]==?\s*\d|Review versione \d|version:\d+,specSha256/i.test(line) ? `${file}:${index + 1}` : null)
    .filter(Boolean));
  assert.deepEqual(lagging, [], 'usa SEMANTIC_REVIEW_VERSION da src/run/semantic-review.mjs');
});
