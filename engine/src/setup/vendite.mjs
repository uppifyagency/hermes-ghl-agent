// Cosa misurano i KPI di vendita: pipeline, fasi, campi e workflow che li riempiono.
// Solo definizioni, nessuna rete. Li scrive kpi.mjs, li legge dashboard.mjs.
//
// GHL non calcola percentuali: un campo numerico che vale 0 o 100 su ogni scheda, letto in
// media, e' la percentuale. Chi non ha valore esce dai grafici, quindi il vuoto si scrive
// ("senza UTM") invece di lasciarlo vuoto. Provato su test-location il 22/12/2026
// (knowledge/api/dashboard.md).
export const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const NON_RISPOSTA = /^(?:lead )?(?:(?:\d+[ao]?|prim[ao]|second[ao]|terz[ao]) )?(?:(?:chiamata|tentativo) )?(?:non (?:ha |hanno )?(?:mai )?rispost[oaie]|non rispond[eo](?:no)?(?: al telefono)?|(?:no|nessuna|mancata) risposta|(?:irr|non r)aggiungibil[ei])(?: \d+)?$/;
const OFFERTA = /^(?:preventiv[oi] (?:fatt|creat|preparat|inviat|presentat|consegnat)|contratt[oi] (?:inviat|firmat|sottoscritt))[oi]$/;
const ALTRO_SCOPO = /\b(?:(?:post|dopo) vendit[ae]|assistenza|supporto|onboarding|recruit\w*|candidat\w*|personale|incaric\w*|fornitor\w*)\b/;
const haFase = (p, re) => p.stages.some(s => re.test(norm(s.name)));
const nomeDiVendita = p => /\b(?:vendit[ae]|commercial[ei]|sales|acquisizion[ei])\b/.test(norm(p.name).replace(/\b(?:post|dopo) vendit[ae]\b/g, ''))
  && !/\b(?:incaric\w*|personale|candidat\w*)\b/.test(norm(p.name));

export const fasiNonRisposta = pipeline => pipeline.stages.filter(s => NON_RISPOSTA.test(norm(s.name)));

/** La pipeline in cui arrivano i lead, o null se le candidate sono piu' d'una: non si indovina. */
export function pipelineVendita(pipelines, richieste = []) {
  const possibili = pipelines.filter(p => nomeDiVendita(p) || !ALTRO_SCOPO.test(norm(p.name)));
  const dichiarate = new Set(richieste.map(p => norm(p.name)));
  const nostre = possibili.filter(p => dichiarate.has(norm(p.name)));
  // Uno spec che dichiara solo il post vendita non dice niente sulla pipeline dei lead.
  const tutte = nostre.length ? nostre : possibili;
  if (tutte.length === 1) return tutte[0];
  let candidate = tutte.filter(nomeDiVendita);
  if (!candidate.length) candidate = tutte.filter(p => haFase(p, NON_RISPOSTA) || haFase(p, OFFERTA));
  if (candidate.length > 1) candidate = candidate.filter(p => haFase(p, NON_RISPOSTA));
  return candidate.length === 1 ? candidate[0] : null;
}

// Il prefisso "KPI" evita la collisione con la checkbox "Non risposto" di molti clienti.
export const campiKpi = pipeline => [
  { name: 'KPI Senza UTM %', dataType: 'NUMERICAL', model: 'opportunity' },
  { name: 'KPI Fonte', dataType: 'TEXT', model: 'opportunity' },
  { name: 'KPI Mezzo', dataType: 'TEXT', model: 'opportunity' },
  { name: 'KPI Campagna', dataType: 'TEXT', model: 'opportunity' },
  { name: 'KPI Vinta %', dataType: 'NUMERICAL', model: 'opportunity' },
  ...(fasiNonRisposta(pipeline).length ? [{ name: 'KPI Non risposto %', dataType: 'NUMERICAL', model: 'opportunity' }] : []),
];

// Ogni scheda riceve i suoi valori in una sola azione: due di fila possono annullarsi.
const scrivi = (name, valori) => ({ type: 'update_opportunity_field', name,
  fields: Object.entries(valori).map(([field, value]) => ({ field, value })) });
const attesa = (value, name) => ({ type: 'wait', name, value, unit: 'minutes' });

export const UTM_KPI = ['UTM Source', 'UTM Medium', 'UTM Campaign'];
const CAMPI_UTM = ['KPI Fonte', 'KPI Mezzo', 'KPI Campagna'];
const chiaveCampo = { opportunity: 'opportunityField', contact: 'contactField' };

// Un ramo chiude la catena: si guarda un parametro per livello e si scrive nell'ultimo ramo.
const copia = (model, ids, i = 0, valori = {}) => (i < ids.length ? [{
  type: 'if_else', name: `${UTM_KPI[i]} presente?`, branches: [
    { name: 'Presente', conditions: [{ [chiaveCampo[model]]: ids[i], operator: 'has_value' }],
      steps: copia(model, ids, i + 1, { ...valori, [CAMPI_UTM[i]]: `[[CAMPO: ${ids[i]}]]` }) },
    { name: 'Assente', conditions: [{ [chiaveCampo[model]]: ids[i], operator: 'has_no_value' }],
      steps: copia(model, ids, i + 1, { ...valori, [CAMPI_UTM[i]]: 'senza UTM' }) },
  ],
}] : [scrivi('Scrivi fonte, mezzo e campagna', { ...valori, 'KPI Senza UTM %': valori['KPI Fonte'] === 'senza UTM' ? 100 : 0 })]);

// Gli UTM vengono tutti dalla stessa scheda: mescolarli darebbe la fonte di un arrivo con la
// campagna di un altro. Vince l'opportunità, se il team ce ne ha scritto almeno uno.
const copiaUtm = ({ opportunity, contact }) => [{ type: 'if_else', name: 'UTM sull\'opportunità?', branches: [
  { name: 'Dall\'opportunità', match: 'any', conditions: opportunity.map(id => ({ opportunityField: id, operator: 'has_value' })), steps: copia('opportunity', opportunity) },
  { name: 'Dal contatto', conditions: opportunity.map(id => ({ opportunityField: id, operator: 'has_no_value' })), steps: copia('contact', contact) },
] }];

// Si scrive solo sul valore di partenza: una scheda nata prima dei KPI non ha valore e deve
// restare fuori dalla media (altrimenti la prima vinta da sola darebbe il 100%), e ogni
// scrittura inutile farebbe ripartire i workflow del cliente su opportunity_changed.
const passaDa = (field, prima, dopo) => [{
  type: 'if_else', name: `${field} vale ${prima}?`, branches: [
    { name: 'Da aggiornare', conditions: [{ opportunityField: field, operator: '==', value: String(prima) }], steps: [scrivi(`${field}: ${dopo}`, { [field]: dopo })] },
    { name: 'Lascia com\'è', conditions: [{ opportunityField: field, operator: '!=', value: String(prima) }], steps: [] },
  ],
}];

/**
 * I workflow dei KPI nella lingua dello spec, uno per nome con uno o piu' trigger.
 * `utm`: gli id dei campi di fonte, mezzo e campagna, per modello (il nome e' lo stesso sui due).
 */
export function workflowKpi(pipeline, utm) {
  const p = pipeline.name;
  const mute = fasiNonRisposta(pipeline).map(s => s.name);
  const stato = status => ({ kind: 'opportunity_status_changed', pipeline: p, status });
  const creata = [{ kind: 'opportunity_created', pipeline: p }];
  // I valori di partenza guardano dov'e' la scheda dopo due minuti, a mosse automatiche finite.
  // Fino ad allora il campo e' vuoto e i workflow di passaggio non scrivono.
  const vintaIniziale = altri => [{ type: 'if_else', name: 'È vinta?', branches: [
    { name: 'Vinta', conditions: [{ opportunityStatus: 'won' }], steps: [scrivi('Valori iniziali', { 'KPI Vinta %': 100, ...altri })] },
    { name: 'Non vinta', conditions: [{ opportunityStatus: 'won', operator: '!=' }], steps: [scrivi('Valori iniziali', { 'KPI Vinta %': 0, ...altri })] },
  ] }];
  return [
    // Cinque minuti: l'automazione del team scrive gli UTM sulla scheda appena nata, e due
    // scritture ravvicinate sulla stessa scheda possono annullarsi (anche con i Valori iniziali).
    { name: '[KPI] Opportunità creata', triggers: creata, steps: [attesa(5, 'Attendi gli UTM'), ...copiaUtm(utm)] },
    { name: '[KPI] Valori iniziali', triggers: creata, steps: [attesa(2, 'Attendi le mosse automatiche'), ...(mute.length ? [{
      type: 'if_else', name: 'È senza risposta?', branches: [
        { name: 'Non risposto', ...(mute.length > 1 ? { match: 'any' } : {}),
          conditions: mute.map(stage => ({ pipeline: p, stage })), steps: vintaIniziale({ 'KPI Non risposto %': 100 }) },
        { name: 'Altra fase', conditions: mute.map(stage => ({ pipeline: p, stage, operator: '!=' })),
          steps: vintaIniziale({ 'KPI Non risposto %': 0 }) },
      ] }] : vintaIniziale())] },
    ...(mute.length ? [{ name: '[KPI] Non risposto', triggers: mute.map(stage => ({ kind: 'pipeline_stage_entered', pipeline: p, stage })),
      steps: passaDa('KPI Non risposto %', 0, 100) }] : []),
    { name: '[KPI] Vinta', triggers: [stato('won')], steps: passaDa('KPI Vinta %', 0, 100) },
    // "abandoned" non e' fra gli stati provati per questo trigger (src/compile/trigger/eventi.mjs).
    { name: '[KPI] Non più vinta', triggers: [stato('open'), stato('lost')], steps: passaDa('KPI Vinta %', 100, 0) },
  ];
}

/**
 * Le righe «Da fare a mano» della consegna. `ampi` sono i workflow del cliente su
 * opportunity_changed: GHL li avvia anche quando i KPI scrivono un campo (test-location, 22/12/2026).
 */
export function righeManualiKpi(kpi, ampi = []) {
  const daPubblicare = kpi.workflow.filter(w => w.stato !== 'published' && ['creato', 'esistente'].includes(w.esito)).map(w => w.name);
  return [
    ...(daPubblicare.length ? [`Controllare che «${kpi.pipeline}» sia la pipeline in cui entrano i lead, poi pubblicare i workflow dei KPI (${daPubblicare.join(', ')}): finché restano in draft i grafici KPI della dashboard sono vuoti, e contano solo i lead arrivati dopo la pubblicazione.`] : []),
    ...kpi.workflow.filter(w => ['diverso', 'fallito'].includes(w.esito)).map(w => `Workflow ${w.name} da controllare: ${w.motivo}`),
    ...(kpi.motivo ? [`KPI di vendita: ${kpi.motivo}`] : []),
    ...(ampi.length && kpi.workflow.length ? [`Prima di pubblicare i KPI, controllare che questi workflow si fermino da soli quando il campo che aspettano non è cambiato: partono a ogni modifica della pratica, comprese quelle dei KPI. ${ampi.join(', ')}.`] : []),
    ...kpi.note,
  ];
}
