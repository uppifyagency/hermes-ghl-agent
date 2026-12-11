// Destinatari ammessi per una voce della lane Ask AI. La lane non ha uno spec:
// la fonte e' il prompt della voce contro gli utenti dell'inventario che
// la lane ha gia' (askai-run.mjs:786), piu' setup.user_map e l'utente di servizio.
// Un nome che corrisponde a piu' utenti, o a nessuno, non entra: la notifica va in review.

const norm = t => ` ${String(t ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const email = t => String(t ?? '').trim().toLowerCase();
// Come contestoVoce (rispondente.mjs:79): name, poi nome e cognome.
const nomeDi = u => u.name || u.nome || [u.firstName, u.lastName].filter(Boolean).join(' ');

/**
 * @param {{ testo: string, utenti: {id: string, email?: string, name?: string, nome?: string, firstName?: string, lastName?: string}[],
 *           userMap?: Record<string, string>, servizio?: string|null }} input
 * @returns {{ ammessi: string[], scartati: {chiave: string, motivo: string}[] }}
 */
export function destinatariAmmessiDaVoce({ testo, utenti = [], userMap = {}, servizio = null }) {
  const perNome = new Map();
  for (const u of utenti) {
    const n = norm(nomeDi(u)).trim();
    if (n.split(' ').length < 2) continue; // un nome solo ("Bakery") non identifica nessuno
    perNome.set(n, [...(perNome.get(n) ?? []), u.id]);
  }
  const ammessi = new Set(servizio ? [servizio] : []), scartati = [];
  const t = norm(testo);
  for (const [n, ids] of perNome) {
    if (!t.includes(` ${n} `)) continue;
    if (ids.length === 1) ammessi.add(ids[0]); else scartati.push({ chiave: n, motivo: `ambiguo: ${ids.length} utenti` });
  }
  for (const [chiave, valore] of Object.entries(userMap ?? {})) {
    const v = String(valore ?? '').trim();
    const perId = utenti.filter(u => u.id === v), perEmail = utenti.filter(u => u.email && email(u.email) === email(v));
    const ids = perId.length ? perId.map(u => u.id) : perEmail.length ? perEmail.map(u => u.id) : (perNome.get(norm(v).trim()) ?? []);
    if (ids.length === 1) ammessi.add(ids[0]); else scartati.push({ chiave, motivo: ids.length ? `ambiguo: ${ids.length} utenti` : 'non risolto' });
  }
  return { ammessi: [...ammessi].sort(), scartati };
}
