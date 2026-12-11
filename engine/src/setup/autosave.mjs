// Salvataggio automatico dei workflow della location (Automation > Global Workflow Settings > Auto save).
//
// La lane Ask AI salva il candidato da sola solo se questa impostazione e' attiva: spenta, il
// candidato resta "Non salvato" sul canvas e la riserva chiude a 0 passi (Accademia, 19/10/2026).
// Rotta, corpo e prova in knowledge/api/autosave-workflow.md.

export const rottaAutoSave = (location) => `https://backend.leadconnectorhq.com/workflow/${location}/auto-save/settings`;

/** Legge, accende se serve e rilegge. Non lancia: l'esito va nella consegna. */
export async function attivaAutoSave({ ghl, location, apply = false }) {
  try {
    const leggi = async () => {
      const r = await ghl('GET', rottaAutoSave(location), { raw: true });
      if (!r.ok) throw new Error(`lettura dell'impostazione: HTTP ${r.status}`);
      return r.data?.isActive === true;
    };
    const prima = await leggi();
    if (prima) return { esito: 'attivo', prima, motivo: 'gia\' attivo' };
    if (!apply) return { esito: 'dry-run', prima, body: { isActive: true } };
    const scritto = await ghl('PUT', rottaAutoSave(location), { body: { isActive: true }, raw: true });
    if (!scritto.ok) return { esito: 'fallito', prima, motivo: `PUT HTTP ${scritto.status}` };
    const dopo = await leggi();
    return { esito: dopo ? 'attivo' : 'fallito', prima, dopo, motivo: dopo ? 'riletto attivo dal server' : 'la rilettura lo da\' ancora spento' };
  } catch (error) {
    return { esito: 'fallito', motivo: error.message };
  }
}

/** La riga per il revisore quando il passo non ha acceso il salvataggio automatico. */
export function rigaManualeAutoSave(esito) {
  if (!esito || esito.esito !== 'fallito') return null;
  return `Salvataggio automatico dei workflow: attivarlo a mano (Automazioni > Global Workflow Settings > Auto save). Il bot non l'ha fatto: ${esito.motivo}.`;
}
