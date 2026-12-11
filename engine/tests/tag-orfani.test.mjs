import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEGENERI = join(ROOT, 'tests/fixtures/degeneri');
const base = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
process.env.GHL_LOCATION_ID = base.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));

const TAG = ['pazienti della giornata', 'giudizio positivo', 'problema segnalato', 'newsletter periodica', 'tag dimenticato'];
const inventario = { ...base, tags: [...base.tags, ...TAG] };
const fonte = readFileSync(join(DEGENERI, 'tag-letti-mai-scritti.fonte.md'), 'utf8');
const manfrini = () => JSON.parse(readFileSync(join(DEGENERI, 'tag-letti-mai-scritti.json'), 'utf8'));
const compila = (spec, source = fonte) => compile(spec, inventario, { fromName: 'Fixture', fromEmail: 'fixture@example.invalid', source });
const avvisiTag = (c) => c.warnings.filter((w) => w.startsWith('tag "'));
const avvisiSu = (c, tag) => c.warnings.filter((w) => w.startsWith(`tag "${tag}"`));

test('caso Manfrini: tag letti e mai scritti e tag dichiarati e mai usati sono avvisi, non errori', () => {
  const c = compila(manfrini());
  assert.deepEqual(c.errors, []);
  assert.equal(c.plan.length, 2, 'i workflow restano applicabili');
  for (const tag of TAG) assert.equal(avvisiSu(c, tag).length, 1, `${tag}: ${c.warnings.join(' / ')}`);
  assert.equal(avvisiTag(c).length, TAG.length);
  assert.match(avvisiSu(c, 'giudizio positivo')[0], /La checklist manuale lo cita/);
  assert.match(avvisiSu(c, 'tag dimenticato')[0], /dichiarato in setup\.tags/);
});

test('un tag scritto da un passo, nominato come tag dalla fonte o citato dalla riserva non avvisa', () => {
  const spec = manfrini();
  spec.setup.tags = spec.setup.tags.filter((tag) => tag !== 'tag dimenticato');
  spec.workflows.push({ name: 'Raccolta giudizio', source_section: 'righe 1-2', trigger: { kind: 'contact_created' },
    steps: [{ type: 'add_contact_tag', name: 'Giudizio', tags: ['giudizio positivo', 'problema segnalato'] }] });
  spec.askai_reserve = [{ name: 'Iscrizione', source_section: 'righe 3-4', reason: 'capability non governata',
    prompt: 'Quando il contatto si iscrive al form newsletter aggiungi il tag newsletter periodica.' }];
  const c = compila(spec, `${fonte}La segreteria applica il tag «Pazienti della giornata» ogni mattina.\n`);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(avvisiTag(c), []);
});

test('senza fonte il controllo tace: la fonte e meta della regola', () => {
  assert.deepEqual(avvisiTag(compila(manfrini(), null)), []);
});
