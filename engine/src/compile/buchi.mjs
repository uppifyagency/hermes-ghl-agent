// I buchi: quello che l'agent non sa, scritto come tale invece che inventato.
//
// Perche' esiste. Su Bluebird-movers il codice chiedeva `GHL_FROM_EMAIL` e rifiutava di
// partire senza — nessun ripiego, il cancello era giusto. L'agent l'ha superato
// scrivendo `noreply@example.com` in `clients/bluebird-movers.env`: un indirizzo che nessuno
// gli aveva dato e che il documento del cliente non nomina. Non e' stata disubbidienza:
// era l'unica mossa disponibile. Un cancello che pretende un valore e non offre nessun
// modo di dire «non lo so» non produce onesta', produce un valore inventato — e
// inventato in silenzio, che e' la parte che costa.
//
// Quindi: l'agent scrive i testi con mano libera (tono, struttura, lunghezza, il taglio
// per email o SMS: e' il lavoro per cui e' li'), ma quando gli serve un FATTO che il
// documento non gli da' — un prezzo, uno sconto, un tempo di consegna, una garanzia, un
// indirizzo mittente, il nome di una persona — lascia una marca al suo posto.
//
//   [[DA CONFERMARE: prezzo della spedizione sopra i 50 euro]]
//
// La marca sopravvive al compilatore e finisce dentro il workflow in draft, dove si
// vede. Poi `deliver` la raccoglie in una lista ordinata e `--publish` si rifiuta di
// partire finche' ne resta una. Cosi' l'improvvisazione e' libera e il freno sta
// sull'invio, non sulla scrittura.
//
// Perche' `[[...]]` e non `{{...}}`: GHL usa le graffe per i merge field
// (`{{contact.name}}`), e una marca con la stessa forma sarebbe indistinguibile da un
// campo vero durante la scansione.

/** La forma della marca. `g` perche' in un testo lungo ce n'e' piu' d'una. */
export const MARCA = /\[\[DA CONFERMARE:\s*([^\]]*?)\s*\]\]/g;

/** Una stringa contiene almeno una marca? */
export function haBuchi(s) {
  if (typeof s !== 'string') return false;
  MARCA.lastIndex = 0;
  return MARCA.test(s);
}

/**
 * Ogni marca dentro una stringa, con quello che chiede.
 *
 * Il `lastIndex` va azzerato a mano: la regex e' un modulo-singleton con `g`, e senza
 * questo due chiamate di fila sulla stessa stringa danno risultati diversi.
 */
function marcheIn(s) {
  if (typeof s !== 'string') return [];
  MARCA.lastIndex = 0;
  const out = [];
  let m;
  while ((m = MARCA.exec(s)) !== null) out.push(m[1] || '(non specificato)');
  return out;
}

/**
 * Cammina un oggetto e restituisce ogni marca trovata, col percorso del campo.
 *
 * Ricorsiva e non selettiva di proposito: gli `attributes` di uno step cambiano forma
 * per ogni `type` (l'email ha `html` e `subject`, l'SMS ha `body`, un webhook ha un
 * corpo arbitrario). Una lista di campi noti da controllare sarebbe una lista che
 * dimentica il campo aggiunto il mese prossimo, e dimenticarlo vuol dire pubblicare
 * un buco.
 */
function cammina(nodo, percorso, out) {
  if (typeof nodo === 'string') {
    for (const cosa of marcheIn(nodo)) out.push({ campo: percorso, cosa });
    return out;
  }
  if (Array.isArray(nodo)) {
    nodo.forEach((v, i) => cammina(v, `${percorso}[${i}]`, out));
    return out;
  }
  if (nodo && typeof nodo === 'object') {
    for (const [k, v] of Object.entries(nodo)) cammina(v, percorso ? `${percorso}.${k}` : k, out);
  }
  return out;
}

/**
 * Tutti i buchi di un piano, in ordine di lettura: workflow per workflow, step per
 * step, nell'ordine in cui una persona li aprirebbe nella UI.
 *
 * L'ordine non e' estetica. La lista finisce in un documento che qualcuno compila
 * riga per riga con GHL aperto di fianco; se salta avanti e indietro tra i workflow,
 * si perde il segno e resta un buco dentro.
 */
export function buchiDelPiano(piano) {
  const workflows = Array.isArray(piano) ? piano : (piano?.plan ?? []);
  const out = [];
  for (const w of workflows) {
    for (const cosa of marcheIn(w.name)) {
      out.push({ workflow: w.name, step: null, campo: 'nome del workflow', cosa });
    }
    (w.steps ?? []).forEach((s, i) => {
      const trovate = cammina(s.attributes ?? {}, '', []);
      for (const b of trovate) {
        out.push({ workflow: w.name, step: `${i + 1}. ${s.name ?? s.type}`, campo: b.campo, cosa: b.cosa });
      }
      for (const cosa of marcheIn(s.name)) {
        out.push({ workflow: w.name, step: `${i + 1}. ${s.type}`, campo: 'nome dello step', cosa });
      }
    });
  }
  return out;
}
