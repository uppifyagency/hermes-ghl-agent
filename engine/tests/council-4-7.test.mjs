import { test } from 'node:test';
import assert from 'node:assert/strict';
import { regolaDraft } from '../src/ghl/guard.mjs';
import { ricordoDiCreazione } from '../src/run/rirun.mjs';
import { verificaAskaiCorrente } from '../src/run/askai-current.mjs';

const loc = 'locsynthetic001';

test('#5 draft in lista non prevale su prove esplicite contrarie', () => {
  const base = { workflowId: 'wfsynthetic', prova: 'nessuna', operazione: 'scrivi', righe: [{ id: 'wfsynthetic', status: 'draft' }], locationId: loc };
  for (const evidence of [{ doc: { type: 'workflow', status: 'published' } }, { doc: { type: 'workflow', locationId: 'other' } }, { trigger: [{ active: true }] }, { doc: { type: 'workflow', deleted: true } }]) {
    assert.equal(regolaDraft({ ...base, ...evidence }).esito, 'bloccato');
  }
  assert.equal(regolaDraft({ ...base, operazione: 'cancella' }).esito, 'serve-evidenza');
});

test('#6 POST incerto non attribuisce un trigger manuale dello stesso tipo', () => {
  const journal = { id: 'wfsynthetic', state: 'write_uncertain', triggerIds: [], desired: { triggers: [{ type: 'form_submission' }] }, operations: [{ kind: 'create', state: 'response', id: 'wfsynthetic' }, { stage: 'trigger_create', state: 'intent' }] };
  const foto = { id: journal.id, status: 'draft', impronta: 'a'.repeat(32), version: 2 };
  Object.assign(journal, { observedFingerprint: foto.impronta, observedVersion: foto.version });
  assert.equal(ricordoDiCreazione({ journal, foto, triggers: [{ id: 'manual', type: 'form_submission', active: false, conditions: [{ formId: 'different' }] }] }), null);
  assert.deepEqual(ricordoDiCreazione({ journal, foto, triggers: [] }).triggerIds, []);
  assert.deepEqual(ricordoDiCreazione({ journal: { ...journal, triggerIds: ['proven'] }, foto, triggers: [{ id: 'proven', active: false }] }).triggerIds, ['proven']);
});

const back = { id: 'wfsynthetic', locationId: loc, status: 'draft', name: 'Synthetic', templates: [{ id: 'step', type: 'wait', value: 1 }], triggers: [], settings: {}, parentId: null, listParentId: null };
const row = { id: back.id, n: 1, ok: true, steps: 1 };
for (const [name, fresh] of [['deleted', null], ['published', { ...back, status: 'published' }], ['drift', { ...back, templates: [] }], ['cross-location', { ...back, locationId: 'other' }], ['active', { ...back, triggers: [{ active: true }] }]]) {
  test(`#7 ricevuta storica non prova corrente: ${name}`, async () => {
    const result = await verificaAskaiCorrente(row, { locationId: loc, readHistorical: async () => back, readCurrent: async () => fresh });
    assert.equal(result.ok, false);
    assert.equal(result.currentProof.verified, false);
  });
}
test('#7 rilettura identica prova draft attuale; errori e storico incompleto no', async () => {
  const options = { locationId: loc, readHistorical: async () => back, readCurrent: async () => structuredClone(back) };
  assert.equal((await verificaAskaiCorrente(row, options)).currentProof.verified, true);
  assert.equal((await verificaAskaiCorrente(row, { ...options, readCurrent: async () => { throw new Error('offline denied'); } })).ok, false);
  assert.equal((await verificaAskaiCorrente(row, { ...options, readHistorical: async () => row })).ok, false);
});
