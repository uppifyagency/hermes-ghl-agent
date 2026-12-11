// La forma di un pezzo di workflow, id a parte, e il confronto con un golden Ask AI.
//
// Serve al banco di prova (tests/banco-voci.test.mjs) e a `prova-voce`: il
// compilatore e Ask AI devono produrre lo stesso JSON a meno degli id. "Stesso" vuol
// dire, in quest'ordine:
//   1. stessa topologia: stessi tipi di nodo, stessi rami, nello stesso ordine;
//   2. per ogni nodo appaiato, stesse chiavi negli `attributes` (in piu' e in meno);
//   3. stessi valori dove il golden porta un valore vero (un enum, un numero, un
//      booleano) e non un segnaposto (`<step:1>`, `<testo>`, `<NOME ..., non id>`);
//   4. per i trigger: stesso tipo, stesse condizioni per campo, e un asset (calendario,
//      form, pipeline, fase) scritto con l'ID: un nome li' e' sempre una differenza,
//      anche se il golden Ask AI porta lo stesso nome, perche' il validatore lo rifiuta.
// Ogni differenza e' una stringa leggibile. Il caso le accetta solo se dichiarate,
// una per una, con il motivo (`deviazioni`).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_GHL = /^[A-Za-z0-9]{20,24}$/;
export const pareId = (v) => typeof v === 'string' && (UUID.test(v) || ID_GHL.test(v));
const segnaposto = (v) => typeof v === 'string' && /^<[^>]+>/.test(v);
const valori = (v) => [].concat(v);

/**
 * Le chiavi a punti di un oggetto. Un array di oggetti si apre per indice
 * (`branches[0].segments[0]...`); un array di valori semplici e' una foglia.
 */
function foglie(v, prefisso = '', out = new Map()) {
  if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === 'object' && !Array.isArray(x))) {
    v.forEach((x, i) => foglie(x, `${prefisso}[${i}]`, out));
    return out;
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    if (prefisso) out.set(prefisso, v);
    return out;
  }
  const chiavi = Object.keys(v).filter((k) => v[k] !== undefined);
  if (!chiavi.length && prefisso) out.set(prefisso, v);
  for (const k of chiavi) foglie(v[k], prefisso ? `${prefisso}.${k}` : k, out);
  return out;
}

/**
 * Il pezzo di workflow che appartiene a uno step: lo step, i suoi rami diretti (next
 * a array) e il primo passo di ogni ramo. E' lo stesso taglio che
 * scripts/golden-askai-estrai.mjs applica ai golden.
 */
export function sottoalbero(templates, radice) {
  const perId = new Map(templates.map((t) => [t.id, t]));
  const presi = [{ ...radice, ...(Array.isArray(radice.next) ? {} : { next: undefined }) }];
  for (const idRamo of Array.isArray(radice.next) ? radice.next : []) {
    const ramo = perId.get(idRamo);
    if (!ramo) continue;
    presi.push({ ...ramo });
    const primo = perId.get([].concat(ramo.next ?? [])[0]);
    if (primo) presi.push({ ...primo, next: undefined });
  }
  return presi;
}

/** Albero dei nodi: [{ nodo, rami: [[...], [...]] }], seguendo `next`. */
export function topologia(templates) {
  const perId = new Map(templates.map((t) => [t.id, t]));
  const figliDi = new Set(templates.flatMap((t) => [].concat(t.next ?? [])));
  const radici = templates.filter((t) => !figliDi.has(t.id));
  const visitati = new Set();
  const catena = (t) => {
    const out = [];
    let cur = t;
    while (cur && !visitati.has(cur.id)) {
      visitati.add(cur.id);
      if (Array.isArray(cur.next)) {
        out.push({ nodo: cur, rami: cur.next.map((id) => (perId.has(id) ? catena(perId.get(id)) : [])) });
        break;
      }
      out.push({ nodo: cur, rami: [] });
      cur = perId.get(cur.next);
    }
    return out;
  };
  return radici.flatMap((r) => catena(r));
}

const descrivi = (seq) => seq.map(({ nodo, rami }) => {
  const n = nodo.nodeType ? `${nodo.type}/${nodo.nodeType}` : nodo.type;
  return rami.length ? `${n}{${rami.map(descrivi).join(' | ')}}` : n;
}).join(' > ');

const CAMPI_NODO = ['type', 'nodeType', 'cat', 'workflowsActionType', 'convertToMultipath', 'conditionType', 'stepIndex'];

function confrontaNodo(c, g, dove, diff) {
  for (const k of CAMPI_NODO) {
    if (c[k] !== g[k]) diff.push(`${dove}.${k}: compilato ${JSON.stringify(c[k])}, golden ${JSON.stringify(g[k])}`);
  }
  const fc = foglie(c.attributes ?? {});
  const fg = foglie(g.attributes ?? {});
  for (const [k, vg] of fg) {
    if (!fc.has(k)) { diff.push(`${dove}.attributes.${k}: manca (golden ${JSON.stringify(vg)})`); continue; }
    const vc = fc.get(k);
    if (segnaposto(vg) || (typeof vg === 'string' && vg.includes('<testo>'))) {
      // un segnaposto di id vuole un id anche dal compilatore
      if (/^<(pipeline|fase|utente|calendario|form):|^<(UUID|ID)_\d+>$/.test(vg) && !pareId(vc)) {
        diff.push(`${dove}.attributes.${k}: il golden porta un id, il compilatore ${JSON.stringify(vc)}`);
      }
      continue;
    }
    if (JSON.stringify(vc) !== JSON.stringify(vg)) {
      diff.push(`${dove}.attributes.${k}: compilato ${JSON.stringify(vc)}, golden ${JSON.stringify(vg)}`);
    }
  }
  for (const k of fc.keys()) {
    if (!fg.has(k)) diff.push(`${dove}.attributes.${k}: in piu' (il golden non ce l'ha)`);
  }
}

/** Confronta due liste di template (compilato, golden). Restituisce le differenze. */
export function confrontaTemplates(compilati, golden) {
  const diff = [];
  const tc = topologia(compilati);
  const tg = topologia(golden);
  const sc = descrivi(tc);
  const sg = descrivi(tg);
  if (sc !== sg) diff.push(`topologia: compilato ${sc}, golden ${sg}`);
  const cammina = (a, b, dove) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = `${dove}[${i}]`;
      confrontaNodo(a[i].nodo, b[i].nodo, d, diff);
      for (let j = 0; j < Math.min(a[i].rami.length, b[i].rami.length); j++) cammina(a[i].rami[j], b[i].rami[j], `${d}.ramo${j}`);
    }
  };
  cammina(tc, tg, 'nodo');
  return diff;
}

const CAMPI_ASSET = new Set(['calendar.id', 'form.id', 'opportunity.pipelineId', 'opportunity.pipelineStageId']);

/** Confronta due trigger (compilato, golden). */
export function confrontaTrigger(c, g) {
  const diff = [];
  if (c?.type !== g?.type) diff.push(`trigger.type: compilato ${JSON.stringify(c?.type)}, golden ${JSON.stringify(g?.type)}`);
  const perCampo = (t) => new Map((t?.conditions || []).map((x) => [x.field, x]));
  const cc = perCampo(c);
  const cg = perCampo(g);
  for (const [campo, xg] of cg) {
    const xc = cc.get(campo);
    if (!xc) { diff.push(`trigger.conditions[${campo}]: manca`); continue; }
    for (const k of ['operator', 'type', 'title']) {
      if (xc[k] !== xg[k]) diff.push(`trigger.conditions[${campo}].${k}: compilato ${JSON.stringify(xc[k])}, golden ${JSON.stringify(xg[k])}`);
    }
    const forma = (v) => (Array.isArray(v) ? 'array' : typeof v);
    if (forma(xc.value) !== forma(xg.value)) {
      diff.push(`trigger.conditions[${campo}].value: compilato ${forma(xc.value)}, golden ${forma(xg.value)}`);
    }
    if (!CAMPI_ASSET.has(campo) && !valori(xg.value).some(segnaposto)
      && JSON.stringify(xc.value) !== JSON.stringify(xg.value)) {
      diff.push(`trigger.conditions[${campo}].value: compilato ${JSON.stringify(xc.value)}, golden ${JSON.stringify(xg.value)}`);
    }
  }
  for (const campo of cc.keys()) if (!cg.has(campo)) diff.push(`trigger.conditions[${campo}]: in piu' (il golden non ce l'ha)`);
  for (const [campo, xc] of cc) {
    if (CAMPI_ASSET.has(campo) && valori(xc.value).some((v) => !pareId(v))) {
      diff.push(`trigger.conditions[${campo}].value: nome al posto dell'id (${JSON.stringify(xc.value)}), il validatore risponde Referenced asset(s) missing`);
    }
  }
  return diff;
}

/**
 * Le differenze che il caso non dichiara, e le dichiarazioni che non servono piu'.
 * Una deviazione combacia se la differenza CONTIENE il testo dichiarato.
 */
export function bilancio(differenze, deviazioni = []) {
  const usate = new Set();
  const nonDichiarate = differenze.filter((d) => {
    const i = deviazioni.findIndex((x) => d.includes(x.differenza));
    if (i < 0) return true;
    usate.add(i);
    return false;
  });
  const superflue = deviazioni.filter((_, i) => !usate.has(i));
  return { nonDichiarate, superflue };
}
