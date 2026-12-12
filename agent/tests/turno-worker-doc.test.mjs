import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { recoveryRetryAt } from '../src/turno/lifecycle.mjs';

const ROOT = resolve(import.meta.dirname, '..');
const DOC = readFileSync(join(ROOT, 'docs/turno-worker.md'), 'utf8');
const RIPRESA = DOC.slice(DOC.indexOf('## Ripresa automatica'), DOC.indexOf('Per leggere lo stato esegui'));

test('the retry table in docs/turno-worker.md matches recoveryRetryAt for every action it names', () => {
  const rows = RIPRESA.split('\n').filter(line => /^\| `/.test(line));
  assert.ok(rows.length >= 2, 'retry table rows');
  const named = new Set();
  for (const row of rows) {
    const [actions, ...rest] = row.split('|').slice(1, -1);
    const text = rest.join(' ');
    const base = Number(/(\d+) minuti/.exec(text)[1]) * 60_000;
    const cap = /fino a (\d+) ore/.exec(text);
    const limit = /senza limite/.test(text) ? Infinity : /al massimo due tentativi/.test(text) ? 2 : assert.fail(`limite non dichiarato: ${row}`);
    for (const [, action] of actions.matchAll(/`([a-z_]+)`/g)) {
      named.add(action);
      for (let attempts = 1; attempts <= 8; attempts++) {
        const at = recoveryRetryAt({ recovery: { action, attempts, lastAttemptAt: '2026-10-04T00:00:00.000Z' } });
        const wait = /raddoppiat/.test(text) ? base * 2 ** (attempts - 1) : base;
        const expected = attempts >= limit ? null : Math.min(wait, cap ? Number(cap[1]) * 3_600_000 : Infinity);
        assert.equal(at === null ? null : at - Date.parse('2026-10-04T00:00:00.000Z'), expected, `${action}, tentativo ${attempts}`);
      }
    }
  }
  for (const action of ['author', 'recover', 'implement', 'report', 'finish', 'setup_retry']) assert.ok(named.has(action), `azione ${action} assente dalla tabella`);
});

test('every file:line citation in the recovery section of docs/turno-worker.md names a symbol found on that line', () => {
  const bare = [...RIPRESA.matchAll(/`[\w./-]+\.mjs:\d+`/g)].length;
  const cited = [...RIPRESA.matchAll(/`([^`]+)`\s+\(`([\w./-]+\.mjs):(\d+)`\)/g)];
  assert.ok(cited.length > 0, 'citazioni presenti');
  assert.equal(cited.length, bare, 'ogni file:riga segue un simbolo fra backtick');
  for (const [, symbol, file, line] of cited) {
    assert.match(readFileSync(join(ROOT, file), 'utf8').split('\n')[Number(line) - 1] ?? '', new RegExp(symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${symbol} in ${file}:${line}`);
  }
});
