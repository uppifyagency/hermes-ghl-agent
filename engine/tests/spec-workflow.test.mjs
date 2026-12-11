// knowledge/spec-workflow.md e' cio' che legge chi scrive lo spec (Hermes, un operatore):
// se nomina un trigger o un passo che il registro non ha, o se il suo esempio non compila,
// lo spec che ne esce si ferma in compile. Questo test lo tiene allineato al registro.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inv = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inv.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));
const { nomiAzioni, nomiTrigger } = await import(join(ROOT, 'src/compile/registro.mjs'));
const doc = readFileSync(join(ROOT, 'knowledge/spec-workflow.md'), 'utf8');

const sezione = (titolo) => {
  const a = doc.indexOf(`## ${titolo}`);
  assert.ok(a >= 0, `sezione "${titolo}" assente`);
  const b = doc.indexOf('\n## ', a + 3);
  return doc.slice(a, b < 0 ? undefined : b);
};
const esempio = () => JSON.parse(doc.match(/```json\n([\s\S]*?)\n```/)[1]);

test('spec-workflow: la tabella dei trigger ha tutti e soli i kind del registro', () => {
  const tabella = sezione('Trigger, per `kind`').split('\n').filter((l) => l.startsWith('| `'));
  const citati = new Set(tabella.flatMap((l) => [...l.split('|')[1].matchAll(/`([^`]+)`/g)].map((m) => m[1])));
  const registro = nomiTrigger();
  for (const k of citati) assert.ok(registro.has(k), `il documento cita il trigger "${k}", che il registro non ha`);
  for (const k of registro) {
    if (k === 'appointment_status') continue; // e' un errore esplicito, citato nel testo sotto la tabella
    assert.ok(citati.has(k), `il registro ha il trigger "${k}", che la tabella non elenca`);
  }
  assert.ok(doc.includes('`appointment_status`'));
});

test('spec-workflow: ogni tipo di passo o trigger nominato esiste nel registro', () => {
  const noti = new Set([...nomiAzioni(), ...nomiTrigger()]);
  const nonTipi = new Set(['not_found', 'has_no_value', 'askai_reserve', 'source_section', 'source_order']);
  const citati = [...doc.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]).filter((t) => !nonTipi.has(t));
  assert.ok(citati.length > 20);
  for (const t of citati) assert.ok(noti.has(t), `il documento cita "${t}", che il registro non ha`);
  const walk = (v, out) => {
    if (Array.isArray(v)) v.forEach((x) => walk(x, out));
    else if (v && typeof v === 'object') {
      if (typeof v.type === 'string') out.type.push(v.type);
      if (typeof v.kind === 'string') out.kind.push(v.kind);
      Object.values(v).forEach((x) => walk(x, out));
    }
    return out;
  };
  const { type, kind } = walk(esempio(), { type: [], kind: [] });
  for (const t of type) assert.ok(nomiAzioni().has(t), `esempio: passo "${t}" assente dal registro`);
  for (const k of kind) assert.ok(nomiTrigger().has(k), `esempio: trigger "${k}" assente dal registro`);
});

test('spec-workflow: l\'esempio compila contro la fixture senza errori, con if_else e find_opportunity', () => {
  const wf = esempio();
  const esito = compile({ client: 'fixture', run: 'R', workflows: [wf] }, inv, { fromName: 'F', fromEmail: 'f@example.invalid' });
  assert.deepEqual(esito.errors, []);
  assert.equal(esito.plan.length, 1);
  const tipi = JSON.stringify(esito.plan[0].steps);
  assert.ok(tipi.includes('"find_opportunity"') && tipi.includes('"router"'));
});
