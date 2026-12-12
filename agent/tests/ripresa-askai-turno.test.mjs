import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pianoParziale } from '../src/turno/ripresa-askai.mjs';
import { rigaRiepilogo } from '../../engine/src/run/askai-esito.mjs';

process.env.GHL_CLIENT = 'ripresa-fixture';
process.env.GHL_LOCATION_ID = 'Hj5Tb2Yx9Qm4Lz7Pd3Vw';
const { motivoVuoto } = await import('../../engine/src/run/deliver-askai.mjs');

function conPiano(t, plan) {
  const root = mkdtempSync(join(tmpdir(), 'ripresa-turno-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'artifacts', 'c'), { recursive: true });
  writeFileSync(join(root, 'artifacts', 'c', 'recovery-plan.run-AI1.json'), JSON.stringify(plan));
  return pianoParziale(root, { slug: 'c', run: 'AI1' });
}

test('B7: scaduta l attesa della recovery su un piano che riprende la lane, si consegna il ripiego parziale con la causa', t => {
  const ripresaAskAi = { riprendi: true, motivo: 'tempo', voci: [{ n: 2 }] };
  const plan = conPiano(t, { planId: 'p1', action: 'resume_askai', ripiego: 'deliver_partial', ripresaAskAi });
  assert.deepEqual([plan.action, plan.planId, plan.ripresaAskAi.riprendi, plan.ripresaAskAi.motivo], ['deliver_partial', 'p1', false, 'attesa-recovery-scaduta']);
  assert.equal(conPiano(t, { planId: 'p2', action: 'resume_askai', ripiego: 'wait', ripresaAskAi }), null, 'senza ripiego parziale resta fuori coda come oggi');
  assert.equal(conPiano(t, { planId: 'p3', action: 'deliver_partial' }).planId, 'p3');
});

test('B9: un referto scritto prima del 28/10 con lo stop a tempo dice tempo, e le cause nuove hanno una frase', () => {
  const storico = { motivo: 'budget', causa: 'budget-non-tentato', deadlineAt: '2026-10-28T10:54:05.339Z', residuoMs: 52018, n: 6 };
  assert.match(rigaRiepilogo([{ n: 7, ok: false }], { fermato: storico }), /FERMATO: tempo della lane Ask AI esaurito al prompt 06/);
  assert.match(rigaRiepilogo([{ n: 7, ok: false }], { fermato: { motivo: 'interrotta', causa: 'errore-route' } }), /FERMATO: errore della lane/);
  for (const causa of ['tempo-non-tentato', 'tempo-esaurito', 'budget-giornaliero', 'errore-route']) {
    assert.match(motivoVuoto({ n: 1, ok: false, causa }), new RegExp(`causa \`${causa}\``), causa);
  }
});
