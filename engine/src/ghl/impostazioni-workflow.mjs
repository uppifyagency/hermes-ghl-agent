/** Le impostazioni di primo livello che la lane Ask AI rilegge e confronta col candidato. */
export const CHIAVI_IMPOSTAZIONI = Object.freeze(['allowMultiple', 'allowMultipleOpportunity', 'stopOnResponse', 'autoMarkAsRead', 'timezone', 'window', 'senderAddress']);

/*
 * Senza la seconda spunta il secondo deal di un contatto non avvia il workflow, anche se la
 * location ammette piu' opportunita' (knowledge/api/opportunita-multiple.md). Restano fuori da
 * `impronta`: aggiungerle cambierebbe l'impronta di ogni workflow gia' consegnato, e il
 * cancello della ri-run lo leggerebbe come modificato.
 */
export const IMPOSTAZIONI_WORKFLOW = Object.freeze({ allowMultiple: true, allowMultipleOpportunity: true });
export const impostazioniDi = (wf) => Object.fromEntries(Object.keys(IMPOSTAZIONI_WORKFLOW).map((k) => [k, wf?.[k] ?? null]));
export const impostazioniDifformi = (lette) => Object.entries(IMPOSTAZIONI_WORKFLOW).filter(([k, v]) => lette?.[k] !== v).map(([k]) => k);
