import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { fasiNonRisposta, norm, pipelineVendita } from './vendite.mjs';

const base = 'https://backend.leadconnectorhq.com/reporting/dashboards';
const TITOLO = 'Vendite e acquisizione';
const id = () => randomBytes(12).toString('hex');
const fasi = [
  ['Preventivi fatti', /^preventiv[oi] (?:fatt[oi]|creat[oi]|preparat[oi]|inviat[oi]|presentat[oi]|consegnat[oi])$/],
  ['Contratti inviati', /^contratt[oi] inviat[oi]$/],
  ['Contratti firmati', /^contratt[oi] (?:firmat[oi]|sottoscritt[oi])$/],
];
const colonne = ['name', 'pipelineName', 'stage', 'status', 'monetaryValue', 'source',
  'utmSource', 'utmMedium', 'utmCampaign', 'utmKeyword', 'utmContent'];
const canale = 'attributions.utm_session_source.keyword';
const condizione = (field, value, label, operator = 'eq') => ({
  field, operator, value,
  uiMeta: { fieldMeta: { customField: { value: '', savedOptionPairs: [] },
    savedOptionPairs: label ? [value].flat().map((v, i) => ({ label: [label].flat()[i], value: v })) : [] } },
});
const opportunita = 'crm-opportunities', contatti = 'crm-contacts';

/*
 * I KPI di vendita. `campi` sono gli id dei campi KPI creati da kpi.mjs.
 * `oggi`: la situazione di adesso, senza il periodo scelto in alto. Ogni widget ha almeno un
 * filtro: senza, la UI manda `null` e il report risponde 422 "Invalid filters format".
 */
function widgetKpi(pipeline, campi) {
  const cf = nome => 'custom_fields.' + campi[nome];
  const testo = nome => cf(nome) + '.raw';
  const stato = s => condizione('status', s, s);
  const mute = 'KPI Non risposto %' in campi ? fasiNonRisposta(pipeline) : [];
  const [fonte, mezzo, campagna] = ['KPI Fonte', 'KPI Mezzo', 'KPI Campagna'].map(testo);
  const w = (title, chartType, { valore, media, gruppo, filtri = [], oggi = false, modulo = opportunita } = {}) => ({
    title, chartType, modulo, identifier: modulo + (valore ? '-total-value' : '-counts'), media: media && cf(media), gruppo, oggi,
    filters: [...(modulo === opportunita ? [condizione('pipeline_id', pipeline.id, pipeline.name)] : []), ...filtri] });
  return {
    numeri: [
      w('Nuovi lead', 'numeric'),
      w('Valore pipeline aperta', 'numeric', { valore: true, filtri: [stato('open')], oggi: true }),
      w('Valore vinto', 'numeric', { valore: true, filtri: [stato('won')] }),
      w('Tasso di conversione %', 'numeric', { media: 'KPI Vinta %' }),
      w('Lead senza UTM %', 'numeric', { media: 'KPI Senza UTM %', modulo: contatti, filtri: [condizione(cf('KPI Senza UTM %'), 0, '0', 'gte')] }),
      ...(mute.length ? [w('Ora in Non risposto', 'numeric', { oggi: true, filtri: [stato('open'), mute.length === 1
        ? condizione('pipeline_stage_id', mute[0].id, mute[0].name)
        : condizione('pipeline_stage_id', mute.map(s => s.id), mute.map(s => s.name), 'in')] })] : []),
    ],
    grafici: [
      w('Lead per fonte', 'donut', { gruppo: fonte }),
      w('Lead per mezzo', 'donut', { gruppo: mezzo }),
      w('Lead per campagna', 'donut', { gruppo: campagna }),
      w('Conversione % per fonte', 'bar', { gruppo: fonte, media: 'KPI Vinta %' }),
      ...(mute.length ? [w('Non risposto % per fonte', 'bar', { gruppo: fonte, media: 'KPI Non risposto %' }),
        w('Non risposto % per campagna', 'bar', { gruppo: campagna, media: 'KPI Non risposto %' })] : []),
      w('Opportunità per fase', 'bar', { gruppo: 'pipeline_stage_id', filtri: [stato('open')], oggi: true }),
      w('Perse per motivo', 'donut', { gruppo: 'lost_reason_id', filtri: [stato('lost')] }),
      w('Vinte per fonte', 'bar', { gruppo: fonte, filtri: [stato('won')] }),
      w('Vinte per campagna', 'bar', { gruppo: campagna, filtri: [stato('won')] }),
      w('Valore vinto per fonte', 'bar', { valore: true, gruppo: fonte, filtri: [stato('won')] }),
      w('Valore vinto per campagna', 'bar', { valore: true, gruppo: campagna, filtri: [stato('won')] }),
      w('Opportunità per commerciale', 'bar', { gruppo: 'assigned_to' }),
      w('Valore vinto per commerciale', 'bar', { valore: true, gruppo: 'assigned_to', filtri: [stato('won')] }),
    ],
  };
}

/** Senza `campi` (KPI non creati) restano i widget che leggono solo dati nativi di GHL. */
export function pianoVendite(pipelines, richieste = [], campi = {}) {
  const note = [];
  const pipeline = pipelineVendita(pipelines, richieste);
  const filtri = pipeline ? [condizione('pipeline_id', pipeline.id, pipeline.name)] : [];
  const attribuzione = condizione('attributions.is_first', 'true');
  const kpi = pipeline && campi['KPI Fonte'] ? widgetKpi(pipeline, campi) : null;
  const widgets = [...(kpi?.numeri ?? [])];
  const aggiungi = (title, filters, tipo = 'counts', chartType = 'numeric', modulo = opportunita, gruppo) =>
    widgets.push({ title, filters, identifier: modulo + '-' + tipo, chartType, modulo, gruppo });
  if (!kpi) {
    aggiungi('Contatti per canale di primo arrivo', [attribuzione], 'counts', 'donut', contatti, canale);
    aggiungi('Opportunità per canale di primo arrivo', [...filtri, attribuzione], 'counts', 'donut', opportunita, canale);
    aggiungi(pipeline ? 'Opportunità · ' + pipeline.name : 'Opportunità · tutte le pipeline', filtri);
    for (const s of pipeline ? fasiNonRisposta(pipeline) : []) aggiungi('In fase · ' + s.name, [...filtri, condizione('pipeline_stage_id', s.id, s.name)]);
  }
  if (!pipeline) note.push('Pipeline di vendita non univoca o assente. Vista su tutte le pipeline, verificare le fasi commerciali.');
  for (const [nome, re] of pipeline ? fasi : []) {
    const matches = pipeline.stages.filter(s => re.test(norm(s.name)));
    if (!matches.length) note.push(nome + ': fase non identificata in ' + pipeline.name);
    for (const s of matches) {
      const filtro = [...filtri, condizione('pipeline_stage_id', s.id, s.name)];
      aggiungi('In fase · ' + s.name, filtro);
      if (nome === 'Contratti firmati') aggiungi('Valore · ' + s.name, filtro, 'total-value');
    }
  }
  if (!kpi && !widgets.some(w => w.identifier.endsWith('total-value'))) {
    aggiungi('Opportunità vinte', [...filtri, condizione('status', 'won')]);
    aggiungi('Valore opportunità vinte', [...filtri, condizione('status', 'won')], 'total-value');
    note.push('Il valore delle opportunità vinte misura le vendite, la firma resta da verificare.');
  }
  widgets.push(...(kpi?.grafici ?? []));
  aggiungi('Opportunità e UTM · prima attribuzione', [...filtri, attribuzione], 'counts', 'table');
  return { widgets, note, pipeline: pipeline?.name };
}

// I campi personalizzati stanno nel catalogo in una voce sola, con gli operatori divisi per tipo.
// L'unico filtro nostro di quel genere e' su un campo numerico.
const filtroNoto = (voci, f) => (f.field.startsWith('custom_fields.')
  ? voci.find(c => c.field === 'custom_fields')?.operators.NUMERICAL
  : voci.find(c => c.field === f.field)?.operators)?.some(o => o.value === f.operator);

export function creaWidget(piano, catalogo, location) {
  let x = 0, y = 0, riga = 0;
  // Righe di numeri quasi uguali (9 = 3+3+3). Una casella sola lascerebbe salire i grafici di
  // mezza pagina, perche' GHL compatta verso l'alto e un numero non supera 4 colonne.
  const numeri = piano.widgets.filter(w => w.chartType === 'numeric').length, quante = Math.ceil(numeri / 4);
  const larghezze = Array.from({ length: quante }, (_, r) => Math.ceil((numeri - r) / quante)).flatMap(n => Array(n).fill(n === 4 ? 3 : 4));
  return piano.widgets.map(({ title, filters, identifier, chartType, modulo, gruppo, media, oggi }) => {
    const def = catalogo.definitions?.[modulo]?.find(w => w.identifier === identifier);
    if (!def?.chartType.includes(chartType) || !def.visibleIn.includes('dashboard') ||
        !def.options.aggregations?.length || !def._settings?.apiConfig ||
        filters.some(f => !filtroNoto(catalogo.filters[modulo].fields, f))) {
      throw Error('Configurazione non disponibile nel catalogo GHL per ' + title);
    }
    const mediaCampo = media && catalogo.aggregations?.[modulo]?.find(a => a.operator === 'avg' && a.field === media);
    if (media && !mediaCampo) throw Error('Media del campo KPI assente dal catalogo GHL per ' + title);
    const options = { aggregations: mediaCampo ? [mediaCampo] : def.options.aggregations, dateProperty: 'date_added',
      comparisonDateProperty: 'no_comparison', dateRangeOverride: { operator: oggi ? 'till_date' : 'dashboard_date_range' },
      filters: filters.length ? [{ group: 'OR', filters: [{ group: 'AND', filters }] }] : [],
      comparisonPositiveIndicator: true };
    if (gruppo) {
      if (!catalogo.groups[modulo].fields.some(f => f.value === gruppo)) throw Error('Raggruppamento assente dal catalogo GHL per ' + title);
      options.groupBy = { fields: [gruppo], limit: 10, orderBy: 'desc' };
    }
    if (chartType === 'table') {
      const columns = colonne.map(key => {
        const c = catalogo.tableColumns[modulo].columns.find(col => col.key === key);
        if (!c) throw Error('Colonna non disponibile nel catalogo GHL — ' + key);
        return { ...c, isSelected: true, isDisplayed: true };
      });
      options.tableProperties = { columns, order: 'desc', orderBy: 'name', limit: 10 };
    }
    const [w, h] = chartType === 'numeric' ? [larghezze.shift(), 4] : [chartType === 'table' ? 12 : 6, 8];
    if (x + w > 12 || (x && h !== riga)) { x = 0; y += riga; }
    riga = h;
    const layout = { x, y, w, h, minW: chartType === 'table' ? 9 : w, minH: h, v: 2 };
    x += w;
    if (x === 12) { x = 0; y += h; }
    return { deleted: false, hasTrimmedFilters: false, _id: id(), identifier, module: modulo,
      moduleName: def.moduleName, group: def.group, title, chartType, options, locationId: location,
      apiConfig: def._settings.apiConfig, ...(def.extras ? { extras: def.extras } : {}),
      metricId: null, externalDataConfig: null, dashboardWidgetId: id(), layout };
  });
}

function contenuto(w) {
  const o = w.options;
  return [w.title, w.identifier, w.chartType, w.module, o.dateProperty, o.dateRangeOverride?.operator,
    o.aggregations.map(a => [a.operator, a.field]), o.groupBy?.fields,
    o.tableProperties?.columns.filter(c => c.isSelected && c.isDisplayed).map(c => c.key),
    (o.filters ?? []).map(g => [g.group, g.filters.map(h => [h.group, h.filters.map(f => [f.field, f.operator, f.value])])])];
}

export async function dashboardVendite({ ghl, location, pipelines, richieste, campi, titolo = TITOLO, apply = false }) {
  const piano = pianoVendite(pipelines ?? [], richieste, campi);
  const risultato = { pipeline: piano.pipeline, note: piano.note, attesi: piano.widgets.map(w => w.title) };
  const leggi = async path => {
    const r = await ghl('GET', base + path + '?locationId=' + location, { raw: true });
    if (!r.ok || r.data?.success !== true || !r.data.data) throw Error('Lettura dashboard ' + path + ' HTTP ' + r.status);
    return r.data.data;
  };
  const cerca = async () => {
    const { dashboard, sharedDashboards } = await leggi('');
    const hits = [...dashboard, ...sharedDashboards].filter(d => norm(d.title) === norm(titolo));
    if (hits.length > 1) throw Error('Più dashboard omonime, nessuna modifica');
    if (hits.length && !/^[a-f0-9]{24}$/.test(hits[0]._id)) throw Error('ID dashboard non valido');
    return hits[0]?._id;
  };
  try {
    if (!Array.isArray(pipelines)) throw Error('Inventario pipeline non disponibile');
    const widgets = creaWidget(piano, await leggi('/widgets-definitions'), location);
    let dashboardId = await cerca();
    const nuova = !dashboardId;
    if (!apply) return { ...risultato, esito: 'dry-run', nuova };
    if (nuova) {
      const body = { locationId: location, title: titolo, isPrivate: false, permissionAccess: [
        { role: 'account_admin', permission: 'read' }, { role: 'account_user', permission: 'no-access' },
      ] };
      const post = await ghl('POST', base, { raw: true, body });
      if (!post.ok || post.data?.success === false) throw Error('Creazione dashboard HTTP ' + post.status);
      dashboardId = await cerca();
      const creato = post.data?.data?._id ?? post.data?.data?.dashboard?._id ?? post.data?._id;
      if (!dashboardId || dashboardId !== creato) throw Error('Identità della dashboard creata non confermata');
    }
    risultato.id = dashboardId;
    const rileggi = async () => {
      const data = await leggi('/' + dashboardId);
      const d = data.dashboard;
      if (d?._id !== dashboardId || d.locationId !== location || d.title !== titolo || d.deleted !== false ||
          !Array.isArray(data.widgets) || !Array.isArray(data.dashboardWidgets)) throw Error('Dashboard non conforme alla location o al titolo');
      return data;
    };
    const verificaPermessi = async () => {
      const accesso = await leggi('/' + dashboardId + '/permissions');
      const ruoli = accesso.permission;
      if (accesso.isPrivate !== false || !Array.isArray(ruoli) ||
          !ruoli.some(p => p.role === 'account_admin' && ['read', 'write', 'full'].includes(p.permission)) ||
          (nuova && ruoli.some(p => p.role === 'account_admin' && p.permission !== 'read')) ||
          ruoli.some(p => p.role === 'account_user' && p.permission !== 'no-access')) {
        throw Error('Verificare i permessi della dashboard. Accesso previsto per gli amministratori della location.');
      }
    };
    let data = await rileggi();
    if (!nuova && !data.widgets.length && !data.dashboardWidgets.length) {
      throw Error('Dashboard esistente vuota. Verificare eventuali salvataggi interrotti e completarla manualmente.');
    }
    if (nuova) {
      if (data.dashboard.curVer == null) data = await rileggi();
      if (!Number.isInteger(data.dashboard.__v)) throw Error('Versione dashboard non leggibile');
      if (data.widgets.length || data.dashboardWidgets.length) throw Error('Dashboard già popolata, nessuna modifica');
      await verificaPermessi();
      const body = { title: titolo, activityBuffer: { create: widgets.map(w => ({ [w._id]: w })) },
        layout: widgets.map(w => ({ ...w.layout, id: w.dashboardWidgetId, cellHeight: '54px' })),
        themeConfig: { dashboardTheme: { themeName: 'none', titleColor: '#101828', backgroundColor: '#FFFFFF',
          metricColor: '#334155', linkColor: '#2970ff' }, widgetTheme: {} },
        version: data.dashboard.__v, isAutoSave: true };
      const put = await ghl('PUT', base + '/' + dashboardId + '?locationId=' + location, { raw: true, body });
      if (!put.ok && put.data?.errorType === 'dashboard_version_error') throw Error('Versione dashboard superata, nessuna sovrascrittura');
      if (!put.ok || put.data?.success === false) throw Error('Salvataggio widget HTTP ' + put.status);
      const commit = await ghl('POST', base + '/' + dashboardId + '/versions/commit?locationId=' + location,
        { raw: true, body: { trigger: 'navigate' } });
      if (!commit.ok || commit.data?.success === false) throw Error('Conferma versione dashboard HTTP ' + commit.status);
      data = await rileggi();
    }
    const verificati = widgets.filter(w => data.widgets.some(v =>
      v.locationId === location && !v.deleted && isDeepStrictEqual(contenuto(v), contenuto(w)) &&
      data.dashboardWidgets.some(link => link.dashboardId === dashboardId && link.widgetId === v._id &&
        link.locationId === location && !link.deleted && link.layout?.w > 0 && link.layout?.h > 0)));
    risultato.verificati = verificati.map(w => w.title);
    if (verificati.length !== widgets.length) throw Error('Widget o filtri non confermati. Se nessuno ha modificato la dashboard, cancellarla: la run successiva la ricrea.');
    await verificaPermessi();
    return { ...risultato, esito: nuova ? 'creata' : 'esistente' };
  } catch (error) {
    return { ...risultato, esito: 'fallito', motivo: error.message.slice(0, 180) };
  }
}
