// Le azioni opportunita' nella forma che l'editor GHL mostra.
//
// Fase, stato e lost reason scritti come attributi diretti (`attributes.status`) il
// server li accetta e li rilegge identici, ma il pannello dell'editor non li mostra e
// al primo salvataggio da UI li cancella. La forma giusta e' quella catturata salvando
// dalla UI e riletta dal server: tests/fixtures/golden-ui/opportunita.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const inventario = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/inventory.json'), 'utf8'));
const ui = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/golden-ui/opportunita.json'), 'utf8'));
process.env.GHL_LOCATION_ID = inventario.location.id;
const { compile } = await import(join(ROOT, 'src/compile/compile.mjs'));

const { pipeline, fase, lostReason } = ui.asset;
const inv = {
  ...inventario,
  pipelines: [...inventario.pipelines, { id: pipeline.id, name: pipeline.name, stages: [{ id: fase.id, name: fase.name, position: 0 }] }],
  lostReasons: [...inventario.lostReasons, { id: lostReason.id, name: lostReason.name }],
};

const compila = (steps) => {
  const c = compile({
    client: 'fixture',
    run: 'R',
    workflows: [{
      name: 'w',
      trigger: { kind: 'pipeline_stage_entered', pipeline: pipeline.name, stage: fase.name },
      steps,
      message_exit: { mode: 'none', reason: 'test' },
    }],
  }, inv, { fromName: 'F', fromEmail: 'f@example.invalid' });
  assert.deepEqual(c.errors, []);
  return c.plan[0].steps;
};

test('internal_create_opportunity: fase, stato, nome e valore nei campi che il pannello mostra', () => {
  const [s] = compila([{
    type: 'internal_create_opportunity', name: 'Create Opportunity',
    pipeline: pipeline.name, stage: fase.name, status: 'won',
    opportunityName: 'PROVA {{contact.name}}', monetaryValue: 150,
  }]);
  assert.equal(s.workflowsActionType, 'INTERNAL');
  assert.deepEqual(s.attributes, ui.catture.internal_create_opportunity.attributes);
});

test('update_opportunity lost: pipeline, fase, stato e lost reason nei campi che il pannello mostra', () => {
  const [s] = compila([{
    type: 'update_opportunity', name: 'Update opportunity',
    pipeline: pipeline.name, stage: fase.name, status: 'lost', lostReason: lostReason.name,
  }]);
  assert.equal(s.type, 'internal_update_opportunity');
  assert.equal(s.workflowsActionType, 'INTERNAL');
  assert.deepEqual(s.attributes, ui.catture.internal_update_opportunity.attributes);
});

test('update_opportunity won: stessa forma, senza lost reason', () => {
  const lost = ui.catture.internal_update_opportunity.attributes;
  const atteso = {
    ...lost,
    __customInputFields__: lost.__customInputFields__
      .filter((c) => c.filterField !== 'lostReasonId')
      .map((c) => (c.filterField === 'status' ? { ...c, value: 'won' } : c)),
  };
  const [s] = compila([{ type: 'update_opportunity', pipeline: pipeline.name, stage: fase.name, status: 'won' }]);
  assert.deepEqual(s.attributes, atteso);
});
