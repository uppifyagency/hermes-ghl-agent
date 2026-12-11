import { createHash } from 'node:crypto';
import { classifyAskAi, decodeAskAi } from '../askai/protocol.mjs';
import { isGenerativePost } from '../askai/budget.mjs';
import { trafficFromExchanges } from '../askai/traffic.mjs';
import { causaFermo } from './askai-fermo.mjs';
import { causaRitentabile, ETICHETTA_INCOMPLETO } from './askai-cause.mjs';

export { causaRitentabile } from './askai-cause.mjs';

export { causaFermo, causaVoce } from './askai-fermo.mjs';
// Lettura dello stream di Ask AI (Workflow AI Builder) e referto per prompt.
//
// Modulo puro, senza rete ne' sessione: `scripts/askai-run.mjs` lo usa durante la
// run, i test lo usano sulle catture vere di Northwind Realty del 22/09/2026
// (`tests/fixtures/askai/`).
//
// Perche' esiste: quel giorno 8 prompt su 18 sono finiti in un guscio "New
// Workflow : <ts>" con 0 step. Lo stream non conteneva una costruzione ma un
// evento `workflow:clarification`: Ask AI aveva trovato un "gap" (il canale della
// notifica interna, il trigger) e faceva una domanda, con un `defaultIfSkipped`
// per ognuna. La lane aspettava una costruzione che non sarebbe mai arrivata.
//
// Come risponde la UI, letto dal bundle del builder
// (client-app-automation-workflows, chunk `popup-*.js` e `WorkflowNew-*.js`,
// 23/09/2026): la card `V3ClarificationCard` ha un bottone `.v3-clarification-skip`
// ("Skip") che manda `selectedOption: '__skipped__'`. Dal 19/10/2026 la lane non salta
// piu': risponde alla card con una scelta vera (`src/askai/dialogo.mjs`).

/** Il prompt chiede un trigger? Tutti i prompt del documento hanno una riga `Trigger:`. */
export const richiedeTrigger = (testo) => /^\s*Trigger\s*:/mi.test(String(testo ?? ''));

/**
 * I prompt sono i blocchi ``` che iniziano con "Crea un workflow chiamato". Il fence
 * puo' portare un'etichetta di linguaggio (```text, ```markdown, ```md): il 23/09/2026
 * un file con ```text dava "nessun prompt". Lo usano sia la lane sia `deliver-askai`,
 * che devono contare gli stessi prompt.
 */
export function estraiPrompt(testo) {
  const blocchi = [...String(testo ?? '').matchAll(/```[^\n`]*\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  return blocchi
    .filter((b) => /^Crea un workflow chiamato/.test(b.trim()))
    .map((b, i) => ({
      n: i + 1,
      nomeRichiesto: (b.match(/Crea un workflow chiamato "([^"]+)"/) || [])[1] || `senza-nome-${i + 1}`,
      testo: b.trim(),
      richiedeTrigger: richiedeTrigger(b),
    }));
}

/** Le righe `data: {...}` di uno stream SSE, gia' decodificate. I commenti (`:`) si saltano. */
export function eventiStream(testo) {
  const eventi = [];
  for (const riga of String(testo ?? '').split(/\r?\n/)) {
    if (!riga.startsWith('data:')) continue;
    const corpo = riga.slice(5).trim();
    if (!corpo || corpo === '[DONE]') continue;
    let esterno;
    try { esterno = JSON.parse(corpo); } catch { continue; }
    let interno = esterno?.data;
    if (!['data', 'data-workflow-event', 'error'].includes(esterno?.type)) interno = null;
    if (typeof interno === 'string') {
      try { interno = JSON.parse(interno); } catch { /* resta stringa */ }
    }
    eventi.push({
      tipo: esterno?.type ?? null,
      evento: (interno && typeof interno === 'object' && typeof interno.type === 'string') ? interno.type : null,
      payload: (interno && typeof interno === 'object') ? interno.payload ?? null : null,
    });
  }
  return eventi;
}

/**
 * Riassunto di uno stream `build-workflow`.
 *
 * `domande` e' null se Ask AI ha costruito; altrimenti porta le domande con il loro
 * default. `completo` vuol dire che e' arrivato `workflow:complete`, non che il
 * workflow sia stato salvato: il 22/09 il prompt 14 ha ricevuto una costruzione
 * completa e l'auto-save della UI ha risposto 500.
 */
export function leggiStream(testo, { url = '', complete = true, status = 200 } = {}) {
  const decoded = decodeAskAi(testo);
  const nuovo = /\/v3\/ai\/message(?:[?#]|$)/.test(url) || decoded.frames.some(frame => frame.type === 'data-workflow-event' || (frame.type === 'error' && typeof frame.errorText === 'string') || /^tool-/.test(frame.type))
    || (!decoded.frames.some(frame => frame.type === 'data') && decoded.frames.some(frame => /^(finish$|text-)/.test(frame.type)));
  if (nuovo) {
    const outcome = classifyAskAi({ url: /build-workflow/.test(url) || !url ? 'https://legacy/v3/ai/build-workflow' : url, response: { body: testo, complete, status } });
    const finalization = [...decoded.outputs].reverse().find(tool => tool.name === 'finalizeWorkflow' && tool.output?.contractVersion === 'workflow-authoring-result-v2')?.output ?? null;
    return {
      eventi: decoded.events.length, tipiEvento: [...new Set(decoded.events.map(event => event.type))],
      domande: outcome.question ? estraiDomande(outcome.question) : null,
      completo: outcome.kind === 'generato', azioniGenerate: outcome.expected?.actions?.length ?? null,
      nomeProposto: [...decoded.events].reverse().find(event => event.type === 'workflow:renamed')?.payload?.newName ?? outcome.expected?.name ?? null,
      errori: ['errore', 'rifiuto', 'rate-limit'].includes(outcome.kind) ? [outcome.reason] : [],
      finalization, outcome,
    };
  }
  const eventi = eventiStream(testo);
  const nomi = eventi.map((e) => e.evento).filter(Boolean);
  const chiarimento = [...eventi].reverse().find((e) => e.evento === 'workflow:clarification')?.payload?.clarification ?? null;
  const completo = eventi.find((e) => e.evento === 'workflow:complete')?.payload?.result ?? null;
  const rinominato = [...eventi].reverse().find((e) => e.evento === 'workflow:renamed')?.payload?.newName ?? null;
  const errori = eventi
    .filter((e) => /error/i.test(e.evento || '') || /error/i.test(e.tipo || ''))
    .map((e) => String(e.payload?.message ?? e.payload?.error ?? e.evento ?? e.tipo).slice(0, 300));
  return {
    eventi: nomi.length,
    tipiEvento: [...new Set(nomi)],
    domande: chiarimento ? estraiDomande(chiarimento) : null,
    completo: Boolean(completo),
    azioniGenerate: Array.isArray(completo?.workflow?.actions) ? completo.workflow.actions.length : null,
    nomeProposto: rinominato || (typeof completo?.name === 'string' && completo.name.trim()) || null,
    errori,
  };
}

/** Le domande di un `workflow:clarification`, con il default che la UI usa se si salta. */
export function estraiDomande(clarification) {
  const questions = Array.isArray(clarification?.questions) ? clarification.questions : [];
  return {
    clarificationId: clarification?.clarificationId ?? null,
    round: clarification?.round ?? null,
    domande: questions.map((q) => ({
      id: q?.id ?? null,
      domanda: String(q?.question ?? ''),
      tipo: q?.type ?? null,
      opzioni: Array.isArray(q?.options) ? q.options : [],
      gap: q?.gapDimension ?? null,
      default: q?.defaultIfSkipped ?? null,
    })),
    assunzioniSeSalti: Array.isArray(clarification?.assumptionsIfSkipped) ? clarification.assumptionsIfSkipped : [],
  };
}

/** Gli stream `build-workflow` completati, in ordine, da un traffico catturato dalla lane. */
export function streamDalTraffico(traffico) {
  return (traffico || []).filter((t) => t?.f === 'res' && (/build-workflow/.test(String(t.u || '')) || (/\/v3\/ai\/message(?:[?#]|$)/.test(String(t.u || '')) && isGenerativePost(t.u, t.requestBody ?? '{}'))));
}

export function autoSaveDalTraffico(traffico) {
  return (traffico || []).filter((t) => ['req', 'res'].includes(t?.f)
    && /\/auto-save(?:$|\?)/.test(String(t.u || '')));
}

export const autoSaveFalliti = (traffico) => autoSaveDalTraffico(traffico)
  .filter((t) => t.f === 'res' && !(t.s >= 200 && t.s < 300));

/** Tutti gli stream del tentativo in un file solo, separati da commenti SSE. */
export function unisciStream(stream) {
  return stream.map((s, i) => `: --- stream ${i + 1} di ${stream.length} ---\n${s.b ?? ''}`).join('\n');
}

/**
 * Il limite giornaliero di `build-workflow`. Il 23/09/2026 alle 14:17 lo stream di
 * Northwind Realty conteneva solo
 *   {"error":"Rate limit reached for build-workflow (50/day). Resets in 24 hours."}
 * con status 429, e la lane l'ha scambiato per un `timeout`: 300 secondi di attesa e
 * tre tentativi per ogni prompt rimasto.
 *
 * Si riconosce su una risposta `build-workflow` (lo `stream`): status 429, oppure
 * "rate limit" in un punto che e' un errore (status non 2xx, campo `error`/`message`
 * di primo livello, evento di errore SSE). Non nel testo libero di una costruzione
 * riuscita: un workflow che parla di "rate limit" non ferma la run. Un 429 su un
 * altro endpoint (auto-save, validate) non e' la quota del builder e non ferma niente.
 *
 * `ripresa` e' l'ora del reset, calcolata dall'ora della risposta se il messaggio da'
 * una durata ("Resets in 24 hours"); altrimenti null.
 */
const RATE_LIMIT_RE = /rate[\s_-]*limit/i;
const UNITA_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

/*
 * Su `/v3/ai/message` (provato il 27/10/2026, `prova-quota-askai`) il limite non e' un 429:
 * lo stream e' un 200, e il rifiuto e' l'uscita dello strumento `author-workflow`,
 *   {"success":false,"message":"Rate limit reached for author-workflow (50/day). ...","error":"RATE_LIMITED"}
 * seguita da un testo dell'assistente con le istruzioni manuali, che la lane leggeva
 * come `domanda-testuale` passando alla voce dopo.
 */
function rifiutoStrumento(corpo) {
  for (const riga of corpo.split('\n')) {
    if (!riga.startsWith('data:')) continue;
    let frame;
    try { frame = JSON.parse(riga.slice(5).trim()); } catch { continue; }
    const o = frame?.type === 'tool-output-available' ? frame.output : null;
    if (o?.success === false && (o.error === 'RATE_LIMITED' || RATE_LIMIT_RE.test(String(o.message ?? '')))) return String(o.message || o.error);
  }
  return null;
}

export function rateLimitDaStream(stream, adesso = Date.now()) {
  for (const s of stream || []) {
    const corpo = String(s?.b ?? '');
    const status = typeof s?.s === 'number' ? s.s : null;
    let esterno = null;
    try { esterno = JSON.parse(corpo.trim()); } catch { /* SSE o testo */ }
    const campo = [esterno?.error, esterno?.message, esterno?.error?.message]
      .find((v) => typeof v === 'string' && RATE_LIMIT_RE.test(v)) ?? null;
    const evento = leggiStream(corpo, { url: s?.u ?? '', complete: s?.complete !== false, status: status ?? 200 }).errori.find((e) => RATE_LIMIT_RE.test(e)) ?? null;
    const strumento = rifiutoStrumento(corpo);
    const nonOk = status !== null && !(status >= 200 && status < 300);
    if (!(status === 429 || campo || evento || strumento || (nonOk && RATE_LIMIT_RE.test(corpo)))) continue;

    const messaggio = String(campo || evento || strumento || (corpo.match(/rate[\s_-]*limit[^"\n]*/i) || [])[0] || `HTTP ${status}`).trim().slice(0, 300);
    const q = messaggio.match(/\((\d+)\s*\/\s*(day|giorno|hour|ora|minute|minuto)\)/i);
    const d = messaggio.match(/resets?\s+in\s+(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s|days?|d)\b/i);
    const base = Number.isFinite(s?.t) ? s.t : adesso;
    const ms = d ? Number(d[1]) * UNITA_MS[d[2][0].toLowerCase()] : null;
    return {
      status,
      messaggio,
      quota: q ? `${q[1]}/${({ day: 'giorno', hour: 'ora', minute: 'minuto' })[q[2].toLowerCase()] ?? q[2].toLowerCase()}` : null,
      visto: new Date(base).toISOString(),
      ripresa: ms ? new Date(base + ms).toISOString() : null,
    };
  }
  return null;
}

export const rateLimitDalTraffico = (traffico) => rateLimitDaStream(streamDalTraffico(traffico));

/** `2026-09-24 14:17` nell'ora italiana: e' l'ora che legge chi riprende la run. */
export function oraItaliana(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(d);
}

/** Quando riprendere, in parole: l'ora del reset se il messaggio la da', altrimenti "dopo 24h". */
export const quandoRiprendere = (limite) => (limite?.ripresa && oraItaliana(limite.ripresa)
  ? `dopo le ${oraItaliana(limite.ripresa)} (ora italiana)`
  : 'dopo 24h');

/**
 * La causa di un tentativo finito senza passi. Le cause sono un vocabolario chiuso:
 * chi legge il referto le conta.
 *
 *  - `ui`: la lane non e' arrivata al box AI (iframe, login wall); si ritenta dopo
 *    aver ricaricato la pagina, perche' il guasto puo' essere transitorio
 *  - `rate-limit`: `build-workflow` ha risposto col limite giornaliero; non si ritenta,
 *    e la run intera si ferma (`eseguiLista`)
 *  - `nessun-workflow`: il box ha accettato il prompt ma nessun workflow e' nato
 *  - `domanda-non-risolta`: l'ultimo stream e' una domanda, nessuna costruzione dopo
 *  - `auto-save-fallito`: costruzione arrivata, salvataggio della UI rifiutato
 *  - `salvataggio-ui-assente`: costruzione arrivata, nessuna richiesta di salvataggio, 0 step
 *  - `salvataggio-ui-non-materializzato`: richiesta avviata senza rifiuto, readback 0 step
 *  - `timeout`: nessuno stream concluso entro l'attesa
 *  - `errore`: eccezione della lane non classificata
 *
 * Due cause non escono da qui: `senza-trigger` (passi sul server, 0 trigger, e il
 * prompt ne chiede uno: la decide `scripts/askai-run.mjs` dopo la rilettura) e
 * `rate-limit-non-tentato` (prompt mai inviato perche' la run si e' fermata prima).
 */
export const CAUSA_SALVATAGGIO_UI_ASSENTE = 'salvataggio-ui-assente';

export function causaVuoto({ errore = null, faseUi = false, workflowNato = false, stream = [], autoSave = [] } = {}) {
  if (faseUi) return 'ui';
  if (rateLimitDaStream(stream)) return 'rate-limit';
  const last = stream.at(-1);
  const ultimo = last ? leggiStream(last.b, { url: last.u, complete: last.complete !== false, status: last.s ?? 200 }) : null;
  if (ultimo?.finalization?.requirements?.some(requirement => requirement.disposition === 'setup_required')) return 'setup_required';
  if (ultimo?.outcome?.kind === 'risposta') return 'domanda-testuale';
  if (ultimo?.outcome?.kind === 'incerto' || (ultimo?.outcome && !ultimo.outcome.terminal)) return 'incerta';
  if (ultimo?.outcome?.kind === 'parziale') return 'risultato-parziale';
  if (ultimo?.outcome?.kind === 'rifiuto') return 'rifiuto';
  if (ultimo?.outcome?.kind === 'errore') return 'errore-protocollo';
  if (ultimo?.domande && !ultimo.completo) return 'domanda-non-risolta';
  if (ultimo?.completo && autoSave.some((r) => r.f === 'res' && !(r.s >= 200 && r.s < 300))) return 'auto-save-fallito';
  if (ultimo?.completo && autoSave.length) return 'salvataggio-ui-non-materializzato';
  if (ultimo?.completo) return CAUSA_SALVATAGGIO_UI_ASSENTE;
  if (errore && !workflowNato) return /nessun workflow nuovo/.test(errore) ? 'nessun-workflow' : 'errore';
  if (!workflowNato) return 'nessun-workflow';
  return 'timeout';
}

/** Submission evidence is independent of access attempts and current readback. */
export function submissionState({ attempts = [], previous = null, historyUncertain = false } = {}) {
  const rows = [...attempts, ...(Array.isArray(previous) ? previous : previous ? [previous] : [])];
  let uncertain = historyUncertain;
  for (const row of rows) {
    if (!row || typeof row !== 'object') { uncertain = true; continue; }
    if (row.submissionState === 'started' || row.generativePost === true || row.protocol) return 'started';
    if (row.invioIniziato || row.ripresaDialogo || row.workflowId || row.id || row.generationOutcome
      || row.giri?.length || row.dialogo?.giri?.length || row.submissionState === 'uncertain') uncertain = true;
    if (row.attempted === true && row.invioIniziato !== false) uncertain = true;
    if (row.dettaglioTentativi?.length) {
      const state = submissionState({ attempts: row.dettaglioTentativi });
      if (state === 'started') return state;
      uncertain ||= state === 'uncertain';
    }
    if (Array.isArray(row.traffic)) {
      if (row.traffic.some(r => r?.m === 'POST' && /\/v3\/ai\//.test(String(r.u)))) return 'started';
    }
  }
  return uncertain ? 'uncertain' : 'not-started';
}

/** Stable byte identity; receipts remain valid when an entire level is archived. */
export const evidenceDigest = bytes => createHash('sha256').update(bytes).digest('hex');

/** Each receipt covers named files in its own level and attempts, never unrelated history. */
export function submissionCoverage(levels) {
  const byPath = new Map(levels.map(level => [level.path, level]));
  const covered = new Map();
  const invalidClaims = new Set();
  const noSend = row => row && submissionState({ previous: row }) === 'not-started'
    && (row.attempted === false || row.invioIniziato === false || row.submissionState === 'not-started');
  const recordedOutcome = row => row && (noSend(row)
    || (row.ok === true && typeof row.id === 'string' && Number(row.steps) > 0)
    || (row.ok === false && row.attempted === true && row.id && typeof row.dialogo?.stato === 'string'));

  for (const owner of levels) {
    const receipt = owner.outcome?.evidenceCoverage;
    if (!recordedOutcome(owner.outcome)) continue;
    if (!receipt) continue;
    if (receipt.schema !== 1 || !Array.isArray(receipt.levels)) { invalidClaims.add(owner.path); continue; }
    for (const claim of receipt.levels) {
      if (!claim || typeof claim.path !== 'string' || !Array.isArray(claim.files)) { invalidClaims.add(owner.path); continue; }
      const parts = claim.path.split('/');
      if (claim.path !== '.' && parts.some(part => !part || part === '.' || part === '..' || part === 'history')) { invalidClaims.add(owner.path); continue; }
      const path = claim.path === '.' ? owner.path : owner.path === '.' ? claim.path : `${owner.path}/${claim.path}`;
      const actual = byPath.get(path);
      if (!actual) { covered.set(path, { missing: true }); continue; }
      const files = covered.get(path)?.files ?? new Set();
      const missing = [];
      for (const file of claim.files) {
        if (!file || typeof file.name !== 'string' || !/^[a-f0-9]{64}$/.test(file.sha256)) { invalidClaims.add(owner.path); continue; }
        if (actual.files.some(item => item.name === file.name && item.sha256 === file.sha256)) files.add(file.name);
        else missing.push(file.name);
      }
      covered.set(path, { files, missing: [...(covered.get(path)?.missing || []), ...missing] });
    }
  }
  const unresolved = [];
  for (const level of levels) {
    const coverage = covered.get(level.path);
    const uncovered = level.files.filter(file => !coverage?.files?.has(file.name)
      && !(file.name === 'esito.json' && (noSend(level.outcome)
        || (recordedOutcome(level.outcome) && coverage?.files?.size > 0))));
    const emptyAttempt = level.emptyAttempt;
    if (uncovered.length || level.invalid.length || invalidClaims.has(level.path) || coverage?.missing?.length || emptyAttempt) {
      // Resolved historical sends do not decide the state of a new uncovered capture.
      const state = submissionState({ previous: level.rows, historyUncertain: true });
      unresolved.push({ path: level.path, historical: Boolean(level.historical), submissionState: state, files: uncovered, ids: idsDelloStorico(levels.filter(l => l.path === level.path || l.path.startsWith(`${level.path}/`)).flatMap(l => l.rows)),
        invalid: [...level.invalid, ...(invalidClaims.has(level.path) ? ['malformed coverage'] : [])], missing: coverage?.missing || [], emptyAttempt: Boolean(emptyAttempt) });
    }
  }
  for (const [path, value] of covered) if (value.missing === true)
    unresolved.push({ path, submissionState: 'uncertain', files: [], invalid: ['covered level missing'] });
  const state = unresolved.length
    ? submissionState({ previous: unresolved, historyUncertain: true })
    : submissionState({ previous: levels.flatMap(level => level.rows) });
  return { schema: 1, submissionState: state, unresolved,
    levels: levels.map(({ path, files }) => ({ path, files })) };
}

const idsDelloStorico = (rows = []) => rows.flatMap(row => [
  row?.id, row?.workflowId, ...(row?.idNuovi || []), ...(row?.idNostri || []),
  ...(row?.dettaglioTentativi || []).flatMap(t => [t?.id, ...(t?.idNuovi || [])]),
  ...(Array.isArray(row?.traffic) ? idsDalTraffico(row.traffic.some(r => r?.url && !r.u) ? trafficFromExchanges(row.traffic) : row.traffic) : []),
]).filter(id => typeof id === 'string').map(id => id.toLowerCase());

const chiaveNome = nome => String(nome ?? '').trim().toLowerCase();

export function storicoVivoRisolto(coverage, { id, nome, vivi = [] }) {
  if (!coverage.unresolved.length) return coverage;
  if (!coverage.unresolved.every(u => u.historical && u.ids?.length && !u.invalid?.length && !u.missing?.length && !u.emptyAttempt)) return coverage;
  const archiviati = new Set(coverage.unresolved.flatMap(u => u.ids));
  const nuovoVivo = vivi.some(w => w.id === id && w.name === nome);
  const archiviatoVivo = vivi.some(w => archiviati.has(String(w.id).toLowerCase()));
  const doppione = vivi.some(w => w.id !== id && chiaveNome(w.name) === chiaveNome(nome));
  return nuovoVivo && !archiviatoVivo && !doppione ? { ...coverage, unresolved: [] } : coverage;
}

/** A current unresolved capture cannot inherit a historical generation outcome. */
export function withUnresolvedEvidence(row, coverage) {
  if (!coverage.unresolved.length) return { ...row, evidenceCoverage: coverage };
  const { generationOutcome: _generation, ...current } = row;
  return { ...current, ok: false, attempted: true, nonTentata: false,
    submissionState: coverage.submissionState, evidenceCoverage: coverage,
    ...(row.ok ? { esito: 'incerta', causa: 'incerta', ferma: { motivo: 'incerta' }, storico: [...(row.storico || []), row] } : {}),
    errore: `${row.errore || row.causa || 'esito precedente'}; prove scoperte o malformate, riconciliazione richiesta prima di nuovi invii` };
}

/**
 * La causa di un tentativo dall'esito del dialogo (`src/askai/dialogo.mjs`). Null se la voce e'
 * chiusa. Un workflow nostro con passi e verdetto incompleto e' `dialogo-aperto`: non si ritenta
 * con un workflow nuovo, la ripresa continua lo stesso dal giornale. Una voce vuota tiene le
 * cause storiche (`vuota()`), che decidono se un altro tentativo serve.
 */
export function causaDialogo(esito, { richiedeTrigger, vuota }) {
  const fermi = { 'rate-limit': 'rate-limit', incerta: 'incerta', rifiuto: 'rifiuto', 'errore-protocollo': 'errore-protocollo', 'budget-giornaliero': 'budget-giornaliero', 'tempo-esaurito': 'tempo-esaurito' };
  if (fermi[esito.motivo]) return fermi[esito.motivo];
  if (['chiusa', 'chiusa-con-pendenze'].includes(esito.stato)) return null;
  if (esito.stato === 'vuota') return vuota();
  if (richiedeTrigger && !esito.lettura?.trigger.length) return 'senza-trigger';
  return 'dialogo-aperto';
}

const nn = (n) => String(n).padStart(2, '0');

const esitoDi = (e) => e.esito ?? (e.ok ? 'ok' : 'vuoto');

/**
 * La riga di chiusura del log, stabile e grepabile:
 *   esito askai: 16/18 con passi; vuoti: 07,14
 *   esito askai: 18/18 con passi; vuoti: nessuno
 * con due code, solo quando servono:
 *   ...; incompleti (senza trigger): 09; incompleti (dialogo aperto): 11
 *   ...; FERMATO: rate limit Ask AI (50/giorno), riprendere dopo le 2026-09-24 14:17 (ora italiana)
 * `con passi` conta i soli esiti `ok`; un `incompleto` ha passi ma non scatta, e sta
 * nella sua coda, non fra i vuoti: rilanciarlo come un vuoto farebbe un doppione.
 * I numeri restano separati da virgole (niente intervalli `11-19`): il cron li passa
 * a un `for n in ...`.
 */
export function rigaRiepilogo(esiti, { fermato = null } = {}) {
  const pieni = esiti.filter((e) => esitoDi(e) === 'ok').length;
  const vuoti = esiti.filter((e) => !['ok', 'incompleto'].includes(esitoDi(e))).map((e) => nn(e.n));
  const incompleti = Map.groupBy(esiti.filter((e) => esitoDi(e) === 'incompleto'), (e) => ETICHETTA_INCOMPLETO[e.causa] ?? (e.causa || 'senza trigger'));
  let riga = `esito askai: ${pieni}/${esiti.length} con passi; vuoti: ${vuoti.length ? vuoti.join(',') : 'nessuno'}`;
  for (const [etichetta, es] of incompleti) riga += `; incompleti (${etichetta}): ${es.map((e) => nn(e.n)).join(',')}`;
  const fermo = causaFermo(fermato);
  if (fermo === 'tempo') riga += `; FERMATO: tempo della lane Ask AI esaurito al prompt ${nn(fermato.n ?? '?')}`;
  else if (fermo === 'quota') riga += `; FERMATO: budget giornaliero Ask AI esaurito al prompt ${nn(fermato.n ?? '?')}`;
  else if (fermo === 'ui-denied') riga += '; FERMATO: accesso UI negato, account sospeso osservato nella location';
  else if (fermo === 'browser') riga += `; FERMATO: browser/context morto due volte al prompt ${nn(fermato.n ?? '?')}`;
  else if (fermo === 'eccezione') riga += `; FERMATO: errore della lane al prompt ${nn(fermato.n ?? '?')}, nessun replay automatico`;
  else if (['incerta', 'interrotta'].includes(fermo)) riga += `; FERMATO: ${fermo}, nessun replay automatico`;
  else if (fermo === 'rate-limit') riga += `; FERMATO: rate limit Ask AI${fermato.quota ? ` (${fermato.quota})` : ''}, riprendere ${quandoRiprendere(fermato)}`;
  return riga;
}

/** La seconda riga, per i nomi: rinomine tentate e fallite. */
export function rigaNomi(esiti) {
  const rispettati = esiti.filter((e) => e.nomeRispettato).length;
  const fallite = esiti.filter((e) => e.rinomina && !e.rinomina.riuscita && !(e.rinomina.da && e.rinomina.da === e.rinomina.a)).map((e) => nn(e.n));
  return `nomi askai: ${rispettati}/${esiti.length} come richiesto; rinomine fallite: ${fallite.length ? fallite.join(',') : 'nessuna'}`;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Gli id di workflow che compaiono nel traffico di UN tentativo: la prova che quel
 * workflow l'ha aperto la pagina della lane, e non una persona o un altro processo
 * che ha creato un workflow nello stesso minuto. Tre fonti, tutte della UI:
 * l'URL di `validate-workflows` / `auto-save` / `commit-auto-save` (la UI valida il
 * contenitore appena creato, anche quando poi resta un guscio), il `_id` nel corpo
 * di `validate-workflows`, e la risposta del `POST /workflow/<loc>` che lo crea.
 */
export function idsDalTraffico(traffico) {
  const ids = new Set();
  const inUrl = new RegExp(`/workflow/[^/]+/(${UUID})/(?:validate-workflows|auto-save|commit-auto-save)(?:$|[?/])`, 'i');
  for (const r of traffico || []) {
    const u = String(r?.u || '');
    const m = u.match(inUrl);
    if (m) ids.add(m[1].toLowerCase());
    if (r?.f === 'req' && /\/validate-workflows(?:$|\?)/.test(u)) {
      const b = String(r.b || '').match(new RegExp(`"_id":"(${UUID})"`, 'i'));
      if (b) ids.add(b[1].toLowerCase());
    }
    if (r?.f === 'res' && r.m === 'POST' && /\/workflow\/[^/]+$/.test(u.replace(/\/$/, ''))) {
      const b = String(r.b || '').match(new RegExp(`"(?:_id|id)":"(${UUID})"`, 'i'));
      if (b) ids.add(b[1].toLowerCase());
    }
  }
  return ids;
}

/**
 * Nostro = nato durante il tentativo (assente dalla lista prima dell'invio) E
 * presente nel traffico del tentativo. La sola differenza di lista non basta mai.
 */
export function idNostri(idNuovi, traffico) {
  const visti = idsDalTraffico(traffico);
  return (idNuovi || []).filter((id) => visti.has(String(id).toLowerCase()));
}

/**
 * I tentativi di un prompt, con la pulizia dei gusci. Nessuna rete qui dentro: il
 * tentativo e la cancellazione sono passati da chi chiama (i test passano dei finti).
 *
 * - si cancellano SOLO gli id di `t.idNostri`; un workflow nuovo che non compare nel
 *   traffico si registra in `idEstranei` e non si tocca
 * - un tentativo vuoto cancella i propri gusci, anche l'ultimo: sul CRM non restano
 *   gusci della lane; l'esito resta `vuoto` con la sua causa
 * - un tentativo riuscito cancella gli altri propri gusci (vuoti) accanto al buono
 * - si ritenta fino a `tentativiMax`; il rate limit ferma, `salvataggio-ui-assente`
 *   passa subito alla voce successiva, mentre un errore UI consuma un tentativo e
 *   riparte da una pagina ricaricata
 *
 * Un tentativo `senza-trigger` (passi veri, 0 trigger, il prompt ne chiede uno) si
 * ritenta come un vuoto, ma il suo workflow NON si cancella prima di ritentare: resta
 * il "candidato" e si cancella solo quando un tentativo successivo produce un
 * sostituto (un workflow riuscito, o un altro senza trigger, piu' recente). Se i
 * tentativi dopo restano vuoti, o la run si ferma sul rate limit, il candidato e' il
 * finale: esito `incompleto`, sul CRM per il revisore. Cosi' non si perdono mai dei
 * passi veri per scambiarli con un guscio. La cancellazione del candidato passa da
 * `cancellaGuscio(id, t)` con il SUO tentativo: chi chiama verifica ownership, draft,
 * 0 trigger e impronta invariata (`scripts/askai-run.mjs`).
 *
 * `rateLimit` nel ritorno: il limite visto in un tentativo, che per chi chiama vuol
 * dire fermare l'intera esecuzione.
 */
export async function eseguiTentativi({ tentativiMax = 3, tentativo, primaTentativo = null, dopoTentativo = null, cancellaGuscio, suGuscioRimasto = () => {}, log = () => {} }) {
  const tentativi = [];
  let riuscito = null;
  let candidato = null;
  let rateLimit = null;
  let fermato = null;
  let precedente = null;
  const pulisci = async (t, id) => {
    try {
      await cancellaGuscio(id, t);
      (t.gusciCancellati ??= []).push(id);
      log(`  [t${t.k}] ${id === t.id && t.causa === 'senza-trigger' ? 'workflow senza trigger' : 'guscio'} ${id} cancellato`);
    } catch (error) {
      const errore = String(error?.message || error).slice(0, 300);
      (t.gusciRimasti ??= []).push({ id, errore });
      log(`  [t${t.k}] ${id} NON cancellato: ${errore}`);
      await suGuscioRimasto(t, id);
    }
  };
  const sostituisciCandidato = async () => {
    if (!candidato) return;
    const vecchio = candidato;
    candidato = null;
    if ((vecchio.idNostri || []).includes(vecchio.id)) {
      await pulisci(vecchio, vecchio.id);
    } else {
      (vecchio.gusciRimasti ??= []).push({ id: vecchio.id, errore: 'senza trigger e non confermato dal traffico del tentativo: non si cancella' });
      log(`  [t${vecchio.k}] ${vecchio.id} senza trigger, non confermato dal traffico: resta sul CRM`);
    }
  };
  for (let k = 1; k <= tentativiMax; k++) {
    const stopPrima = await primaTentativo?.(k, precedente, tentativi);
    if (stopPrima) {
      fermato = { ...stopPrima, n: stopPrima.n ?? precedente?.n ?? null };
      if (precedente) precedente.ferma = fermato;
      break;
    }
    // Il chiamante puo' usare il tentativo precedente per inviare una correzione
    // ad Ask AI. Il secondo argomento e' opzionale per mantenere puri i test e i
    // consumer esistenti della macchina a stati.
    const t = await tentativo(k, precedente);
    t.k ??= k;
    tentativi.push(t);
    if (dopoTentativo) {
      const controllo = await dopoTentativo(t, { tentativi, k });
      if (controllo?.ferma) t.ferma = controllo.ferma;
    }
    precedente = t;
    const nostri = t.idNostri || [];
    const estranei = (t.idNuovi || []).filter((id) => !nostri.includes(id));
    if (estranei.length) {
      t.idEstranei = estranei;
      log(`  [t${k}] workflow nuovi non presenti nel traffico del tentativo, non toccati: ${estranei.join(', ')}`);
    }
    if (t.causa === 'ui-denied') {
      fermato = t.ferma ?? { motivo: 'ui-denied' };
      t.ferma = fermato;
      break;
    }
    if (['incerta', 'interrotta'].includes(t.causa)) break;
    if (t.causa === 'rate-limit') rateLimit ??= t.rateLimit ?? { messaggio: 'rate limit build-workflow', quota: null, ripresa: null };
    if (t.ok) {
      for (const id of nostri.filter((x) => x !== t.id)) await pulisci(t, id);
      await sostituisciCandidato();
      riuscito = t;
      break;
    }
    if (['senza-trigger', 'dialogo-aperto'].includes(t.causa) && t.id) {
      for (const id of nostri.filter((x) => x !== t.id)) await pulisci(t, id);
      await sostituisciCandidato();
      candidato = t;
    } else {
      if (!nostri.length && t.id) t.nota = 'id non confermato dal traffico del tentativo: nessuna cancellazione';
      for (const id of nostri) await pulisci(t, id);
    }
    if (t.ferma) break;
    if (k === tentativiMax || !causaRitentabile(t.causa)) break;
  }
  return { tentativi, finale: riuscito ?? candidato ?? tentativi[tentativi.length - 1], rateLimit, fermato };
}

const CAUSA_NON_TENTATA = { 'ui-denied': 'ui-denied-non-tentato', tempo: 'tempo-non-tentato', budget: 'budget-non-tentato',
  incerta: 'incerta-non-tentato', interrotta: 'interrotta-non-tentato', 'browser-closed': 'browser-closed-non-tentato' };

/** L'esito di un prompt mai inviato, perche' la run si e' fermata prima di lui. */
export function esitoNonTentato(p, fermato) {
  const causa = CAUSA_NON_TENTATA[fermato?.motivo] ?? 'rate-limit-non-tentato';
  return {
    attempted: false,
    nonTentata: true,
    ferma: fermato,
    n: p.n,
    nomeRichiesto: p.nomeRichiesto,
    promptChars: String(p.testo ?? '').length,
    esito: 'vuoto',
    causa,
    tentativi: 0,
    id: null,
    ok: false,
    rinomina: null,
    nomeRispettato: false,
    ...(fermato?.motivo === 'ui-denied'
      ? { errore: 'non tentato: accesso UI negato, account sospeso osservato nella location' }
      : fermato?.motivo === 'tempo'
      ? { budget: { budgetMs: fermato.budgetMs ?? null, alPrompt: fermato.n ?? p.n, scadutoAt: fermato.at ?? null },
        errore: `non tentato: tempo della lane Ask AI esaurito al prompt ${nn(fermato.n ?? p.n)}` }
      : fermato?.motivo === 'budget'
      ? { errore: `non tentato: budget giornaliero Ask AI esaurito al prompt ${nn(fermato.n ?? p.n)}` }
      : ['incerta', 'interrotta'].includes(fermato?.motivo)
        ? { errore: `non tentato: lane fermata per ${fermato.motivo}; riconciliazione richiesta prima di nuovi invii` }
        : fermato?.motivo === 'browser-closed'
        ? { errore: `non tentato: lane Ask AI chiusa dopo ${fermato.deaths ?? 2} morti del browser al prompt ${nn(fermato.n ?? p.n)}` }
        : { rateLimit: { quota: fermato.quota ?? null, ripresa: fermato.ripresa ?? null, alPrompt: fermato.n },
          errore: `non tentato: rate limit di build-workflow al prompt ${nn(fermato.n)} (${fermato.messaggio}); riprendere ${quandoRiprendere(fermato)}` }),
  };
}

/**
 * I prompt uno dopo l'altro. Se un prompt torna con `rateLimit`, la run si ferma: i
 * successivi fallirebbero di sicuro, e ognuno costava tre tentativi. I rimanenti non
 * si inviano e si registrano `vuoto` con causa `rate-limit-non-tentato`.
 * `eseguiPrompt(p)` fa tutto il lavoro di un prompt e ritorna il suo esito.
 */
export async function eseguiLista({ lista, eseguiPrompt, primaPrompt = null, dopoPrompt = null, log = () => {} }) {
  const esiti = [];
  let fermato = null;
  for (const p of lista) {
    if (fermato) {
      esiti.push(esitoNonTentato(p, fermato));
      continue;
    }
    const stopPrima = await primaPrompt?.(p, esiti);
    if (stopPrima) {
      fermato = { ...stopPrima, n: stopPrima.n ?? p.n };
      esiti.push(esitoNonTentato(p, fermato));
      continue;
    }
    const esito = await eseguiPrompt(p);
    esiti.push(esito);
    if (esito.rateLimit) {
      fermato = { motivo: 'rate-limit', n: p.n, ...esito.rateLimit };
      const resto = lista.filter((x) => x.n > p.n).map((x) => nn(x.n));
      log(`\nFERMATO al prompt ${nn(p.n)}: ${fermato.messaggio}. Non tentati: ${resto.length ? resto.join(',') : 'nessuno'}. Riprendere ${quandoRiprendere(fermato)}.`);
    } else {
      const stopDopo = esito.ferma || await dopoPrompt?.(p, esito, esiti);
      if (stopDopo) {
        fermato = { ...stopDopo, n: stopDopo.n ?? p.n };
        log(`\nFERMATO dopo il prompt ${nn(p.n)}: ${fermato.motivo}.`);
      }
    }
  }
  return { esiti, fermato };
}

/**
 * Codici di uscita di `bin/ghl.mjs askai` (documentati anche in testa a `scripts/askai-run.mjs`):
 * 0 tutti i prompt eseguiti con esito ok; 1 almeno un vuoto o incompleto, oppure workflow
 * generati senza la ricevuta del manifest; 2 comando o ambiente non validi (bin/ghl.mjs,
 * askai-run non lo usa); 3 rifiutata dal manifest prima del browser, nessuna scrittura;
 * 4 fermato dal rate limit di build-workflow (i prompt rimasti non sono stati inviati).
 */
export const USCITA = Object.freeze({ ok: 0, parziale: 1, comandoInvalido: 2, rifiutata: 3, rateLimit: 4 });
export const codiceUscita = ({ eseguiti, riusciti, fermato, rifiutata, senzaRicevuta }) => {
  if (rifiutata) return USCITA.rifiutata;
  if (fermato?.motivo === 'rate-limit') return USCITA.rateLimit;
  if (fermato || senzaRicevuta) return USCITA.parziale;
  return riusciti === eseguiti ? USCITA.ok : USCITA.parziale;
};
/** Lo stato della riserva dopo `bin/ghl.mjs askai`: un rifiuto e un comando invalido non hanno scritto niente. */
export const statoRiserva = (code) => (code === USCITA.ok ? 'attempted'
  : code === USCITA.rifiutata || code === USCITA.comandoInvalido ? 'failed' : 'partial');

/** I conteggi del referto, calcolati su tutti i prompt che il referto contiene. */
export function totaliReferto(workflows, { fermato = null } = {}) {
  const riusciti = workflows.filter((e) => e.ok);
  return {
    eseguiti: workflows.filter(e => e.attempted !== false).length,
    riusciti: riusciti.length,
    falliti: workflows.filter(e => !e.ok && e.attempted !== false).length,
    vuoti: workflows.filter((e) => !e.ok).map((e) => ({ n: e.n, esito: esitoDi(e), causa: e.causa ?? null, tentativi: e.tentativi ?? null })),
    incompleti: workflows.filter((e) => esitoDi(e) === 'incompleto').map((e) => e.n),
    nomiRispettati: workflows.filter((e) => e.nomeRispettato).length,
    nomiRispettatiDalBuilder: workflows.filter((e) => e.nomeRispettatoDalBuilder ?? e.nomeRispettato).length,
    rinomineFallite: workflows.filter((e) => e.rinomina && !e.rinomina.riuscita).map((e) => e.n),
    stepGenerati: riusciti.reduce((s, e) => s + (e.steps || 0), 0),
    riepilogo: rigaRiepilogo(workflows, { fermato }),
    riepilogoNomi: rigaNomi(workflows),
  };
}

/**
 * Un rilancio con `--da N --a N` non deve lasciare nel referto un prompt solo:
 * l'esito nuovo si fonde in quello esistente per numero di prompt. Si fonde solo se
 * il referto esistente e' della stessa lane, cliente, run e file dei prompt;
 * altrimenti vince il nuovo, e lo si dice in `fusione`.
 *
 * Un prompt `rate-limit-non-tentato` non sovrascrive un esito gia' presente: non e'
 * successo niente di nuovo per lui, e l'esito vecchio e' l'ultimo che si conosce.
 */
/**
 * Cio' che una riga nuova eredita da quella che sostituisce: l'id del workflow e la
 * provenienza della generazione che lo riguarda. Sono fatti sul CRM, non giudizi.
 * Il verdetto (`ok`, `esito`, `causa`) resta quello nuovo, anche quando e' peggiore:
 * una submission incerta o un budget esaurito declassano la voce, e devono poterlo
 * fare. Senza l'id pero' la ripresa non sa piu' che cosa ha gia' scritto e lo
 * riscrive, e senza la provenienza la consegna non puo' riconoscere la generazione
 * quando rilegge il workflow dal server.
 * La coppia resta coerente: la provenienza si eredita solo con l'id a cui e' legata.
 */
function fattiEreditati(w, previous) {
  if (w.id || !previous?.id) return {};
  return {
    id: previous.id,
    ...(previous.generationOutcome?.workflowId === previous.id
      ? { generationOutcome: previous.generationOutcome } : {}),
  };
}

export function fondiReferto(esistente, nuovo) {
  const compatibile = esistente
    && esistente.generatore === 'ask-ai'
    && esistente.client === nuovo.client
    && esistente.run === nuovo.run
    && esistente.promptsFile === nuovo.promptsFile
    && Array.isArray(esistente.workflows);
  const perN = new Map((compatibile ? esistente.workflows : []).map((w) => [w.n, w]));
  const vecchi = new Set(perN.values());
  for (const fresh of nuovo.workflows) {
    const w = fresh.evidenceCoverage?.unresolved?.length ? withUnresolvedEvidence(fresh, fresh.evidenceCoverage) : fresh;
    const previous = perN.get(w.n);
    const currentSubmission = submissionState({ attempts: [w] });
    if (w.causa === 'rate-limit-non-tentato' && previous
      && w.attempted !== true && currentSubmission === 'not-started') continue;
    if (previous && w.attempted === false && currentSubmission === 'not-started'
      && submissionState({ previous }) !== 'not-started') continue;
    perN.set(w.n, previous ? { ...w, ...fattiEreditati(w, previous), storico: [...(w.storico || []), previous] } : w);
  }
  const workflows = [...perN.values()].sort((x, y) => x.n - y.n);
  return {
    ...nuovo,
    ...totaliReferto(workflows, { fermato: nuovo.ultimaEsecuzione?.fermato ?? null }),
    fusione: compatibile
      ? { con: 'referto esistente', tenuti: workflows.filter((w) => vecchi.has(w)).map((w) => w.n) }
      : { con: null, motivo: esistente ? 'referto esistente di altra lane, run o file prompt: sostituito' : 'nessun referto esistente' },
    workflows,
  };
}
