import { confrontaSostanza, descriviPerdite, pendenzeAperteDa } from './sostanza.mjs';
import { CHIAVI_IMPOSTAZIONI } from '../ghl/impostazioni-workflow.mjs';

export function decodeAskAi(body) {
  const frames = [];
  const malformed = [];
  let done = false;
  for (const block of String(body ?? '').split(/\r?\n\r?\n/)) {
    const data = block.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n').trim();
    if (!data) continue;
    if (data === '[DONE]') { done = true; continue; }
    try { frames.push(JSON.parse(data)); } catch { malformed.push(data); }
  }
  const events = [];
  const tools = new Map();
  const outputs = [];
  for (const frame of frames) {
    if (frame.type === 'tool-input-start') tools.set(frame.toolCallId, frame.toolName);
    if (frame.type === 'tool-output-available') outputs.push({ name: tools.get(frame.toolCallId), output: frame.output });
    if (['data-workflow-event', 'data'].includes(frame.type)) {
      let event = frame.data;
      if (typeof event === 'string') { try { event = JSON.parse(event); } catch { continue; } }
      if (event?.type) events.push(event);
    } else if (/^(workflow:|node:|trace:)/.test(frame.type)) events.push(frame);
  }
  return { frames, events, outputs, done, malformed, finish: [...frames].reverse().find(frame => frame.type === 'finish') ?? null };
}

export function classifyAskAi(exchange, readback = null, richiesta = null) {
  const response = exchange?.response;
  const decoded = decodeAskAi(response?.body);
  const finalized = [...decoded.outputs].reverse().find(tool => tool.name === 'finalizeWorkflow' && tool.output?.contractVersion === 'workflow-authoring-result-v2')?.output;
  const finalIndex = decoded.frames.findLastIndex(frame => frame.type === 'tool-output-available' && frame.output === finalized);
  // Un errore di strumento seguito da un risultato o da una card e' stato superato dal builder stesso.
  const cardIndex = decoded.frames.findLastIndex(frame => ['data-workflow-event', 'data'].includes(frame.type) && /"type":"workflow:clarification"/.test(typeof frame.data === 'string' ? frame.data : JSON.stringify(frame.data ?? null)));
  const recoveredBefore = Math.max(finalized ? finalIndex : -1, cardIndex);
  const recoveredToolErrors = decoded.frames.filter((frame, index) => frame.type === 'tool-output-error' && index < recoveredBefore && !/refus|content[_ -]filter|not[_ -]allowed|rate[_ -]limit/i.test(frame.errorText ?? ''));
  const errors = decoded.events.filter(event => event.type === 'workflow:error').map(event => event.payload);
  errors.push(...decoded.frames.filter(frame => ['error', 'tool-output-error'].includes(frame.type) && !recoveredToolErrors.includes(frame)).map(frame => ({ message: frame.errorText })));
  // v3: il limite giornaliero e' l'uscita di uno strumento, in uno stream 200 (27/10/2026).
  errors.push(...decoded.outputs.filter(tool => tool.output?.success === false && tool.output?.error === 'RATE_LIMITED')
    .map(tool => ({ error: tool.output.error, message: tool.output.message })));
  let json;
  try { json = JSON.parse(response?.body); } catch {}
  if (json?.error || response?.status >= 400) errors.push(json ?? { message: response?.body });
  const reason = errors.map(error => String(error?.message ?? error?.error ?? '')).join('\n');
  const result = { kind: 'incerto', terminal: false, reason: null, decoded, recoveredToolErrors };
  if (response?.status === 429 || errors.some(error => /Rate limit reached|rate[_ -]limit/i.test(`${error?.error ?? ''} ${error?.message ?? ''}`))) return { ...result, kind: 'rate-limit', terminal: true, reason };
  if (decoded.frames.some(frame => frame.type === 'tool-output-denied')) return { ...result, kind: 'rifiuto', terminal: true, reason: 'tool-output-denied' };
  if (errors.length) return { ...result, kind: /refus|content[_ -]filter|not[_ -]allowed/i.test(reason) ? 'rifiuto' : 'errore', terminal: true, reason };
  if (!response?.complete || decoded.malformed.length) return { ...result, reason: 'cattura incompleta o malformata' };
  const question = [...decoded.events].reverse().find(event => event.type === 'workflow:clarification')?.payload?.clarification;
  if (question) return { ...result, kind: 'domanda', terminal: true, question };
  if (decoded.finish?.finishReason === 'content-filter') return { ...result, kind: 'rifiuto', terminal: true, reason: 'content-filter' };
  if (['length', 'error'].includes(decoded.finish?.finishReason)) return { ...result, kind: 'parziale', terminal: true, reason: decoded.finish.finishReason };
  const authored = [...decoded.outputs].reverse().find(tool => tool.name === 'author-workflow' && tool.output?.success === true)?.output;
  const completed = [...decoded.events].reverse().find(event => event.type === 'workflow:complete')?.payload?.result;
  const edited = [...decoded.events].reverse().find(event => event.type === 'workflow:edit-applied')?.payload?.changes;
  const expected = finalized?.candidate ? { actions: finalized.candidate.workflowData?.templates ?? [], triggers: finalized.candidate.triggers ?? [], name: finalized.candidate.name, settings: Object.fromEntries(CHIAVI_IMPOSTAZIONI.filter(key => finalized.candidate[key] !== undefined).map(key => [key, finalized.candidate[key]])) } : authored?.workflow ?? completed?.workflow ?? edited;
  if (finalized && (!finalized.target?.workflowId || !finalized.target?.locationId)) return { ...result, kind: 'errore', terminal: true, reason: 'target mancante nel risultato canonico' };
  if (readback && finalized?.target && (finalized.target.workflowId !== readback.id || finalized.target.locationId !== readback.locationId)) return { ...result, kind: 'errore', terminal: true, reason: 'target diverso dal workflow riletto' };
  result.finalization = finalized ?? authored?.data?.finalization ?? null;
  result.target = finalized?.target ?? null;
  const authoringOutcome = finalized?.outcome ?? authored?.data?.finalization?.outcome;
  if (finalized?.totals?.setupRequired > 0 || finalized?.requirements?.some(requirement => requirement.disposition === 'setup_required')) return { ...result, kind: 'parziale', terminal: decoded.done, reason: authoringOutcome && authoringOutcome !== 'complete' ? authoringOutcome : 'setup_required', expected };
  if (authoringOutcome && authoringOutcome !== 'complete') return { ...result, kind: 'parziale', terminal: decoded.done, reason: authoringOutcome, expected };
  const legacyCompletion = /\/v3\/ai\/build-workflow(?:[?#]|$)/.test(exchange?.url ?? '') && completed;
  // Su /v3/ai/message, dopo la risposta a una card, GHL chiude con finalizeWorkflow v2 e [DONE] senza finish (AI1R 04.1 del 28/10).
  const protocolFinished = Boolean(decoded.done && (decoded.finish || finalized || legacyCompletion));
  if (!protocolFinished) return { ...result, kind: expected ? 'parziale' : 'incerto', reason: 'manca finish o [DONE]', expected };
  if (!expected) return { ...result, kind: 'risposta', terminal: true, reason: 'messaggio concluso senza risultato workflow' };
  if (/\/v3\/ai\/message(?:[?#]|$)/.test(exchange?.url ?? '') && !finalized) return { ...result, reason: 'candidato canonico finalizeWorkflow mancante' };
  if (!readback) return { ...result, kind: 'generato', terminal: true, expected, target: finalized?.target ?? null };
  const confronto = confrontaSostanza(expected, readback, richiesta && { ...richiesta, pendenzeAperte: pendenzeAperteDa(result.finalization) });
  const vuotoSulServer = confronto.esito === 'perdita' && Array.isArray(readback.templates) && !readback.templates.length;
  const kind = vuotoSulServer ? 'vuoto' : {
    conforme: 'finito', perdita: 'parziale', vuoto: 'vuoto', 'senza-candidato': 'incerto', 'non-confrontabile': 'incerto', 'non-draft': 'errore',
  }[confronto.esito];
  return { ...result, kind, confronto, reason: kind === 'finito' ? null : descriviPerdite(confronto), terminal: true, expected };
}

export function askAiExitCode(outcomes) {
  if (outcomes.some(outcome => outcome.kind === 'rate-limit')) return 4;
  return !outcomes.length || outcomes.some(outcome => ['errore', 'rifiuto', 'parziale', 'vuoto', 'incerto'].includes(outcome.kind)) ? 1 : 0;
}
