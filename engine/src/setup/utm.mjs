const nomi = ['Source', 'Medium', 'Campaign', 'Term', 'Content'].map(s => 'UTM ' + s);
// Il team compila gli UTM a volte sul contatto, a volte solo sull'opportunità (22/12/2026).
const modelli = ['contact', 'opportunity'];
const chiave = s => String(s ?? '').toLowerCase().replace(/[\s_-]/g, '');
const modello = f => f.model || 'contact';
const corrisponde = (f, name, model) => modello(f) === model && (chiave(f.name) === chiave(name) ||
  chiave(f.fieldKey) === model + '.' + chiave(name));
const etichetta = (name, model) => name + (model === 'contact' ? ' (contatto)' : ' (opportunità)');

export const nomeUtm = f => nomi.find(name => chiave(f.name) === chiave(name));

/** Il campo di quel modello che porta quel parametro, o undefined se manca o e' ambiguo. */
export function campoUtm(inventario, name, model = 'contact') {
  const hits = inventario.filter(f => corrisponde(f, name, model));
  return hits.length === 1 && hits[0].dataType === 'TEXT' &&
    !nomi.some(altro => altro !== name && corrisponde(hits[0], altro, model)) ? hits[0] : undefined;
}

export function campiUtm(dichiarati, inventario) {
  const aggiungi = [], dichiaratiMancanti = [], presenti = [], note = [];
  for (const model of modelli) for (const name of nomi) {
    const esistenti = inventario.filter(f => corrisponde(f, name, model));
    const richiesti = dichiarati.filter(f => modello(f) === model && nomeUtm(f) === name);
    if (richiesti.length > 1 || (richiesti.length && richiesti[0].dataType !== 'TEXT')) {
      note.push(etichetta(name, model) + ': controllare il tipo o i duplicati nello spec.');
    }
    if (esistenti.length) {
      const campo = campoUtm(inventario, name, model);
      if (campo) presenti.push(etichetta(campo.name, model));
      else note.push(etichetta(name, model) + ': verificare campi ambigui o di tipo diverso da TEXT.');
    } else if (richiesti.length === 1) dichiaratiMancanti.push(richiesti[0]);
    else if (!richiesti.length) aggiungi.push({ name, dataType: 'TEXT', model });
  }
  return { aggiungi, presenti, note, daCreare: [...dichiaratiMancanti, ...aggiungi] };
}
