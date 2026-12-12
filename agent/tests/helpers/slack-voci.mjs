// Le voci del messaggio Slack (src/turno/messaggio-slack.mjs) senza il numero: i test non dipendono
// dall'ordine dei gruppi.
const senzaNumero = riga => riga.replace(/^\d+\. /, '');

export const voci = testo => testo.split('\n').filter(riga => /^\d+\. /.test(riga)).map(senzaNumero);

/** Le voci del gruppo che comincia con `titolo`, qualunque sia la sua posizione; null se manca. */
export const gruppo = (testo, titolo) => testo.split('\n\n').find(blocco => blocco.startsWith(titolo))?.split('\n').slice(1).map(senzaNumero) ?? null;
