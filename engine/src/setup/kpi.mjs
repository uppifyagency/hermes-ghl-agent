// Campi e workflow che riempiono i KPI della dashboard vendite (definizioni in vendite.mjs).
//
// Gira dopo i workflow del cliente e prima della dashboard, e scrive solo cio' che manca, in
// draft. Un workflow o un campo omonimo si controlla e resta com'e'. Un fallimento non ferma
// la consegna: finisce nella ricevuta e da li' in «Da fare a mano».
import { pitOk, LOCATION } from '../ghl/client.mjs';
import { compile } from '../compile/compile.mjs';
import { chain, getTriggers, getWorkflow, listWorkflows, scriviWorkflow } from '../ghl/wf.mjs';
import { campoUtm } from './utm.mjs';
import { campiKpi, fasiNonRisposta, norm, pipelineVendita, UTM_KPI, workflowKpi } from './vendite.mjs';

const MOTIVO = 'Non risponde';
const EQUIVALENTI = /^(?:non (?:ha (?:mai )?)?(?:rispond[eo](?:no)?|risposto)|(?:no|nessuna|mancata) risposta|irraggiungibile|non raggiungibile)(?: (?:al telefono|alle chiamate|pi|piu|mai))*$/;

async function rileggiFinche(leggi, completo) {
  for (let giro = 1; ; giro++) {
    const righe = await leggi();
    if (completo(righe) || giro === 8) return righe;
    await new Promise(r => setTimeout(r, 1500));
  }
}

async function assicuraCampi(voluti) {
  const leggi = async () => (await pitOk('GET', `/locations/${LOCATION}/customFields?model=all`)).customFields;
  const trova = (campi, v) => campi.filter(f => f.model === v.model && norm(f.name) === norm(v.name));
  let campi = await leggi();
  for (const v of voluti) {
    if (!trova(campi, v).length) await pitOk('POST', `/locations/${LOCATION}/customFields`, { body: v });
  }
  campi = await rileggiFinche(leggi, righe => voluti.every(v => trova(righe, v).length));
  for (const v of voluti) {
    const hits = trova(campi, v);
    if (hits.length !== 1 || hits[0].dataType !== v.dataType) throw Error(`campo "${v.name}": ${hits.length} riletti, tipo ${hits[0]?.dataType ?? 'assente'}, atteso ${v.dataType}`);
  }
  return { campi, id: Object.fromEntries(voluti.map(v => [v.name, trova(campi, v)[0].id])) };
}

async function assicuraMotivo() {
  const leggi = async () => (await pitOk('GET', `/opportunities/lost-reason?locationId=${LOCATION}`)).lostReasons;
  const presente = righe => righe.find(m => EQUIVALENTI.test(norm(m.name)))?.name;
  const nome = presente(await leggi());
  if (nome) return nome;
  await pitOk('POST', '/opportunities/lost-reason', { body: { locationId: LOCATION, name: MOTIVO } });
  const riletto = presente(await rileggiFinche(leggi, presente));
  if (!riletto) throw Error(`motivo di perdita "${MOTIVO}" non riletto`);
  return riletto;
}

/** Il DSL ha un trigger per workflow: si compila una riga per trigger e si riuniscono. */
export function compilaKpi(voci, inventario, client) {
  const workflows = voci.flatMap(v => v.triggers.map((trigger, i) => ({
    name: i ? `${v.name} (${i + 1})` : v.name, trigger, steps: v.steps, source_section: 'Dashboard vendite' })));
  const c = compile({ client, run: 'KPI', workflows }, inventario, { client });
  const errori = [...c.globalErrors, ...c.workflowResults.flatMap(r => r.errors)];
  if (errori.length || c.plan.length !== workflows.length) throw Error(errori[0] ?? 'piano dei KPI incompleto');
  const righe = c.plan[Symbol.iterator]();
  return voci.map(v => {
    const parti = v.triggers.map(() => righe.next().value);
    return { ...parti[0], triggers: parti.flatMap(p => p.triggers) };
  });
}

/** Gli id di passi, rami e condizioni nascono a ogni compilazione: il piano prende quelli del CRM, per posizione. */
function conIdLetti(steps, piano, letto) {
  let testo = JSON.stringify(steps);
  const visita = (a, b) => {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return;
    if (typeof a.id === 'string' && typeof b.id === 'string') testo = testo.replaceAll(a.id, b.id);
    for (const k of Object.keys(a)) visita(a[k], b[k]);
  };
  visita(piano, letto);
  return JSON.parse(testo);
}

/** Il primo scarto fra il piano e il workflow riletto, con lo stesso confronto della review. */
async function scarto(w, id, status) {
  const { revisionaReadback } = await import('../run/review.mjs');
  const [doc, letti] = await Promise.all([getWorkflow(id), getTriggers(id)]);
  // Il server elenca i trigger in un ordine suo, la review li confronta per posizione.
  const posto = t => { const i = w.triggers.findIndex(a => a.name === t.name); return i < 0 ? w.triggers.length : i; };
  const steps = conIdLetti(w.steps, chain(w.steps), doc.workflowData?.templates || doc.templates || []);
  const r = revisionaReadback({ ...w, steps }, { id, status }, doc, [...letti].sort((a, b) => posto(a) - posto(b)));
  const difetto = r.differenze[0] ? `${r.differenze[0].percorso}, ${r.differenze[0].perche}` : r.catena[0] ?? r.note[0];
  return difetto && (typeof difetto === 'string' ? difetto : JSON.stringify(difetto));
}

async function crea(w) {
  const { back, save, toccatoDaAltri } = await scriviWorkflow(w);
  const difetto = await scarto(w, back.id, 'draft')
    ?? (toccatoDaAltri || !save.autoSave?.ok || !save.commit?.ok || !save.validate?.ok ? 'salvataggio non confermato' : null);
  if (difetto) throw Object.assign(Error(`riletto diverso dal piano: ${difetto}`), { workflowId: back.id });
  return { name: w.name, id: back.id, stato: 'draft', esito: 'creato' };
}

async function controlla(w, riga) {
  const difetto = await scarto(w, riga.id, riga.status);
  return { name: w.name, id: riga.id, stato: riga.status, esito: difetto ? 'diverso' : 'esistente',
    ...(difetto ? { motivo: `${difetto}. Lasciato com'era.` } : {}) };
}

export async function kpiVendite({ inventario, richieste, client }) {
  const risultato = { esito: 'fallito', campi: {}, workflow: [], note: [] };
  try {
    const pipeline = pipelineVendita(inventario.pipelines ?? [], richieste);
    if (!pipeline) {
      return { ...risultato, esito: 'non applicabile', note: ['KPI di vendita non creati: pipeline di vendita assente o più di una candidata. Scegliere quella giusta.'] };
    }
    risultato.pipeline = pipeline.name;
    risultato.fasiMute = fasiNonRisposta(pipeline).map(s => s.name);
    const utm = Object.fromEntries(['opportunity', 'contact'].map(model => [model, UTM_KPI.map(nome => {
      const campo = campoUtm(inventario.customFields ?? [], nome, model);
      if (!campo) throw Error(`campo ${model === 'contact' ? 'contatto' : 'opportunità'} ${nome} assente o ambiguo`);
      return campo.id;
    })]));
    const { campi, id } = await assicuraCampi(campiKpi(pipeline));
    risultato.campi = id;
    if (!risultato.fasiMute.length) risultato.note.push(`KPI Non risposto: nessuna fase di mancata risposta in "${pipeline.name}".`);
    risultato.motivoPerdita = await assicuraMotivo().catch(error => {
      risultato.note.push(`Motivo di perdita "${MOTIVO}" da aggiungere a mano: ${error.message.slice(0, 120)}`);
      return null;
    });
    const piano = compilaKpi(workflowKpi(pipeline, utm), { ...inventario, customFields: campi }, client);
    const presenti = await listWorkflows({ allowDuplicateNames: true });
    const uno = async w => {
      const omonimi = presenti.filter(r => r.name === w.name);
      try {
        if (omonimi.length > 1) throw Error('più workflow con questo nome');
        return omonimi.length ? await controlla(w, omonimi[0]) : await crea(w);
      } catch (error) {
        return { name: w.name, id: error.workflowId ?? omonimi[0]?.id ?? null, esito: 'fallito', motivo: String(error.message).slice(0, 180) };
      }
    };
    // Tre alla volta: indipendenti fra loro, e uno per volta sono quasi due minuti.
    for (let i = 0; i < piano.length; i += 3) risultato.workflow.push(...await Promise.all(piano.slice(i, i + 3).map(uno)));
    return { ...risultato, esito: risultato.workflow.every(w => ['creato', 'esistente'].includes(w.esito)) ? 'pronti' : 'parziale' };
  } catch (error) {
    return { ...risultato, motivo: String(error.message).slice(0, 180) };
  }
}
