import test from 'node:test';
import assert from 'node:assert/strict';
import { causaRitentabile, rigaRiepilogo } from '../src/run/askai-esito.mjs';
import { decidiRipresaAskAi, RIPRESE_PER_CAUSA } from '../src/run/ripresa-askai.mjs';

test('i guasti riprovabili conservano il retry immediato, senza autorizzare riprese sconosciute', () => {
  for (const causa of ['auth', 'auth-denied', 'drift', 'quota', 'modificato-dopo-scrittura', 'senza-trigger', 'prova-corrente-assente', 'generazione-non-provata', 'rivalutazione-rifiutata', 'ui', 'timeout', 'causa-futura', null, undefined]) {
    assert.equal(causaRitentabile(causa), true, causa);
    const decisione = decidiRipresaAskAi({ fermo: 'tempo', residue: 42, esiti: [{ name: 'Voce', tentata: true, esito: { causa } }] });
    assert.equal(decisione.riprendi, false, causa);
  }
});

test('i fermi noti non aprono nuovi tentativi e le riprese conservano il proprio limite', () => {
  const senzaRipresa = ['ui-denied', 'rate-limit', 'incerta', 'interrotta', 'rifiuto', 'errore-protocollo', 'budget-giornaliero', 'errore-route'];
  const riprendibili = ['salvataggio-ui-assente', 'salvataggio-ui-non-materializzato', 'setup_required', 'risultato-parziale', 'domanda-testuale', 'rilettura-difforme', 'dialogo-aperto', 'tempo-esaurito', 'domanda-non-risolta'];
  for (const causa of [...senzaRipresa, ...riprendibili]) {
    assert.equal(causaRitentabile(causa), causa === 'domanda-non-risolta', causa);
    const limite = senzaRipresa.includes(causa) ? 0 : causa === 'setup_required' ? 1 : 2;
    assert.equal(RIPRESE_PER_CAUSA[causa] ?? 0, limite, causa);
    for (let fatte = 0; fatte <= 2; fatte++) {
      const decisione = decidiRipresaAskAi({ fermo: 'tempo', residue: 42,
        esiti: [{ name: 'Voce', tentata: true, esito: { causa } }],
        riprese: Array.from({ length: fatte }, () => ({ tentate: [1] })),
      });
      assert.equal(decisione.riprendi, fatte < limite, `${causa}, riprese ${fatte}`);
    }
  }
});

test('il riepilogo conserva le etichette e la causa sconosciuta leggibile', () => {
  const cause = ['senza-trigger', 'dialogo-aperto', 'setup_required', 'risultato-parziale', 'rilettura-difforme', 'modificato-dopo-scrittura', 'prova-corrente-assente', 'generazione-non-provata', 'rivalutazione-rifiutata', 'causa-futura', null];
  const esiti = cause.map((causa, i) => ({ n: i + 1, esito: 'incompleto', causa }));
  assert.equal(rigaRiepilogo(esiti), 'esito askai: 0/11 con passi; vuoti: nessuno; incompleti (senza trigger): 01,11; incompleti (dialogo aperto): 02; incompleti (setup da completare): 03; incompleti (risultato parziale): 04; incompleti (rilettura difforme): 05; incompleti (modificato dopo la nostra scrittura): 06; incompleti (osservazione corrente non verificata): 07; incompleti (generazione non provata): 08; incompleti (rivalutazione rifiutata): 09; incompleti (causa-futura): 10');
});
