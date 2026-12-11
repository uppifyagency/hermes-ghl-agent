// Opportunita' multiple per contatto nella stessa pipeline (Settings > Objects > Opportunity >
// "Allow multiple opportunities per contact").
//
// Richiesta di Camilla (20/10/2026): ogni account cliente la vuole attiva. Rotta e corpo sono
// quelli che manda la UI, catturati il 20/10 su test-location: knowledge/api/opportunita-multiple.md.

export const CHIAVE_OPPORTUNITA = 'allowDuplicateOpportunity';
export const rottaLocation = (location) => `https://services.leadconnectorhq.com/locations/${location}`;
// Ogni salvataggio della location ritimbra i `dateUpdated`, anche quelli di reseller e yext.
const attesa = (via) => via === `settings.${CHIAVE_OPPORTUNITA}` || /(^|\.)dateUpdated$/.test(via);
const oggetto = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Confronta due letture della location. Pura. `modificate` sono i valori che c'erano e sono
 * cambiati o spariti; `aggiunte` le chiavi che prima mancavano. Il PUT fa comparire i default
 * del modello GHL (permissions, reseller, locationDeleteInfo...): sono aggiunte, non modifiche.
 */
export function confrontaLocation(prima, dopo, via = '') {
  const esito = { modificate: [], aggiunte: [] };
  if (!oggetto(prima) || !oggetto(dopo)) {
    if (!attesa(via) && JSON.stringify(prima) !== JSON.stringify(dopo)) esito.modificate.push(via);
    return esito;
  }
  for (const k of Object.keys(dopo)) if (!(k in prima)) esito.aggiunte.push(via ? `${via}.${k}` : k);
  for (const k of Object.keys(prima)) {
    const figlio = via ? `${via}.${k}` : k;
    if (!(k in dopo)) { esito.modificate.push(figlio); continue; }
    const sotto = confrontaLocation(prima[k], dopo[k], figlio);
    esito.modificate.push(...sotto.modificate);
    esito.aggiunte.push(...sotto.aggiunte);
  }
  return esito;
}

/** Legge, attiva se serve e rilegge, confrontando l'intera location. Non lancia. */
export async function attivaOpportunitaMultiple({ ghl, location, apply = false, pausa = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  try {
    const leggi = async () => {
      const r = await ghl('GET', rottaLocation(location), { raw: true });
      if (!r.ok) throw new Error(`lettura della location: HTTP ${r.status}`);
      if (!oggetto(r.data?.location?.settings)) throw new Error('la location letta non ha il campo settings');
      return r.data.location;
    };
    const locPrima = await leggi();
    const prima = locPrima.settings[CHIAVE_OPPORTUNITA] === true;
    if (prima) return { esito: 'attivo', prima, motivo: 'gia\' attiva' };
    const body = { [CHIAVE_OPPORTUNITA]: true };
    if (!apply) return { esito: 'dry-run', prima, body };
    const scritto = await ghl('PUT', rottaLocation(location), { body, raw: true });
    if (!scritto.ok) return { esito: 'fallito', prima, motivo: `PUT HTTP ${scritto.status}` };
    // La lettura subito dopo il PUT puo' restituire ancora il valore vecchio (visto il 20/10).
    let locDopo = await leggi();
    for (let i = 0; i < 3 && locDopo.settings[CHIAVE_OPPORTUNITA] !== true; i++) {
      await pausa(2000);
      locDopo = await leggi();
    }
    const dopo = locDopo.settings[CHIAVE_OPPORTUNITA] === true;
    const { modificate, aggiunte } = confrontaLocation(locPrima, locDopo);
    const base = { prima, dopo, aggiunte };
    if (modificate.length) return { esito: 'fallito', ...base, modificate, motivo: `la scrittura ha cambiato anche ${modificate.join(', ')}` };
    return { esito: dopo ? 'attivo' : 'fallito', ...base, motivo: dopo ? 'riletta attiva dal server' : 'la rilettura la da\' ancora spenta' };
  } catch (error) {
    return { esito: 'fallito', motivo: error.message };
  }
}

/** La riga per il revisore quando il passo non ha attivato l'impostazione. */
export function rigaManualeOpportunita(esito) {
  if (!esito || esito.esito !== 'fallito') return null;
  return `Opportunita' multiple per contatto: attivarle a mano (Settings > Objects > Opportunity > Allow multiple opportunities per contact, poi Save changes). Il bot non l'ha fatto: ${esito.motivo}.`;
}
