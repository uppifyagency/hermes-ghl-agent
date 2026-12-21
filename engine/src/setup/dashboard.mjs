import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const base = 'https://backend.leadconnectorhq.com/reporting/dashboards';
const titolo = 'Vendite e acquisizione';
const id = () => randomBytes(12).toString('hex');
const norm = s => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const fasi = [
  ['Non risposti', /^(?:non (?:ha |hanno )?rispost[oaie]|nessuna risposta|non risponde|mancata risposta)(?: \d+)?$/],
  ['Preventivi fatti', /^preventiv[oi] (?:fatt[oi]|creat[oi]|preparat[oi]|inviat[oi]|presentat[oi]|consegnat[oi])$/],
  ['Contratti inviati', /^contratt[oi] inviat[oi]$/],
  ['Contratti firmati', /^contratt[oi] (?:firmat[oi]|sottoscritt[oi])$/],
];
const colonne = ['name', 'pipelineName', 'stage', 'status', 'monetaryValue', 'source',
  'utmSource', 'utmMedium', 'utmCampaign', 'utmKeyword', 'utmContent'];
const canale = 'attributions.utm_session_source.keyword';
const condizione = (field, value, label) => ({
  field, operator: 'eq', value,
  uiMeta: { fieldMeta: { customField: { value: '', savedOptionPairs: [] }, savedOptionPairs: label ? [{ label, value }] : [] } },
});

export function pianoVendite(pipelines, richieste = []) {
  const note = [];
  const dichiarate = new Set(richieste.map(p => norm(p.name)));
  const candidate = pipelines.filter(p => !dichiarate.size || dichiarate.has(norm(p.name)));
  const commerciali = candidate.filter(p => /\b(vendit[ae]|commerciale|sales)\b/.test(norm(p.name)));
  const possibili = commerciali.length ? commerciali :
    candidate.filter(p => p.stages.some(s => fasi.slice(1).some(([, re]) => re.test(norm(s.name)))));
  const pipeline = possibili.length === 1 ? possibili[0] : null;
  const filtri = pipeline ? [condizione('pipeline_id', pipeline.id, pipeline.name)] : [];
  const attribuzione = condizione('attributions.is_first', 'true');
  const widgets = [];
  const aggiungi = (title, filters, tipo = 'counts', chartType = 'numeric', modulo = 'crm-opportunities') =>
    widgets.push({ title, filters, identifier: modulo + '-' + tipo, chartType, modulo });
  aggiungi('Contatti per canale di primo arrivo', [attribuzione], 'counts', 'donut', 'crm-contacts');
  aggiungi('Opportunità per canale di primo arrivo', [...filtri, attribuzione], 'counts', 'donut');
  aggiungi(pipeline ? 'Opportunità · ' + pipeline.name : 'Opportunità · tutte le pipeline', filtri);
  if (!pipeline) note.push('Pipeline di vendita non univoca o assente. Vista su tutte le pipeline, verificare le fasi commerciali.');
  for (const [nome, re] of pipeline ? fasi : []) {
    const matches = pipeline.stages.filter(s => re.test(norm(s.name)));
    if (!matches.length) note.push(nome + ' — fase non identificata in ' + pipeline.name);
    for (const s of matches) {
      const filtro = [...filtri, condizione('pipeline_stage_id', s.id, s.name)];
      aggiungi('In fase · ' + s.name, filtro);
      if (nome === 'Contratti firmati') aggiungi('Valore · ' + s.name, filtro, 'total-value');
    }
  }
  if (!widgets.some(w => w.identifier.endsWith('total-value'))) {
    aggiungi('Opportunità vinte', [...filtri, condizione('status', 'won')]);
    aggiungi('Valore opportunità vinte', [...filtri, condizione('status', 'won')], 'total-value');
    note.push('Il valore delle opportunità vinte misura le vendite, la firma resta da verificare.');
  }
  aggiungi('Opportunità e UTM · prima attribuzione', [...filtri, attribuzione], 'counts', 'table');
  return { widgets, note, pipeline: pipeline?.name };
}

export function creaWidget(piano, catalogo, location) {
  let x = 0, y = 0;
  return piano.widgets.map(({ title, filters, identifier, chartType, modulo }) => {
    const def = catalogo.definitions?.[modulo]?.find(w => w.identifier === identifier);
    if (!def?.chartType.includes(chartType) || !def.visibleIn.includes('dashboard') ||
        !def.options.aggregations?.length || !def._settings?.apiConfig ||
        filters.some(f => !catalogo.filters[modulo].fields.some(c => c.field === f.field && c.operators.some(o => o.value === f.operator)))) {
      throw Error('Configurazione non disponibile nel catalogo GHL per ' + title);
    }
    const options = { aggregations: def.options.aggregations, dateProperty: 'date_added',
      comparisonDateProperty: 'no_comparison', dateRangeOverride: { operator: 'dashboard_date_range' },
      filters: filters.length ? [{ group: 'OR', filters: [{ group: 'AND', filters }] }] : [],
      comparisonPositiveIndicator: true };
    if (chartType === 'donut') {
      if (!catalogo.groups[modulo].fields.some(f => f.value === canale)) throw Error('Canali non disponibili');
      options.groupBy = { fields: [canale], limit: 10, orderBy: 'desc' };
    }
    if (chartType === 'table') {
      const columns = colonne.map(key => {
        const c = catalogo.tableColumns[modulo].columns.find(col => col.key === key);
        if (!c) throw Error('Colonna non disponibile nel catalogo GHL — ' + key);
        return { ...c, isSelected: true, isDisplayed: true };
      });
      options.tableProperties = { columns, order: 'desc', orderBy: 'name', limit: 10 };
    }
    const [w, h] = { numeric: [3, 4], donut: [6, 8], table: [12, 8] }[chartType];
    if (x + w > 12) { x = 0; y += 4; }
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

export async function dashboardVendite({ ghl, location, pipelines, richieste, apply = false }) {
  const piano = pianoVendite(pipelines ?? [], richieste);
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
    if (verificati.length !== widgets.length) throw Error('Widget o filtri non confermati. Controllare la dashboard senza sovrascriverla.');
    await verificaPermessi();
    return { ...risultato, esito: nuova ? 'creata' : 'esistente' };
  } catch (error) {
    return { ...risultato, esito: 'fallito', motivo: error.message.slice(0, 180) };
  }
}
