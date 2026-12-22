const nomi = ['Source', 'Medium', 'Campaign', 'Term', 'Content'].map(s => 'UTM ' + s);
const chiave = s => String(s ?? '').toLowerCase().replace(/[\s_-]/g, '');
const contatto = f => (f.model || 'contact') === 'contact';
const corrisponde = (f, name) => contatto(f) && (chiave(f.name) === chiave(name) ||
  chiave(f.fieldKey) === 'contact.' + chiave(name));

export const nomeUtm = f => contatto(f) && nomi.find(name => chiave(f.name) === chiave(name));

/** Il campo contatto che porta quel parametro, o undefined se manca o e' ambiguo. */
export function campoUtm(inventario, name) {
  const hits = inventario.filter(f => corrisponde(f, name));
  return hits.length === 1 && hits[0].dataType === 'TEXT' &&
    !nomi.some(altro => altro !== name && corrisponde(hits[0], altro)) ? hits[0] : undefined;
}

export function campiUtm(dichiarati, inventario) {
  const aggiungi = [], dichiaratiMancanti = [], presenti = [], note = [];
  for (const name of nomi) {
    const esistenti = inventario.filter(f => corrisponde(f, name));
    const richiesti = dichiarati.filter(f => nomeUtm(f) === name);
    if (richiesti.length > 1 || (richiesti.length && richiesti[0].dataType !== 'TEXT')) {
      note.push(name + ' — controllare il tipo o i duplicati nello spec.');
    }
    if (esistenti.length) {
      const campo = campoUtm(inventario, name);
      if (campo) presenti.push(campo.name);
      else note.push(name + ' — verificare campi contatto ambigui o di tipo diverso da TEXT.');
    } else if (richiesti.length === 1) dichiaratiMancanti.push(richiesti[0]);
    else if (!richiesti.length) aggiungi.push({ name, dataType: 'TEXT', model: 'contact' });
  }
  return { aggiungi, presenti, note, daCreare: [...dichiaratiMancanti, ...aggiungi] };
}
