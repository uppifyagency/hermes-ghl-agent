export const AUTHOR_COMPLETION_POLICY = 'source-ledger-v1';

export function authorTurnLimit(env = process.env) {
  const turns = Number(env.ENGINE_AUTHOR_MAX_TURNS ?? 40);
  if (!Number.isSafeInteger(turns) || turns < 12 || turns > 40) throw new Error('turni autore ammessi da 12 a 40');
  return turns;
}

export function authorSeconds(env = process.env) {
  const seconds = Number(env.ENGINE_AUTHOR_SECONDS ?? 1200);
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('budget autore e revisore positivi obbligatori');
  return seconds;
}

export const authorCompletionContract = ({ turns, seconds }) => [
  `Protocollo completionPolicy source-ledger-v1. Una sola sessione writer per attempt, nel budget corrente di ${turns} turni/${seconds} secondi: nessun nuovo retry, grant, file o orchestratore.`,
  'Un context spiega il contesto senza disposition. Un requirement accounted richiede disposition executable/reserve/postdraft-config/engineering-gap/source-deferred e riferimenti pertinenti. executable richiede setup o workflow; cita il meccanismo reale, non una task sostitutiva di automazione. reserve richiede askai_reserve e reason. Le altre tre disposition richiedono reason e riferimenti sia manual_checklist sia open_questions. engineering-gap descrive il meccanismo da costruire, non un dato cliente assente. source-deferred cita il rinvio esplicito nella fonte, non una scelta arbitraria. Quando manca solo il ponte esterno (un invio a un sistema terzo, un calcolo, un report), la parte governata dello stesso requisito si scrive comunque come workflow: attese, reminder e add_to_workflow. Il residuo copre solo il ponte mancante.',
  'Proponi e rendiconta piccoli gruppi di requisiti nella stessa sessione. Correggere dipendenze, guardie o tempi puo chiudere obblighi senza aggiungere workflow. finish_authoring significa confronto fonte concluso, non implementazione o consegna completa. Non attendere che una capability mancante sia eseguita per dichiarare il confronto terminato: registrala onestamente come residuo, senza dichiararla automatizzata.',
  'Il controllo deterministico verifica solo contabilizzazione e riferimenti, non prova la classificazione semantica. Il revisore indipendente continua a confrontare fonte completa e spec, puo respingere context impropri, task sostitutive, gap e omissioni anche con ledger formalmente valido. Preflight, review e tutti i gate apply restano obbligatori. Nessun complete automatico dal conteggio workflow.',
].join('\n');

function pointerValue(spec, pointer) {
  if (typeof pointer !== 'string' || !/^\/(setup|workflows|askai_reserve|manual_checklist|open_questions)\/.+/.test(pointer)
      || /~(?:[^01]|$)/.test(pointer)) return undefined;
  let value = spec;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)
        || (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key))) return undefined;
    value = value[key];
  }
  return value;
}

// Accounting is not semantic approval or proof of CRM execution.
export function authorProgressErrors({ spec, source, policy }) {
  if (policy !== undefined && policy !== AUTHOR_COMPLETION_POLICY) return ['authoring completion policy sconosciuta'];
  const progress = spec?.authoring_progress;
  const present = progress?.version !== undefined || progress?.items !== undefined;
  if (policy === undefined && !present) return [];
  if (progress?.version !== 1 || !Array.isArray(progress?.items)) return ['authoring_progress ledger version:1 e items obbligatori'];
  const errors = [];
  const lines = source.split('\n').length;
  const covered = new Set();
  const ids = new Set();
  const text = value => typeof value === 'string' && value.trim().length > 0;
  for (const [index, item] of progress.items.entries()) {
    const at = `authoring_progress.items[${index}]`;
    if (!text(item?.id) || ids.has(item.id)) errors.push(`${at}: id mancante o duplicato`);
    ids.add(item?.id);
    if (!text(item?.text)) errors.push(`${at}: text obbligatorio`);
    const range = item?.source_lines;
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger)
        || range[0] < 1 || range[1] < range[0] || range[1] > lines) errors.push(`${at}: intervallo fuori fonte o non valido`);
    else if (item.state === 'accounted') for (let line = range[0]; line <= range[1]; line++) covered.add(line);
    if (!['pending', 'accounted'].includes(item?.state)) errors.push(`${at}: state non valido`);
    if (progress.complete === true && item?.state === 'pending') errors.push(`${at}: pending vietato con complete:true`);
    if (!['context', 'requirement'].includes(item?.kind)) errors.push(`${at}: kind non valido`);
    const refs = item?.refs;
    if (!Array.isArray(refs)) errors.push(`${at}: refs deve essere array`);
    else for (const ref of refs) if (pointerValue(spec, ref) === undefined || pointerValue(spec, ref) === null) errors.push(`${at}: riferimento inesistente o non valido ${ref}`);
    if (item?.kind === 'context') {
      if (item.disposition !== undefined) errors.push(`${at}: context non ha disposition`);
      continue;
    }
    if (item?.state !== 'accounted') continue;
    const has = root => Array.isArray(refs) && refs.some(ref => typeof ref === 'string' && ref.startsWith(`/${root}/`));
    switch (item.disposition) {
      case 'executable':
        if (!has('setup') && !has('workflows')) errors.push(`${at}: executable richiede setup/workflows`);
        break;
      case 'reserve':
        if (!has('askai_reserve')) errors.push(`${at}: reserve richiede askai_reserve`);
        if (!text(item.reason)) errors.push(`${at}: reason obbligatorio`);
        break;
      case 'postdraft-config': case 'engineering-gap': case 'source-deferred':
        if (!has('manual_checklist') || !has('open_questions')) errors.push(`${at}: residuo richiede manual_checklist e open_questions`);
        if (!text(item.reason)) errors.push(`${at}: reason obbligatorio`);
        break;
      default: errors.push(`${at}: disposition non valida`);
    }
  }
  if (progress.complete === true) for (let line = 1; line <= lines; line++) {
    if (!covered.has(line)) errors.push(`authoring_progress: riga ${line} non contabilizzata`);
  }
  // La review decide per requisito: un workflow che nessun requisito cita non avrebbe una decisione.
  if (progress.complete === true) {
    const cited = new Set(progress.items.filter(item => item?.kind === 'requirement').flatMap(item => Array.isArray(item.refs) ? item.refs : [])
      .map(ref => /^\/(workflows|askai_reserve)\/(0|[1-9][0-9]*)(?:\/|$)/.exec(ref)?.slice(1).join('/')));
    for (const root of ['workflows', 'askai_reserve']) for (const [index, workflow] of (Array.isArray(spec[root]) ? spec[root] : []).entries()) {
      if (!cited.has(`${root}/${index}`)) errors.push(`authoring_progress: nessun requirement cita /${root}/${index} ("${workflow?.name}")`);
    }
  }
  return errors;
}
