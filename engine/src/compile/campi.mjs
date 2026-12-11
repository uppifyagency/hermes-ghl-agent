// I campi custom nei testi liberi dello spec (body, subject, title, html).
//
// L'autore cita un campo per nome, `[[CAMPO: Indirizzo di partenza]]`, e il compilatore
// scrive il merge tag con la chiave letta dall'inventario, `{{opportunity.indirizzo_di_partenza}}`.
// La chiave non si calcola dal nome: lo slug di GHL toglie gli accenti senza traslitterare
// e le collisioni sono ignote. Un campo creato dal setup della stessa run ha la chiave
// solo dopo il POST, quindi in dry-run il riferimento resta com'e' e si risolve all'apply.
//
// Questo modulo tiene solo la sintassi. Se un campo esiste, e con che chiave, lo decide
// il Resolver di compile.mjs, accanto agli altri nomi della location.

export const FORMA_CAMPO = '[[CAMPO: <nome esatto del campo>]]';

/** Il nome che il compilatore stesso scrive in una nuova opportunita'. */
export const NOME_CONTATTO = '{{contact.name}}';

const RIFERIMENTO = /\[\[\s*CAMPO\s*:\s*([^\]]*?)\s*\]\]/g;
const QUASI_RIFERIMENTO = /\[\[\s*CAMPO\b(?!\s*:)/i;
const MERGE_TAG = /\{\{\s*(contact|opportunity)\.([A-Za-z0-9_]+)/g;

/**
 * Una copia di `valore` con ogni `[[CAMPO: nome]]` sostituito da cio' che `risolvi` ritorna
 * (il riferimento resta se ritorna null), e ogni `{{contact|opportunity.x}}` grezzo passato
 * a `grezzo`. `passo` e' il nome dello step piu' vicino, per i messaggi. Senza riferimenti
 * torna lo stesso oggetto: chi confronta gli step per identita' non vede differenze.
 * @param {{ risolvi: (nome: string, passo: string) => string|null,
 *           grezzo: (modello: string, chiave: string, passo: string) => void,
 *           malformato: (testo: string, passo: string) => void }} politica
 */
export function campiNeiTesti(valore, politica, passo = '') {
  if (typeof valore === 'string') {
    for (const [, modello, chiave] of valore.matchAll(MERGE_TAG)) politica.grezzo(modello, chiave, passo);
    const sostituito = valore.replace(RIFERIMENTO, (intero, nome) => politica.risolvi(nome, passo) ?? intero);
    if (QUASI_RIFERIMENTO.test(sostituito.replace(RIFERIMENTO, ''))) politica.malformato(valore, passo);
    return sostituito;
  }
  if (Array.isArray(valore)) {
    const copia = valore.map((v) => campiNeiTesti(v, politica, passo));
    return copia.some((v, i) => v !== valore[i]) ? copia : valore;
  }
  if (valore && typeof valore === 'object') {
    const qui = typeof valore.type === 'string' && typeof valore.name === 'string' ? valore.name : passo;
    let cambiato = false;
    const copia = {};
    for (const [k, v] of Object.entries(valore)) {
      copia[k] = campiNeiTesti(v, politica, qui);
      cambiato ||= copia[k] !== v;
    }
    return cambiato ? copia : valore;
  }
  return valore;
}

/** I nomi dei campi ancora citati come riferimento dentro un valore qualunque. */
export function riferimentiAperti(valore, out = []) {
  if (typeof valore === 'string') for (const [, nome] of valore.matchAll(RIFERIMENTO)) out.push(nome);
  else if (Array.isArray(valore)) valore.forEach((v) => riferimentiAperti(v, out));
  else if (valore && typeof valore === 'object') Object.values(valore).forEach((v) => riferimentiAperti(v, out));
  return out;
}

const parole = (s) => new Set(String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .split(/[^a-z0-9]+/).filter((p) => p.length >= 3));
const compatto = (s) => [...parole(s)].join('');

/** Al massimo cinque nomi che somigliano a `cercato`, per un messaggio che propone la correzione. */
export function nomiVicini(cercato, nomi) {
  const voluto = parole(cercato);
  const unito = compatto(cercato);
  return nomi.map((nome) => {
    const sue = parole(nome);
    const comuni = [...voluto].filter((p) => sue.has(p) || [...sue].some((s) => s.startsWith(p) || p.startsWith(s))).length;
    const suo = compatto(nome);
    const contiene = unito && suo && (suo.includes(unito) || unito.includes(suo)) ? 2 : 0;
    return { nome, punti: comuni + contiene };
  }).filter((x) => x.punti > 0).sort((a, b) => b.punti - a.punti).slice(0, 5).map((x) => x.nome);
}
