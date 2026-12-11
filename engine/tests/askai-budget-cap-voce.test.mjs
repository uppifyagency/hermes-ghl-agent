import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAP_VOCE, MIN_VOCE, capVoce, generazioniResidue, prenotaGenerazione } from '../src/askai/budget.mjs';
import { eseguiLista } from '../src/run/askai-esito.mjs';

test('il tetto per voce serve le voci che il residuo consente invece di azzerarle tutte', () => {
  assert.equal(capVoce({ residue: 26, vociRimaste: 18 }), MIN_VOCE, '26 generazioni e 18 voci: il caso di oak-street-bakery del 26/10');
  assert.equal(capVoce({ residue: 1, vociRimaste: 1 }), 0, 'sotto il minimo per voce non si apre niente');
  assert.equal(capVoce({ residue: 48, vociRimaste: 2 }), CAP_VOCE, 'con budget largo resta il tetto per voce');
});

/*
 * `eseguiLista` e' appiccicosa: il primo stop di `primaPrompt` ferma tutta la lista, e
 * le voci successive non ricalcolano il budget. Per questo un tetto a zero sulla prima
 * voce non costa una voce, costa la lane intera.
 */
test('con 26 generazioni residue e 18 voci la lane ne apre tredici invece di fermarsi sulla prima', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cap-voce-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const consuma = () => prenotaGenerazione(dir, { path: '/v3/ai/message', body: '{}' });
  for (let i = 0; i < 22; i += 1) consuma();
  assert.equal(generazioniResidue(dir), 26);

  const lista = Array.from({ length: 18 }, (_, i) => ({ n: i + 1, nomeRichiesto: `[AI1R] Voce ${i + 1}` }));
  const tettoVoce = (p) => capVoce({ residue: generazioniResidue(dir), vociRimaste: lista.filter((x) => x.n >= p.n).length });
  const primaPrompt = (p) => (tettoVoce(p) ? null : { motivo: 'budget', causa: 'budget-giornaliero', residue: generazioniResidue(dir) });
  const eseguiPrompt = async (p) => {
    for (let g = 0; g < tettoVoce(p); g += 1) consuma();
    return { n: p.n, nomeRichiesto: p.nomeRichiesto, attempted: true, ok: true };
  };

  const { esiti, fermato } = await eseguiLista({ lista, eseguiPrompt, primaPrompt });

  assert.equal(esiti.filter((e) => e.attempted).length, 13, 'voci aperte');
  assert.equal(esiti.filter((e) => e.nonTentata).length, 5, 'voci non tentate');
  assert.equal(26 - generazioniResidue(dir), 25, 'generazioni consumate, mai piu delle 26 in cassa');
  assert.ok(generazioniResidue(dir) < MIN_VOCE, 'la lane si ferma solo quando il residuo non finanzia piu una voce');
  assert.equal(fermato.causa, 'budget-giornaliero');
});
