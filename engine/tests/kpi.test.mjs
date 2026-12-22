import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { campiKpi, fasiNonRisposta, pipelineVendita, righeManualiKpi, UTM_KPI, workflowKpi } from '../src/setup/vendite.mjs';
import { creaWidget, pianoVendite } from '../src/setup/dashboard.mjs';

process.env.GHL_LOCATION_ID = 'loc_fixture';
const { compilaKpi } = await import('../src/setup/kpi.mjs');
const { chain } = await import('../src/ghl/wf.mjs');

const pipe = (name, ...fasi) => ({ id: 'p-' + name, name, stages: fasi.map((n, i) => ({ id: `${name}-${i}`, name: n })) });
// Gli id che `inventario` assegna: gli stessi tre nomi, prima sul contatto e poi sull'opportunità.
const UTM = { contact: ['campo0', 'campo1', 'campo2'], opportunity: ['campo3', 'campo4', 'campo5'] };
const vendita = pipe('Vendita', 'Nuovo lead', 'No risposta 1', 'No risposta 2', 'Preventivo inviato');
const inventario = (pipeline) => ({
  ...JSON.parse(readFileSync(new URL('./fixtures/inventory.json', import.meta.url))), pipelines: [pipeline],
  customFields: [...['contact', 'opportunity'].flatMap(model => UTM_KPI.map(name => ({ name, dataType: 'TEXT', model }))), ...campiKpi(pipeline)]
    .map((f, i) => ({ ...f, id: 'campo' + i, fieldKey: `${f.model}.campo_${i}` })),
});

test('pipeline di vendita: nomi veri dei clienti, nessuna scelta fra candidate equivalenti', () => {
  const scelta = (...p) => pipelineVendita(p)?.name;
  assert.equal(scelta(pipe('Acquisizione', 'Nuovo lead'), pipe('Cross Sell', 'Vinto')), 'Acquisizione');
  assert.equal(scelta(pipe('Pipeline Commerciale', 'Nuovo contatto'), pipe('Pipeline Post-vendita: contratto', 'Anomalia')), 'Pipeline Commerciale');
  assert.equal(scelta(pipe('Gestione Lead Commerciali', 'Nuovo lead'), pipe('Gestione post vendita', 'Contratto firmato')), 'Gestione Lead Commerciali');
  assert.equal(scelta(pipe('Acquisizione e Vendita', 'No risposta 1'), pipe('Finalizzazione Vendita', 'Contratto inviato')), 'Acquisizione e Vendita');
  assert.equal(scelta(pipe('Attrezzature', 'Non risposto'), pipe('Implantologia', 'Non risposto')), undefined);
  assert.equal(scelta(pipe('Vendita diretta', 'Proposta'), pipe('Vendita rateizzata', 'Proposta')), undefined);
  assert.equal(pipelineVendita([pipe('Vendita', 'A'), pipe('Altra', 'B')], [{ name: 'altra' }]).name, 'Altra');
  assert.equal(pipelineVendita([pipe('Vendita', 'A'), pipe('Post vendita', 'B')], [{ name: 'Post vendita' }]).name, 'Vendita');
  for (const nome of ['Post vendita', 'Recruiting', 'Assistenza clienti', 'Acquisizione incarico']) assert.equal(scelta(pipe(nome, 'Nuovo')), undefined, nome);
  assert.equal(scelta(pipe('Dopo vendita', 'Consegna'), pipe('Lead', 'Non risposto')), 'Lead');
});

test('fasi di mancata risposta: varianti vere sì, sosia no', () => {
  const fasi = ['1a chiamata non risposto', 'Primo tentativo non risposto', 'Non risponde al telefono', 'Lead non risposto', 'Non ha mai risposto', 'Irraggiungibile',
    'Non risposto', 'Non risponde', 'No risposta', 'No risposta 5', '1° chiamata non risposto', '2 chiamata non risposto'];
  assert.deepEqual(fasiNonRisposta(pipe('V', ...fasi, 'Contattato', 'Acconto corrisposto', 'Da richiamare', 'No esito preventivo')).map(s => s.name), fasi);
});

test('i workflow dei KPI compilano, con un trigger per fase e per stato', () => {
  const piano = compilaKpi(workflowKpi(vendita, UTM), inventario(vendita), 'Fixture');
  assert.deepEqual(piano.map(w => [w.name, w.triggers.length]), [['[KPI] Opportunità creata', 1],
    ['[KPI] Valori iniziali', 1], ['[KPI] Non risposto', 2], ['[KPI] Vinta', 1], ['[KPI] Non più vinta', 2]]);
  const [prima, seconda] = piano[2].triggers.map(t => t.conditions.find(c => c.field === 'opportunity.pipelineStageId').value);
  assert.deepEqual([prima, seconda], ['Vendita-1', 'Vendita-2']);
  assert.deepEqual(piano[4].triggers.map(t => t.conditions[0].value), ['open', 'lost']);
  const senzaFase = pipe('Vendita', 'Nuovo lead', 'Preventivo inviato');
  assert.equal(compilaKpi(workflowKpi(senzaFase, UTM), inventario(senzaFase), 'Fixture').length, 4);
});

test('ogni ramo scrive sulla scheda una volta sola, con tutti i suoi campi', () => {
  const scritture = [];
  const visita = (steps, sopra = 0) => steps.forEach(s => {
    if (s.branches) s.branches.forEach(b => visita(b.steps, sopra));
    else if (s.type === 'update_opportunity_field') scritture.push(s.fields.map(f => f.field).join(','));
  });
  const [creata, iniziali] = workflowKpi(vendita, UTM);
  visita(creata.steps); visita(iniziali.steps);
  assert.deepEqual([...new Set(scritture)], ['KPI Fonte,KPI Mezzo,KPI Campagna,KPI Senza UTM %', 'KPI Vinta %,KPI Non risposto %']);
  assert.equal(scritture.length, 16 + 4);
  const passi = compilaKpi([creata], inventario(vendita), 'Fixture')[0];
  const azioni = chain(passi.steps).filter(s => s.type === 'internal_update_opportunity');
  assert.deepEqual(azioni.map(s => s.attributes.__customInputFields__.length), Array(16).fill(4));
});

test('gli UTM dell\'opportunità vincono, quelli del contatto valgono solo se lì non ce n\'è nessuno', () => {
  const [creata] = workflowKpi(vendita, UTM);
  // Esegue i rami con i valori che la scheda ha dopo l'attesa.
  const esegui = (valori) => {
    let steps = creata.steps.slice(1);
    for (;;) {
      const [passo] = steps;
      if (!passo.branches) return Object.fromEntries(passo.fields.map(f => [f.field, f.value]));
      const veri = passo.branches.filter(b => b.conditions[b.match === 'any' ? 'some' : 'every'](c =>
        !!valori[c.opportunityField ?? c.contactField] === (c.operator === 'has_value')));
      assert.equal(veri.length, 1, passo.name);
      steps = veri[0].steps;
    }
  };
  const esito = (valori) => Object.values(esegui(valori));
  const campo = id => `[[CAMPO: ${id}]]`, no = 'senza UTM';
  assert.deepEqual(esito({ campo0: 'google', campo1: 'cpc', campo2: 'estate' }), [campo('campo0'), campo('campo1'), campo('campo2'), 0]);
  assert.deepEqual(esito({ campo3: 'meta', campo4: 'paid', campo5: 'inverno' }), [campo('campo3'), campo('campo4'), campo('campo5'), 0]);
  assert.deepEqual(esito({ campo0: 'google', campo1: 'cpc', campo2: 'estate', campo3: 'meta' }), [campo('campo3'), no, no, 0]);
  assert.deepEqual(esito({ campo5: 'inverno' }), [no, no, campo('campo5'), 100]);
  assert.deepEqual(esito({}), [no, no, no, 100]);
  const testo = JSON.stringify(compilaKpi([creata], inventario(vendita), 'Fixture')[0].steps);
  assert.ok(testo.includes('{{contact.campo_0}}') && testo.includes('{{opportunity.campo_3}}'));
});

test('un campo KPI mancante ferma la compilazione invece di scrivere un piano parziale', () => {
  const inv = inventario(vendita);
  inv.customFields = inv.customFields.filter(f => f.name !== 'KPI Vinta %');
  assert.throws(() => compilaKpi(workflowKpi(vendita, UTM), inv, 'Fixture'), /KPI Vinta %/);
});

const campi = p => Object.fromEntries(campiKpi(p).map((c, i) => [c.name, 'id' + i]));
test('dashboard KPI: ogni widget ha un filtro, le due fasi mute in un solo conteggio', () => {
  const { widgets } = pianoVendite([vendita], [], campi(vendita));
  assert.ok(widgets.every(w => w.filters.length));
  assert.equal(new Set(widgets.map(w => w.title)).size, widgets.length);
  const muto = widgets.find(w => w.title === 'Ora in Non risposto');
  assert.deepEqual([muto.oggi, muto.filters.at(-1).operator, muto.filters.at(-1).value], [true, 'in', ['Vendita-1', 'Vendita-2']]);
  assert.ok(!widgets.some(w => /ferm|canale/i.test(w.title)));
  const senza = pipe('Vendita', 'Nuovo lead');
  assert.ok(!pianoVendite([senza], [], campi(senza)).widgets.some(w => /non risposto/i.test(w.title)));
  assert.ok(!pianoVendite([vendita]).widgets.some(w => w.title === 'Tasso di conversione %'));
});

test('impaginazione senza sovrapposizioni, media presa dal catalogo o errore', () => {
  const c = campi(vendita);
  const catalogo = { definitions: {}, groups: {}, filters: {}, tableColumns: {}, aggregations: {} };
  for (const m of ['crm-contacts', 'crm-opportunities']) {
    catalogo.definitions[m] = ['counts', 'total-value'].map(t => ({ identifier: m + '-' + t, chartType: ['numeric', 'donut', 'bar', 'table'],
      visibleIn: ['dashboard'], options: { aggregations: [{ operator: 'count', field: 'id' }] }, _settings: { apiConfig: {} } }));
    catalogo.groups[m] = { fields: ['pipeline_stage_id', 'lost_reason_id', 'assigned_to', ...Object.values(c).map(i => `custom_fields.${i}.raw`)].map(value => ({ value })) };
    catalogo.filters[m] = { fields: ['pipeline_id', 'pipeline_stage_id', 'status', 'attributions.is_first']
      .map(field => ({ field, operators: ['eq', 'in', 'gte'].map(value => ({ value })) }))
 };
    catalogo.aggregations[m] = Object.values(c).map(i => ({ operator: 'avg', field: 'custom_fields.' + i }));
    catalogo.tableColumns[m] = { columns: ['name', 'pipelineName', 'stage', 'status', 'monetaryValue', 'source', 'utmSource', 'utmMedium', 'utmCampaign', 'utmKeyword', 'utmContent'].map(key => ({ key })) };
  }
  const piano = pianoVendite([vendita], [], c);
  const widget = creaWidget(piano, catalogo, 'loc');
  const numeri = piano.widgets.filter(w => w.chartType === 'numeric'), altri = piano.widgets.filter(w => w.chartType !== 'numeric');
  for (const n of [5, 6, 7, 8, 9, 10, 11]) {
    const celle = new Set();
    const disposti = creaWidget({ widgets: [...Array(n).fill(numeri[0]), ...altri] }, catalogo, 'loc');
    for (const { layout: l } of disposti) for (let x = l.x; x < l.x + l.w; x++) for (let y = l.y; y < l.y + l.h; y++) {
      assert.ok(x < 12 && !celle.has(`${x},${y}`), `${n} numeri, sovrapposto in ${x},${y}`); celle.add(`${x},${y}`);
    }
    // Cinque numeri non riempiono due righe: resta una casella vuota, coperta a sinistra da un numero.
    assert.equal(12 * Math.max(...disposti.map(w => w.layout.y + w.layout.h)) - celle.size, n === 5 ? 16 : 0, `${n} numeri, celle vuote`);
  }
  assert.equal(widget.find(w => w.title === 'Tasso di conversione %').options.aggregations[0].field, 'custom_fields.' + c['KPI Vinta %']);
  catalogo.aggregations['crm-opportunities'] = [];
  assert.throws(() => creaWidget(piano, catalogo, 'loc'), /Media/);
});

test('la consegna chiede di pubblicare solo i draft e nomina ciò che non è conforme', () => {
  const righe = righeManualiKpi({ note: ['nota'], workflow: [{ name: 'A', esito: 'creato', stato: 'draft' }, { name: 'B', esito: 'esistente', stato: 'published' },
    { name: 'C', esito: 'diverso', stato: 'draft', motivo: '1/2 passi' }] });
  assert.equal(righe.length, 3);
  assert.match(righe[0], /\(A\)/);
  assert.match(righe[1], /C.*1\/2 passi/);
  assert.match(righeManualiKpi({ note: [], workflow: [{ name: 'A', esito: 'creato', stato: 'published' }] }, ['Acconto'])[0], /Acconto/);
});

/** kpiVendite contro un CRM finto in un processo suo: client e lettura/scrittura workflow sostituiti. */
function conCrmFinto(corpo) {
  const u = path => JSON.stringify(new URL('../src/' + path, import.meta.url).href);
  const r = spawnSync(process.execPath, ['--experimental-test-module-mocks', '--input-type=module', '-e', `
    import { mock } from 'node:test';
    import assert from 'node:assert/strict';
    const { IMPOSTAZIONI_WORKFLOW } = await import(${u('ghl/impostazioni-workflow.mjs')});
    const wf = await import(${u('ghl/wf.mjs')} + '?vero');
    const client = await import(${u('ghl/client.mjs')} + '?vero');
    const vendita = ${JSON.stringify(vendita)};
    const inventario = ${JSON.stringify({ ...inventario(vendita), customFields: inventario(vendita).customFields.slice(0, 6) })};
    const crm = { campi: [...inventario.customFields], motivi: [], wf: new Map(), scritture: [], rompi: null };
    let n = 0;
    mock.module(${u('ghl/client.mjs')}, { namedExports: { ...client, LOCATION: 'loc_fixture', pitOk: async (metodo, path, { body } = {}) => {
      const lista = path.includes('lost-reason') ? 'motivi' : 'campi';
      if (metodo === 'POST') { crm.scritture.push(body.name); crm[lista].push({ ...body, id: lista + ++n, fieldKey: body.model + '.k' + n }); return {}; }
      return { customFields: [...crm.campi], lostReasons: [...crm.motivi] };
    } } });
    mock.module(${u('ghl/wf.mjs')}, { namedExports: { ...wf,
      listWorkflows: async () => [...crm.wf.values()].map(({ id, name, status }) => ({ id, name, status })),
      getWorkflow: async id => crm.wf.get(id), getTriggers: async id => [...crm.wf.get(id).triggers].reverse(),
      scriviWorkflow: async w => {
        if (crm.rompi === w.name) throw Error('rete caduta');
        crm.scritture.push(w.name);
        const id = 'wf' + ++n, triggers = w.triggers.map((t, i) => ({ ...t, id: id + 't' + i, active: false, deleted: false, workflow_id: id, workflowId: id,
          actions: t.actions.map(a => ({ ...a, workflow_id: id })) }));
        crm.wf.set(id, { id, name: w.name, status: 'draft', version: 2, workflowData: { templates: wf.chain(w.steps) }, triggers, ...IMPOSTAZIONI_WORKFLOW });
        const si = { ok: true };
        return { back: { id }, save: { autoSave: si, commit: si, validate: si }, toccatoDaAltri: false };
      } } });
    const { kpiVendite } = await import(${u('setup/kpi.mjs')});
    const gira = () => kpiVendite({ inventario: { ...inventario, customFields: [...crm.campi] }, client: 'Fixture' });
    ${corpo}`], { encoding: 'utf8', env: { ...process.env, GHL_LOCATION_ID: 'loc_fixture', NODE_TEST_CONTEXT: '' } });
  assert.equal(r.status, 0, r.stderr);
}

test('kpiVendite crea tutto una volta, il secondo giro non scrive niente', () => conCrmFinto(`
  const primo = await gira();
  assert.equal(primo.esito, 'pronti', JSON.stringify(primo));
  assert.deepEqual(primo.workflow.map(w => w.esito), Array(5).fill('creato'));
  assert.equal(primo.motivoPerdita, 'Non risponde');
  crm.scritture.length = 0;
  const secondo = await gira();
  assert.deepEqual([secondo.esito, ...secondo.workflow.map(w => w.esito)], ['pronti', ...Array(5).fill('esistente')]);
  assert.deepEqual(crm.scritture, []);
`));

test('un workflow fallito non ferma gli altri, un omonimo cambiato o doppio resta com\'era', () => conCrmFinto(`
  crm.rompi = '[KPI] Vinta';
  const primo = await gira();
  assert.equal(primo.esito, 'parziale');
  assert.deepEqual(primo.workflow.filter(w => w.esito !== 'creato').map(w => [w.name, w.motivo]), [['[KPI] Vinta', 'rete caduta']]);
  const [uno, due] = [...crm.wf.values()];
  uno.workflowData.templates.pop();
  crm.wf.set('copia', { ...due, id: 'copia' });
  crm.rompi = null; crm.scritture.length = 0;
  const secondo = await gira();
  const esito = nome => secondo.workflow.find(w => w.name === nome).esito;
  assert.deepEqual([esito(uno.name), esito(due.name), esito('[KPI] Vinta')], ['diverso', 'fallito', 'creato']);
  assert.deepEqual(crm.scritture, ['[KPI] Vinta']);
`));

test('gli stessi workflow puntati su un\'altra pipeline sono diversi, non pronti', () => conCrmFinto(`
  await gira();
  inventario.pipelines = [{ ...vendita, id: 'p-nuova', name: 'Vendita nuova', stages: vendita.stages.map(s => ({ ...s, id: 'n-' + s.id })) }];
  const secondo = await gira();
  assert.equal(secondo.esito, 'parziale');
  assert.deepEqual(secondo.workflow.map(w => w.esito), Array(5).fill('diverso'));
`));

test('pipeline di vendita ambigua: nessuna scrittura', () => conCrmFinto(`
  inventario.pipelines = ['Vendita diretta', 'Vendita rateizzata'].map(name => ({ id: name, name, stages: [{ id: 's', name: 'Proposta' }] }));
  assert.equal((await gira()).esito, 'non applicabile');
  assert.deepEqual(crm.scritture, []);
`));
