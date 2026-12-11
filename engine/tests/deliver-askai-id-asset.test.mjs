import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.GHL_CLIENT = 'northwind-realty';
process.env.GHL_LOCATION_ID = 'LOC00000000000000008';
const { todoWorkflow } = await import('../src/run/deliver-askai.mjs');

const voce = (value) => ({
  ok: true, steps: 3, nomeRispettato: true, nomeRichiesto: 'Prova', nomeDalBuilder: 'Prova',
  triggers: [{ type: 'form_submission', conditions: [{ field: 'form.id', operator: '==', value }] }],
});
const chiedeControlloId = (w) => todoWorkflow(w).some(t => /Controllare\/correggere l'ID dell'asset/.test(t.testo));

test('uno slug al posto dell\'id del form chiede il controllo, come la forma del compilatore', () => {
  assert.equal(chiedeControlloId(voce('richiesta-preventivo-web')), true);
  assert.equal(chiedeControlloId(voce('lead_da_ricontattare_subito')), true);
});

test('un id GHL o un UUID non chiede il controllo', () => {
  assert.equal(chiedeControlloId(voce('LOC00000000000000008')), false);
  assert.equal(chiedeControlloId(voce('65da6484-ba2c-4e88-ab0a-69a0b060cb6b')), false);
});
