import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const prompt = readFileSync(new URL('../docs/cron-prompt.md', import.meta.url), 'utf8');

test('cron: il runner chiama l orchestratore, non recita il manuale al modello', () => {
  assert.match(prompt, /--no-agent/);
  assert.match(prompt, /scripts\/turno-tick\.mjs/);
  assert.match(prompt, /node agent\/scripts\/turno\.mjs prepara/);
  assert.match(prompt, /node agent\/scripts\/turno\.mjs implementa/);
  for (const vietato of ['cron-lock.sh', 'rclone lsjson', 'resolve-client', 'intake-drive-transition', 'bin/ghl.mjs implement', 'hermes -p default send']) {
    assert.ok(!prompt.includes(vietato), `il prompt non deve far fare al modello: ${vietato}`);
  }
});

test('cron: ogni verdetto dell orchestratore e documentato', () => {
  for (const v of ['SILENZIO', 'BLOCCATO', 'AVVIATO', 'GUASTO', 'RIPRESA_RIFIUTATA', 'SCRIVI_SPEC', 'SPEC_ERRATO']) assert.match(prompt, new RegExp(`\`${v}\``));
  const sorgente = readFileSync(new URL('../scripts/turno.mjs', import.meta.url), 'utf8');
  const emessi = new Set([...sorgente.matchAll(/console\.log\(`([A-Z_]{5,}) /g)].map((m) => m[1]));
  for (const v of emessi) assert.match(prompt, new RegExp(`\`${v}\``), `verdetto ${v} senza istruzione nel prompt`);
});
