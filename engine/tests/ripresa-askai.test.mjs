import test from 'node:test';
import assert from 'node:assert/strict';
import { causaFermo } from '../src/run/askai-fermo.mjs';
import { esitiRiserva, fermoDelReferto } from '../src/run/riserva-askai.mjs';
import { decidiRipresaAskAi, escludiLive, vociTentate, MAX_ATTESE_PROFILO, MAX_RIPRESE } from '../src/run/ripresa-askai.mjs';
import { planWorkflowLayout } from '../src/run/workflow-layout.mjs';

// La forma vera di artifacts/harbor-bistro/applied.run-AI1R.json del 28/10/2026, ridotta ai campi letti.
const STOP_ANTICA = { motivo: 'budget', causa: 'budget-non-tentato', at: '2026-10-28T10:53:13.321Z', deadlineAt: '2026-10-28T10:54:05.339Z', residuoMs: 52018, typicalAttemptMs: 136000, n: 6 };
const nome = n => `[AI1] voce ${n}`;
const fallita = (n, causa, esito = 'vuoto') => ({ n, nomeRichiesto: nome(n), attempted: true, nonTentata: false, ok: false, esito, causa, tentativi: 1, id: `wf-${n}` });
const mai = (n, causa = 'budget-non-tentato') => ({ n, nomeRichiesto: nome(n), attempted: false, nonTentata: true, ok: false, esito: 'vuoto', causa, tentativi: 0 });
const chiusa = n => ({ n, nomeRichiesto: nome(n), attempted: true, ok: true, esito: 'ok', causa: null, id: `wf-${n}`, steps: 4, tentativi: 1 });
const ANTICA = {
  generatore: 'ask-ai',
  ultimaEsecuzione: { eseguiti: 6, riusciti: 2, fermato: STOP_ANTICA },
  workflows: [chiusa(1), fallita(2, 'dialogo-aperto', 'incompleto'), chiusa(3), fallita(4, 'salvataggio-ui-non-materializzato'),
    fallita(5, 'setup_required', 'incompleto'), fallita(6, 'domanda-non-risolta'), ...[7, 8, 9, 10, 11, 12, 13].map(n => mai(n))],
};
const TUTTE = [2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
const riserva = referto => ({ items: referto.workflows.map(w => ({ name: w.nomeRichiesto })) });
// Come recover-client: gli esiti di leggiRiserva e lo stop normalizzato del referto.
const decidi = (referto, opzioni = {}) => decidiRipresaAskAi({ fermo: fermoDelReferto(referto), esiti: esitiRiserva(riserva(referto), referto), residue: 42, ...opzioni });
const numeri = d => d.voci.map(v => v.n);
const conFermo = fermato => ({ ...ANTICA, ultimaEsecuzione: { ...ANTICA.ultimaEsecuzione, fermato } });

test('causaFermo legge le forme vecchie e nuove dello stop', () => {
  for (const [fermato, attesa] of [
    [null, 'nessuno'],
    [STOP_ANTICA, 'tempo'],
    [{ motivo: 'tempo', causa: 'tempo-esaurito', deadlineAt: 'x' }, 'tempo'],
    [{ motivo: 'budget', causa: 'budget-exhausted', deadlineAt: 'x' }, 'tempo'],
    [{ motivo: 'budget', causa: 'budget-exhausted' }, 'eccezione'],
    [{ motivo: 'interrotta', causa: 'errore-route' }, 'eccezione'],
    [{ motivo: 'budget', causa: 'budget-giornaliero', residue: 0 }, 'quota'],
    [{ motivo: 'rate-limit' }, 'rate-limit'],
    [{ n: 3, messaggio: 'Rate limit', quota: '50/giorno', ripresa: null }, 'rate-limit'],
    [{ motivo: 'ui-denied' }, 'ui-denied'],
    [{ motivo: 'interrotta', signal: 'SIGTERM' }, 'interrotta'],
    [{ motivo: 'browser-closed', causa: 'browser-closed' }, 'browser'],
  ]) assert.equal(causaFermo(fermato), attesa, JSON.stringify(fermato));
});

test('harbor-bistro: tutte e undici le voci, le mai tentate col nome nuovo della causa', () => {
  const d = decidi(ANTICA);
  assert.deepEqual([d.riprendi, d.motivo, numeri(d)], [true, 'tempo', TUTTE]);
  assert.deepEqual(d.voci.find(v => v.n === 7), { n: 7, nome: nome(7), ritenta: false, causa: 'tempo-non-tentato' });
  assert.deepEqual(d.voci.find(v => v.n === 2), { n: 2, nome: nome(2), ritenta: true, causa: 'dialogo-aperto' });
});

test('decidiRipresaAskAi: una riga per caso', () => {
  const tentate = voci => ({ inviate: voci, tentate: voci });
  const attesa = { inviate: TUTTE, tentate: [], attesa: 'profilo-browser' };
  const casi = [
    ['quota: il fermo e definitivo', decidi(conFermo({ motivo: 'budget', causa: 'budget-giornaliero' })), false, 'fermo-quota', []],
    ['rate limit', decidi(conFermo({ motivo: 'rate-limit' })), false, 'fermo-rate-limit', []],
    ['eccezione del route handler', decidi(conFermo({ motivo: 'interrotta', causa: 'errore-route' })), false, 'fermo-eccezione', []],
    ['ui negata', decidi(conFermo({ motivo: 'ui-denied' })), false, 'fermo-ui-denied', []],
    ['lane finita con voci fallite: consegna come prima', decidi(conFermo(null)), false, 'fermo-nessuno', []],
    ['quota che non apre una voce', decidi(ANTICA, { residue: 1 }), false, 'quota', []],
    ['lane non ratificata', decidi(ANTICA, { ratificata: false }), false, 'lane-non-ratificata', []],
    ['tetto delle riprese', decidi(ANTICA, { riprese: Array.from({ length: MAX_RIPRESE }, () => tentate([7])) }), false, 'tetto-riprese', []],
    ['una ripresa che non ha tentato niente', decidi(ANTICA, { riprese: [{ inviate: TUTTE, tentate: [] }] }), false, 'nessun-avanzamento', []],
    ['una ripresa che ha aspettato il profilo del browser riparte', decidi(ANTICA, { riprese: [{ inviate: TUTTE, tentate: [], attesa: 'profilo-browser' }] }), true, 'tempo', TUTTE],
    ['le attese del profilo non consumano le riprese', decidi(ANTICA, { riprese: [...Array.from({ length: MAX_RIPRESE - 1 }, () => tentate([7])), ...Array.from({ length: MAX_ATTESE_PROFILO - 1 }, () => attesa)] }), true, 'tempo', TUTTE],
    ['le attese del profilo hanno un tetto loro', decidi(ANTICA, { riprese: Array.from({ length: MAX_ATTESE_PROFILO }, () => attesa) }), false, 'profilo-occupato', []],
    ['tutte chiuse', decidi({ ...ANTICA, workflows: ANTICA.workflows.map(w => chiusa(w.n)) }), false, 'niente-da-riprendere', []],
    ['setup_required ha un giro solo, le altre due', decidi(ANTICA, { riprese: [tentate([2, 4, 5, 6])] }), true, 'tempo', [2, 4, 6, 7, 8, 9, 10, 11, 12, 13]],
    ['dopo due riprese le fallite vanno a mano', decidi(ANTICA, { riprese: [tentate([2, 4, 5, 6]), tentate([2, 4, 6, 7, 8, 9, 10, 11, 12, 13])] }), true, 'tempo', [7, 8, 9, 10, 11, 12, 13]],
    ['una voce esclusa dal server non torna', decidi(ANTICA, { riprese: [{ inviate: [7], tentate: [7], escluse: [{ n: 13, causa: 'nome-occupato' }] }] }), true, 'tempo', [2, 4, 5, 6, 7, 8, 9, 10, 11, 12]],
  ];
  for (const [caso, d, riprendi, motivo, voci] of casi) assert.deepEqual([d.riprendi, d.motivo, numeri(d)], [riprendi, motivo, voci], caso);
});

test('le cause definitive o da persona non si ritentano mai', () => {
  for (const causa of ['ui-denied', 'rate-limit', 'budget-giornaliero', 'incerta', 'modificato-dopo-scrittura', 'rifiuto']) {
    const referto = { generatore: 'ask-ai', ultimaEsecuzione: { fermato: STOP_ANTICA }, workflows: [fallita(1, causa)] };
    assert.equal(decidi(referto).riprendi, false, causa);
  }
});

test('B6: conta la voce tentata davvero, misurata dopo la lane dal referto', () => {
  const dal = '2026-10-29T08:00:00.000Z';
  const dopo = { workflows: [
    { ...fallita(2, 'domanda-non-risolta'), iniziato: '2026-10-29T08:01:00.000Z' },
    { ...fallita(4, 'salvataggio-ui-non-materializzato'), iniziato: '2026-10-28T10:45:14.323Z', storico: [{}, {}] },
    { ...mai(7, 'tempo-non-tentato') },
  ] };
  assert.deepEqual(vociTentate(dopo, { inviate: [2, 4, 7], dal }), [2], 'la 4 ha solo storico allungato dalla fusione, la 7 non e partita');
  assert.deepEqual(vociTentate(null, { inviate: [2, 4, 7], dal }), [], 'la lane morta prima del referto non ha tentato niente');
  // La 2 ha cambiato causa (da dialogo aperto a domanda non risolta): e' avanzamento, la lane continua.
  const referto = { ...ANTICA, workflows: ANTICA.workflows.map(w => w.n === 2 ? fallita(2, 'domanda-non-risolta') : w) };
  const d = decidi(referto, { riprese: [{ inviate: TUTTE, tentate: vociTentate(dopo, { inviate: TUTTE, dal }) }] });
  assert.deepEqual([d.riprendi, d.motivo], [true, 'tempo']);
  assert.ok(numeri(d).includes(2), 'la 2 ha usato una ripresa su due');
});

test('B2: una voce col nome di un workflow non nostro resta fuori, anche senza il prefisso numerico', () => {
  const spec = { run: 'AI1', workflows: [], askai_reserve: [{ name: 'Rogitato - Congratulazioni', source_section: 's', reason: 'r' }, { name: 'Visita fatta', source_section: 's', reason: 'r' }] };
  const layout = planWorkflowLayout(spec, { inventory: { pipelines: [] } });
  const [rogito, visita] = layout.workflows.map(w => w.finalName);
  const d = { riprendi: true, motivo: 'tempo', voci: [{ n: 1, nome: rogito, ritenta: false, causa: 'tempo-non-tentato' }, { n: 2, nome: visita, ritenta: true, causa: 'dialogo-aperto' }] };
  for (const nomeLive of [rogito, 'Rogitato - Congratulazioni', '[AI1] rogitato - congratulazioni ']) {
    const fuori = escludiLive(d, { layout, live: [{ id: 'a-mano', name: nomeLive, status: 'draft' }], idsNostri: () => [] });
    assert.deepEqual(numeri(fuori), [2], nomeLive);
    assert.deepEqual(fuori.escluse, [{ n: 1, nome: rogito, causa: 'nome-occupato', id: 'a-mano', nomeLive }]);
  }
  const nostro = escludiLive(d, { layout, live: [{ id: 'wf-2', name: visita }], idsNostri: n => n === 2 ? ['wf-2'] : [] });
  assert.deepEqual(numeri(nostro), [1, 2], 'il workflow della voce e nostro: si continua');
  const valida = escludiLive(d, { layout, live: [], valide: new Set([1, 2]), continuabili: new Set([2]) });
  assert.deepEqual([numeri(valida), valida.escluse.map(e => e.causa)], [[2], ['workflow-valido-sul-server']]);
  const tutte = escludiLive(d, { layout, live: [{ id: 'x', name: rogito }, { id: 'y', name: visita }] });
  assert.deepEqual([tutte.riprendi, tutte.motivo], [false, 'escluse-dal-server']);
});
