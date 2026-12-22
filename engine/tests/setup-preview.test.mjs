import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewSetupInventory } from '../src/run/setup-preview.mjs';

test('preview setup riusa asset live e proietta risorse dichiarate e UTM senza modificare inventory', () => {
  const live = { pipelines: [{ id: 'live-pipeline', name: 'Vendite', stages: [{ id: 'live-stage', name: 'Nuovo' }] }],
    tags: ['Lead'], users: [{ id: 'real-user', name: 'Utente' }], calendars: [] };
  const before = structuredClone(live);
  const spec = { setup: { pipelines: [{ name: 'vendite', stages: ['Nuovo', 'Vinto'] }],
    tags: ['Lead', 'Cliente'], calendars: [{ name: 'Consulenza', users: ['Persona assente'] }],
    forms: ['Richiesta'], custom_fields: [{ name: 'Origine', dataType: 'TEXT' }],
    lost_reasons: ['Non interessato'], custom_values: [{ name: 'Link', value: 'DA CONFERMARE' }] } };
  const preview = previewSetupInventory(spec, live);
  assert.deepEqual(live, before);
  assert.equal(preview.inventory.pipelines[0].id, 'live-pipeline');
  assert.equal(preview.inventory.pipelines[0].stages[0].id, 'live-stage');
  assert.match(preview.inventory.pipelines[0].stages[1].id, /^planned:stage:/);
  assert.equal(preview.inventory.calendars[0].previewOnly, true);
  assert.equal(preview.inventory.customFields[0].model, 'contact');
  assert.deepEqual(preview.inventory.users, [{ id: 'real-user', name: 'Utente' }]);
  assert.deepEqual(preview.plannedResources.map((r) => r.kind),
    ['stage', 'tag', ...Array(11).fill('custom_field'), 'lost_reason', 'calendar', 'form', 'custom_value']);
  assert.deepEqual(previewSetupInventory(spec, live), preview);
});
