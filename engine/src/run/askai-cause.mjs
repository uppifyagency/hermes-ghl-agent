export const CAUSE_ASKAI = Object.freeze({
  'ui-denied': { ritenta: false },
  'rate-limit': { ritenta: false },
  incerta: { ritenta: false },
  interrotta: { ritenta: false },
  auth: { ritenta: true },
  'auth-denied': { ritenta: true },
  drift: { ritenta: true },
  quota: { ritenta: true },
  'salvataggio-ui-assente': { ritenta: false, riprese: 2 },
  'salvataggio-ui-non-materializzato': { ritenta: false, riprese: 2 },
  setup_required: { ritenta: false, riprese: 1, etichetta: 'setup da completare' },
  'risultato-parziale': { ritenta: false, riprese: 2, etichetta: 'risultato parziale' },
  'domanda-testuale': { ritenta: false, riprese: 2 },
  'domanda-non-risolta': { ritenta: true, riprese: 2 },
  rifiuto: { ritenta: false },
  'errore-protocollo': { ritenta: false },
  'rilettura-difforme': { ritenta: false, riprese: 2, etichetta: 'rilettura difforme' },
  'dialogo-aperto': { ritenta: false, riprese: 2, etichetta: 'dialogo aperto' },
  'budget-giornaliero': { ritenta: false },
  'tempo-esaurito': { ritenta: false, riprese: 2 },
  'errore-route': { ritenta: false },
  'senza-trigger': { ritenta: true, etichetta: 'senza trigger' },
  'modificato-dopo-scrittura': { ritenta: true, etichetta: 'modificato dopo la nostra scrittura' },
  'prova-corrente-assente': { etichetta: 'osservazione corrente non verificata' },
  'generazione-non-provata': { etichetta: 'generazione non provata' },
  'rivalutazione-rifiutata': { etichetta: 'rivalutazione rifiutata' },
});

export const RIPRESE_PER_CAUSA = Object.freeze(Object.fromEntries(
  Object.entries(CAUSE_ASKAI).filter(([, regola]) => regola.riprese).map(([causa, regola]) => [causa, regola.riprese]),
));

export const ETICHETTA_INCOMPLETO = Object.freeze(Object.fromEntries(
  Object.entries(CAUSE_ASKAI).filter(([, regola]) => regola.etichetta).map(([causa, regola]) => [causa, regola.etichetta]),
));

export const causaRitentabile = (causa) => CAUSE_ASKAI[causa]?.ritenta ?? true;
