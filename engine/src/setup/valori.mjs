// Custom value della location dal blocco `setup.custom_values` dello spec (famiglia 2).
//
//   "setup": { "custom_values": [ { "name": "Link prenotazione", "value": "https://..." } ] }
//
// Servono a `update_custom_value` (src/compile/azioni/tempo.mjs), che vuole l'id di un
// custom value esistente. La rotta e' della mappa di scrittura, provata su test-location
// (knowledge/api/mappa-scrittura.md § Custom value): POST 201, GET lista (a consistenza
// differita: riletto al terzo tentativo), PUT 200, DELETE 200. Qui si usano solo POST e
// GET: un custom value che esiste gia' con lo stesso nome si riusa, non si riscrive,
// perche' il suo valore puo' essere usato nei testi del cliente.

const norm = (s) => String(s ?? '').trim().toLowerCase();

/** Errori di forma del blocco, prima di qualunque scrittura. */
export function erroriValori(want = []) {
  const errori = [];
  if (!Array.isArray(want)) return ['setup.custom_values deve essere una lista'];
  const visti = new Set();
  for (const v of want) {
    if (!v || typeof v !== 'object' || typeof v.name !== 'string' || !v.name.trim()) {
      errori.push('custom value senza "name"');
      continue;
    }
    if (typeof v.value !== 'string' || !v.value.trim()) errori.push(`custom value "${v.name}" senza "value": il server lo crea vuoto e i testi che lo usano restano bianchi`);
    if (visti.has(norm(v.name))) errori.push(`custom value duplicato: "${v.name}"`);
    visti.add(norm(v.name));
  }
  return errori;
}

/**
 * Cosa manca, confrontando per nome (senza maiuscole e spazi ai bordi) con la lista della
 * location. Un custom value che esiste gia' si riusa e NON si riscrive: il suo valore puo'
 * essere nei testi del cliente. Se il valore attuale e' diverso da quello dello spec, va
 * in `diversi`, e setup lo mette in checklist manuale: decide una persona.
 * `existing` deve portare `value` (leggiValori); l'inventario di discover porta solo id e nome.
 */
export function pianificaValori(want = [], existing = []) {
  const missing = [];
  const reused = [];
  const diversi = [];
  for (const v of want) {
    const hit = existing.find((e) => norm(e.name) === norm(v.name));
    if (!hit) { missing.push(v); continue; }
    // come diff() di setup.mjs: si segnala solo il riuso con un nome scritto diverso
    if (hit.name !== v.name) reused.push({ wanted: v.name, existing: hit.name, id: hit.id });
    if (hit.value !== v.value) diversi.push({ name: hit.name, id: hit.id, attuale: hit.value ?? null, voluto: v.value });
  }
  return { missing, reused, diversi };
}

/** La lista dei custom value col loro valore attuale. Un errore di lettura ferma il setup. */
export async function leggiValori(pit, location) {
  const r = await pit('GET', `/locations/${location}/customValues`);
  const lista = r.data?.customValues;
  if (!r.ok || !Array.isArray(lista)) throw new Error(`read-back customValues fallito: ${r.status}`);
  return lista.map((x) => ({ id: x.id, name: x.name, value: x.value }));
}

/**
 * Crea i custom value mancanti e li rilegge dalla lista. `pit` e' il canale di setup
 * (client.mjs: ricade sulla sessione admin senza PIT, passa dal guard e dall'audit).
 */
export async function creaValori(missing, { pit, location, log = () => {}, attese = 8, pausa = 1500 }) {
  const created = [];
  const failed = [];
  for (const v of missing) {
    const r = await pit('POST', `/locations/${location}/customValues`, { body: { name: v.name, value: v.value } });
    const id = r.data?.customValue?.id ?? r.data?.id ?? r.data?._id;
    if (!r.ok || !id) {
      failed.push({ kind: 'custom-value', name: v.name, status: r.status, error: r.ok ? 'ID non restituito' : JSON.stringify(r.data).slice(0, 200) });
      log(`✗ custom value "${v.name}": ${r.status}`);
      continue;
    }
    created.push({ name: v.name, id });
  }
  if (!created.length) return { created, failed };
  let lista = [];
  for (let i = 1; i <= attese; i++) {
    const r = await pit('GET', `/locations/${location}/customValues`);
    lista = Array.isArray(r.data?.customValues) ? r.data.customValues : [];
    if (created.every((c) => lista.some((x) => x.id === c.id))) break;
    if (i < attese) await new Promise((ok) => setTimeout(ok, pausa));
  }
  const confermati = [];
  for (const c of created) {
    const letto = lista.find((x) => x.id === c.id);
    const voluto = missing.find((v) => v.name === c.name);
    if (!letto) failed.push({ kind: 'custom-value-readback', name: c.name, error: '201 ma non riletto dalla lista' });
    else if (letto.value !== voluto.value) failed.push({ kind: 'custom-value-readback', name: c.name, error: `valore riletto diverso: ${JSON.stringify(letto.value)}` });
    else { confermati.push(c); log(`✓ custom value "${c.name}" (${c.id})`); }
  }
  return { created: confermati, failed };
}
