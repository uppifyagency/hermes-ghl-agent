import test from 'node:test';
import assert from 'node:assert/strict';
import { autoSaveValidationErrors, repairKnownValidationErrors, validationCorrectionPrompt } from '../src/run/askai-repair.mjs';

process.env.GHL_LOCATION_ID = 'fixture-location';
const { repairAskAiValidation } = await import('../src/run/askai-repair-live.mjs');

const ID = '11111111-1111-4111-8111-111111111111';
const payload = () => ({
  name: 'Workflow Ask AI',
  version: 1,
  status: 'draft',
  workflowData: { templates: [{ id: ID, type: 'add_notes', name: 'Nota', attributes: { html: 'test', color: null } }] },
});
const traffic = (body = { errorMetadata: { errors: [{ message: 'Color: Expected string, received null', stepId: ID, stepName: 'Nota', stepType: 'add_notes', severity: 'error' }] } }) => [
  { f: 'req', m: 'PUT', u: `https://backend/workflow/LOC/${ID}/auto-save`, b: JSON.stringify(payload()) },
  { f: 'res', m: 'PUT', s: 400, u: `https://backend/workflow/LOC/${ID}/auto-save`, b: JSON.stringify(body) },
];

test('R03: errorMetadata identifica lo step e la tabella usa il default UI provato', () => {
  const errors = autoSaveValidationErrors(traffic());
  assert.equal(errors[0].stepId, ID);
  const repaired = repairKnownValidationErrors(payload().workflowData.templates, errors);
  assert.equal(repaired.changed, true);
  assert.equal(repaired.templates[0].attributes.color, '#FEF0C7');
  assert.equal(repaired.repairs[0].source.includes('actionConfigs.json'), true);
});

test('errore non noto: nessun valore inventato, feedback pronto per Ask AI', () => {
  const errors = autoSaveValidationErrors(traffic({ errorMetadata: { errors: [{ message: 'Unknown: Expected string', stepId: ID, stepType: 'add_notes' }] } }));
  const repaired = repairKnownValidationErrors(payload().workflowData.templates, errors);
  assert.equal(repaired.changed, false);
  assert.equal(repaired.unresolved.length, 1);
  assert.match(validationCorrectionPrompt(errors), /Unknown: Expected string/);
});

test('riparazione live: salva il payload corretto e chiude solo dopo read-back', async () => {
  let salvato = null;
  const result = await repairAskAiValidation(ID, traffic(), {
    save: async (id, body) => {
      salvato = { id, body };
      return {
        autoSave: { ok: true, status: 200, message: '{"fileUrl":"temporary-secret"}' },
        commit: { ok: true },
        validate: { ok: true },
        readback: { id, steps: 1, triggers: [{ id: 'TRIGGER' }] },
      };
    },
  });
  assert.equal(result.applied, true);
  assert.equal(result.closed, true);
  assert.deepEqual(result.autoSave, { ok: true, status: 200, kind: null });
  assert.equal(salvato.id, ID);
  assert.equal(salvato.body.workflowData.templates[0].attributes.color, '#FEF0C7');
});
