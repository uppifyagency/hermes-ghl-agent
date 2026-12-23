// Mappa TUTTE le capacita' della location: ogni azione e ogni trigger che il server
// dichiara, con la sua definizione ufficiale.
//
// Perche' esiste, e perche' cambia il conto. Il progetto contava "75 azioni" dal
// registro della sidebar (`knowledge/azioni/registro-bundle.json`, estratto dal
// bundle). Il server, interrogato su questa location, ne elencava **388** l'11/09/2026 — le 75
// native piu' le azioni IATF/marketplace, fra cui stanno proprio quelle che questo
// progetto usa piu' di tutte (`task-notification`, `internal_update_opportunity`,
// `internal-add-opportunity-owner`) e che nel catalogo dei 65 dell'AI builder non
// c'erano. I trigger erano 208, non 45 ne' 57.
//
// Le tre fonti, e cosa vale ognuna:
//
//   /workflows-marketplace/assets/smartlist/{actions,triggers}?locationId=
//       l'ELENCO autoritativo per questa location: label UI + valore API. Il valore
//       e' il type string, e viene dal server, non da un nome indovinato.
//
//   /workflows-marketplace/{actions,triggers}/published/{type}?locationId=
//       la DEFINIZIONE completa, per le azioni IATF: `inputs` (campo, tipo,
//       obbligatorio, `mappedTo` per gli id da risolvere), `workflowsActionType`
//       (e' il server a dire quali vogliono `INTERNAL` sullo step: era la
//       dimenticanza che faceva rispondere "action has a corrupted type"),
//       `branchesConfig` per i rami, e i due `dataTransformer` — il codice che GHL
//       esegue sugli attributi prima di salvarli e dopo averli letti. Il
//       trasformatore di `task-notification`, per esempio, riscrive
//       `type: "task_notification"` dentro `attributes`: e' la differenza fra il
//       type dello step (col trattino) e quello dentro gli attributi (con
//       l'underscore), che a mano non si indovina.
//
//   Le azioni NATIVE (le 75 della sidebar) rispondono `published` con il solo
//       traceId: la loro forma non sta sul server, sta nel bundle. Per quelle la
//       fonte resta `registro-bundle.json` (validatori campo per campo).
//
// ⚠ Cosa NON prova. Una definizione non e' una scrittura riuscita: dice come si
// chiamano i campi e quali sono obbligatori, non che il server materializzi lo step.
// La prova e' `scripts/probe-azioni.mjs`, che scrive e rilegge sull'account di test.
//
//   node bin/ghl.mjs mappa --client test-location
//   node bin/ghl.mjs mappa --client test-location --solo-azioni
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { ghl, LOCATION as L, ARTIFACTS, ROOT, isMain } from '../src/ghl/client.mjs';

const OUT = join(ARTIFACTS, 'capacita');
const KNOW = join(ROOT, 'knowledge', 'azioni');
const log = (...a) => console.log('[mappa]', ...a);
const soloAzioni = process.argv.includes('--solo-azioni');
const soloTrigger = process.argv.includes('--solo-trigger');

/** Le richieste sono ~600: in fila costano dieci minuti, tutte insieme fanno 429. */
async function inLotti(voci, n, fn) {
  const out = [];
  for (let i = 0; i < voci.length; i += n) {
    out.push(...await Promise.all(voci.slice(i, i + n).map(fn)));
    process.stdout.write(`\r[mappa]   ${Math.min(i + n, voci.length)}/${voci.length}`);
  }
  process.stdout.write('\n');
  return out;
}

const smartlist = (tipo) =>
  ghl('GET', `/workflows-marketplace/assets/smartlist/${tipo}?locationId=${L}`, { raw: true });

/**
 * Una definizione "vuota" (solo traceId) non e' un errore: e' la risposta per le
 * azioni native, che sul server non hanno definizione. Distinguere i due casi e' il
 * punto: `nativa` manda a leggere il bundle, `assente` sarebbe un buco da indagare.
 */
async function definizione(kind, type) {
  const r = await ghl('GET', `/workflows-marketplace/${kind}/published/${encodeURIComponent(type)}?locationId=${L}`, { raw: true });
  if (!r.ok) return { stato: 'errore', http: r.status, messaggio: JSON.stringify(r.data).slice(0, 200) };
  const d = r.data || {};
  if (!d.key) return { stato: 'nativa' };
  return { stato: 'definita', def: d };
}

/** Riduce la definizione a cio' che serve a compilare, tenendo il resto su file. */
function campi(def) {
  return (def.inputs || []).map((i) => ({
    campo: i.field,
    tipo: i.fieldType,
    obbligatorio: !!i.required,
    titolo: i.title,
    // `mappedTo` e' la cosa piu' utile del lotto: dice CHE RISORSA va risolta in id
    // (USERS, PIPELINES, TAGS...). E' la lista che il Resolver deve saper coprire.
    mappedTo: i.mappedTo || undefined,
    opzioni: Array.isArray(i.options) && i.options.length
      ? i.options.map((o) => (typeof o === 'object' ? o.value : o))
      : undefined,
    dinamico: i.fieldType === 'DYNAMIC' || !!i.dynamicFieldsConfig || undefined,
    aiuto: i.helpText || undefined,
  }));
}

async function mappaKind(kind, etichetta) {
  const r = await smartlist(kind);
  if (!r.ok || !Array.isArray(r.data)) throw new Error(`smartlist ${kind} → ${r.status}`);
  const elenco = r.data.map((x) => ({ label: x.label, type: x.value }));
  log(`${etichetta}: ${elenco.length} dichiarati dal server`);

  mkdirSync(join(OUT, kind), { recursive: true });
  const righe = await inLotti(elenco, 5, async (v) => {
    const d = await definizione(kind, v.type);
    if (d.stato === 'definita') {
      writeFileSync(join(OUT, kind, v.type.replace(/[^\w.-]/g, '_') + '.json'), JSON.stringify(d.def, null, 1));
    }
    return {
      type: v.type,
      nomeUI: d.def?.info?.displayName || d.def?.info?.name || v.label,
      fonte: d.stato === 'definita' ? 'server' : d.stato === 'nativa' ? 'nativa' : 'errore',
      sezione: d.def?.section,
      versione: d.def?.version,
      workflowsActionType: d.def?.workflowsActionType,
      nascosta: d.def?.isHidden || undefined,
      campi: d.def ? campi(d.def) : undefined,
      rami: d.def?.branchesConfig ? true : undefined,
      trasformaAttributi: d.def?.dataTransformer ? true : undefined,
      http: d.http,
      messaggio: d.messaggio,
    };
  });
  const perFonte = righe.reduce((a, x) => ((a[x.fonte] = (a[x.fonte] || 0) + 1), a), {});
  log(`${etichetta}: ${JSON.stringify(perFonte)}`);
  return righe;
}

export async function mappa() {
  mkdirSync(OUT, { recursive: true });
  const fuori = {
    catturato: new Date().toISOString(),
    location: L,
    fonte: '/workflows-marketplace/assets/smartlist/* + /published/{type}, letti su questa location',
  };

  if (!soloTrigger) {
    fuori.azioni = await mappaKind('actions', 'azioni');
    // Il registro del bundle copre le native, che sul server non hanno definizione.
    const p = join(KNOW, 'registro-bundle.json');
    if (existsSync(p)) {
      const b = JSON.parse(readFileSync(p, 'utf8'));
      const perTipo = new Map(b.azioni.map((a) => [a.type, a]));
      let arricchite = 0;
      for (const r of fuori.azioni) {
        const a = perTipo.get(r.type);
        if (!a) continue;
        r.sidebar = { categoria: a.categoriaUI, cat: a.cat, validatore: a.validatore, beta: a.beta, premium: a.premium };
        const v = a.validatore ? b.validatori[a.validatore] : null;
        if (v?.requisiti?.length) { r.requisitiUI = v.requisiti; arricchite++; }
      }
      log(`native arricchite dal bundle: ${arricchite} con requisiti`);
      // Le azioni che il bundle ha e il server non elenca: la sidebar le mostra ma
      // la smartlist no. Vanno registrate, non perse in silenzio.
      const dalServer = new Set(fuori.azioni.map((x) => x.type));
      fuori.soloBundle = b.azioni.filter((a) => !dalServer.has(a.type)).map((a) => a.type);
      if (fuori.soloBundle.length) log('⚠ solo nel bundle (non nella smartlist):', fuori.soloBundle.join(', '));
    }
  }
  if (!soloAzioni) fuori.trigger = await mappaKind('triggers', 'trigger');

  fuori.conteggi = {
    azioni: fuori.azioni?.length,
    azioniConDefinizione: fuori.azioni?.filter((a) => a.fonte === 'server').length,
    azioniNative: fuori.azioni?.filter((a) => a.fonte === 'nativa').length,
    azioniInternal: fuori.azioni?.filter((a) => a.workflowsActionType === 'INTERNAL').length,
    azioniConRami: fuori.azioni?.filter((a) => a.rami).length,
    trigger: fuori.trigger?.length,
    triggerConDefinizione: fuori.trigger?.filter((t) => t.fonte === 'server').length,
  };

  writeFileSync(join(OUT, 'capacita.json'), JSON.stringify(fuori, null, 1));
  writeFileSync(join(KNOW, 'capacita-location.json'), JSON.stringify(fuori, null, 1));
  log('conteggi:', JSON.stringify(fuori.conteggi));
  log('scritto', join(OUT, 'capacita.json').replace(ROOT + '/', ''), 'e knowledge/azioni/capacita-location.json');
  return fuori;
}

if (isMain(import.meta.url)) await mappa();
