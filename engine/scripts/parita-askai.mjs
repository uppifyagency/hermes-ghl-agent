// Parita' fra la lane API (compilatore) e Ask AI: cosa Ask AI sa scrivere, cosa il
// compilatore sa scrivere, e per cio' che manca dove sta gia' una forma vera.
//
//   node scripts/parita-askai.mjs            # riscrive knowledge/azioni/parita-askai.json
//   node scripts/parita-askai.mjs --stdout   # stampa senza scrivere
//
// Non chiama GHL: legge solo file locali della VM (le catture Ask AI stanno in
// `artifacts/`, che e' gitignorato). Si rilancia dopo ogni giro di generazioni della
// fase 2: le forme nuove entrano da sole, in ordine di priorita' delle fonti.
//
// Forma vera = un'azione o un trigger che il server ha TENUTO: il tipo compare nel
// `readback.json` scritto da askai-run rileggendo il workflow dopo il salvataggio,
// oppure la campagna dell'11/09 l'ha data `piena`. Uno step visto solo nello stream
// SSE e' una proposta di Ask AI, non una prova: finisce in `esempioAskAi`.
//
// Dal 23/09 la fonte prima sono i golden `tests/fixtures/golden-askai/par-*.json`
// (fase 2, `node bin/ghl.mjs golden-askai`): la forma riletta dal server, normalizzata,
// in git. Un golden `rifiutata` non e' forma vera ma porta l'errore del server (`golden`).
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copertura, vociAzioni, vociTrigger } from '../src/compile/registro.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/*
 * Le fonti delle catture Ask AI, in ordine di priorita'. `riletto: false` vuol dire
 * che il readback di quella cartella NON prova la forma di Ask AI: la lane ritirata
 * `run-ask-ai.mjs` (askAi, 09/09) riscriveva il piano del compilatore sopra l'output.
 */
export const FONTI_ASKAI = [
  { fonte: 'askai-era-2026-09-23', dir: 'artifacts/northwind-realty/askai', riletto: true },
  { fonte: 'askai-era-archivio', dir: 'artifacts/_archivio', riletto: true },
  { fonte: 'askai-test-location', dir: 'artifacts/test-location/askai', riletto: true },
  { fonte: 'askai-test-location-era', dir: 'artifacts/test-location/askai-northwind-realty', riletto: true },
  { fonte: 'askai-cattura-catalogo', dir: 'artifacts/test-location/ai-builder', riletto: false },
  { fonte: 'askai-lane-ritirata-09-09', dir: 'artifacts/test-location/askAi', riletto: false },
];

/*
 * Cio' che il compilatore scrive oggi: tipo GHL finale (con la variante, `wait:time`) ->
 * nome nello spec. Ricavato dal registro (src/compile/registro.mjs, `copertura()`), non
 * scritto a mano: una voce nuova entra qui da sola. Resta a mano solo `if_else`, il tipo
 * di Ask AI che il compilatore non scrive (scrive `router`).
 */
function compilatoreDalRegistro() {
  const { action, trigger } = copertura();
  const note = new Map(vociAzioni().filter((v) => v.nota).flatMap((v) => v.ghl.map((g) => [g, v.nota])));
  for (const [g, c] of Object.entries(action)) if (note.has(g)) c.nota = note.get(g);
  action.if_else = {
    spec: 'if_else',
    parziale: 'il compilatore scrive `router` (condizioni di tag, opportunita\', campi); Ask AI scrive `if_else` v2 con ramo branch-no',
    provatoCome: 'router',
  };
  return { action, trigger };
}
export const COMPILATORE = compilatoreDalRegistro();

/*
 * Lo stato finale di una voce, dalle prove dal vivo su test-location
 * (artifacts/test-location/prova-voce/<caso>.json, `node bin/ghl.mjs prova-voce`).
 */
export const STATI = {
  'provata-dal-vivo': 'provata dal vivo',
  'valida-solo-con-integrazione': "valida solo con un'integrazione o un asset del cliente",
  'collegata-non-provata': 'collegata, non provata dal vivo',
  'non-ricostruibile': 'non ricostruibile',
};

/** Perche' una voce collegata non ha una prova dal vivo su test-location. */
export const MOTIVI_NON_PROVATA = {
  copy_contact_to_subaccount: 'copia un contatto in un\'altra location: serve una destinazione in locations.allow.json con allowWrite e copyContactsFrom (verificaCopia in contatto.mjs), che test-location non ha. Provata solo offline (famiglia1-rami.test.mjs).',
};

/**
 * I referti di prova-voce -> per chiave (tipo GHL con variante) i casi passati e quelli
 * bocciati con l'errore del server. Una chiave passa se compare in un caso passato
 * (anche come passo di contorno); una bocciatura conta solo per le chiavi della voce
 * provata, non per l'sms dentro un suo ramo.
 */
export function leggiProve(root = ROOT, dir = 'artifacts/test-location/prova-voce') {
  const prove = new Map();
  const cartella = join(root, dir);
  if (!existsSync(cartella)) return prove;
  const voci = new Map([
    ...vociAzioni().map((v) => [`azione:${v.spec}`, v.ghl]),
    ...vociTrigger().map((v) => [`trigger:${v.kind}`, v.ghl]),
  ]);
  const voce = (kind, chiave) => {
    if (!prove.has(`${kind}:${chiave}`)) prove.set(`${kind}:${chiave}`, { passate: [], bocciate: [] });
    return prove.get(`${kind}:${chiave}`);
  };
  for (const f of readdirSync(cartella).filter((x) => x.endsWith('.json')).sort()) {
    let r;
    try { r = JSON.parse(readFileSync(join(cartella, f), 'utf8')); } catch { continue; }
    if (!r?.esito || !r.mandati) continue;
    const caso = f.replace(/\.json$/, '');
    const azioni = new Set((r.mandati.steps || []).map(chiaveAzione));
    const trigger = new Set((r.mandati.triggers || []).map((t) => t.type));
    const propri = new Set(voci.get(`${r.tipo === 'trigger' ? 'trigger' : 'azione'}:${r.voce}`) || []);
    const data = String(r.provatoIl || '').slice(0, 10);
    if (r.esito === 'passata') {
      for (const k of azioni) voce('action', k).passate.push({ caso, data });
      for (const k of trigger) voce('trigger', k).passate.push({ caso, data });
      continue;
    }
    const errore = r.validate?.ok === false && r.validate?.message
      ? `validate ${r.validate.status}: ${r.validate.message}`
      : (r.problemi || [])[0] || r.esito;
    const kind = r.tipo === 'trigger' ? 'trigger' : 'action';
    for (const k of kind === 'trigger' ? trigger : azioni) {
      if (propri.has(k) || propri.has(TIPO_BASE(k))) voce(kind, k).bocciate.push({ caso, data, errore: String(errore).slice(0, 300) });
    }
  }
  return prove;
}

/** Una variante che cambia cosa serve al compilatore ha una riga sua. */
export function chiaveAzione(a) {
  const at = a?.attributes || {};
  if (a?.type === 'wait') return `wait:${at.type || 'time'}`;
  if (a?.type === 'internal_notification') return `internal_notification:${at.type || 'email'}`;
  return a?.type;
}

/** I payload `workflow:complete` di uno stream SSE di build-workflow. */
export function workflowDaStream(txt) {
  const out = [];
  for (const riga of String(txt).split('\n')) {
    if (!riga.startsWith('data: ')) continue;
    let e;
    try { e = JSON.parse(riga.slice(6)); } catch { continue; }
    if (e?.type !== 'data-workflow-event') continue;
    let i;
    try { i = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch { continue; }
    if (i?.type === 'workflow:complete' && i.payload?.result?.workflow) out.push(i.payload.result.workflow);
  }
  return out;
}

function* fileSotto(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (/^(tentativo-\d+|history)$/.test(e.name)) continue;
      yield* fileSotto(p);
    } else yield p;
  }
}

/**
 * L'ultimo parere di `validate-workflow` nel traffico del tentativo, dopo il salvataggio.
 * Riletto e valido non sono la stessa cosa: il 23/09 9 workflow ERA su 11 erano salvati
 * e rifiutati dal validatore ("Referenced asset(s) missing": form, calendario e
 * pipeline scritti per nome).
 */
export function ultimoValidate(file) {
  if (!existsSync(file)) return null;
  let t;
  try { t = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  const v = (Array.isArray(t) ? t : []).filter((e) => e.f === 'res' && /validate-workflow/.test(e.u || ''));
  const l = v[v.length - 1];
  if (!l) return null;
  let msg = null;
  try { msg = JSON.parse(l.b).errorMessage || null; } catch { /* corpo non JSON */ }
  return { status: l.s, errore: msg ? String(msg).slice(0, 200) : null };
}

const STREAM = /^(generation\.sse\.(txt|jsonl)|build-workflow\.response\.txt)$/;

/**
 * Ogni azione e trigger che Ask AI ha emesso, con la prima cattura per fonte.
 * `riletto` e' vero solo se il readback della stessa cartella contiene il tipo.
 */
export function raccogliOsservati(root = ROOT, fonti = FONTI_ASKAI) {
  const oss = { action: new Map(), trigger: new Map(), lezioni: [] };
  const perLezione = new Map();
  const esitiVisti = new Set();
  const annotaLezioni = (file, fonte) => {
    const assoluto = resolve(file);
    if (esitiVisti.has(assoluto)) return;
    esitiVisti.add(assoluto);
    let esito;
    try { esito = JSON.parse(readFileSync(file, 'utf8')); } catch { return; }
    if (!Array.isArray(esito?.confronto?.lezioni)) return;
    const percorso = relative(root, file);
    const parti = percorso.split('/');
    for (const lezione of esito.confronto.lezioni) {
      if (!lezione || typeof lezione.percorso !== 'string' || typeof lezione.regola !== 'string') continue;
      const tupla = { tipo: lezione.tipo ?? null, percorso: lezione.percorso, regola: lezione.regola,
        ...(Object.hasOwn(lezione, 'da') ? { da: lezione.da } : {}), ...(Object.hasOwn(lezione, 'a') ? { a: lezione.a } : {}) };
      const chiave = JSON.stringify(tupla);
      if (!perLezione.has(chiave)) perLezione.set(chiave, { ...tupla, voci: 0, prove: [] });
      const riga = perLezione.get(chiave);
      if (riga.prove.some(prova => prova.percorso === percorso)) continue;
      riga.voci++;
      riga.prove.push({ fonte, percorso,
        cliente: parti[0] === 'artifacts' && parti[2] === 'askai' ? parti[1] : esito.client ?? lezione.cliente ?? null,
        voce: esito.n ?? lezione.voce ?? null });
    }
  };
  const annota = (kind, chiave, voce) => {
    const m = oss[kind];
    if (!m.has(chiave)) m.set(chiave, { workflow: 0, esempi: [] });
    const r = m.get(chiave);
    r.workflow += 1;
    const gia = r.esempi.find((x) => x.fonte === voce.fonte && x.riletto === voce.riletto);
    if (!gia) r.esempi.push(voce);
  };
  for (const f of fonti) {
    const base = join(root, f.dir);
    for (const file of fileSotto(base)) {
      const nome = file.split('/').pop();
      if (nome === 'esito.json') { annotaLezioni(file, f.fonte); continue; }
      if (!STREAM.test(nome)) continue;
      const cartella = file.slice(0, -nome.length - 1);
      let rb = null;
      const rbFile = join(cartella, 'readback.json');
      if (f.riletto && existsSync(rbFile)) {
        try { rb = JSON.parse(readFileSync(rbFile, 'utf8')); } catch { rb = null; }
      }
      const validate = ultimoValidate(join(cartella, 'traffico.json'));
      const tipiRiletti = new Set(rb?.stepTypes || []);
      const triggerRiletti = new Set((rb?.triggers || []).map((t) => t.type));
      for (const wf of workflowDaStream(readFileSync(file, 'utf8'))) {
        const visti = { action: new Set(), trigger: new Set() };
        for (const a of wf.actions || []) {
          const k = chiaveAzione(a);
          if (!k || visti.action.has(k)) continue;
          visti.action.add(k);
          annota('action', k, {
            fonte: f.fonte,
            percorso: relative(root, file),
            riletto: tipiRiletti.has(a.type),
            readback: tipiRiletti.has(a.type) ? relative(root, rbFile) : null,
            validate,
            forma: a,
          });
        }
        for (const t of wf.triggers || []) {
          if (!t?.type || visti.trigger.has(t.type)) continue;
          visti.trigger.add(t.type);
          const letto = (rb?.triggers || []).find((x) => x.type === t.type) || null;
          annota('trigger', t.type, {
            fonte: f.fonte,
            percorso: relative(root, file),
            riletto: triggerRiletti.has(t.type),
            readback: letto ? relative(root, rbFile) : null,
            validate,
            forma: letto || t,
          });
        }
      }
    }
  }
  // I clienti fuori dalle fonti del catalogo contribuiscono solo con le lezioni del confronto.
  const artifacts = join(root, 'artifacts');
  if (existsSync(artifacts)) for (const cliente of readdirSync(artifacts, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!cliente.isDirectory()) continue;
    for (const file of fileSotto(join(artifacts, cliente.name, 'askai')))
      if (file.endsWith('/esito.json')) annotaLezioni(file, 'confronto-sostanza');
  }
  oss.lezioni = [...perLezione.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, lezione]) => ({
    ...lezione, prove: lezione.prove.sort((a, b) => a.percorso.localeCompare(b.percorso)),
  }));
  return oss;
}

/**
 * I golden della fase 2 (`tests/fixtures/golden-askai/par-*.json`, scritti da
 * `node bin/ghl.mjs golden-askai`): stanno in git, quindi valgono anche dove gli
 * artifact non ci sono, e hanno la precedenza su ogni altra fonte. Chiave `kind:type`.
 */
export function leggiGolden(root = ROOT) {
  const out = new Map();
  const dir = join(root, 'tests/fixtures/golden-askai');
  if (!existsSync(dir)) return out;
  for (const nome of readdirSync(dir).sort()) {
    if (!/^par-.*\.json$/.test(nome)) continue;
    let g;
    try { g = JSON.parse(readFileSync(join(dir, nome), 'utf8')); } catch { continue; }
    if (!g?.type || !g?.kind || !g?.esito) continue;
    out.set(`${g.kind}:${g.type}`, {
      percorso: `tests/fixtures/golden-askai/${nome}`,
      esito: g.esito,
      validate: g.validate || null,
      soloTipo: g.soloTipo === true,
    });
  }
  return out;
}

/** Il verdetto della campagna dell'11/09, per tipo. */
export function leggiCampagna(root = ROOT) {
  const out = {};
  const dir = join(root, 'artifacts/test-location/azioni');
  if (!existsSync(dir)) return out;
  for (const nome of readdirSync(dir)) {
    if (!nome.endsWith('.json') || nome === 'referto.json') continue;
    try {
      const j = JSON.parse(readFileSync(join(dir, nome), 'utf8'));
      if (j?.type) out[j.type] = { verdetto: j.verdetto, causa: j.causa || null, percorso: `artifacts/test-location/azioni/${nome}` };
    } catch { /* file non di campagna */ }
  }
  return out;
}

/** Il catalogo `state.actionConfigs`: la cattura piu' recente, i nomi dal riferimento versionato se redatti. */
export function leggiCatalogo(root = ROOT) {
  const fresco = join(root, 'artifacts/test-location/ai-builder/actionConfigs.json');
  const riferimento = join(root, 'docs/ai-builder/actionConfigs.json');
  const rif = existsSync(riferimento) ? JSON.parse(readFileSync(riferimento, 'utf8')) : {};
  const cfg = existsSync(fresco) ? JSON.parse(readFileSync(fresco, 'utf8')) : rif;
  const quando = existsSync(fresco) ? statSync(fresco).mtime.toISOString().slice(0, 10) : null;
  const voci = {};
  for (const [k, v] of Object.entries(cfg)) {
    const pieno = v && typeof v === 'object' ? v : rif[k] || {};
    voci[k] = { nomeUI: pieno.name || rif[k]?.name || null, categoria: pieno.category || rif[k]?.category || null };
  }
  return { voci, fonte: existsSync(fresco) ? 'artifacts/test-location/ai-builder/actionConfigs.json' : 'docs/ai-builder/actionConfigs.json', quando };
}

const TIPO_BASE = (chiave) => chiave.split(':')[0];

/**
 * La tabella. `costi` e' il giudizio umano per le righe mancanti
 * ({ chiave: [costo, motivo] }); una riga mancante senza costo e' un errore, cosi' una
 * voce nuova entrata dalle catture non passa in silenzio.
 */
export function costruisciTabella({ catalogo, osservati, campagna, compilatore = COMPILATORE, costi = {}, nomi = {}, golden = new Map(), prove = new Map() }) {
  const righe = [];
  const daGolden = (kind) => [...golden.keys()].filter((k) => k.startsWith(`${kind}:`)).map((k) => k.slice(kind.length + 1));
  const chiaviAzione = new Set([...Object.keys(catalogo.voci), ...osservati.action.keys(), ...daGolden('action')]);
  // Una variante osservata copre la riga base del catalogo: `wait` diventa `wait:time`, ecc.
  for (const k of [...chiaviAzione]) {
    if (!k.includes(':') && [...chiaviAzione].some((x) => x.startsWith(`${k}:`))) chiaviAzione.delete(k);
  }
  const senzaCosto = [];
  const riga = (kind, chiave) => {
    const oss = osservati[kind].get(chiave);
    const comp = compilatore[kind][chiave] || null;
    const base = TIPO_BASE(chiave);
    const inCatalogo = kind === 'action' && Boolean(catalogo.voci[base]);
    const esempioRiletto = oss?.esempi.find((e) => e.riletto) || null;
    const camp = kind === 'action' ? campagna[base] : null;
    const g = golden.get(`${kind}:${chiave}`) || null;
    let formaVera = null;
    if (g?.esito === 'riletta') {
      formaVera = { fonte: 'golden-askai', percorso: g.percorso };
      if (g.validate) formaVera.validate = g.validate;
      if (kind === 'trigger' && !comp && g.soloTipo) formaVera.soloTipo = true;
    } else if (esempioRiletto) {
      formaVera = { fonte: esempioRiletto.fonte, percorso: esempioRiletto.percorso, readback: esempioRiletto.readback };
      if (esempioRiletto.validate) formaVera.validate = esempioRiletto.validate;
      // Un trigger riletto senza condizioni ne' pianificazione prova il tipo, non il
      // contenuto: e' cosi' che Ask AI ha lasciato scheduler e promemoria a data.
      const f = esempioRiletto.forma;
      if (kind === 'trigger' && !comp && f && !(f.conditions || []).length && !f.schedule_config) formaVera.soloTipo = true;
    } else if (camp?.verdetto === 'piena' && !chiave.includes(':')) {
      formaVera = { fonte: 'campagna-2026-09-11', percorso: camp.percorso };
    }
    const esempio = oss?.esempi[0] || null;
    const inCompilatore = comp ? (comp.parziale ? 'parziale' : true) : false;
    const [costo, motivo] = inCompilatore === true ? [null, null] : (costi[chiave] || [null, null]);
    if (inCompilatore !== true && !costo) senzaCosto.push(chiave);
    const p = prove.get(`${kind}:${comp?.provatoCome || chiave}`) || null;
    let stato;
    if (!inCompilatore) stato = 'non-ricostruibile';
    else if (p?.passate.length) stato = 'provata-dal-vivo';
    else if (p?.bocciate.length) stato = 'valida-solo-con-integrazione';
    else stato = 'collegata-non-provata';
    const prova = p && inCompilatore
      ? {
        casi: (p.passate.length ? p.passate : p.bocciate).map((x) => x.caso).filter((c, i, a) => a.indexOf(c) === i),
        data: [...p.passate, ...p.bocciate].map((x) => x.data).sort().at(-1) || null,
        ...(stato === 'valida-solo-con-integrazione' ? { erroreServer: p.bocciate[0].errore } : {}),
      }
      : null;
    righe.push({
      type: chiave,
      kind,
      nomeUI: (kind === 'action' ? catalogo.voci[base]?.nomeUI : null) || nomi[chiave] || null,
      categoria: (kind === 'action' ? catalogo.voci[base]?.categoria : null) || null,
      inAskAi: { catalogo: inCatalogo, catture: oss?.workflow || 0 },
      inCompilatore,
      spec: comp?.spec || null,
      notaCompilatore: comp?.parziale || comp?.nota || null,
      formaVera,
      esempioAskAi: !formaVera && esempio ? { fonte: esempio.fonte, percorso: esempio.percorso } : null,
      campagna: camp ? { verdetto: camp.verdetto, causa: camp.causa } : null,
      golden: g ? { percorso: g.percorso, esito: g.esito, validate: g.validate } : null,
      stato,
      prova,
      costo,
      motivo: stato === 'collegata-non-provata' ? (MOTIVI_NON_PROVATA[chiave] || motivo) : motivo,
    });
  };
  for (const k of [...chiaviAzione].sort()) riga('action', k);
  for (const k of [...new Set([...osservati.trigger.keys(), ...daGolden('trigger')])].sort()) riga('trigger', k);
  if (senzaCosto.length) throw new Error(`righe mancanti senza costo in COSTI: ${senzaCosto.join(', ')}`);
  return righe;
}

export function sintesi(righe) {
  const conta = (f) => righe.filter(f).length;
  const per = (kind) => {
    const r = righe.filter((x) => x.kind === kind);
    return {
      perimetro: r.length,
      coperte: r.filter((x) => x.inCompilatore === true).length,
      parziali: r.filter((x) => x.inCompilatore === 'parziale').length,
      mancantiConForma: r.filter((x) => x.inCompilatore !== true && x.formaVera).length,
      diCuiSoloTipo: r.filter((x) => x.inCompilatore !== true && x.formaVera?.soloTipo).length,
      mancantiSenzaForma: r.filter((x) => x.inCompilatore !== true && !x.formaVera).length,
    };
  };
  const stati = (kind) => Object.fromEntries(Object.keys(STATI).map((k) => [k, righe.filter((x) => x.kind === kind && x.stato === k).length]));
  return {
    azioni: { ...per('action'), stati: stati('action') },
    trigger: { ...per('trigger'), stati: stati('trigger') },
    totale: conta(() => true),
  };
}

/**
 * Le voci del compilatore fuori dal perimetro di Ask AI (catalogo + catture): non hanno
 * una riga nella tabella, ma hanno uno stato.
 */
export function soloCompilatore(righe, compilatore = COMPILATORE, prove = new Map()) {
  const nel = new Set(righe.map((r) => `${r.kind}:${r.type}`));
  const out = [];
  for (const kind of ['action', 'trigger']) {
    for (const [chiave, c] of Object.entries(compilatore[kind])) {
      if (nel.has(`${kind}:${chiave}`)) continue;
      const p = prove.get(`${kind}:${c.provatoCome || chiave}`);
      const stato = p?.passate.length ? 'provata-dal-vivo' : p?.bocciate.length ? 'valida-solo-con-integrazione' : 'collegata-non-provata';
      out.push({
        type: chiave, kind, spec: c.spec, stato,
        casi: p ? (p.passate.length ? p.passate : p.bocciate).map((x) => x.caso).filter((x, i, a) => a.indexOf(x) === i) : [],
        ...(stato === 'valida-solo-con-integrazione' ? { erroreServer: p.bocciate[0].errore } : {}),
        ...(stato === 'collegata-non-provata' ? { motivo: MOTIVI_NON_PROVATA[chiave] || null } : {}),
      });
    }
  }
  return out;
}

const cella = (x) => String(x ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

function tabellaLezioni(lezioni) {
  if (!lezioni.length) return ['Nessuna lezione registrata.'];
  const valore = (lezione, chiave) => Object.hasOwn(lezione, chiave) ? JSON.stringify(lezione[chiave]) ?? 'undefined' : 'assente';
  return [
    '| tipo | campo | regola | da -> a | voci | prove |',
    '|---|---|---|---|---|---|',
    ...lezioni.map(l => `| \`${cella(l.tipo ?? '(senza tipo)')}\` | \`${cella(l.percorso)}\` | \`${cella(l.regola)}\` | `
      + `\`${cella(valore(l, 'da'))} -> ${cella(valore(l, 'a'))}\` | ${l.voci} | `
      + `${l.prove.map(p => `${cella(p.fonte)}: \`${cella(p.percorso)}\``).join('<br>')} |`),
  ];
}

/** Il blocco generato di knowledge/azioni/parita-askai.md: numeri e stato per voce. */
export function markdownStato(out) {
  const { sintesi: s, voci, vociSoloCompilatore } = out;
  const lezioni = out.lezioni ?? [];
  const candidata = l => l.regola.startsWith('lezione-candidata:');
  const st = (k) => s[k].stati;
  const righe = [
    `<!-- generato da scripts/parita-askai.mjs il ${out.generatoIl}: non modificare a mano fra questi due segni -->`,
    '## Numeri',
    '',
    '| | perimetro Ask AI | nel compilatore | provate dal vivo | valide solo con integrazione del cliente | collegate, non provate | non ricostruibili |',
    '|---|---|---|---|---|---|---|',
    ...['azioni', 'trigger'].map((k) => `| ${k} | ${s[k].perimetro} | ${s[k].coperte + s[k].parziali} | ${st(k)['provata-dal-vivo']} | ${st(k)['valida-solo-con-integrazione']} | ${st(k)['collegata-non-provata']} | ${st(k)['non-ricostruibile']} |`),
    '',
    `Fuori dal perimetro Ask AI il compilatore ha altre ${vociSoloCompilatore.length} voci: ` +
      `${vociSoloCompilatore.filter((v) => v.stato === 'provata-dal-vivo').length} provate dal vivo.`,
    '',
    '"Provata dal vivo" = `node bin/ghl.mjs prova-voce --client test-location` ha scritto il workflow draft, ',
    'salvato col ciclo PUT/auto-save/commit, avuto `valid: true` da validate-workflows con i trigger nel corpo, ',
    'riletto step e trigger per tipo, e cancellato (referti in `artifacts/test-location/prova-voce/<caso>.json`, solo sulla VM). ',
    '"Valida solo con integrazione del cliente" = il compilatore scrive la forma, e il server la respinge su ',
    'test-location perche\' manca l\'integrazione o l\'asset che nomina: l\'errore e\' quello del server.',
    '',
    '## Stato per voce',
    '',
    '| type | tipo | spec | stato | prova o motivo |',
    '|---|---|---|---|---|',
    ...voci.map((v) => {
      const prova = v.stato === 'non-ricostruibile' ? v.motivo
        : v.stato === 'collegata-non-provata' ? (v.motivo || '')
          : v.stato === 'valida-solo-con-integrazione' ? `${v.prova.erroreServer} (${v.prova.casi.join(', ')})`
            : `${v.prova.casi.slice(0, 3).join(', ')}${v.prova.casi.length > 3 ? ', ...' : ''}`;
      const nota = v.inCompilatore === 'parziale' ? ` (parziale: ${v.notaCompilatore})` : '';
      return `| \`${v.type}\` | ${v.kind === 'action' ? 'azione' : 'trigger'} | ${cella(v.spec ? `\`${v.spec}\`` : '')} | ${STATI[v.stato]}${cella(nota)} | ${cella(prova)} |`;
    }),
    '',
    '### Voci del compilatore fuori dal perimetro Ask AI',
    '',
    '| type | tipo | spec | stato | prova o motivo |',
    '|---|---|---|---|---|',
    ...vociSoloCompilatore.map((v) => `| \`${v.type}\` | ${v.kind === 'action' ? 'azione' : 'trigger'} | \`${cella(v.spec)}\` | ${STATI[v.stato]} | ${cella(v.erroreServer || v.motivo || v.casi.slice(0, 3).join(', '))} |`),
    '',
    '## Come GHL salva',
    '',
    'Normalizzazioni, riempimenti e sostituzioni registrati dal confronto di sostanza.',
    '',
    ...tabellaLezioni(lezioni.filter(l => !candidata(l))),
    '',
    '## Da provare per DERIVATI',
    '',
    'Queste differenze restano perdite finche\' una cattura non prova la regola da aggiungere a DERIVATI.',
    '',
    ...tabellaLezioni(lezioni.filter(candidata)),
    '<!-- fine del blocco generato -->',
  ];
  return righe.map((l) => l.trimEnd()).join('\n');
}

/** Sostituisce il blocco generato nel documento (fra i due segni). */
export function sostituisciBlocco(md, blocco) {
  const a = md.indexOf('<!-- generato da scripts/parita-askai.mjs');
  const fine = '<!-- fine del blocco generato -->';
  const b = md.indexOf(fine);
  if (a < 0 || b < a) throw new Error('knowledge/azioni/parita-askai.md senza il blocco generato: rimetti i due segni');
  return md.slice(0, a) + blocco + md.slice(b + fine.length);
}

/* ------------------------------------------------------------------------------ */

/**
 * Il giudizio sulle righe che il compilatore non scrive per intero. [costo, motivo].
 * Dal 23/09/2026 sono tre: tutto il resto e' nel registro (le voci collegate non hanno
 * costo). Una riga nuova entrata dalle catture senza un costo qui ferma lo script.
 */
export const COSTI = {
  if_else: ['medio', 'il compilatore scrive `router` (provato dal vivo, anche con condizioni di opportunita\' e annidato), non `if_else` v2 di Ask AI: stesso effetto sul canvas, forma diversa. Migrare vuol dire rifare i rami con branch-no e la verifica visuale degli operatori.'],
  google_sheets: ['alto', 'non ricostruibile senza un account Google e un foglio collegati alla location: Ask AI prende auto-save 400 "ID has an invalid value" (PAR2 05), e la forma dipende dalle colonne del foglio (sheetHeaders), che su test-location non esiste.'],
  ivr_incoming_call: ['alto', 'non ricostruibile su test-location: e\' il trigger dei workflow IVR, vuole un numero di telefono della location in inbound_number (validazione della UI), e Ask AI non l\'ha mai salvato (PAR2 07, salvataggio-ui-assente). Le azioni IVR si scrivono e si validano anche senza (avviso in controllaWorkflow).'],
};

const NOMI_TRIGGER = {
  appointment: 'Appointment Status',
  birthday_reminder: 'Birthday Reminder',
  custom_date_reminder: 'Custom Date Reminder',
  scheduler_trigger: 'Scheduler',
  task_due_date_reminder: 'Task Due Date Reminder',
  mailgun_email_event: 'Email Events',
  inbound_webhook: 'Inbound Webhook',
  contact_changed: 'Contact Changed',
  customer_appointment: 'Customer Booked Appointment',
  customer_reply: 'Customer Replied',
  invoice: 'Invoice',
  opportunity_created: 'Opportunity Created',
  opportunity_decay: 'Stale Opportunities',
  opportunity_status_changed: 'Opportunity Status Changed',
  task_added: 'Task Added',
  ivr_incoming_call: 'IVR, chiamata in arrivo',
  pipeline_stage_updated: 'Pipeline Stage Changed',
  contact_tag: 'Contact Tag',
  payment_received: 'Payment Received',
  contact_created: 'Contact Created',
  form_submission: 'Form Submitted',
  transition: 'Ramo (nodo di un multi-path)',
  if_else: 'If/Else',
  'instagram-dm': 'Instagram DM',
  internal_update_opportunity: 'Update Opportunity',
  internal_create_opportunity: 'Create Opportunity (interna)',
  'task-notification': 'Add Task',
  find_opportunity: 'Find Opportunity',
  'internal_notification:notification': 'Internal Notification, in-app',
  'internal_notification:email': 'Internal Notification, email',
  'wait:time': 'Wait, a durata',
  'wait:appointment': 'Wait, relativa all\'appuntamento',
  'wait:specific_date': 'Wait, fino a una data',
  'wait:overdue': 'Wait, scadenza',
  'wait:condition': 'Wait, finche\' una condizione',
};

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const catalogo = leggiCatalogo();
  const osservati = raccogliOsservati();
  const campagna = leggiCampagna();
  const golden = leggiGolden();
  const prove = leggiProve();
  const righe = costruisciTabella({ catalogo, osservati, campagna, costi: COSTI, nomi: NOMI_TRIGGER, golden, prove });
  const out = {
    generatoIl: new Date().toISOString().slice(0, 10),
    generatoDa: 'scripts/parita-askai.mjs',
    catalogo: { fonte: catalogo.fonte, catturatoIl: catalogo.quando, azioni: Object.keys(catalogo.voci).length },
    fontiAskAi: [{ fonte: 'golden-askai', dir: 'tests/fixtures/golden-askai', prova: true }, ...FONTI_ASKAI.map(({ fonte, dir, riletto }) => ({ fonte, dir, prova: riletto }))],
    sintesi: sintesi(righe),
    voci: righe,
    vociSoloCompilatore: soloCompilatore(righe, COMPILATORE, prove),
    lezioni: osservati.lezioni,
  };
  const json = `${JSON.stringify(out, null, 2)}\n`;
  if (process.argv.includes('--stdout')) process.stdout.write(json);
  else {
    writeFileSync(join(ROOT, 'knowledge/azioni/parita-askai.json'), json);
    const fileMd = join(ROOT, 'knowledge/azioni/parita-askai.md');
    writeFileSync(fileMd, sostituisciBlocco(readFileSync(fileMd, 'utf8'), markdownStato(out)));
    console.log(JSON.stringify(out.sintesi, null, 2));
  }
}
