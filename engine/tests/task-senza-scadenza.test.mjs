// Un task senza scadenza impedisce di pubblicare il workflow dall'editor: il compilatore ne mette
// una e la consegna lo dichiara (knowledge/azioni/capacita.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inventario.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));

test('un task senza scadenza prende 1 giorno e la consegna lo dice, uno con scadenza resta com\'e\'', () => {
  const task = (name, extra) => ({ type: 'task', name, title: 'T', body: 'B', assignTo: 'contact_owner', ...extra });
  const esito = compile({
    client: 'banco-di-prova', run: 'PROVA',
    workflows: [{ name: 'F3', steps: [task('senza'), task('con', { dueDateMinuti: 60 })], message_exit: { mode: 'none', reason: 'test' } }],
  }, inventario, { fromName: 'Test', fromEmail: 'test@example.invalid', recipientPolicy: {} });
  assert.deepEqual(esito.errors, []);
  assert.deepEqual(esito.plan[0].steps.map((s) => s.attributes.dueDate), ['1440', '60']);
  const avvisi = esito.warnings.filter((w) => w.includes('senza scadenza'));
  assert.equal(avvisi.length, 1);
  assert.match(avvisi[0], /^1 task.*F3 \/ senza\.$/);
});
